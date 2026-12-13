'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../public/core.js');

const lines = ['function f(a) {', '  var t = 0;', '  for (var i = 0; i <= a.length; i++) t += a[i];', '  return t / a.length', '}'];

test('toLines drops one trailing newline and normalizes CRLF', () => {
  assert.deepEqual(core.toLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(core.toLines('a\n\nb'), ['a', '', 'b']);
  assert.deepEqual(core.toLines(''), ['']);
});

test('extractJson handles fences, prose and garbage', () => {
  assert.deepEqual(core.extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(core.extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(core.extractJson('Here you go: {"a":1} done'), { a: 1 });
  assert.throws(() => core.extractJson('no json here'), /not_json/);
});

test('normalizeResult clamps ranges, derives original text and drops no-op fixes', () => {
  const r = core.normalizeResult({
    language: 'JavaScript', summary: 'x',
    issues: [
      { startLine: 3, endLine: 99, severity: 'error', title: 'Loop', explanation: 'e', fix: '  for (var i = 0; i < a.length; i++) t += a[i];\n' },
      { startLine: 0, endLine: -4, severity: 'nonsense', title: 'Odd', explanation: '', fix: lines[0] },
      { startLine: 4, endLine: 4, severity: 'suggestion', title: 'Advice', fix: null },
      'junk', null
    ]
  }, lines);
  assert.equal(r.issues.length, 3);
  const [first, second, third] = r.issues;
  assert.equal(first.startLine, 1); assert.equal(first.endLine, 1); assert.equal(first.severity, 'warning');
  assert.equal(first.fix, null, 'a fix identical to the original is dropped');
  assert.equal(second.startLine, 3); assert.equal(second.endLine, 5);
  assert.equal(second.original, lines.slice(2, 5).join('\n'));
  assert.ok(!second.fix.endsWith('\n'));
  assert.equal(third.fix, null);
  assert.deepEqual(r.issues.map((i) => i.id), [1, 2, 3]);
});

test('normalizeResult rejects non-objects', () => {
  assert.throws(() => core.normalizeResult(null, lines), /bad_shape/);
  assert.throws(() => core.normalizeResult('text', lines), /bad_shape/);
});

test('applyFixes swaps ranges, supports deletion, skips overlaps and honours skip ids', () => {
  const issues = [
    { id: 1, startLine: 2, endLine: 2, fix: '  let t = 0;' },
    { id: 2, startLine: 3, endLine: 3, fix: '  for (let i = 0; i < a.length; i++) t += a[i];' },
    { id: 3, startLine: 3, endLine: 4, fix: '  return 0;' },
    { id: 4, startLine: 5, endLine: 5, fix: '' },
    { id: 5, startLine: 1, endLine: 1, fix: null }
  ];
  const all = core.applyFixes(lines, issues);
  assert.deepEqual(all.applied, [1, 2, 4]);
  assert.deepEqual(all.conflicted, [3]);
  assert.deepEqual(all.lines, ['function f(a) {', '  let t = 0;', '  for (let i = 0; i < a.length; i++) t += a[i];', '  return t / a.length']);
  const skipped = core.applyFixes(lines, issues, { 2: true });
  assert.deepEqual(skipped.applied, [1, 3, 4]);
  assert.deepEqual(skipped.conflicted, []);
  assert.deepEqual(skipped.lines, ['function f(a) {', '  let t = 0;', '  return 0;']);
  assert.deepEqual(core.applyFixes(lines, []).lines, lines);
});

test('applyFixes can expand one line into several', () => {
  const out = core.applyFixes(['a', 'b', 'c'], [{ id: 1, startLine: 2, endLine: 2, fix: 'b1\nb2' }]);
  assert.deepEqual(out.lines, ['a', 'b1', 'b2', 'c']);
});

test('diffLines reports adds, deletes and context with correct numbers', () => {
  const ops = core.diffLines(['a', 'b', 'c', 'd', 'e'], ['a', 'B', 'c', 'd', 'x', 'e']);
  assert.deepEqual(ops.map((o) => (o.t === 'ctx' ? ' ' : o.t === 'add' ? '+' : '-') + o.text), [' a', '-b', '+B', ' c', ' d', '+x', ' e']);
  assert.deepEqual(core.diffStats(ops), { add: 2, del: 1 });
  const last = ops[ops.length - 1];
  assert.equal(last.a, 5); assert.equal(last.b, 6);
  assert.equal(core.diffLines(['x'], ['x']).every((o) => o.t === 'ctx'), true);
});

test('diffItems folds long unchanged stretches and expands on request', () => {
  const a = Array.from({ length: 30 }, (_, i) => 'l' + i);
  const b = a.slice(); b[15] = 'changed';
  const ops = core.diffLines(a, b);
  const folded = core.diffItems(ops, {});
  assert.equal(folded.filter((x) => x.fold).length, 2);
  const expanded = {};
  folded.filter((x) => x.fold).forEach((x) => { expanded[x.id] = true; });
  const open = core.diffItems(ops, expanded);
  assert.equal(open.filter((x) => x.fold).length, 0);
  assert.equal(open.length, ops.length, 'expanding every fold shows every line');
});

test('verdictOf ranks by worst severity', () => {
  assert.equal(core.verdictOf([]).k, 'ok');
  assert.equal(core.verdictOf([{ severity: 'suggestion' }]).k, 'suggestion');
  assert.equal(core.verdictOf([{ severity: 'suggestion' }, { severity: 'warning' }]).k, 'warning');
  assert.equal(core.verdictOf([{ severity: 'warning' }, { severity: 'error' }]).k, 'error');
});

test('toMarkdown uses fences longer than any backticks inside the code', () => {
  const md = core.toMarkdown({ language: 'JavaScript', summary: 's', issues: [
    { severity: 'error', startLine: 1, endLine: 2, title: 'T', explanation: 'E', original: 'x = ```a```', fix: 'y' }
  ] }, 'a.js');
  assert.match(md, /# CodeGuard review: a\.js/);
  assert.match(md, /````\nx = ```a```\n````/);
  assert.match(md, /Lines 1-2/);
});

test('fileExt prefers the file name, then the language', () => {
  assert.equal(core.fileExt('App.TSX', 'JavaScript'), 'tsx');
  assert.equal(core.fileExt('', 'Python'), 'py');
  assert.equal(core.fileExt('', 'Klingon'), 'txt');
});

test('buildUserPrompt numbers every line and states the language', () => {
  const p = core.buildUserPrompt(['a', 'b'], 'Go');
  assert.match(p, /Language: Go\./);
  assert.match(p, /<code>\n1\| a\n2\| b\n<\/code>/);
  assert.match(core.buildUserPrompt(['a'], 'auto'), /detect it/);
});
