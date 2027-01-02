import type { Database } from "@cascade-runtime/runtime";
import { DoNotTake } from "./do-not-take.js";
import { ListedUses } from "./listed-uses.js";
import { MedicinesBeside } from "./beside-in-use.js";
import { IS_SAID_BEFORE, markSaidBefore } from "./said-before.js";
import { SaysNoApart } from "./says-no-apart.js";
import {
  type AskingPair,
  isAsking,
  NAMES_A_PLAN,
  NOT_KNOWN,
  type Question,
  questionsOf,
  type Settled,
  TakingQuestions,
  WITHIN,
} from "./taking-questions.js";
import {
  answersBoth,
  type ShownAnswer,
  TakingAnswers,
} from "./taking-answers.js";
import { long } from "./terms.js";
import { RUNS_ON, runsOn } from "./in-use.js";
import { today } from "./today.js";

// What an entry's records disagree on (the vocabulary's runtime/currency.feature, C6h): each member is kept with the word
// it says, if it says one, whether it says none of no and whether it is in use (`entry_member.says`, `affirms`, `in_use`, which src/entry-rows.ts works
// out), and the pairs are found on read, so that a record of another entry that comes, goes or changes writes no row.

/**
 * The words of cascade:EntryDisagreements, each with the concept a person's Acknowledged names; null for one that asks
 * whether the person takes the medication, which a Taking, a StoppedTaking or a NotSureIfTaking answers, or whether the
 * allergy is still there, which a StillPresent, a NoLongerPresent or a NotSureIfPresent does. Of a condition it asks nothing.
 */
export const DISAGREEMENTS = {
  "do-not-take": "cascade:DoNotTakeDisagreement",
  "says-no": "cascade:SaysNoDisagreement",
  "one-stopped": null,
  "one-not-taken": null,
  "no-stop-date": null,
  "still-active": null,
} as const;
/**
 * The words of a result's value and flags (C6i), which the review has no item of: what it asks of two results is the matcher's
 * finding of them.
 */
const OF_A_RESULT = [
  "different-result-values",
  "different-result-units",
  "critical-value-not-shown",
  "flag-not-shown",
  "flag-words-not-shown",
] as const;
export type ResultWord = (typeof OF_A_RESULT)[number];
export const isOfAResult = (word: DisagreementWord): word is ResultWord =>
  (OF_A_RESULT as readonly string[]).includes(word);
export type DisagreementWord =
  | keyof typeof DISAGREEMENTS
  | ResultWord
  | typeof NAMES_A_PLAN
  | typeof NOT_KNOWN;
/** Whether the review lists the word. */
const isAsked = (word: DisagreementWord): word is keyof typeof DISAGREEMENTS =>
  word in DISAGREEMENTS;
/** Every word, in the order the vocabulary gives them. */
const WORDS: readonly DisagreementWord[] = [
  ...(Object.keys(DISAGREEMENTS) as (keyof typeof DISAGREEMENTS)[]),
  ...OF_A_RESULT,
  NAMES_A_PLAN,
  NOT_KNOWN,
];
/** The words that a medicine taken by reports with an end and no status has only while one may run (cascade:mayBeTakenDuring). */
const WHILE_IT_RUNS: ReadonlySet<unknown> = new Set<DisagreementWord>([
  "one-stopped",
  "one-not-taken",
  NOT_KNOWN,
]);

/** A record of an entry that says none of no, and the one it stands beside that says so. */
export interface Disagreement {
  readonly entry: string;
  readonly word: DisagreementWord;
  readonly record: string;
  readonly other: string;
  /** False for a list, or a request not to take it, of another entry; not given for another that says no. */
  readonly within?: boolean;
}

/** A statement prepared when it is first run: most pods say nothing of the kind, and an open asks for none. */
function once<Made>(make: () => Made): () => Made {
  let made: Made | undefined;
  return () => (made ??= make());
}

/** The words of each entry of the rows, each once, in the order the vocabulary gives them. */
function inOrder(
  rows: readonly (Readonly<Record<string, unknown>> | Disagreement)[],
): ReadonlyMap<string, readonly DisagreementWord[]> {
  const found = new Map<string, Set<unknown>>();
  for (const { entry, word } of rows) {
    const words = found.get(String(entry)) ?? new Set();
    found.set(String(entry), words);
    for (const each of String(word).split(" ")) words.add(each);
  }
  return new Map(
    [...found].map(([entry, words]) => [
      entry,
      WORDS.filter((word) => words.has(word)),
    ]),
  );
}

export class Disagreements {
  readonly #db;
  readonly #any;
  readonly #within;
  readonly #allWithin;
  readonly #seen;
  readonly #questions;
  readonly #uses;
  readonly #notTaken;
  readonly #stoppedElsewhere;
  readonly #doNotTake;
  readonly #apart;
  readonly #answers;
  readonly #members;
  readonly #allergies;
  readonly #past;

  constructor(db: Database) {
    this.#db = db;
    this.#questions = once(() => new TakingQuestions(db));
    this.#uses = once(() => new ListedUses(db));
    this.#notTaken = once(() => new MedicinesBeside(db, "not-taken"));
    this.#stoppedElsewhere = once(() => new MedicinesBeside(db, "stopped"));
    this.#doNotTake = once(() => new DoNotTake(db));
    this.#apart = once(() => new SaysNoApart(db));
    this.#answers = once(() => new TakingAnswers(db));
    this.#members = once(() =>
      db.prepare(
        `SELECT member.entry, member.record FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value`,
      ),
    );
    this.#allergies = once(() =>
      db.prepare(
        `SELECT entry.iri FROM json_each(?) wanted
         CROSS JOIN entry ON entry.iri = wanted.value AND entry.kind = 'cascade:AllergyOrIntolerance'
         WHERE EXISTS (SELECT 1 FROM entry_member member INDEXED BY entry_member_entry
                       CROSS JOIN current ON current.record = member.record
                       CROSS JOIN revision_document given ON given.revision = current.revision
                       WHERE member.entry = entry.iri AND member.in_use = 1)`,
      ),
    );
    this.#past = once(() =>
      db.prepare(
        `SELECT entry FROM entry_member INDEXED BY entry_member_runs WHERE runs IS NOT NULL AND in_use = 1
         GROUP BY entry HAVING MAX(${RUNS_ON("runs")}) = 0`,
      ),
    );
    this.#any = once(() =>
      db.prepare(
        `SELECT 1 FROM entry_member INDEXED BY entry_member_says WHERE says = 'do-not-take' LIMIT 1`,
      ),
    );
    this.#within = once(() =>
      db.prepare(
        WITHIN(
          `json_each(?) wanted
         CROSS JOIN entry_member said INDEXED BY entry_member_entry ON said.entry = wanted.value AND said.says IS NOT NULL`,
        ),
      ),
    );
    this.#allWithin = once(() =>
      db.prepare(
        WITHIN("entry_member said INDEXED BY entry_member_says") +
          " WHERE said.says IS NOT NULL",
      ),
    );
    // The Acknowledgeds of a word that count and a person made, with each record they name and whether the document its
    // current revision came from is among those they were shown from, and it was said no earlier than that (N16).
    this.#seen = once(() =>
      db.prepare(
        `SELECT judgment.iri, judgment.answers_warning_of_kind AS warning, member.member,
              NOT EXISTS (SELECT 1 FROM current
                          JOIN revision_document given ON given.revision = current.revision
                          WHERE current.record = member.member
                            AND NOT EXISTS (SELECT 1 FROM judgment_derived_from shown
                                            WHERE shown.judgment = judgment.iri AND shown.source = given.document))
                AND NOT ${IS_SAID_BEFORE("judgment.iri", "member.member")} AS as_shown
       FROM persons_judgment judgment
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri
       WHERE judgment.verdict = 'cascade:Acknowledged' AND judgment.answers_warning_of_kind IN (${Object.values(
         DISAGREEMENTS,
       )
         .flatMap((concept) => (concept === null ? [] : [`'${concept}'`]))
         .join(", ")})`,
      ),
    );
  }

  /**
   * The words of each of the entries that has one, in the order the vocabulary gives them. Where the caller knows that all
   * are results (`areResults`), no list that says a medicine is not taken, nor a record of another entry that says no, is looked for.
   */
  wordsOf(
    entries: readonly string[],
    areResults = false,
  ): ReadonlyMap<string, readonly DisagreementWord[]> {
    const wanted = JSON.stringify(entries);
    return inOrder(
      this.#asOfToday([
        ...this.#within().all(wanted),
        ...(entries.length === 0 || this.#any().get() === undefined
          ? []
          : this.#besideRequests(entries)),
        ...(areResults
          ? []
          : [
              ...this.#besideNotTaken(entries),
              ...this.#besideStopped(entries),
              ...this.#besideNos(entries),
            ]),
      ]),
    );
  }

  /**
   * The words of every result of the pod that has one, read from the members that say a word, which are few. Entries of
   * other kinds are there too, without the words that another entry's list or request gives a medicine.
   */
  wordsOfResults(): ReadonlyMap<string, readonly DisagreementWord[]> {
    return inOrder(this.#allWithin().all());
  }

  /** Each record in use of the entries, or of all, beside each list that says it is not taken (src/beside-in-use.ts). */
  #besideNotTaken(entries?: readonly string[]): Disagreement[] {
    return this.#notTaken()
      .pairsOf(entries)
      .map((pair) => ({ ...pair, word: "one-not-taken" as const }));
  }

  /** Each record in use of the entries, or of all, beside each of another entry that says it was stopped (src/beside-in-use.ts). */
  #besideStopped(entries?: readonly string[]): Disagreement[] {
    return this.#stoppedElsewhere()
      .pairsOf(entries)
      .map((pair) => ({ ...pair, word: "one-stopped" as const }));
  }

  /** Each record of the entries, or of all, beside each request of another entry not to take it (src/do-not-take.ts). */
  #besideRequests(entries?: readonly string[]): Disagreement[] {
    return this.#doNotTake()
      .pairsOf(entries)
      .map((pair) => ({ ...pair, word: "do-not-take" as const }));
  }

  /**
   * Each record of the entries, or of all, beside each of another entry that says no to it, and each plan beside each that asks
   * that the thing not be done (src/says-no-apart.ts).
   */
  #besideNos(entries?: readonly string[], marked?: boolean): Disagreement[] {
    const apart = this.#apart();
    return [
      ...apart
        .pairsOf(entries, marked)
        .map((pair) => ({ ...pair, word: "says-no" as const })),
      ...apart
        .plansBesideRequests(entries, marked)
        .map((pair) => ({ ...pair, word: "do-not-take" as const })),
    ];
  }

  /** The medicines taken by reports with an end and no status alone, of which none may run today. */
  #notToday(): ReadonlySet<string> {
    const day = today();
    return new Set(
      this.#past()
        .all(day, day)
        .map((row) => String(row["entry"])),
    );
  }

  /** The rows without those that a medicine has only while a report may run, where none may today. Which are is read only where a row may be one. */
  #asOfToday<Row extends { readonly entry?: unknown; readonly word?: unknown }>(
    rows: readonly Row[],
  ): readonly Row[] {
    if (!rows.some(({ word }) => WHILE_IT_RUNS.has(word))) return rows;
    const past = this.#notToday();
    return past.size === 0
      ? rows
      : rows.filter(
          ({ entry, word }) =>
            !WHILE_IT_RUNS.has(word) || !past.has(String(entry)),
        );
  }

  /** Every pair in the pod, each once, as it is today. */
  all(): Disagreement[] {
    return [...this.#asOfToday(this.#pairs())];
  }

  /** Every pair in the pod, each once, on any day. `marked` is as `unseen` has it. */
  #pairs(marked = false): Disagreement[] {
    const pairs = new Map(
      [
        ...this.#allWithin().all(),
        ...(this.#any().get() === undefined ? [] : this.#besideRequests()),
        ...this.#besideNotTaken(),
        ...this.#besideStopped(),
        ...this.#besideNos(undefined, marked),
      ]
        .flatMap((row: Readonly<Record<string, unknown>> | Disagreement) =>
          String(row["word"])
            .split(" ")
            .map((word) => ({ ...row, word }) as Record<string, unknown>),
        )
        .map((row) => [
          JSON.stringify([
            row["entry"],
            row["word"],
            row["record"],
            row["other"],
          ]),
          row as unknown as Disagreement,
        ]),
    );
    return [...pairs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, it]) => it);
  }

  /**
   * What a person has yet to see of each entry, by word, with the records on both sides: an entry's word is seen once an
   * Acknowledged of it names every one of them, each as it was shown; what asks whether they take the medication, once an
   * answer settles it, and that is asked once of a medicine, whatever entries hold it (src/taking-questions.ts); and
   * what asks whether the allergy is still there, once the newest answer does (`answersBoth`). Each is about the entry; but for no-stop-date, one for each source that lists such medications, about the source, with the records of
   * each entry not answered: one question covers the list. An entry of two sources is under the least (cascade:listedBy, C6h).
   * `marked` is whether the caller has run `markSaidBefore` over what the store holds now.
   */
  unseen(marked = false): {
    readonly about: string;
    readonly word: DisagreementWord;
    readonly records: readonly string[];
  }[] {
    if (!marked) markSaidBefore(this.#db);
    const sides = new Map<
      string,
      {
        entry: string;
        word: keyof typeof DISAGREEMENTS;
        over: Set<string>;
        active: Set<string>;
      }
    >();
    const asking: AskingPair[] = [];
    for (const { entry, word, record, other, within = true } of this.#pairs(
      true,
    )) {
      if (isAsking(word)) {
        asking.push({ entry, word, record, other, within });
        continue;
      }
      if (!isAsked(word)) continue;
      const key = `${entry} ${word}`;
      const side = sides.get(key) ?? {
        entry,
        word,
        over: new Set(),
        active: new Set(),
      };
      sides.set(key, side);
      side.active.add(record);
      side.over.add(other);
    }
    // Of whether it is over, an allergy alone is asked about, and only where a document says that it is active: a condition, and
    // an allergy that the person's own entry alone calls active, has the word and no question.
    const called = [...sides.values()].filter(
      ({ word }) => word === "still-active",
    );
    if (called.length > 0) {
      const allergies = new Set(
        this.#allergies()
          .all(JSON.stringify(called.map(({ entry }) => entry)))
          .map((row) => String(row["iri"])),
      );
      for (const { entry, word } of called)
        if (!allergies.has(entry)) sides.delete(`${entry} ${word}`);
    }
    const seen = new Map<string, { warning: string; records: Set<string> }>();
    if (sides.size > 0)
      for (const row of this.#seen().all()) {
        const answer = seen.get(String(row["iri"])) ?? {
          warning: String(row["warning"]),
          records: new Set(),
        };
        seen.set(String(row["iri"]), answer);
        if (Number(row["as_shown"]) === 1)
          answer.records.add(String(row["member"]));
      }
    const ofAllergies = [...sides.values()].flatMap(({ entry, word }) =>
      word === "still-active" ? [entry] : [],
    );
    const members = new Map<string, string[]>();
    if (ofAllergies.length > 0)
      for (const row of this.#members().all(JSON.stringify(ofAllergies))) {
        const entry = String(row["entry"]);
        const of = members.get(entry) ?? [];
        members.set(entry, of);
        of.push(String(row["record"]));
      }
    const present =
      ofAllergies.length === 0
        ? new Map<string, readonly ShownAnswer[]>()
        : this.#answers().presenceShownTo(
            ofAllergies,
            (entry) => members.get(entry) ?? [],
          );
    const questions = questionsOf(
      asking,
      asking.length === 0 ? undefined : this.#notToday(),
    ).filter(({ word }) => word !== NOT_KNOWN);
    const settled: ReadonlyMap<Question, Settled> =
      questions.length === 0 ? new Map() : this.#questions().settled(questions);
    const isToday = runsOn(today());
    const open = questions.filter(
      (question) => settled.get(question)?.reopened.some(isToday) !== false,
    );
    // A report that gives an end and no status is named on the days it may run alone.
    const courses = open.length === 0 ? [] : this.#questions().coursesOf(open);
    const areCourses = new Set(courses.map(({ record }) => record));
    const running = courses.filter(({ runs }) => isToday(runs));
    const waiting = [
      ...[...sides.values()]
        .map((each) => ({
          ...each,
          records: new Set([...each.active, ...each.over]),
        }))
        .filter(({ entry, word, records, over, active }) =>
          word === "still-active"
            ? !(present.get(entry) ?? [])
                .slice(0, 1)
                .some((newest) => answersBoth(newest, { over, active }))
            : ![...seen.values()].some(
                (answer) =>
                  answer.warning === DISAGREEMENTS[word] &&
                  [...records].every((record) => answer.records.has(record)),
              ),
        )
        .map(({ entry, word, records }) => ({
          about: entry,
          word,
          records: [...records].sort(),
        })),
      ...open.map(({ about, word, records, entries }) => ({
        about,
        word,
        records: [
          ...records.filter((record) => !areCourses.has(record)),
          ...running.flatMap(({ entry, record }) =>
            entries.has(entry) ? [record] : [],
          ),
        ].sort(),
      })),
    ];
    const unstopped = waiting.filter(({ word }) => word === "no-stop-date");
    if (unstopped.length === 0) return waiting;
    const sources = this.#uses().sourcesOf(
      unstopped.flatMap(({ records }) => records),
    );
    const lists = new Map<string, string[]>();
    for (const { about, records } of unstopped) {
      const [source = about] = records
        .flatMap((record) =>
          areCourses.has(record) ? [] : (sources.get(record) ?? []),
        )
        .sort((a, b) => (long(a) < long(b) ? -1 : 1));
      const names = lists.get(source) ?? [];
      lists.set(source, names);
      names.push(...records);
    }
    return [
      ...waiting.filter(({ word }) => word !== "no-stop-date"),
      ...[...lists]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([about, records]) => ({
          about,
          word: "no-stop-date" as const,
          records: records.sort(),
        })),
    ];
  }
}
