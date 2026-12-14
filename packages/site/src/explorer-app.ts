import { type Chrome, type Html, markup, shell } from "./html.js";
import { EXPLORER_FILE } from "./explorer.js";

/** The explorer page's path from the site's root. */
export const EXPLORER_PAGE = "files.html";
export const EXPLORER_SCRIPT_FILE = "explorer.js";
export const EXPLORER_STYLE_FILE = "explorer.css";

/**
 * The explorer's page. The app in `explorer.js` is the same on every pod; it reads `explorer.json` and fetches a node's
 * own file (`pod/<path>`, `queries/<path>`) when the node opens. Everything it shows is rows in tables, as the data
 * object holds them. The app is a string, not a module compiled with the package, because the page loads it as it is:
 * it holds no backtick and no `${`.
 */
export function explorerPage(title: string, chrome: Chrome, nav: Html): Html {
  return shell({
    chrome,
    title: `Explorer · ${title}`,
    stylesheet: "site.css",
    head: markup`<link rel="stylesheet" href="${EXPLORER_STYLE_FILE}">
`,
    bodyClass: "explorer",
    nav,
    main: markup`<div id="explorer" data-data="${EXPLORER_FILE}"><p class="loading">Loading ${title}.</p></div>
<noscript><p>The explorer needs script. The pod's files are listed in <a href="${EXPLORER_FILE}">${EXPLORER_FILE}</a>.</p></noscript>
`,
    after: markup`<script src="${EXPLORER_SCRIPT_FILE}"></script>
`,
  });
}

export const EXPLORER_SCRIPT = String.raw`'use strict';
(function () {
var root = document.getElementById('explorer');
var D, F, Q, END, podTree, queryTree, dirs = new Map(), shownAct = -1;
var state = { sel: 'p:', step: 0, open: { 'p:': 1, 'q:': 1 }, pane: 'ins', filter: '' };

function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function term(c) { var t = D.terms[c]; return '<i class="term" title="' + esc((t && t.comment) || c) + '">' + esc((t && t.label) || c) + '</i>'; }
function terms(list) { return (list || []).map(term).join(', '); }
function mono(s) { return '<span class="mono">' + esc(s) + '</span>'; }
function yes(b) { return b === true ? 'yes' : b === false ? 'no' : ''; }
function td(label, html) { return '<td data-label="' + esc(label) + '">' + (html == null || html === '' || html === false ? '—' : html) + '</td>'; }
/* a table of rows of cells already written as HTML, or a line saying there are none */
function table(head, rows) {
  if (!rows.length) return '<p class="none">None.</p>';
  return '<div class="tw-x"><table><thead><tr>' + head.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c, k) { return td(head[k], c); }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
}
/* one thing's facts, a row each, leaving out those it has none of */
function facts(pairs) { return table(['', ''], pairs.filter(function (p) { return p[1] != null && p[1] !== '' && p[1] !== false; })); }
function section(title, body) { return '<h3>' + esc(title) + '</h3>' + body; }
function cells(list) { return list.map(function (c) { return esc(c).replace(/\n/g, '<br>'); }); }

function exists(f) { return f.writer <= state.step; }
function isNew(f) { return f.writer === state.step && state.step > 0; }
function fileId(i) { return 'p:' + D.files[i].path; }
function queryId(i) { return 'q:' + D.queries[i].path; }
function ref(id, text) { return '<a class="ref" data-go="' + esc(id) + '">' + esc(text) + '</a>'; }
function fileRef(i) { var f = D.files[i]; return ref(fileId(i), f.path) + (f.label ? ' <span class="lbl">' + esc(f.label) + '</span>' : ''); }
function queryRef(i) { return ref(queryId(i), D.queries[i].path); }
function entryRef(i) { var en = D.entries[i]; return ref('e:' + i, en.name || en.id); }
function memberRef(m) { return typeof m === 'number' ? fileRef(m) : mono(m); }
function actRef(i) { var r = D.log[i]; return '<a data-step="' + i + '">' + i + (r.time ? ' · ' + esc(r.time) : '') + '</a>'; }

/* the two trees: a folder is { id, name, dirs: Map, files: [] } */
function makeTree(items, pathOf, prefix) {
  var top = { id: prefix, name: '', dirs: new Map(), files: [] };
  items.forEach(function (it) {
    var parts = pathOf(it).split('/'), base = parts.pop(), d = top, id = prefix;
    parts.forEach(function (s) {
      id += s + '/';
      if (!d.dirs.has(s)) d.dirs.set(s, { id: id, name: s, dirs: new Map(), files: [] });
      d = d.dirs.get(s);
    });
    d.files.push({ it: it, base: base });
  });
  return top;
}
function indexDirs(d) { dirs.set(d.id, d); d.dirs.forEach(indexDirs); }
function allFiles(d) {
  var out = d.files.map(function (x) { return x.it; });
  d.dirs.forEach(function (s) { out = out.concat(allFiles(s)); });
  return out;
}
function byName(a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; }
function row(id, depth, cls, twisty, name, label, right) {
  return '<div class="row ' + cls + (state.sel === id ? ' sel' : '') + '" data-go="' + esc(id) + '" style="padding-left:' + (6 + depth * 14) + 'px" title="' + esc(id.slice(2)) + '">' +
    '<span class="tw"' + (twisty ? ' data-tw="' + esc(id) + '"' : '') + '>' + twisty + '</span><span class="nm">' + name + '</span><span class="lb">' + esc(label || '') + '</span>' + (right || '') + '</div>';
}
function treeHtml() {
  var out = [], flt = state.filter.trim().toLowerCase();
  function walk(d, depth, isQuery) {
    Array.from(d.dirs.values()).sort(byName).forEach(function (sub) {
      var vis = isQuery ? allFiles(sub) : allFiles(sub).filter(exists);
      if (!vis.length) return;
      var open = state.open[sub.id];
      out.push(row(sub.id, depth, 'dir', open ? '▾' : '▸', esc(sub.name) + '/', '', (!isQuery && vis.some(isNew) ? '<span class="dot"></span>' : '') + '<span class="ct">' + vis.length + '</span>'));
      if (open) walk(sub, depth + 1, isQuery);
    });
    d.files.slice().sort(function (a, b) { return a.base < b.base ? -1 : a.base > b.base ? 1 : 0; }).forEach(function (x) {
      if (isQuery) out.push(row('q:' + x.it.path, depth, 'file', '', esc(x.base), '', ''));
      else if (exists(x.it)) out.push(row('p:' + x.it.path, depth, 'file', '', esc(x.base), x.it.label, isNew(x.it) ? '<span class="dot"></span>' : ''));
    });
  }
  out.push('<div class="root-h' + (state.sel === 'p:' ? ' sel' : '') + '" data-go="p:"><span class="tw" data-tw="p:">' + (state.open['p:'] ? '▾' : '▸') + '</span><span class="nm">' + esc(D.pod.address) + '</span><small>' + D.files.filter(exists).length + '</small></div>');
  if (flt) D.files.forEach(function (f) { if (exists(f) && (f.path.toLowerCase().indexOf(flt) >= 0 || (f.label || '').toLowerCase().indexOf(flt) >= 0)) out.push(row('p:' + f.path, 0, 'file', '', esc(f.path), f.label, '')); });
  else if (state.open['p:']) walk(podTree, 0, false);
  out.push('<div class="root-h' + (state.sel === 'q:' ? ' sel' : '') + '" data-go="q:"><span class="tw" data-tw="q:">' + (state.open['q:'] ? '▾' : '▸') + '</span><span class="nm">queries/</span><small>' + D.queries.length + '</small></div>');
  if (flt) D.queries.forEach(function (q) { if (q.path.toLowerCase().indexOf(flt) >= 0) out.push(row('q:' + q.path, 0, 'file', '', esc(q.path), '', '')); });
  else if (state.open['q:']) { var top = queryTree.dirs.get('queries'); if (top) walk(top, 0, true); }
  return out.join('');
}

/* the log: each row of the pod's own history */
function logHtml() {
  return D.log.map(function (r, i) {
    var kit = r.kitSteps.map(function (k) { return '<span class="pill kit' + (k.performed ? '' : ' warn') + '">' + esc(k.name) + '</span>'; }).join('');
    return '<div class="act' + (i === state.step ? ' cur' : '') + (i > state.step ? ' later' : '') + '" data-step="' + i + '">' +
      '<div class="n">' + i + '</div><div><div class="when">' + esc(r.time || '') + '</div>' +
      '<div class="what">' + (r.type ? term(r.type) : esc(r.how)) + (r.label ? ' · ' + esc(r.label) : '') + '</div>' +
      '<div class="meta"><span class="pill new">+' + r.wrote.length + '</span>' + (r.missing.length ? '<span class="pill warn">−' + r.missing.length + '</span>' : '') + kit + '</div></div></div>';
  }).join('');
}

function judgmentRows(list) {
  return table(['judgment', 'verdict', 'by', 'counts'], list.map(function (j) {
    var g = D.files[j].judgment || {};
    return [fileRef(j), g.verdict ? term(g.verdict) : '', esc(g.by), yes(g.counts)];
  }));
}
function rootPanel() {
  var folders = Array.from(podTree.dirs.values()).sort(byName).map(function (d) {
    var all = allFiles(d).filter(exists);
    var cls = D.placements.filter(function (p) { return p.folder && p.folder.indexOf(d.id.slice(2)) === 0 && p['class']; }).map(function (p) { return p['class']; });
    return [ref(d.id, d.name + '/'), String(all.length), terms(cls.filter(function (x, i) { return cls.indexOf(x) === i; }))];
  });
  var h = '<h1>' + esc(D.pod.title) + '</h1><p class="sub mono">' + esc(D.pod.address) + '</p>';
  h += section('Pod', facts([
    ['manifest', fileRef(D.pod.manifest)], ['created', esc(D.pod.created)], ['runtime', esc(D.pod.runtime)],
    ['latest snapshot', D.pod.head && mono(D.pod.head)], ['chain broken at', D.pod.brokenAt && mono(D.pod.brokenAt)],
    ['subject', D.pod.subject && mono(D.pod.subject)],
    ['terms', D.pod.links.terms && '<a href="' + esc(D.pod.links.terms) + '">' + esc(D.pod.links.terms) + '</a>'],
    ['spec', D.pod.links.spec && '<a href="' + esc(D.pod.links.spec) + '">' + esc(D.pod.links.spec) + '</a>']
  ]));
  h += section('Folders', table(['folder', 'files', 'classes'], folders));
  h += section('Entries', table(['entry', 'kind', 'status', 'records', 'judgments between them'], D.entries.map(function (en, i) {
    return [entryRef(i), esc(en.kind), esc(en.status), String(en.members.length + (en.others || []).length), String(en.within.length)];
  })));
  D.reads.forEach(function (r) {
    h += '<h3>' + esc(r.call) + (r.query != null ? ' <span>· ' + queryRef(r.query) + '</span>' : '') + '</h3>' + table(r.columns, r.rows.map(cells));
  });
  h += section('Lenses', table(['judgment', 'everyday', 'export'], D.lenses.map(function (l) { return [memberRef(l.judgment), yes(l.everyday), yes(l.export)]; })));
  h += section('Matcher rules', table(['rule', 'rule list version', 'query', 'found by', 'hash', 'problem'], D.matcherRules.map(function (m) {
    return [term(m.rule), mono(m.version), m.query != null ? queryRef(m.query) : '', esc(m.by), mono(m.hash), esc(m.problem)];
  })));
  h += section('Placements', table(['folder or file', 'class', 'filed with', 'for subjects of', 'title', 'holds records', 'stores bytes'], D.placements.map(function (p) {
    var at = p.folder || p.file || '';
    return [dirs.has('p:' + at) || F.has(at) ? ref('p:' + at, at) : mono(at), p['class'] ? term(p['class']) : '', p.filedWith ? term(p.filedWith) : '', p.forSubjectsOf ? term(p.forSubjectsOf) : '', esc(p.title), yes(p.holdsRecords), yes(p.storesBytes)];
  })));
  h += section('Solid chain', chainHtml());
  if (D.kit) {
    h += section('Kit steps', table(['step', 'when', 'kind', 'act', 'performed', 'wrote'], D.kit.steps.map(function (s) {
      return [esc(s.name), esc(s.when), esc(s.kind), actRef(s.row), yes(s.performed), esc(s.wrote)];
    })));
    h += section('Kit cases', table(['rule', 'example', 'after', 'lens', 'act'], D.kit.cases.map(function (c) {
      return [esc((c.id ? c.id + ' ' : '') + c.rule), esc(c.example), esc(c.after), esc(c.lens), actRef(c.row)];
    })));
  }
  return h;
}
function chainHtml() {
  var rows = [];
  D.chain.forEach(function (hop) {
    hop.triples.forEach(function (t) { rows.push([fileRef(hop.file), term(t.predicate), t.go != null ? fileRef(t.go) : mono(t.object)]); });
    (hop.registrations || []).forEach(function (r) {
      rows.push([fileRef(hop.file), r['class'] ? term(r['class']) : esc(r.title), r.file != null ? fileRef(r.file) : dirs.has('p:' + r.target) ? ref('p:' + r.target, r.target) : mono(r.target)]);
    });
  });
  return table(['file', 'states', 'pointing at'], rows);
}
function dirPanel(id) {
  var d = dirs.get(id), path = id.slice(2);
  if (id.indexOf('q:') === 0) return '<h1 class="path">' + esc(path) + '</h1>' + table(['query', 'form', 'group'], D.queries.map(function (q, i) { return [q, i]; }).filter(function (x) { return x[0].path.indexOf(path) === 0; }).map(function (x) { return [queryRef(x[1]), esc(x[0].form), esc(x[0].group)]; }));
  var vis = allFiles(d).filter(exists);
  return '<h1 class="path">' + esc(path) + '</h1>' + table(['file', 'label', 'kind', 'act'], vis.map(function (f) { var i = D.files.indexOf(f); return [ref(fileId(i), f.path), esc(f.label), esc(f.kind), actRef(f.writer)]; }));
}
function filePanel(f) {
  var i = D.files.indexOf(f), j = f.judgment, n = f.note;
  var h = '<h1 class="path">' + esc(f.path) + '</h1>' + (f.label ? '<p class="sub">' + esc(f.label) + '</p>' : '');
  h += facts([
    ['kind', esc(f.kind)], ['thing', mono(f.thing)], ['types', terms(f.types)], ['filed under', f['class'] && term(f['class'])],
    ['filed with', f.filedWith && term(f.filedWith)], ['bytes', String(f.bytes)], ['act', actRef(f.writer)],
    ['page', f.page && '<a href="' + esc(f.page) + '">' + esc(f.page) + '</a>'], ['handle', esc(f.handle)],
    ['record', f.record != null && fileRef(f.record)], ['entry', f.entry != null && entryRef(f.entry)],
    ['document', f.document != null && fileRef(f.document)]
  ]);
  if (j) {
    var m = j.rule != null ? D.matcherRules[j.rule] : null;
    h += section('Judgment', facts([
      ['verdict', j.verdict && term(j.verdict)], ['by', esc(j.by)], ['justification', j.justification && term(j.justification)],
      ['description', esc(j.description)], ['counts', yes(j.counts)],
      ['rule', m && term(m.rule) + ' · ' + mono(m.version)], ['query', m && m.query != null && queryRef(m.query)], ['problem', m && esc(m.problem)]
    ]));
    h += section('Members', table(['member'], j.members.concat(j.others || []).map(function (x) { return [memberRef(x)]; })));
  }
  if (n) {
    h += section('Note', facts([['motivation', n.motivation && term(n.motivation)], ['text', esc(n.text)]]));
    h += section('About', table(['about'], n.about.concat(n.others || []).map(function (x) { return [memberRef(x)]; })));
  }
  if (f.arrivals) h += section('Arrivals', table(['time', 'revision', 'version', 'act'], f.arrivals.map(function (a) {
    return [esc(a.time), fileRef(a.revision), a.version != null ? fileRef(a.version) : '', actRef(D.files[a.revision].writer)];
  })));
  if (D.chain.some(function (hop) { return hop.file === i; })) h += section('Solid chain', chainHtml());
  h += section('Names', table(['file'], f.names.map(function (x) { return [fileRef(x)]; })));
  h += section('Named by', table(['file'], f.namedBy.map(function (x) { return [fileRef(x)]; })));
  return h + section('File', f.kind === 'bytes' && f.bytes > 20000 ? '<p class="none">' + f.bytes + ' bytes</p>' : '<pre class="code" id="body" data-path="pod/' + esc(f.path) + '">…</pre>');
}
function entryPanel(i) {
  var en = D.entries[i];
  var h = '<h1>' + esc(en.name || en.id) + '</h1>' + facts([
    ['entry', mono(en.id)], ['kind', esc(en.kind)], ['status', esc(en.status)],
    ['page', en.page && '<a href="' + esc(en.page) + '">' + esc(en.page) + '</a>']
  ]);
  h += section('Members', table(['record', 'lead'], en.members.map(function (m) { return [fileRef(m), yes(m === en.lead)]; }).concat((en.others || []).map(function (o) { return [mono(o), '']; }))));
  h += section('Judgments between its members', judgmentRows(en.within));
  return h + section('Judgments naming one member', judgmentRows(en.touching));
}
function queryPanel(q) {
  var i = D.queries.indexOf(q), read = D.reads.find(function (r) { return r.query === i; });
  var h = '<h1 class="path">' + esc(q.path) + '</h1>' + facts([
    ['form', esc(q.form)], ['group', esc(q.group)], ['writes', terms(q.writes)], ['reads', terms(q.reads)],
    ['store call', read && esc(read.call)], ['vocabulary', D.pod.vocabularyBlob && '<a href="' + esc(D.pod.vocabularyBlob + q.path) + '">' + esc(q.path) + '</a>']
  ]);
  if (q.rules) h += section('Matcher rules', table(['rule', 'rule list version'], q.rules.map(function (r) { var m = D.matcherRules[r]; return [term(m.rule), mono(m.version)]; })));
  if (read) h += section('Rows the store gives', table(read.columns, read.rows.map(cells)));
  return h + section('Text', '<pre class="code" id="body" data-path="' + esc(q.path) + '">…</pre>');
}
function actPanel() {
  var r = D.log[state.step], cases = D.kit ? D.kit.cases.filter(function (c) { return c.row === state.step; }) : [];
  var h = '<h1>' + state.step + '</h1>' + facts([
    ['how', esc(r.how)], ['time', esc(r.time)], ['type', r.type && term(r.type)], ['label', esc(r.label)],
    ['act', r.act != null && fileRef(r.act)], ['snapshot', r.snapshot && mono(r.snapshot)], ['set hash', r.setHash && mono(r.setHash)],
    ['after', r.parent != null && actRef(r.parent)], ['informed by', r.informedBy != null && fileRef(r.informedBy)], ['role', r.role && term(r.role)]
  ]);
  h += section('Kit steps', table(['step', 'performed', 'wrote'], r.kitSteps.map(function (k) { return [esc(k.name), yes(k.performed), esc(k.wrote)]; })));
  h += section('Files it wrote', table(['file'], r.wrote.map(function (x) { return [fileRef(x)]; })));
  if (r.missing.length) h += section('Missing', table(['path'], r.missing.map(function (p) { return [mono(p)]; })));
  cases.forEach(function (c) {
    h += section((c.id ? c.id + ' ' : '') + c.rule + ' · ' + c.example, table(['step'], (c.steps || []).map(function (s) {
      return [esc(s.text) + (s.table ? table(s.table[0], s.table.slice(1).map(cells)) : '')];
    })));
  });
  return h;
}
function inspectorHtml() {
  var id = state.sel;
  if (id === '~log') return actPanel();
  if (id.indexOf('e:') === 0) return entryPanel(Number(id.slice(2)));
  if (id === 'p:') return rootPanel();
  if (id === 'q:') return dirPanel('q:queries/');
  if (dirs.has(id)) return dirPanel(id);
  if (id.indexOf('p:') === 0 && F.has(id.slice(2))) return filePanel(F.get(id.slice(2)));
  if (Q.has(id.slice(2))) return queryPanel(Q.get(id.slice(2)));
  return '<p class="none">' + esc(id) + '</p>';
}

/* a file's own text, fetched when it opens */
var cache = new Map();
function fillBody() {
  var b = document.getElementById('body'), now = state.sel;
  if (!b) return;
  var path = b.dataset.path;
  if (!cache.has(path)) cache.set(path, fetch(path).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }));
  cache.get(path).then(function (t) { if (state.sel === now) b.textContent = t; }, function () { if (state.sel === now) b.textContent = '—'; });
}

function known(id) { return id === 'p:' || id === 'q:' || id === '~log' || dirs.has(id) || (id.indexOf('e:') === 0 && D.entries[Number(id.slice(2))] != null) || F.has(id.slice(2)) || Q.has(id.slice(2)); }
function frame() {
  root.innerHTML = '<header class="top"><span class="brand">Explorer</span><span class="who">' + esc(D.pod.title) + '</span><span class="addr">' + esc(D.pod.address) + '</span></header>' +
    '<div class="bar"><div class="stepline" id="stepline"></div></div>' +
    '<div class="app"><div class="tabs"><button data-pane="tree">Files</button><button data-pane="ins">Selected</button><button data-pane="log">Log</button></div>' +
    '<div class="panes"><section class="pane" data-p="tree"><h2>Files</h2><div class="filter"><input id="flt" type="search" placeholder="Filter" aria-label="Filter files and queries"></div><div class="scroll tree" id="tree"></div></section>' +
    '<section class="pane" data-p="ins"><h2>Selected</h2><div class="scroll insp" id="ins"></div></section>' +
    '<section class="pane" data-p="log"><h2>Log</h2><div class="logctl"><button data-stepby="-1" aria-label="Previous act">◀</button><input type="range" id="rng" min="0" max="' + END + '" step="1" aria-label="Act"><button data-stepby="1" aria-label="Next act">▶</button></div><div class="scroll" id="log"></div></section></div></div>';
}
/* scrolls the log pane, and no other, so that the selected act's row is inside it */
function keepActInView(pane) {
  var row = pane.querySelector('.act.cur'), p = pane.getBoundingClientRect();
  if (!row || !p.height) return;
  var r = row.getBoundingClientRect();
  if (r.top < p.top) pane.scrollTop -= p.top - r.top;
  else if (r.bottom > p.bottom) pane.scrollTop += r.bottom - p.bottom;
}
function render() {
  document.getElementById('tree').innerHTML = treeHtml();
  var pane = document.getElementById('log'), kept = pane.scrollTop;
  pane.innerHTML = logHtml();
  pane.scrollTop = kept;
  if (shownAct !== state.step) { shownAct = state.step; keepActInView(pane); }
  document.getElementById('ins').innerHTML = inspectorHtml();
  document.getElementById('rng').value = state.step;
  document.getElementById('stepline').innerHTML = actRef(state.step) + ' / ' + END + ' · ' + D.files.filter(exists).length + ' / ' + D.files.length + (state.step === END ? '' : ' <a class="pill warn back" data-step="' + END + '">' + END + '</a>');
  Array.prototype.forEach.call(root.querySelectorAll('.tabs button'), function (b) { b.classList.toggle('on', b.dataset.pane === state.pane); });
  Array.prototype.forEach.call(root.querySelectorAll('.pane'), function (p) { p.classList.toggle('on', p.dataset.p === state.pane); });
  fillBody();
}
function reveal(id) {
  if (id === '~log' || id.indexOf('e:') === 0) return;
  var kind = id.slice(0, 2), parts = id.slice(2).split('/'), acc = kind;
  parts.pop();
  state.open[kind] = 1;
  parts.forEach(function (p) { acc += p + '/'; state.open[acc] = 1; });
  var f = kind === 'p:' ? F.get(id.slice(2)) : null;
  if (f && f.writer > state.step) state.step = f.writer;
}
function keepAddress() { history.replaceState(null, '', '#' + encodeURIComponent(state.sel) + (state.step === END ? '' : '&step=' + state.step)); }
function select(id) { state.sel = id; reveal(id); state.pane = 'ins'; keepAddress(); render(); document.getElementById('ins').scrollTop = 0; }
function showAct(n) { state.step = Math.max(0, Math.min(END, n)); state.sel = '~log'; state.pane = 'ins'; keepAddress(); render(); document.getElementById('ins').scrollTop = 0; }
function setStep(n) {
  state.step = Math.max(0, Math.min(END, n));
  var f = state.sel.indexOf('p:') === 0 ? F.get(state.sel.slice(2)) : null;
  if (f && !exists(f)) state.sel = 'p:';
  keepAddress();
  render();
}
root.addEventListener('click', function (e) {
  var t = e.target;
  if (!(t instanceof Element)) return;
  var tw = t.closest('[data-tw]');
  if (tw) { var k = tw.dataset.tw; state.open[k] = state.open[k] ? 0 : 1; render(); return; }
  var step = t.closest('[data-step]');
  if (step) { e.preventDefault(); showAct(Number(step.dataset.step)); return; }
  var by = t.closest('[data-stepby]');
  if (by) { setStep(state.step + Number(by.dataset.stepby)); return; }
  var pane = t.closest('[data-pane]');
  if (pane) { state.pane = pane.dataset.pane; render(); return; }
  var go = t.closest('[data-go]');
  if (go) { e.preventDefault(); select(go.dataset.go); }
});
root.addEventListener('input', function (e) {
  var t = e.target;
  if (t.id === 'rng') setStep(Number(t.value));
  if (t.id === 'flt') { state.filter = t.value; document.getElementById('tree').innerHTML = treeHtml(); }
});
/* the selection and the act an address names; whether either changed */
function fromAddress() {
  var m = decodeURIComponent(location.hash.slice(1)).split('&step=');
  var step = m[1] != null && Number(m[1]) >= 0 && Number(m[1]) <= END ? Number(m[1]) : END, sel = m[0] && known(m[0]) && m[0].length > 2 ? m[0] : state.sel;
  if (step === state.step && sel === state.sel) return false;
  state.step = step; state.sel = sel; reveal(sel);
  return true;
}
function start(data) {
  D = data;
  F = new Map(D.files.map(function (f) { return [f.path, f]; }));
  Q = new Map(D.queries.map(function (q) { return [q.path, q]; }));
  END = D.log.length - 1; state.step = END;
  podTree = makeTree(D.files, function (f) { return f.path; }, 'p:');
  queryTree = makeTree(D.queries, function (q) { return q.path; }, 'q:');
  indexDirs(podTree); indexDirs(queryTree);
  frame();
  fromAddress();
  render();
  window.addEventListener('hashchange', function () { if (fromAddress()) render(); });
}
fetch(root.dataset.data).then(function (r) { return r.json(); }).then(start).catch(function (e) { root.innerHTML = '<p class="loading">' + esc(e.message) + '</p>'; });
})();
`;

export const EXPLORER_STYLE = String.raw`body.explorer main { max-width: none; margin: 0; padding: 0; }
:root { --pencil: #b4410c; --new: #1f7a4d; --new-bg: #e6f3ec; --built: #6b4fa0; --built-bg: #f0ecf7; --sel: #dcebf1; --warn-bg: #fbf3e2; --amber: #8a5a0d; --mono: ui-monospace, SFMono-Regular, Consolas, monospace; }
#explorer { font-size: 14px; line-height: 1.45; }
#explorer .app { display: grid; grid-template-rows: auto minmax(0, 1fr); height: calc(100vh - 18rem); height: calc(100dvh - 18rem); min-height: 28rem; border-top: 1px solid var(--rule); border-bottom: 1px solid var(--rule); }
#explorer .top { display: flex; align-items: center; gap: 6px 14px; padding: 8px 14px; background: var(--ink); color: #fff; min-width: 0; }
#explorer .top .brand { font: 12px var(--mono); letter-spacing: .06em; text-transform: uppercase; color: #ffb38a; white-space: nowrap; }
#explorer .top .who { font-size: 1.15rem; white-space: nowrap; }
#explorer .top .addr { font: 12.5px var(--mono); color: #c9d1d6; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
#explorer .bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; padding: 6px 14px; border-bottom: 1px solid var(--rule); background: var(--paper); }
#explorer .bar .stepline { margin-left: auto; border: 0; padding: 0; font-size: 12.5px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
#explorer .tabs { display: none; }
#explorer .panes { display: grid; grid-template-columns: 330px minmax(0, 1fr) 330px; min-height: 0; }
#explorer .pane { min-height: 0; min-width: 0; display: flex; flex-direction: column; border-right: 1px solid var(--rule); }
#explorer .pane:last-child { border-right: 0; }
#explorer .pane > h2 { margin: 0; padding: 6px 12px; font: 600 11px/1.6 var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); border-bottom: 1px solid var(--rule-soft); }
#explorer .pane > h2 span { font-weight: 400; text-transform: none; letter-spacing: 0; font-family: system-ui, sans-serif; font-size: 12px; }
#explorer .scroll { overflow: auto; min-height: 0; flex: 1; }
#explorer .filter { padding: 6px 8px; border-bottom: 1px solid var(--rule-soft); }
#explorer .filter input { width: 100%; box-sizing: border-box; font: 12.5px var(--mono); padding: 4px 8px; border: 1px solid var(--rule); border-radius: 3px; }
#explorer .tree { padding: 0 0 24px; font-size: 13px; }
#explorer .root-h { display: flex; align-items: center; gap: 6px; padding: 5px 8px 4px; font: 600 11px/1.5 var(--mono); color: var(--ink); background: var(--paper); border-top: 1px solid var(--rule-soft); border-bottom: 1px solid var(--rule-soft); cursor: pointer; }
#explorer .root-h small { font-weight: 400; color: var(--muted); font-family: system-ui, sans-serif; margin-left: auto; white-space: nowrap; }
#explorer .root-h .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
#explorer .root-h.sel, #explorer .row.sel { background: var(--sel); }
#explorer .ic { display: inline-flex; align-items: center; }
#explorer .ic svg { display: block; }
#explorer .row.dir .ic { color: #8a6a1c; }
#explorer .row { display: flex; align-items: center; gap: 5px; height: 24px; padding-right: 8px; cursor: pointer; white-space: nowrap; min-width: 0; }
#explorer .row:hover { background: var(--paper); }
#explorer .tw { width: 12px; flex: none; color: var(--muted); text-align: center; }
#explorer .ic { flex: none; color: var(--muted); }
#explorer .row.built .ic, #explorer .row.built .nm { color: var(--built); }
#explorer .nm { font: 12.5px var(--mono); overflow: hidden; text-overflow: ellipsis; flex: 0 1 auto; min-width: 2ch; }
#explorer .sh { color: var(--muted); }
#explorer .lb { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; flex: 1 1 0; min-width: 0; }
#explorer .ct { margin-left: auto; color: var(--muted); font: 11px var(--mono); }
#explorer .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--new); flex: none; margin-left: auto; }
#explorer .dot + .ct { margin-left: 4px; }
#explorer .insp { padding: 8px 16px 32px; }
#explorer .insp h1 { font-size: 1.25rem; margin: .5rem 0 .25rem; }
#explorer .insp h1.path { font: 600 15px/1.4 var(--mono); }
#explorer .insp h3 { font-size: .95rem; margin: 1.25rem 0 .25rem; }
#explorer .crumbs { font: 12px var(--mono); color: var(--muted); overflow-wrap: anywhere; }
#explorer .sub { color: var(--muted); margin: 0 0 .5rem; }
#explorer .mono { font-family: var(--mono); font-size: 12.5px; overflow-wrap: anywhere; }
#explorer .chips { display: flex; flex-wrap: wrap; gap: 4px; margin: .25rem 0 .5rem; }
#explorer .pill { display: inline-block; font: 11px/17px var(--mono); padding: 0 6px; border-radius: 9px; border: 1px solid var(--rule); background: #fff; color: var(--ink); }
#explorer .pill.new { background: var(--new-bg); border-color: #b9dcc8; color: var(--new); }
#explorer .pill.built { background: var(--built-bg); border-color: #d6cbea; color: var(--built); }
#explorer .pill.warn { background: var(--warn-bg); border-color: #e6d3a3; color: var(--amber); }
#explorer .pill.kit { border-color: var(--pencil); color: var(--pencil); }
#explorer .pill.outside { border-style: dashed; color: var(--muted); }
#explorer .lbl { color: var(--muted); font-size: 12px; }
#explorer .list { margin: 0; padding-left: 1.1rem; }
#explorer .list li.more { color: var(--muted); list-style: none; margin-left: -1.1rem; }
#explorer .kv { display: grid; grid-template-columns: max-content 1fr; gap: .2rem .9rem; margin: .5rem 0; }
#explorer .kv dt { font-weight: 600; } #explorer .kv dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
#explorer pre.code { background: var(--paper); padding: .6rem; border-radius: 4px; overflow: auto; max-height: 28rem; margin: .4rem 0; white-space: pre; }
#explorer pre.turtle { white-space: pre-wrap; overflow-wrap: anywhere; font: 12.5px/1.5 var(--mono); }
#explorer pre.turtle .ln { display: block; padding-left: var(--h, 0); text-indent: calc(-1 * var(--h, 0)); }
#explorer pre .c { color: var(--muted); }
#explorer pre .l { color: #1f5f7a; }
#explorer pre a { color: var(--pencil); text-decoration: underline dotted; cursor: pointer; }
#explorer b.num { display: inline-block; min-width: 1.25em; text-align: center; font: 600 11px/1.4 var(--mono); color: #fff; background: var(--pencil); border-radius: 8px; padding: 0 3px; vertical-align: 1px; }
#explorer ol.notes { list-style: none; padding: 0; margin: 6px 0; }
#explorer ol.notes li { display: grid; grid-template-columns: 26px minmax(0, 1fr); gap: 6px; padding: 3px 0; overflow-wrap: anywhere; }
#explorer ol.notes .num { align-self: start; justify-self: start; }
#explorer ol.notes .vc { display: block; color: var(--muted); font-size: 12px; }
#explorer .missing { margin: .6rem 0; padding: .5rem .75rem; border: 2px solid #b3261e; border-radius: 4px; background: #fdecea; color: #6b1410; }
#explorer .missing ul { margin: .25rem 0 0; }
#explorer details.ex { margin: .3rem 0; }
#explorer details.ex > summary { cursor: pointer; }
#explorer i.term { font-style: normal; font-family: var(--mono); font-size: 12px; border-bottom: 1px dotted var(--muted); }
#explorer .tw-x { overflow-x: auto; }
#explorer table .num, #explorer th.num { text-align: right; }
#explorer table.dirs td:first-child { white-space: nowrap; }
#explorer tr.dim td { color: var(--muted); }
#explorer a[data-go], #explorer a[data-step] { cursor: pointer; }
#explorer .logctl { display: flex; gap: 6px; align-items: center; padding: 6px 10px; border-bottom: 1px solid var(--rule-soft); }
#explorer .logctl input { flex: 1; min-width: 0; accent-color: var(--pencil); }
#explorer .logctl button { border: 1px solid var(--rule); background: #fff; border-radius: 3px; padding: 2px 8px; cursor: pointer; }
#explorer .stepline { padding: 4px 10px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--rule-soft); }
#explorer .act { display: flex; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--rule-soft); cursor: pointer; }
#explorer .act:hover { background: var(--paper); }
#explorer .act.cur { background: var(--sel); }
#explorer .act.later { opacity: .5; }
#explorer .act > div:last-child { min-width: 0; }
#explorer .act .n { font: 600 12px var(--mono); color: var(--muted); width: 1.6rem; flex: none; }
#explorer .act .when { font: 11px var(--mono); color: var(--muted); }
#explorer .act .what { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
#explorer .act .meta { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 2px; }
#explorer .loading { padding: 1rem; }
#explorer .insp h4 { font: 600 11px var(--mono); text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: .9rem 0 .25rem; }
#explorer table.entries td, #explorer table.arrivals td, #explorer table.derivedby td, #explorer table.reads td { vertical-align: top; }
#explorer details.case { margin: .3rem 0; border: 1px solid var(--rule-soft); border-radius: 4px; padding: 3px 8px; }
#explorer details.case > summary { cursor: pointer; }
#explorer ol.steps { margin: .4rem 0; padding-left: 1.2rem; }
#explorer ol.steps li { margin: .25rem 0; }
@media (max-width: 1180px) { #explorer .panes { grid-template-columns: 270px minmax(0, 1fr) 280px; } }
@media (max-width: 900px) {
  #explorer .top { flex-wrap: wrap; }
  #explorer .top .addr { flex-basis: 100%; }
  #explorer .bar .stepline { margin-left: 0; flex-basis: 100%; }
  #explorer .app { height: auto; min-height: 0; border: 0; }
  #explorer .tabs { display: flex; border-bottom: 1px solid var(--rule); position: sticky; top: 0; background: #fff; z-index: 2; }
  #explorer .tabs button { flex: 1; padding: 8px 0; border: 0; border-bottom: 3px solid transparent; background: none; font: 600 13px system-ui, sans-serif; }
  #explorer .tabs button.on { border-bottom-color: var(--pencil); }
  #explorer .panes { grid-template-columns: minmax(0, 1fr); }
  #explorer .pane { display: none; border-right: 0; }
  #explorer .pane.on { display: flex; }
  #explorer .scroll { overflow: visible; }
  #explorer .insp { padding: 8px 12px 24px; }
  #explorer .kv { grid-template-columns: minmax(0, 1fr); }
}
`;
