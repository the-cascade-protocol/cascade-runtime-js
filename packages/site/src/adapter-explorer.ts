import { parse } from "yaml";
import type { AdapterView } from "./adapters.js";
import { type Chrome, type Html, markup, shell as pageShell } from "./html.js";
import { STYLESHEET_FILE } from "./stylesheet.js";

/** The folder of an adapter that holds its tables, one file for each kind of record. */
export const TABLES_FOLDER = "tables/";

/** A row of an adapter's table, as its file writes it. */
interface Row {
  readonly path?: string | readonly string[];
  readonly predicate?: string;
  readonly rule?: string;
  readonly gap?: string;
  /** The gap of each name the row's rule reports under, where it reports more than one thing. */
  readonly gaps?: Record<string, unknown>;
  readonly on?: string;
  readonly when?: unknown;
  readonly with?: Record<string, unknown>;
}

/** An adapter's table, as its file writes it, and the file. */
export interface AdapterTable {
  readonly file: string;
  readonly kind: string;
  /** Where a record of the kind stands in a source: one place, or several. */
  readonly from?: Record<string, unknown> | readonly Record<string, unknown>[];
  readonly becomes?: string;
  readonly rows: readonly Row[];
}

/** The adapter's tables, read from its files' text by path: those every kind of record has first, then by kind. */
export function tablesOf(files: ReadonlyMap<string, string>): AdapterTable[] {
  const tables = [...files]
    .filter(
      ([path]) => path.startsWith(TABLES_FOLDER) && path.endsWith(".yaml"),
    )
    .map(([file, text]): AdapterTable => {
      const read = parse(text) as Partial<AdapterTable> | null;
      if (typeof read?.kind !== "string")
        throw new Error(`${file} names no kind of record`);
      return { ...read, file, kind: read.kind, rows: read.rows ?? [] };
    });
  const all = (table: AdapterTable): number => (table.kind === "all" ? 0 : 1);
  return tables.sort(
    (a, b) =>
      all(a) - all(b) ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      (a.file < b.file ? -1 : 1),
  );
}

const written = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

const settings = (given: Record<string, unknown> | undefined): string =>
  Object.entries(given ?? {})
    .map(([name, value]) => `${name}: ${written(value)}`)
    .join(", ");

const sources = (from: AdapterTable["from"]): string =>
  [from ?? []]
    .flat()
    .map((source) => settings(source))
    .filter((source) => source !== "")
    .join(" or ");

const paths = (path: Row["path"]): string =>
  path === undefined ? "" : typeof path === "string" ? path : path.join(", ");

function rowsOf(table: AdapterTable): Html {
  return markup`<div class="tw-x"><table class="rows"><thead><tr><th>path in the source</th><th>written as</th><th>rule</th><th>the rule's settings</th><th>reported as</th></tr></thead><tbody>
${table.rows.map(
  (row) =>
    markup`<tr><td><code>${paths(row.path)}</code></td><td><code>${row.predicate ?? ""}</code></td><td><code>${row.rule ?? ""}</code></td><td>${[settings(row.with), row.on === undefined ? "" : `on: ${row.on}`, row.when === undefined ? "" : `when: ${written(row.when)}`].filter((part) => part !== "").join("; ")}</td><td><code>${[row.gap ?? "", settings(row.gaps)].filter((part) => part !== "").join(", ")}</code></td></tr>\n`,
)}</tbody></table></div>`;
}

const encoder = new TextEncoder();

/**
 * An adapter's explorer, one page: each of its tables as its file writes it, a row for each path it reads, with what
 * the path is written as, the rule that reads it, and what is reported where nothing is written.
 */
export function adapterExplorer(
  view: AdapterView,
  tables: readonly AdapterTable[],
  chrome: Chrome,
): Uint8Array {
  const up = "../../";
  return encoder.encode(
    pageShell({
      chrome,
      title: markup`${view.title} · Cascade adapters`,
      stylesheet: `${up}${STYLESHEET_FILE}`,
      hubRoot: up,
      nav: markup`<a href="../index.html">Adapters</a>`,
      main: markup`<h1>${view.title}</h1>
<p class="lede">The adapter's tables, as they are in <a href="${view.tree}${TABLES_FOLDER}"><code>${TABLES_FOLDER}</code></a> at <a href="${view.tree}"><code>${view.commit.slice(0, 7)}</code></a>: one for each kind of record, a row for each path it reads.</p>
<ul>
${tables.map((table) => markup`<li><a href="#${table.file.slice(TABLES_FOLDER.length, -".yaml".length)}">${table.kind}</a>${table.becomes === undefined ? "" : markup` becomes <code>${table.becomes}</code>`}</li>\n`)}</ul>
${tables.map(
  (table) =>
    markup`<h2 class="part" id="${table.file.slice(TABLES_FOLDER.length, -".yaml".length)}">${table.kind}</h2>
<p class="about"><a href="${view.tree}${table.file}"><code>${table.file}</code></a>${sources(table.from) === "" ? "" : markup` · from <code>${sources(table.from)}</code>`}${table.becomes === undefined ? "" : markup` · becomes <code>${table.becomes}</code>`}</p>
${rowsOf(table)}
`,
)}`,
    }).text,
  );
}
