import { existsSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OxigraphStore, type Triple } from "@cascade-runtime/runtime";
import {
  archivedFiles,
  findRoot,
  FolderFiles,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { newPodSql } from "../src/node.js";
import { ADDRESS } from "./derived.js";

/**
 * `node dist/test/load-pod.js <pod folder> <database file>`: reads every file of a pod on disk that a build loads,
 * but those a build writes, into a new database, and says how long each part took.
 */
const [, , folder, path] = process.argv;
if (folder === undefined || path === undefined)
  throw new Error("usage: load-pod <pod folder> <database file>");
for (const suffix of ["", "-wal", "-shm"])
  if (existsSync(path + suffix)) rmSync(path + suffix);
const vocabulary = await localVocabulary(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);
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
const parsed: (readonly [string, Triple[]])[] = [];
for (const each of paths) {
  const bytes = await files.read(each);
  if (bytes === undefined) throw new Error(`${each} is gone`);
  parsed.push([each, await parser.parse(bytes, ADDRESS + each)] as const);
}
console.log(
  `read and parsed ${paths.length} files in ${Math.round(performance.now() - started)} ms`,
);
started = performance.now();
const store = newPodSql(path);
store.db.transaction(() => {
  for (const [each, triples] of parsed) store.add(each, triples);
});
store.db.exec("ANALYZE");
const refreshing = performance.now();
store.refreshCurrent();
console.log(
  `worked out every current revision in ${Math.round(performance.now() - refreshing)} ms`,
);
const [count] = store.rows("SELECT count(*) AS n FROM statement");
console.log(
  `inserted ${count?.n} statements in ${Math.round(performance.now() - started)} ms`,
);
store.db.close();
