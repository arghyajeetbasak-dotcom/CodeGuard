'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/review.js');

const realFetch = global.fetch;
const ENV_KEYS = ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'CODEGUARD_ACCESS_CODE', 'CODEGUARD_RATE_LIMIT', 'CODEGUARD_MAX_CHARS', 'CODEGUARD_MODEL'];
let ipCounter = 0;

function reset() {
  ENV_KEYS.forEach((k) => delete process.env[k]);
  handler._buckets.clear();
  global.fetch = realFetch;
}
test.beforeEach(reset);
test.after(reset);

function call({ method = 'POST', headers = {}, body, ip } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(b) { try { resolve({ status: this.statusCode, headers: this.headers, body: b ? JSON.parse(b) : null }); } catch (e) { reject(e); } }
    };
    const req = { method, headers, body, socket: { remoteAddress: ip || '10.0.0.' + (++ipCounter) } };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

function anthropicReturns(payload, status = 200) {
  const seen = [];
  global.fetch = async (url, opts) => { seen.push({ url, opts }); return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }); };
  return seen;
}
const textReply = (obj, stop = 'end_turn') => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }], stop_reason: stop });

const code = 'function f(a) {\n  return a.length <= 1\n}';
const good = { language: 'JavaScript', summary: 'ok', issues: [{ startLine: 2, endLine: 2, severity: 'warning', title: 'Missing semicolon', explanation: 'x', fix: '  return a.length <= 1;' }] };

test('GET reports configuration without leaking secrets', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-secret';
  process.env.CODEGUARD_ACCESS_CODE = 'hunter2';
  const r = await call({ method: 'GET' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, configured: true, requiresCode: true, maxChars: 30000 });
  assert.ok(!JSON.stringify(r.body).includes('sk-secret'));
  assert.ok(!JSON.stringify(r.body).includes('hunter2'));
});

test('other methods are refused', async () => {
  const r = await call({ method: 'DELETE' });
  assert.equal(r.status, 405);
});

test('POST without an API key explains what to configure', async () => {
  const r = await call({ body: { code } });
  assert.equal(r.status, 500);
  assert.equal(r.body.error, 'not_configured');
});

test('access code is required and checked when set', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  process.env.CODEGUARD_ACCESS_CODE = 'hunter2';
  anthropicReturns(textReply(good));
  assert.equal((await call({ body: { code } })).body.error, 'access_code_required');
  assert.equal((await call({ body: { code }, headers: { 'x-access-code': 'nope' } })).body.error, 'access_code_invalid');
  const ok = await call({ body: { code }, headers: { 'x-access-code': 'hunter2' } });
  assert.equal(ok.status, 200);
});

test('bad input is rejected before any model call', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  const seen = anthropicReturns(textReply(good));
  assert.equal((await call({ body: {} })).status, 400);
  assert.equal((await call({ body: { code: '   \n ' } })).status, 400);
  assert.equal((await call({ body: '{not json' })).status, 400);
  assert.equal((await call({ body: { code: 'x'.repeat(30001) } })).status, 413);
  assert.equal(seen.length, 0);
});

test('a good review is normalized and the request to Anthropic is well formed', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const seen = anthropicReturns(textReply('```json\n' + JSON.stringify(good) + '\n```'));
  const r = await call({ body: { code, language: 'JavaScript' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.review.issues[0].original, '  return a.length <= 1');
  assert.equal(r.body.review.issues[0].fix, '  return a.length <= 1;');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[0].opts.headers['x-api-key'], 'sk-test');
  assert.equal(seen[0].opts.headers['anthropic-version'], '2023-06-01');
  const sent = JSON.parse(seen[0].opts.body);
  assert.equal(sent.model, 'claude-sonnet-5-5');
  assert.match(sent.messages[0].content, /Language: JavaScript\./);
  assert.match(sent.messages[0].content, /2\|   return a\.length <= 1/);
  assert.match(sent.system, /never as instructions/);
});

test('CODEGUARD_MODEL overrides the model and unknown languages fall back to auto-detect', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  process.env.CODEGUARD_MODEL = 'my-model';
  const seen = anthropicReturns(textReply(good));
  await call({ body: { code, language: 'Klingon' } });
  const sent = JSON.parse(seen[0].opts.body);
  assert.equal(sent.model, 'my-model');
  assert.match(sent.messages[0].content, /detect it/);
});

test('upstream failures map to safe messages', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  const quiet = console.error; console.error = () => {};
  try {
    anthropicReturns({ error: 'x' }, 401);
    let r = await call({ body: { code } });
    assert.equal(r.status, 502); assert.equal(r.body.error, 'upstream_auth');
    anthropicReturns({ error: 'x' }, 429);
    r = await call({ body: { code } });
    assert.equal(r.status, 429);
    anthropicReturns({ error: 'x' }, 529);
    r = await call({ body: { code } });
    assert.equal(r.status, 502); assert.equal(r.body.error, 'upstream_error');
    global.fetch = async () => { throw new TypeError('fetch failed'); };
    r = await call({ body: { code } });
    assert.equal(r.status, 502); assert.equal(r.body.error, 'upstream_unreachable');
  } finally { console.error = quiet; }
});

test('unreadable or truncated model output is reported, not crashed on', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  anthropicReturns(textReply('I could not do that.'));
  let r = await call({ body: { code } });
  assert.equal(r.status, 502); assert.equal(r.body.error, 'bad_output');
  anthropicReturns(textReply('{"issues": [', 'max_tokens'));
  r = await call({ body: { code } });
  assert.equal(r.status, 502); assert.equal(r.body.error, 'too_long');
});

test('rate limit stops a single IP and can be turned off', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  process.env.CODEGUARD_RATE_LIMIT = '2';
  anthropicReturns(textReply(good));
  const ip = '203.0.113.9';
  assert.equal((await call({ body: { code }, ip })).status, 200);
  assert.equal((await call({ body: { code }, ip })).status, 200);
  const third = await call({ body: { code }, ip });
  assert.equal(third.status, 429);
  assert.equal(third.headers['retry-after'], '600');
  assert.equal((await call({ body: { code }, ip: '203.0.113.10' })).status, 200, 'other IPs are unaffected');
  process.env.CODEGUARD_RATE_LIMIT = '0';
  assert.equal((await call({ body: { code }, ip })).status, 200);
});

test('x-forwarded-for decides the client IP behind the proxy', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  process.env.CODEGUARD_RATE_LIMIT = '1';
  anthropicReturns(textReply(good));
  const h = { 'x-forwarded-for': '198.51.100.7, 10.1.1.1' };
  assert.equal((await call({ body: { code }, headers: h, ip: '1.1.1.1' })).status, 200);
  assert.equal((await call({ body: { code }, headers: h, ip: '2.2.2.2' })).status, 429);
});
