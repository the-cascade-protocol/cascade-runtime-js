import type { Database } from "@cascade-runtime/runtime";
import type { DatedAs } from "./prescriptions.js";
import { dayOf } from "./prescriptions.js";
import {
  ASSERTED,
  type KnownWhenStopped,
  type Medicine,
  givenWhen,
} from "./in-use.js";
import { CurrentRevisions, PUT_IN, type Sighting } from "./current.js";
import { ListedUses } from "./listed-uses.js";
import { ReportDays } from "./report-days.js";
import {
  newestFirst,
  STOPPED_TAKING,
  TAKING,
  TAKING_VERDICTS,
} from "./taking-answers.js";
import type { Question } from "./taking-questions.js";

// Which medicines a person's answer, whether they take them, stands for: those their sources have only said the same of since
// (the vocabulary's runtime/currency.feature, C6h), as queries/derivations/uses-given-again.rq,
// news-of-a-medication.rq, answers-on-the-use-of-records.rq, answers-on-uses-given-again.rq and marks-that-a-repeat-leaves.rq
// say it. Everything a source says anew is news: a wrong guess could hide a medicine that is taken. What is an exact repeat is
// said once, by `KnownUses.#bringsNews`. Read only where a person answered.

/** The codes by which two medicines are one. */
const CODES = "'cascade:rxNormCode', 'cascade:ndcCode'";

/** One revision of a record. */
interface State {
  readonly version: string;
  readonly isCurrent: boolean;
  /** When its source gave it, as an instant, or nothing. */
  readonly seen: string;
  readonly documents: readonly string[];
  /** As the documents that wrote it gave it. */
  readonly given: Pick<Sighting, "documents" | "observed" | "basis">;
  /** The day it was asserted, and the stop it gives, as it states them. */
  readonly asserted: DatedAs | undefined;
  readonly stop: DatedAs | undefined;
}

/** A state that an answer was shown, of a medicine it names. */
interface Shown {
  readonly of: Use;
  readonly state: State;
  readonly isLast: boolean;
}

/** A medicine by its current version. */
interface Use {
  readonly record: string;
  readonly entry: string;
  readonly version: string;
  readonly codes: ReadonlySet<string>;
  /** When it began: the day a prescription was written, the start a report gives. */
  readonly begins: DatedAs | undefined;
  /** Whether it is a report that it is still taken, which speaks of the day it was said. */
  readonly isReportedActive: boolean;
  /** Whether it says that the medicine was stopped or is not taken, or that it is in use. */
  readonly isOver: boolean;
  readonly isInUse: boolean;
  /** Whether it is a report that gives an end and no status (`cascade:mayRunDuring`). */
  readonly isCourse: boolean;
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
  /**
   * Of one put into the pod after it was said (D1a), the records it may stand for, and it stands for no repeat: nothing says what
   * its person had seen. Those the pod holds in one state alone, of a day no later (`CurrentRevisions.ofOneState`), where no
   * answer of a day no one knows says another thing of the entry. None for any other.
   */
  readonly seenByThen?: ReadonlySet<string>;
}

export class RepeatedUses {
  readonly #uses;
  readonly #mates;
  readonly #medicines;
  readonly #states;
  readonly #current;
  readonly #days;
  readonly #answersOver;
  readonly #undated;
  readonly #anyStopped;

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
      `SELECT current.record, current.version, member.entry, member.in_use, member.runs,
              (SELECT json_group_array(code.predicate || ' ' || code.object) FROM other code INDEXED BY other_subject
               WHERE code.subject = current.version AND code.predicate IN (${CODES})) AS codes,
              EXISTS (SELECT 1 FROM other said INDEXED BY other_subject WHERE said.subject = current.version
                        AND (said.predicate = 'cascade:medicationRequestIntent'
                             OR (said.predicate = 'cascade:prescribedOrReported' AND said.object = 'prescribed'))) AS request,
              (SELECT json_array(said.object, said.datatype) FROM other said INDEXED BY other_subject
               WHERE said.subject = current.version AND said.predicate = 'cascade:prescriptionWrittenDate' LIMIT 1) AS written,
              (SELECT json_array(said.object, said.datatype) FROM other said INDEXED BY other_subject
               WHERE said.subject = current.version AND said.predicate = 'cascade:medicationUseStartDate' LIMIT 1) AS started,
              medication.lifecycle
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN entry_member member ON member.record = current.record
       CROSS JOIN medication ON medication.record = current.record`,
    );
    this.#states = db.prepare(
      `SELECT revision.record, revision.version, revision.observed_as_of AS observed, revision.observed_as_of_basis AS basis,
              coalesce(revision.observed_as_of_instant, '') AS seen,
              revision.iri = current.revision AS is_current,
              (SELECT json_group_array(given.document) FROM revision_document given WHERE given.revision = revision.iri) AS documents,
              json_array(asserted.object, asserted.datatype) AS asserted,
              (SELECT json_array(stop.object, stop.datatype) FROM other stop INDEXED BY other_subject
               WHERE stop.subject = revision.version AND stop.predicate = 'cascade:medicationUseEndDate' LIMIT 1) AS stop
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN revision INDEXED BY revision_record ON revision.record = current.record
       LEFT JOIN other asserted INDEXED BY other_subject
         ON asserted.subject = revision.version AND asserted.predicate = '${ASSERTED}'
       WHERE revision.version IS NOT NULL`,
    );
    this.#current = new CurrentRevisions(db);
    this.#days = new ReportDays(db);
    this.#answersOver = db.prepare(
      `SELECT DISTINCT judgment.iri, judgment.verdict, coalesce(judgment.generated_at_instant, '') AS at, ${PUT_IN} AS put_in,
              (SELECT json_group_array(each.member) FROM judgment_member each WHERE each.judgment = judgment.iri) AS named,
              (SELECT json_group_array(shown.source) FROM judgment_derived_from shown WHERE shown.judgment = judgment.iri) AS documents
       FROM json_each(?) wanted
       CROSS JOIN judgment_member answered ON answered.member = wanted.value
       CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
       WHERE judgment.verdict IN (${TAKING_VERDICTS.map((each) => `'${each}'`).join(", ")}) AND judgment.generated_at IS NOT NULL`,
    );
    this.#anyStopped = db.prepare(
      `SELECT 1 FROM judgment WHERE verdict = '${STOPPED_TAKING}' LIMIT 1`,
    );
    this.#undated = db.prepare(
      `SELECT member.record, judgment.verdict FROM json_each(?) wanted
       CROSS JOIN entry_member member ON member.record = wanted.value
       CROSS JOIN entry_member mate INDEXED BY entry_member_entry ON mate.entry = member.entry
       CROSS JOIN judgment_member answered ON answered.member = mate.record
       CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
       WHERE judgment.verdict IN (${TAKING_VERDICTS.map((each) => `'${each}'`).join(", ")}) AND judgment.generated_at IS NULL`,
    );
  }

  /** What is known of the records, of every other of their entries or codes, and of every other of those. */
  around(records: readonly string[]): KnownUses {
    const all = this.#matesOf(this.#matesOf(records));
    const uses = this.#medicines.all(JSON.stringify(all)).map((row): Use => {
      const isRequest = Number(row["request"]) === 1;
      return {
        record: String(row["record"]),
        entry: String(row["entry"]),
        version: String(row["version"]),
        codes: new Set(JSON.parse(String(row["codes"])) as string[]),
        begins: datedAs(isRequest ? row["written"] : row["started"]),
        isReportedActive:
          !isRequest && row["lifecycle"] === "cascade:MedicationActive",
        isOver: [
          "cascade:MedicationStopped",
          "cascade:MedicationNotTaken",
        ].includes(String(row["lifecycle"])),
        isInUse: Number(row["in_use"]) === 1,
        isCourse: row["runs"] != null,
      };
    });
    const states = new Map<string, State[]>();
    for (const row of this.#states.all(JSON.stringify(all))) {
      const record = String(row["record"]);
      const of = states.get(record) ?? [];
      states.set(record, of);
      const asserted = datedAs(row["asserted"]);
      const documents = JSON.parse(String(row["documents"])) as string[];
      of.push({
        version: String(row["version"]),
        isCurrent: Number(row["is_current"]) === 1,
        seen: String(row["seen"]),
        documents,
        given: {
          documents,
          observed: row["observed"] == null ? null : String(row["observed"]),
          basis: row["basis"] == null ? null : String(row["basis"]),
        },
        asserted,
        stop: datedAs(row["stop"]),
      });
    }
    const arrivals = this.#current.arrivals(all);
    return new KnownUses(
      uses,
      states,
      arrivals,
      this.#days.read(
        [...states.values()].flatMap((of) => of.map(({ version }) => version)),
        [
          ...[...states.values()].flatMap((of) => of.map(({ given }) => given)),
          ...[...arrivals.values()].flat(),
        ],
      ),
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

  #matesOf(records: readonly string[]): string[] {
    const wanted = JSON.stringify(records);
    return this.#mates.all(wanted, wanted).map((row) => String(row["record"]));
  }

  /** Every person's answer that names one of the records, the newest first. */
  answersOver(records: readonly string[]): readonly Answer[] {
    return this.#answersOver
      .all(JSON.stringify(records))
      .map((row) => {
        const answer: Answer = {
          judgment: String(row["iri"]),
          verdict: String(row["verdict"]),
          at: String(row["at"]),
          named: new Set(JSON.parse(String(row["named"])) as string[]),
          documents: new Set(JSON.parse(String(row["documents"])) as string[]),
        };
        return Number(row["put_in"]) === 1
          ? { ...answer, seenByThen: this.#seenByThen(answer) }
          : answer;
      })
      .sort(newestFirst);
  }

  #seenByThen({ named, at, verdict }: Answer): ReadonlySet<string> {
    const undated = this.#undated.all(JSON.stringify([...named]));
    return new Set(
      this.#current
        .ofOneState([...named].map((record) => ({ record, said: at })))
        .map(({ record }) => record)
        .filter(
          (record) =>
            !undated.some(
              (other) =>
                other["record"] === record && other["verdict"] !== verdict,
            ),
        ),
    );
  }

  /**
   * Of each record in use, when its source said what the person was shown and it says again, where their newest answer over it or its
   * entry is that they stopped taking it: a word that only a repeat would put behind it then stays (`cascade:stillAgainst`). Whether
   * the answer still settles it is another matter: where it does not, the person is asked, and not only shown it as taken.
   */
  knownWhenStopped(records: readonly string[]): KnownWhenStopped {
    if (this.#anyStopped.get() === undefined) return () => [];
    const around = this.around(records);
    const answers = this.answersOver(around.records());
    return (record) => around.knownWhenStopped(record, answers);
  }
}

/** The medicines around some records, every state of them and time it was given, and what those say. */
export class KnownUses {
  readonly #uses: ReadonlyMap<string, Use>;
  readonly #stands = new Map<string, ReadonlySet<string>>();
  readonly #news = new Map<Sighting, boolean>();

  constructor(
    uses: readonly Use[],
    readonly states: ReadonlyMap<string, readonly State[]>,
    readonly arrivals: ReadonlyMap<string, readonly Sighting[]>,
    /** The day a state was said, as it was given (src/report-days.ts). */
    readonly daysOf: ReturnType<ReportDays["read"]>,
    readonly sources: ReadonlyMap<string, string>,
    readonly contents: ReadonlyMap<string, string>,
  ) {
    this.#uses = new Map(uses.map((use) => [use.record, use]));
  }

  records(): string[] {
    return [...this.#uses.keys()];
  }

  entryOf(record: string): string | undefined {
    return this.#uses.get(record)?.entry;
  }

  /** Whether one source lists both, in one entry or by a code. */
  #areOfOneList(use: Use, other: Use): boolean {
    return (
      other === use ||
      ((other.entry === use.entry || sharesCode(other, use)) &&
        this.sources.get(other.record) === this.sources.get(use.record))
    );
  }

  /** Whether the record's current version states all that the other does, and nothing else. */
  #says(use: Use, version: string): boolean {
    return this.contents.get(use.version) === this.contents.get(version);
  }

  /** The states that the answer was shown of each record it names (N16), and whether each is the last it was. */
  #shownTo({ named, documents }: Answer): Shown[] {
    return [...named].flatMap((record) => {
      const of = this.#uses.get(record);
      const shown = (this.states.get(record) ?? []).filter((state) =>
        state.documents.some((each) => documents.has(each)),
      );
      return of === undefined
        ? []
        : shown.map((state) => ({
            of,
            state,
            isLast:
              state.seen !== "" &&
              !shown.some(
                ({ seen, version }) =>
                  seen >= state.seen && version !== state.version,
              ),
          }));
    });
  }

  /** The records the answer stands for (`cascade:answersUseOf`, `cascade:answersRepeatOf`). */
  standsFor(answer: Answer): ReadonlySet<string> {
    const held = this.#stands.get(answer.judgment);
    if (held !== undefined) return held;
    const shown = this.#shownTo(answer);
    const stands = new Set(
      [...this.#uses.values()]
        .filter(
          (use) =>
            this.#isAsShown(use, answer) ||
            this.#isShownAgain(use, answer, shown),
        )
        .map(({ record }) => record),
    );
    this.#stands.set(answer.judgment, stands);
    return stands;
  }

  #isAsShown(use: Use, answer: Answer): boolean {
    const now = this.states.get(use.record)?.find((state) => state.isCurrent);
    return (
      now !== undefined &&
      (answer.seenByThen ?? answer.named).has(use.record) &&
      now.documents.every((each) => answer.documents.has(each)) &&
      this.#since(use, answer, now.seen).every(
        ({ revision }) =>
          revision.version == null || this.#says(use, revision.version),
      )
    );
  }

  /**
   * Whether its source said something new of a record when it gave it so (`cascade:bringsNews`), and not only the same again: as
   * the last state the record was in by then or, of one given for the first time, as the last of another that the source lists.
   */
  #bringsNews(use: Use, given: Sighting): boolean {
    const held = this.#news.get(given);
    if (held !== undefined) return held;
    const isAsNow = ({ revision }: Sighting) =>
      revision.version != null && this.#says(use, revision.version);
    const before = (record: string) =>
      (this.arrivals.get(record) ?? []).filter(
        ({ started }) =>
          started !== null && given.started !== null && started < given.started,
      );
    const own = before(use.record);
    const isRepeat = (of: readonly Sighting[]) =>
      of.some(
        (was) =>
          was.instant !== "" &&
          isAsNow(was) &&
          !of.some(
            (other) =>
              other.instant >= was.instant &&
              other.revision.version != null &&
              !isAsNow(other),
          ),
      );
    const isOlder = () =>
      given.instant !== "" &&
      own.some(({ instant }) => instant > given.instant);
    const isNews =
      given.revision.version != null &&
      !(!isAsNow(given)
        ? isOlder()
        : own.length > 0
          ? isRepeat(own)
          : [...this.#uses.values()].some(
              (other) =>
                other !== use &&
                this.#areOfOneList(use, other) &&
                isRepeat(before(other.record)),
            ));
    this.#news.set(given, isNews);
    return isNews;
  }

  /** Whether its source says again what the answer was shown, of this record or of one that came since, and nothing else. */
  #isShownAgain(use: Use, answer: Answer, shown: readonly Shown[]): boolean {
    const isNamed = answer.named.has(use.record);
    if (
      answer.at === "" ||
      answer.seenByThen !== undefined ||
      (!isNamed &&
        (this.arrivals.get(use.record) ?? []).some(isBroughtBy(answer.at)))
    )
      return false;
    const ofTheList = [...this.#uses.values()].filter((each) =>
      this.#areOfOneList(use, each),
    );
    return shown.some(
      ({ of, state, isLast }) =>
        isLast &&
        (isNamed ? of === use : this.#areOfOneList(use, of)) &&
        this.#says(use, state.version) &&
        !ofTheList.some((each) =>
          this.#since(each, answer, state.seen).some((given) =>
            this.#bringsNews(each, given),
          ),
        ),
    );
  }

  /** Each time a record was given since the answer, but those known to be older than the one it was shown. */
  #since(use: Use, { at }: Answer, seen: string): Sighting[] {
    return (this.arrivals.get(use.record) ?? []).filter(
      (each) =>
        !isBroughtBy(at)(each) && !(each.instant !== "" && each.instant < seen),
    );
  }

  /**
   * Whether a source has said anything new since the answer of the question's entries, or of a list beside them, but for a report that
   * gives an end and no status, which opens the question only while it may run: of an answer put into the pod after it was said,
   * whether it has given anything.
   */
  isStirredSince(
    answer: Answer,
    { entries, records }: Pick<Question, "entries" | "records">,
  ): boolean {
    return [...this.#uses.values()].some(
      (use) =>
        !use.isCourse &&
        (entries.has(use.entry) || records.includes(use.record)) &&
        this.isNewsSince(answer, use.record),
    );
  }

  /** The same, of one record. */
  isNewsSince({ at, seenByThen }: Answer, record: string): boolean {
    const use = this.#uses.get(record);
    return (
      use !== undefined &&
      (this.arrivals.get(record) ?? []).some(
        (given) =>
          !isBroughtBy(at)(given) &&
          (seenByThen !== undefined || this.#bringsNews(use, given)),
      )
    );
  }

  /**
   * Whether each record in use stood beside one of the lists that say it is not taken at some time by the answer too, and not only
   * as a list was given again since, on a later day: not where the record began after the day of every list by then, or was each
   * time reported on a later day than the lists of then.
   */
  stoodBesideBy({ at }: Answer, { lists }: Pick<Question, "lists">): boolean {
    return [...lists].every(([record, beside]) => {
      const inUse = this.#uses.get(record);
      const began = dayOf(inUse?.begins)?.first;
      const reports =
        inUse?.isReportedActive === true
          ? this.#saidBy(at, inUse).flatMap(({ state, given }) => {
              const day = dayOf(
                this.daysOf(state.version, [given]).saidOn,
              )?.first;
              return day === undefined
                ? []
                : [{ day, brought: given.started! }];
            })
          : [];
      const firstBrought = reports.map(({ brought }) => brought).sort()[0];
      return [...beside].some((name) => {
        const list = this.#uses.get(name);
        return (
          list !== undefined &&
          this.#saidBy(at, list).some(({ state, given }) => {
            const last = dayOf(
              state.stop ??
                givenWhen(state.asserted, given.observed, given.basis).givenOn,
            )?.last;
            return (
              last === undefined ||
              ((began === undefined || began <= last) &&
                !reports.some(
                  ({ day, brought }) =>
                    day > last &&
                    (brought <= given.started! || brought === firstBrought),
                ))
            );
          })
        );
      });
    });
  }

  /** Whether one of the answers, later than this one, says other than it stopped, over an entry with a code of one of the records. */
  isToldOtherwiseSince(
    { at }: Answer,
    records: readonly string[],
    answers: readonly Answer[],
  ): boolean {
    const later = answers.filter(
      (other) => other.at > at && other.verdict !== STOPPED_TAKING,
    );
    if (later.length === 0) return false;
    const asked = records.flatMap((record) => this.#uses.get(record) ?? []);
    const entries = new Set(
      [...this.#uses.values()]
        .filter((use) => asked.some((other) => sharesCode(use, other)))
        .map(({ entry }) => entry),
    );
    return later.some(({ named }) =>
      [...named].some((record) => entries.has(this.entryOf(record) ?? "")),
    );
  }

  /** Each time by then that its source said of the record what it says now, under any name. */
  #saidBy(at: string, use: Use): { state: State; given: Sighting }[] {
    return [...this.#uses.values()]
      .filter((held) => this.#areOfOneList(use, held))
      .flatMap(({ record }) =>
        (this.arrivals.get(record) ?? [])
          .filter(isBroughtBy(at))
          .flatMap((given) => {
            const state = this.states
              .get(record)
              ?.find(({ version }) => version === given.revision.version);
            return state !== undefined && this.#says(use, state.version)
              ? [{ state, given }]
              : [];
          }),
      );
  }

  /**
   * Whether the record says what the person did: that it was stopped or is not taken, or that it is in use. Not where the answer
   * was put into the pod after it was said.
   */
  agreesWith(record: string, { verdict, seenByThen }: Answer): boolean {
    const use = this.#uses.get(record);
    return (
      use !== undefined &&
      seenByThen === undefined &&
      ((verdict === STOPPED_TAKING && use.isOver) ||
        (verdict === TAKING && use.isInUse))
    );
  }

  /** See `RepeatedUses.knownWhenStopped`: of one record, by every answer around it, the newest first. */
  knownWhenStopped(
    record: string,
    answers: readonly Answer[],
  ): readonly Medicine["saidOn"][] {
    const use = this.#uses.get(record);
    const newest = answers.find(
      (answer) =>
        this.standsFor(answer).has(record) ||
        [...answer.named].some((each) => this.entryOf(each) === use?.entry),
    );
    return use === undefined || newest?.verdict !== STOPPED_TAKING
      ? []
      : this.#shownTo(newest)
          .filter(
            ({ of, state, isLast }) =>
              isLast &&
              this.#areOfOneList(use, of) &&
              this.#says(use, state.version),
          )
          .map(({ state }) => this.daysOf(state.version, [state.given]).saidOn);
  }
}

/** A date with its datatype, as the store's JSON pairs them. */
const datedAs = (pair: unknown): DatedAs | undefined => {
  const [date, datatype] = JSON.parse(String(pair ?? "[]")) as unknown[];
  return date == null
    ? undefined
    : { date: String(date), datatype: String(datatype) };
};

const sharesCode = (one: Use, other: Use): boolean =>
  [...one.codes].some((code) => other.codes.has(code));

const isBroughtBy =
  (at: string) =>
  ({ started }: Sighting): boolean =>
    started !== null && at !== "" && started <= at;
