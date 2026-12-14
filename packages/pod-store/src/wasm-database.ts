// A `Database` over SQLite's own WebAssembly build, for a store kept where no native binding loads: a browser.
import type {
  Database as Connection,
  PreparedStatement,
  Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import type {
  Database,
  DatabaseRow,
  Statement,
} from "@cascade-runtime/runtime";

let loading: Promise<Sqlite3Static> | undefined;

/** SQLite's module, loaded when the first database is opened: a page that opens none loads none of it. */
export function sqlite(): Promise<Sqlite3Static> {
  loading ??= import("@sqlite.org/sqlite-wasm").then(({ default: init }) =>
    init(),
  );
  return loading;
}

/**
 * A database in memory, empty or holding the database file `image` (as `imageOf` gives it). Statements are kept by their
 * SQL and used again, and a statement still being read is never handed out twice.
 */
export function openWasmDatabase(
  sqlite3: Sqlite3Static,
  image?: Uint8Array,
): Database & { image(): Uint8Array } {
  const db = new sqlite3.oo1.DB(":memory:", "c");
  if (image !== undefined) loadImage(sqlite3, db, image);
  db.exec("PRAGMA temp_store=MEMORY");
  const idle = new Map<string, PreparedStatement[]>();
  const take = (sql: string): PreparedStatement =>
    idle.get(sql)?.pop() ?? db.prepare(sql);
  const give = (sql: string, statement: PreparedStatement): void => {
    statement.reset(true);
    const free = idle.get(sql);
    if (free === undefined) idle.set(sql, [statement]);
    else free.push(statement);
  };
  /** Runs `use` on a statement bound to `parameters`, and gives the statement back whatever `use` does. */
  const using = <T>(
    sql: string,
    parameters: readonly unknown[],
    use: (statement: PreparedStatement) => T,
  ): T => {
    const statement = take(sql);
    try {
      if (parameters.length > 0) statement.bind(parameters as never);
      return use(statement);
    } finally {
      give(sql, statement);
    }
  };
  const row = (statement: PreparedStatement): DatabaseRow =>
    statement.get({}) as DatabaseRow;
  let depth = 0;
  /** Whether no transaction is open: none `transaction` began, nor a savepoint the caller made. */
  const outside = () => sqlite3.capi.sqlite3_get_autocommit(db) !== 0;
  return {
    prepare(sql): Statement {
      // Compiled now, so SQL that does not compile throws here, as it does on Node.
      give(sql, take(sql));
      return {
        all: (...parameters) =>
          using(sql, parameters, (statement) => {
            const rows: DatabaseRow[] = [];
            while (statement.step()) rows.push(row(statement));
            return rows;
          }),
        *iterate(...parameters) {
          const statement = take(sql);
          try {
            if (parameters.length > 0) statement.bind(parameters as never);
            while (statement.step()) yield row(statement);
          } finally {
            give(sql, statement);
          }
        },
        get: (...parameters) =>
          using(sql, parameters, (statement) =>
            statement.step() ? row(statement) : undefined,
          ),
        columns: () =>
          using(sql, [], (statement) => statement.getColumnNames()),
        run: (...parameters) =>
          using(sql, parameters, (statement) => {
            statement.step();
            return { changes: Number(db.changes()) };
          }),
      };
    },
    exec: (sql) => void db.exec(sql),
    // Work inside a transaction, or a savepoint the caller made, runs in a savepoint, as better-sqlite3's do on Node.
    transaction<T>(work: () => T): T {
      const savepoint = `nested_${depth}`;
      const outer = outside();
      db.exec(outer ? "BEGIN" : `SAVEPOINT ${savepoint}`);
      depth += 1;
      let done: T;
      try {
        done = work();
      } catch (error) {
        depth -= 1;
        try {
          db.exec(
            outer
              ? "ROLLBACK"
              : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`,
          );
        } catch (undoing) {
          // SQLite rolled the whole transaction back itself (on SQLITE_FULL, IOERR, NOMEM or BUSY), the savepoint with
          // it: there is nothing to take back, and the work's own error is the one thrown.
          if (!outside()) throw undoing;
        }
        throw error;
      }
      depth -= 1;
      try {
        db.exec(outer ? "COMMIT" : `RELEASE ${savepoint}`);
      } catch (error) {
        // A commit that fails leaves the transaction open: take it back, so the next one starts clean.
        if (outer) db.exec("ROLLBACK");
        throw error;
      }
      return done;
    },
    close() {
      for (const statements of idle.values())
        for (const statement of statements) statement.finalize();
      idle.clear();
      db.close();
    },
    image: () => sqlite3.capi.sqlite3_js_db_export(db),
  };
}

/** Puts the database file `image` in place of the connection's empty main database, resizable as it grows. */
function loadImage(
  sqlite3: Sqlite3Static,
  db: Connection,
  image: Uint8Array,
): void {
  const { capi, wasm } = sqlite3;
  const pointer = wasm.allocFromTypedArray(image);
  const rc = capi.sqlite3_deserialize(
    db,
    "main",
    pointer,
    image.byteLength,
    image.byteLength,
    capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
  );
  db.checkRc(rc);
}
