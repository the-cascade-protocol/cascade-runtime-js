import type { Database } from "@cascade-runtime/runtime";

/** Below this many rows a table is left unmeasured. */
const SMALL = 64;

/**
 * Takes the statistics SQLite plans by, from a sample of each table, but none of a table with only a few rows. SQLite
 * plans for a table it has no statistics of as if it were large, and looks its rows up; told that it holds one row, it
 * reads the whole table to find it, however many rows the matcher or the person's judgments have added since.
 */
export function measure(db: Database, sql = "ANALYZE"): void {
  db.exec(`PRAGMA analysis_limit=1000; ${sql}`);
  if (
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'").get()
  )
    db.exec(
      `DELETE FROM sqlite_stat1 WHERE CAST(stat AS INTEGER) < ${SMALL}; ANALYZE sqlite_schema`,
    );
}
