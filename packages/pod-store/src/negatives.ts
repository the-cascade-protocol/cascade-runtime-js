import type { Database, NegativeStatement } from "@cascade-runtime/runtime";
import { short } from "./terms.js";

/** The property whose statement is "none known": the one statement of the scheme the `noneKnown` read is about. */
export const NONE_KNOWN_CODE = "cascade:noneKnownCode";

/** The rows of `negative_statement` that say the statements: one for each class a statement applies to, `''` for all. */
const rowsOf = (statements: readonly NegativeStatement[]) =>
  statements.flatMap(({ property, value, classes }) =>
    (classes === undefined ? [""] : classes.map(short)).map(
      (kind) => [short(property), value ?? "", kind] as const,
    ),
  );

/**
 * The negative statements of the vocabulary's cascade:NegativeStatements, as the store keeps them: no value is `''`. When
 * they change the table, true: every entry's row says whether it is negative by the table, so the caller works them out
 * again (a store opened with no terms learns the statements from the matcher's rule list after its entries are worked out).
 */
export function keepNegatives(
  db: Database,
  statements: readonly NegativeStatement[],
): boolean {
  const rows = rowsOf(statements);
  const wanted = rows.map((row) => row.join(" ")).sort();
  const held = db
    .prepare("SELECT property, value, kind FROM negative_statement")
    .all()
    .map((row) =>
      [row["property"], row["value"], row["kind"]].map(String).join(" "),
    )
    .sort();
  if (wanted.join("\n") === held.join("\n")) return false;
  db.transaction(() => {
    db.exec("DELETE FROM negative_statement");
    const put = db.prepare(
      "INSERT OR IGNORE INTO negative_statement (property, value, kind) VALUES (?, ?, ?)",
    );
    for (const row of rows) put.run(...row);
  });
  return true;
}

/** Whether the statement `said` is one that the row `negative` says is negative. */
const IS_NEGATIVE = `said.predicate = negative.property
             AND (negative.value = '' OR said.object = negative.value
                  OR (negative.value = 'true' AND said.object = '1'))`;

/**
 * The negative statements (`statesNegative`) the versions of the tables joined before it state, as joins that go from
 * each version: a row for each, the statement in `said` and what makes it negative in `negative`.
 */
export const negativesStated = (version: string, kind: string): string =>
  `CROSS JOIN other said INDEXED BY other_subject ON said.subject = ${version}
   CROSS JOIN negative_statement negative ON ${IS_NEGATIVE} AND negative.kind IN ('', ${kind})`;

/**
 * The rows of the negative statements the version `version` names states, of a record of the class `kind` names (both SQL
 * expressions): a property with its value, or with any value where the statement gives none. A boolean the store reads as
 * 1 is `true`. `where` narrows the statements asked about.
 */
export const statesNegative = (
  version: string,
  kind: string,
  where = "TRUE",
): string =>
  `EXISTS (SELECT 1 FROM negative_statement negative
           JOIN other said ON said.subject = ${version} AND ${IS_NEGATIVE}
           WHERE negative.kind IN ('', ${kind}) AND (${where}))`;

/** The statement that makes a medication request a proposal: a suggestion, not an order. */
export const INTENT = "cascade:medicationRequestIntent";
export const PROPOSAL = "proposal";

/** Whether a version is a medication request that is a proposal. */
export const statesProposal = (version: string): string =>
  `EXISTS (SELECT 1 FROM other proposed WHERE proposed.subject = ${version}
           AND proposed.predicate = '${INTENT}' AND proposed.object = '${PROPOSAL}')`;

/**
 * Of the negative statements, those that say no beside a record that says yes (`says-no`, C6h: refuted, stated as absent, not
 * done, none known), which an entry of the two is marked with and the review asks about. For `statesNegative`'s `where`.
 */
export const SAYS_NO = `negative.property IN ('cascade:statedAbsent', '${NONE_KNOWN_CODE}')
  OR (negative.property, negative.value) IN (VALUES ('cascade:verificationStatus', 'refuted'), ('cascade:workflowStatus', 'not-done'))`;

/** Whether a record's current version is negative (M26). */
export const negativeRecord = (record: string, where = "TRUE"): string =>
  `EXISTS (SELECT 1 FROM current JOIN record held ON held.iri = current.record
           WHERE current.record = ${record} AND ${statesNegative("current.version", "held.kind", where)})`;
