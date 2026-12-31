import type { Database } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";
import { EntryCalls } from "../src/node.js";

/**
 * How many statements `read` runs on `store`: `read` is handed the store's database, which counts each statement it
 * runs by `all` or `get`.
 */
export function statementsRun(
  store: PodStore,
  read: (db: Database) => void,
): number {
  return statementsRead(store, read).runs;
}

/**
 * How many statements `read` runs on `store`, how many rows they return, and each one's SQL with the values it was run
 * with, by `all` or `get`.
 */
export function statementsRead(
  store: PodStore,
  read: (db: Database) => void,
): {
  runs: number;
  rows: number;
  ran: { sql: string; values: unknown[]; rows: number }[];
} {
  let runs = 0;
  let rows = 0;
  const ran: { sql: string; values: unknown[]; rows: number }[] = [];
  const spied = new Proxy(store.db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql: string) => {
            const statement = target.prepare(sql);
            return new Proxy(statement, {
              get: (each, name) => {
                const member = Reflect.get(each, name);
                if (typeof member !== "function") return member;
                return name === "all" || name === "get"
                  ? (...bound: never[]) => {
                      runs++;
                      const found = member.apply(each, bound);
                      const count = Array.isArray(found) ? found.length : 1;
                      ran.push({ sql, values: bound, rows: count });
                      rows += count;
                      return found;
                    }
                  : member.bind(each);
              },
            });
          }
        : Reflect.get(target, key).bind?.(target),
  });
  read(spied);
  return { runs, rows, ran };
}

/** `db`, and how many statements were run on it, reads and writes, since `runs` was last asked. */
export function counting(db: Database): { db: Database; runs: () => number } {
  let runs = 0;
  return {
    db: {
      ...db,
      prepare(sql) {
        const statement = db.prepare(sql);
        return {
          ...statement,
          all: (...bound) => (runs++, statement.all(...bound)),
          get: (...bound) => (runs++, statement.get(...bound)),
          run: (...bound) => (runs++, statement.run(...bound)),
        };
      },
    },
    runs: () => {
      const since = runs;
      runs = 0;
      return since;
    },
  };
}

/**
 * How many statements a call of an `EntryCalls` runs on `store`, the ones its constructor runs not counted: `use` is handed
 * calls on the store's database, which counts each statement they run by `all` or `get`.
 */
export function statementsOfCall(
  store: PodStore,
  use: (calls: EntryCalls) => void,
): number {
  return (
    statementsRun(store, (db) => use(new EntryCalls(db))) -
    statementsRun(store, (db) => void new EntryCalls(db))
  );
}
