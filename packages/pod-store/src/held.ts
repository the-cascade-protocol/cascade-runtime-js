import type {
  Database,
  HeldRevision,
  HeldState,
  Statement,
} from "@cascade-runtime/runtime";
import { long, short } from "./terms.js";

/** Several rows of a query as cells. */
type Rows = readonly Record<string, unknown>[];

const text = (cell: unknown): string | undefined =>
  cell === null || cell === undefined ? undefined : String(cell);

/** Each value of `key` in the rows, by the row's `by`, in the order the rows came. */
function grouped(rows: Rows, by: string, key: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const row of rows) {
    const value = text(row[key]);
    if (value === undefined) continue;
    const at = String(row[by]);
    const each = found.get(at) ?? [];
    if (!each.includes(value)) each.push(value);
    found.set(at, each);
  }
  return found;
}

/**
 * What a store holds of the records an import names, each read in one query for the whole batch: the names go in as
 * one JSON array, which SQLite reads as a table and joins through the records' indexes. A batch reads only its own
 * records' rows, so its cost follows the import's size, not the pod's.
 */
export class StoreHeld implements HeldState {
  readonly #revisions: Statement;
  readonly #follows: Statement;
  readonly #documents: Statement;
  readonly #sourceVersions: Statement;
  readonly #files: Statement;
  readonly #kinds: Statement;
  readonly #current: Statement;

  constructor(db: Database) {
    const asked = "SELECT value AS iri FROM json_each(?)";
    this.#revisions = db.prepare(
      `SELECT revision.iri AS revision, revision.record, revision.version, revision.source_changed AS changed,
              revision.observed_as_of AS observed
       FROM (${asked}) asked JOIN revision ON revision.record = asked.iri`,
    );
    this.#follows = db.prepare(
      `SELECT follows.revision, follows.earlier FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri JOIN revision_follows follows ON follows.revision = revision.iri`,
    );
    this.#documents = db.prepare(
      `SELECT document.revision, document.document FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri JOIN revision_document document ON document.revision = revision.iri`,
    );
    this.#sourceVersions = db.prepare(
      `SELECT other.subject AS revision, other.object AS version FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri
       JOIN other ON other.subject = revision.iri AND other.predicate = 'pav:version'`,
    );
    this.#files = db.prepare(
      `SELECT asked.iri AS record, file.path FROM (${asked}) asked JOIN revision ON revision.record = asked.iri
         JOIN file ON file.id = revision.file
       UNION SELECT asked.iri, file.path FROM (${asked}) asked JOIN is_a ON is_a.subject = asked.iri
         JOIN file ON file.id = is_a.file`,
    );
    this.#kinds = db.prepare(
      `SELECT asked.iri AS record, is_a.class FROM (${asked}) asked JOIN is_a ON is_a.subject = asked.iri`,
    );
    this.#current = db.prepare(
      `SELECT current.record, current.version FROM (${asked}) asked JOIN current ON current.record = asked.iri`,
    );
  }

  revisionsOf(
    records: readonly string[],
  ): ReturnType<HeldState["revisionsOf"]> {
    const names = JSON.stringify(records.map(short));
    const follows = grouped(this.#follows.all(names), "revision", "earlier");
    const documents = grouped(
      this.#documents.all(names),
      "revision",
      "document",
    );
    const sourceVersions = grouped(
      this.#sourceVersions.all(names),
      "revision",
      "version",
    );
    const revisions = this.#revisions.all(names).map((row): HeldRevision => {
      const revision = String(row["revision"]);
      const changed = text(row["changed"]);
      const observed = text(row["observed"]);
      const sourceVersion = sourceVersions.get(revision)?.[0];
      return {
        revision: long(revision),
        record: long(String(row["record"])),
        version: long(String(row["version"])),
        previous: (follows.get(revision) ?? []).map(long),
        documents: (documents.get(revision) ?? []).map(long),
        ...(sourceVersion === undefined ? {} : { sourceVersion }),
        ...(changed === undefined ? {} : { changed }),
        ...(observed === undefined ? {} : { observed }),
      };
    });
    const relong = (found: Map<string, string[]>, values = false) =>
      new Map(
        [...found].map(([record, each]) => [
          long(record),
          values ? each.map(long) : each,
        ]),
      );
    return {
      revisions,
      files: relong(grouped(this.#files.all(names, names), "record", "path")),
      kinds: relong(grouped(this.#kinds.all(names), "record", "class"), true),
    };
  }

  currentOf(records: readonly string[]): ReadonlyMap<string, string> {
    return new Map(
      this.#current
        .all(JSON.stringify(records.map(short)))
        .map((row) => [
          long(String(row["record"])),
          long(String(row["version"])),
        ]),
    );
  }
}
