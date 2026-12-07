import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { fixtureFiles, fixtureNames, parsed, vocabulary } from "./fixtures.js";

test("every fixture of the vocabulary comes back out as the statements its files made", async () => {
  const names = await fixtureNames(vocabulary.files);
  assert.ok(names.length > 200, `only ${names.length} fixtures were found`);
  const found: string[] = [];
  for (const name of names) {
    const files = await fixtureFiles(vocabulary.files, name);
    const store = newPodStore();
    for (const [path, triples] of files) store.load(path, triples);
    for (const each of await differences(store, files))
      found.push(`${name}/${each}`);
    store.db.close();
  }
  assert.deepEqual(found, []);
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
