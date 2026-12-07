import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { fixtureFiles, fixtureNames, parsed, vocabulary } from "./fixtures.js";

/** Every fixture loaded once: how what came back out differs from its files, and what its files should not say. */
async function fixturesLoaded(): Promise<{
  count: number;
  differing: string[];
  mismatched: string[];
}> {
  const names = await fixtureNames(vocabulary.files);
  const differing: string[] = [];
  const mismatched: string[] = [];
  for (const name of names) {
    const files = await fixtureFiles(vocabulary.files, name);
    const store = newPodStore();
    for (const [path, triples] of files) store.load(path, triples);
    for (const each of await differences(store, files))
      differing.push(`${name}/${each}`);
    for (const row of store.db
      .prepare("SELECT revision FROM revision_of_another_record")
      .all())
      mismatched.push(`${name}: ${String(row["revision"])}`);
    store.db.close();
  }
  return { count: names.length, differing, mismatched };
}
const loaded = await fixturesLoaded();

test("every fixture of the vocabulary comes back out as the statements its files made", () => {
  assert.ok(loaded.count > 200, `only ${loaded.count} fixtures were found`);
  assert.deepEqual(loaded.differing, []);
});

test("no fixture of the vocabulary holds a revision of another record than its version's", () => {
  assert.deepEqual(loaded.mismatched, []);
});

test("what no fixture holds comes back out: a literal with a language, literals that differ only by datatype, a statement two files make, and a blank node two files label alike", async () => {
  const turtle = (text: string): string =>
    `@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix : <urn:x:> . ${text}`;
  const files = new Map([
    [
      "one.ttl",
      await parsed(
        turtle(
          `:a :says "chat", "chat"@en, "chat"@fr, "1", 1, "1"^^xsd:decimal, "", "a \\"quoted\\" line\\nand a tab\\t, é and \\\\" ;
             :has _:b . _:b :says "one" . :a :is :a .`,
        ),
        "one.ttl",
      ),
    ],
    [
      "two files/té.ttl",
      await parsed(
        turtle(`:a :is :a ; :has _:b . _:b :says "two" .`),
        "two files/té.ttl",
      ),
    ],
  ]);
  const store = newPodStore();
  for (const [path, triples] of files) store.load(path, triples);
  assert.deepEqual(await differences(store, files), []);
  store.db.close();
});
