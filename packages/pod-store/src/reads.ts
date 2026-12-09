import type { Database, DatabaseRow } from "@cascade-runtime/runtime";
import { long, short } from "./terms.js";

/**
 * The reads of #1124 that need nothing derived beyond what this file works out itself: a record with its history,
 * the imports, the subject, and what waits on the person. Each takes what a caller asks for and answers plain rows;
 * IRIs come back whole.
 */

/** The word a call names a kind of record by, for each class of record. */
export const KINDS: Readonly<Record<string, string>> = {
  "cascade:AllergyOrIntolerance": "allergy",
  "cascade:ProblemOrDiagnosis": "condition",
  "cascade:PrescribedOrReportedMedication": "medication",
  "cascade:LaboratoryTestResult": "lab-result",
  "cascade:Observation": "observation",
  "cascade:Vaccination": "immunization",
  "cascade:MedicalProcedure": "procedure",
  "cascade:GeneticVariantFinding": "variant",
  "cascade:VariantInterpretation": "variant-interpretation",
  "cascade:DiagnosticReport": "report",
  "cascade:ClinicalNoteOrDocument": "note",
  "cascade:MedicationDispense": "dispense",
  "cascade:PatientProfile": "patient-profile",
  "cascade:Organization": "organization",
  "cascade:RelatedPerson": "related-person",
  "cascade:Server": "server",
};

export interface Revision {
  readonly id: string;
  readonly version: string | null;
  /** When the pod wrote it (prov:generatedAtTime). */
  readonly written: string | null;
  /** When its source says the record last changed (pav:lastUpdateOn). */
  readonly sourceChanged: string | null;
  readonly observedAsOf: string | null;
  /** The documents it was read from. */
  readonly documents: readonly string[];
  /** The acts that wrote it: an import, an entry session, a connect. */
  readonly acts: readonly string[];
  /** The heads of its record it saw when it was written. */
  readonly follows: readonly string[];
}

export interface JudgmentRef {
  readonly id: string;
  readonly verdict: string | null;
  readonly by: string | null;
  readonly at: string | null;
  /** False once an act withdrew it or a judgment replaced it. */
  readonly stands: boolean;
}

export interface RecordRead {
  readonly id: string;
  readonly kind: string;
  readonly sourceRecordId: string | null;
  /** Its revisions no other revision of it follows. One, unless two writers revised it apart. */
  readonly heads: readonly string[];
  /** Its current revision and that revision's version (C2); null when none of its revisions is left. */
  readonly current: {
    readonly revision: string;
    readonly version: string;
  } | null;
  /** The entry it is in; null for a kind that has no entries. */
  readonly entry: string | null;
  /** Every revision, in the order the pod wrote them; left out unless asked for. */
  readonly revisions?: readonly Revision[];
  /** The judgments naming it as a member, oldest first. */
  readonly judgments: readonly JudgmentRef[];
}

export interface ImportRow {
  readonly id: string;
  readonly kind: "import" | "entry";
  readonly started: string | null;
  readonly label: string | null;
  /** The adapter that converted it, by its plan's label; none for an entry session. */
  readonly adapter: string | null;
  readonly documents: readonly string[];
  /** Records it began. */
  readonly added: number;
  /** Records it gave a new revision of one they already had. */
  readonly changed: number;
}

export interface NotCarried {
  readonly document: string;
  /** The place in the source's schema, as the adapter counted it. */
  readonly place: string;
  readonly count: number;
  /** Where the first of them stands in the document. */
  readonly first: string | null;
}

export interface ImportRead extends ImportRow {
  readonly records: readonly {
    readonly record: string;
    readonly kind: string;
    readonly revision: string;
    readonly arrived: "added" | "changed";
  }[];
  readonly notCarried: readonly NotCarried[];
  /** Findings filed on what it wrote. */
  readonly findings: readonly string[];
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Pass back as `cursor` for the next page; absent on the last. */
  readonly next?: string;
}

export interface Profile {
  readonly id: string;
  /** Counted as the subject's: a standing About, and no standing NotAbout by a person (M2, M2a). */
  readonly counted: boolean;
  readonly judgments: readonly JudgmentRef[];
}

export interface Subject {
  readonly id: string;
  readonly name: string | null;
  readonly profiles: readonly Profile[];
}

/** How much the pod holds of one kind. */
export interface KindCount {
  readonly kind: string;
  /** Records of the kind. */
  readonly records: number;
  /** Of them, those with a current version (C2): a record with nothing left has none. */
  readonly current: number;
  /** Entries of the kind; none for a kind that has no entries. */
  readonly entries: number;
}

/** One thing that waits on the person, of one kind. */
export interface ReviewItem {
  readonly kind:
    | "clock-behind"
    | "source-went-back"
    | "withdrawn-by-another"
    | "replaced-by-another";
  /** The finding or judgment it is about. */
  readonly about: string;
  /** The records or revisions it names. */
  readonly names: readonly string[];
}

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const text = (row: DatabaseRow, column: string): string | null => {
  const value = row[column];
  return value === null || value === undefined ? null : String(value);
};
const iri = (row: DatabaseRow, column: string): string | null => {
  const value = text(row, column);
  return value === null ? null : long(value);
};
const list = (rows: DatabaseRow[], column: string): string[] =>
  rows.map((row) => long(String(row[column])));

/** A cursor: the sort key of the last row a page held, opaque to the caller. */
function cursorOf(key: readonly string[]): string {
  return encodeURIComponent(JSON.stringify(key));
}
function keyOf(cursor: string): [string, string] {
  const key: unknown = JSON.parse(decodeURIComponent(cursor));
  if (
    !Array.isArray(key) ||
    key.length !== 2 ||
    !key.every((each) => typeof each === "string")
  )
    throw new Error(`not a cursor: ${cursor}`);
  return [key[0] as string, key[1] as string];
}

/** Whether a judgment stands: neither withdrawn nor replaced by a judgment that stands (the derived `taken_back`). */
const STANDS = (judgment: string): string =>
  `NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = ${judgment})`;

const IS_PERSON = (agent: string): string =>
  `EXISTS (SELECT 1 FROM is_a WHERE subject = ${agent} AND class = 'prov:Person')`;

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

export class Reads {
  readonly #revisionRows;
  readonly #members;

  constructor(readonly db: Database) {
    this.#revisionRows = db.prepare(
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

  #judgments(member: string): JudgmentRef[] {
    return this.db
      .prepare(
        `SELECT j.iri, j.verdict, j.attributed_to, j.generated_at, ${STANDS("j.iri")} AS stands
         FROM judgment_member m JOIN judgment j ON j.iri = m.judgment
         WHERE m.member = ? ORDER BY j.generated_at_instant, j.iri`,
      )
      .all(short(member))
      .map((row) => ({
        id: long(String(row["iri"])),
        verdict: iri(row, "verdict"),
        by: iri(row, "attributed_to"),
        at: text(row, "generated_at"),
        stands: Number(row["stands"]) === 1,
      }));
  }

  /** `GET /records/{id}`: the record, its heads, the judgments naming it and, asked for, its every revision. */
  record(id: string, { history = false } = {}): RecordRead | undefined {
    const key = short(id);
    const row = this.db
      .prepare(
        `SELECT kind, source_record_id, current.revision, current.version,
           (SELECT entry FROM entry_member WHERE entry_member.record = record.iri) AS entry
         FROM record LEFT JOIN current ON current.record = record.iri WHERE iri = ?`,
      )
      .get(key);
    if (row === undefined) return undefined;
    const heads = list(
      this.db
        .prepare(
          `SELECT iri FROM revision r WHERE record = ? AND NOT EXISTS (
             SELECT 1 FROM revision_follows f JOIN revision later ON later.iri = f.revision
             WHERE f.earlier = r.iri AND later.record = r.record)
           ORDER BY iri`,
        )
        .all(key),
      "iri",
    );
    return {
      id: long(key),
      kind: KINDS[String(row["kind"])] ?? long(String(row["kind"])),
      sourceRecordId: text(row, "source_record_id"),
      heads,
      current:
        row["revision"] === null || row["revision"] === undefined
          ? null
          : {
              revision: long(String(row["revision"])),
              version: long(String(row["version"])),
            },
      entry: text(row, "entry"),
      ...(history ? { revisions: this.#revisions(key) } : {}),
      judgments: this.#judgments(key),
    };
  }

  #revisions(record: string): Revision[] {
    const many = (sql: string, revision: string): string[] =>
      list(this.db.prepare(sql).all(revision), "o");
    return this.db
      .prepare(
        `SELECT iri, version, generated_at, source_changed, observed_as_of FROM revision
         WHERE record = ? ORDER BY generated_at_instant, iri`,
      )
      .all(record)
      .map((row) => {
        const revision = String(row["iri"]);
        return {
          id: long(revision),
          version: iri(row, "version"),
          written: text(row, "generated_at"),
          sourceChanged: text(row, "source_changed"),
          observedAsOf: text(row, "observed_as_of"),
          documents: many(
            "SELECT document AS o FROM revision_document WHERE revision = ? ORDER BY document",
            revision,
          ),
          acts: many(
            "SELECT activity AS o FROM revision_activity WHERE revision = ? ORDER BY activity",
            revision,
          ),
          follows: many(
            "SELECT earlier AS o FROM revision_follows WHERE revision = ? ORDER BY earlier",
            revision,
          ),
        };
      });
  }

  static readonly #IMPORT_ROWS = `
    SELECT a.iri, a.started_at, a.started_at_instant, a.label,
      EXISTS (SELECT 1 FROM is_a WHERE subject = a.iri AND class = 'cascade:DocumentImport') AS is_import,
      (SELECT o.object FROM activity_association aa JOIN association s ON s.iri = aa.association
         JOIN other o ON o.subject = s.plan AND o.predicate = 'rdfs:label'
       WHERE aa.activity = a.iri ORDER BY o.object LIMIT 1) AS adapter,
      (SELECT count(DISTINCT r.record) FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
       WHERE ra.activity = a.iri AND NOT EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri)) AS added,
      (SELECT count(DISTINCT r.record) FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
       WHERE ra.activity = a.iri AND EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri)) AS changed
    FROM activity a
    WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = a.iri
                  AND class IN ('cascade:DocumentImport', 'cascade:HandEntrySession'))`;

  #importRow(row: DatabaseRow): ImportRow {
    const act = String(row["iri"]);
    return {
      id: long(act),
      kind: Number(row["is_import"]) === 1 ? "import" : "entry",
      started: text(row, "started_at"),
      label: text(row, "label"),
      adapter: text(row, "adapter"),
      documents: list(
        this.db
          .prepare(
            "SELECT used FROM activity_used WHERE activity = ? ORDER BY used",
          )
          .all(act),
        "used",
      ),
      added: Number(row["added"]),
      changed: Number(row["changed"]),
    };
  }

  /**
   * The clinical folder, regenerated from the store: for each kind, a file `<kind>.json` holding every record of it as
   * `record` gives it, in IRI order. Derived and never the source of anything; written again whenever asked.
   */
  clinical(): Map<string, RecordRead[]> {
    const files = new Map<string, RecordRead[]>();
    for (const row of this.db
      .prepare("SELECT iri FROM record WHERE kind IS NOT NULL ORDER BY iri")
      .all()) {
      const read = this.record(String(row["iri"]));
      if (read === undefined) continue;
      const name = `${read.kind.replace(/[^a-z0-9-]/gi, "-")}.json`;
      files.set(name, [...(files.get(name) ?? []), read]);
    }
    return files;
  }

  /** `GET /counts`: for each kind the pod holds, its records, those with a current version, and its entries. */
  counts(): KindCount[] {
    return this.db
      .prepare(
        `SELECT record.kind, count(*) AS records, count(current.record) AS current,
           count(DISTINCT entry_member.entry) AS entries
         FROM record LEFT JOIN current ON current.record = record.iri
         LEFT JOIN entry_member ON entry_member.record = record.iri
         WHERE record.kind IS NOT NULL GROUP BY record.kind`,
      )
      .all()
      .map((row) => ({
        kind: KINDS[String(row["kind"])] ?? long(String(row["kind"])),
        records: Number(row["records"]),
        current: Number(row["current"]),
        entries: Number(row["entries"]),
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind));
  }

  /** `GET /imports`: each import and entry session, oldest first, `limit` at a time. */
  imports({
    since,
    limit = 50,
    cursor,
  }: {
    since?: string;
    limit?: number;
    cursor?: string;
  } = {}): Page<ImportRow> {
    const after = cursor === undefined ? undefined : keyOf(cursor);
    const rows = this.db
      .prepare(
        `${Reads.#IMPORT_ROWS}
         AND (? IS NULL OR a.started_at_instant >= ?)
         AND (? IS NULL OR (coalesce(a.started_at_instant, ''), a.iri) > (?, ?))
         ORDER BY coalesce(a.started_at_instant, ''), a.iri LIMIT ?`,
      )
      .all(
        since ?? null,
        since ?? null,
        after?.[0] ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        limit + 1,
      );
    const items = rows.slice(0, limit).map((row) => this.#importRow(row));
    const last = rows[limit - 1];
    return rows.length > limit && last !== undefined
      ? {
          items,
          next: cursorOf([
            String(last["started_at_instant"] ?? ""),
            String(last["iri"]),
          ]),
        }
      : { items };
  }

  /** `GET /imports/{id}`: one import with every record it wrote, what it did not carry, and its findings. */
  import(id: string): ImportRead | undefined {
    const act = short(id);
    const row = this.db.prepare(`${Reads.#IMPORT_ROWS} AND a.iri = ?`).get(act);
    if (row === undefined) return undefined;
    const records = this.db
      .prepare(
        `SELECT r.record, rec.kind, r.iri AS revision,
           EXISTS (SELECT 1 FROM revision_follows WHERE revision = r.iri) AS changed
         FROM revision_activity ra JOIN revision r ON r.iri = ra.revision
         LEFT JOIN record rec ON rec.iri = r.record
         WHERE ra.activity = ? ORDER BY r.record, r.iri`,
      )
      .all(act)
      .map((each) => ({
        record: long(String(each["record"])),
        kind: KINDS[String(each["kind"])] ?? String(each["kind"]),
        revision: long(String(each["revision"])),
        arrived:
          Number(each["changed"]) === 1
            ? ("changed" as const)
            : ("added" as const),
      }));
    // A place not carried is an annotation the layout has no table for: its statements are in `other`.
    const notCarried = this.db
      .prepare(
        `SELECT src.object AS document, place.object AS place, cnt.object AS count, coalesce(s.value, val.object) AS first
         FROM other body
         JOIN other tgt ON tgt.subject = body.subject AND tgt.predicate = 'oa:hasTarget'
         JOIN other src ON src.subject = tgt.object AND src.predicate = 'oa:hasSource'
         JOIN activity_used u ON u.used = src.object AND u.activity = ?
         JOIN other place ON place.subject = body.subject AND place.predicate = 'cascade:placeInSourceSchema'
         JOIN other cnt ON cnt.subject = body.subject AND cnt.predicate = 'cascade:occurrenceCount'
         LEFT JOIN other sel ON sel.subject = tgt.object AND sel.predicate = 'oa:hasSelector'
         LEFT JOIN selector s ON s.iri = sel.object
         LEFT JOIN other val ON val.subject = sel.object AND val.predicate = 'rdf:value'
         WHERE body.predicate = 'oa:hasBody' AND body.object = 'cascade:SourcePlaceNotCarried'
         ORDER BY src.object, CAST(cnt.object AS INTEGER) DESC, place.object`,
      )
      .all(act)
      .map((each) => ({
        document: long(String(each["document"])),
        place: String(each["place"]),
        count: Number(each["count"]),
        first: text(each, "first"),
      }));
    const findings = list(
      this.db
        .prepare(
          `SELECT DISTINCT f.subject FROM is_a f
           JOIN other t ON t.subject = f.subject AND t.predicate = 'oa:hasTarget'
           JOIN revision_activity ra ON ra.revision = t.object AND ra.activity = ?
           WHERE f.class = 'cascade:FindingForReview'
           ORDER BY f.subject`,
        )
        .all(act),
      "subject",
    );
    return { ...this.#importRow(row), records, notCarried, findings };
  }

  /** `GET /subject`: whom the pod is about, and each patient profile a judgment ties to them or unties. */
  subject(): Subject | undefined {
    const row = this.db
      .prepare(
        `SELECT i.subject, (SELECT label FROM agent WHERE iri = i.subject) AS name
         FROM is_a i WHERE i.class = 'cascade:Subject' ORDER BY i.subject LIMIT 1`,
      )
      .get();
    if (row === undefined) return undefined;
    const subject = String(row["subject"]);
    const profiles = this.db
      .prepare(
        `SELECT DISTINCT m.member FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
         WHERE j.about = ? AND j.verdict IN ('cascade:About', 'cascade:NotAbout') ORDER BY m.member`,
      )
      .all(subject)
      .map((each) => {
        const profile = String(each["member"]);
        const judgments = this.#judgments(profile).filter(
          (one) =>
            one.verdict === `${CASCADE}About` ||
            one.verdict === `${CASCADE}NotAbout`,
        );
        const notAbout = this.db
          .prepare(
            `SELECT 1 FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
             WHERE m.member = ? AND j.about = ? AND j.verdict = 'cascade:NotAbout'
               AND ${IS_PERSON("j.attributed_to")} AND ${STANDS("j.iri")}`,
          )
          .get(profile, subject);
        return {
          id: long(profile),
          counted:
            notAbout === undefined &&
            judgments.some(
              (one) => one.stands && one.verdict === `${CASCADE}About`,
            ),
          judgments,
        };
      });
    return { id: long(subject), name: text(row, "name"), profiles };
  }

  /**
   * `GET /review`: what waits on the person, one list with a kind on each item. Here: a writer's clock found behind
   * (A19), a source that reported older states (A18), and a person's judgment someone else withdrew or replaced. What
   * the matcher and the current-version ladder leave for a person is added beside them where those are worked out.
   */
  review(): ReviewItem[] {
    const findings = (body: string) =>
      this.db
        .prepare(
          `SELECT f.subject, t.object AS target FROM other f
           JOIN other t ON t.subject = f.subject AND t.predicate = 'oa:hasTarget'
           WHERE f.predicate = 'oa:hasBody' AND f.object = ? ORDER BY f.subject, t.object`,
        )
        .all(body);
    const answeredBy = (kind: string, member: string, alsoDiscount: boolean) =>
      this.db
        .prepare(
          `SELECT 1 FROM judgment j JOIN judgment_member m ON m.judgment = j.iri
           WHERE m.member = ? AND ${IS_PERSON("j.attributed_to")} AND ${STANDS("j.iri")}
             AND ((j.verdict = 'cascade:Acknowledged' AND j.answers_warning_of_kind = ?)
                  OR (? AND j.verdict = 'cascade:ClockDiscounted'))`,
        )
        .get(member, kind, alsoDiscount ? 1 : 0) !== undefined;
    const items: ReviewItem[] = [];
    // A19: each revision the finding names, until a person acknowledges the act that wrote it, or discounts it.
    for (const row of findings("cascade:ClockBehind")) {
      const revision = String(row["target"]);
      const acts = this.db
        .prepare("SELECT activity FROM revision_activity WHERE revision = ?")
        .all(revision)
        .map((each) => String(each["activity"]));
      if (acts.some((act) => answeredBy("cascade:ClockBehind", act, true)))
        continue;
      items.push({
        kind: "clock-behind",
        about: long(String(row["subject"])),
        names: [long(revision)],
      });
    }
    // A18: one line per finding, naming each record it names that no acknowledgement naming the record answers.
    const wentBack = new Map<string, string[]>();
    for (const row of findings("cascade:SourceReportedOlderStates")) {
      const record = this.db
        .prepare("SELECT record FROM revision WHERE iri = ?")
        .get(String(row["target"]));
      if (record === undefined) continue;
      const name = String(record["record"]);
      if (answeredBy("cascade:SourceReportedOlderStates", name, false))
        continue;
      const finding = String(row["subject"]);
      wentBack.set(finding, [...(wentBack.get(finding) ?? []), long(name)]);
    }
    for (const [finding, records] of wentBack)
      items.push({
        kind: "source-went-back",
        about: long(finding),
        names: records,
      });
    // A person's judgment that someone else withdrew or replaced.
    for (const row of this.db
      .prepare(
        `SELECT j.iri, 'withdrawn-by-another' AS kind FROM judgment j
         JOIN activity_invalidated i ON i.thing = j.iri
         JOIN (SELECT activity, agent FROM activity_agent
               UNION SELECT aa.activity, s.agent FROM activity_association aa
               JOIN association s ON s.iri = aa.association) g ON g.activity = i.activity
         WHERE ${IS_PERSON("j.attributed_to")} AND g.agent != j.attributed_to
         UNION
         SELECT j.iri, 'replaced-by-another' FROM judgment j
         JOIN judgment_replaces r ON r.replaced = j.iri JOIN judgment later ON later.iri = r.judgment
         WHERE ${IS_PERSON("j.attributed_to")} AND later.attributed_to != j.attributed_to
         ORDER BY 1, 2`,
      )
      .all()) {
      const judgment = String(row["iri"]);
      items.push({
        kind: String(row["kind"]) as ReviewItem["kind"],
        about: long(judgment),
        names: list(
          this.db
            .prepare(
              "SELECT member FROM judgment_member WHERE judgment = ? ORDER BY member",
            )
            .all(judgment),
          "member",
        ),
      });
    }
    return items;
  }

  /** Each revision of a record, the current one marked, as the vocabulary's `queries/reads/record.rq` gives them. */
  revisionsOf(record: string): RevisionRead[] {
    return this.#revisionRows.all(record).map((row) => ({
      revision: String(row["revision"]),
      version: row["version"] === null ? null : String(row["version"]),
      documents: JSON.parse(String(row["documents"] ?? "[]")) as string[],
      current: Boolean(row["current"]),
    }));
  }

  /** Each member of an entry as it stands now, as the vocabulary's `queries/reads/entry.rq` gives them. */
  membersOf(entry: string): MemberRead[] {
    return this.#members.all(entry).map((row) => ({
      record: String(row["record"]),
      revision: row["revision"] === null ? null : String(row["revision"]),
      version: row["version"] === null ? null : String(row["version"]),
      documents: JSON.parse(String(row["documents"] ?? "[]")) as string[],
    }));
  }
}
