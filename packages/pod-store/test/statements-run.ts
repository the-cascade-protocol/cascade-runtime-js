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
  let runs = 0;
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
                  ? (...bound: never[]) => (runs++, member.apply(each, bound))
                  : member.bind(each);
              },
            });
          }
        : Reflect.get(target, key).bind?.(target),
  });
  read(spied);
  return runs;
}
