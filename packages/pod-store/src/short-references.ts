import {
  type Database,
  idOf,
  kindOfClass,
  type ParsedReference,
  type ReferenceMarker,
  referenceWritten,
  REFERENCE_KINDS,
  type Statement,
} from "@cascade-runtime/runtime";
import { inserter } from "./batch.js";
import { long } from "./terms.js";

/** What a short reference points at. */
export type ReferredIs =
  | "record"
  | "version"
  | "entry"
  | "document"
  | "judgment"
  | "annotation"
  | "person"
  | "profile"
  | "revision";

/** The thing a reference points at: its full name, its kind word and what it is; a version also names its record. */
export interface Referred {
  readonly iri: string;
  readonly kind: string;
  readonly is: ReferredIs;
  readonly record?: string;
}

const MARKERS: Readonly<Record<string, ReferenceMarker>> = {
  record: "r",
  version: "v",
  entry: "e",
};

/** The classes whose subjects are cited and have no row of a table of their own that says so: one `is_a` row each. */
const CITED = [
  "cascade:Judgment",
  "oa:Annotation",
  "cascade:Subject",
  "cascade:RelatedPerson",
];

/** The row of the thing named `iri` as a `what` of the kind `kind`; none for a kind or a name with no reference. */
function rowOf(
  iri: string,
  kind: string | undefined,
  what: ReferredIs,
): readonly string[] | undefined {
  const id = idOf(iri);
  if (kind === undefined || id === undefined) return undefined;
  const marker =
    REFERENCE_KINDS.get(kind)?.marked === true ? MARKERS[what] : undefined;
  return [kind, marker ?? "", id, iri, what];
}

/**
 * The store's `short_reference` table (sql/derived.sql): what each short reference points at, added by the take that
 * loads the files of the thing, and read by the reference's kind, marker and id. A reference whose kind, marker and id
 * two things share points at neither (R6).
 */
export class ShortReferences {
  readonly #put: Statement;
  readonly #putMany: ReturnType<typeof inserter>;
  readonly #dropEntry: Statement;
  readonly #records: Statement;
  readonly #reclassed: Statement;
  readonly #dropOther: Statement;
  readonly #versions: Statement;
  readonly #documents: Statement;
  readonly #revisions: Statement;
  readonly #patients: Statement;
  readonly #dropProfile: Statement;
  readonly #cited: Statement;
  readonly #at: Statement;
  readonly #named: Statement;
  readonly #versionRecord: Statement;
  readonly #namedMany: Statement;

  constructor(db: Database) {
    const put =
      "INSERT OR IGNORE INTO short_reference (kind, marker, id, iri, what) VALUES";
    this.#put = db.prepare(`${put} (?, ?, ?, ?, ?)`);
    this.#putMany = inserter(db, put, 5);
    this.#dropEntry = db.prepare(
      "DELETE FROM short_reference WHERE id = ? AND iri = ? AND what = 'entry'",
    );
    this.#records = db.prepare("SELECT iri, kind FROM record WHERE file >= ?");
    this.#reclassed = db.prepare(
      `SELECT record.iri, record.kind, version.iri AS version FROM json_each(?) wanted
       CROSS JOIN record ON record.iri = wanted.value AND record.file < ?
       LEFT JOIN version ON version.record = record.iri
       WHERE EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = record.iri AND is_a.file >= ?)`,
    );
    this.#dropOther = db.prepare(
      "DELETE FROM short_reference WHERE id = ? AND iri = ? AND what = ? AND kind <> ?",
    );
    // A version of a record, whose later file this take loaded: the version's, or else the record's.
    this.#versions = db.prepare(
      `SELECT version.iri, record.kind FROM version INDEXED BY version_file JOIN record ON record.iri = version.record WHERE version.file >= ?
       UNION ALL SELECT version.iri, record.kind FROM record INDEXED BY record_file JOIN version ON version.record = record.iri
         WHERE record.file >= ? AND version.file < ?`,
    );
    this.#documents = db.prepare("SELECT iri FROM document WHERE file >= ?");
    this.#revisions = db.prepare("SELECT iri FROM revision WHERE file >= ?");
    // A patient profile is a record of its own where its source describes the person, and else only what a version names
    // as its patient: no one but the subject and a related person is a version's patient and no profile. INDEXED BY
    // holds the plan to `version_file`, the take's own files, and off `version_patient`, which spans the whole pod.
    this.#patients = db.prepare(
      `SELECT DISTINCT patient FROM version INDEXED BY version_file WHERE file >= ? AND patient IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = version.patient
                         AND is_a.class IN ('cascade:Subject', 'cascade:RelatedPerson'))`,
    );
    this.#dropProfile = db.prepare(
      "DELETE FROM short_reference WHERE id = ? AND iri = ? AND what = 'profile'",
    );
    this.#cited = db.prepare(
      `SELECT subject, class FROM is_a WHERE file >= ? AND class IN (${CITED.map(() => "?").join(", ")})`,
    );
    this.#at = db.prepare(
      "SELECT iri, what FROM short_reference WHERE kind = ? AND marker = ? AND id = ?",
    );
    this.#named = db.prepare(
      `SELECT me.kind, me.marker FROM short_reference me WHERE me.id = ? AND me.iri = ?
         AND NOT EXISTS (SELECT 1 FROM short_reference other WHERE other.id = me.id AND other.kind = me.kind
                         AND other.marker = me.marker AND other.iri <> me.iri)
       ORDER BY me.kind, me.marker LIMIT 1`,
    );
    this.#versionRecord = db.prepare(
      "SELECT record FROM version WHERE iri = ?",
    );
    this.#namedMany = db.prepare(
      `SELECT me.id, me.iri, me.kind, me.marker FROM json_each(?) wanted
       CROSS JOIN short_reference me ON me.id = wanted.value
       WHERE NOT EXISTS (SELECT 1 FROM short_reference other WHERE other.id = me.id AND other.kind = me.kind
                         AND other.marker = me.marker AND other.iri <> me.iri)
       ORDER BY me.id, me.kind, me.marker`,
    );
  }

  /** Adds the thing named `iri` as a `what` of the kind `kind`, with the marker its kind takes where `what` is the marked one. */
  #add(iri: string, kind: string | undefined, what: ReferredIs): void {
    const row = rowOf(iri, kind, what);
    if (row !== undefined) this.#put.run(...row);
  }

  /**
   * Adds the things of the files a take loaded, those from number `first` on: its records, of a kind, the versions of
   * the records of a clinical kind, the documents, judgments, annotations, people, patient profiles and revisions. A version and its record are added
   * by the take that loads the later of their files, whichever it is. A record of `touched`, those the take touched, that
   * a file of the take gives another class is referred to by the class it now has, and so are its versions.
   */
  workOut(first: number, touched: readonly string[] = []): void {
    const kinds = new Map<string, string | undefined>();
    const kindOf = (cls: unknown): string | undefined => {
      const name = String(cls);
      if (!kinds.has(name)) kinds.set(name, kindOfClass(long(name)));
      return kinds.get(name);
    };
    for (const { iri, kind: cls } of this.#records.all(first)) {
      const kind = kindOf(cls);
      this.#add(
        String(iri),
        kind,
        REFERENCE_KINDS.get(kind ?? "")?.marked === true
          ? "record"
          : kind === "patient-profile"
            ? "profile"
            : // An organization is a record, cited whole: it has no marker.
              kind === "organization"
              ? "record"
              : "person",
      );
    }
    for (const { patient } of this.#patients.all(first))
      this.#add(String(patient), "patient-profile", "profile");
    for (const { iri } of this.#revisions.all(first))
      this.#add(String(iri), "revision", "revision");
    for (const { iri, kind: cls } of this.#versions.all(first, first, first)) {
      const kind = kindOf(cls);
      if (REFERENCE_KINDS.get(kind ?? "")?.marked === true)
        this.#add(String(iri), kind, "version");
    }
    for (const { iri, kind: cls, version } of this.#reclassed.all(
      JSON.stringify(touched),
      first,
      first,
    )) {
      const kind = kindOf(cls);
      if (kind === undefined || REFERENCE_KINDS.get(kind)?.marked !== true)
        continue;
      for (const [name, what] of [
        [iri, "record"],
        [version, "version"],
      ] as const) {
        const id = name === null ? undefined : idOf(String(name));
        if (id === undefined) continue;
        this.#dropOther.run(id, String(name), what, kind);
        this.#add(String(name), kind, what);
      }
    }
    for (const { iri } of this.#documents.all(first))
      this.#add(String(iri), "doc", "document");
    for (const { subject, class: cls } of this.#cited.all(first, ...CITED)) {
      const kind = kindOf(cls);
      const what =
        kind === "judgment" || kind === "annotation" ? kind : "person";
      if (what === "person") {
        // A version that named this person before they were known as one made a profile of them.
        const id = idOf(String(subject));
        if (id !== undefined) this.#dropProfile.run(id, String(subject));
      }
      this.#add(String(subject), kind, what);
    }
  }

  /** Puts the rows of entries that have none, each named by its iri and of the class `kind`, as the entries' rows are put. */
  putEntries(entries: readonly { iri: string; kind: string }[]): void {
    const kinds = new Map<string, string | undefined>();
    this.#putMany(
      entries.flatMap(({ iri, kind: cls }) => {
        if (!kinds.has(cls)) kinds.set(cls, kindOfClass(long(cls)));
        const row = rowOf(iri, kinds.get(cls), "entry");
        return row === undefined ? [] : [row];
      }),
    );
  }

  /** Drops the row of the entry `iri`, as the entry's row is dropped. */
  dropEntry(iri: string): void {
    const id = idOf(iri);
    if (id !== undefined) this.#dropEntry.run(id, iri);
  }

  /** What the reference points at, or undefined when nothing has it or two things do. */
  resolve({ kind, marker, id }: ParsedReference): Referred | undefined {
    const found = this.#at.all(kind, marker ?? "", id);
    if (found.length !== 1) return undefined;
    const iri = String(found[0]?.["iri"]);
    const is = String(found[0]?.["what"]) as ReferredIs;
    if (is !== "version") return { iri, kind, is };
    const record = this.#versionRecord.get(iri)?.["record"];
    return { iri, kind, is, ...(typeof record === "string" && { record }) };
  }

  /** The reference of the thing named `iri`, or undefined for a thing with none, or whose reference is a clash's. */
  of(iri: string): string | undefined {
    const id = idOf(iri);
    if (id === undefined) return undefined;
    const row = this.#named.get(id, iri);
    if (row === undefined) return undefined;
    const marker = String(row["marker"]);
    return referenceWritten({
      kind: String(row["kind"]),
      marker: marker === "" ? null : (marker as ReferenceMarker),
      id,
    });
  }

  /**
   * `of` for each of `iris`, in one query: the reference of each that has one, and none for a thing with none or whose
   * reference is a clash's.
   */
  ofMany(iris: Iterable<string>): Map<string, string> {
    const wanted = new Map<string, string[]>();
    for (const iri of new Set(iris)) {
      const id = idOf(iri);
      if (id === undefined) continue;
      wanted.set(id, [...(wanted.get(id) ?? []), iri]);
    }
    const found = new Map<string, string>();
    if (wanted.size === 0) return found;
    for (const row of this.#namedMany.all(JSON.stringify([...wanted.keys()]))) {
      const [id, iri] = [String(row["id"]), String(row["iri"])];
      if (found.has(iri) || !wanted.get(id)?.includes(iri)) continue;
      const marker = String(row["marker"]);
      found.set(
        iri,
        referenceWritten({
          kind: String(row["kind"]),
          marker: marker === "" ? null : (marker as ReferenceMarker),
          id,
        }),
      );
    }
    return found;
  }
}
