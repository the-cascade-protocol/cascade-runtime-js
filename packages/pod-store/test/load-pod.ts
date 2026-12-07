import { existsSync, rmSync, statSync } from "node:fs";
import { OxigraphStore, type Triple } from "@cascade-runtime/runtime";
import { archivedFiles, FolderFiles } from "@cascade-runtime/runtime/node";
import type { PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { ADDRESS, fixtureFiles, fixtureNames, vocabulary } from "./fixtures.js";

/**
 * `node dist/test/load-pod.js <pod folder> <database file>` loads every file of a pod on disk that a build loads,
 * but those a build writes, into a new database. `node dist/test/load-pod.js --fixtures` loads every fixture of the
 * vocabulary into one database in memory. Both say how many statements each table holds, which properties are left
 * in `other`, and whether what comes back out is what went in.
 */
const [, , folder, path] = process.argv;
const ms = (since: number): string =>
  `${Math.round(performance.now() - since)} ms`;

/** How many statements each table and `other` hold, added to the counts so far. */
function counted(
  store: PodStore,
  tables: Map<string, number>,
  left: Map<string, number>,
): void {
  const add = (to: Map<string, number>, key: string, n: unknown): void => {
    to.set(key, (to.get(key) ?? 0) + Number(n));
  };
  const names = store.layout.flatMap(({ name, repeating }) => [
    name,
    ...repeating.map((each) => each.name),
  ]);
  for (const table of [...names, "is_a"])
    add(
      tables,
      table,
      store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.["n"],
    );
  for (const row of store.db
    .prepare("SELECT predicate, count(*) AS n FROM other GROUP BY predicate")
    .all())
    add(left, String(row["predicate"]), row["n"]);
}

function report(
  statements: number,
  tables: ReadonlyMap<string, number>,
  left: ReadonlyMap<string, number>,
): void {
  const other = [...left.values()].reduce((sum, n) => sum + n, 0);
  const classes = tables.get("is_a") ?? 0;
  console.log(
    `${statements} statements: ${statements - other - classes} in columns, ${classes} in is_a, ${other} in other (${((100 * other) / statements).toFixed(1)}%)`,
  );
  for (const [table, rows] of tables)
    console.log(`  ${table.padEnd(24)} ${rows} rows`);
  console.log("left in other, by property:");
  for (const [predicate, n] of [...left].sort(
    ([a, m], [b, n]) => n - m || a.localeCompare(b),
  ))
    console.log(`  ${String(n).padStart(7)} ${predicate}`);
}

const tables = new Map<string, number>();
const left = new Map<string, number>();
if (folder === "--fixtures") {
  let statements = 0;
  // Each fixture is a pod of its own: the same names mean other things in the next.
  for (const name of await fixtureNames(vocabulary.files)) {
    const store = newPodStore();
    for (const [each, triples] of await fixtureFiles(vocabulary.files, name)) {
      store.load(each, triples);
      statements += triples.length;
    }
    counted(store, tables, left);
    store.db.close();
  }
  report(statements, tables, left);
} else {
  if (folder === undefined || path === undefined)
    throw new Error(
      "usage: load-pod <pod folder> <database file> | --fixtures",
    );
  for (const suffix of ["", "-wal", "-shm"])
    if (existsSync(path + suffix)) rmSync(path + suffix);
  const files = archivedFiles(
    new FolderFiles(folder),
    vocabulary.layout,
    () => new OxigraphStore(),
  );
  const rebuilt = new Set(vocabulary.layout.rebuilt);
  const paths = (await files.list("")).filter(
    (each) => vocabulary.layout.loads(each) && !rebuilt.has(each),
  );
  let started = performance.now();
  const parser = new OxigraphStore();
  const parsed = new Map<string, Triple[]>();
  for (const each of paths) {
    const bytes = await files.read(each);
    if (bytes === undefined) throw new Error(`${each} is gone`);
    parsed.set(each, await parser.parse(bytes, ADDRESS + encodeURI(each)));
  }
  console.log(`read and parsed ${paths.length} files in ${ms(started)}`);
  started = performance.now();
  const store = newPodStore(path);
  store.db.transaction(() => {
    for (const [each, triples] of parsed) store.load(each, triples);
  });
  console.log(`loaded in ${ms(started)}`);
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  console.log(`database: ${(statSync(path).size / 1e6).toFixed(1)} MB`);
  counted(store, tables, left);
  report(
    [...parsed.values()].reduce((sum, triples) => sum + triples.length, 0),
    tables,
    left,
  );
  started = performance.now();
  const found = await differences(store, parsed);
  console.log(
    `came back out ${found.length === 0 ? "as it went in" : `with ${found.length} differences`} (${ms(started)})`,
  );
  for (const each of found.slice(0, 20)) console.log(`  ${each}`);
  store.db.close();
}
