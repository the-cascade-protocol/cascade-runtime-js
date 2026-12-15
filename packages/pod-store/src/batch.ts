import type { Database, Statement } from "@cascade-runtime/runtime";

/** The most rows one statement takes: SQLite binds at most 32,766 values to a statement, and a row has up to a dozen. */
const ROWS = 500;

/**
 * Puts rows in a table a statement at a time, not one: `head` is the statement up to its VALUES (`INSERT INTO t (a, b)
 * VALUES`), `columns` the number of values in a row, and the statements it makes, for a full batch and for each shorter
 * one the last takes, are prepared once. Run it in a transaction; gives how many rows it changed.
 */
export function inserter(
  db: Database,
  head: string,
  columns: number,
  tail = "",
): (rows: readonly (readonly unknown[])[]) => number {
  const statements = new Map<number, Statement>();
  const of = (rows: number): Statement => {
    let statement = statements.get(rows);
    if (statement === undefined) {
      const row = `(${Array<string>(columns).fill("?").join(", ")})`;
      statement = db.prepare(
        `${head} ${Array<string>(rows).fill(row).join(", ")} ${tail}`,
      );
      statements.set(rows, statement);
    }
    return statement;
  };
  return (rows) => {
    let changes = 0;
    for (let at = 0; at < rows.length; at += ROWS) {
      const batch = rows.slice(at, at + ROWS);
      changes += of(batch.length).run(...batch.flat()).changes;
    }
    return changes;
  };
}
