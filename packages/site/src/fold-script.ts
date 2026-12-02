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
 * column holds its value, several pressed in one group show the rows of any of them, none pressed show every row. A table
 * with several groups above it shows the rows every group with a chip pressed lets through. Chips are hidden without the
 * script, for they would do nothing.
 */
export function chipScript(): string {
  return [
    "(function () {",
    "function tableOf(chips) {",
    "  var table = chips.nextElementSibling;",
    "  while (table !== null && !table.matches('div.answer')) table = table.nextElementSibling;",
    "  return table;",
    "}",
    "function groupsOf(table) {",
    "  var groups = [];",
    "  for (var up = table.previousElementSibling; up !== null && !up.matches('div.answer'); up = up.previousElementSibling)",
    "    if (up.matches('.chips')) groups.push(up);",
    "  return groups;",
    "}",
    "function wantedOf(chips) {",
    "  var buttons = chips.querySelectorAll('button.chip');",
    "  var wanted = [];",
    "  for (var i = 0; i < buttons.length; i++)",
    "    if (buttons[i].getAttribute('aria-pressed') === 'true') wanted.push(buttons[i].getAttribute('data-value'));",
    "  return wanted;",
    "}",
    "function holds(row, label, wanted) {",
    "  for (var i = 0; i < row.children.length; i++) {",
    "    if (row.children[i].getAttribute('data-label') !== label) continue;",
    "    var data = row.children[i].querySelectorAll('data');",
    "    for (var d = 0; d < data.length; d++)",
    "      if (wanted.indexOf(data[d].getAttribute('value')) >= 0) return true;",
    "  }",
    "  return false;",
    "}",
    "function apply(chips) {",
    "  var table = tableOf(chips);",
    "  if (table === null) return;",
    "  var groups = groupsOf(table);",
    "  var rows = table.querySelectorAll('tbody > tr');",
    "  for (var j = 0; j < rows.length; j++) {",
    "    var hide = false;",
    "    for (var g = 0; g < groups.length; g++) {",
    "      var wanted = wantedOf(groups[g]);",
    "      if (wanted.length > 0 && !holds(rows[j], groups[g].getAttribute('data-label'), wanted)) hide = true;",
    "    }",
    "    rows[j].hidden = hide;",
    "  }",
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
