'use strict';
/* Local dev server: serves public/ and mounts api/review.js, like Vercel does.
 *   npm run dev        uses your real ANTHROPIC_API_KEY (from .env or the shell)
 *   npm run dev:mock   fakes the Anthropic API so you can work on the UI without a key
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pub = path.join(root, 'public');

try {
  for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[2] !== '' && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env file */ }

if (process.env.CODEGUARD_MOCK) {
  if (!process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = 'mock-key';
  const realFetch = global.fetch;
  const example = {
    language: 'JavaScript',
    summary: 'Four errors would break this code at runtime: an off-by-one loop, two promises that are never awaited and an assignment inside a condition. One warning and one modernization suggestion are included too.',
    issues: [
      { startLine: 2, endLine: 2, severity: 'suggestion', title: 'Use let instead of var', explanation: 'var is function scoped and hoisted, which makes loops and closures easy to get wrong. let keeps the variable inside the block that uses it.', fix: '  let total = 0;' },
      { startLine: 3, endLine: 3, severity: 'error', title: 'Loop reads past the end of the array', explanation: 'i <= scores.length runs one step too far, so scores[i] is undefined on the last pass and the total becomes NaN.', fix: '  for (let i = 0; i < scores.length; i++) {' },
      { startLine: 6, endLine: 6, severity: 'warning', title: 'Empty array gives NaN', explanation: 'With an empty array the code divides 0 by 0 and returns NaN. The statement also has no semicolon.', fix: '  return scores.length ? total / scores.length : 0;' },
      { startLine: 10, endLine: 10, severity: 'error', title: 'Fetch response is never awaited', explanation: 'fetch returns a promise. Without await, res is still pending when res.json is called on the next line.', fix: '  const res = await fetch("/api/users/" + id);' },
      { startLine: 11, endLine: 11, severity: 'error', title: 'JSON body is never awaited', explanation: 'res.json() also returns a promise, so user is a promise and user.name is undefined.', fix: '  const user = await res.json();' },
      { startLine: 12, endLine: 12, severity: 'error', title: 'Assignment used instead of comparison', explanation: 'user.name = "admin" overwrites the name and is always truthy, so every user is treated as an admin.', fix: '  if (user.name === "admin") {' }
    ]
  };
  global.fetch = async (url, opts) => {
    if (String(url).startsWith('https://api.anthropic.com/')) {
      await new Promise((r) => setTimeout(r, 900));
      const body = JSON.parse(opts.body);
      const hit = body.messages[0].content.includes('averageScore');
      const out = hit ? example : { language: 'Unknown', summary: 'Mock mode: no planted bugs in this input.', issues: [] };
      return new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, opts);
  };
  console.log('Mock mode: the Anthropic API is faked. The built-in example gets a canned review.');
}

const handler = require('../api/review.js');
const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const globalHeaders = ((vercel.headers || []).find((h) => h.source === '/(.*)') || { headers: [] }).headers;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8'
};

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  let file = path.normalize(path.join(pub, p));
  if (!file.startsWith(pub + path.sep)) { res.statusCode = 403; return res.end('Forbidden'); }
  if (!fs.existsSync(file) && fs.existsSync(file + '.html')) file += '.html';
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; res.setHeader('Content-Type', 'text/plain'); return res.end('Not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(data);
  });
}

http.createServer(async (req, res) => {
  for (const h of globalHeaders) res.setHeader(h.key, h.value);
  const pathname = new URL(req.url, 'http://x').pathname;
  if (pathname === '/api/review') {
    try { await handler(req, res); }
    catch (e) { console.error(e); res.statusCode = 500; res.end('{"ok":false,"error":"server_error"}'); }
    return;
  }
  serveStatic(req, res);
}).listen(Number(process.env.PORT) || 3000, () => {
  console.log('CodeGuard dev server: http://localhost:' + (Number(process.env.PORT) || 3000));
});
