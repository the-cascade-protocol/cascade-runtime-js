import type { Database } from "@cascade-runtime/runtime";

/** One revision of a record: the version it carries, the documents it was read from, and whether it is current. */
export interface RevisionRead {
  readonly revision: string;
  readonly version: string | null;
  readonly documents: readonly string[];
  readonly current: boolean;
}

/** One member of an entry, by its current revision, that revision's version and the documents it was read from. */
export interface MemberRead {
  readonly record: string;
  readonly revision: string | null;
  readonly version: string | null;
  readonly documents: readonly string[];
}

/** The reads of the runtime's API the vocabulary's queries/reads/ say in SPARQL, from the store's tables. */
export class Reads {
  readonly #revisions;
  readonly #members;

  constructor(readonly db: Database) {
    this.#revisions = db.prepare(
      `SELECT revision.iri AS revision, revision.version, current.revision IS NOT NULL AS current,
              json_group_array(read.document) FILTER (WHERE read.document IS NOT NULL) AS documents
       FROM revision
       LEFT JOIN current ON current.record = revision.record AND current.revision = revision.iri
       LEFT JOIN revision_document read ON read.revision = revision.iri
       WHERE revision.record = ?
       GROUP BY revision.iri ORDER BY revision.iri`,
    );
    this.#members = db.prepare(
      `SELECT member.record, current.revision, current.version,
              json_group_array(read.document) FILTER (WHERE read.document IS NOT NULL) AS documents
       FROM entry_member member
       LEFT JOIN current ON current.record = member.record
       LEFT JOIN revision_document read ON read.revision = current.revision
       WHERE member.entry = ?
       GROUP BY member.record ORDER BY member.record`,
    );
  }

  /** `GET /records/{record}`: its revisions, the current one marked; none for a record the pod holds no revision of. */
  record(record: string): RevisionRead[] {
    return this.#revisions.all(record).map((row) => ({
      revision: String(row["revision"]),
      version: row["version"] === null ? null : String(row["version"]),
      documents: JSON.parse(String(row["documents"] ?? "[]")) as string[],
      current: Boolean(row["current"]),
    }));
  }

  /** `GET /entries/{entry}`: its members, each as it stands now; none for an entry the pod does not hold. */
  entry(entry: string): MemberRead[] {
    return this.#members.all(entry).map((row) => ({
      record: String(row["record"]),
      revision: row["revision"] === null ? null : String(row["revision"]),
      version: row["version"] === null ? null : String(row["version"]),
      documents: JSON.parse(String(row["documents"] ?? "[]")) as string[],
    }));
  }
}
