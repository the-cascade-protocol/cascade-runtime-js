import type { Database } from "@cascade-runtime/runtime";
import { CurrentRevisions, PUT_IN } from "./current.js";
import { ListedUses } from "./listed-uses.js";
import type { Question } from "./taking-questions.js";
import { long } from "./terms.js";

/**
 * The SQL that gives the entry an answer stands on, over the `judgment` of an answer that holds it: the entry of the
 * answer's anchor. The anchor is the least member of the answer that an entry holds whose entry is not parted: an entry
 * is parted when it holds the from member of a counting Separate and another member of that Separate sits in another
 * entry that holds a member of the answer. The answer stays with the group a person parted one record from, whatever
 * the records' IRIs. When every entry is parted, or no Separate names a side (a Different names none), the anchor is the
 * least member an entry holds, which is the entry that kept the name the answer was said over. It depends on the pod's
 * current state alone, so the same files in any order give the same entry.
 */
const ANSWER_ANCHOR = `(SELECT first.entry FROM judgment_member held
                         CROSS JOIN entry_member first ON first.record = held.member
                         WHERE held.judgment = judgment.iri
                         ORDER BY EXISTS (SELECT 1 FROM entry_member side
                                          CROSS JOIN counting_judgment split ON split.verdict = 'cascade:Separate'
                                            AND split.from_member = side.record
                                          CROSS JOIN judgment_member other ON other.judgment = split.iri
                                            AND other.member <> split.from_member
                                          CROSS JOIN entry_member apart ON apart.record = other.member
                                            AND apart.entry <> side.entry
                                          CROSS JOIN entry_member mate ON mate.entry = apart.entry
                                          CROSS JOIN judgment_member mine ON mine.judgment = judgment.iri
                                            AND mine.member = mate.record
                                          WHERE side.entry = first.entry),
                                  held.member
                         LIMIT 1)`;

/**
 * The SQL condition, over a `member` of `entry_member` and a `judgment` of an answer that holds it, that the answer
 * stands on the member's entry: it is the entry of the answer's anchor (`ANSWER_ANCHOR`), or no Different or Separate
 * parts the member from that entry. An answer over records that were never joined stands on each of their entries; one
 * over records a person has put in two entries stands on one. A member no Different or Separate names is parted from none,
 * which is looked up first: the anchor is worked out over all the answer's members, for each member that asks for it.
 */
export const ANSWER_STANDS = `(NOT EXISTS (SELECT 1 FROM judgment_member side
                    CROSS JOIN counting_judgment apart ON apart.iri = side.judgment
                      AND apart.verdict IN ('cascade:Different', 'cascade:Separate')
                    WHERE side.member = member.record)
     OR member.entry = ${ANSWER_ANCHOR}
     OR NOT EXISTS (SELECT 1 FROM entry_member mate
                    CROSS JOIN counting_judgment apart ON apart.verdict IN ('cascade:Different', 'cascade:Separate')
                    CROSS JOIN judgment_member side ON side.judgment = apart.iri AND side.member = member.record
                    CROSS JOIN judgment_member other ON other.judgment = apart.iri AND other.member = mate.record
                    WHERE mate.entry = ${ANSWER_ANCHOR}
                      AND (apart.verdict = 'cascade:Different' OR apart.from_member IN (side.member, other.member))))`;

/** The word each verdict that answers "are you taking this?" is given as (the vocabulary's runtime/lifecycle.feature, L3). */
const WORDS = {
  "cascade:Taking": "taking",
  "cascade:StoppedTaking": "stoppedTaking",
  "cascade:NotSureIfTaking": "notSureIfTaking",
} as const;

/** The verdicts that answer it, as the store names them. */
export const TAKING_VERDICTS: readonly string[] = Object.keys(WORDS);

/** The verdict by which a person says they take a medication. */
export const TAKING = "cascade:Taking";

/** The verdict by which a person says they no longer take a medication. */
export const STOPPED_TAKING = "cascade:StoppedTaking";
/** The verdicts that answer whether an allergy is still there, as the store names them (C6h). */
const PRESENCE_VERDICTS: readonly string[] = [
  "cascade:StillPresent",
  "cascade:NoLongerPresent",
  "cascade:NotSureIfPresent",
];

/** The verdicts that answer either. */
export const ANSWER_VERDICTS: readonly string[] = [
  ...TAKING_VERDICTS,
  ...PRESENCE_VERDICTS,
];

export type TakingWord = (typeof WORDS)[keyof typeof WORDS];

/**
 * One answer that stands over a member of an entry: the judgment and its person by full name, `at` as the pod states
 * it, left out where the judgment says that no one knows the day.
 */
export interface TakingAnswered {
  readonly answer: TakingWord;
  readonly saidBy: string;
  readonly at?: string;
  readonly judgment: string;
}

/** The later answer before the earlier, and of two at one instant the greater judgment's full name. */
export const newestFirst = (
  a: { readonly at: string; readonly judgment: string },
  b: { readonly at: string; readonly judgment: string },
): number =>
  a.at === b.at
    ? long(a.judgment) < long(b.judgment)
      ? 1
      : -1
    : a.at < b.at
      ? 1
      : -1;

/** An answer that stands over an entry of a question (src/taking-questions.ts). */
export interface QuestionAnswer {
  readonly judgment: string;
  readonly verdict: string;
  /** The records of the question's entries it names, but those a person has since put in an entry it does not stand on. */
  readonly over: ReadonlySet<string>;
}

/** An answer that stands over an entry, with the records of the entry it names, each as it was shown (N16). */
export interface ShownAnswer {
  readonly verdict: string;
  readonly records: ReadonlySet<string>;
  /** The records of the entry that it has to stand for as it names them: of one put into the pod after it was said, all (D1a). */
  readonly named: ReadonlySet<string>;
  /** When it was said, as an instant: empty where no one knows the day. */
  readonly said: string;
}

/** The members of an allergy's entry that say it is over, and those that say it is active. */
export interface Sides {
  readonly over: ReadonlySet<string>;
  readonly active: ReadonlySet<string>;
}

/**
 * Whether the newest answer on an allergy whose records say both answers it (C6h): it stands for each record that says other than
 * the person does, and for each of either side that it has to as it names them. One that agrees with them is no news.
 */
export const answersBoth = (
  { verdict, records, named }: ShownAnswer,
  { over, active }: Sides,
): boolean => {
  const standsFor = (side: ReadonlySet<string>, agrees: string) =>
    [...side].every(
      (record) =>
        records.has(record) || (verdict === agrees && !named.has(record)),
    );
  return (
    standsFor(over, "cascade:NoLongerPresent") &&
    standsFor(active, "cascade:StillPresent")
  );
};

/**
 * The answers to "are you taking this?" over the records of entries, as the vocabulary's queries/reads/entry.rq gives
 * them: each a person's judgment of one of the three verdicts that stands (`persons_judgment`: no act took it back and
 * no judgment that no act took back replaces it) and names a member of the entry. One lookup of the entry's members
 * through `entry_member_entry`, `judgment_member_member` and the judgment's key.
 *
 * An answer said over records that a later Different or Separate has put in two entries stands on one: the entry of
 * the answer's anchor (`ANSWER_ANCHOR`), the group a Separate left joined, else the one that kept the name the answer
 * was said over (vocabulary#753, item 5). The entry the other records went to asks again. An answer over records that
 * were never in one entry stands on each (`ANSWER_STANDS`).
 */
export class TakingAnswers {
  #uses: ListedUses | undefined;
  #current: CurrentRevisions | undefined;

  constructor(readonly db: Database) {}

  /** The answers that stand over any of each question's entries, the newest of them first; a question with none is not there. */
  to<Asked extends Pick<Question, "entries">>(
    questions: readonly Asked[],
  ): ReadonlyMap<Asked, readonly QuestionAnswer[]> {
    if (questions.length === 0) return new Map();
    const standing = new Map<string, Set<string>>();
    const given = new Map<
      string,
      { verdict: string; at: string; over: Set<string> }
    >();
    for (const row of this.db
      .prepare(
        `SELECT member.entry, member.record, judgment.iri AS judgment, judgment.verdict,
                coalesce(judgment.generated_at_instant, '') AS at
         FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
         CROSS JOIN judgment_member answered ON answered.member = member.record
         CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
         WHERE judgment.verdict IN (${TAKING_VERDICTS.map(() => "?").join(", ")}) AND judgment.generated_at IS NOT NULL
           AND ${ANSWER_STANDS}`,
      )
      .all(
        JSON.stringify(questions.flatMap(({ entries }) => [...entries.keys()])),
        ...TAKING_VERDICTS,
      )) {
      const [entry, judgment] = [String(row["entry"]), String(row["judgment"])];
      standing.set(entry, (standing.get(entry) ?? new Set()).add(judgment));
      const answer = given.get(judgment) ?? {
        verdict: String(row["verdict"]),
        at: String(row["at"]),
        over: new Set<string>(),
      };
      given.set(judgment, answer);
      answer.over.add(String(row["record"]));
    }
    return new Map(
      questions.flatMap((question) => {
        const answers = [
          ...new Set(
            [...question.entries.keys()].flatMap((entry) => [
              ...(standing.get(entry) ?? []),
            ]),
          ),
        ]
          .map((judgment) => ({ judgment, ...given.get(judgment)! }))
          .sort(newestFirst);
        return answers.length === 0 ? [] : [[question, answers] as const];
      }),
    );
  }

  /**
   * Each entry's answers to whether an allergy is still there, newest first, each with the members it names whose current revision came from a
   * document it was shown from: one whose source said something new since is not there, nor, for an answer put in after it
   * was said, one the pod holds in two states or in one of a later day or of none (`CurrentRevisions.ofOneState`). None is, for one said
   * on a day no one knows, and for one put in beside such a one that says other than it does, which may be the newer. With them each of the
   * entry's `records` that says the same as one of them under another name (cascade:answersPresenceOf, C6h).
   */
  presenceShownTo(
    entries: readonly string[],
    records: (entry: string) => Iterable<string>,
  ): Map<string, readonly ShownAnswer[]> {
    const found = new Map<
      string,
      Map<string, ShownAnswer & { records: Set<string>; named: Set<string> }>
    >();
    if (entries.length === 0) return found as never;
    const verdicts = PRESENCE_VERDICTS;
    const putIn: {
      entry: string;
      record: string;
      answer: ShownAnswer & { records: Set<string> };
      said: string;
    }[] = [];
    for (const row of this.db
      .prepare(
        `SELECT member.entry, member.record, judgment.iri AS judgment, judgment.verdict,
                coalesce(judgment.generated_at_instant, '') AS said, ${PUT_IN} AS put_in,
                NOT EXISTS (SELECT 1 FROM current
                            JOIN revision_document given ON given.revision = current.revision
                            WHERE current.record = member.record
                              AND NOT EXISTS (SELECT 1 FROM judgment_derived_from shown
                                              WHERE shown.judgment = judgment.iri AND shown.source = given.document)) AS as_shown
         FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
         CROSS JOIN judgment_member answered ON answered.member = member.record
         CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
         WHERE judgment.verdict IN (${verdicts.map(() => "?").join(", ")}) AND ${ANSWER_STANDS}
         ORDER BY member.entry, coalesce(judgment.generated_at_instant, '') DESC, judgment.iri DESC`,
      )
      .all(JSON.stringify(entries), ...verdicts)) {
      const entry = String(row["entry"]);
      const answers = found.get(entry) ?? new Map();
      found.set(entry, answers);
      const judgment = String(row["judgment"]);
      const answer = answers.get(judgment) ?? {
        verdict: String(row["verdict"]),
        records: new Set<string>(),
        named: new Set<string>(),
        said: String(row["said"]),
      };
      answers.set(judgment, answer);
      const record = String(row["record"]);
      const isPutIn = Number(row["put_in"]) === 1;
      if (isPutIn) answer.named.add(record);
      // One said on a day no one knows stands for no record.
      if (Number(row["as_shown"]) !== 1 || answer.said === "") continue;
      if (isPutIn) putIn.push({ entry, record, answer, said: answer.said });
      else answer.records.add(record);
    }
    if (putIn.length > 0) {
      this.#current ??= new CurrentRevisions(this.db);
      for (const { entry, record, answer } of this.#current.ofOneState(putIn))
        if (
          ![...(found.get(entry)?.values() ?? [])].some(
            ({ said, verdict }) => said === "" && verdict !== answer.verdict,
          )
        )
          answer.records.add(record);
    }
    this.#uses ??= new ListedUses(this.db);
    this.#uses.withTheSameAllergies(
      [...found].flatMap(([entry, answers]) => {
        const all = [...records(entry)];
        return all.length < 2
          ? []
          : [...answers.values()].map(({ records: shown }) => ({
              records: all,
              shown,
            }));
      }),
    );
    return new Map(
      [...found].map(([entry, answers]) => [entry, [...answers.values()]]),
    );
  }

  /**
   * Each entry's answers, newest first: the later `at`, one with none after every other, and of two at one instant, or
   * with none, the greater judgment's full name.
   */
  of(entries: readonly string[]): Map<string, readonly TakingAnswered[]> {
    const found = new Map<string, (TakingAnswered & { instant: string })[]>();
    if (entries.length === 0) return found;
    const verdicts = TAKING_VERDICTS;
    const rows = this.db
      .prepare(
        `SELECT DISTINCT member.entry, judgment.iri AS judgment, judgment.verdict, judgment.attributed_to AS said_by,
           judgment.generated_at AS at, coalesce(judgment.generated_at_instant, '') AS instant
         FROM entry_member member
         JOIN judgment_member answered ON answered.member = member.record
         JOIN persons_judgment judgment ON judgment.iri = answered.judgment
         WHERE member.entry IN (${entries.map(() => "?").join(", ")})
           AND judgment.verdict IN (${verdicts.map(() => "?").join(", ")})
           AND ${ANSWER_STANDS}`,
      )
      .all(...entries, ...verdicts);
    for (const row of rows) {
      const entry = String(row["entry"]);
      found.set(entry, [
        ...(found.get(entry) ?? []),
        {
          answer: WORDS[String(row["verdict"]) as keyof typeof WORDS],
          saidBy: long(String(row["said_by"])),
          ...(row["at"] === null ? {} : { at: String(row["at"]) }),
          judgment: long(String(row["judgment"])),
          instant: String(row["instant"]),
        },
      ]);
    }
    return new Map(
      [...found].map(([entry, answers]) => [
        entry,
        answers
          .sort(
            (a, b) =>
              (a.instant === b.instant ? 0 : a.instant < b.instant ? 1 : -1) ||
              (a.judgment === b.judgment
                ? 0
                : a.judgment < b.judgment
                  ? 1
                  : -1),
          )
          .map(({ instant: _, ...answer }) => answer),
      ]),
    );
  }
}
