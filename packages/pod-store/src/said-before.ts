import type { Database } from "@cascade-runtime/runtime";
import { CurrentRevisions, PUT_IN } from "./current.js";

/** The verdicts of the judgments the review reads by what their person had seen. */
const VERDICTS = [
  "cascade:Same",
  "cascade:Different",
  "cascade:Separate",
  "cascade:Acknowledged",
];

/**
 * The SQL of whether `judgment` was put in after it was said and covers one of `members` no more: over the rows that `markSaidBefore`
 * writes. Both are SQL of the query it is put in.
 */
export const IS_SAID_BEFORE = (
  judgment: string,
  ...members: readonly string[]
): string =>
  `EXISTS (SELECT 1 FROM temp.said_before early WHERE early.judgment = ${judgment}
           ${members.length === 0 ? "" : `AND early.member IN (${members.join(", ")})`})`;

/**
 * Marks each Same, Different, Separate and Acknowledged that a person's words were put into the pod as after they were said (D1a), with
 * each record it names whose state now its sources may have given since (the vocabulary's cascade:mayPrecedeStateOf,
 * queries/derivations/copied-answers-that-may-precede-a-state.rq, N16): one the pod holds in two states, or in one of a later
 * day or of none (`CurrentRevisions.ofOneState`), and each where no one knows the day it was said. Those are in `temp.said_before` until
 * it is called again.
 */
export function markSaidBefore(db: Database): void {
  db.exec(
    `CREATE TEMP TABLE IF NOT EXISTS said_before (judgment TEXT, member TEXT, PRIMARY KEY (judgment, member)) WITHOUT ROWID;
     DELETE FROM temp.said_before`,
  );
  const named = db
    .prepare(
      `SELECT judgment.iri, member.member, coalesce(judgment.generated_at_instant, '') AS said
       FROM persons_judgment judgment
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri
       CROSS JOIN current ON current.record = member.member AND current.version IS NOT NULL
       WHERE judgment.verdict IN (${VERDICTS.map((each) => `'${each}'`).join(", ")}) AND ${PUT_IN}`,
    )
    .all()
    .map((row) => ({
      judgment: String(row["iri"]),
      record: String(row["member"]),
      said: String(row["said"]),
    }));
  if (named.length === 0) return;
  const covered = new Set(
    new CurrentRevisions(db).ofOneState(
      named.filter(({ said }) => said !== ""),
    ),
  );
  db.prepare(
    `INSERT OR IGNORE INTO temp.said_before (judgment, member)
     SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)`,
  ).run(
    JSON.stringify(
      named
        .filter((each) => !covered.has(each))
        .map(({ judgment, record }) => [judgment, record]),
    ),
  );
}
