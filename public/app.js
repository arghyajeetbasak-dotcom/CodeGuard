/* CodeGuard review app. Talks to POST /api/review; all review logic lives in core.js. */
(function () {
  'use strict';

  var C = window.CodeGuardCore;
  var plural = C.plural;

  var EXAMPLE = [
    'function averageScore(scores) {',
    '  var total = 0;',
    '  for (var i = 0; i <= scores.length; i++) {',
    '    total += scores[i];',
    '  }',
    '  return total / scores.length',
    '}',
    '',
    'async function loadUser(id) {',
    '  const res = fetch("/api/users/" + id);',
    '  const user = res.json();',
    '  if (user.name = "admin") {',
    '    console.log("welcome admin");',
    '  }',
    '  return user;',
    '}'
  ].join('\n');

  var SAMPLES = {
    js: {
      name: 'scores.js',
      lang: 'JavaScript',
      code: EXAMPLE
    },
    py: {
      name: 'auth.py',
      lang: 'Python',
      code: [
        'import hmac',
        '',
        'def create_user(name, roles=[]):',
        '    roles.append("member")',
        '    return {"name": name, "roles": roles}',
        '',
        'def verify_token(provided, expected):',
        '    try:',
        '        return provided == expected',
        '    except:',
        '        return False'
      ].join('\n')
    },
    ts: {
      name: 'api.ts',
      lang: 'TypeScript',
      code: [
        'interface User { id: number; name: string; role?: string }',
        '',
        'async function fetchUserName(id: number): Promise<string> {',
        '  const res = await fetch("/api/users/" + id);',
        '  const data: User = await res.json();',
        '  return data.name.toUpperCase();',
        '}',
        '',
        'function isAdmin(user: User | null): boolean {',
        '  return user.role === "admin";',
        '}'
      ].join('\n')
    },
    sql: {
      name: 'users.sql',
      lang: 'SQL',
      code: [
        '-- Deactivate stale accounts',
        "UPDATE accounts SET status = 'inactive';",
        '',
        'SELECT * FROM accounts',
        'WHERE created_at >= \'2025-01-01\';'
      ].join('\n')
    }
  };

  var HKEY = 'codeguard.history.v2', AKEY = 'codeguard.access', HMAX = 10;
  var cfg = null, controller = null, running = false, installEvt = null;
  var fileName = '', prevCode = null, gutterCount = -1;
  var state = null; // { review, lines, skip, filter, tab, diffMode, expanded, fix, ops, stats }

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(label, cls, onClick) {
    var b = el('button', cls || 'btn small', label);
    b.type = 'button';
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function setStatus(msg, kind, withUndo) {
    $('statusText').textContent = msg || '';
    $('status').className = 'status' + (kind ? ' ' + kind : '');
    $('undo').hidden = !withUndo;
  }

  /* ---------- browser storage (optional, per viewer) ---------- */
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function lsDel(k) { try { window.localStorage.removeItem(k); } catch (e) { /* unavailable */ } }

  /* ---------- helpers ---------- */
  function copyText(text, b) {
    var label = b.textContent;
    function done() { b.textContent = 'Copied'; setTimeout(function () { b.textContent = label; }, 1400); }
    function fallback() {
      var t = document.createElement('textarea');
      t.value = text; t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(t); t.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(t);
      if (ok) done(); else { b.textContent = 'Select the text to copy'; setTimeout(function () { b.textContent = label; }, 2200); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }
  function downloadFile(name, text, type) {
    var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }
  function baseName() { return (fileName ? fileName.replace(/\.[^.]*$/, '') : 'code').replace(/[^\w\- ]+/g, '') || 'code'; }
  function fmtTime(ts) {
    try { return new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return new Date(ts).toLocaleString(); }
  }
  function setLang(v) {
    var s = $('lang'), ok = false;
    for (var i = 0; i < s.options.length; i++) if (s.options[i].value === v) { ok = true; break; }
    s.value = ok ? v : 'auto';
  }

  /* ---------- editor chrome ---------- */
  function updateGutter() {
    var ta = $('code'), n = ta.value.split('\n').length;
    if (n !== gutterCount) {
      gutterCount = n;
      var a = new Array(n);
      for (var i = 0; i < n; i++) a[i] = i + 1;
      $('gutter').textContent = a.join('\n');
    }
    $('gutter').scrollTop = ta.scrollTop;
  }
  function updateMeta() {
    var v = $('code').value;
    var lines = v.length ? v.split('\n').length : 0;
    var max = (cfg && cfg.maxChars) || C.MAX_CHARS;
    var meta = $('meta');
    $('fname').textContent = fileName || 'untitled';
    meta.textContent = plural(lines, 'line', 'lines') + ' · ' + v.length.toLocaleString() + ' / ' + max.toLocaleString() + ' chars';
    meta.className = 'meta' + (v.length > max ? ' over' : v.length > max * 0.9 ? ' warn' : '');
    updateGutter();
  }
  function updateRunState() {
    $('run').textContent = running ? 'Cancel' : 'Check code';
    $('run').disabled = running ? false : Boolean(cfg && cfg.configured === false);
  }

  /* ---------- history ---------- */
  function loadHist() {
    try { var a = JSON.parse(lsGet(HKEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function saveHist(list) {
    while (list.length) { if (lsSet(HKEY, JSON.stringify(list))) return true; list.pop(); }
    lsDel(HKEY);
    return false;
  }
  function setHistOpen(open) {
    $('histPanel').hidden = !open;
    $('histBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function addHistory(lines, review, langSel) {
    var v = C.verdictOf(review.issues), list = loadHist();
    list.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), name: fileName || 'untitled', langSel: langSel, vk: v.k, vt: v.t, counts: v.c, code: lines.join('\n'), review: review });
    saveHist(list.slice(0, HMAX));
    renderHistory();
  }
  function openHist(h) {
    try {
      var code = String(h.code || ''), lines = C.toLines(code);
      var review = C.normalizeResult(h.review, lines);
      $('code').value = code;
      fileName = h.name && h.name !== 'untitled' ? String(h.name) : '';
      setLang(h.langSel);
      updateMeta();
      state = newState(review, lines);
      renderResults();
      setStatus('Opened the review from ' + fmtTime(h.ts) + '. Press Check code to review it again.');
      setHistOpen(false);
      if ($('out').scrollIntoView) $('out').scrollIntoView({ block: 'start', behavior: 'smooth' });
    } catch (e) {
      setStatus('That saved review could not be opened.', 'error');
    }
  }
  function renderHistory() {
    var body = $('histBody'), list = loadHist();
    body.textContent = '';
    $('histCount').textContent = list.length ? String(list.length) : '';
    $('clearHist').hidden = !list.length;
    if (!list.length) {
      body.appendChild(el('p', 'note', 'No saved reviews yet. Each review you run is kept here, in this browser only.'));
      return;
    }
    list.forEach(function (h) {
      var c = h.counts || {}, total = (c.error || 0) + (c.warning || 0) + (c.suggestion || 0);
      var row = el('div', 'hrow'), main = el('div', 'hmain'), top = el('div', 'hline');
      top.appendChild(el('span', 'vbadge ' + (h.vk || 'ok'), String(h.vt || 'Reviewed')));
      top.appendChild(el('span', 'hname', String(h.name || 'untitled')));
      main.appendChild(top);
      var lang = h.review && h.review.language ? h.review.language + ' · ' : '';
      main.appendChild(el('span', 'note', fmtTime(h.ts) + ' · ' + lang + plural(total, 'finding', 'findings') + ' · ' + plural(String(h.code || '').split('\n').length, 'line', 'lines')));
      row.appendChild(main);
      var acts = el('div', 'actions');
      acts.appendChild(btn('Open', 'btn small', function () { openHist(h); }));
      acts.appendChild(btn('Delete', 'btn small', function () {
        var rest = loadHist().filter(function (x) { return x.id !== h.id; });
        if (rest.length) saveHist(rest); else lsDel(HKEY);
        renderHistory();
      }));
      row.appendChild(acts);
      body.appendChild(row);
    });
  }

  /* ---------- empty and loading states ---------- */
  function showEmpty() {
    state = null;
    var out = $('out'); out.textContent = '';
    var box = el('div', 'empty');
    box.appendChild(el('h3', null, 'Your review appears here'));
    box.appendChild(el('p', null, 'A small example with planted bugs is loaded in the editor. Press Check code to see a full review, or replace it with your own code.'));
    var ul = el('ul');
    ['A verdict, with every issue ranked by severity.',
     'Inline comments on the exact lines, each with a better version.',
     'A Fix all view with the complete before-and-after diff of your file.'].forEach(function (t) { ul.appendChild(el('li', null, t)); });
    box.appendChild(ul);
    out.appendChild(box);
  }
  function showLoading() {
    var out = $('out'); out.textContent = '';
    var box = el('div', 'loading');
    box.appendChild(el('div', 'spinner'));
    box.appendChild(el('span', null, 'Reviewing your code line by line…'));
    out.appendChild(box);
  }

  /* ---------- talking to the server ---------- */
  function apiError(code, message) { var e = new Error(message); e.code = code; return e; }

  async function requestReview(code, lang, signal) {
    var headers = { 'Content-Type': 'application/json' };
    var access = lsGet(AKEY);
    if (access) headers['X-Access-Code'] = access;
    var resp;
    try {
      resp = await fetch('/api/review', { method: 'POST', headers: headers, body: JSON.stringify({ code: code, language: lang }), signal: signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw apiError('network', navigator.onLine === false ? 'You are offline. Reconnect and try again.' : 'Could not reach the CodeGuard server. Try again.');
    }
    var data = null;
    try { data = await resp.json(); } catch (e) { /* not JSON */ }
    if (!resp.ok) throw apiError((data && data.error) || 'http_' + resp.status, (data && data.message) || 'The server answered with status ' + resp.status + '.');
    if (!data || !data.review) throw apiError('bad_shape', 'The server sent an unexpected response.');
    return data.review;
  }

  function showGate(on) {
    $('gate').hidden = !on;
    if (on) $('accessCode').focus();
  }

  async function loadConfig() {
    try {
      var r = await fetch('/api/review', { cache: 'no-store' });
      if (r.ok) cfg = await r.json();
    } catch (e) { cfg = null; }
    updateRunState();
    updateMeta();
    if (cfg && cfg.configured === false) {
      setStatus('The reviewer is not set up yet. The site owner needs to add GEMINI_API_KEY or ANTHROPIC_API_KEY in the Vercel project settings.', 'error');
    } else if (cfg && cfg.requiresCode && !lsGet(AKEY)) {
      showGate(true);
      setStatus('This reviewer needs an access code.');
    } else {
      setStatus('Example loaded. Press Check code, or replace it with your own.');
    }
  }

  async function run() {
    if (running) { if (controller) controller.abort(); return; }
    var code = $('code').value.replace(/\r\n?/g, '\n');
    if (!code.trim()) { setStatus('Paste some code or open a file first.', 'error'); return; }
    var max = (cfg && cfg.maxChars) || C.MAX_CHARS;
    var truncated = code.length > max;
    if (truncated) {
      code = code.slice(0, max);
      var cut = code.lastIndexOf('\n');
      if (cut > 0) code = code.slice(0, cut);
    }
    var lines = C.toLines(code), lang = $('lang').value;
    controller = new AbortController();
    running = true; updateRunState();
    setStatus('Reviewing…'); showLoading();
    try {
      var raw = await requestReview(code, lang, controller.signal);
      var review = C.normalizeResult(raw, lines);
      state = newState(review, lines);
      renderResults();
      addHistory(lines, review, lang);
      var n = review.issues.length;
      setStatus((n ? plural(n, 'finding', 'findings') : 'No problems found') + (truncated ? '. Only the first ' + plural(lines.length, 'line', 'lines') + ' were reviewed, to stay under ' + max.toLocaleString() + ' characters.' : '.'), n ? '' : 'ok');
    } catch (e) {
      var c = e && e.code, msg;
      if (e && e.name === 'AbortError') msg = 'Check cancelled.';
      else if (c === 'access_code_required' || c === 'access_code_invalid') { lsDel(AKEY); showGate(true); msg = e.message; }
      else if (c === 'not_configured') { cfg = cfg || {}; cfg.configured = false; msg = e.message; }
      else if (c === 'bad_shape') msg = 'The reviewer sent something CodeGuard could not read. Try again.';
      else msg = (e && e.message) || 'The check failed. Try again.';
      setStatus(msg, 'error');
      showEmpty();
    } finally {
      running = false; controller = null; updateRunState();
    }
  }

  /* ---------- review state ---------- */
  function recompute(s) {
    s.fix = C.applyFixes(s.lines, s.review.issues, s.skip);
    s.ops = C.diffLines(s.lines, s.fix.lines);
    s.stats = C.diffStats(s.ops);
    s.expanded = {};
  }
  function newState(review, lines) {
    var s = { review: review, lines: lines, skip: {}, filter: 'all', tab: 'issues', diffMode: 'unified', expanded: {} };
    recompute(s);
    return s;
  }

  /* ---------- diff rendering ---------- */
  function cell(cls, text) { return el('span', cls, text); }
  function renderDiff(host) {
    host.textContent = '';
    var items = C.diffItems(state.ops, state.expanded), split = state.diffMode === 'split';
    function uRow(o) {
      var r = el('div', 'drow'), c = 'c-' + o.t;
      r.appendChild(cell('no ' + c, o.a ? String(o.a) : ''));
      r.appendChild(cell('no ' + c, o.b ? String(o.b) : ''));
      r.appendChild(cell('sg ' + c, o.t === 'add' ? '+' : o.t === 'del' ? '−' : ''));
      r.appendChild(cell('tx ' + c, o.text.length ? o.text : ' '));
      return r;
    }
    function sRow(l, r) {
      var row = el('div', 'drow split'), lc = l ? 'c-' + l.t : 'c-empty', rc = r ? 'c-' + r.t : 'c-empty';
      row.appendChild(cell('no ' + lc, l && l.a ? String(l.a) : ''));
      row.appendChild(cell('tx ' + lc, l ? (l.text.length ? l.text : ' ') : ''));
      row.appendChild(cell('no ' + rc, r && r.b ? String(r.b) : ''));
      row.appendChild(cell('tx ' + rc, r ? (r.text.length ? r.text : ' ') : ''));
      return row;
    }
    var i = 0;
    while (i < items.length) {
      var it = items[i];
      if (it.fold) {
        (function (f) {
          var b = el('button', 'fold', '⋯ ' + plural(f.count, 'unchanged line', 'unchanged lines') + ' · Show'); b.type = 'button';
          b.addEventListener('click', function () { state.expanded[f.id] = true; renderDiff(host); });
          host.appendChild(b);
        })(it);
        i++; continue;
      }
      if (!split) { host.appendChild(uRow(it)); i++; continue; }
      if (it.t === 'ctx') { host.appendChild(sRow(it, it)); i++; continue; }
      var dels = [], adds = [];
      while (i < items.length && !items[i].fold && items[i].t !== 'ctx') {
        if (items[i].t === 'del') dels.push(items[i]); else adds.push(items[i]);
        i++;
      }
      for (var k = 0, len = Math.max(dels.length, adds.length); k < len; k++) host.appendChild(sRow(dels[k] || null, adds[k] || null));
    }
  }

  /* ---------- results ---------- */
  function renderResults() {
    var review = state.review, out = $('out');
    out.textContent = '';
    var v = C.verdictOf(review.issues), counts = v.c;

    /* verdict */
    var box = el('div', 'verdict'), top = el('div', 'verdict-top');
    top.appendChild(el('span', 'vbadge ' + v.k, v.t));
    if (review.language) top.appendChild(el('span', 'lineref', review.language));
    var vact = el('div', 'actions');
    vact.appendChild(btn('Export report', 'btn small', function () {
      downloadFile(baseName() + '-review.md', C.toMarkdown(review, fileName), 'text/markdown;charset=utf-8');
    }));
    top.appendChild(vact);
    box.appendChild(top);
    if (review.summary) box.appendChild(el('p', null, review.summary));
    if (review.issues.length) {
      var chips = el('div', 'chips');
      [['error', 'error', 'errors'], ['warning', 'warning', 'warnings'], ['suggestion', 'better way', 'better ways']].forEach(function (p) {
        if (!counts[p[0]]) return;
        var b = el('button', 'chip ' + p[0], plural(counts[p[0]], p[1], p[2])); b.type = 'button';
        b.setAttribute('aria-pressed', state.filter === p[0] ? 'true' : 'false');
        b.title = state.filter === p[0] ? 'Show all findings' : 'Show only ' + p[2];
        b.addEventListener('click', function () { state.filter = state.filter === p[0] ? 'all' : p[0]; renderResults(); });
        chips.appendChild(b);
      });
      box.appendChild(chips);
    }
    out.appendChild(box);

    /* tabs */
    var tabs = el('div', 'tabs'); tabs.setAttribute('role', 'tablist');
    var panels = {};
    function addTab(key, label, n) {
      var b = el('button', 'tab', label); b.type = 'button';
      b.setAttribute('role', 'tab'); b.id = 'tab-' + key; b.setAttribute('aria-controls', 'panel-' + key);
      var count = el('span', 'count', n == null ? '' : String(n));
      b.appendChild(count);
      b.addEventListener('click', function () { select(key); });
      tabs.appendChild(b);
      var p = el('div', 'body'); p.id = 'panel-' + key; p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', b.id);
      panels[key] = { tab: b, panel: p, count: count };
      return p;
    }
    function select(key) {
      state.tab = key;
      Object.keys(panels).forEach(function (k) {
        var on = k === key;
        panels[k].tab.setAttribute('aria-selected', on ? 'true' : 'false');
        panels[k].panel.hidden = !on;
      });
    }
    var shown = review.issues.filter(function (it) { return state.filter === 'all' || it.severity === state.filter; });

    /* issues */
    var pI = addTab('issues', 'Issues', review.issues.length);
    if (!shown.length) pI.appendChild(el('p', 'note', review.issues.length ? 'No findings match this filter.' : 'CodeGuard found nothing to fix in this code.'));
    shown.forEach(function (it) {
      var card = el('article', 'issue ' + it.severity), head = el('div', 'issue-head');
      head.appendChild(el('span', 'pill ' + it.severity, C.SEVERITY_LABEL[it.severity]));
      head.appendChild(el('h3', null, it.title));
      if (it.fix === null) head.appendChild(el('span', 'tag', 'No automatic fix'));
      head.appendChild(el('span', 'lineref', it.startLine === it.endLine ? 'Line ' + it.startLine : 'Lines ' + it.startLine + '–' + it.endLine));
      card.appendChild(head);
      if (it.explanation) card.appendChild(el('p', null, it.explanation));
      var pair = el('div', 'pair');
      var f1 = el('figure', 'before'); f1.appendChild(el('figcaption', null, 'Your code'));
      var c1 = el('pre', 'code'); c1.textContent = it.original; f1.appendChild(c1); pair.appendChild(f1);
      if (typeof it.fix === 'string') {
        var f2 = el('figure', 'after'); f2.appendChild(el('figcaption', null, 'Suggested'));
        var c2 = el('pre', 'code'); c2.textContent = it.fix === '' ? '(delete these lines)' : it.fix; f2.appendChild(c2); pair.appendChild(f2);
      }
      card.appendChild(pair);
      var act = el('div', 'actions');
      act.appendChild(btn('Show in code', 'btn small', function () { select('inline'); focusLines(it.startLine, it.endLine); }));
      if (it.fix) act.appendChild(btn('Copy fix', 'btn small', function (e) { copyText(it.fix, e.currentTarget); }));
      card.appendChild(act);
      pI.appendChild(card);
    });

    /* inline review */
    var pR = addTab('inline', 'Inline review', null);
    pR.appendChild(el('p', 'note', 'Flagged lines are tinted by severity, with the review comment right below them.'));
    var worst = {}, byEnd = {};
    shown.forEach(function (it) {
      for (var l = it.startLine; l <= it.endLine; l++) if (!worst[l] || C.RANK[it.severity] > C.RANK[worst[l]]) worst[l] = it.severity;
      (byEnd[it.endLine] = byEnd[it.endLine] || []).push(it);
    });
    var rv = el('div', 'rv'); rv.id = 'rv';
    state.lines.forEach(function (line, idx) {
      var n = idx + 1, row = el('div', 'rl' + (worst[n] ? ' ' + worst[n] : ''));
      row.setAttribute('data-line', String(n));
      row.appendChild(el('span', 'n', String(n)));
      row.appendChild(el('span', 't', line.length ? line : ' '));
      rv.appendChild(row);
      if (byEnd[n]) {
        var wrap = el('div', 'cmt-wrap');
        byEnd[n].forEach(function (it) {
          var c = el('div', 'cmt'), h = el('div', 'issue-head');
          h.appendChild(el('span', 'pill ' + it.severity, C.SEVERITY_LABEL[it.severity]));
          h.appendChild(el('h3', null, it.title));
          c.appendChild(h);
          if (it.explanation) c.appendChild(el('p', null, it.explanation));
          if (it.fix) {
            var pre = el('pre', 'code'); pre.textContent = it.fix; c.appendChild(pre);
            var a2 = el('div', 'actions');
            a2.appendChild(btn('Copy fix', 'btn small', function (e) { copyText(it.fix, e.currentTarget); }));
            c.appendChild(a2);
          }
          wrap.appendChild(c);
        });
        rv.appendChild(wrap);
      }
    });
    pR.appendChild(rv);

    /* fix all */
    var pF = addTab('fix', 'Fix all', null);
    function paintFix(focusId) {
      pF.textContent = '';
      var fixable = review.issues.filter(function (i) { return typeof i.fix === 'string'; });
      if (!fixable.length) {
        panels.fix.count.textContent = '';
        pF.appendChild(el('p', 'note', review.issues.length ? 'None of these findings come with a code change, so there is no corrected file. Read the explanations on the Issues tab.' : 'Nothing to change. Your file is already clean.'));
        return;
      }
      var changed = state.stats.add + state.stats.del > 0;
      panels.fix.count.textContent = changed ? '+' + state.stats.add + ' −' + state.stats.del : '0';

      var details = el('details', 'fixlist'); details.open = true;
      var included = fixable.filter(function (i) { return !state.skip[i.id]; }).length;
      details.appendChild(el('summary', null, 'Fixes included: ' + included + ' of ' + fixable.length));
      fixable.forEach(function (it) {
        var row = el('div', 'fixrow'), id = 'fx-' + it.id;
        var cb = el('input'); cb.type = 'checkbox'; cb.id = id; cb.checked = !state.skip[it.id];
        cb.addEventListener('change', function () {
          if (cb.checked) delete state.skip[it.id]; else state.skip[it.id] = true;
          recompute(state);
          paintFix(id);
        });
        var lab = el('label', 'fmain'); lab.setAttribute('for', id);
        lab.appendChild(el('span', 'pill ' + it.severity, C.SEVERITY_LABEL[it.severity]));
        lab.appendChild(el('span', 'ft', it.title));
        row.appendChild(cb);
        row.appendChild(lab);
        row.appendChild(el('span', 'lineref', it.startLine === it.endLine ? 'Line ' + it.startLine : 'Lines ' + it.startLine + '–' + it.endLine));
        if (state.fix.conflicted.indexOf(it.id) !== -1) row.appendChild(el('span', 'fxnote', 'Skipped: overlaps another fix. Untick the other fix to use this one.'));
        details.appendChild(row);
      });
      pF.appendChild(details);

      var tool = el('div', 'dtool');
      var st = el('span', 'stat');
      st.appendChild(el('span', 'a', '+' + state.stats.add)); st.appendChild(document.createTextNode(' '));
      st.appendChild(el('span', 'd', '−' + state.stats.del)); st.appendChild(document.createTextNode(' lines changed'));
      tool.appendChild(st);
      if (changed) {
        var host = el('div', 'dt');
        var seg = el('div', 'seg'), bu = btn('Unified', null), bs = btn('Split', null);
        function syncSeg() { bu.setAttribute('aria-pressed', state.diffMode === 'unified' ? 'true' : 'false'); bs.setAttribute('aria-pressed', state.diffMode === 'split' ? 'true' : 'false'); }
        bu.addEventListener('click', function () { state.diffMode = 'unified'; syncSeg(); renderDiff(host); });
        bs.addEventListener('click', function () { state.diffMode = 'split'; syncSeg(); renderDiff(host); });
        seg.appendChild(bu); seg.appendChild(bs); tool.appendChild(seg);
        var fixedText = state.fix.lines.join('\n');
        tool.appendChild(btn('Copy corrected file', 'btn small', function (e) { copyText(fixedText, e.currentTarget); }));
        tool.appendChild(btn('Download', 'btn small', function () {
          downloadFile(baseName() + '-fixed.' + C.fileExt(fileName, review.language), fixedText + '\n');
        }));
        tool.appendChild(btn('Use as my code', 'btn small', function () { useFixed(fixedText); }));
        pF.appendChild(tool);
        syncSeg(); renderDiff(host);
        pF.appendChild(host);
      } else {
        pF.appendChild(tool);
        pF.appendChild(el('p', 'note', 'No fixes are selected, so the file is unchanged. Tick a fix above to see the diff.'));
      }
      if (focusId) { var f = document.getElementById(focusId); if (f) f.focus(); }
    }
    paintFix();

    out.appendChild(tabs);
    Object.keys(panels).forEach(function (k) { out.appendChild(panels[k].panel); });
    select(state.tab);
  }

  function focusLines(a, b) {
    var rv = $('rv'); if (!rv) return;
    var first = null;
    for (var l = a; l <= b; l++) {
      var r = rv.querySelector('[data-line="' + l + '"]');
      if (!r) continue;
      if (!first) first = r;
      r.classList.add('flash');
      (function (row) { setTimeout(function () { row.classList.remove('flash'); }, 2200); })(r);
    }
    if (first && first.scrollIntoView) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function useFixed(text) {
    prevCode = $('code').value;
    $('code').value = text;
    updateMeta(); showEmpty();
    setStatus('Corrected file loaded into the editor. Press Check code to review it again.', 'ok', true);
  }

  /* ---------- input handling ---------- */
  function loadFile(file) {
    if (!file) return;
    if (file.size > 1000000) { setStatus('That file is over 1 MB. Paste the part you want checked instead.', 'error'); return; }
    var r = new FileReader();
    r.onload = function () {
      var t = String(r.result || '');
      if (t.indexOf('\u0000') !== -1) { setStatus('That looks like a binary file, not source code.', 'error'); return; }
      $('code').value = t; fileName = file.name;
      var m = /\.([A-Za-z0-9]+)$/.exec(file.name);
      setLang((m && C.EXT_TO_LANG[m[1].toLowerCase()]) || 'auto');
      updateMeta(); showEmpty();
      var max = (cfg && cfg.maxChars) || C.MAX_CHARS;
      setStatus('Loaded ' + file.name + '.' + (t.length > max ? ' It is longer than ' + max.toLocaleString() + ' characters, so only the first part will be reviewed.' : ' Press Check code.'), 'ok');
    };
    r.onerror = function () { setStatus('That file could not be read.', 'error'); };
    r.readAsText(file);
  }

  function loadSample(key) {
    var s = SAMPLES[key];
    if (!s) return;
    $('code').value = s.code;
    fileName = s.name;
    setLang(s.lang);
    updateMeta();
    showEmpty();
    setStatus('Loaded ' + s.name + '. Press Check code, or replace it with your own.');
  }

  function wire() {
    $('upload').addEventListener('click', function () { $('file').click(); });
    $('file').addEventListener('change', function (e) { loadFile(e.target.files && e.target.files[0]); e.target.value = ''; });
    $('sampleSelect').addEventListener('change', function (e) {
      if (e.target.value) loadSample(e.target.value);
      e.target.value = '';
    });
    $('wrapToggle').addEventListener('click', function () {
      var on = $('code').classList.toggle('wrapped');
      $('wrapToggle').setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $('copyCode').addEventListener('click', function () {
      var val = $('code').value;
      if (val) copyText(val, $('copyCode'));
    });
    $('example').addEventListener('click', function () { loadSample('js'); });
    $('clear').addEventListener('click', function () {
      $('code').value = ''; fileName = ''; setLang('auto'); updateMeta(); showEmpty(); setStatus(''); $('code').focus();
    });
    $('undo').addEventListener('click', function () {
      if (prevCode == null) return;
      $('code').value = prevCode; prevCode = null; updateMeta(); showEmpty();
      setStatus('Restored your original code.');
    });
    $('code').addEventListener('input', updateMeta);
    $('code').addEventListener('keydown', function (e) {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      var ta = $('code');
      var start = ta.selectionStart, end = ta.selectionEnd, val = ta.value;
      if (start === end && !e.shiftKey) {
        ta.setRangeText('  ', start, end, 'end');
      } else {
        var lineStart = val.lastIndexOf('\n', start - 1) + 1;
        var lineEnd = val.indexOf('\n', end);
        if (lineEnd === -1) lineEnd = val.length;
        var block = val.slice(lineStart, lineEnd);
        var lines = block.split('\n');
        var updated = lines.map(function (ln) {
          if (e.shiftKey) return ln.replace(/^(?:  |\t)/, '');
          return '  ' + ln;
        }).join('\n');
        ta.setRangeText(updated, lineStart, lineEnd, 'select');
      }
      updateMeta();
    });
    $('code').addEventListener('scroll', function () { $('gutter').scrollTop = $('code').scrollTop; });
    $('run').addEventListener('click', run);
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!running) run(); }
    });
    $('expand').addEventListener('click', function () {
      var wide = $('grid').classList.toggle('wide');
      $('expand').textContent = wide ? 'Show editor' : 'Expand review';
      $('expand').setAttribute('aria-pressed', wide ? 'true' : 'false');
    });

    var ed = $('editor');
    ['dragenter', 'dragover'].forEach(function (ev) { ed.addEventListener(ev, function (e) { e.preventDefault(); ed.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { ed.addEventListener(ev, function (e) { e.preventDefault(); ed.classList.remove('drag'); }); });
    ed.addEventListener('drop', function (e) { loadFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });

    $('histBtn').addEventListener('click', function () { setHistOpen($('histPanel').hidden); });
    var clearTimer = null;
    $('clearHist').addEventListener('click', function () {
      var b = $('clearHist');
      if (b.getAttribute('data-armed') === '1') {
        clearTimeout(clearTimer); b.removeAttribute('data-armed'); b.textContent = 'Clear history';
        lsDel(HKEY); renderHistory();
        return;
      }
      b.setAttribute('data-armed', '1'); b.textContent = 'Click again to clear';
      clearTimer = setTimeout(function () { b.removeAttribute('data-armed'); b.textContent = 'Clear history'; }, 3000);
    });

    $('gate').addEventListener('submit', function (e) {
      e.preventDefault();
      var v = $('accessCode').value.trim();
      if (!v) return;
      lsSet(AKEY, v);
      $('accessCode').value = '';
      showGate(false);
      run();
    });

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault(); installEvt = e; $('install').hidden = false;
    });
    window.addEventListener('appinstalled', function () { installEvt = null; $('install').hidden = true; });
    $('install').addEventListener('click', async function () {
      if (!installEvt) return;
      installEvt.prompt();
      try { await installEvt.userChoice; } catch (e) { /* dismissed */ }
      installEvt = null; $('install').hidden = true;
    });
  }

  /* ---------- start ---------- */
  wire();
  $('code').value = EXAMPLE;
  fileName = 'scores.js';
  setLang('JavaScript');
  updateMeta(); showEmpty(); renderHistory(); updateRunState();
  loadConfig();
})();
