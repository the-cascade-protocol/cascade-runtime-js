import type { Database } from "@cascade-runtime/runtime";
import { long } from "./terms.js";

/**
 * The SQL condition, over a `member` of `entry_member` and a `judgment` of an answer that holds it, that the answer
 * stands on the member's entry: it is the entry of the answer's first member, or no Different parts the member from that
 * entry. An answer over records that were never joined stands on each of their entries; one over records a Different
 * has put in two entries stands on one.
 */
export const ANSWER_STANDS = `(member.entry = (SELECT first.entry FROM judgment_member held
                         CROSS JOIN entry_member first ON first.record = held.member
                         WHERE held.judgment = judgment.iri ORDER BY held.member LIMIT 1)
     OR NOT EXISTS (SELECT 1 FROM entry_member mate
                    CROSS JOIN counting_judgment apart ON apart.verdict = 'cascade:Different'
                    CROSS JOIN judgment_member side ON side.judgment = apart.iri AND side.member = member.record
                    CROSS JOIN judgment_member other ON other.judgment = apart.iri AND other.member = mate.record
                    WHERE mate.entry = (SELECT first.entry FROM judgment_member held
                                         CROSS JOIN entry_member first ON first.record = held.member
                                         WHERE held.judgment = judgment.iri ORDER BY held.member LIMIT 1)
                      AND (apart.from_member IS NULL OR apart.from_member IN (side.member, other.member))))`;

/** The word each verdict that answers "are you taking this?" is given as (the vocabulary's runtime/lifecycle.feature, L3). */
const WORDS = {
  "cascade:Taking": "taking",
  "cascade:StoppedTaking": "stoppedTaking",
  "cascade:NotSureIfTaking": "notSureIfTaking",
} as const;

/** The verdicts that answer it, as the store names them. */
export const TAKING_VERDICTS: readonly string[] = Object.keys(WORDS);

export type TakingWord = (typeof WORDS)[keyof typeof WORDS];

/** One answer that stands over a member of an entry: the judgment and its person by full name, `at` as the pod states it. */
export interface TakingAnswered {
  readonly answer: TakingWord;
  readonly saidBy: string;
  readonly at: string;
  readonly judgment: string;
}

/**
 * The answers to "are you taking this?" over the records of entries, as the vocabulary's queries/reads/entry.rq gives
 * them: each a person's judgment of one of the three verdicts that stands (`persons_judgment`: no act took it back and
 * no judgment that no act took back replaces it) and names a member of the entry. One lookup of the entry's members
 * through `entry_member_entry`, `judgment_member_member` and the judgment's key.
 *
 * An answer said over records that a later Different has put in two entries stands on one: the entry that holds the
 * answer's first member, the least of the records it names that an entry holds, which is the entry that kept the name
 * the answer was said over, since an entry is named from its least record (vocabulary#753, item 5). The entry the other
 * records went to asks again. An answer over records that were never in one entry stands on each (`ANSWER_STANDS`).
 */
export class TakingAnswers {
  constructor(readonly db: Database) {}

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
