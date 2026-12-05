import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { newPodSql } from "../src/node.js";
import {
  compared,
  deriveBeside,
  difference,
  FIXTURES,
  fixtureFiles,
} from "./derived.js";

/**
 * `node dist/test/check.js [words…]`: over each fixture of the vocabulary whose name holds every word, compares each
 * view with what today's runtime derives, and prints where they differ. `-v` prints the rows.
 */
const words = process.argv.slice(2).filter((word) => !word.startsWith("-"));
const verbose = process.argv.includes("-v");
const only = process.argv
  .filter((word) => word.startsWith("--only="))
  .map((word) => word.slice(7));
const vocabulary = await localVocabulary(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);
const names = [
  ...new Set(
    (await vocabulary.files.list(FIXTURES)).map(
      (path) => path.slice(FIXTURES.length).split("/")[0] ?? "",
    ),
  ),
].filter((name) => words.every((word) => name.includes(word)));
const facts = compared(only);
const failed = new Map<string, number>();
let agreed = 0;
let skipped = 0;
for (const name of names) {
  if (
    (await vocabulary.files.list(`${FIXTURES}${name}/`)).some((path) =>
      path.endsWith(".trig"),
    )
  ) {
    skipped++;
    continue;
  }
  const files = await fixtureFiles(vocabulary.files, name);
  const store = newPodSql();
  for (const [path, triples] of files) store.add(path, triples);
  store.refreshCurrent();
  // The ladder's views answer for the records asked for: all of them, to compare each step.
  store.db.exec(
    "INSERT INTO asked SELECT DISTINCT record FROM revision_of",
  );
  await deriveBeside(store, files, vocabulary.build, vocabulary.config.lens);
  for (const compared of facts) {
    let found: { missing: string[]; extra: string[] };
    try {
      found = difference(store, compared);
    } catch (error) {
      found = { missing: [`threw: ${String(error)}`], extra: [] };
    }
    if (found.missing.length + found.extra.length === 0) {
      agreed++;
      continue;
    }
    failed.set(compared.name, (failed.get(compared.name) ?? 0) + 1);
    console.log(
      `${name}: ${compared.name}: ${found.missing.length} missing, ${found.extra.length} extra`,
    );
    if (verbose) {
      for (const line of found.missing.slice(0, 8)) console.log(`  - ${line}`);
      for (const line of found.extra.slice(0, 8)) console.log(`  + ${line}`);
    }
  }
  store.db.close();
}
console.log(
  `${names.length - skipped} fixtures, ${agreed} comparisons agree, ${[...failed.values()].reduce((a, b) => a + b, 0)} differ, ${skipped} fixtures with table rows skipped`,
);
for (const [name, count] of failed) console.log(`  ${count} × ${name}`);
