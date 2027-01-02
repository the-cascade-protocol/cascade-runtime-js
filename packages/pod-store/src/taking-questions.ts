import type { Database } from "@cascade-runtime/runtime";
import { type BesideInUse, MedicinesBeside } from "./beside-in-use.js";
import { RepeatedUses } from "./repeated-uses.js";
import { STOPPED_TAKING, TAKING, TakingAnswers } from "./taking-answers.js";

// The questions "do you take this?" that the records of medicines leave open, which entries each covers and what settles it
// (the vocabulary's runtime/currency.feature, C6h), as queries/derivations/medications-asked-about-once.rq,
// answers-that-settle-a-question.rq and questions-reopened-by-a-course.rq say it. Worked out on read for the review; of it only what an answer comes to is kept,
// in `listed_as_taken` and `listed_while`.

/** The words that ask it, the first that holds of a question being the one it is asked as. */
const ASKING = [
  "one-stopped",
  "one-not-taken",
  "no-stop-date",
  "status-not-known",
] as const;
export type AskingWord = (typeof ASKING)[number];

export const isAsking = (word: string): word is AskingWord =>
  (ASKING as readonly string[]).includes(word);

/**
 * The word of a medicine whose status is not known and whose end is still to come (C6h). Alone it asks nothing, so the review lists
 * no item of it, but an answer over the medicine settles it as it does the others.
 */
export const NOT_KNOWN = "status-not-known";

/** The word of an act that was done and whose number names a plan too (C2, step 2c, C6h), which asks nothing. */
export const NAMES_A_PLAN = "same-number-plan";

/** A record of an entry and the one it stands beside, which is of another entry where `within` is false. */
export interface AskingPair extends BesideInUse {
  readonly word: AskingWord;
}

export interface Question {
  /** The entry of the least name that has the word. */
  readonly about: string;
  readonly word: AskingWord;
  /** Each entry it covers, with the records of its own that leave it open. */
  readonly entries: ReadonlyMap<string, ReadonlySet<string>>;
  /** Every record that leaves it open, a list of another entry among them. */
  readonly records: readonly string[];
  /** Of each record in use beside lists that say it is not taken, those lists. */
  readonly lists: ReadonlyMap<string, ReadonlySet<string>>;
  /** Whether a record of another entry, which says that it was stopped, is among them. */
  readonly isStoppedElsewhere: boolean;
}

/**
 * The pairs within an entry, of `from`, which names `said`, a member that says a word: each with the members that say none of
 * no; one stopped with those in use, and one of an allergy or a condition that is over with those that say it is active; one with no stop
 * date, and one whose number names a plan too, with itself; and a result, which may say more than one word, a space between them, with the record whose value the
 * entry shows, its lead where it shows none.
 */
export const WITHIN = (from: string) =>
  `SELECT said.entry, said.says AS word, yes.record, said.record AS other
   FROM ${from}
   CROSS JOIN entry_member yes INDEXED BY entry_member_entry ON yes.entry = said.entry
     AND CASE said.says WHEN 'one-stopped' THEN yes.in_use = 1
                        WHEN 'still-active' THEN yes.in_use = 1
                        WHEN 'no-stop-date' THEN yes.record = said.record
                        WHEN '${NOT_KNOWN}' THEN yes.record = said.record
                        WHEN '${NAMES_A_PLAN}' THEN yes.record = said.record
                        WHEN 'do-not-take' THEN yes.affirms = 1
                        WHEN 'says-no' THEN yes.affirms = 1
                        ELSE yes.record = (SELECT COALESCE(value_from, lead) FROM entry WHERE iri = said.entry) END`;

/**
 * The questions that the pairs ask: the entries beside one list that says the medicine is not taken, or one record that it was
 * stopped, are in one. It is asked by the words of
 * those of its entries that are not `past`, those listed on some days alone and not today, and not at all where all are.
 */
export function questionsOf(
  pairs: readonly AskingPair[],
  past: ReadonlySet<string> = new Set(),
): Question[] {
  const entriesOf = new Map<string, Set<string>>();
  const of = new Map<string, AskingPair[]>();
  for (const pair of pairs) {
    const its = of.get(pair.entry) ?? [];
    of.set(pair.entry, its);
    its.push(pair);
    if (joins(pair.word)) {
      const beside = entriesOf.get(pair.other) ?? new Set();
      entriesOf.set(pair.other, beside);
      beside.add(pair.entry);
    }
  }
  const questions: Question[] = [];
  const asked = new Set<string>();
  for (const first of [...of.keys()].sort()) {
    if (asked.has(first)) continue;
    const together = new Set([first]);
    // A set gives what is added to it while it is read.
    for (const entry of together)
      for (const { word, other } of of.get(entry) ?? [])
        if (joins(word))
          for (const mate of entriesOf.get(other) ?? []) together.add(mate);
    const its = [...together].sort();
    for (const entry of its) asked.add(entry);
    const has = (entry: string, word: AskingWord) =>
      of.get(entry)?.some((pair) => pair.word === word) === true;
    const now = its.filter((entry) => !past.has(entry));
    const word = ASKING.find((each) => now.some((entry) => has(entry, each)));
    if (word === undefined) continue;
    questions.push({
      about: now.find((entry) => has(entry, word))!,
      word,
      entries: new Map(
        its.map((entry) => [
          entry,
          new Set(
            of
              .get(entry)!
              .flatMap(({ record, other, within }) =>
                within ? [record, other] : [record],
              ),
          ),
        ]),
      ),
      records: [
        ...new Set(
          its.flatMap((entry) =>
            of.get(entry)!.flatMap(({ record, other }) => [record, other]),
          ),
        ),
      ].sort(),
      lists: listsOf(its.flatMap((entry) => of.get(entry)!)),
      isStoppedElsewhere: its.some((entry) =>
        of
          .get(entry)!
          .some(({ word, within }) => word === "one-stopped" && !within),
      ),
    });
  }
  return questions;
}

/** Whether two entries beside one such record are of one medicine. */
const joins = (word: AskingWord): boolean =>
  word === "one-not-taken" || word === "one-stopped";

function listsOf(
  pairs: readonly AskingPair[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const lists = new Map<string, Set<string>>();
  for (const { word, record, other } of pairs)
    if (word === "one-not-taken")
      lists.set(record, (lists.get(record) ?? new Set()).add(other));
  return lists;
}

/** A report of an entry asked about that gives an end and no status, and when its use may run (`cascade:mayRunDuring`). */
export interface Course {
  readonly entry: string;
  readonly record: string;
  readonly runs: string;
}

/** What an answer that settles a question comes to. */
export interface Settled {
  /** The verdict of the newest answer over any of its entries, where that one settles it. */
  readonly verdict: string | undefined;
  /** When it is open again, by a course that no answer covers (`cascade:reopenedDuring`). */
  readonly reopened: readonly string[];
}

export class TakingQuestions {
  readonly #courses;
  readonly #within;
  readonly #beside;
  readonly #answers;
  readonly #uses;

  constructor(db: Database) {
    this.#within = db.prepare(
      WITHIN(
        `json_each(?) wanted
         CROSS JOIN entry_member said INDEXED BY entry_member_entry ON said.entry = wanted.value
           AND said.says IN ('one-stopped', 'no-stop-date', '${NOT_KNOWN}')`,
      ),
    );
    this.#courses = db.prepare(
      `SELECT member.entry, member.record, member.runs FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       WHERE member.runs IS NOT NULL`,
    );
    this.#beside = [
      [new MedicinesBeside(db, "not-taken"), "one-not-taken"],
      [new MedicinesBeside(db, "stopped"), "one-stopped"],
    ] as const;
    this.#answers = new TakingAnswers(db);
    this.#uses = new RepeatedUses(db);
  }

  /** The reports of the questions' entries that give an end and no status, which leave those open too while they may run. */
  coursesOf(questions: readonly Question[]): readonly Course[] {
    return this.#courses
      .all(
        JSON.stringify(questions.flatMap(({ entries }) => [...entries.keys()])),
      )
      .map((row) => ({
        entry: String(row["entry"]),
        record: String(row["record"]),
        runs: String(row["runs"]),
      }));
  }

  /**
   * The questions an answer settles. It stands for a record of an entry asked about, and every other that leaves the question open is one it stands for too, or
   * agrees with the newest, or is of another entry while no source has said anything new of the question since, and each record had
   * stood beside a list by then. None settles one with a list that says the medicine is not taken where the newest answer is that they
   * stopped taking it, and they said another thing since of a medicine of the same code: a row that left the question took that with it.
   * A report that gives an end and no status is not weighed: one that no such answer covers opens the question while it may run.
   */
  settled(questions: readonly Question[]): ReadonlyMap<Question, Settled> {
    const answers = this.#answers.to(questions);
    const open = questions.filter((each) => answers.has(each));
    if (open.length === 0) return new Map();
    const uses = this.#uses.around([
      ...new Set(open.flatMap(({ records }) => records)),
    ]);
    const allCourses = this.coursesOf(open);
    const given = new Map(
      this.#uses
        .answersOver(uses.records())
        .map((answer) => [answer.judgment, answer]),
    );
    return new Map(
      open.flatMap((question) => {
        const { entries, records, lists, isStoppedElsewhere } = question;
        const courses = allCourses.filter(({ entry }) => entries.has(entry));
        const areCourses = new Set(courses.map(({ record }) => record));
        const all = [...new Set([...records, ...areCourses])];
        const newest = given.get(answers.get(question)![0]!.judgment)!;
        if (
          (lists.size > 0 || isStoppedElsewhere) &&
          newest.verdict === STOPPED_TAKING &&
          uses.isToldOtherwiseSince(newest, all, [...given.values()])
        )
          return [];
        const settling = answers
          .get(question)!
          .flatMap(({ judgment, over }, nth) => {
            const answer = given.get(judgment)!;
            // Not one that a person has since put in an entry the answer does not stand on.
            const isOver = (record: string) =>
              over.has(record) ||
              !answer.named.has(record) ||
              !entries.has(uses.entryOf(record) ?? "");
            const stands = new Set(
              all.filter(
                (record) =>
                  isOver(record) && uses.standsFor(answer).has(record),
              ),
            );
            const isAsAnswered =
              !uses.isStirredSince(answer, question) &&
              uses.stoodBesideBy(answer, question);
            const knows = (entry: string) =>
              [...stands].some((record) => uses.entryOf(record) === entry);
            return [...entries].some(
              ([entry, own]) =>
                knows(entry) &&
                records.every(
                  (record) =>
                    areCourses.has(record) ||
                    stands.has(record) ||
                    (nth === 0 && uses.agreesWith(record, answer)) ||
                    (!own.has(record) && isAsAnswered),
                ),
            )
              ? [{ answer, isNewest: nth === 0, stands, isAsAnswered, knows }]
              : [];
          });
        if (settling.length === 0) return [];
        const reopened = courses
          .filter(
            ({ entry, record }) =>
              !settling.some(
                ({ answer, isNewest, stands, isAsAnswered, knows }) =>
                  stands.has(record) ||
                  (isNewest &&
                    answer.verdict === TAKING &&
                    answer.seenByThen === undefined) ||
                  (isAsAnswered &&
                    !knows(entry) &&
                    !uses.isNewsSince(answer, record)),
              ),
          )
          .map(({ runs }) => runs);
        const [first] = settling;
        const verdict = first!.isNewest ? first!.answer.verdict : undefined;
        return [[question, { verdict, reopened }] as const];
      }),
    );
  }

  /**
   * The entries of each question that one of the `entries` or a list that says a medicine is not taken asks, and whose
   * newest answer settles it and is that the person stopped taking it, each with when the question is open again. Of every entry
   * beside such a list, named or not.
   */
  stoppedTaking(
    entries: readonly string[],
  ): ReadonlyMap<string, readonly string[]> {
    const beside = this.#beside.flatMap(([medicines, word]) =>
      medicines.pairsOf().map((pair) => ({ ...pair, word })),
    );
    const wanted = [
      ...new Set([...entries, ...beside.map(({ entry }) => entry)]),
    ];
    const within = this.#within
      .all(JSON.stringify(wanted))
      .map((row) => ({ ...(row as unknown as AskingPair), within: true }));
    return new Map(
      [...this.settled(questionsOf([...within, ...beside]))].flatMap(
        ([{ entries: its }, { verdict, reopened }]) =>
          verdict === STOPPED_TAKING
            ? [...its.keys()].map((entry) => [entry, reopened] as const)
            : [],
      ),
    );
  }
}
