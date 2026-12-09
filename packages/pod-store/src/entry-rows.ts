import type { Database } from "@cascade-runtime/runtime";
import { long } from "./terms.js";

/**
 * What a kind's version says that a list shows: the table that holds it and the column of each field. A kind not
 * listed here has entries with no name, status, criticality or date until its table is added.
 */
export interface KindContent {
  readonly table: string;
  readonly name: string;
  readonly status?: string;
  /** A verification status whose `refuted` states the status `refuted`. */
  readonly verification?: string;
  readonly criticality?: string;
  readonly date?: string;
}

export const CONTENT: ReadonlyMap<string, KindContent> = new Map([
  [
    "cascade:AllergyOrIntolerance",
    {
      table: "allergy",
      name: "allergen_name",
      status: "clinical_status",
      verification: "verification_status",
      criticality: "criticality",
      date: "onset",
    },
  ],
]);

/** An entry's fields worked out from its members' current versions. */
export interface EntryRow {
  readonly iri: string;
  readonly kind: string;
  readonly lead: string;
  readonly name: string | null;
  readonly status: string | null;
  readonly criticality: string | null;
  readonly date: string | null;
  readonly sources: number;
}

interface Member {
  readonly record: string;
  readonly kind: string;
  readonly version: string;
  readonly changed: string | null;
  readonly observed: string | null;
  /** Whether its current revision was read from a document: one that was not, the person entered. */
  readonly documented: number;
  readonly statusOnlyFromDocuments: number;
}

interface Values {
  readonly name: string | null;
  readonly status: string | null;
  readonly verification: string | null;
  readonly criticality: string | null;
  readonly date: string | null;
}

/** Criticalities from the highest: an entry shows the highest any member states. */
const CRITICALITY = ["high", "low", "unable-to-assess"];

/**
 * The `entry` table (sql/derived.sql), worked out again only for the entries a write touched: each entry's lead, and
 * its name, status, criticality and date from its members' current versions.
 */
export class EntryRows {
  readonly #members;
  readonly #values = new Map<string, ReturnType<Database["prepare"]>>();
  readonly #drop;
  readonly #keep;
  readonly #entriesOf;

  constructor(readonly db: Database) {
    this.#members = db.prepare(
      `SELECT member.record, record.kind, current.version,
              revision.source_changed_instant AS changed, revision.observed_as_of_instant AS observed,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
              COALESCE(record_kind.status_only_from_documents, 0) AS statusOnlyFromDocuments
       FROM entry_member member
       JOIN record ON record.iri = member.record
       JOIN record_kind ON record_kind.class = record.kind
       JOIN current ON current.record = member.record
       JOIN revision ON revision.iri = current.revision
       WHERE member.entry = ?`,
    );
    for (const [kind, content] of CONTENT) {
      const column = (name: string | undefined): string => name ?? "NULL";
      this.#values.set(
        kind,
        db.prepare(
          `SELECT ${content.name} AS name, ${column(content.status)} AS status,
                  ${column(content.verification)} AS verification, ${column(content.criticality)} AS criticality,
                  ${column(content.date)} AS date
           FROM ${content.table} WHERE iri = ?`,
        ),
      );
    }
    this.#drop = db.prepare("DELETE FROM entry WHERE iri = ?");
    this.#keep = db.prepare(
      `INSERT OR REPLACE INTO entry (iri, kind, lead, name, status, criticality, date, sources)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#entriesOf = db.prepare(
      "SELECT entry FROM entry_member WHERE record = ?",
    );
  }

  /** The entries the records named are in now. */
  entriesOf(records: Iterable<string>): Set<string> {
    const found = new Set<string>();
    for (const record of records) {
      const entry = this.#entriesOf.get(record)?.["entry"];
      if (typeof entry === "string") found.add(entry);
    }
    return found;
  }

  /** Works out again the rows of the entries named: one that has no member left has none. */
  workOut(entries: Iterable<string>): void {
    this.db.transaction(() => {
      for (const entry of entries) {
        const row = this.row(entry);
        if (row === undefined) this.#drop.run(entry);
        else
          this.#keep.run(
            row.iri,
            row.kind,
            row.lead,
            row.name,
            row.status,
            row.criticality,
            row.date,
            row.sources,
          );
      }
    });
  }

  /** Works out every entry's row again. */
  workOutAll(): void {
    this.db.exec("DELETE FROM entry");
    this.workOut(
      this.db
        .prepare("SELECT DISTINCT entry FROM entry_member")
        .all()
        .map((row) => String(row["entry"])),
    );
  }

  /** The entry's row, or undefined when no member of it has a current version. */
  row(entry: string): EntryRow | undefined {
    const members = this.#members.all(entry) as unknown as Member[];
    const [first] = members;
    if (first === undefined) return undefined;
    const values = new Map(
      members.map((member) => [member.record, this.#valuesOf(member)]),
    );
    const ranked = ranking(members);
    const lead =
      ranked.find((member) => member.documented === 0) ?? ranked[0] ?? first;
    const stating = ranked.find((member) => {
      const said = values.get(member.record);
      return (
        (said?.status != null || said?.verification === "refuted") &&
        (member.statusOnlyFromDocuments === 0 || member.documented === 1)
      );
    });
    const stated =
      stating === undefined ? undefined : values.get(stating.record);
    const named = [lead, ...ranked].find(
      (member) => values.get(member.record)?.name != null,
    );
    const critical = members
      .map((member) => values.get(member.record)?.criticality)
      .filter((each): each is string => each != null)
      .sort((a, b) => rank(a) - rank(b))[0];
    return {
      iri: entry,
      kind: first.kind,
      lead: lead.record,
      name:
        named === undefined ? null : (values.get(named.record)?.name ?? null),
      status:
        stated === undefined
          ? null
          : stated.verification === "refuted"
            ? "refuted"
            : stated.status,
      criticality: critical ?? null,
      date: values.get(lead.record)?.date ?? null,
      sources: members.length,
    };
  }

  #valuesOf(member: Member): Values | undefined {
    return this.#values.get(member.kind)?.get(member.version) as
      Values | undefined;
  }
}

function rank(criticality: string): number {
  const at = CRITICALITY.indexOf(criticality);
  return at === -1 ? CRITICALITY.length : at;
}

/**
 * Members as the ladder's last steps rank their current revisions: those at the latest source change time, with those
 * carrying none, first; then the greatest observation time; then the least IRI.
 */
function ranking(members: readonly Member[]): Member[] {
  const latest = members.reduce(
    (most, { changed }) =>
      changed !== null && changed > most ? changed : most,
    "",
  );
  const atLatest = (member: Member): number =>
    member.changed === null || member.changed === latest ? 0 : 1;
  return [...members].sort(
    (a, b) =>
      atLatest(a) - atLatest(b) ||
      (b.observed ?? "").localeCompare(a.observed ?? "") ||
      (long(a.record) < long(b.record) ? -1 : 1),
  );
}
