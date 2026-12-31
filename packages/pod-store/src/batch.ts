import type { Database, Statement } from "@cascade-runtime/runtime";

/** The most rows one statement takes: SQLite binds at most 32,766 values to a statement, and a row has up to a dozen. */
const ROWS = 500;

/**
 * Puts rows in a table a statement at a time, not one: `head` is the statement up to its VALUES (`INSERT INTO t (a, b)
 * VALUES`), `columns` the number of values in a row. A statement takes a full batch, or a power of two of the rows left
 * after the full ones, so however many rows are put, only a few statements are made, each prepared once. Run it in a
 * transaction; gives how many rows it changed.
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
    for (let at = 0; at < rows.length;) {
      const left = rows.length - at;
      const size = left >= ROWS ? ROWS : 2 ** Math.floor(Math.log2(left));
      const batch = rows.slice(at, (at += size));
      changes += of(batch.length).run(...batch.flat()).changes;
    }
    return changes;
  };
}
