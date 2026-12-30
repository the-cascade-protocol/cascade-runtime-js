import {
  type ImportRow,
  type KindCount,
  short,
} from "@cascade-runtime/pod-store";
import type { EntryListed, StoreCalls } from "@cascade-runtime/pod-store/node";
import { type Chrome, type Content, type Html, markup, shell } from "./html.js";
import { STYLESHEET, STYLESHEET_FILE } from "./stylesheet.js";

/**
 * A pod's pages from the store's calls (#1124): what the pod holds of each kind, each kind's entries, each entry with its
 * members, each record with its history, each import with what it wrote and what it did not carry, and what waits on the
 * person. Every page is rows in tables, as the calls give them: names come from the data, and an IRI that names nothing
 * is shown as it is.
 */

/** Every page of the pod and the stylesheet, by path from the site's root. */
export function storePages(
  store: StoreCalls,
  chrome: Chrome = {},
  paths: Paths = new Paths(),
  /** Pages beside the pod's, such as the explorer and the story, which every page's nav links. */
  beside: readonly { readonly href: string; readonly label: string }[] = [],
  /** Whose pod it is, as its manifest titles it; else the name the store gives the person it is about. */
  named?: string,
): Map<string, string> {
  const pages = new Map<string, Html>();
  /** Each page's heading, which its title leads with. */
  const headings = new Map<string, string>();
  const counts = (store.counts() as readonly KindCount[]).filter(
    ({ records, entries }) => records > 0 || entries > 0,
  );
  const imports = everyImport(store);
  const subjects = store.subjects();
  const title = named ?? subjects[0]?.name ?? "The pod";
  const profiles = subjects.flatMap(({ id, name, profiles: theirs }) =>
    theirs.map((profile) => ({ ...profile, of: name ?? short(id) })),
  );

  const entriesOf = new Map<string, EntryListed[]>();
  for (const { kind, entries } of counts)
    if (entries > 0) entriesOf.set(kind, everyEntry(store, kind));

  const records = new Set<string>();
  for (const [, entries] of entriesOf)
    for (const { id } of entries)
      for (const member of store.entry(id)?.members ?? [])
        records.add(member.record);
  const imported = imports.map((row) => store.import(row.id));
  for (const each of imported)
    for (const { record } of each?.records ?? []) records.add(record);

  const entryLink = (id: string, name: string | null): Html =>
    markup`<a href="${paths.of("entries", id)}">${name ?? short(id)}</a>`;
  const recordLink = (id: string): Html =>
    records.has(id)
      ? markup`<a href="${paths.of("records", id)}"><code>${short(id)}</code></a>`
      : markup`<code>${short(id)}</code>`;
  const importLink = (id: string, label: string | null): Html =>
    imports.some((row) => row.id === id)
      ? markup`<a href="${paths.of("imports", id)}">${label ?? short(id)}</a>`
      : markup`<code>${short(id)}</code>`;
  const iris = (list: readonly string[]): Html =>
    markup`${list.map((one, index) => markup`${index > 0 && markup`<br>`}<code>${short(one)}</code>`)}`;

  pages.set(
    "index.html",
    markup`<h1>${title}</h1>
${
  profiles.length > 0 &&
  markup`<h2>Whose it is</h2>
${table(
  ["subject", "profile", "counted as theirs"],
  profiles.map((profile) => [
    profile.of,
    recordLink(profile.id),
    profile.counted ? "yes" : "no",
  ]),
)}`
}<h2>What it holds</h2>
${table(
  ["kind", "entries", "records", "with a current version"],
  counts.map(({ kind, entries, records: held, current }) => [
    entries > 0
      ? markup`<a href="${paths.of("kinds", kind)}">${kind}</a>`
      : kind,
    entries,
    held,
    current,
  ]),
)}<h2>Waiting on you</h2>
${table(
  ["what", "about", "names"],
  store
    .review()
    .map((item) => [
      item.kind,
      iris([item.about]),
      iris(item.names.map(({ iri }) => iri)),
    ]),
)}<h2>Imports</h2>
${table(
  ["started", "import", "adapter", "added", "changed"],
  imports.map((row) => [
    row.started,
    importLink(row.id, row.label ?? row.kind),
    row.adapter,
    row.added,
    row.changed,
  ]),
)}`,
  );

  for (const [kind, entries] of entriesOf) {
    headings.set(paths.of("kinds", kind), kind);
    pages.set(
      paths.of("kinds", kind),
      markup`<h1>${kind}</h1>
${table(
  ["name", "status", "criticality", "date", "sources"],
  entries.map((entry) => [
    entryLink(entry.id, entry.name),
    entry.status,
    entry.criticality,
    entry.date,
    entry.sources,
  ]),
)}`,
    );
    for (const listed of entries) {
      const entry = store.entry(listed.id);
      if (entry === undefined) continue;
      headings.set(
        paths.of("entries", entry.id),
        entry.name ?? short(entry.id),
      );
      pages.set(
        paths.of("entries", entry.id),
        markup`<h1>${entry.name ?? short(entry.id)}</h1>
${table(
  ["kind", "status", "criticality", "date"],
  [
    [
      markup`<a href="${paths.of("kinds", entry.kind)}">${entry.kind}</a>`,
      entry.status,
      entry.criticality,
      entry.date,
    ],
  ],
)}<h2>Its records</h2>
${table(
  ["record", "lead", "name", "status", "version", "documents"],
  entry.members.map((member) => [
    recordLink(member.record),
    member.lead ? "lead" : "",
    member.name,
    member.status,
    member.version === null ? null : iris([member.version]),
    iris(member.documents),
  ]),
)}<p><code>${entry.id}</code></p>
`,
      );
    }
  }

  for (const id of records) {
    const record = store.record(id, { history: true });
    if (record === undefined) continue;
    headings.set(
      paths.of("records", id),
      record.sourceRecordId === null
        ? record.kind
        : `${record.kind} ${record.sourceRecordId}`,
    );
    pages.set(
      paths.of("records", id),
      markup`<h1>${record.kind}${record.sourceRecordId !== null && markup` <code>${record.sourceRecordId}</code>`}</h1>
${table(
  ["entry", "current revision", "current version"],
  [
    [
      record.entry === null
        ? null
        : entryLink(record.entry, store.entry(record.entry)?.name ?? null),
      record.current === null ? null : iris([record.current.revision]),
      record.current === null ? null : iris([record.current.version]),
    ],
  ],
)}<h2>Its revisions</h2>
${table(
  [
    "written",
    "source changed",
    "observed as of",
    "observed as of basis",
    "version",
    "documents",
    "by",
  ],
  (record.revisions ?? []).map((revision) => [
    revision.written,
    revision.sourceChanged,
    revision.observedAsOf,
    revision.observedAsOfBasis,
    revision.version === null ? null : iris([revision.version]),
    iris(revision.documents),
    markup`${revision.acts.map((act, index) => markup`${index > 0 && markup`<br>`}${importLink(act, null)}`)}`,
  ]),
)}<h2>Judgments that name it or a revision of it</h2>
${table(
  ["judgment", "verdict", "earlier", "members", "by", "at", "stands"],
  record.judgments.map((judgment) => [
    iris([judgment.id]),
    judgment.verdict === null ? null : short(judgment.verdict),
    judgment.earlier === undefined ? null : iris([judgment.earlier]),
    judgment.members?.join(", ") ?? null,
    judgment.by === null ? null : iris([judgment.by]),
    judgment.at,
    judgment.stands ? "yes" : "no",
  ]),
)}<p><code>${record.id}</code></p>
`,
    );
  }

  for (const each of imported) {
    if (each === undefined) continue;
    headings.set(paths.of("imports", each.id), each.label ?? each.kind);
    pages.set(
      paths.of("imports", each.id),
      markup`<h1>${each.label ?? each.kind}</h1>
${table(
  ["started", "adapter", "documents"],
  [[each.started, each.adapter, iris(each.documents)]],
)}<h2>What it wrote</h2>
${table(
  ["record", "kind", "arrived"],
  each.records.map((row) => [recordLink(row.record), row.kind, row.arrived]),
)}<h2>What it did not carry</h2>
${table(
  ["document", "place", "how many", "first at"],
  each.notCarried.map((row) => [
    iris([row.document]),
    row.place,
    row.count,
    row.first,
  ]),
)}<h2>Findings</h2>
${table(
  ["finding"],
  each.findings.map((finding) => [iris([finding])]),
)}<p><code>${each.id}</code></p>
`,
    );
  }

  const out = new Map<string, string>();
  for (const [path, main] of pages)
    out.set(
      path,
      storePage(path, main, title, chrome, beside, headings.get(path)),
    );
  out.set(STYLESHEET_FILE, STYLESHEET);
  return out;
}

/** A page of the pod's site, `main` in the site's chrome, its links made from its own folder. */
export function storePage(
  path: string,
  main: Html,
  title: string,
  chrome: Chrome,
  beside: readonly { readonly href: string; readonly label: string }[] = [],
  /** The page's own heading, which its title leads with; the front page's title is the pod's alone. */
  heading?: string,
): string {
  const up = "../".repeat(path.split("/").length - 1);
  return relinked(
    shell({
      chrome,
      title:
        path === "index.html"
          ? title === "The pod"
            ? title
            : ["The pod · ", title]
          : [heading ?? path, " · ", title],
      stylesheet: `${up}${STYLESHEET_FILE}`,
      nav: markup`<a href="${up}index.html">${title}</a>${beside.map(({ href, label }) => markup` <a href="${up}${href}">${label}</a>`)}`,
      main,
    }),
    up,
  );
}

/** A table of rows, or a line saying there are none. */
function table(head: readonly string[], rows: readonly Content[][]): Html {
  if (rows.length === 0) return markup`<p class="none">None.</p>\n`;
  return markup`<table>
<thead><tr>${head.map((column) => markup`<th>${column}</th>`)}</tr></thead>
<tbody>
${rows.map(
  (row) =>
    markup`<tr>${row.map((cell, index) => markup`<td data-label="${head[index] ?? ""}">${cell === null || cell === undefined || cell === "" ? "—" : cell}</td>`)}</tr>
`,
)}</tbody>
</table>
`;
}

/** Each page's own path for a thing, by its folder and the end of its IRI; a second thing ending the same gets a number. */
export class Paths {
  readonly #given = new Map<string, string>();
  readonly #taken = new Set<string>();
  readonly #of = new Map<string, string>();

  of(folder: string, id: string): string {
    const key = `${folder} ${id}`;
    const found = this.#given.get(key);
    if (found !== undefined) return found;
    const stem =
      (
        id
          .replace(/[/#:]+$/, "")
          .split(/[/#:]/)
          .pop() ?? ""
      )
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .slice(0, 80) || "thing";
    let path = `${folder}/${stem}.html`;
    for (let n = 2; this.#taken.has(path); n++)
      path = `${folder}/${stem}-${n}.html`;
    this.#taken.add(path);
    this.#given.set(key, path);
    this.#of.set(id, path);
    return path;
  }

  /** The page given the thing, in whichever folder, or none. */
  given(id: string): string | undefined {
    return this.#of.get(id);
  }
}

/** Every link a page holds that is written from the site's root, made one from the page's folder. */
function relinked(page: Html, up: string): string {
  return up === ""
    ? page.text
    : page.text.replace(
        / href="(?![a-z][a-z0-9+.-]*:|#|\/|\.\.\/)/gi,
        ` href="${up}`,
      );
}

function everyEntry(store: StoreCalls, kind: string): EntryListed[] {
  const found: EntryListed[] = [];
  let cursor: string | undefined;
  do {
    const page = store.entries(
      {
        kind,
        limit: 500,
        ...(cursor === undefined ? {} : { cursor }),
      },
      "whole",
    );
    found.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

function everyImport(store: StoreCalls): ImportRow[] {
  const found: ImportRow[] = [];
  let cursor: string | undefined;
  do {
    const page = store.imports({
      limit: 500,
      ...(cursor === undefined ? {} : { cursor }),
    });
    found.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}
