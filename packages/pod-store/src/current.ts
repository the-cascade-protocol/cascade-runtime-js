import {
  type Database,
  type DatabaseRow,
  literal,
  OBSERVED_AS_OF_BASES,
  type ObservedAsOfBasis,
  rankedCreation,
} from "@cascade-runtime/runtime";
import { instantKey } from "./instant.js";
import { dispenseStatus, medicationStatus } from "./medication-status.js";
import { long, short } from "./terms.js";

/**
 * A record's current revision, worked out by the ladder of the vocabulary's runtime/currency.feature, rule C2, over the
 * sightings of its states: each time a source gave one, a revision's own arrival and each arrival that repeated a state
 * and wrote no revision (`cascade:repeatsState`, `cascade:retrievedAgainOn`), with the time it is taken to have been
 * given at (C1).
 *
 * 1. the sightings of a revision a person's Erroneous names are out, and so is each a document gave of its version;
 * 2. so are those of one a person's Before places before another revision of the record still in, unless that one is
 *    placed before it in turn, directly or through the record's other revisions (C3, C4); and so is each a document gave
 *    of its version that says nothing new of it, or nothing later than the state it was placed before (`placedStates`);
 * 2b. where a state by which the source took the record back is known from files with no date alone, every other state is
 *    out, but for one the person entered and one provably newer than that (`withdrawalsIn`);
 * 2c. of a vaccination, a procedure or a visit, each state that says it is planned or not to be done is out, where the steps
 *    below would pick one and would without them pick a state that says it was done; and where one was seen as late as
 *    what was done. One the person entered stays, and one whose source states the status planned (`plansBeside`);
 * 3. of the rest, those at the latest source change time stay, with every one that carries none;
 * 4. one that rests on the day a file was brought in is out where any other is left whose time a person's ClockDiscounted
 *    does not discount; and one whose time is discounted is out where any rests on a date its source gave, but for an
 *    entry the person made (C7);
 * 5. of two live pulls of one source that give no date, the one whose act's snapshot descends from the other's wins;
 * 6. then the revision last seen, one whose every time is discounted standing beside it;
 * 7. then the least version IRI, then the least IRI of its own.
 *
 * A person's judgment counts while no act invalidates it and no judgment that stands replaces it.
 */

interface Revision {
  readonly record: string;
  readonly iri: string;
  readonly version: string | null;
  readonly changed: string | null;
  readonly observed: string | null;
  readonly instant: string | null;
  readonly basis: string | null;
}

/** One time a source gave a revision's state. */
export interface Sighting {
  readonly revision: Pick<
    Revision,
    "record" | "iri" | "version" | "changed" | "instant" | "basis"
  >;
  readonly documents: readonly string[];
  readonly act: string | undefined;
  /** When its act started, as an instant. */
  readonly started: string | null;
  /** Whether that is the act that wrote the revision, no later one that gave its state again. */
  readonly own: boolean;
  readonly changed: string | null;
  readonly observed: string | null;
  /** The time as an instant: `NONE` for a revision that states none. */
  readonly instant: string;
  readonly basis: string | null;
  /** Whether it rests on when a live pull retrieved it. */
  readonly pulled: boolean;
  /** Whether a live pull gave it, whatever its time rests on. */
  readonly live: boolean;
  /** Whether a person's ClockDiscounted discounts its time. */
  readonly discounted: boolean;
}

/** The sightings a record's ladder left. */
export interface LeftOf {
  readonly left: readonly Sighting[];
  /** Those of every revision at the record's current version. */
  readonly current: readonly Sighting[];
}

/** Of live pulls' sightings, those one of `by`, or where none is named another of them, of one source descends from. */
type Followed = (
  pulls: readonly Sighting[],
  by?: readonly Sighting[],
) => ReadonlySet<Sighting>;

/** The sources that gave each sighting: each document's transmitter, or where it names none its server. */
type SourcesOf = (of: Sighting) => readonly string[];

/** What the ladder ranks a revision by, of the sightings its steps leave. */
export interface Ranked {
  /** When a source was last seen to give its state (`cascade:lastObservedAsOf`), as written. */
  readonly observed: string | null;
  /** That time as an instant: null when every time is discounted, `NONE` when none was stated. */
  readonly instant: string | null;
  /** What that time was read from, a concept of `cascade:ObservedAsOfBases`. */
  readonly basis: string | null;
}

/** A revision the ladder's steps leave a sighting of. */
export interface Candidate extends Ranked {
  readonly iri: string;
  readonly version: string | null;
}

/** Whether a time is the day a file was brought in, no date of a source's or a pull's. */
const isDayBroughtIn = ({ basis }: Pick<Ranked, "basis">): boolean =>
  basis === BASIS.received || basis === BASIS["import-started"];

/** Whether a time is a date the source gave: of its document, or of the change that made the state. */
export const isSourcesDate = ({ basis }: Pick<Ranked, "basis">): boolean =>
  basis === BASIS["document-created"] || basis === BASIS["source-changed"];

/** Whether the time is when a source answered. */
const isAnswer = ({ basis }: Pick<Ranked, "basis">): boolean =>
  basis === BASIS.answered;

/** Whether the time is the one a document says it was made at. */
export const isDocumentsDate = ({ basis }: Pick<Ranked, "basis">): boolean =>
  basis === BASIS["document-created"];

/** The bases, as the store keeps them. */
const BASIS = Object.fromEntries(
  Object.entries(OBSERVED_AS_OF_BASES).map(([word, concept]) => [
    word,
    short(concept),
  ]),
) as Record<ObservedAsOfBasis, string>;

/** The bases a pull that answers with a document's bytes again adds a time to: those no date of its source's gave. */
const SEEN_AGAIN: readonly (string | null)[] = [
  BASIS.retrieved,
  BASIS.received,
  BASIS["import-started"],
];

/** The bases of a live pull's time: it gives no date of the state's own. */
const PULLS: readonly (string | null)[] = [BASIS.answered, BASIS.retrieved];

/** The bases that are the writer's own clock, whatever the document. */
const WRITERS_CLOCK: readonly (string | null)[] = [
  BASIS["import-started"],
  BASIS["entry-session-started"],
  BASIS["connect-started"],
];

const DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";

const ENTERED_IN_ERROR = "entered-in-error";

/**
 * Whether a version says that its source took the record back (queries/derivations/withdrawn-states.rq): one of the
 * entered-in-error statements of cascade:NegativeStatements, or a medicine's or a dispense's status of that class.
 */
function saysWithdrawn(kind: string, predicate: string, said: string): boolean {
  switch (predicate) {
    case "cascade:noteOrDocumentContentStatus":
      return (
        kind === "cascade:ClinicalNoteOrDocument" && said === ENTERED_IN_ERROR
      );
    case "cascade:familyHistoryStatus":
      return (
        kind === "cascade:FamilyMemberHistory" && said === ENTERED_IN_ERROR
      );
    case "cascade:workflowStatus":
      // Every list of codes gives the words of this class the same one, so which list is read decides nothing.
      if (kind === "cascade:PrescribedOrReportedMedication")
        return medicationStatus(said, "statement") === ENTERED_IN_ERROR;
      if (kind === "cascade:MedicationDispense")
        return dispenseStatus(said) === ENTERED_IN_ERROR;
  }
  return said === ENTERED_IN_ERROR;
}

/** A live pull that gave a state: what its source said as it answered, however long ago the record changed. */
interface Answer {
  readonly act: string;
  /** When the act started, as an instant. */
  readonly started: string | null;
  /** When, where the sighting's own time does not say it and it stands. */
  readonly instant: string | null;
  /** Whether a live pull gave it, and not a file that says when its source answered. */
  readonly live: boolean;
}

/** What tells a withdrawal and what is newer, of the records one is in. */
interface Withdrawals {
  /** The withdrawn versions. */
  readonly versions: ReadonlySet<string>;
  /** When the documents beside them were made. */
  readonly created: ReadonlyMap<string, Created>;
  /** The live pulls that gave each sighting beside them, and the files that say when their source answered. */
  readonly answers: ReadonlyMap<Sighting, readonly Answer[]>;
  /** The acts of both whose clock a person's ClockDiscounted discounts. */
  readonly discounted: ReadonlySet<string>;
  /** Of the acts named second, those whose snapshot one of the first's descends from. */
  readonly followed: (
    later: readonly string[],
    acts: readonly string[],
  ) => readonly string[];
}

const NO_WITHDRAWALS: Withdrawals = {
  versions: new Set(),
  created: new Map(),
  answers: new Map(),
  discounted: new Set(),
  followed: () => [],
};

/** Why the ladder picked a record's current revision, where the review lists it (C4, C5, C7). */
interface PickReview {
  readonly record: string;
  /** Each person's Before that the record's other Befores order the other way, so it removes nothing (C4). */
  readonly cycles: readonly string[];
  /**
   * How a pick among candidates at other versions was decided, when the source's change time and ancestry did not
   * decide it: by the observation time, or by the least version IRI (C5, C7).
   */
  readonly how?: "observed-later" | "no-basis";
  /** The revision shown first, then for each other state in question its revision of the least IRI, by IRI. */
  readonly revisions: readonly string[];
}

interface Before {
  readonly judgment: string;
  readonly earlier: string;
  readonly later: string;
  /** When it was judged, as an instant: `NONE` when it does not say. */
  readonly judged: string;
  /** Whether it says that it was put in with the day it was said (`PUT_IN`). */
  readonly putIn: boolean;
}

/** A person's Before between the states of two records, by the revisions it names. */
export interface BeforeBetweenRecords extends Before {
  readonly record: string;
  readonly laterRecord: string;
}

/** A person's Erroneous over a revision, which no later entry of the state by them ended. */
interface Wrong {
  readonly revision: string;
  readonly version: string | null;
  readonly judged: string;
  /** Whether it says that it was put in with the day it was said (`PUT_IN`). */
  readonly putIn: boolean;
}

/** The first and the last a date a source gave can mean: as clock times where it states no zone, else as instants. */
interface Span {
  readonly clocks?: readonly [string, string];
  readonly instants: readonly [string, string];
}

/** What a document says of when it was made (`dct:created`), as written. */
interface Created {
  readonly value: string;
  readonly datatype: string;
}

/**
 * The SQL of whether a `judgment` was put in with the day it was said, or as said on a day no one knows (D1a): it then
 * states when it was put in, or why it has no time. No clock says so, since one that runs behind looks the same.
 */
export const PUT_IN = `EXISTS (SELECT 1 FROM other said INDEXED BY other_subject WHERE said.subject = judgment.iri
                AND +said.predicate IN ('pav:createdOn', 'cascade:valueAbsentForReason'))`;

/** The first instant an instant column can hold: a revision that carries no time ranks at it. */
const NONE = "";

/** What the states of acts that have several say of whether the act was done, each by its version. */
interface Plans {
  /** Those that say that it is planned, but not by a status their source states, or that it is not to be done. */
  readonly planned: ReadonlySet<string>;
  /** Those that say that it was done, or has begun. */
  readonly done: ReadonlySet<string>;
}

const NO_PLANS: Plans = { planned: new Set(), done: new Set() };

/** The classes of an act that a source can give both as done and as a plan. A medication's order is none (L1). */
const ACTS =
  "'cascade:Vaccination', 'cascade:MedicalProcedure', 'cascade:HealthcareEncounter'";

/** The statements that an act is planned, or is not to be done. */
const PLANNING = ["cascade:planned", "cascade:doNotPerform"];

/** The statuses by which nothing was done, or no one knows (queries/derivations/states-done-and-planned.rq). */
const NOTHING_DONE = [
  ...["not-done", "cancelled", "preparation", "unknown"],
  ...["refuted", ENTERED_IN_ERROR],
];

/** The SQL of whether a `record` is an act with a state that says it is planned or not to be done, and another state. */
export const HAS_PLAN = `record.kind IN (${ACTS})
  AND EXISTS (SELECT 1 FROM version CROSS JOIN other said INDEXED BY other_subject ON said.subject = version.iri
              WHERE version.record = record.iri AND said.predicate IN (${PLANNING.map((each) => `'${each}'`).join(", ")})
                AND said.object IN ('true', '1')
                AND EXISTS (SELECT 1 FROM version another WHERE another.record = record.iri AND another.iri <> version.iri))`;

/** When, by its table's columns, a document was made, answered, gathered, retrieved and received. */
interface DocumentTimes {
  readonly times: readonly (readonly [
    ObservedAsOfBasis,
    text: string,
    instant: string,
  ])[];
  readonly live: boolean;
}

/** An import that used a document. */
interface Import {
  readonly act: string;
  readonly started: string | null;
  readonly startedInstant: string | null;
  readonly again: string | null;
  readonly againInstant: string | null;
}

/** An act that wrote a revision, and when it started, as an instant. */
interface Act {
  readonly act: string;
  readonly started: string | null;
}

export class CurrentRevisions {
  readonly #put;
  readonly #revisions;
  readonly #erroneous;
  readonly #befores;
  readonly #acts;
  readonly #documents;
  readonly #repeats;
  readonly #times;
  readonly #created;
  readonly #imports;
  readonly #discounted;
  readonly #stated;
  readonly #statuses;
  readonly #planning;
  readonly #mayNamePlan;
  readonly #sources;
  readonly #followed;
  readonly #was;
  readonly #keep;
  readonly #drop;
  readonly #broughtBy;
  readonly #brought;
  readonly #addGroup;
  readonly #add;
  readonly #remove;
  #written: ReturnType<Database["prepare"]> | undefined;

  constructor(readonly db: Database) {
    // The records a pass works out, in a table of their own, so that each step reads all of them in one query.
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS current_at (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#put = db.prepare(
      "INSERT OR IGNORE INTO temp.current_at (record) VALUES (?)",
    );
    this.#revisions = db.prepare(
      `SELECT revision.record, revision.iri, revision.version, revision.source_changed_instant AS changed,
              revision.observed_as_of AS observed, revision.observed_as_of_instant AS instant,
              revision.observed_as_of_basis AS basis
       FROM temp.current_at at CROSS JOIN revision ON revision.record = at.record`,
    );
    // Each read goes from the records of the pass to their revisions and the judgments naming those, by their indexes, so
    // that one record costs one record's reads however many judgments the pod holds (CROSS JOIN keeps that order).
    this.#erroneous = db.prepare(
      `SELECT DISTINCT member.member AS revision, coalesce(judgment.generated_at_instant, '') AS judged,
              ${PUT_IN} AS putIn
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN judgment_member member ON member.member = revision.iri
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'`,
    );
    this.#befores = db.prepare(
      `SELECT DISTINCT earlier.record, judgment.iri AS judgment, judgment.earlier_member AS earlier, member.member AS later,
              coalesce(judgment.generated_at_instant, '') AS judged, ${PUT_IN} AS putIn
       FROM temp.current_at at
       CROSS JOIN revision earlier ON earlier.record = at.record
       CROSS JOIN persons_judgment judgment ON judgment.earlier_member = earlier.iri AND judgment.verdict = 'cascade:Before'
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri AND member.member <> judgment.earlier_member
       CROSS JOIN revision later ON later.iri = member.member AND later.record = earlier.record`,
    );
    this.#acts = db.prepare(
      `SELECT made.revision, made.activity AS act, act.started_at_instant AS started FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_activity made ON made.revision = revision.iri
       LEFT JOIN activity act ON act.iri = made.activity`,
    );
    this.#documents = db.prepare(
      `SELECT read.revision, read.document AS value FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_document read ON read.revision = revision.iri`,
    );
    // Each document that repeats a revision's state: one that names the revision, or a state of its own at its version.
    this.#repeats = db.prepare(
      `SELECT revision.iri AS revision, said.subject AS document, revision.source_changed AS stated,
              revision.source_changed_instant AS changed
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'cascade:repeatsState' AND said.object = revision.iri
       UNION
       SELECT revision.iri, said.subject, state.source_changed, state.source_changed_instant
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN repeated_state state ON state.version = revision.version
       CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'cascade:repeatsState' AND said.object = state.iri`,
    );
    this.#times = db.prepare(
      `SELECT document.iri, document.retrieved_by, document.answered_as_of, document.answered_as_of_instant,
              document.gathered_on, document.gathered_on_instant, document.received_on, document.received_on_instant,
              (SELECT retrieved_on FROM document_retrieved_on WHERE document = document.iri
               ORDER BY retrieved_on_instant IS NULL, retrieved_on_instant, retrieved_on LIMIT 1) AS retrieved_on,
              (SELECT min(retrieved_on_instant) FROM document_retrieved_on WHERE document = document.iri) AS retrieved_on_instant
       FROM json_each(?) wanted CROSS JOIN document ON document.iri = wanted.value`,
    );
    this.#created = db.prepare(
      `SELECT said.subject AS iri, said.object, said.datatype FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value AND said.predicate = 'dct:created'
       ORDER BY said.object DESC`,
    );
    this.#imports = db.prepare(
      `SELECT used.used AS document, used.activity AS act, act.started_at AS started,
              act.started_at_instant AS startedInstant, act.retrieved_again_on AS again,
              act.retrieved_again_on_instant AS againInstant
       FROM json_each(?) wanted
       CROSS JOIN activity_used used ON used.used = wanted.value
       CROSS JOIN activity act ON act.iri = used.activity`,
    );
    this.#discounted = db.prepare(
      `SELECT DISTINCT member.member AS act FROM json_each(?) wanted
       CROSS JOIN judgment_member member ON member.member = wanted.value
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:ClockDiscounted'`,
    );
    this.#stated = db.prepare(
      `SELECT said.subject AS version, said.predicate, said.object FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND +said.predicate IN ('cascade:clinicalStatus', 'cascade:workflowStatus', 'cascade:verificationStatus')`,
    );
    this.#statuses = db.prepare(
      `SELECT version.iri AS version, record.kind, said.predicate, said.object FROM json_each(?) wanted
       CROSS JOIN version ON version.iri = wanted.value
       CROSS JOIN record ON record.iri = version.record
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = version.iri
         AND +said.predicate IN ('cascade:verificationStatus', 'cascade:workflowStatus',
                                 'cascade:noteOrDocumentContentStatus', 'cascade:familyHistoryStatus')`,
    );
    this.#planning = db.prepare(
      `SELECT version.iri AS version, said.predicate, said.object FROM json_each(?) wanted
       CROSS JOIN version ON version.iri = wanted.value
       CROSS JOIN record ON record.iri = version.record AND record.kind IN (${ACTS})
       LEFT JOIN other said INDEXED BY other_subject ON said.subject = version.iri
         AND +said.predicate IN ('cascade:planned', 'cascade:doNotPerform', 'cascade:workflowStatus',
                                 'cascade:verificationStatus', 'cascade:noneKnownCode', 'cascade:statedAbsent')`,
    );
    this.#mayNamePlan = db.prepare(
      `SELECT record.iri FROM json_each(?) wanted CROSS JOIN record ON record.iri = wanted.value WHERE ${HAS_PLAN}`,
    );
    // What names each document's source (C2): the transmitters it came by, or where it names none, its servers.
    this.#sources = db.prepare(
      `WITH came (document, agent) AS MATERIALIZED (
         SELECT made.document, association.agent FROM json_each(?) wanted
         CROSS JOIN document_activity made ON made.document = wanted.value
         CROSS JOIN activity_association qualified ON qualified.activity = made.activity
         CROSS JOIN association ON association.iri = qualified.association AND association.agent IS NOT NULL
         CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:TransmitterRole')
       SELECT document, 'by ' || agent AS source FROM came
       UNION
       SELECT url.document, 'at ' || url.base_url FROM json_each(?) wanted
       CROSS JOIN document_base_url url ON url.document = wanted.value
       WHERE url.document NOT IN (SELECT document FROM came)`,
    );
    // Of the acts named second, those whose snapshot one of the first's descends from: one walk up from all of the first.
    this.#followed = db.prepare(
      `WITH RECURSIVE act (iri) AS MATERIALIZED (SELECT value FROM json_each(?)),
       above (snapshot) AS (
         SELECT snapshot.first_parent FROM act JOIN snapshot ON snapshot.activity = act.iri
         WHERE snapshot.first_parent IS NOT NULL
         UNION
         SELECT merged.parent FROM act JOIN snapshot ON snapshot.activity = act.iri
         JOIN snapshot_merged_parent merged ON merged.snapshot = snapshot.iri
         UNION
         SELECT snapshot.first_parent FROM above JOIN snapshot ON snapshot.iri = above.snapshot
         WHERE snapshot.first_parent IS NOT NULL
         UNION
         SELECT merged.parent FROM above JOIN snapshot_merged_parent merged ON merged.snapshot = above.snapshot)
       SELECT DISTINCT snapshot.activity AS act FROM above JOIN snapshot ON snapshot.iri = above.snapshot
       WHERE snapshot.activity IN (SELECT value FROM json_each(?))`,
    );
    this.#was = db.prepare("SELECT revision FROM current WHERE record = ?");
    this.#keep = db.prepare(
      `INSERT OR REPLACE INTO current (record, revision, version, observed, observed_instant, observed_basis)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    this.#drop = db.prepare("DELETE FROM current WHERE record = ?");
    // The groups each record should be in (`brought_group`), and those it is in.
    this.#broughtBy = db.prepare(
      `SELECT DISTINCT at.record, made.activity, coalesce(version.patient, '') AS patient,
              coalesce(now.activity, '') AS import
       FROM (SELECT value AS record FROM json_each(?)) at
       CROSS JOIN record ON record.iri = at.record
       CROSS JOIN record_kind kind ON kind.class = record.kind AND kind.clinical = 1
         AND kind.class <> 'cascade:HealthcarePractitioner'
       CROSS JOIN current ON current.record = at.record
       CROSS JOIN version ON version.iri = current.version
       CROSS JOIN revision first ON first.record = at.record
         AND NOT EXISTS (SELECT 1 FROM revision_follows follows WHERE follows.revision = first.iri)
       CROSS JOIN revision_activity made ON made.revision = first.iri
       LEFT JOIN revision_activity now ON now.revision = current.revision`,
    );
    this.#brought = db.prepare(
      `SELECT held.record, held.grp, of.activity, of.patient, of.import
       FROM (SELECT value AS record FROM json_each(?)) at
       CROSS JOIN brought held ON held.record = at.record CROSS JOIN brought_group of ON of.id = held.grp`,
    );
    this.#addGroup = db.prepare(
      "INSERT OR IGNORE INTO brought_group (activity, patient, import) VALUES (?, ?, ?)",
    );
    this.#add = db.prepare(
      `INSERT INTO brought (record, grp)
       SELECT ?, id FROM brought_group WHERE activity = ? AND patient = ? AND import = ?`,
    );
    this.#remove = db.prepare(
      "DELETE FROM brought WHERE record = ? AND grp = ?",
    );
  }

  /**
   * Works out again the current revision of each record named, and keeps it: gives the records whose revision is another.
   * What brought a record is worked out again only for those, and for the ones in `stated`, whose own statements are new:
   * nothing else changes it. Of all of them when `stated` is not given.
   */
  workOut(
    records: Iterable<string>,
    stated?: ReadonlySet<string>,
  ): Set<string> {
    return this.db.transaction(() => {
      const named = new Set(records);
      const moved = new Set<string>();
      const picked = this.#pickAll(named);
      for (const record of named) {
        const pick = picked.get(record);
        const now = pick?.version == null ? undefined : pick.iri;
        if (this.#was.get(record)?.["revision"] !== now) moved.add(record);
        if (pick?.version == null) this.#drop.run(record);
        else
          this.#keep.run(
            record,
            pick.iri,
            pick.version,
            pick.observed,
            pick.instant,
            pick.basis,
          );
      }
      this.#workOutBrought(
        stated === undefined
          ? named
          : new Set(
              [...named].filter(
                (record) => moved.has(record) || stated.has(record),
              ),
            ),
      );
      return moved;
    });
  }

  /** Works out again which acts brought each record named, and what can make it the subject's (`brought_group`). */
  #workOutBrought(records: ReadonlySet<string>): void {
    const asked = JSON.stringify([...records]);
    const keyOf = (row: DatabaseRow) =>
      ["record", "activity", "patient", "import"]
        .map((column) => String(row[column]))
        .join("\n");
    const held = new Map(
      this.#brought.all(asked).map((row) => [keyOf(row), row]),
    );
    const groups = new Set<string>();
    for (const row of this.#broughtBy.all(asked)) {
      if (held.delete(keyOf(row))) continue;
      const group = [
        String(row["activity"]),
        String(row["patient"]),
        String(row["import"]),
      ] as const;
      const key = group.join("\n");
      if (!groups.has(key)) this.#addGroup.run(...group);
      groups.add(key);
      this.#add.run(String(row["record"]), ...group);
    }
    for (const row of held.values())
      this.#remove.run(String(row["record"]), Number(row["grp"]));
  }

  /** Works out again the current revision of every record. */
  workOutAll(): void {
    // The delete and the refill in one transaction: a refill that throws leaves the rows as they were.
    this.db.transaction(() => {
      this.db.exec(
        "DELETE FROM current; DELETE FROM brought; DELETE FROM brought_group",
      );
      this.workOut(
        this.db
          .prepare(
            "SELECT DISTINCT record FROM revision WHERE record IS NOT NULL",
          )
          .all()
          .map((row) => String(row["record"])),
      );
    });
  }

  /** The ladder's pick of the record's revisions, or undefined when none is left. */
  pick(record: string): Candidate | undefined {
    return this.#pickAll(new Set([record])).get(record);
  }

  /** The revisions of the record in the running for current, each with what it is ranked by. */
  candidates(record: string): readonly Candidate[] {
    return this.#ladderAll(new Set([record])).get(record)?.candidates ?? [];
  }

  /** The sightings each record's ladder left, and which are of the state it is in, by record. */
  sightings(records: Iterable<string>): Map<string, LeftOf> {
    return new Map(
      [...this.#ladderAll(new Set(records))].map(([record, { pick, left }]) => [
        record,
        {
          left,
          current: left.filter(
            ({ revision }) => revision.version === pick?.version,
          ),
        },
      ]),
    );
  }

  /** Every time a source gave a state of each record, by record, those the ladder leaves out among them. */
  arrivals(
    records: Iterable<string>,
  ): ReadonlyMap<string, readonly Sighting[]> {
    return group(
      this.#seen(new Set(records)).sightings,
      ({ revision }) => revision.record,
    );
  }

  /**
   * Of a person's Befores between two records, those that order the records' current states
   * (queries/derivations/current-revisions-judged-before.rq): the first is still in the state it was placed in, and
   * neither a document nor the person gave that state again since. Another state of the other is newer still, unless the
   * person said that the one named is wrong, or placed the one it is in now before the first's.
   */
  holding(
    befores: readonly BeforeBetweenRecords[],
  ): readonly BeforeBetweenRecords[] {
    if (befores.length === 0) return [];
    const ladders = this.#ladderAll(
      new Set(
        befores.flatMap(({ record, laterRecord }) => [record, laterRecord]),
      ),
    );
    const versions = new Map(
      [...ladders.values()].flatMap(({ all }) =>
        all.map(({ revision }) => [revision.iri, revision.version] as const),
      ),
    );
    const active = this.#activeAmong(
      befores,
      (iri) => versions.get(iri) ?? null,
    );
    return befores.filter((each) => {
      const first = ladders.get(each.record);
      const other = ladders.get(each.laterRecord);
      return (
        first !== undefined &&
        other !== undefined &&
        orders(each, first, other, befores, active)
      );
    });
  }

  /**
   * Of each record named that is in a state by which its source took it back, known from files with no date alone, the
   * versions of its other states that no live pull is known to have given after it: one that does says something new,
   * whatever change time the record carries (runtime/arrivals.feature A1, A3).
   */
  notGivenSinceWithdrawn(records: Iterable<string>): Map<string, Set<string>> {
    return new Map(
      [...this.#ladderAll(new Set(records))].flatMap(([record, ladder]) => {
        const versions = ladder.notGivenSinceWithdrawn();
        return versions.length === 0 ? [] : [[record, new Set(versions)]];
      }),
    );
  }

  /**
   * Of answers put into the pod after they were said, each with a record it names and the instant it was said, those whose
   * record the pod holds in one state alone, of a day no later than that (queries/derivations/answers-on-the-use-of-records.rq):
   * of two states no one knows which the person had seen. An import's start is no day.
   */
  ofOneState<Answer extends { readonly record: string; readonly said: string }>(
    answers: readonly Answer[],
  ): readonly Answer[] {
    if (answers.length === 0) return [];
    const given = group(
      this.#seen(new Set(answers.map(({ record }) => record))).sightings,
      ({ revision }) => revision.record,
    );
    return answers.filter(({ record, said }) => {
      const all = given.get(record) ?? [];
      const states = new Set(
        all.flatMap(({ revision }) => revision.version ?? []),
      );
      return (
        states.size === 1 &&
        all.some(
          ({ changed, observed, basis, instant }) =>
            observed !== null &&
            (changed === null
              ? basis !== BASIS["import-started"] && instant <= said
              : !isAfter(changed, said)),
        )
      );
    });
  }

  /**
   * Of each of the records a person entered, which of the others the pod held, in the state they are in now, when they said it, and no
   * source has given since in another state that is new to the pod (queries/derivations/conditions-entered-as-over.rq). Where an entry was put in later than it was said, the pod does not say
   * what they had seen, and it is the others `ofOneState` gives; of one said on a day no one knows it is none.
   */
  heldWhenEntered<
    Held extends { readonly record: string; readonly version: string },
  >(
    entered: readonly Held[],
    others: readonly Held[],
  ): ReadonlyMap<string, ReadonlySet<string>> {
    if (entered.length === 0 || others.length === 0) return new Map();
    const { sightings } = this.#seen(
      new Set([...entered, ...others].map(({ record }) => record)),
    );
    const ofNow = ({ record, version }: Held) =>
      sightings.filter(
        ({ revision }) =>
          revision.record === record && revision.version === version,
      );
    const isChangedSince = ({ record, version }: Held, said: string) => {
      const others = sightings.filter(
        ({ revision }) =>
          revision.record === record && revision.version !== version,
      );
      const had = others.filter(
        ({ started }) => started !== null && started <= said,
      );
      return others.some(
        (each) =>
          isAfter(each.started, said) &&
          !had.some((before) => givesAgain(each, before)),
      );
    };
    this.#written ??= this.db.prepare(
      "SELECT generated_at_instant AS written FROM revision WHERE iri = ?",
    );
    const written = this.#written;
    const wasSeen = (entry: Held): readonly string[] =>
      ofNow(entry)
        .filter(isEntry)
        .flatMap(({ revision, instant }) => {
          const on = written.get(revision.iri)?.["written"];
          const given = on == null ? null : String(on);
          return isAfter(given, instant)
            ? this.ofOneState(
                others.map(({ record }) => ({ record, said: instant })),
              ).map(({ record }) => record)
            : others
                .filter(
                  (other) =>
                    ofNow(other).some(
                      ({ started }) => started !== null && started <= instant,
                    ) && !isChangedSince(other, instant),
                )
                .map(({ record }) => record);
        });
    return new Map(
      entered.map((entry) => [entry.record, new Set(wasSeen(entry))]),
    );
  }

  /** Of the records named, those that were done and whose number their source gives to a plan too (C2, step 2c, and C6h). */
  namingPlans(records: Iterable<string>): ReadonlySet<string> {
    const asked = new Set(
      this.#mayNamePlan
        .all(JSON.stringify([...records]))
        .map((row) => String(row["iri"])),
    );
    if (asked.size === 0) return asked;
    return new Set(
      [...this.#ladderAll(asked)].flatMap(([record, { namesPlan }]) =>
        namesPlan ? [record] : [],
      ),
    );
  }

  /** Why the ladder picked each record named, for the ones the review lists. */
  reviewed(records: Iterable<string>): PickReview[] {
    const ladders = this.#ladderAll(new Set(records));
    const created = this.#createdOf([
      ...new Set([...ladders.values()].flatMap(({ dated }) => dated)),
    ]);
    const listed: PickReview[] = [];
    for (const [record, { pick, cycles, unsettled }] of ladders) {
      const { how, over } = unsettled(created);
      if (cycles.length === 0 && how === undefined) continue;
      listed.push({
        record,
        cycles,
        ...(how === undefined ? {} : { how }),
        revisions: [...(pick === undefined ? [] : [pick.iri]), ...over],
      });
    }
    return listed;
  }

  /** Of the versions that Befores put into the pod later name, those that say they are active. */
  #activeAmong(
    befores: readonly Before[],
    versionOf: (iri: string) => string | null,
  ): ReadonlySet<string> {
    const named = new Set(
      befores
        .filter(({ putIn }) => putIn)
        .flatMap(({ earlier, later }) => [earlier, later])
        .flatMap((iri) => versionOf(iri) ?? []),
    );
    if (named.size === 0) return new Set();
    const active = new Set<string>();
    const refuted = new Set<string>();
    for (const row of this.#stated.all(JSON.stringify([...named]))) {
      const version = String(row["version"]);
      const said = String(row["object"]);
      if (row["predicate"] === "cascade:verificationStatus") {
        if (said === "refuted") refuted.add(version);
      } else if (ACTIVE.includes(said.toLowerCase())) active.add(version);
    }
    return new Set([...active].filter((version) => !refuted.has(version)));
  }

  /** What each document named says of when it was made. */
  #createdOf(documents: readonly string[]): ReadonlyMap<string, Created> {
    if (documents.length === 0) return new Map();
    return new Map(
      this.#created.all(JSON.stringify(documents)).map((row) => [
        String(row["iri"]),
        {
          value: String(row["object"]),
          datatype: long(String(row["datatype"])),
        },
      ]),
    );
  }

  /** The ladder's pick for each record named, read in one query a step for all of them. */
  #pickAll(records: ReadonlySet<string>): Map<string, Candidate> {
    const picked = new Map<string, Candidate>();
    for (const [record, { pick }] of this.#ladderAll(records))
      if (pick !== undefined) picked.set(record, pick);
    return picked;
  }

  #ladderAll(records: ReadonlySet<string>): Map<string, Ladder> {
    const { sightings, wrong, befores, active, followed, sourcesOf } =
      this.#seen(records);
    const laddered = new Map<string, Ladder>();
    const byRecord = group(sightings, ({ revision }) => revision.record);
    const withdrawals = this.#withdrawalsAmong(byRecord.values());
    const plans = this.#plansAmong(byRecord.values());
    for (const [record, all] of byRecord)
      laddered.set(
        record,
        ladderOf(
          all,
          wrong.get(record) ?? [],
          befores.get(record) ?? [],
          active,
          followed,
          sourcesOf,
          withdrawals,
          plans,
        ),
      );
    return laddered;
  }

  /** What the states of the acts that have several say of whether each was done. Any other record asks nothing. */
  #plansAmong(records: Iterable<readonly Sighting[]>): Plans {
    const asked = new Set<string>();
    for (const all of records) {
      const versions = new Set(
        all.flatMap(({ revision }) => revision.version ?? []),
      );
      if (versions.size > 1) for (const version of versions) asked.add(version);
    }
    if (asked.size === 0) return NO_PLANS;
    const planned = new Set<string>();
    const done = new Set<string>();
    for (const [version, rows] of group(
      this.#planning.all(JSON.stringify([...asked])),
      (row) => String(row["version"]),
    )) {
      const says = (predicate: string, ...values: readonly string[]) =>
        rows.some(
          (row) =>
            row["predicate"] === predicate &&
            (values.length === 0 || values.includes(String(row["object"]))),
        );
      if (PLANNING.some((each) => says(each, "true", "1"))) {
        if (!says("cascade:workflowStatus", "planned", ENTERED_IN_ERROR))
          planned.add(version);
      } else if (
        !says("cascade:noneKnownCode") &&
        !says("cascade:statedAbsent", "true", "1") &&
        !says("cascade:workflowStatus", ...NOTHING_DONE) &&
        !says("cascade:verificationStatus", ...NOTHING_DONE)
      )
        done.add(version);
    }
    return { planned, done };
  }

  /**
   * The versions that say their source took the record back, of those a file with no date gave beside another state, and
   * when the documents of those records were made and live pulls gave them. A record of one state, and one whose every
   * file is dated, asks nothing.
   */
  #withdrawalsAmong(records: Iterable<readonly Sighting[]>): Withdrawals {
    const unsure = new Map<string, readonly Sighting[]>();
    for (const all of records) {
      const [first] = all;
      if (
        all.every(
          ({ revision }) => revision.version === first?.revision.version,
        )
      )
        continue;
      for (const each of all)
        if (isDayBroughtIn(each) && each.revision.version !== null)
          unsure.set(each.revision.version, all);
    }
    if (unsure.size === 0) return NO_WITHDRAWALS;
    const versions = new Set(
      this.#statuses
        .all(JSON.stringify([...unsure.keys()]))
        .filter((row) =>
          saysWithdrawn(
            String(row["kind"]),
            String(row["predicate"]),
            String(row["object"]),
          ),
        )
        .map((row) => String(row["version"])),
    );
    if (versions.size === 0) return NO_WITHDRAWALS;
    const beside = [
      ...new Set([...versions].flatMap((each) => unsure.get(each)!)),
    ];
    const isDated = ({ basis }: Sighting) =>
      basis === BASIS["document-created"];
    const documentsOf = (of: readonly Sighting[]) => [
      ...new Set(of.flatMap(({ documents }) => documents)),
    ];
    const asked = JSON.stringify(documentsOf(beside));
    const times = this.#timesOf(asked);
    const again = group(
      (
        this.#imports.all(asked) as unknown as (Import & { document: string })[]
      ).filter((each) => each.again !== null),
      ({ document }) => document,
    );
    const discounted = new Set(
      this.#discounted
        .all(
          JSON.stringify([
            ...new Set([
              ...beside.flatMap(({ act }) => act ?? []),
              ...[...again.values()].flat().map(({ act }) => act),
            ]),
          ]),
        )
        .map((row) => String(row["act"])),
    );
    const answersOf = (each: Sighting): Answer[] =>
      each.documents.flatMap((document) => {
        const of = times.get(document);
        const at = (basis: ObservedAsOfBasis) =>
          of?.times.find(([one]) => one === basis)?.[2];
        const stated = at("answered") ?? at("gathered");
        const ranksByChange = each.basis === BASIS["source-changed"];
        return [
          ...((of?.live === true || at("answered") !== undefined) &&
          each.act !== undefined
            ? [
                {
                  act: each.act,
                  started: each.started,
                  live: of?.live === true,
                  instant:
                    stated ??
                    (discounted.has(each.act)
                      ? null
                      : (at("retrieved") ?? null)),
                },
              ]
            : []),
          ...(again.get(document) ?? []).map(
            ({ act, startedInstant, againInstant }) => ({
              act,
              started: startedInstant,
              live: true,
              instant: discounted.has(act) ? null : (stated ?? againInstant),
            }),
          ),
        ].map((answer) => ({
          ...answer,
          instant: ranksByChange ? answer.instant : null,
        }));
      });
    return {
      versions,
      created: this.#createdOf(documentsOf(beside.filter(isDated))),
      answers: new Map(beside.map((each) => [each, answersOf(each)])),
      discounted,
      followed: (later, acts) =>
        later.length === 0 || acts.length === 0
          ? []
          : this.#followed
              .all(JSON.stringify(later), JSON.stringify(acts))
              .map((row) => String(row["act"])),
    };
  }

  /** The sightings of the records' states, what a person judged of them, by record, and what orders pulls. */
  #seen(records: ReadonlySet<string>): {
    readonly sightings: readonly Sighting[];
    readonly wrong: ReadonlyMap<string, readonly Wrong[]>;
    readonly befores: ReadonlyMap<string, readonly Before[]>;
    /** Of the versions its Befores put in later name, those that say they are active. */
    readonly active: ReadonlySet<string>;
    readonly followed: Followed;
    readonly sourcesOf: SourcesOf;
  } {
    const { db } = this;
    db.exec("DELETE FROM temp.current_at");
    for (const record of records) this.#put.run(record);
    const revisions = this.#revisions.all() as unknown as Revision[];
    const erroneous = this.#erroneous.all() as unknown as {
      revision: string;
      judged: string;
      putIn: boolean;
    }[];
    const befores = group(
      this.#befores.all() as unknown as (Before & { record: string })[],
      ({ record }) => record,
    );
    const acts = group(
      this.#acts.all() as unknown as (Act & { revision: string })[],
      ({ revision }) => revision,
    );
    const documents = valuesOf(this.#documents.all());
    const repeats = this.#repeats.all();
    db.exec("DELETE FROM temp.current_at");
    const seen = this.#sightings(revisions, acts, documents, repeats);
    const discounted = new Set(
      this.#discounted
        .all(JSON.stringify([...new Set(seen.flatMap(({ act }) => act ?? []))]))
        .map((row) => String(row["act"])),
    );
    const byIri = new Map(revisions.map((each) => [each.iri, each]));
    const atVersion = group(
      revisions.filter(({ version }) => version !== null),
      ({ version }) => version ?? "",
    );
    // An entry of the state the person made since takes an Erroneous back for that version, but not one it names itself.
    const named = new Set(erroneous.map(({ revision }) => revision));
    const wrong = group(
      erroneous.flatMap(({ revision, judged, putIn }) => {
        const { record, version = null } = byIri.get(revision) ?? {};
        return record === undefined ||
          enteredSince(
            (atVersion.get(version ?? "") ?? []).filter(
              ({ iri }) => !named.has(iri),
            ),
            judged,
          )
          ? []
          : [{ record, revision, version, judged, putIn }];
      }),
      ({ record }) => record,
    );
    // Each document that gave a state gave it for every revision at its version, once a Before places one of those that no
    // later entry of the state by the person ended.
    const placed = new Set(
      [...befores.values()].flat().flatMap(({ earlier, judged }) => {
        const version = byIri.get(earlier)?.version ?? null;
        return version === null ||
          enteredSince(atVersion.get(version) ?? [], judged)
          ? []
          : [version];
      }),
    );
    const hung = seen.flatMap((each) => {
      const { version } = each.revision;
      return version !== null && placed.has(version) && isInDocument(each)
        ? (atVersion.get(version) ?? []).map((revision) => ({
            ...each,
            revision,
            own: each.own && revision === each.revision,
          }))
        : [each];
    });
    return {
      sightings: hung.map((each) => ({
        ...each,
        discounted:
          each.act !== undefined &&
          discounted.has(each.act) &&
          (each.pulled || WRITERS_CLOCK.includes(each.basis)),
      })),
      wrong,
      befores,
      active: this.#activeAmong(
        [...befores.values()].flat(),
        (iri) => byIri.get(iri)?.version ?? null,
      ),
      ...this.#sourcesAmong(),
    };
  }

  /** Every sighting of the revisions: their own arrivals, and the arrivals that repeated their states. */
  #sightings(
    revisions: readonly Revision[],
    acts: ReadonlyMap<string, readonly Act[]>,
    documents: ReadonlyMap<string, readonly string[]>,
    repeats: readonly DatabaseRow[],
  ): Omit<Sighting, "discounted">[] {
    const again = revisions.filter(
      ({ basis }) => SEEN_AGAIN.includes(basis) || basis === BASIS.answered,
    );
    const asked = JSON.stringify([
      ...new Set([
        ...repeats.map((row) => String(row["document"])),
        ...again.flatMap(({ iri }) => documents.get(iri) ?? []),
      ]),
    ]);
    const none = asked === "[]";
    const times = none
      ? new Map<string, DocumentTimes>()
      : this.#timesOf(asked);
    const imports = group(
      (none ? [] : this.#imports.all(asked)) as unknown as (Import & {
        document: string;
      })[],
      ({ document }) => document,
    );
    const answeredAgain = new Set(
      [...imports.values()]
        .flat()
        .filter((each) => each.again !== null)
        .map(({ act }) => act),
    );
    const byIri = new Map(revisions.map((each) => [each.iri, each]));
    const found: Omit<Sighting, "discounted">[] = [];
    for (const revision of revisions) {
      const { iri, changed, observed, basis } = revision;
      const own = documents.get(iri) ?? [];
      const made = acts.get(iri) ?? [];
      const byPull = own.some((document) => times.get(document)?.live === true);
      for (const by of made.length === 0 ? [undefined] : made) {
        const live = byPull || (by !== undefined && answeredAgain.has(by.act));
        found.push({
          revision,
          documents: own,
          act: by?.act,
          started: by?.started ?? null,
          own: true,
          changed,
          observed,
          instant: revision.instant ?? NONE,
          basis,
          pulled: basis === BASIS.retrieved && live,
          live,
        });
      }
      if (!SEEN_AGAIN.includes(basis)) continue;
      for (const document of own)
        for (const { act, startedInstant, again, againInstant } of imports.get(
          document,
        ) ?? [])
          if (again !== null && !made.some((by) => by.act === act))
            found.push({
              revision,
              documents: [document],
              act,
              started: startedInstant,
              own: false,
              changed: null,
              observed: again,
              instant: againInstant ?? NONE,
              basis: BASIS.retrieved,
              pulled: true,
              live: true,
            });
    }
    for (const row of repeats) {
      const revision = byIri.get(String(row["revision"]));
      if (revision === undefined) continue;
      const document = String(row["document"]);
      const changed = row["changed"] === null ? null : String(row["changed"]);
      const of = times.get(document);
      for (const by of imports.get(document) ?? []) {
        const [basis, observed, instant] = seenAt(
          of,
          by,
          changed === null ? null : [String(row["stated"]), changed],
        );
        const live = of?.live === true || by.again !== null;
        found.push({
          revision,
          documents: [document],
          act: by.act,
          started: by.startedInstant,
          own: false,
          changed,
          observed,
          instant,
          basis: BASIS[basis],
          pulled: basis === "retrieved" && live,
          live,
        });
      }
    }
    return found;
  }

  /** What each document named, a JSON array, says of when it was made and how it was reached. */
  #timesOf(asked: string): Map<string, DocumentTimes> {
    const created = new Map<string, readonly [string, string]>();
    for (const row of this.#created.all(asked)) {
      const ranked = rankedCreation(
        literal(String(row["object"]), long(String(row["datatype"]))),
      );
      const instant =
        ranked === undefined ? null : instantKey(ranked.value, DATE_TIME);
      if (ranked !== undefined && instant !== null)
        created.set(String(row["iri"]), [ranked.value, instant]);
    }
    const found = new Map<string, DocumentTimes>(
      [...created].map(([iri, [text, instant]]) => [
        iri,
        { times: [["document-created", text, instant]], live: false },
      ]),
    );
    for (const row of this.#times.all(asked)) {
      const iri = String(row["iri"]);
      const time = (
        basis: ObservedAsOfBasis,
        column: string,
      ): DocumentTimes["times"] =>
        row[column] === null || row[`${column}_instant`] === null
          ? []
          : [[basis, String(row[column]), String(row[`${column}_instant`])]];
      found.set(iri, {
        times: [
          ...(found.get(iri)?.times ?? []),
          ...time("answered", "answered_as_of"),
          ...time("gathered", "gathered_on"),
          ...time("retrieved", "retrieved_on"),
          ...time("received", "received_on"),
        ],
        live: row["retrieved_by"] !== null,
      });
    }
    return found;
  }

  /**
   * The sources that gave a sighting, and of live pulls' sightings, those another of one source descends from: each
   * document asked about, and each set of acts walked, once a pass.
   */
  #sourcesAmong(): {
    readonly followed: Followed;
    readonly sourcesOf: SourcesOf;
  } {
    const sources = new Map<string, readonly string[]>();
    const walked = new Map<string, ReadonlySet<string>>();
    const sourcesNamed = (document: string): readonly string[] => {
      let named = sources.get(document);
      if (named === undefined) {
        const asked = JSON.stringify([document]);
        named = this.#sources
          .all(asked, asked)
          .map((row) => String(row["source"]));
        sources.set(document, named);
      }
      return named;
    };
    const sourcesOf: SourcesOf = ({ documents }) => [
      ...new Set(documents.flatMap(sourcesNamed)),
    ];
    const bySource = (pulls: readonly Sighting[]): Map<string, Sighting[]> => {
      const of = new Map<string, Sighting[]>();
      for (const pull of pulls)
        for (const source of sourcesOf(pull)) {
          const list = of.get(source);
          if (list === undefined) of.set(source, [pull]);
          else list.push(pull);
        }
      return of;
    };
    const actsOf = (of: readonly Sighting[]): string[] =>
      [...new Set(of.flatMap(({ act }) => act ?? []))].sort();
    const followed: Followed = (pulls, by = pulls) => {
      const found = new Set<Sighting>();
      const following = by === pulls ? undefined : bySource(by);
      for (const [source, of] of bySource(pulls)) {
        const acts = actsOf(of);
        const later =
          following === undefined ? acts : actsOf(following.get(source) ?? []);
        // An act follows no act but another.
        if (later.length === 0 || new Set([...acts, ...later]).size < 2)
          continue;
        const key = JSON.stringify([later, acts]);
        let earlier = walked.get(key);
        if (earlier === undefined) {
          earlier = new Set(
            this.#followed
              .all(JSON.stringify(later), JSON.stringify(acts))
              .map((row) => String(row["act"])),
          );
          walked.set(key, earlier);
        }
        for (const pull of of)
          if (pull.act !== undefined && earlier.has(pull.act)) found.add(pull);
      }
      return found;
    };
    return { followed, sourcesOf };
  }
}

/** The ladder over the sightings of one record's states, by what a person judged of them. */
function ladderOf(
  all: readonly Sighting[],
  wrong: readonly Wrong[],
  judged: readonly Before[],
  active: ReadonlySet<string>,
  followed: Followed,
  sourcesOf: SourcesOf,
  withdrawals: Withdrawals,
  plans: Plans,
): Ladder {
  const revisions = new Map(
    all.map(({ revision }) => [revision.iri, revision]),
  );
  const versionOf = (iri: string) => revisions.get(iri)?.version ?? null;
  // One the person's own later entry of the state it placed earlier ended orders nothing.
  const standingBefores = judged.filter((each) => {
    const version = versionOf(each.earlier);
    return (
      version === null ||
      !enteredSince(
        [...revisions.values()].filter((one) => one.version === version),
        each.judged,
      )
    );
  });
  const putIn = new Map(
    standingBefores
      .filter(({ putIn }) => putIn)
      .map((each) => [
        each,
        readOfDates(each, all, all, judged, versionOf, active),
      ]),
  );
  // Nor one put in later, where the documents' dates say so or its order is in doubt and the active state is shown.
  const befores = standingBefores.filter(
    (each) => !isEnded(putIn.get(each) ?? "holds"),
  );
  const wrongRevisions = new Set(wrong.map(({ revision }) => revision));
  const wrongVersions = new Set(wrong.map(({ version }) => version));
  // The person's own entry of a version judged wrong is a word of theirs, and counts.
  const standing = all.filter(
    (each) =>
      !wrongRevisions.has(each.revision.iri) &&
      !(
        isInDocument(each) &&
        each.revision.version !== null &&
        wrongVersions.has(each.revision.version)
      ),
  );
  const present = new Set(standing.map(({ revision }) => revision.iri));
  const placedBefore = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const next = [from];
    for (let at = next.pop(); at !== undefined; at = next.pop())
      for (const { earlier, later } of befores)
        if (earlier === at && !seen.has(later)) {
          if (later === to) return true;
          seen.add(later);
          next.push(later);
        }
    return false;
  };
  const takingOut = befores.filter(
    ({ earlier, later }) => present.has(later) && !placedBefore(later, earlier),
  );
  const takenOut = new Set(takingOut.map(({ earlier }) => earlier));
  // What befores-put-in-later.rq says of each in doubt: which state shows, and the revision of the other, asked about.
  const inDoubt = [...putIn].flatMap(([{ earlier, later }, read]) => {
    if (read !== "shows-active" && read !== "in-doubt") return [];
    if (wrongVersions.has(versionOf(earlier))) return [];
    const [shown, asked] =
      read === "shows-active" ? [earlier, later] : [later, earlier];
    return [{ read, shown: versionOf(shown), asked }];
  });
  const versionsOut = new Set([...takenOut].map(versionOf));
  const asideForActive = new Set(
    inDoubt
      .filter(
        ({ read, shown }) => read === "shows-active" && !versionsOut.has(shown),
      )
      .map(({ asked }) => versionOf(asked)),
  );
  // The states one put in later takes out: every document's sighting of them, since the dates are read already.
  const outByDates = new Set(
    takingOut
      .filter(({ putIn }) => putIn)
      .map(({ earlier }) => versionOf(earlier)),
  );
  const placed = placedStates(all, takingOut);
  // A document that says nothing new of a state placed earlier leaves it placed there, unless the person placed this
  // revision after another.
  const staysPlaced = (each: Sighting): boolean => {
    const { iri, version, changed } = each.revision;
    const state = version === null ? undefined : placed.get(version);
    if (state === undefined || !isInDocument(each)) return false;
    if (befores.some(({ later }) => later === iri)) return false;
    return (
      outByDates.has(version) ||
      !(isAfter(each.changed, state) || isAfter(changed, state))
    );
  };
  const kept = standing.filter(
    (each) =>
      !takenOut.has(each.revision.iri) &&
      !staysPlaced(each) &&
      !(isInDocument(each) && asideForActive.has(each.revision.version)),
  );
  const { setAside, undated, isNewer, firstGivenAfter } = withdrawalsIn(
    all,
    kept,
    withdrawals,
  );
  const weighing = kept.filter((each) => !setAside.has(each));
  const weighed = weigh(weighing, followed);
  const beside = plansBeside(weighing, weighed, followed, plans);
  const { of, running, pulls, left, candidates, first } = beside ?? weighed;
  // C4: a Before the record's Befores order the other way is in a cycle.
  const cycles = [
    ...new Set(
      befores
        .filter(
          ({ earlier, later }) =>
            present.has(earlier) &&
            present.has(later) &&
            placedBefore(later, earlier),
        )
        .map(({ judgment }) => judgment),
    ),
  ].sort();
  const others =
    first === undefined
      ? []
      : candidates.filter(({ version }) => version !== first.version);
  // What gives a candidate's time, of every sighting of it.
  const givingTimeOf = ({ iri, basis, instant }: Candidate) =>
    all.filter(
      (each) =>
        each.revision.iri === iri &&
        each.basis === basis &&
        each.instant === instant,
    );
  const bySources =
    first === undefined
      ? []
      : others.filter((each) => areTwoSourcesDates(first, each));
  return {
    pick: first,
    namesPlan: beside !== undefined,
    all,
    isWrong: (version) => wrongVersions.has(version),
    notGivenSinceWithdrawn: () => {
      const shown = first?.version ?? null;
      if (shown === null || !undated.has(shown)) return [];
      return [
        ...new Set(all.flatMap(({ revision }) => revision.version ?? [])),
      ].filter(
        (version) =>
          version !== shown && firstGivenAfter(version, shown) === undefined,
      );
    },
    cycles,
    candidates,
    left,
    dated:
      first === undefined || bySources.length === 0
        ? []
        : [first, ...bySources]
            .filter(({ basis }) => basis === BASIS["document-created"])
            .flatMap(givingTimeOf)
            .flatMap(({ documents }) => documents),
    unsettled: (created) => {
      // A state is compared by the last time it was seen, and by a revision of it that stood beside the pick with none.
      const compared = others.filter(
        (each) =>
          !others.some(
            ({ version, instant }) =>
              version === each.version &&
              each.instant !== null &&
              isAfter(instant, each.instant),
          ),
      );
      const spansOf = (candidate: Candidate): readonly Span[] =>
        givingTimeOf(candidate).flatMap((each) => spansOfDate(each, created));
      const shown =
        first === undefined || bySources.length === 0 ? [] : spansOf(first);
      const withNoBasis = compared.filter((each) =>
        bySources.includes(each)
          ? spansOf(each).some((span) =>
              shown.some((of) => canBeOneTime(of, span)),
            )
          : each.instant === null ||
            first?.instant === null ||
            each.instant === first?.instant,
      );
      // Two times one source answered at are in the order it answered.
      const answerers = (of: readonly Sighting[]) =>
        of.filter(isAnswer).flatMap(sourcesOf);
      const shownAnswerers =
        first !== undefined && isAnswer(first)
          ? answerers(givingTimeOf(first))
          : [];
      const isOfAnAnswerer = (of: readonly Sighting[]): boolean =>
        shownAnswerers.length > 0 &&
        answerers(of).some((each) => shownAnswerers.includes(each));
      const byTime = compared.filter(
        (each) =>
          !bySources.includes(each) &&
          !withNoBasis.includes(each) &&
          !isOfAnAnswerer(givingTimeOf(each)),
      );
      // A state a discounted time alone takes out of the running, where a date a source gave is left, or one a
      // withdrawal set aside, where the withdrawal is shown, or no two dates of the sources' settle it against what is;
      // but not one a later pull of its source follows, nor a withdrawal whose own day was set aside.
      const gaveWay = kept.filter((each) =>
        setAside.has(each)
          ? first !== undefined &&
            !undated.has(each.revision.version ?? "") &&
            (isDayBroughtIn(first) ||
              (!isDayBroughtIn(each) &&
                !(isSourcesDate(first) && isSourcesDate(each)) &&
                !(each.instant !== first.instant && isOfAnAnswerer([each]))))
          : of.includes(each) &&
            each.discounted &&
            !isDayBroughtIn(each) &&
            !running.includes(each),
      );
      const followedOn =
        gaveWay.length === 0
          ? undefined
          : followed([...pulls, ...gaveWay.filter(({ pulled }) => pulled)]);
      const over = [
        ...withNoBasis.map(({ iri }) => iri),
        ...gaveWay
          .filter(
            (each) =>
              first !== undefined &&
              followedOn?.has(each) !== true &&
              each.revision.version !== first.version,
          )
          .map(({ revision }) => revision.iri),
        ...withdrawnAgain(),
        ...givenSinceJudged(),
        ...inDoubt
          .filter(
            ({ shown, asked }) =>
              first !== undefined &&
              (shown === first.version || isOutInDoubtAlone(asked, first)),
          )
          .map(({ asked }) => asked),
      ];
      const named = onePerState([...over, ...byTime.map(({ iri }) => iri)]);
      return named.length === 0
        ? { over: [] }
        : { how: over.length > 0 ? "no-basis" : "observed-later", over: named };
    },
  };

  /**
   * Whether a Before in doubt takes the revision out while a third state is shown, and no Before that is not in doubt
   * takes its state out too.
   */
  function isOutInDoubtAlone(iri: string, pick: Candidate): boolean {
    const version = versionOf(iri);
    const by = takingOut.filter(
      ({ earlier }) => versionOf(earlier) === version,
    );
    return (
      version !== pick.version &&
      by.some(({ earlier }) => earlier === iri) &&
      by.every((each) => putIn.get(each) === "in-doubt")
    );
  }

  /** Of the revisions named, the one of the least IRI of each state, in that order. */
  function onePerState(iris: readonly string[]): string[] {
    const ordered = [...new Set(iris)].sort((a, b) =>
      long(a) < long(b) ? -1 : 1,
    );
    return [...group(ordered, (iri) => versionOf(iri) ?? iri).values()].flatMap(
      ([least]) => least ?? [],
    );
  }

  /**
   * The withdrawals that gave way to the state shown, as newer than the first file with no date that gave each, where
   * another such file gives one again and nothing shows that state to be newer than it (C5).
   */
  function withdrawnAgain(): string[] {
    const shown = first?.version ?? null;
    if (shown === null) return [];
    return [...undated].flatMap(([version, given]) =>
      given.some((each) => isNewer(shown, each) === true)
        ? kept
            .filter(
              (each) =>
                each.revision.version === version &&
                isNewer(shown, each) === false,
            )
            .map(({ revision }) => revision.iri)
        : [],
    );
  }

  /**
   * The revisions a judgment took out whose state a document the person had not seen gives (C5): one brought in after the
   * last they said of it. By the dates alone one of those is the newest, and one says something.
   */
  function givenSinceJudged(): string[] {
    // Not one that only Befores put in later take out: their dates are read already.
    const outVersions = new Set(
      takingOut
        .filter((each) => !each.putIn)
        .map(({ earlier }) => versionOf(earlier))
        .concat([...wrongVersions]),
    );
    return [...outVersions].flatMap((version) => {
      if (version === null || version === first?.version) return [];
      const ofState = all.filter(
        ({ revision }) => revision.version === version,
      );
      const said =
        greatest([
          ...judged
            .filter((each) => versionOf(each.earlier) === version)
            .map((each) => each.judged),
          ...wrong
            .filter((each) => each.version === version)
            .map((each) => each.judged),
          // The revision a judgment put in names was before the person whenever they said it, so its own import is none they had not seen.
          ...all
            .filter(
              ({ revision, own }) =>
                own &&
                revision.version === version &&
                (judged.some((by) => by.putIn && by.earlier === revision.iri) ||
                  wrong.some((by) => by.putIn && by.revision === revision.iri)),
            )
            .map(({ started }) => started),
          ...[...revisions.values()]
            .filter(
              (each) =>
                isEntry(each) &&
                (each.version === version ||
                  (first !== undefined && each.version === first.version)),
            )
            .map(({ instant }) => instant),
        ]) ?? NONE;
      // The first live pull that gives a state placed before the withdrawal shown, after that withdrawal, asks where the
      // person had not seen it; once they have answered it, later ones say nothing new.
      if (
        first?.version != null &&
        undated.has(first.version) &&
        !wrongVersions.has(version) &&
        isAfter(firstGivenAfter(version, first.version) ?? null, said)
      )
        return [...takenOut].filter((iri) => versionOf(iri) === version);
      const unseen = new Set(
        ofState.filter(
          (each) => isInDocument(each) && isAfter(each.started, said),
        ),
      );
      if (unseen.size === 0) return [];
      // A withdrawal follows what it withdraws, so a file with no date that gives one again asks, unless the state shown is
      // newer than that file.
      if (
        undated.has(version) &&
        !wrongVersions.has(version) &&
        first?.version != null &&
        [...unseen].some((each) => isNewer(first.version!, each) === false)
      )
        return [...takenOut].filter((iri) => versionOf(iri) === version);
      const weighed = datedBest([...new Set([...kept, ...ofState])]);
      const superseded = followed(weighed.filter(({ pulled }) => pulled));
      const timed = weighed.filter(
        (each) => !each.discounted && !superseded.has(each),
      );
      const newest = greatest(timed.map(({ instant }) => instant));
      if (!timed.some((each) => unseen.has(each) && each.instant === newest))
        return [];
      const known = ofState.filter(
        ({ started }) => started !== null && started <= said,
      );
      const changedSince =
        known.length > 0 &&
        isAfter(
          greatest([...unseen].map(({ changed }) => changed)),
          changedOrSeen(known),
        );
      if (wrongVersions.has(version))
        return changedSince
          ? wrong
              .filter((each) => each.version === version)
              .map(({ revision }) => revision)
          : [];
      // Of a live pull that gives no date, only a source whose answer changed says something: it gave the record another
      // state, and none the person knew of gave this one after that.
      const answerChanged = (): boolean => {
        const otherwise = all.filter(
          ({ pulled, revision }) => pulled && revision.version !== version,
        );
        if (otherwise.length === 0) return false;
        const pulledOf = (of: Iterable<Sighting>) =>
          [...of].filter(({ pulled }) => pulled);
        const since = followed(otherwise, pulledOf(unseen));
        const before = followed(otherwise, pulledOf(known));
        return [...since].some((each) => !before.has(each));
      };
      // A later change time that is no restart, since the state it was placed before changed after it, is asked about.
      return changedSince ||
        [...unseen].some(
          ({ changed, live, basis }) =>
            changed === null && !(live && PULLS.includes(basis)),
        ) ||
        answerChanged()
        ? [...takenOut].filter((iri) => versionOf(iri) === version)
        : [];
    });
  }
}

/** What steps 3 to 7 leave of some sightings, and pick. */
interface Weighed {
  readonly of: readonly Sighting[];
  /** Those steps 3 and 4 leave. */
  readonly running: readonly Sighting[];
  readonly pulls: readonly Sighting[];
  /** Those of them no later pull of their source follows. */
  readonly left: readonly Sighting[];
  readonly candidates: readonly Candidate[];
  /** The candidates last seen, and of them the one picked. */
  readonly last: readonly Candidate[];
  readonly first: Candidate | undefined;
}

function weigh(of: readonly Sighting[], followed: Followed): Weighed {
  const running = datedBest(of);
  const pulls = running.filter(({ pulled }) => pulled);
  const earlier = pulls.length < 2 ? undefined : followed(pulls);
  const left = running.filter((each) => earlier?.has(each) !== true);
  const candidates = [
    ...group(left, ({ revision }) => revision.iri).values(),
  ].map((each): Candidate => {
    const [{ revision }] = each as [Sighting, ...Sighting[]];
    return { iri: revision.iri, version: revision.version, ...rankedBy(each) };
  });
  const last = lastSeen(candidates);
  const first = leastOf(last, ({ version, iri }) => [version ?? "", iri]);
  return { of, running, pulls, left, candidates, last, first };
}

/**
 * What the sightings of no plan come to, where a plan among them would take the place of what was done, or was seen as late
 * and only its name came second (queries/derivations/sightings-set-aside-for-what-was-done.rq); undefined where no plan is
 * set aside.
 */
function plansBeside(
  of: readonly Sighting[],
  { last, first }: Weighed,
  followed: Followed,
  { planned, done }: Plans,
): Weighed | undefined {
  const entered = new Set(
    of.flatMap(({ revision }) => (isEntry(revision) ? [revision.version] : [])),
  );
  const isPlan = ({ version }: { readonly version: string | null }) =>
    version !== null && planned.has(version) && !entered.has(version);
  if (first === undefined || !last.some(isPlan)) return undefined;
  const without = weigh(
    of.filter(({ revision }) => !isPlan(revision)),
    followed,
  );
  const was = without.first?.version ?? null;
  return was !== null &&
    done.has(was) &&
    (isPlan(first) || first.version === was)
    ? without
    : undefined;
}

/** What a record's withdrawals known from files with no date alone do. */
interface WithdrawalsIn {
  /** Each, by its version, with its sightings, those the person's judgments took out too. */
  readonly undated: ReadonlyMap<string, readonly Sighting[]>;
  /** What step 2b takes out of the running. */
  readonly setAside: ReadonlySet<Sighting>;
  /**
   * Whether another state is provably newer than one sighting of a withdrawal; undefined for one that is itself such a
   * withdrawal, or has no sighting left.
   */
  readonly isNewer: (version: string, than: Sighting) => boolean | undefined;
  /**
   * When the first act started by which a live pull gave a version after such a withdrawal, whatever the person judged of
   * either: done after the first day a file brought it in, or, where a clock is discounted, following its import.
   */
  readonly firstGivenAfter: (
    version: string,
    withdrawal: string,
  ) => string | undefined;
}

/**
 * The sightings a withdrawal sets aside, of those a person's judgments leave
 * (queries/derivations/sightings-set-aside-by-a-withdrawal.rq): where a withdrawn version is known from files with no date
 * alone, those of each other state that is not provably newer than the first of those files, but for what the person
 * entered. A state is newer than one of them by a date of its source's or a pull's later than the day it came in; or, where
 * a clock is discounted, as a live pull gave it whose import follows that file's
 * (states-given-live-after-a-withdrawal.rq): then the withdrawal's own day is set aside.
 */
function withdrawalsIn(
  all: readonly Sighting[],
  kept: readonly Sighting[],
  { versions, created, answers, discounted, followed }: Withdrawals,
): WithdrawalsIn {
  const byVersion = (of: readonly Sighting[]) =>
    group(
      of.filter(({ revision }) => revision.version !== null),
      ({ revision }) => revision.version ?? "",
    );
  const undated = new Map(
    versions.size === 0
      ? []
      : [...byVersion(all)].filter(
          ([version, of]) =>
            versions.has(version) &&
            of.some(isDayBroughtIn) &&
            of.every((each) => each.discounted || isDayBroughtIn(each)),
        ),
  );
  const setAside = new Set<Sighting>();
  if (undated.size === 0)
    return {
      undated,
      setAside,
      isNewer: () => undefined,
      firstGivenAfter: () => undefined,
    };
  const actsOf = (of: Iterable<Sighting>) => [
    ...new Set([...of].flatMap(({ act }) => act ?? [])),
  ];
  const theirs = actsOf([...undated.values()].flat());
  const theirsDiscounted = theirs.filter((act) => discounted.has(act));
  // Of each other state, the latest first instant one of its sightings can be of, where it is of a date of its source's or
  // a pull's that stands; and the withdrawals' imports that a live pull of it follows, where a clock is discounted.
  const shown = new Map(
    [...byVersion(kept)]
      .filter(([version]) => !undated.has(version))
      .map(([version, of]) => {
        // A document that says when it was made is of that time, whenever it was pulled.
        const given = of
          .filter(({ basis }) => basis !== BASIS["document-created"])
          .flatMap((each) => answers.get(each) ?? []);
        const pulls = [
          ...new Set(given.filter(({ live }) => live).map(({ act }) => act)),
        ];
        const at = greatest([
          ...given.map(({ instant }) => instant),
          ...of.map(({ changed }) => changed),
          ...of
            .filter((each) => !each.discounted && !isDayBroughtIn(each))
            .flatMap((each) =>
              spansOfDate(each, created).map(({ instants: [first] }) => first),
            ),
        ]);
        const after = new Set([
          ...followed(
            pulls.filter((act) => discounted.has(act)),
            theirs,
          ),
          ...followed(pulls, theirsDiscounted),
        ]);
        return [version, { of, at: at ?? null, after }] as const;
      }),
  );
  const firsts = new Map(
    [...undated].map(([version, of]) => [
      version,
      {
        // The first day it was brought in; none where the clock of every such import is discounted, so no date is later.
        day: of
          .filter((each) => !each.discounted && isDayBroughtIn(each))
          .map(({ instant }) => instant)
          .sort()
          .at(0),
        acts: actsOf(of),
      },
    ]),
  );
  const left = byVersion(kept);
  for (const { of, at, after } of shown.values())
    if (
      !of.some(isEntry) &&
      [...firsts].some(
        ([version, { day, acts }]) =>
          left.has(version) &&
          !(day !== undefined && isAfter(at, day)) &&
          !acts.some((act) => after.has(act)),
      )
    )
      for (const each of of) setAside.add(each);
  for (const [version, { acts }] of firsts)
    if (
      [...shown.values()].some(({ after }) =>
        acts.some((act) => after.has(act)),
      )
    )
      for (const each of left.get(version) ?? [])
        if (isDayBroughtIn(each)) setAside.add(each);
  return {
    undated,
    setAside,
    isNewer: (version, than) => {
      const by = shown.get(version);
      return (
        by &&
        ((than.act !== undefined && by.after.has(than.act)) ||
          (!than.discounted && isAfter(by.at, than.instant)))
      );
    },
    firstGivenAfter: (version, withdrawal) => {
      const { day, acts = [] } = firsts.get(withdrawal) ?? {};
      const actsDiscounted = acts.filter((act) => discounted.has(act));
      return all
        .filter(({ revision }) => revision.version === version)
        .flatMap((each) => livePullsOf(each, answers, created))
        .filter(
          ({ act, instant, isOfItsDocument }) =>
            (day !== undefined && isAfter(instant, day)) ||
            (!isOfItsDocument &&
              followed([act], discounted.has(act) ? acts : actsDiscounted)
                .length > 0),
        )
        .map(({ started }) => started)
        .sort()
        .at(0);
    },
  };
}

/**
 * The live pulls that gave a sighting, each with the time it shows its source to have given the state at, none where a
 * ClockDiscounted discounts it: when its document says it was made, at the earliest that can mean, else what the source or
 * the pull says of when it answered. What rests on the day a file was brought in, or on no act that started, shows none.
 */
function livePullsOf(
  each: Sighting,
  answers: Withdrawals["answers"],
  created: Withdrawals["created"],
): {
  readonly act: string;
  readonly started: string;
  readonly instant: string | null;
  readonly isOfItsDocument: boolean;
}[] {
  const isOfItsDocument = each.basis === BASIS["document-created"];
  const pulls = (answers.get(each) ?? []).filter(({ live }) => live);
  const given: readonly Answer[] =
    each.basis === BASIS["source-changed"]
      ? pulls
      : isDayBroughtIn(each)
        ? []
        : pulls
            .filter(({ act }) => act === each.act)
            .map((pull) => ({
              ...pull,
              instant: each.discounted
                ? null
                : isOfItsDocument
                  ? greatest(
                      spansOfDate(each, created).map(
                        ({ instants: [first] }) => first,
                      ),
                    )
                  : each.instant,
            }));
  return given.flatMap(({ act, started, instant }) =>
    started === null ? [] : [{ act, started, instant, isOfItsDocument }],
  );
}

/** Whether a document gave it: a person's own entry has none. */
const isInDocument = ({ documents }: Pick<Sighting, "documents">): boolean =>
  documents.length > 0;

const isEntry = ({ basis }: Pick<Revision, "basis">): boolean =>
  basis === BASIS["entry-session-started"];

/** Whether a sighting gives the state another gave, in a document of the same day, or with the same source change time. */
const givesAgain = (one: Sighting, other: Sighting): boolean =>
  one.revision.version === other.revision.version &&
  (one.changed !== null || other.changed !== null
    ? one.changed === other.changed
    : isDocumentsDate(one) &&
      isDocumentsDate(other) &&
      one.observed?.slice(0, 10) === other.observed?.slice(0, 10));

/** Whether an instant, where there is one, is later than the other. */
const isAfter = (one: string | null, other: string): boolean =>
  one !== null && one > other;

/** Whether the person entered one of the revisions after they judged. */
const enteredSince = (
  revisions: readonly Pick<Revision, "basis" | "instant">[],
  judged: string,
): boolean =>
  revisions.some((each) => isEntry(each) && isAfter(each.instant, judged));

/** The latest source change time of what gave a state, or where none has one, the latest time it was observed at. */
const changedOrSeen = (
  of: readonly { readonly changed: string | null; instant: string | null }[],
): string =>
  greatest(of.map(({ changed }) => changed)) ??
  greatest(of.map(({ instant }) => instant)) ??
  NONE;

/**
 * When the states a version was placed before are known to have been so, the latest of them: each one's latest source
 * change time the pod held when it was judged, or where it held none, the latest time it was observed at. What the person
 * entered of it is dated by their entry.
 */
function stopOf(all: readonly Sighting[], by: readonly Before[]): string {
  const revisions = new Map(
    all.map(({ revision }) => [revision.iri, revision]),
  );
  const states = group(
    by.flatMap(({ later, judged }) => {
      const revision = revisions.get(later);
      return revision === undefined ? [] : [{ revision, judged }];
    }),
    ({ revision }) => revision.version ?? "",
  );
  const stops = [...states].map(([version, placing]) => {
    const judged = greatest(placing.map((each) => each.judged)) ?? NONE;
    const held = all.filter(
      ({ revision, started }) =>
        revision.version === version && started !== null && started < judged,
    );
    return changedOrSeen(
      [...placing.map(({ revision }) => revision), ...held].map(
        ({ basis, changed, instant }) => ({
          changed: isEntry({ basis }) ? instant : changed,
          instant,
        }),
      ),
    );
  });
  return greatest(stops) ?? NONE;
}

/** The statuses of an active state: FHIR R4's active, and its kinds for a condition. */
const ACTIVE: readonly string[] = ["active", "recurrence", "relapse"];

/**
 * What the dates of the documents say of a Before put into the pod after it was said:
 * - `holds`: the person's word stands;
 * - `given-since`: the source gave the state placed first again after the day they spoke;
 * - `said-again`: no one can tell whether it did, and the person has said of the two states again in this pod, on a later day;
 * - `shows-active`: no one can tell, and that state is the active one of the two, which is shown;
 * - `in-doubt`: no one can tell, and the person's word stands.
 */
type ReadOfDates =
  "holds" | "given-since" | "said-again" | "shows-active" | "in-doubt";

/** Whether such a Before orders nothing. */
const isEnded = (read: ReadOfDates): boolean =>
  read !== "holds" && read !== "in-doubt";

/** Whether a sighting has no day, for what was said at `said`: an import's start, or the day a file was received after it. */
const hasNoDay = (
  { changed, basis, instant }: Sighting,
  said: string,
): boolean =>
  changed === null &&
  (basis === BASIS["import-started"] ||
    (basis === BASIS.received && instant > said));

/**
 * Reads a Before put into the pod after it was said (D1a) by the dates of what gives its two states (the vocabulary's
 * queries/derivations/befores-put-in-later.rq), among the sightings of the record of each. An import's start is no day,
 * nor is the day a file was received where that is after the person spoke.
 */
function readOfDates(
  before: Before,
  first: readonly Sighting[],
  other: readonly Sighting[],
  judgments: readonly Before[],
  versionOf: (iri: string) => string | null,
  active: ReadonlySet<string>,
): ReadOfDates {
  const { judged } = before;
  const placed = versionOf(before.earlier);
  const beside = versionOf(before.later);
  if (placed === null || beside === null || placed === beside) return "holds";
  const given = first.filter(
    (each) => each.revision.version === placed && isInDocument(each),
  );
  const isUndated = (each: Sighting) => hasNoDay(each, judged);
  const arrivals = (of: readonly Sighting[]) =>
    new Set(
      of.flatMap(({ documents, act }) =>
        documents.map((document) => `${document} ${act ?? ""}`),
      ),
    ).size;
  const days = [
    ...new Set(
      given
        .filter((each) => !isUndated(each))
        .map(({ changed, instant }) => changed ?? instant),
    ),
  ];
  const undated = arrivals(given.filter(isUndated));
  // Given again since, and not for the first time: they had not spoken of a state its source had not given yet.
  if (
    judged !== NONE &&
    given.some(({ changed }) => isAfter(changed, judged)) &&
    (undated > 0 || days.some((day) => day <= judged))
  )
    return "given-since";
  const lastBeside = greatest(
    other
      .filter(({ revision }) => revision.version === beside)
      .map((each) =>
        each.changed === null && isDayBroughtIn(each)
          ? null
          : (each.changed ?? each.instant),
      ),
  );
  // On a known day, a change later than the other state and than another that gave this one may be one they had seen, or
  // one that came in after they spoke.
  const changedAgain = greatest(given.map(({ changed }) => changed));
  const isInDoubt =
    (undated > 0 || isAfter(greatest(days), lastBeside ?? NONE)) &&
    ((undated > 0 && arrivals(given) > 1) ||
      (judged === NONE
        ? days.length > 1
        : isAfter(greatest(days), judged) ||
          (changedAgain !== null &&
            isAfter(changedAgain, lastBeside ?? NONE) &&
            days.some((day) => day < changedAgain))));
  // Two put in that order the states both ways: which was meant no one can tell, whatever the dates.
  const isContradicted = judgments.some(
    (each) =>
      each.putIn &&
      versionOf(each.earlier) === beside &&
      versionOf(each.later) === placed,
  );
  if (!isInDoubt && !isContradicted) return "holds";
  const states = [placed, beside];
  if (
    judgments.some(
      (each) =>
        each.judged > judged &&
        !each.putIn &&
        each.judgment !== before.judgment &&
        [each.earlier, each.later]
          .map(versionOf)
          .every((version) => version !== null && states.includes(version)) &&
        versionOf(each.earlier) !== versionOf(each.later),
    )
  )
    return "said-again";
  return active.has(placed) && !active.has(beside)
    ? "shows-active"
    : "in-doubt";
}

/** Whether a Before between two records orders the states they are in now, by the ladder of each. */
function orders(
  before: BeforeBetweenRecords,
  first: Ladder,
  other: Ladder,
  befores: readonly BeforeBetweenRecords[],
  active: ReadonlySet<string>,
): boolean {
  const versionIn = ({ all }: Ladder, iri: string) =>
    all.find(({ revision }) => revision.iri === iri)?.revision.version ?? null;
  const state = versionIn(first, before.earlier);
  if (state === null || first.pick?.version !== state) return false;
  const named = versionIn(other, before.later);
  const now = other.pick?.version;
  if (
    now !== named &&
    (other.isWrong(named) ||
      befores.some(
        (each) =>
          each.record === before.laterRecord &&
          each.laterRecord === before.record &&
          versionIn(other, each.earlier) === now &&
          versionIn(first, each.later) === state,
      ))
  )
    return false;
  const given = first.all.filter(({ revision }) => revision.version === state);
  if (
    enteredSince(
      given.map(({ revision }) => revision),
      before.judged,
    )
  )
    return false;
  if (before.putIn) {
    const versions = new Map(
      [...first.all, ...other.all].map(({ revision }) => [
        revision.iri,
        revision.version,
      ]),
    );
    return !isEnded(
      readOfDates(
        before,
        first.all,
        other.all,
        befores,
        (iri) => versions.get(iri) ?? null,
        active,
      ),
    );
  }
  const known = stopOf(first.all, [{ ...before, later: before.earlier }]);
  const stop = stopOf(other.all, [before]);
  const since = stop > known ? stop : known;
  return !given.some(
    (each) => isInDocument(each) && isAfter(each.changed, since),
  );
}

/**
 * Of each version a Before takes a revision of out, what a document must say it changed since to say something new of
 * the state: the latest the pod held for the revisions taken out when the last such Before was made, and what the person
 * had entered of it, and no earlier than when the state it was placed before was so.
 */
function placedStates(
  all: readonly Sighting[],
  takingOut: readonly Before[],
): ReadonlyMap<string, string> {
  if (takingOut.length === 0) return new Map();
  const states = group(
    all.filter(({ revision }) => revision.version !== null),
    ({ revision }) => revision.version ?? "",
  );
  return new Map(
    [...states].flatMap(([version, of]) => {
      const revisions = new Set(of.map(({ revision }) => revision.iri));
      const by = takingOut.filter(({ earlier }) => revisions.has(earlier));
      if (by.length === 0) return [];
      const known = stopOf(
        all,
        by.map((each) => ({ ...each, later: each.earlier })),
      );
      const stop = stopOf(all, by);
      return [[version, stop > known ? stop : known] as const];
    }),
  );
}

/** Whether both are ranked by a date their source gave, and not by one instant. */
const areTwoSourcesDates = (one: Ranked, other: Ranked): boolean =>
  isSourcesDate(one) &&
  isSourcesDate(other) &&
  one.instant !== null &&
  other.instant !== null &&
  one.instant !== other.instant;

const CREATED = /^(.*?)(Z|[+-]\d\d:\d\d)?$/;

/** The first and the last clock time of a creation time that states a year, a month or a day; undefined for a time. */
function periodOf({ value, datatype }: Created): [string, string] | undefined {
  const clock = CREATED.exec(value)?.[1] ?? value;
  switch (datatype.slice(datatype.indexOf("#") + 1)) {
    case "gYear":
      return [`${clock}-01-01T00:00:00`, `${clock}-12-31T23:59:59`];
    case "gYearMonth": {
      const [year, month] = clock.split("-").map(Number) as [number, number];
      const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return [`${clock}-01T00:00:00`, `${clock}-${days}T23:59:59`];
    }
    case "date":
      return [`${clock}T00:00:00`, `${clock}T23:59:59`];
    default:
      return undefined;
  }
}

/** What the date a sighting is ranked by can mean, one span for each document that gives it (C5). */
function spansOfDate(
  { basis, instant, documents }: Sighting,
  created: ReadonlyMap<string, Created>,
): Span[] {
  if (basis !== BASIS["document-created"])
    return [{ instants: [instant, instant] }];
  return documents.flatMap((document): Span[] => {
    const made = created.get(document);
    if (made === undefined) return [];
    const [, clock = "", zone] = CREATED.exec(made.value) ?? [];
    const period = periodOf(made);
    if (period === undefined && zone !== undefined)
      return [{ instants: [instant, instant] }];
    const clocks = period ?? ([clock, clock] as const);
    const first = instantKey(`${clocks[0]}${zone ?? "+14:00"}`, DATE_TIME);
    const last = instantKey(`${clocks[1]}${zone ?? "-12:00"}`, DATE_TIME);
    return first === null || last === null
      ? []
      : [
          {
            ...(zone === undefined ? { clocks } : {}),
            instants: [first, last],
          },
        ];
  });
}

/** Whether two dates can mean one time: two that both lack a zone are taken to be in one, whichever it is. */
function canBeOneTime(one: Span, other: Span): boolean {
  const [[first, last], [otherFirst, otherLast]] =
    one.clocks !== undefined && other.clocks !== undefined
      ? [one.clocks, other.clocks]
      : [one.instants, other.instants];
  return first <= otherLast && otherFirst <= last;
}

/** The time an arrival that repeats a state is taken to have given it at, the first there is (C1), with its basis. */
function seenAt(
  document: DocumentTimes | undefined,
  by: Import,
  changed: readonly [text: string, instant: string] | null,
): readonly [ObservedAsOfBasis, string | null, string] {
  const stated = (basis: ObservedAsOfBasis) =>
    document?.times.find(([each]) => each === basis);
  const again: DocumentTimes["times"][number] | undefined =
    by.again === null || by.againInstant === null
      ? undefined
      : ["retrieved", by.again, by.againInstant];
  return (
    stated("document-created") ??
    (changed === null
      ? undefined
      : (["source-changed", ...changed] as const)) ??
    stated("answered") ??
    stated("gathered") ??
    again ??
    stated("retrieved") ??
    stated("received") ?? [
      "import-started",
      by.started,
      by.startedInstant ?? NONE,
    ]
  );
}

/**
 * The ladder's third and fourth step over sightings: those at the latest source change time of `among` and those with
 * none, less those that give way to a better kind of date in it.
 */
export function datedBest(
  sightings: readonly Sighting[],
  among: readonly Sighting[] = sightings,
): Sighting[] {
  const latest = greatest(among.map(({ changed }) => changed));
  const atLatest = ({ changed }: Sighting) =>
    changed === null || changed === latest;
  const others = among.filter(atLatest);
  const sources = others.some(isSourcesDate);
  const timed = others.some(
    (each) => !each.discounted && !isDayBroughtIn(each),
  );
  return sightings
    .filter(atLatest)
    .filter(
      (each) =>
        !(timed && isDayBroughtIn(each)) &&
        !(
          sources &&
          each.discounted &&
          each.basis !== BASIS["entry-session-started"]
        ),
    );
}

/** The one whose key comes first, its parts compared in order as full names. */
export function leastOf<T>(
  all: readonly T[],
  key: (each: T) => readonly string[],
): T | undefined {
  let first: { each: T; key: readonly string[] } | undefined;
  for (const each of all) {
    const now = key(each).map(long);
    const least = first?.key;
    const at = now.findIndex((part, n) => part !== least?.[n]);
    if (least === undefined || (at >= 0 && now[at]! < least[at]!))
      first = { each, key: now };
  }
  return first?.each;
}

/** What a thing's sightings left rank it by: the greatest time none discounts, with its basis. */
export function rankedBy(sightings: readonly Sighting[]): Ranked {
  const counted = sightings.filter(({ discounted }) => !discounted);
  const instant =
    counted.length === 0
      ? null
      : (greatest(counted.map((each) => each.instant)) ?? NONE);
  const at =
    instant === null
      ? sightings
      : counted.filter((each) => each.instant === instant);
  return {
    observed: instant === null ? null : least(at.map((each) => each.observed)),
    instant,
    basis: least(at.map(({ basis }) => basis)),
  };
}

/** Of what is ranked, those last seen, and those whose every time is discounted. */
export function lastSeen<T extends Pick<Ranked, "instant">>(
  ranked: readonly T[],
): T[] {
  const latest = greatest(ranked.map(({ instant }) => instant));
  return ranked.filter(({ instant }) => instant === null || instant === latest);
}

/** The greatest of the values that are not null, in text order; null when none is. */
function greatest(values: readonly (string | null)[]): string | null {
  return values.reduce(
    (most, value) =>
      value !== null && (most === null || value > most) ? value : most,
    null,
  );
}

function least(values: readonly (string | null)[]): string | null {
  return values.reduce(
    (most, value) =>
      value !== null && (most === null || value < most) ? value : most,
    null,
  );
}

interface Ladder {
  readonly pick: Candidate | undefined;
  /** Whether it was done, and plans of it by the same source were set aside (`plansBeside`). */
  readonly namesPlan: boolean;
  /** Every sighting of the record's states. */
  readonly all: readonly Sighting[];
  /** Whether the person said that the state is wrong. */
  readonly isWrong: (version: string | null) => boolean;
  /** Where its current state is a withdrawal known from undated files, the other versions no live pull gave after it. */
  readonly notGivenSinceWithdrawn: () => readonly string[];
  readonly cycles: readonly string[];
  readonly candidates: readonly Candidate[];
  /** The sightings the candidates are ranked by. */
  readonly left: readonly Sighting[];
  /** The documents whose creation time tells whether the sources' dates settled the pick. */
  readonly dated: readonly string[];
  /** The revisions no date settled the pick against, and how it was decided (C5): worked out for the review alone. */
  readonly unsettled: (created: ReadonlyMap<string, Created>) => {
    readonly how?: "observed-later" | "no-basis";
    readonly over: readonly string[];
  };
}

/** Each revision's values of a query of `revision` and `value`. */
function valuesOf(rows: readonly DatabaseRow[]): Map<string, string[]> {
  return new Map(
    [...group(rows, (row) => String(row["revision"]))].map(([revision, of]) => [
      revision,
      of.map((row) => String(row["value"])),
    ]),
  );
}

/** What is given by its key, in the order given. */
export function group<T>(
  all: readonly T[],
  key: (each: T) => string,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const each of all) {
    const list = grouped.get(key(each));
    if (list === undefined) grouped.set(key(each), [each]);
    else list.push(each);
  }
  return grouped;
}
