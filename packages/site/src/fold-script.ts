/**
 * A page's script for its Query controls: each shows the panel of its pressed tab and hides the others, and a tab pressed
 * shows its own. Without the script every panel shows, one after the other.
 */
export function tabScript(): string {
  return [
    "(function () {",
    "function choose(control, tab) {",
    "  var buttons = control.querySelectorAll('button.tab');",
    "  for (var i = 0; i < buttons.length; i++)",
    "    buttons[i].setAttribute('aria-pressed', String(buttons[i].getAttribute('data-tab') === tab));",
    "  var panels = control.querySelectorAll('.tab-panel');",
    "  for (var j = 0; j < panels.length; j++)",
    "    panels[j].hidden = panels[j].getAttribute('data-tab') !== tab;",
    "}",
    "var controls = document.querySelectorAll('details.query-control');",
    "for (var k = 0; k < controls.length; k++) choose(controls[k], 'sparql');",
    "document.addEventListener('click', function (event) {",
    "  var button = event.target.closest && event.target.closest('details.query-control button.tab');",
    "  if (button) choose(button.closest('details.query-control'), button.getAttribute('data-tab'));",
    "});",
    "})();",
  ].join("\n");
}

/**
 * A page's script for folded groups: an address that names a section inside a folded group opens every fold round it and
 * scrolls to it, on load and whenever the address changes. It scrolls whether it opened a fold or not, for the browser may
 * have opened the fold first and scrolled before the page was laid out. `before` is declarations placed ahead of the
 * function, and `missing` runs when the address names nothing on the page; `missing` sees the wanted id as `id`.
 */
export function foldScript(before = "", missing = ""): string {
  return [
    "(function () {",
    ...(before === "" ? [] : [before]),
    "function show() {",
    "  var id;",
    "  try { id = decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }",
    "  if (id === '') return;",
    "  var target = document.getElementById(id);",
    "  if (target === null) {",
    ...(missing === "" ? [] : [`    ${missing}`]),
    "    return;",
    "  }",
    "  for (var up = target.parentElement; up !== null; up = up.parentElement)",
    "    if (up.tagName === 'DETAILS') up.open = true;",
    "  target.scrollIntoView();",
    "}",
    "show();",
    "window.addEventListener('hashchange', show);",
    "})();",
  ].join("\n");
}

/**
 * A page's script for count chips: a chip pressed shows only the rows of the table after it whose cell under the chip's
 * column holds its value, several pressed show the rows of any, none pressed show every row. Chips are hidden without the
 * script, for they would do nothing.
 */
export function chipScript(): string {
  return [
    "(function () {",
    "function rowsOf(chips) {",
    "  var table = chips.nextElementSibling;",
    "  while (table !== null && !table.matches('div.answer')) table = table.nextElementSibling;",
    "  return table === null ? [] : table.querySelectorAll('tbody > tr');",
    "}",
    "function valueOf(row, label) {",
    "  for (var i = 0; i < row.children.length; i++) {",
    "    if (row.children[i].getAttribute('data-label') !== label) continue;",
    "    var data = row.children[i].querySelector('data');",
    "    return data === null ? null : data.getAttribute('value');",
    "  }",
    "  return null;",
    "}",
    "function apply(chips) {",
    "  var buttons = chips.querySelectorAll('button.chip');",
    "  var wanted = [];",
    "  for (var i = 0; i < buttons.length; i++)",
    "    if (buttons[i].getAttribute('aria-pressed') === 'true') wanted.push(buttons[i].getAttribute('data-value'));",
    "  var label = chips.getAttribute('data-label');",
    "  var rows = rowsOf(chips);",
    "  for (var j = 0; j < rows.length; j++)",
    "    rows[j].hidden = wanted.length > 0 && wanted.indexOf(valueOf(rows[j], label)) < 0;",
    "}",
    "var all = document.querySelectorAll('.chips');",
    "for (var k = 0; k < all.length; k++) all[k].hidden = false;",
    "document.addEventListener('click', function (event) {",
    "  var button = event.target.closest && event.target.closest('.chips button.chip');",
    "  if (!button) return;",
    "  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));",
    "  apply(button.closest('.chips'));",
    "});",
    "})();",
  ].join("\n");
}
