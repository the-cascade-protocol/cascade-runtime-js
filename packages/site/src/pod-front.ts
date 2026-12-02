import type { Row, Term } from "@cascade-runtime/runtime";
import type { Answer } from "./answer.js";
import { tabScript } from "./fold-script.js";
import { type Content, Html, markup, shell } from "./html.js";
import { navOf, none, queryControl, question } from "./pages.js";
import type { Site } from "./site.js";
import { FILED, HISTORY, IMPORTED, PEOPLE, prefixed } from "./terms.js";

/** One act of the History table, its row and the names it was said and written down by, each once. */
export interface ActRow {
  readonly act: Term;
  readonly row: Row;
  readonly saidBy: string[];
  readonly writtenDownBy: string[];
  /** The matcher runs that filed judgments and were informed by this act, in the order the question gives them. */
  readonly children: ActRow[];
}

const MATCHER = "Matcher";
const val = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;

/**
 * The History question's rows as the page shows them. One act is one entry however many rows name it, each name kept once.
 * A matcher run that filed nothing is folded; one that filed something sits under the act it names as its cause, and at the
 * top, where the question puts it, when it names none or names an act the table does not show. Nothing is assumed of the
 * order of the times: the question's order is kept.
 */
export function historyOf(
  rows: readonly Row[],
  filed: ReadonlySet<string>,
): { shown: ActRow[]; folded: ActRow[] } {
  const acts = new Map<string, ActRow>();
  for (const row of rows) {
    const act = row.get("act");
    if (act === undefined) continue;
    const found =
      acts.get(act.value) ??
      ((entry: ActRow) => (acts.set(act.value, entry), entry))({
        act,
        row,
        saidBy: [],
        writtenDownBy: [],
        children: [],
      });
    for (const [names, who, column] of [
      [found.saidBy, "saidBy", "saidByName"],
      [found.writtenDownBy, "writtenDownBy", "writtenDownByName"],
    ] as const) {
      const name = val(row, column) ?? (row.has(who) ? "(no name)" : undefined);
      if (name !== undefined && !names.includes(name)) names.push(name);
    }
  }
  const quiet = (one: ActRow): boolean =>
    val(one.row, "channel") === MATCHER && !filed.has(one.act.value);
  const shown: ActRow[] = [];
  const folded: ActRow[] = [];
  for (const one of acts.values()) {
    if (quiet(one)) {
      folded.push(one);
      continue;
    }
    const cause = acts.get(val(one.row, "cause") ?? "");
    if (
      val(one.row, "channel") === MATCHER &&
      cause !== undefined &&
      !quiet(cause) &&
      val(cause.row, "channel") !== MATCHER
    )
      cause.children.push(one);
    else shown.push(one);
  }
  return { shown, folded };
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A time as the page says it, in UTC to the minute; a value that is no time as it was written. */
export function said(started: string | undefined): string {
  const at = new Date(started ?? "");
  if (
    Number.isNaN(at.getTime()) ||
    !/T\d\d:\d\d.*(?:Z|[+-]\d\d(?::?\d\d)?)$/i.test(started ?? "")
  )
    return started ?? "";
  const two = (number: number): string => String(number).padStart(2, "0");
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`;
}

/**
 * A thing as the page names it: its label, linked to its page or file where it has one. Never a blank node's identifier: a
 * thing with no name and no IRI is "unnamed".
 */
export function named(
  site: Site,
  thing: Term | undefined,
  label?: string,
): Content {
  if (thing === undefined) return label;
  if (thing.termType === "Literal") return thing.value;
  if (thing.termType === "BlankNode") return label ?? "(unnamed)";
  const known = site.name(thing);
  const text =
    label ??
    (known === thing.value
      ? markup`<code>${prefixed(thing.value) ?? site.label(thing)}</code>`
      : known);
  const href = site.page(thing) ?? site.href(thing);
  return href === undefined ? text : markup`<a href="${href}">${text}</a>`;
}

export const plural = (
  count: number,
  noun: string,
  many = `${noun}s`,
): string => `${count} ${count === 1 ? noun : many}`;

/** The channel's colour class. */
export function channelClass(channel: string): string {
  if (channel === MATCHER) return "match";
  if (channel === "Model proposal") return "model";
  if (channel === "Entered in an app") return "app";
  return /import$/.test(channel) ? "fhir" : "other";
}

/** What an agent is, from the people question's row. */
export function whatTheyAre(site: Site, row: Row): Content {
  const kind = val(row, "kind") ?? "";
  const [version, relationship] = [
    val(row, "version"),
    row.get("relationship"),
  ];
  const base: Record<string, string> = {
    "https://ns.cascadeprotocol.org/cascade#Subject": "The patient",
    "https://ns.cascadeprotocol.org/cascade#RelatedPerson": "A related person",
    "https://ns.cascadeprotocol.org/cascade#Organization": "An organisation",
    "http://www.w3.org/ns/prov#SoftwareAgent": "Software",
  };
  if (row.get("maker") === undefined) return "Named in a document";
  const said =
    base[kind] ??
    (kind === "" ? "An agent" : markup`A ${named(site, row.get("kind"))}`);
  return [
    said,
    relationship !== undefined && markup` · ${named(site, relationship)}`,
    version !== undefined && ` · version ${version}`,
  ];
}

function people(site: Site): Html {
  const answer = site.question(PEOPLE);
  const sum = (row: Row, ...columns: string[]): number =>
    columns.reduce((total, column) => total + Number(val(row, column) ?? 0), 0);
  const counts: readonly (readonly [string, (row: Row) => number])[] = [
    ["Said", (row) => sum(row, "said")],
    ["Agreed", (row) => sum(row, "agreed")],
    ["Declined", (row) => sum(row, "declined")],
    ["Linked or noted", (row) => sum(row, "linked", "noted")],
    ["Joined", (row) => sum(row, "joined")],
    ["Withdrew", (row) => sum(row, "withdrew")],
    ["Wrote down", (row) => sum(row, "wroteDown")],
  ];
  return markup`<section id="people">
<div class="head"><h2>Who said something in this pod</h2>
${queryControl(site, answer)}</div>
<p class="source pod">From the pod</p>
${
  answer.rows.length === 0
    ? none(site, answer, false)
    : markup`<div class="answer">
<table class="people">
<thead><tr><th>Who</th><th>What they are</th>${counts.map(([heading]) => markup`<th class="num">${heading}</th>`)}</tr></thead>
<tbody>
${answer.rows.map(
  (
    row,
  ) => markup`<tr><td data-label="Who">${named(site, row.get("maker"), val(row, "name") ?? "(no name)")}</td><td data-label="What they are">${whatTheyAre(site, row)}</td>${counts.map(([heading, count]) => markup`<td class="num" data-label="${heading}">${count(row)}</td>`)}</tr>
`,
)}</tbody>
</table>
</div>`
}</section>
`;
}

const group = (rows: readonly Row[], column: string): Map<string, Row[]> => {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const key = val(row, column);
    if (key !== undefined) grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  return grouped;
};

/** What an act opens: the words for its Records cell, and the details that fill a row of their own under the act. */
interface Expansion {
  count: string;
  opens: Html;
}

/** An import's or session's records: each, how it arrived and the entry it is shown in. */
function brought(
  site: Site,
  answer: Answer,
  act: Term,
  rows: Row[],
): Expansion {
  const records = [
    ...new Map(
      rows.flatMap((row) => {
        const record = row.get("record");
        return record === undefined ? [] : [[record.value, record] as const];
      }),
    ).values(),
  ];
  const count = plural(records.length, "record");
  const opens = markup`<details class="expand">
<summary>Show the ${count}</summary>
${queryControl(site, answer.of("import", act, records, "import"))}<table class="brought">
<thead><tr><th>Record</th><th>Arrived as</th><th>Shown in the entry</th></tr></thead>
<tbody>
${rows.map(
  (
    row,
  ) => markup`<tr><td data-label="Record">${named(site, row.get("record"), val(row, "recordLabel"))}</td><td data-label="Arrived as">${val(row, "arrivedAs")}</td><td data-label="Shown in the entry">${row.get("entry") === undefined ? "no entry shows it" : named(site, row.get("entry"), val(row, "entryLabel"))}</td></tr>
`,
)}</tbody>
</table>
</details>`;
  return { count, opens };
}

/** A matcher run's judgments: the records each joins, the justification it gives and the rule list version it is under. */
export function judged(
  site: Site,
  answer: Answer,
  run: Term,
  rows: Row[],
): Expansion {
  const judgments = group(rows, "judgment");
  const count = `${plural(judgments.size, "judgment")} filed`;
  const opens = markup`<details class="expand">
<summary>Show the judgments</summary>
${queryControl(site, answer.of("run", run))}<table class="judged">
<thead><tr><th>Judgment</th><th>Records</th><th>Justification</th><th>Rule list version</th></tr></thead>
<tbody>
${[...judgments.values()].map((own) => {
  const [first] = own;
  const members = [
    ...new Map(
      own.flatMap((row) => {
        const member = row.get("member");
        return member === undefined ? [] : [[member.value, row] as const];
      }),
    ).values(),
  ];
  const versions = [
    ...new Map(
      own.flatMap((row) => {
        const version = row.get("ruleListVersion");
        return version === undefined ? [] : [[version.value, version] as const];
      }),
    ).values(),
  ];
  return markup`<tr><td data-label="Judgment">${named(site, first?.get("judgment"))}</td><td data-label="Records">${members.map((row, at) => markup`${at === 0 ? "" : " and "}${named(site, row.get("member"), val(row, "memberLabel"))}`)}</td><td data-label="Justification">${first === undefined ? "" : val(first, "justification")}</td><td data-label="Rule list version">${versions.map((version, at) => markup`${at === 0 ? "" : ", "}${named(site, version)}`)}</td></tr>
`;
})}</tbody>
</table>
</details>`;
  return { count, opens };
}

function history(site: Site): Html {
  const answer = site.question(HISTORY);
  const imported = site.question(IMPORTED);
  const filedAnswer = site.question(FILED);
  const brings = group(imported.rows, "import");
  const files = group(filedAnswer.rows, "run");
  const { shown, folded } = historyOf(answer.rows, new Set(files.keys()));
  const shownControls = new Set<string>();
  const labels = new Map(
    answer.rows.flatMap((row) => {
      const [act, label] = [val(row, "act"), val(row, "actLabel")];
      return act === undefined || label === undefined
        ? []
        : [[act, label] as const];
    }),
  );
  const what = (one: ActRow): string | undefined => {
    const label = val(one.row, "actLabel");
    if (label !== undefined) return label;
    const channel = val(one.row, "channel");
    if (channel !== MATCHER) return channel;
    const cause = labels.get(val(one.row, "cause") ?? "");
    return cause === undefined
      ? "A matcher run"
      : `The matcher took the records of ${cause}`;
  };
  const records = (one: ActRow): Expansion | string => {
    const own = brings.get(one.act.value);
    if (own !== undefined) {
      shownControls.add(IMPORTED);
      return brought(site, imported, one.act, own);
    }
    const judgments = files.get(one.act.value);
    if (judgments !== undefined) {
      shownControls.add(FILED);
      return judged(site, filedAnswer, one.act, judgments);
    }
    const count = Number(val(one.row, "records") ?? 0);
    return count === 0 ? "" : plural(count, "record");
  };
  const linkImport = (one: ActRow, said: Content): Content => {
    const page = brings.has(one.act.value) ? site.page(one.act) : undefined;
    return page === undefined ? said : markup`<a href="${page}">${said}</a>`;
  };
  const headings = [
    "Date",
    "Channel",
    "What happened",
    "Said by",
    "Written down by",
    "Records",
  ];
  const row = (one: ActRow, how: "top" | "sub" | "folded"): Html => {
    const channel = val(one.row, "channel") ?? "";
    const started = val(one.row, "started");
    const cause = val(one.row, "cause");
    const own = records(one);
    return markup`<tr class="${how === "top" ? "act" : `act ${how}`}" data-act="${one.act.value}"${how === "sub" && cause !== undefined && markup` data-cause="${cause}"`}>
<td data-label="Date">${how === "sub" && "↳ "}<time datetime="${started}">${said(started)}</time></td>
<td data-label="Channel"><span class="ch ${channelClass(channel)}">${channel}</span></td>
<td data-label="What happened">${linkImport(one, what(one))}</td>
<td data-label="Said by">${one.saidBy.join(", ")}</td>
<td data-label="Written down by">${one.writtenDownBy.join(", ")}</td>
<td data-label="Records">${typeof own === "string" ? own : own.count}</td>
</tr>
${
  typeof own !== "string" &&
  markup`<tr class="expansion" data-of="${one.act.value}"><td colspan="${headings.length}">${own.opens}</td></tr>
`
}`;
  };
  const head = markup`<thead><tr>${headings.map((heading) => markup`<th>${heading}</th>`)}</tr></thead>`;
  const table =
    answer.rows.length === 0
      ? none(site, answer, false)
      : markup`<div class="answer">
<table class="history">
${head}
<tbody>
${shown.map((one) => [row(one, "top"), one.children.map((child) => row(child, "sub"))])}</tbody>
</table>
</div>
${
  folded.length > 0 &&
  markup`<details class="expand folded-runs">
<summary>${plural(folded.length, "matcher run")} filed nothing</summary>
<div class="answer">
<table class="history">
${head}
<tbody>
${folded.map((one) => row(one, "folded"))}</tbody>
</table>
</div>
</details>
`
}`;
  const unshown = [imported, filedAnswer].filter(
    (each) => each.rows.length > 0 && !shownControls.has(each.question ?? ""),
  );
  return markup`<section id="history">
<div class="head"><h2>History</h2>
${queryControl(site, answer)}</div>
<p class="source pod">From the pod</p>
<p class="about">Everything that happened to the pod, in the order the pod's own times give. Open an import to see the records it brought and the entry each landed in, and a matcher run to see the judgments it filed.</p>
${table}${[imported, filedAnswer].map((each) => each.rows.length === 0 && none(site, each, false))}${unshown.map((each) => question(site, each, false, true))}</section>
`;
}

/** The front page of a pod's site: the story's first paragraph, who said something, and the pod's history. */
export function podFront(site: Site): Html {
  return shell({
    chrome: site.options.chrome,
    title: `The pod · ${site.pod.title}`,
    stylesheet: "site.css",
    nav: navOf(site),
    main: markup`<p class="kind">Pod</p>
<h1>${site.pod.title}</h1>
<p class="iri"><code>${site.pod.address}</code></p>
${
  site.story !== "" &&
  markup`<section id="story">
<p class="source story-label">From the story</p>
<p class="story">${site.story}</p>
</section>
`
}${people(site)}${history(site)}`,
    after: markup`<script>${new Html(tabScript())}</script>
`,
  });
}
