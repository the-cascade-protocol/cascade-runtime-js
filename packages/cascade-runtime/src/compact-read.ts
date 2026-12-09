// The sources a reply cites: each record's source by a short name (S1, S2, ...) and who wrote its documents, read from the
// questions the compact read once asked. It goes when replies cite from the store's calls (#1124).
import { textRow, type Row } from "./pod.js";
import {
  COMPACT_QUESTIONS,
  handlesOf,
  PROVENANCE_QUESTION,
} from "./pod-tools.js";

/** Where a `sources` line divides: before each part it names by its first words, whatever commas a name holds. */
const SOURCE_PART =
  /, (?=(?:retrieved|kept by|written by|asserted by|recorded by) )/;
/** A `sources` line's record, its document if it came from one, the document's retrieval date and author, and who asserted and recorded the record. */
function parseSource(line: string) {
  const [first = "", ...parts] = line.split(SOURCE_PART);
  const [, record, document] = /^(\S+)(?: from (\S+))?$/.exec(first) ?? [];
  const named = (words: string) =>
    parts.find((part) => part.startsWith(words))?.slice(words.length);
  return {
    record,
    document,
    retrieved: named("retrieved ")?.slice(0, 10),
    writtenBy: named("written by "),
    said: parts
      .filter((part) => /^(?:asserted|recorded) by /.test(part))
      .join(", "),
  };
}
const IRI =
  /pod:\/\/[^\s;,]+#[0-9a-f]{64}|urn:uuid:[0-9a-f-]{36}|ni:\/\/\/sha-256;[A-Za-z0-9_-]{43}/g;
const CODES: readonly (readonly [RegExp, string])[] = [
  [/https?:\/\/loinc\.org\/(?:rdf\/)?([\w-]+)/g, "loinc:$1"],
  [/https?:\/\/snomed\.info\/id\/(\d+)/g, "snomed:$1"],
  [/https:\/\/ns\.cascadeprotocol\.org\/codes\/([\w-]+)\/([\w.-]+)/g, "$1:$2"],
  [/https:\/\/ns\.cascadeprotocol\.org\/cascade#(\w+)/g, "$1"],
];
/** A `withdrawn` part's record, whose comma the part's words follow. */
const WITHDRAWN = /^(urn:\S+?), (?=withdrawn by )/;
interface Document {
  author?: string;
  retrieved?: string;
  kind?: string;
  /** The import that brought it, which with its author makes its source. */
  from?: string;
  /** For a record that came from no document, who asserted it and who recorded it, which is its source. */
  said?: string;
}

/** The rows of the compact read's questions, rewritten: handles for entries, sources for records and documents. */
class Rewriter {
  readonly handles: Map<string, string>;
  readonly #recordEntry = new Map<string, string>();
  readonly #recordDocument = new Map<string, string>();
  readonly #documents = new Map<string, Document>();
  readonly #sourceOf = new Map<string, string>();
  /** The entries with a row in this read, whose rows a cell need not restate. */
  readonly shown: Set<string>;
  readonly legend: string;
  /** Who wrote each source's documents, by its short name. */
  readonly writtenBy = new Map<string, string>();

  constructor(provenance: readonly Row[], views: readonly (readonly Row[])[]) {
    const document = (iri: string) =>
      this.#documents.get(iri) ?? this.#documents.set(iri, {}).get(iri)!;
    for (const each of provenance) {
      const row = textRow(each);
      if (row.record !== undefined && row.entry !== undefined)
        this.#recordEntry.set(row.record, row.entry);
      if (row.record !== undefined && row.document !== undefined)
        this.#recordDocument.set(row.record, row.document);
      if (row.document === undefined) continue;
      const it = document(row.document);
      it.author ??= row.hospital;
      it.retrieved ??= row.retrieved?.slice(0, 10);
      it.kind ??= row.importLabel;
      it.from ??= row.import;
    }
    for (const rows of views)
      for (const row of rows)
        for (const part of [row.sources ?? []].flat()) {
          const {
            record,
            document: iri,
            retrieved,
            writtenBy,
            said,
          } = parseSource(part);
          if (record === undefined) continue;
          if (iri === undefined) {
            if (said === "" || this.#recordDocument.has(record)) continue;
            this.#recordDocument.set(record, record);
            document(record).said = said;
            continue;
          }
          if (!this.#recordDocument.has(record))
            this.#recordDocument.set(record, iri);
          const it = document(iri);
          it.author ??= writtenBy;
          it.retrieved ??= retrieved;
        }
    const sources = new Map<string, string[]>();
    for (const [iri, it] of this.#documents) {
      const key = [
        it.author ?? "",
        it.retrieved ?? "",
        it.kind ?? "",
        it.said ?? it.from ?? iri,
      ].join("\t");
      sources.set(key, [...(sources.get(key) ?? []), iri]);
    }
    const lines: string[] = ["source\twritten by\tretrieved\timport\tdocument"];
    [...sources]
      .sort(
        ([a, x], [b, y]) => a.localeCompare(b) || x[0]!.localeCompare(y[0]!),
      )
      .forEach(([key, iris], at) => {
        const handle = `S${at + 1}`;
        for (const iri of iris) this.#sourceOf.set(iri, handle);
        const [author, retrieved, kind] = key.split("\t");
        const said = this.#documents.get(iris[0]!)!.said;
        if (author) this.writtenBy.set(handle, author);
        lines.push(
          [
            handle,
            author,
            retrieved,
            kind,
            said !== undefined
              ? said
              : iris.length === 1
                ? iris[0]!.replace(/^ni:\/\/\/sha-256;/, "").slice(0, 8)
                : `${iris.length} documents`,
          ].join("\t"),
        );
      });
    this.legend = lines.join("\n");
    this.handles = handlesOf([
      ...provenance.flatMap(({ entry }) => entry ?? []),
      ...views.flat().flatMap(({ entry }) => entry ?? []),
    ]);
    this.shown = new Set(views.flat().flatMap(({ entry }) => entry ?? []));
  }

  /** The short name of the source a record or document is from. */
  sourceOf(iri: string): string | undefined {
    return this.#sourceOf.get(this.#recordDocument.get(iri) ?? iri);
  }

  /** `text` with every name of an entry, record or document it holds as its handle, and every code as system:code. */
  text(text: string): string {
    return CODES.reduce(
      (it, [code, short]) => it.replace(code, short),
      text,
    ).replace(IRI, (iri) => this.handles.get(iri) ?? this.sourceOf(iri) ?? iri);
  }

  /**
   * A cell's parts: each part a value names an entry, record or document by is rewritten, parts of one value from
   * several sources made one.
   */
  cell(parts: readonly string[], entry: string | undefined): string[] {
    const bySaid = new Map<string, string[]>();
    parts.forEach((part, at) => {
      const [first = "", rest = ""] = part
        .replace(WITHDRAWN, "$1 ")
        .split(/ (.*)/s);
      const handle = this.handles.get(first);
      const source = first.startsWith("urn:")
        ? this.sourceOf(first)
        : undefined;
      if (source === undefined) {
        bySaid.set(`\u0000${at}`, [
          handle === undefined
            ? this.text(part)
            : this.shown.has(first) || rest === ""
              ? handle
              : `${handle} ${this.text(rest)}`,
        ]);
        return;
      }
      const holder = this.#recordEntry.get(first);
      const said = [
        ...(entry !== undefined && holder !== undefined && holder !== entry
          ? [`in ${this.handles.get(holder) ?? holder}`]
          : []),
        ...(rest === "" ? [] : [this.text(rest)]),
      ].join(" ");
      const sources = bySaid.get(said) ?? bySaid.set(said, []).get(said)!;
      if (!sources.includes(source)) sources.push(source);
    });
    return [...bySaid].map(([said, it]) =>
      said.startsWith("\u0000")
        ? it[0]!
        : `${inOrder(it)}${said === "" ? "" : ` ${said}`}`,
    );
  }

  /** The sources of a row's records, as `sources` names them. */
  from(value: string | readonly string[]): string {
    return inOrder(
      [...[value].flat().join("; ").matchAll(IRI)].flatMap(
        ([iri]) => this.sourceOf(iri) ?? [],
      ),
    );
  }
}

/** Sources by their number, each once, as one cell lists them. */
const inOrder = (sources: readonly string[]) =>
  [...new Set(sources)]
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    .join(",");

/** The sources of a pod's records as a whole compact read names them: each record's source and who wrote it. */
export interface CompactSources {
  /** The short name (`S3`) of the source a record is from; undefined for a record of no document the read names. */
  of(record: string): string | undefined;
  /** Who wrote a source's documents, by its short name. */
  writtenBy(source: string): string | undefined;
}

/** The sources a whole compact read of a pod names, read from the questions that read asks. */
export async function compactSources(
  ask: (question: string) => Promise<readonly Row[]>,
): Promise<CompactSources> {
  const [provenance, ...views] = await Promise.all(
    [PROVENANCE_QUESTION, ...COMPACT_QUESTIONS].map(ask),
  );
  const rewrite = new Rewriter(provenance!, views);
  return {
    of: (record) => rewrite.sourceOf(record),
    writtenBy: (source) => rewrite.writtenBy.get(source),
  };
}
