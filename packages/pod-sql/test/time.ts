import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodSql } from "../src/index.js";

/**
 * `node dist/test/time.js <database file> <sql> [parameter…]`: runs the statement three times over a database
 * `load-pod` made and prints its rows' count and each run's milliseconds; `--plan` prints the query plan.
 */
const [, , path, sql, ...parameters] = process.argv;
if (path === undefined || sql === undefined)
  throw new Error("usage: time <database file> <sql> [parameter…]");
const plan = parameters.includes("--plan");
const given = parameters.filter((each) => each !== "--plan");
const store = new PodSql(openDatabase(path));
if (plan)
  for (const row of store.rows(`EXPLAIN QUERY PLAN ${sql}`, ...given))
    console.log(`  ${String(row.detail)}`);
const times: number[] = [];
let rows = 0;
for (let run = 0; run < 3; run++) {
  const started = performance.now();
  rows = store.rows(sql, ...given).length;
  times.push(performance.now() - started);
}
console.log(
  `${rows} rows; ms: ${times.map((ms) => ms.toFixed(1)).join(", ")}`,
);
store.db.close();
