import assert from "node:assert/strict";
import { test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { fixtureFiles, fixtureNames, parsed, vocabulary } from "./fixtures.js";

/** Each agent and document a row names, that a file says something of, and that has no row of its own. */
const ROWLESS = `
  WITH described AS (SELECT subject FROM is_a UNION SELECT subject FROM other),
  agents AS (SELECT agent AS iri FROM association UNION SELECT attributed_to FROM judgment
             UNION SELECT agent FROM document_attributed_to UNION SELECT agent FROM activity_agent),
  documents AS (SELECT document AS iri FROM revision_document UNION SELECT source FROM revision)
  SELECT 'agent' AS what, iri FROM agents WHERE iri IN described AND iri NOT IN (SELECT iri FROM agent)
  UNION ALL
  SELECT 'document', iri FROM documents WHERE iri IN described AND iri NOT IN (SELECT iri FROM document)`;

/** How `statementsOf` each half of the files' IRI subjects differs from `statements` kept to those subjects. */
function keyedDifferences(
  store: PodStore,
  files: ReadonlyMap<string, readonly Triple[]>,
): string[] {
  const subjects = [
    ...new Set(
      [...files.values()].flatMap((triples) =>
        triples.flatMap(([s]) => (s.termType === "NamedNode" ? [s.value] : [])),
      ),
    ),
  ].sort();
  const said = ([path, [s, p, o]]: readonly [string, Triple]): string =>
    JSON.stringify([path, s, p, o]);
  const found: string[] = [];
  for (const asked of [
    subjects.filter((_, at) => at % 2 === 0),
    subjects.filter((_, at) => at % 2 === 1),
  ]) {
    const wanted = new Set(asked);
    const all = [...store.statements()]
      .filter(([, [s]]) => wanted.has(s.value) && s.termType === "NamedNode")
      .map(said)
      .sort();
    const keyedOnes = [...store.statementsOf(asked)].map(said).sort();
    if (JSON.stringify(all) !== JSON.stringify(keyedOnes))
      found.push(
        `${String(keyedOnes.length)} statements of ${String(asked.length)} subjects, not ${String(all.length)}`,
      );
  }
  return found;
}

/** Every fixture loaded once: how what came back out differs from its files, and what its files should not say. */
async function fixturesLoaded(): Promise<{
  count: number;
  differing: string[];
  mismatched: string[];
  rowless: string[];
  keyed: string[];
}> {
  const names = await fixtureNames(vocabulary.files);
  const differing: string[] = [];
  const mismatched: string[] = [];
  const rowless: string[] = [];
  const keyed: string[] = [];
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
    for (const each of keyedDifferences(store, files))
      keyed.push(`${name}: ${each}`);
    for (const row of store.db.prepare(ROWLESS).all())
      rowless.push(`${name}: ${String(row["what"])} ${String(row["iri"])}`);
    store.db.close();
  }
  return { count: names.length, differing, mismatched, rowless, keyed };
}
const loaded = await fixturesLoaded();

test("every fixture of the vocabulary comes back out as the statements its files made", () => {
  assert.ok(loaded.count > 90, `only ${loaded.count} fixtures were found`);
  assert.deepEqual(loaded.differing, []);
});

test("what the store gives of some subjects is every statement it gives whose subject is one of them, in every fixture", () => {
  assert.deepEqual(loaded.keyed, []);
});

test("every agent and document a fixture names and describes has its row", () => {
  assert.deepEqual(loaded.rowless, []);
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

test("two files that state versions for one document each keep every version they state, whichever loads first (A11)", async () => {
  const stating = (versions: string) =>
    `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix : <urn:x:> . :d cascade:statesVersion ${versions} .`;
  const files = [
    ["imports/one.ttl", await parsed(stating(":v1, :v2"), "imports/one.ttl")],
    ["imports/two.ttl", await parsed(stating(":v2, :v3"), "imports/two.ttl")],
  ] as const;
  for (const order of [files, [...files].reverse()]) {
    const store = newPodStore();
    for (const [path, triples] of order) store.load(path, triples);
    assert.deepEqual(
      store.db
        .prepare(
          "SELECT version FROM document_states_version WHERE document = 'urn:x:d' ORDER BY version",
        )
        .all()
        .map((row) => row["version"]),
      ["urn:x:v1", "urn:x:v2", "urn:x:v3"],
      `${order[0][0]} first`,
    );
    assert.deepEqual(await differences(store, new Map(order)), []);
    store.db.close();
  }
});

test("a file that makes one statement twice loads, and the statement is held once, where it would be were it made once", async () => {
  const path = "records/twice.ttl";
  const once = await parsed(
    `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix : <urn:x:> .
     :r a cascade:AllergyOrIntolerance ; cascade:sourceRecordId "r1" ; cascade:serverBaseUrl "https://a.example" ; :says "x" .`,
    path,
  );
  const store = newPodStore();
  store.load(path, [...once, ...once]);
  assert.deepEqual(
    store.db.prepare("SELECT source_record_id FROM record").all(),
    [{ source_record_id: "r1" }],
  );
  assert.deepEqual(await differences(store, new Map([[path, once]])), []);
  assert.equal([...store.statements()].length, once.length);
  store.db.close();
});
