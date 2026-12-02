import { type Row, type Term, written } from "@cascade-runtime/runtime";
import type { Answer } from "./answer.js";
import { type Content, type Html, markup } from "./html.js";
import { layout, none, question, queryControl } from "./pages.js";
import {
  type ActRow,
  channelClass,
  type Expansion,
  group,
  historyOf,
  judged,
  named,
  plural,
} from "./pod-front.js";
import type { Site } from "./site.js";
import { FILED, HISTORY, IMPORTED, PULLED, when } from "./terms.js";

const REVISIONS = "record/Its revisions, in the order they arrived";

const val = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;

const distinct = (terms: readonly (Term | undefined)[]): Term[] => [
  ...new Map(
    terms.flatMap((term) =>
      term === undefined ? [] : [[written(term), term]],
    ),
  ).values(),
];

const cached = new WeakMap<Site, Map<string, ActRow>>();

/** Each act of the History question by its IRI, a matcher run that filed nothing and one under its cause included. */
export function actsOf(site: Site): Map<string, ActRow> {
  const known = cached.get(site);
  if (known !== undefined) return known;
  const filed = new Set(
    site.question(FILED).rows.flatMap((row) => val(row, "run") ?? []),
  );
  const { shown, folded } = historyOf(site.question(HISTORY).rows, filed);
  const acts = new Map(
    [...shown, ...shown.flatMap(({ children }) => children), ...folded].map(
      (one) => [one.act.value, one],
    ),
  );
  cached.set(site, acts);
  return acts;
}

/** What the source answered for each class of record a pull searched, from the pull question's rows. */
export function answered(site: Site, rows: readonly Row[]): Html {
  return markup`<div class="answer">
<table class="answered">
<thead><tr><th>Asked for</th><th>Answer</th><th>Source</th><th>Retrieved</th></tr></thead>
<tbody>
${rows.map(
  (
    row,
  ) => markup`<tr><td data-label="Asked for">${named(site, row.get("recordClass"))}</td><td data-label="Answer">${val(row, "answer")}</td><td data-label="Source">${val(row, "hospital")}</td><td data-label="Retrieved">${when(val(row, "retrieved"))}</td></tr>
`,
)}</tbody>
</table>
</div>
`;
}

/** A part of an import's page, folded open: its title, a count of what it holds and what it holds. */
function part(id: string, title: string, count: string, body: Content): Html {
  return markup`
<details class="group" open id="${id}">
<summary>${title} <span class="about">${count}</span></summary>
${body}</details>`;
}

/** The records' arrival, as the table of what an import brought shows it: each record, how it arrived and the entry it is shown in. */
function broughtTable(site: Site, rows: readonly Row[]): Html {
  return markup`<div class="answer">
<table class="brought">
<thead><tr><th>Record</th><th>Arrived as</th><th>Shown in the entry</th></tr></thead>
<tbody>
${rows.map(
  (
    row,
  ) => markup`<tr><td data-label="Record">${named(site, row.get("record"), val(row, "recordLabel"))}</td><td data-label="Arrived as">${val(row, "arrivedAs")}</td><td data-label="Shown in the entry">${row.get("entry") === undefined ? "no entry shows it" : named(site, row.get("entry"), val(row, "entryLabel"))}</td></tr>
`,
)}</tbody>
</table>
</div>
`;
}

/** The download: where it is from, when it was retrieved and each document it was made of, linked to its bytes in the pod. */
function download(site: Site, answer: Answer, act: ActRow | undefined): Html {
  const words = (column: string): string[] => [
    ...new Set(answer.rows.flatMap((row) => val(row, column) ?? [])),
  ];
  const documents = distinct(answer.rows.map((row) => row.get("document")));
  const labels = new Map(
    answer.rows.flatMap((row) => {
      const [document, label] = [
        val(row, "document"),
        val(row, "documentLabel"),
      ];
      return document === undefined || label === undefined
        ? []
        : [[document, label] as const];
    }),
  );
  const sources = words("hospital");
  const retrieved = words("retrieved");
  const by = act?.writtenDownBy ?? [];
  const cells: [string, boolean, Content][] = [
    ["Source", sources.length > 0, sources.join(", ")],
    [
      "Retrieved",
      retrieved.length > 0,
      retrieved.map(
        (time, at) =>
          markup`${at === 0 ? "" : "; "}<time datetime="${time}">${when(time)}</time>`,
      ),
    ],
    ["Written down by", by.length > 0, by.join(", ")],
    [
      "Documents",
      true,
      documents.length === 0
        ? "None: nothing was kept from a file."
        : markup`<details class="expand"><summary>Kept in the pod: ${plural(documents.length, "document")}</summary><ul>${documents.map(
            (document) => {
              const href = site.href(document);
              const label = labels.get(document.value) ?? "the document";
              return markup`<li>${href === undefined ? label : markup`<a href="${href}">${label}</a>`}</li>`;
            },
          )}</ul></details>`,
    ],
  ];
  const kept = cells.filter(([, present]) => present);
  return markup`${queryControl(site, answer)}<div class="answer">
<table class="download">
<thead><tr>${kept.map(([heading]) => markup`<th>${heading}</th>`)}</tr></thead>
<tbody>
<tr>${kept.map(([heading, , cell]) => markup`<td data-label="${heading}">${cell}</td>`)}</tr>
</tbody>
</table>
</div>
`;
}

const instant = (started: string | undefined): number =>
  started === undefined || Number.isNaN(Date.parse(started))
    ? Number.POSITIVE_INFINITY
    : Date.parse(started);

/** This act and each act it caused, however far down, in the order of their times. */
function withCaused(site: Site, act: Term): ActRow[] {
  const acts = [...actsOf(site).values()];
  const wanted = new Set([act.value]);
  for (let grown = true; grown;) {
    grown = false;
    for (const one of acts) {
      const cause = val(one.row, "cause");
      if (
        cause !== undefined &&
        wanted.has(cause) &&
        !wanted.has(one.act.value)
      ) {
        wanted.add(one.act.value);
        grown = true;
      }
    }
  }
  return acts
    .filter((one) => wanted.has(one.act.value))
    .sort(
      (a, b) => instant(val(a.row, "started")) - instant(val(b.row, "started")),
    );
}

/** The rows of the History question for this act and those it caused, as the front page's History shows them. */
function happened(site: Site, act: Term, rows: readonly ActRow[]): Content {
  const answer = site.question(HISTORY).ofAny(
    "act",
    rows.map((one) => one.act),
  );
  if (rows.length === 0) return none(site, answer, false);
  const filedAnswer = site.question(FILED);
  const files = group(filedAnswer.rows, "run");
  const judgments = (one: ActRow): Expansion | undefined => {
    const own = files.get(one.act.value);
    return own === undefined
      ? undefined
      : judged(site, filedAnswer, one.act, own);
  };
  const columns: [string, boolean, (one: ActRow) => Content][] = [
    [
      "Date",
      rows.some((one) => val(one.row, "started") !== undefined),
      (one) => {
        const started = val(one.row, "started");
        return (
          started !== undefined &&
          markup`<time datetime="${started}">${when(started)}</time>`
        );
      },
    ],
    [
      "Channel",
      rows.some((one) => val(one.row, "channel") !== undefined),
      (one) => {
        const channel = val(one.row, "channel") ?? "";
        return markup`<span class="ch ${channelClass(channel)}">${channel}</span>`;
      },
    ],
    [
      "What happened",
      rows.some((one) => val(one.row, "actLabel") !== undefined),
      (one) => {
        const label = val(one.row, "actLabel");
        return one.act.value === act.value || label === undefined
          ? label
          : named(site, one.act, label);
      },
    ],
    [
      "Said by",
      rows.some((one) => one.saidBy.length > 0),
      (one) => one.saidBy.join(", "),
    ],
    [
      "Written down by",
      rows.some((one) => one.writtenDownBy.length > 0),
      (one) => one.writtenDownBy.join(", "),
    ],
    [
      "Records",
      rows.some(
        (one) =>
          val(one.row, "records") !== undefined || judgments(one) !== undefined,
      ),
      (one) => judgments(one)?.count ?? val(one.row, "records"),
    ],
  ];
  const kept = columns.filter(([, present]) => present);
  return markup`${queryControl(site, answer)}<div class="answer">
<table class="happened">
<thead><tr>${kept.map(([heading]) => markup`<th>${heading}</th>`)}</tr></thead>
<tbody>
${rows.map((one) => {
  const opens = judgments(one)?.opens;
  return markup`<tr data-act="${one.act.value}">${kept.map(([heading, , cell]) => markup`<td data-label="${heading}">${cell(one)}</td>`)}</tr>
${
  opens !== undefined &&
  markup`<tr class="expansion" data-of="${one.act.value}"><td colspan="${kept.length}">${opens}</td></tr>
`
}`;
})}</tbody>
</table>
</div>
`;
}

/**
 * The page of an import or an entry session: the download, what it brought and the entry each record landed in, what the
 * source answered, and what happened next, all read from the pod's rows and none of it from the story. It is no kind of
 * thing a folder of questions is about: the pages are made for each import the `pod/What each import brought in` question
 * names.
 */
export function importPage(site: Site, act: Term): Html {
  const imported = site.question(IMPORTED);
  const own = imported.rows.filter((row) => val(row, "import") === act.value);
  const records = distinct(own.map((row) => row.get("record")));
  const brought = imported.of("import", act, records, "import");
  const revisions = site
    .question(REVISIONS)
    .ofAny(
      "revision",
      distinct(own.map((row) => row.get("revision"))),
      records,
      "import",
    );
  const history = actsOf(site).get(act.value);
  const channel =
    history === undefined ? undefined : val(history.row, "channel");
  const started =
    (history === undefined ? undefined : val(history.row, "started")) ??
    val(own[0] ?? new Map(), "started");
  const label =
    val(own[0] ?? new Map(), "importLabel") ??
    (history === undefined ? undefined : val(history.row, "actLabel"));
  const byHand = channel === undefined || !/import$/.test(channel);
  const who = byHand ? [] : (history?.saidBy ?? []);
  const title = `${who.length > 0 ? who.join(" and ") : (label ?? channel ?? "An import")}, ${when(started)}`;
  const arrivals = (how: string): number =>
    new Set(
      own.flatMap((row) =>
        val(row, "arrivedAs") === how ? (val(row, "revision") ?? []) : [],
      ),
    ).size;
  const [newRecords, versions] = [
    arrivals("a new record"),
    arrivals("a new version"),
  ];
  const documents = distinct(revisions.rows.map((row) => row.get("document")));
  const pulled = site.question(PULLED).ofAny("document", documents);
  const next = withCaused(site, act);
  const where = site.about(act, "import");
  const arrived = `${newRecords} new and ${plural(versions, "new version")}`;
  const searches = new Set(pulled.rows.map((row) => val(row, "recordClass")));
  return layout(
    site,
    title,
    markup`<p class="kind">${byHand ? "Entry session" : "Import"}</p>
<h1>${title}</h1>
<p class="iri"><code>${act.value}</code></p>
<p class="about"><a href="index.html#history">The pod's History</a></p>
${byHand ? "" : part("download", "The download", plural(documents.length, "document"), download(site, revisions, history))}${part("brought", "What it brought", `${plural(records.length, "record")} · ${arrived}`, [queryControl(site, brought), broughtTable(site, own)])}${byHand ? "" : part("answered", "What the source answered", plural(searches.size, "search", "searches"), pulled.rows.length === 0 ? none(site, pulled, false) : [queryControl(site, pulled), answered(site, pulled.rows)])}${part(
      "next",
      "What happened next",
      plural(next.length, "act"),
      happened(site, act, next),
    )}
<details class="group" id="where">
<summary>Where it is in the pod <span class="about">${plural(where.length, "table")}</span></summary>
${where.map((one) => question(site, one))}</details>`,
  );
}
