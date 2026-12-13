'use strict';
/* POST /api/review  { code: string, language?: string }  ->  { ok: true, review }
 * GET  /api/review  ->  { configured, requiresCode, maxChars }   (no secrets)
 *
 * Environment variables (set them in the Vercel project settings):
 *   GEMINI_API_KEY           recommended (or ANTHROPIC_API_KEY). Your Google AI Studio Gemini API key.
 *   ANTHROPIC_API_KEY        optional fallback. Your Anthropic API key.
 *   CODEGUARD_ACCESS_CODE    optional. If set, callers must send it in the X-Access-Code header.
 *   CODEGUARD_MODEL          optional. Defaults to gemini-3.5-flash-lite (Gemini) or claude-sonnet-5-5 (Anthropic).
 *   CODEGUARD_RATE_LIMIT     optional. Reviews per IP per 10 minutes, per server instance. Default 20, 0 turns it off.
 *   CODEGUARD_MAX_CHARS      optional. Largest accepted input. Default 30000.
 */
const crypto = require('crypto');
const core = require('../public/core.js');

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const WINDOW_MS = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 52000;
const MAX_BODY_BYTES = 400 * 1024;
const buckets = new Map();

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
function fail(res, status, error, message) { return send(res, status, { ok: false, error, message }); }

function maxChars() { return Number(process.env.CODEGUARD_MAX_CHARS) > 0 ? Number(process.env.CODEGUARD_MAX_CHARS) : core.MAX_CHARS; }

function safeEqual(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

/* Best effort only: each serverless instance keeps its own counters. For real
 * protection, set CODEGUARD_ACCESS_CODE and/or use Vercel's firewall rate limits. */
function limited(ip) {
  const limit = process.env.CODEGUARD_RATE_LIMIT === undefined ? 20 : Number(process.env.CODEGUARD_RATE_LIMIT);
  if (!(limit > 0)) return false;
  const now = Date.now();
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
  let b = buckets.get(ip);
  if (!b || b.reset < now) { b = { n: 0, reset: now + WINDOW_MS }; buckets.set(ip, b); }
  b.n += 1;
  return b.n > limit;
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    return JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('too_large'), { code: 'too_large' });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function activeProvider() {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  return null;
}

async function askGemini(lines, language) {
  const model = process.env.CODEGUARD_MODEL || DEFAULT_GEMINI_MODEL;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(GEMINI_API_BASE + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: core.SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: core.buildUserPrompt(lines, language) }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 4096,
          responseMimeType: 'application/json'
        }
      })
    });
  } finally {
    clearTimeout(timer);
  }
}

async function askAnthropic(lines, language) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    return await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: process.env.CODEGUARD_MODEL || DEFAULT_ANTHROPIC_MODEL,
        max_tokens: 4096,
        system: core.SYSTEM_PROMPT,
        messages: [{ role: 'user', content: core.buildUserPrompt(lines, language) }]
      })
    });
  } finally {
    clearTimeout(timer);
  }
}

async function handler(req, res) {
  const provider = activeProvider();
  if (req.method === 'GET') {
    return send(res, 200, {
      ok: true,
      configured: Boolean(provider),
      requiresCode: Boolean(process.env.CODEGUARD_ACCESS_CODE),
      maxChars: maxChars()
    });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return fail(res, 405, 'method_not_allowed', 'Use POST to request a review.');
  }
  if (!provider) {
    return fail(res, 500, 'not_configured', 'The reviewer is not set up yet. The site owner needs to add GEMINI_API_KEY or ANTHROPIC_API_KEY in the Vercel project settings.');
  }

  const required = process.env.CODEGUARD_ACCESS_CODE;
  if (required) {
    const given = req.headers['x-access-code'];
    if (!given) return fail(res, 401, 'access_code_required', 'Enter the access code to use this reviewer.');
    if (!safeEqual(given, required)) return fail(res, 401, 'access_code_invalid', 'That access code is not right.');
  }

  if (limited(clientIp(req))) {
    res.setHeader('Retry-After', '600');
    return fail(res, 429, 'rate_limited', 'Too many reviews from your network. Wait a few minutes and try again.');
  }

  let body;
  try { body = await readBody(req); }
  catch (e) {
    if (e && e.code === 'too_large') return fail(res, 413, 'too_large', 'That request is too large. Paste a smaller piece of code.');
    return fail(res, 400, 'bad_request', 'Send the code to review as JSON: {"code": "..."}.');
  }
  const code = body && typeof body.code === 'string' ? body.code.replace(/\r\n?/g, '\n') : '';
  if (!code.trim()) return fail(res, 400, 'bad_request', 'There is no code to review.');
  const limit = maxChars();
  if (code.length > limit) {
    return fail(res, 413, 'too_large', 'That is more than ' + limit.toLocaleString('en-US') + ' characters. Paste a smaller piece of code.');
  }
  const language = body.language && core.LANGUAGES.indexOf(body.language) !== -1 ? body.language : 'auto';
  const lines = core.toLines(code);

  let upstream;
  try { upstream = provider === 'gemini' ? await askGemini(lines, language) : await askAnthropic(lines, language); }
  catch (e) {
    if (e && e.name === 'AbortError') return fail(res, 504, 'timeout', 'The review took too long. Try a smaller piece of code.');
    return fail(res, 502, 'upstream_unreachable', 'The reviewer could not be reached. Try again in a moment.');
  }

  if (!upstream.ok) {
    if (upstream.status === 429) return fail(res, 429, 'rate_limited', 'The reviewer is busy right now. Try again in a minute.');
    if (upstream.status === 401 || upstream.status === 403) {
      console.error('CodeGuard: the AI API rejected the key (status ' + upstream.status + ').');
      return fail(res, 502, 'upstream_auth', 'The reviewer is misconfigured. The site owner should check the API key.');
    }
    console.error('CodeGuard: upstream status ' + upstream.status);
    return fail(res, 502, 'upstream_error', 'The reviewer had a problem. Try again in a moment.');
  }

  let data;
  try { data = await upstream.json(); }
  catch (e) { return fail(res, 502, 'bad_output', 'The reviewer sent something unreadable. Try again.'); }

  let text = '';
  let cutOff = false;
  if (provider === 'gemini') {
    const cand = Array.isArray(data && data.candidates) ? data.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    text = parts.filter((p) => p && typeof p.text === 'string').map((p) => p.text).join('');
    cutOff = Boolean(cand && cand.finishReason === 'MAX_TOKENS');
  } else {
    text = Array.isArray(data && data.content)
      ? data.content.filter((p) => p && p.type === 'text').map((p) => p.text).join('')
      : '';
    cutOff = Boolean(data && data.stop_reason === 'max_tokens');
  }
  if (cutOff) {
    return fail(res, 502, 'too_long', 'The review was cut off because there were too many findings. Try a smaller piece of code.');
  }

  let review;
  try { review = core.normalizeResult(core.extractJson(text), lines); }
  catch (e) { return fail(res, 502, 'bad_output', 'The reviewer sent something unreadable. Try again.'); }

  return send(res, 200, { ok: true, review });
}

module.exports = handler;
module.exports._buckets = buckets;
