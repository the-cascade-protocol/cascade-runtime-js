import type { Database } from "@cascade-runtime/runtime";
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

/** The verdict by which a person says they no longer take a medication. */
export const STOPPED_TAKING = "cascade:StoppedTaking";

export type TakingWord = (typeof WORDS)[keyof typeof WORDS];

/** One answer that stands over a member of an entry: the judgment and its person by full name, `at` as the pod states it. */
export interface TakingAnswered {
  readonly answer: TakingWord;
  readonly saidBy: string;
  readonly at: string;
  readonly judgment: string;
}

/** The SQL condition that a record's current revision came from a document the `judgment` was shown from, if from any (N16). */
const AS_SHOWN = (record: string): string =>
  `NOT EXISTS (SELECT 1 FROM current
               JOIN revision_document given ON given.revision = current.revision
               WHERE current.record = ${record}
                 AND NOT EXISTS (SELECT 1 FROM judgment_derived_from shown
                                 WHERE shown.judgment = judgment.iri AND shown.source = given.document))`;

/** An answer that stands over an entry of a question (src/taking-questions.ts). */
export interface QuestionAnswer {
  readonly verdict: string;
  /** The instant it was given. */
  readonly at: string;
  /** The records of the question it names. */
  readonly named: ReadonlySet<string>;
  /** Of those, the ones that are as they were shown (N16): whose source said nothing new since. */
  readonly shown: ReadonlySet<string>;
}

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
  constructor(readonly db: Database) {}

  /** The answers that stand over any of each question's entries, the newest of them first; a question with none is not there. */
  to<Asked extends Pick<Question, "entries" | "records">>(
    questions: readonly Asked[],
  ): ReadonlyMap<Asked, readonly QuestionAnswer[]> {
    if (questions.length === 0) return new Map();
    const standing = new Map<string, Set<string>>();
    const given = new Map<
      string,
      { verdict: string; at: string; shown: Set<string> }
    >();
    for (const row of this.db
      .prepare(
        `SELECT member.entry, member.record, judgment.iri AS judgment, judgment.verdict,
                coalesce(judgment.generated_at_instant, '') AS at, ${AS_SHOWN("member.record")} AS as_shown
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
        shown: new Set<string>(),
      };
      given.set(judgment, answer);
      if (Number(row["as_shown"]) === 1)
        answer.shown.add(String(row["record"]));
    }
    if (given.size === 0) return new Map();
    const named = new Map<string, Set<string>>();
    const held = new Map<string, Set<string>>();
    for (const row of this.db
      .prepare(
        `SELECT judgment.iri AS judgment, answered.member AS record, ${AS_SHOWN("answered.member")} AS as_shown
         FROM json_each(?) wanted
         CROSS JOIN judgment ON judgment.iri = wanted.value
         CROSS JOIN judgment_member answered ON answered.judgment = judgment.iri`,
      )
      .all(JSON.stringify([...given.keys()]))) {
      const [judgment, record] = [
        String(row["judgment"]),
        String(row["record"]),
      ];
      named.set(judgment, (named.get(judgment) ?? new Set()).add(record));
      if (Number(row["as_shown"]) === 1)
        held.set(judgment, (held.get(judgment) ?? new Set()).add(record));
    }
    return new Map(
      questions.flatMap((question) => {
        const { entries, records } = question;
        const own = new Set([...entries.values()].flatMap((of) => [...of]));
        const answers = [
          ...new Set(
            [...entries.keys()].flatMap((entry) => [
              ...(standing.get(entry) ?? []),
            ]),
          ),
        ]
          .map((judgment) => ({ judgment, ...given.get(judgment)! }))
          .sort((a, b) =>
            a.at === b.at
              ? long(a.judgment) < long(b.judgment)
                ? 1
                : -1
              : a.at < b.at
                ? 1
                : -1,
          );
        return answers.length === 0
          ? []
          : [
              [
                question,
                answers.map(({ judgment, verdict, at, shown }) => ({
                  verdict,
                  at,
                  named: new Set(
                    records.filter((each) => named.get(judgment)?.has(each)),
                  ),
                  // A record of one of the entries where the answer stands on it; of a list of another, where it names it.
                  shown: new Set(
                    records.filter((each) =>
                      own.has(each)
                        ? shown.has(each)
                        : held.get(judgment)?.has(each),
                    ),
                  ),
                })),
              ] as const,
            ];
      }),
    );
  }

  /** The instant the current revision of each of the records was brought into the pod. */
  broughtAt(records: readonly string[]): ReadonlyMap<string, string> {
    return new Map(
      this.db
        .prepare(
          `SELECT current.record, revision.generated_at_instant AS at FROM json_each(?) wanted
           CROSS JOIN current ON current.record = wanted.value
           CROSS JOIN revision ON revision.iri = current.revision AND revision.generated_at_instant IS NOT NULL`,
        )
        .all(JSON.stringify(records))
        .map((row) => [String(row["record"]), String(row["at"])]),
    );
  }

  /** Each entry's answers, newest first: the later `at`, and of two at one instant the greater judgment's full name. */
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
           AND judgment.verdict IN (${verdicts.map(() => "?").join(", ")}) AND judgment.generated_at IS NOT NULL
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
          at: String(row["at"]),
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
          .map(({ answer, saidBy, at, judgment }) => ({
            answer,
            saidBy,
            at,
            judgment,
          })),
      ]),
    );
  }
}
