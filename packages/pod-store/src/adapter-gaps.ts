import type { Database } from "@cascade-runtime/runtime";
import type { ShortReferences } from "./short-references.js";
import { long, short } from "./terms.js";

/** One thing an adapter reported of a document as it converted it (`cascade:AdapterGap`). */
export interface AdapterGap {
  /** Its kind, a concept of the adapter's own scheme of gaps. */
  readonly kind: string;
  /** The place in the document: a JSON Pointer, or an XPath for an XML document. */
  readonly at: string;
  readonly value: string | null;
  /** The record it is about; null where none was read from a place that holds it. */
  readonly record: string | null;
  readonly recordRef?: string;
}

/** What an adapter reported of one document. */
export interface DocumentGaps {
  readonly document: string;
  readonly documentRef?: string;
  /** Empty where it reported nothing; null where the pod does not know, the document kept before a runtime kept these. */
  readonly gaps: readonly AdapterGap[] | null;
}

// A gap is an annotation the layout has no table for: its statements are in `other`, but for a JSON document's selector.
// Each is found by the index on a value, from its document or its record, and no other annotation is read.
const SAID = `
  CROSS JOIN is_a gap ON gap.subject = tgt.subject AND gap.class = 'cascade:AdapterGap'
  CROSS JOIN other body INDEXED BY other_subject ON body.subject = gap.subject AND body.predicate = 'oa:hasBody'
  CROSS JOIN other sel INDEXED BY other_subject ON sel.subject = src.subject AND sel.predicate = 'oa:hasSelector'
  LEFT JOIN selector s ON s.iri = sel.object
  LEFT JOIN other place INDEXED BY other_subject ON place.subject = sel.object AND place.predicate = 'rdf:value'
  LEFT JOIN other val INDEXED BY other_subject ON val.subject = gap.subject AND val.predicate = 'cascade:gapValue'
  LEFT JOIN other rec INDEXED BY other_subject ON rec.subject = gap.subject AND rec.predicate = 'cascade:gapInRecord'`;
const COLUMNS = `src.object AS document, body.object AS kind, coalesce(s.value, place.object) AS at,
  val.object AS value, val.datatype AS datatype, rec.object AS record`;

/** What the adapters reported of the documents a pod holds: `import(id).adapterGaps`, `record(id, { include: ["adapterGaps"] })`. */
export class AdapterGaps {
  constructor(
    private readonly db: Database,
    private readonly references: ShortReferences,
  ) {}

  /** Of each of the documents, in their order. */
  ofDocuments(documents: readonly string[]): DocumentGaps[] {
    return this.#told(
      documents,
      this.db
        .prepare(
          `SELECT ${COLUMNS}
           FROM json_each(?) document
           CROSS JOIN other src INDEXED BY other_value ON src.predicate = 'oa:hasSource' AND src.object = document.value
           CROSS JOIN other tgt INDEXED BY other_value ON tgt.predicate = 'oa:hasTarget' AND tgt.object = src.subject${SAID}`,
        )
        .all(JSON.stringify(documents.map(short))),
    );
  }

  /** Of one record, by each document an import read a revision of it from, and each other that holds a gap about it. */
  ofRecord(record: string): DocumentGaps[] {
    const rows = this.db
      .prepare(
        `SELECT ${COLUMNS}
         FROM other about INDEXED BY other_value
         CROSS JOIN other tgt INDEXED BY other_subject ON tgt.subject = about.subject AND tgt.predicate = 'oa:hasTarget'
         CROSS JOIN other src INDEXED BY other_subject ON src.subject = tgt.object AND src.predicate = 'oa:hasSource'${SAID}
         WHERE about.predicate = 'cascade:gapInRecord' AND about.object = ?`,
      )
      .all(short(record));
    const read = this.db
      .prepare(
        `SELECT DISTINCT d.document FROM revision r
         JOIN revision_document d ON d.revision = r.iri
         JOIN activity_used u ON u.used = d.document
         JOIN is_a i ON i.subject = u.activity AND i.class = 'cascade:DocumentImport'
         WHERE r.record = ?`,
      )
      .all(short(record));
    const documents = new Set(
      [...read, ...rows].map((row) => String(row["document"])),
    );
    return this.#told([...documents].sort(), rows);
  }

  #told(
    documents: readonly string[],
    rows: readonly Readonly<Record<string, unknown>>[],
  ): DocumentGaps[] {
    const counted = this.db.prepare(
      "SELECT 1 FROM other WHERE subject = ? AND predicate = 'cascade:adapterGapCount' LIMIT 1",
    );
    const byDocument = new Map<string, AdapterGap[]>();
    for (const row of rows) {
      const document = String(row["document"]);
      const gaps = byDocument.get(document) ?? [];
      byDocument.set(document, gaps);
      const record =
        row["record"] === null ? null : long(String(row["record"]));
      gaps.push({
        kind: long(String(row["kind"])),
        at: String(row["at"]),
        value:
          row["value"] === null
            ? null
            : row["datatype"] === ""
              ? long(String(row["value"]))
              : String(row["value"]),
        record,
        ...(record === null ? {} : this.#ref("recordRef", record)),
      });
    }
    return documents.map((document) => ({
      document: long(document),
      ...this.#ref("documentRef", long(document)),
      gaps:
        counted.get(short(document)) === undefined
          ? null
          : (byDocument.get(short(document)) ?? []).sort(
              (a, b) =>
                compared(a.kind, b.kind) ||
                compared(a.at, b.at) ||
                compared(a.value ?? "", b.value ?? ""),
            ),
    }));
  }

  #ref(key: "recordRef" | "documentRef", name: string) {
    const ref = this.references.of(name);
    return ref === undefined ? {} : { [key]: ref };
  }
}

const compared = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
