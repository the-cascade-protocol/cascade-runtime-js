import type { Database } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";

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
  ran: { sql: string; values: unknown[] }[];
} {
  let runs = 0;
  let rows = 0;
  const ran: { sql: string; values: unknown[] }[] = [];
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
                      ran.push({ sql, values: bound });
                      const found = member.apply(each, bound);
                      rows += Array.isArray(found) ? found.length : 1;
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
