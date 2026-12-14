import type { Database } from "@cascade-runtime/runtime";
import { Entries, type Lens } from "./entries.js";
import { TableRows } from "./tables.js";

/** The export lens's judgments and entries (the vocabulary's queries/lenses/export.rq). */
export const EXPORT: Lens = {
  judgments: "export_judgment",
  members: "export_member",
};

/** The matcher's justifications the export lens counts: the same code, or code and date, or code and period. */
const PLAIN = new Set([
  "cascade:SameCode",
  "cascade:SameCodeAndDate",
  "cascade:SameCodeAndPeriod",
]);

/**
 * Works out the export lens over the whole store, read when records are sent elsewhere rather than kept up at each
 * write: the matcher judgments the everyday lens counts that this lens does not, and the entries it then makes.
 *
 * A matcher judgment the everyday lens counts is dropped when it rests on any other justification; when it was made
 * with a reference version that is not its series' current version (M10), even if the current version joins its
 * members, which the everyday lens accepts (M7); or when no assertion of it that stands is under a rule list version
 * whose row for its rule carries the query hash of a current rule list version's row for it. That last the everyday
 * lens checks too, by a recheck; this lens checks it itself, so that it needs none.
 */
export function workOutExport(db: Database): void {
  const tables = new TableRows(db);
  const judgments = db
    .prepare(
      `SELECT judgment.iri, judgment.justification, judgment.matcher_rule AS rule FROM counting_judgment judgment
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher'`,
    )
    .all();
  const used = db.prepare(
    `SELECT used.source FROM judgment_derived_from used
     JOIN version ON version.iri = used.source
     WHERE used.judgment = ?
       AND (EXISTS (SELECT 1 FROM record WHERE record.iri = version.record AND record.kind = 'cascade:ReferenceSeries')
         OR EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = version.record AND is_a.class = 'cascade:ReferenceSeries'))`,
  );
  // The query hash each rule list version's row for the rule carries, and those the judgment's standing assertions are under.
  const rowsFor = db.prepare(
    `SELECT row.object AS version, hash.object AS hash FROM other rule
     JOIN other row ON row.subject = rule.subject AND row.predicate = 'cascade:rowOfRuleListVersion'
     JOIN other hash ON hash.subject = rule.subject AND hash.predicate = 'cascade:queryHash'
     WHERE rule.predicate = 'cascade:matcherRule' AND rule.object = ?`,
  );
  const assertedUnder = db.prepare(
    `SELECT assertion.rule_list_version AS version FROM matcher_assertion assertion
     WHERE assertion.judgment = ? AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri)`,
  );
  const runsItsQuery = (iri: string, rule: string): boolean => {
    const rows = rowsFor.all(rule).map((row) => ({
      version: String(row["version"]),
      hash: String(row["hash"]),
    }));
    const now = new Set(
      rows
        .filter(({ version }) => tables.current(version))
        .map(({ hash }) => hash),
    );
    const under = new Set(
      assertedUnder.all(iri).map((row) => String(row["version"])),
    );
    return rows.some(
      ({ version, hash }) => under.has(version) && now.has(hash),
    );
  };
  const drop = db.prepare(
    "INSERT OR IGNORE INTO export_dropped (judgment) VALUES (?)",
  );
  db.transaction(() => {
    db.exec("DELETE FROM export_dropped");
    for (const row of judgments) {
      const iri = String(row["iri"]);
      const plain = PLAIN.has(String(row["justification"]));
      const stale = used
        .all(iri)
        .some((each) => !tables.current(String(each["source"])));
      if (!plain || stale || !runsItsQuery(iri, String(row["rule"])))
        drop.run(iri);
    }
  });
  new Entries(db, EXPORT).workOutAll();
}
