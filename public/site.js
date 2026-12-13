/* Landing page interactive demos: tabbed hero preview and diff view switcher. */
(function () {
  'use strict';

  var DEMOS = {
    js: {
      file: 'scores.js',
      verdict: 'Changes requested',
      verdictClass: 'error',
      chips: [
        { cls: 'error', text: '3 errors' },
        { cls: 'warning', text: '1 warning' },
        { cls: 'suggestion', text: '1 better way' }
      ],
      issue: {
        sevClass: 'error',
        sevLabel: 'Error',
        title: 'Loop reads past the end of the array',
        line: 'Line 3',
        desc: 'i <= scores.length runs one step too far, so scores[i] is undefined on the last pass and total becomes NaN.',
        delNo: '3',
        delCode: '  for (var i = 0; i <= scores.length; i++) {',
        addNo: '3',
        addCode: '  for (let i = 0; i < scores.length; i++) {'
      },
      more: [
        { cls: 'error', label: 'Error', title: 'Fetch response is never awaited', line: 'Line 10' },
        { cls: 'error', label: 'Error', title: 'Assignment (=) used instead of comparison (===)', line: 'Line 12' }
      ],
      stats: { add: '+6', del: '−6', note: '5 of 5 fixes included' }
    },
    py: {
      file: 'auth.py',
      verdict: 'Changes requested',
      verdictClass: 'error',
      chips: [
        { cls: 'error', text: '2 errors' },
        { cls: 'warning', text: '1 warning' }
      ],
      issue: {
        sevClass: 'error',
        sevLabel: 'Error',
        title: 'Mutable default argument shared across calls',
        line: 'Line 4',
        desc: 'Using roles=[] as a default parameter shares the same list across every call that omits roles, leaking permissions.',
        delNo: '4',
        delCode: 'def create_user(name, roles=[]):',
        addNo: '4',
        addCode: 'def create_user(name, roles=None):'
      },
      more: [
        { cls: 'error', label: 'Error', title: 'Plaintext password compared with == instead of hmac.compare_digest', line: 'Line 14' },
        { cls: 'warning', label: 'Warning', title: 'Bare except swallows KeyboardInterrupt and SystemExit', line: 'Line 19' }
      ],
      stats: { add: '+5', del: '−3', note: '3 of 3 fixes included' }
    },
    sql: {
      file: 'users.sql',
      verdict: '1 warning',
      verdictClass: 'warning',
      chips: [
        { cls: 'warning', text: '1 warning' },
        { cls: 'suggestion', text: '1 better way' }
      ],
      issue: {
        sevClass: 'warning',
        sevLabel: 'Warning',
        title: 'UPDATE without WHERE modifies every row',
        line: 'Line 2',
        desc: 'Running UPDATE accounts SET status = \'inactive\' without a WHERE clause will deactivate every account in the table.',
        delNo: '2',
        delCode: "UPDATE accounts SET status = 'inactive';",
        addNo: '2',
        addCode: "UPDATE accounts SET status = 'inactive' WHERE last_login < NOW() - INTERVAL '180 days';"
      },
      more: [
        { cls: 'suggestion', label: 'Better way', title: 'Specify explicit columns instead of SELECT *', line: 'Line 5' }
      ],
      stats: { add: '+2', del: '−2', note: '2 of 2 fixes included' }
    }
  };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function renderHeroDemo(key) {
    var d = DEMOS[key];
    if (!d) return;
    var root = document.getElementById('heroDemoBody');
    var verdict = document.getElementById('heroVerdict');
    var stats = document.getElementById('heroStats');
    var note = document.getElementById('heroNote');
    if (!root || !verdict || !stats || !note) return;

    verdict.className = 'vbadge ' + d.verdictClass;
    verdict.textContent = d.verdict;

    root.textContent = '';

    var chips = el('div', 'chips');
    d.chips.forEach(function (c) { chips.appendChild(el('span', 'chip ' + c.cls, c.text)); });
    root.appendChild(chips);

    var art = el('article', 'issue ' + d.issue.sevClass);
    var head = el('div', 'issue-head');
    head.appendChild(el('span', 'pill ' + d.issue.sevClass, d.issue.sevLabel));
    head.appendChild(el('h3', null, d.issue.title));
    head.appendChild(el('span', 'lineref', d.issue.line));
    art.appendChild(head);
    art.appendChild(el('p', null, d.issue.desc));

    var dt = el('div', 'dt');
    var r1 = el('div', 'drow');
    r1.appendChild(el('span', 'no c-del', d.issue.delNo));
    r1.appendChild(el('span', 'no c-del', ''));
    r1.appendChild(el('span', 'sg c-del', '−'));
    r1.appendChild(el('span', 'tx c-del', d.issue.delCode));
    var r2 = el('div', 'drow');
    r2.appendChild(el('span', 'no c-add', ''));
    r2.appendChild(el('span', 'no c-add', d.issue.addNo));
    r2.appendChild(el('span', 'sg c-add', '+'));
    r2.appendChild(el('span', 'tx c-add', d.issue.addCode));
    dt.appendChild(r1);
    dt.appendChild(r2);
    art.appendChild(dt);
    root.appendChild(art);

    var more = el('div', 'demo-more');
    d.more.forEach(function (m) {
      var row = el('div', 'demo-row');
      row.appendChild(el('span', 'pill ' + m.cls, m.label));
      row.appendChild(el('span', 't', m.title));
      row.appendChild(el('span', 'lineref', m.line));
      more.appendChild(row);
    });
    root.appendChild(more);

    stats.textContent = '';
    stats.appendChild(el('span', 'a', d.stats.add));
    stats.appendChild(document.createTextNode(' '));
    stats.appendChild(el('span', 'd', d.stats.del));
    note.textContent = d.stats.note;
  }

  function initHeroTabs() {
    var tabs = document.querySelectorAll('[data-demo-tab]');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () {
        var key = this.getAttribute('data-demo-tab');
        for (var j = 0; j < tabs.length; j++) {
          var active = tabs[j] === this;
          tabs[j].setAttribute('aria-selected', active ? 'true' : 'false');
        }
        renderHeroDemo(key);
      });
    }
  }

  function initDiffSwitch() {
    var splitBtn = document.getElementById('showcaseSplitBtn');
    var unifiedBtn = document.getElementById('showcaseUnifiedBtn');
    var splitView = document.getElementById('showcaseSplit');
    var unifiedView = document.getElementById('showcaseUnified');
    if (!splitBtn || !unifiedBtn || !splitView || !unifiedView) return;

    function setMode(mode) {
      var isSplit = mode === 'split';
      splitBtn.setAttribute('aria-pressed', isSplit ? 'true' : 'false');
      unifiedBtn.setAttribute('aria-pressed', isSplit ? 'false' : 'true');
      splitView.hidden = !isSplit;
      unifiedView.hidden = isSplit;
    }

    splitBtn.addEventListener('click', function () { setMode('split'); });
    unifiedBtn.addEventListener('click', function () { setMode('unified'); });
  }

  function init() {
    initHeroTabs();
    initDiffSwitch();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
