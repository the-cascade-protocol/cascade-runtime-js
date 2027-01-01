import type { Database } from "@cascade-runtime/runtime";
import {
  ASSERTED,
  type KnownWhenStopped,
  type Medicine,
  saidWhen,
} from "./in-use.js";
import { ListedUses } from "./listed-uses.js";
import { STOPPED_TAKING, TAKING, TAKING_VERDICTS } from "./taking-answers.js";
import { long } from "./terms.js";

// What a source says again of the use of a medicine, and what a person who answered whether they take it knew of it (the
// vocabulary's runtime/currency.feature, C6h), as queries/derivations/uses-given-again.rq, reports-that-say-the-same.rq,
// answers-on-uses-given-again.rq and marks-that-a-repeat-leaves.rq say it. Read only where a person answered.

/** The codes by which two medicines are one. */
const CODES = "'cascade:rxNormCode', 'cascade:ndcCode'";

/** One state a record was given in. */
interface State {
  readonly version: string;
  readonly isCurrent: boolean;
  /** When it was last so for its source, and when it was brought in, as instants. */
  readonly seen: string | null;
  readonly brought: string | null;
  readonly documents: ReadonlySet<string>;
  /** When its source said it, where known. */
  readonly saidOn: Medicine["saidOn"];
}

/** A medicine by its current version. */
interface Use {
  readonly record: string;
  readonly entry: string;
  readonly version: string;
  readonly codes: ReadonlySet<string>;
  /** Whether it is a prescription that states no day it was written: nothing tells another from a new one. */
  readonly isUndated: boolean;
  /** Whether it is a report that it is taken that gives no start: nothing tells a use begun again from a repeat. */
  readonly givesNoStart: boolean;
  /** Whether it says that the medicine is not taken, or that it was stopped, or is in use. */
  readonly isNotTaken: boolean;
  readonly isStopped: boolean;
  readonly isInUse: boolean;
}

/** A person's answer to whether they take a medicine. */
export interface Answer {
  readonly judgment: string;
  readonly verdict: string;
  /** The instant it was given, or nothing. */
  readonly at: string;
  readonly named: ReadonlySet<string>;
  /** The documents it was shown from. */
  readonly documents: ReadonlySet<string>;
}

export class RepeatedUses {
  readonly #uses;
  readonly #mates;
  readonly #medicines;
  readonly #states;
  readonly #answersOver;

  constructor(db: Database) {
    this.#uses = new ListedUses(db);
    // The medicines of the entries of those named, and those with a code of one of them.
    this.#mates = db.prepare(
      `SELECT mate.record FROM json_each(?) wanted
       CROSS JOIN entry_member member ON member.record = wanted.value
       CROSS JOIN entry_member mate INDEXED BY entry_member_entry ON mate.entry = member.entry
       CROSS JOIN medication ON medication.record = mate.record
       UNION
       SELECT said.record FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current said INDEXED BY current_version ON said.version = same.subject
       CROSS JOIN medication ON medication.record = said.record`,
    );
    this.#medicines = db.prepare(
      `SELECT current.record, current.version, member.entry, member.in_use,
              (SELECT json_group_array(code.predicate || ' ' || code.object) FROM other code INDEXED BY other_subject
               WHERE code.subject = current.version AND code.predicate IN (${CODES})) AS codes,
              EXISTS (SELECT 1 FROM other said INDEXED BY other_subject WHERE said.subject = current.version
                        AND (said.predicate = 'cascade:medicationRequestIntent'
                             OR (said.predicate = 'cascade:prescribedOrReported' AND said.object = 'prescribed'))) AS request,
              EXISTS (SELECT 1 FROM other said INDEXED BY other_subject
                      WHERE said.subject = current.version AND said.predicate = 'cascade:prescriptionWrittenDate') AS written,
              EXISTS (SELECT 1 FROM other said INDEXED BY other_subject
                      WHERE said.subject = current.version AND said.predicate = 'cascade:medicationUseStartDate') AS started,
              medication.lifecycle
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN entry_member member ON member.record = current.record
       CROSS JOIN medication ON medication.record = current.record`,
    );
    this.#states = db.prepare(
      `SELECT revision.record, revision.version, revision.observed_as_of AS observed, revision.observed_as_of_basis AS basis,
              revision.observed_as_of_instant AS seen, revision.generated_at_instant AS brought,
              revision.iri = current.revision AS is_current,
              (SELECT json_group_array(given.document) FROM revision_document given WHERE given.revision = revision.iri) AS documents,
              asserted.object AS asserted, asserted.datatype
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN revision INDEXED BY revision_record ON revision.record = current.record
       LEFT JOIN other asserted INDEXED BY other_subject
         ON asserted.subject = revision.version AND asserted.predicate = '${ASSERTED}'
       WHERE revision.version IS NOT NULL`,
    );
    this.#answersOver = db.prepare(
      `SELECT DISTINCT judgment.iri, judgment.verdict, coalesce(judgment.generated_at_instant, '') AS at,
              (SELECT json_group_array(each.member) FROM judgment_member each WHERE each.judgment = judgment.iri) AS named,
              (SELECT json_group_array(shown.source) FROM judgment_derived_from shown WHERE shown.judgment = judgment.iri) AS documents
       FROM json_each(?) wanted
       CROSS JOIN judgment_member answered ON answered.member = wanted.value
       CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
       WHERE judgment.verdict IN (${TAKING_VERDICTS.map((each) => `'${each}'`).join(", ")}) AND judgment.generated_at IS NOT NULL`,
    );
  }

  /** What is known of the records, and of every other of their entries or codes. */
  around(records: readonly string[]): KnownUses {
    const wanted = JSON.stringify(records);
    const all = this.#mates
      .all(wanted, wanted)
      .map((row) => String(row["record"]));
    const uses = this.#medicines.all(JSON.stringify(all)).map((row): Use => {
      const isRequest = Number(row["request"]) === 1;
      return {
        record: String(row["record"]),
        entry: String(row["entry"]),
        version: String(row["version"]),
        codes: new Set(JSON.parse(String(row["codes"])) as string[]),
        isUndated: isRequest && Number(row["written"]) === 0,
        givesNoStart:
          !isRequest &&
          row["lifecycle"] === "cascade:MedicationActive" &&
          Number(row["started"]) === 0,
        isNotTaken: row["lifecycle"] === "cascade:MedicationNotTaken",
        isStopped: row["lifecycle"] === "cascade:MedicationStopped",
        isInUse: Number(row["in_use"]) === 1,
      };
    });
    const states = new Map<string, State[]>();
    for (const row of this.#states.all(JSON.stringify(all))) {
      const record = String(row["record"]);
      const of = states.get(record) ?? [];
      states.set(record, of);
      of.push({
        version: String(row["version"]),
        isCurrent: Number(row["is_current"]) === 1,
        seen: row["seen"] as string | null,
        brought: row["brought"] as string | null,
        documents: new Set(JSON.parse(String(row["documents"])) as string[]),
        saidOn: saidWhen(
          row["asserted"] == null
            ? undefined
            : {
                date: String(row["asserted"]),
                datatype: String(row["datatype"]),
              },
          row["observed"],
          row["basis"],
        ).saidOn,
      });
    }
    return new KnownUses(
      uses,
      states,
      this.#uses.sourcesOf(all),
      this.#uses.contentsOf([
        ...new Set(
          [...states.values()].flatMap((of) =>
            of.map(({ version }) => version),
          ),
        ),
      ]),
    );
  }

  /** Every person's answer that names one of the records, the newest first. */
  answersOver(records: readonly string[]): readonly Answer[] {
    return this.#answersOver
      .all(JSON.stringify(records))
      .map((row) => ({
        judgment: String(row["iri"]),
        verdict: String(row["verdict"]),
        at: String(row["at"]),
        named: new Set(JSON.parse(String(row["named"])) as string[]),
        documents: new Set(JSON.parse(String(row["documents"])) as string[]),
      }))
      .sort((a, b) =>
        a.at === b.at
          ? long(a.judgment) < long(b.judgment)
            ? 1
            : -1
          : a.at < b.at
            ? 1
            : -1,
      );
  }

  /**
   * What the person knew of each record in use when they answered that they stopped taking it, where that is the newest answer
   * over its entry: a word that only a repeat of it would put behind it then stays (`cascade:stillAgainst`). `beside` is a list
   * that says it is not taken, which may be of another entry: the answer and what was known may then be of any entry with a
   * code of the one in use, and else of its own alone.
   */
  knownWhenStopped(
    records: readonly string[],
    beside: "a list" | "its entry",
  ): KnownWhenStopped {
    const around = this.around(records);
    const over = this.answersOver(around.records());
    if (!over.some(({ verdict }) => verdict === STOPPED_TAKING))
      return () => [];
    return (record) => around.knownWhenStopped(record, over, beside);
  }
}

/** The states that were known, but for those of which a later one was. */
const lastOf = (known: readonly State[]): readonly State[] =>
  known.filter(
    ({ seen }) =>
      seen === null || !known.some((each) => (each.seen ?? "") > seen),
  );

/** The medicines around some records, their states and what those say. */
export class KnownUses {
  readonly #uses: ReadonlyMap<string, Use>;

  constructor(
    uses: readonly Use[],
    readonly states: ReadonlyMap<string, readonly State[]>,
    readonly sources: ReadonlyMap<string, string>,
    readonly contents: ReadonlyMap<string, string>,
  ) {
    this.#uses = new Map(uses.map((use) => [use.record, use]));
  }

  records(): string[] {
    return [...this.#uses.keys()];
  }

  /** The others whose current version the record's says the same as, listed by one source, in its entry or by a code. */
  #repeated(use: Use): Use[] {
    return [...this.#uses.values()].filter(
      (other) =>
        other !== use &&
        (other.entry === use.entry || sharesCode(other, use)) &&
        this.sources.get(other.record) === this.sources.get(use.record) &&
        this.contents.get(other.version) === this.contents.get(use.version),
    );
  }

  /**
   * The record, and each that says the same under another name (`cascade:saysSameUseAs`): of its entry, of its question, or,
   * of a list that says it is not taken, of any with its code.
   */
  withTheSame(record: string, question: ReadonlySet<string>): string[] {
    const use = this.#uses.get(record);
    return use === undefined || use.isUndated || use.givesNoStart
      ? [record]
      : [
          record,
          ...this.#repeated(use)
            .filter(
              (other) =>
                question.has(other.record) ||
                other.entry === use.entry ||
                use.isNotTaken,
            )
            .map((other) => other.record),
        ];
  }

  /** Whether its source now says again the last of the states that were known (`cascade:repeatsUseOf`). */
  #saysAgain(record: string, isKnown: (state: State) => boolean): boolean {
    const use = this.#uses.get(record);
    if (use === undefined || use.givesNoStart) return false;
    const now = this.contents.get(use.version);
    return lastOf((this.states.get(record) ?? []).filter(isKnown)).some(
      ({ version }) => this.contents.get(version) === now,
    );
  }

  /** Whether the record is as the answer was shown it (N16). */
  isAsShown(record: string, { documents }: Answer): boolean {
    return (this.states.get(record) ?? []).every(
      (state) =>
        !state.isCurrent ||
        [...state.documents].every((each) => documents.has(each)),
    );
  }

  /** Whether the record says again what the answer was shown of it (`cascade:answersRepeatOf`). */
  isShownAgain(record: string, { documents }: Answer): boolean {
    return this.#saysAgain(record, isFrom(documents));
  }

  /** Whether what the record says was in the pod when the answer was given. */
  wasKnown(record: string, { at }: Answer): boolean {
    return (
      (this.states.get(record) ?? []).some(
        (state) => state.isCurrent && isBroughtBy(at)(state),
      ) || this.#saysAgain(record, isBroughtBy(at))
    );
  }

  /** Whether the record says what the person did: that it was stopped or is not taken, or that it is in use. */
  agreesWith(record: string, { verdict }: Answer): boolean {
    const use = this.#uses.get(record);
    return (
      use !== undefined &&
      ((verdict === STOPPED_TAKING && (use.isStopped || use.isNotTaken)) ||
        (verdict === TAKING && use.isInUse))
    );
  }

  /** See `RepeatedUses.knownWhenStopped`: of one record, by every answer around it, the newest first. */
  knownWhenStopped(
    record: string,
    answers: readonly Answer[],
    beside: "a list" | "its entry",
  ): readonly Medicine["saidOn"][] {
    const use = this.#uses.get(record);
    if (use === undefined) return [];
    const names = (answer: Answer, reaches: (each: Use) => boolean) =>
      [...answer.named].some((each) => {
        const named = this.#uses.get(each);
        return named !== undefined && reaches(named);
      });
    const isOfEntry = (each: Use) => each.entry === use.entry;
    const reaches = (each: Use) =>
      isOfEntry(each) || (beside === "a list" && sharesCode(each, use));
    const newest = answers.findIndex((answer) => names(answer, isOfEntry));
    const now = this.contents.get(use.version);
    const known = [use, ...this.#repeated(use)].filter(
      (each) => beside === "a list" || isOfEntry(each),
    );
    return (newest === -1 ? answers : answers.slice(0, newest + 1))
      .filter(
        (answer) => answer.verdict === STOPPED_TAKING && names(answer, reaches),
      )
      .flatMap((answer) =>
        known.flatMap((each) =>
          lastOf(
            (this.states.get(each.record) ?? []).filter(
              answer.named.has(each.record)
                ? isFrom(answer.documents)
                : isBroughtBy(answer.at),
            ),
          )
            .filter(({ version }) => this.contents.get(version) === now)
            .map(({ saidOn }) => saidOn),
        ),
      );
  }
}

const sharesCode = (one: Use, other: Use): boolean =>
  [...one.codes].some((code) => other.codes.has(code));

const isFrom =
  (documents: ReadonlySet<string>) =>
  (state: State): boolean =>
    [...state.documents].some((each) => documents.has(each));

const isBroughtBy =
  (at: string) =>
  ({ brought }: State): boolean =>
    brought !== null && at !== "" && brought <= at;
