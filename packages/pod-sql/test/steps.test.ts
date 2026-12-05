import assert from "node:assert/strict";
import { dirname } from "node:path";
import { describe, it } from "node:test";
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
 * Two fixtures state `a cascade:Record` of a thing with no revision and no version, a class today's derivations give
 * and no file of a pod states; the records table does not take a stated one, so it leaves those things out of `left out`.
 */
const STATES_A_DERIVED_CLASS = new Set([
  "a-later-run-asserts-a-held-judgment-under-a-new-version",
  "a-run-lists-the-judgments-it-filed",
]);

const vocabulary = await localVocabulary(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);
const names: string[] = [];
for (const path of await vocabulary.files.list(FIXTURES)) {
  const name = path.slice(FIXTURES.length).split("/")[0] ?? "";
  // A fixture with table rows needs the matcher's own queries (M7), which the spike does not carry.
  if (path.endsWith(".trig")) names.push(`!${name}`);
  else if (!names.includes(name)) names.push(name);
}
const skipped = new Set(
  names.filter((name) => name.startsWith("!")).map((name) => name.slice(1)),
);
const fixtures = names.filter(
  (name) => !name.startsWith("!") && !skipped.has(name),
);

/** Every row of every table a refresh fills, as text. */
function worked(store: ReturnType<typeof newPodSql>): string[] {
  const tables = store
    .rows(
      "SELECT name FROM sqlite_schema WHERE type = 'view' AND substr(name, -11) = '_worked_out' ORDER BY rowid",
    )
    .map(({ name }) => String(name).slice(0, -"_worked_out".length));
  return tables.flatMap((table) =>
    store
      .rows(`SELECT * FROM ${table}`)
      .map((row) => `${table}: ${Object.values(row).join(" | ")}`)
      .sort(),
  );
}

describe("The rules as steps in SQL, over each fixture of the vocabulary", () => {
  it("work out what today's derivations do", async () => {
    const differing: string[] = [];
    for (const name of fixtures) {
      const files = await fixtureFiles(vocabulary.files, name);
      const store = newPodSql();
      for (const [path, triples] of files) store.add(path, triples);
      store.refresh();
      store.db.exec(
        "INSERT INTO asked SELECT DISTINCT record FROM revision_of",
      );
      await deriveBeside(
        store,
        files,
        vocabulary.build,
        vocabulary.config.lens,
      );
      for (const fact of compared()) {
        if (fact.name === "left out" && STATES_A_DERIVED_CLASS.has(name))
          continue;
        const { missing, extra } = difference(store, fact);
        if (missing.length + extra.length > 0)
          differing.push(`${name}: ${fact.name}`);
      }
      store.db.close();
    }
    assert.deepEqual(differing, []);
  });

  it("keep the same rows when the files are written one at a time as when they are loaded and refreshed whole", async () => {
    const differing: string[] = [];
    for (const name of fixtures) {
      const files = await fixtureFiles(vocabulary.files, name);
      const whole = newPodSql();
      for (const [path, triples] of files) whole.add(path, triples);
      whole.refresh();
      const stepped = newPodSql();
      for (const [path, triples] of files) stepped.written(path, triples);
      if (worked(stepped).join("\n") !== worked(whole).join("\n"))
        differing.push(name);
      whole.db.close();
      stepped.db.close();
    }
    assert.deepEqual(differing, []);
  });
});
