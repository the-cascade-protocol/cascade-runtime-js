import type { Database, NegativeStatement } from "@cascade-runtime/runtime";
import { short } from "./terms.js";

/** The property whose statement is "none known": the one statement of the scheme the `noneKnown` read is about. */
export const NONE_KNOWN_CODE = "cascade:noneKnownCode";

/**
 * The negative statements of the vocabulary's cascade:NegativeStatements, as the store keeps them: no value is `''`. When
 * they change the table, true: every entry's row says whether it is negative by the table, so the caller works them out
 * again (a store opened with no terms learns the statements from the matcher's rule list after its entries are worked out).
 */
export function keepNegatives(
  db: Database,
  statements: readonly NegativeStatement[],
): boolean {
  const wanted = statements
    .map(({ property, value }) => `${short(property)} ${value ?? ""}`)
    .sort();
  const held = db
    .prepare("SELECT property, value FROM negative_statement")
    .all()
    .map((row) => `${String(row["property"])} ${String(row["value"])}`)
    .sort();
  if (wanted.join("\n") === held.join("\n")) return false;
  db.transaction(() => {
    db.exec("DELETE FROM negative_statement");
    const put = db.prepare(
      "INSERT OR IGNORE INTO negative_statement (property, value) VALUES (?, ?)",
    );
    for (const { property, value } of statements)
      put.run(short(property), value ?? "");
  });
  return true;
}

/**
 * Whether the version `version` names (an SQL expression) states any negative statement the store keeps: a property with
 * its value, or with any value where the statement gives none. A boolean the store reads as 1 is `true`.
 */
export const statesNegative = (version: string): string =>
  `EXISTS (SELECT 1 FROM negative_statement negative
           JOIN other said ON said.subject = ${version} AND said.predicate = negative.property
             AND (negative.value = '' OR said.object = negative.value
                  OR (negative.value = 'true' AND said.object = '1')))`;

/** Whether a version is a medication request that is a proposal: a suggestion, not an order. */
export const statesProposal = (version: string): string =>
  `EXISTS (SELECT 1 FROM other proposed WHERE proposed.subject = ${version}
           AND proposed.predicate = 'cascade:medicationRequestIntent' AND proposed.object = 'proposal')`;

/** Whether a record's current version is negative (M26). */
export const negativeRecord = (record: string): string =>
  `EXISTS (SELECT 1 FROM current WHERE current.record = ${record}
             AND ${statesNegative("current.version")})`;
