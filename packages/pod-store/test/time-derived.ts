import { CurrentRevisions } from "../src/index.js";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { derivedSql, Entries } from "../src/node.js";

/**
 * `node dist/test/time-derived.js <database>`, a tool, not a test: over a database load-pod.js wrote, how long the current
 * revisions and the entries take worked out for the whole pod, and then again for one record of the largest entry, as
 * after a write that touched it.
 */
const [, , path] = process.argv;
if (path === undefined) throw new Error("name a database load-pod.js wrote");
const store = { db: openDatabase(path) };
store.db.exec(derivedSql());
const timed = (what: string, work: () => void): void => {
  const since = performance.now();
  work();
  console.log(`${what}: ${(performance.now() - since).toFixed(1)} ms`);
};
const current = new CurrentRevisions(store.db);
const entries = new Entries(store.db);
const count = (sql: string): unknown => store.db.prepare(sql).get()?.["n"];
console.log(
  `records: ${String(count("SELECT count(*) AS n FROM record"))}, revisions: ${String(count("SELECT count(*) AS n FROM revision"))}`,
);
timed("current revisions, every record", () => current.workOutAll());
timed("entries, every record", () => entries.workOutAll());
const largest = store.db
  .prepare(
    "SELECT entry, count(*) AS n, min(record) AS record FROM entry_member GROUP BY entry ORDER BY n DESC LIMIT 1",
  )
  .get();
console.log(`largest entry: ${String(largest?.["n"])} records`);
const record = String(largest?.["record"]);
timed("current revision, one record", () => current.workOut([record]));
timed("entries, one record of the largest entry", () =>
  entries.workOut([record]),
);
store.db.close();
