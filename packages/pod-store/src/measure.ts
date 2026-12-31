import type { Database } from "@cascade-runtime/runtime";

/** Below this many rows a table is left unmeasured. */
const SMALL = 64;

/**
 * Takes the statistics SQLite plans by, from a sample of each table, but none of a table with only a few rows. SQLite
 * plans for a table it has no statistics of as if it were large, and looks its rows up; told that it holds one row, it
 * reads the whole table to find it, however many rows the matcher or the person's judgments have added since.
 *
 * They only make the store faster, so a measuring that fails, as on a full disk, is undone and passed over, and what
 * SQLite holds in memory of the tables' sizes is read again: undoing leaves it as the measuring left it. When SQLite
 * has undone the whole transaction it was in, that is thrown: what was written before it is gone too.
 */
export function measure(db: Database, sql = "ANALYZE"): void {
  db.exec("SAVEPOINT measuring");
  try {
    db.exec(`PRAGMA analysis_limit=1000; ${sql}`);
    if (
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name = 'sqlite_stat1'")
        .get()
    )
      db.exec(
        `DELETE FROM sqlite_stat1 WHERE CAST(stat AS INTEGER) < ${SMALL}; ANALYZE sqlite_schema`,
      );
    db.exec("RELEASE measuring");
  } catch (error) {
    try {
      db.exec("ROLLBACK TO measuring");
      try {
        db.exec("ANALYZE sqlite_schema");
      } catch {
        db.exec("ROLLBACK TO measuring");
      }
      db.exec("RELEASE measuring");
    } catch {
      throw error;
    }
  }
}
