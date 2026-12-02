import { type Row, type Term, written } from "@cascade-runtime/runtime";
import type { Answer } from "./answer.js";
import { type Content, type Html, markup } from "./html.js";
import { layout, none, question, queryControl } from "./pages.js";
import {
  type ActRow,
  channelClass,
  historyOf,
  judged,
  named,
  plural,
  said,
} from "./pod-front.js";
import type { Site } from "./site.js";
import { FILED, HISTORY, IMPORTED, PULLED } from "./terms.js";

const REVISIONS = "record/Its revisions, in the order they arrived";
const NAMING = "profile/Which records name it";
const WHOSE = "profile/Whose it is counted as";
const OWN = "pod/The person this pod is about";
const JUDGED = "judgment/Who judged what";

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
  ) => markup`<tr><td data-label="Asked for">${named(site, row.get("recordClass"))}</td><td data-label="Answer">${val(row, "answer")}</td><td data-label="Source">${val(row, "hospital")}</td><td data-label="Retrieved">${said(val(row, "retrieved"))}</td></tr>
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
  return markup`<dl class="layout">
${sources.length > 0 && markup`<dt>Source</dt><dd>${sources.join(", ")}</dd>\n`}${retrieved.length > 0 && markup`<dt>Retrieved</dt><dd>${retrieved.map((time, at) => markup`${at === 0 ? "" : "; "}<time datetime="${time}">${said(time)}</time>`)}</dd>\n`}${by.length > 0 && markup`<dt>Written down by</dt><dd>${by.join(", ")}</dd>\n`}<dt>Its bytes</dt><dd>${
    documents.length === 0
      ? "No download: nothing was kept from a file."
      : markup`<details class="expand"><summary>Kept in the pod: ${plural(documents.length, "document")}</summary><ul>${documents.map(
          (document) => {
            const href = site.href(document);
            const label = labels.get(document.value) ?? "the document";
            return markup`<li>${href === undefined ? label : markup`<a href="${href}">${label}</a>`}</li>`;
          },
        )}</ul></details>`
  }</dd>
</dl>
${queryControl(site, answer)}`;
}

/** One thing that happened, to be listed in the order of the times: the time it started, when the pod says, and its markup. */
interface Item {
  readonly at: number;
  readonly html: Html;
}

const byTime = (items: readonly Item[]): Html[] =>
  [...items].sort((a, b) => a.at - b.at).map(({ html }) => html);

const instant = (started: string | undefined): number =>
  started === undefined || Number.isNaN(Date.parse(started))
    ? Number.POSITIVE_INFINITY
    : Date.parse(started);

/**
 * The About that says whose each profile of the import's records is, or that none does: those started at or after the
 * import apart from those already said before it. The profile that is the pod's own person needs no About.
 */
export function aboutOf(
  site: Site,
  records: readonly Term[],
  importStarted: string | undefined,
):
  | { next: Item[]; already: Item[]; profiles: number; tables: Html }
  | undefined {
  const naming = site.question(NAMING).ofAny("record", records, records);
  const own = new Set(
    site.question(OWN).rows.flatMap((row) => val(row, "subject") ?? []),
  );
  const profiles = distinct(
    naming.rows.map((row) => row.get("profile")),
  ).filter((profile) => !own.has(profile.value));
  if (profiles.length === 0) return undefined;
  const whose = site.question(WHOSE).ofAny("profile", profiles);
  const acts = actsOf(site);
  const withdrawals = site.question(JUDGED).rows;
  const labelOf = (profile: Term): string | undefined =>
    naming.rows
      .find((row) => val(row, "profile") === profile.value)
      ?.get("profileLabel")?.value;
  const next: Item[] = [];
  const already: Item[] = [];
  const begun = instant(importStarted);
  const since = Number.isFinite(begun) ? begun : Number.NEGATIVE_INFINITY;
  for (const profile of profiles) {
    const says = [
      ...new Map(
        whose.rows
          .filter((row) => val(row, "profile") === profile.value)
          .flatMap((row) => {
            const about = row.get("about");
            return about === undefined ? [] : [[about.value, row] as const];
          }),
      ).values(),
    ];
    const label = labelOf(profile);
    if (says.length === 0)
      next.push({
        at: Number.POSITIVE_INFINITY,
        html: markup`<div class="next"><p>No About says whose ${named(site, profile, label)} is. Until one counts, the matcher does not take the records that name it.</p></div>
`,
      });
    for (const row of says) {
      const about = val(row, "about") ?? "";
      const act = acts.get(about);
      const started = act === undefined ? undefined : val(act.row, "started");
      const channel = act === undefined ? undefined : val(act.row, "channel");
      const withdrawn = withdrawals
        .filter((one) => val(one, "retracts") === about)
        .map((one) => {
          const back = acts.get(val(one, "judgment") ?? "");
          const by = back?.saidBy ?? [];
          const when =
            back === undefined ? undefined : val(back.row, "started");
          return markup`withdrawn by ${by.length > 0 ? by.join(", ") : "someone"}${when !== undefined && markup` on <time datetime="${when}">${said(when)}</time>`}`;
        });
      const counts = val(row, "counts") === "true";
      const html = markup`<div class="next"><p>${started !== undefined && markup`<time datetime="${started}">${said(started)}</time> · `}${channel !== undefined && markup`<span class="ch ${channelClass(channel)}">${channel}</span> `}${act !== undefined && act.saidBy.length > 0 ? `${act.saidBy.join(", ")} said` : "Someone said"} whose ${named(site, profile, label)} is: ${named(site, row.get("about"), val(row, "aboutLabel"))} (an About${counts ? "" : ", which does not count"}${withdrawn.length > 0 && markup`: ${withdrawn.map((one, at) => markup`${at === 0 ? "" : "; "}${one}`)}`}).</p></div>
`;
      const at = instant(started);
      (at < since ? already : next).push({ at, html });
    }
  }
  return {
    next,
    already,
    profiles: profiles.length,
    tables: markup`${queryControl(site, naming)}${queryControl(site, whose)}`,
  };
}

/** The matcher runs this import informed, each with the judgments it filed. */
function runsOf(site: Site, act: Term, count: number): Item[] {
  const runs = [...actsOf(site).values()].filter(
    (one) => val(one.row, "cause") === act.value,
  );
  const filed = site.question(FILED);
  return runs.map((run) => {
    const judgments = filed.rows.filter(
      (row) => val(row, "run") === run.act.value,
    );
    const started = val(run.row, "started");
    return {
      at: instant(started),
      html: markup`<div class="next" data-act="${run.act.value}">
<p>${started !== undefined && markup`<time datetime="${started}">${said(started)}</time> · `}<span class="ch match">Matcher</span> A matcher run, informed by this import, took its ${plural(count, "record")}${judgments.length === 0 ? " and filed no judgment" : ""}.</p>
${judgments.length > 0 && judged(site, filed, run.act, judgments).opens}</div>
`,
    };
  });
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
  const title = `${who.length > 0 ? who.join(" and ") : (label ?? channel ?? "An import")}, ${said(started)}`;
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
  const entries = distinct(own.map((row) => row.get("entry")));
  const documents = distinct(revisions.rows.map((row) => row.get("document")));
  const pulled = site.question(PULLED).ofAny("document", documents);
  const about = aboutOf(site, records, started);
  const next = [...(about?.next ?? []), ...runsOf(site, act, records.length)];
  const where = site.about(act, "import");
  const arrived = `${newRecords} new and ${plural(versions, "new version")}`;
  const searches = new Set(pulled.rows.map((row) => val(row, "recordClass")));
  const already = about?.already ?? [];
  return layout(
    site,
    title,
    markup`<p class="kind">${byHand ? "Entry session" : "Import"}</p>
<h1>${title}</h1>
${
  channel !== undefined &&
  markup`<p><span class="ch ${channelClass(channel)}">${channel}</span></p>
`
}<p class="lede">${byHand ? "This session" : "This import"} started on ${said(started)}${history !== undefined && history.saidBy.length > 0 && ` and was said by ${history.saidBy.join(", ")}`}. It brought ${plural(records.length, "record")}: ${arrived}, shown in ${entries.length === 1 ? "1 entry" : `${entries.length} entries`}.</p>
<p class="iri"><code>${act.value}</code></p>
<p class="about"><a href="index.html#history">The pod's History</a></p>
${byHand ? "" : part("download", "The download", plural(documents.length, "document"), download(site, revisions, history))}${part("brought", "What it brought", `${plural(records.length, "record")} · ${arrived}`, [broughtTable(site, own), queryControl(site, brought)])}${byHand ? "" : part("answered", "What the source answered", plural(searches.size, "search", "searches"), pulled.rows.length === 0 ? none(site, pulled, false) : [answered(site, pulled.rows), queryControl(site, pulled)])}${part(
      "next",
      "What happened next",
      plural(next.length, "act"),
      next.length === 0
        ? markup`<p>Nothing is recorded as happening because of this import.</p>
`
        : byTime(next),
    )}${
      already.length > 0 &&
      part(
        "already",
        "Already said",
        plural(already.length, "About"),
        byTime(already),
      )
    }${
      about !== undefined &&
      part(
        "about",
        "Whose the profiles are",
        plural(about.profiles, "profile"),
        about.tables,
      )
    }
<details class="group" id="where">
<summary>Where it is in the pod <span class="about">${plural(where.length, "table")}</span></summary>
${where.map((one) => question(site, one))}</details>`,
  );
}
