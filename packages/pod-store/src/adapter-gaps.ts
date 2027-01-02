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

/** A place as `cascade:gapPlaces` holds it, in an array of them in JSON. */
interface KeptPlace {
  readonly at: string;
  readonly value?: string;
  readonly record?: string;
}

/** What the adapters reported of the documents a pod holds: `import(id).adapterGaps`, `record(id, { include: ["adapterGaps"] })`. */
export class AdapterGaps {
  constructor(
    private readonly db: Database,
    private readonly references: ShortReferences,
  ) {}

  /** Of each of the documents, in their order. */
  ofDocuments(documents: readonly string[]): DocumentGaps[] {
    return this.#told(documents.map(short));
  }

  /** Of one record, by each document an import read a revision of it from, and each other that holds a gap about it. */
  ofRecord(record: string): DocumentGaps[] {
    const documents = this.db
      .prepare(
        `SELECT d.document FROM revision r
         JOIN revision_document d ON d.revision = r.iri
         JOIN activity_used u ON u.used = d.document
         JOIN is_a i ON i.subject = u.activity AND i.class = 'cascade:DocumentImport'
         WHERE r.record = ?
         UNION
         SELECT subject FROM other INDEXED BY other_value
         WHERE predicate = 'cascade:gapInRecord' AND object = ?
         ORDER BY 1`,
      )
      .all(short(record), short(record))
      .map((row) => String(row["document"]));
    return this.#told(documents, record);
  }

  #told(documents: readonly string[], about?: string): DocumentGaps[] {
    // An annotation has no table in the layout: its statements are in `other`, found from its document.
    const counted = this.db.prepare(
      "SELECT 1 FROM other INDEXED BY other_subject WHERE subject = ? AND predicate = 'cascade:adapterGapCount' LIMIT 1",
    );
    const kept = this.db.prepare(
      `SELECT body.object AS kind, places.object AS places
       FROM other src INDEXED BY other_value
       CROSS JOIN other tgt INDEXED BY other_value ON tgt.predicate = 'oa:hasTarget' AND tgt.object = src.subject
       CROSS JOIN other places INDEXED BY other_subject ON places.subject = tgt.subject AND places.predicate = 'cascade:gapPlaces'
       CROSS JOIN other body INDEXED BY other_subject ON body.subject = tgt.subject AND body.predicate = 'oa:hasBody'
       WHERE src.predicate = 'oa:hasSource' AND src.object = ?`,
    );
    return documents.map((document) => ({
      document: long(document),
      ...this.#ref("documentRef", long(document)),
      gaps:
        counted.get(document) === undefined
          ? null
          : kept
              .all(document)
              .flatMap((row) =>
                (JSON.parse(String(row["places"])) as KeptPlace[])
                  .filter(
                    ({ record }) => about === undefined || record === about,
                  )
                  .map(({ at, value, record }): AdapterGap => ({
                    kind: long(String(row["kind"])),
                    at,
                    value: value ?? null,
                    record: record ?? null,
                    ...(record === undefined
                      ? {}
                      : this.#ref("recordRef", record)),
                  })),
              )
              .sort(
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
