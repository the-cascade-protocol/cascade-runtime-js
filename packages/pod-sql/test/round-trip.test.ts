import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canonical,
  OxigraphStore,
  type Triple,
  written,
} from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { newPodSql } from "../src/node.js";
import { fixtureFiles } from "./derived.js";

/**
 * Fixtures of the vocabulary that between them hold blank nodes (each but the first), literals with a datatype (all)
 * and a statement two files make (the first, the only fixture with one). No fixture holds a literal with a language:
 * the pod written out below does.
 */
const FIXTURES = [
  "a-second-source-joins-an-immunization",
  "a-judgment-names-who-recorded-it",
  "a-models-claim-a-parent-agreed-to",
  "a-pod-counts-what-each-maker-said",
  "matcher-same-business-identifier-and-test-code-within-one-organization-bound-per-side",
  "two-statements-over-records-a-matcher-joins-into-one-entry",
  "variant-classifications-agreement",
  "what-a-coach-told-a-parent",
  "which-judgments-count",
  "whose-records-are-hers",
];

const BASE = "https://pod.example/";
const hasBlank = ([s, , o]: Triple): boolean =>
  s.termType === "BlankNode" || o.termType === "BlankNode";
const line = (triple: Triple): string => triple.map(written).join(" ");
/** A line of N-Quads that names a blank node: as its subject, or as its object, which no literal's end looks like. */
const BLANK_LINE = /^_:| _:[0-9A-Za-z]+ <[^>]*> \.$/;

/** Loads the files and checks that what the store writes out is, file by file, what they stated. */
async function comesBackOut(
  files: ReadonlyMap<string, readonly Triple[]>,
): Promise<void> {
  const store = newPodSql();
  for (const [path, triples] of files) store.add(path, triples);

  // What came out, by the file it is written in.
  const out = new Map<string, { ground: string[]; blank: string[] }>();
  for (const quad of store.nquads()) {
    const [, triple, graph] = /^(.*) <([^>]*)> \.$/.exec(quad) ?? [];
    assert.ok(triple !== undefined && graph !== undefined, quad);
    const path = decodeURI(graph);
    const file = out.get(path) ?? { ground: [], blank: [] };
    (BLANK_LINE.test(quad) ? file.blank : file.ground).push(triple);
    out.set(path, file);
  }
  store.db.close();

  for (const [path, triples] of files) {
    const found = out.get(path) ?? { ground: [], blank: [] };
    // A statement with no blank node is the same line, written once.
    const ground = [...new Set(triples.filter((t) => !hasBlank(t)).map(line))];
    assert.deepEqual([...found.ground].sort(), ground.sort(), path);
    // The statements with one are the same graph: equal under RDFC-1.0, which names a blank node by what is said of
    // it, and as many, so that none was written twice.
    const blank = triples.filter(hasBlank);
    const read = await new OxigraphStore().parse(
      found.blank.map((each) => `${each} .`).join("\n"),
      BASE,
    );
    assert.equal(found.blank.length, new Set(blank.map(line)).size, path);
    assert.equal(await canonical(read), await canonical(blank), path);
  }
  assert.deepEqual(
    [...out.keys()].filter((path) => !files.has(path)),
    [],
    "a file nothing was loaded from",
  );
}

const vocabulary = await localVocabulary(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);

for (const name of FIXTURES)
  test(`${name} comes back out as the statements its files made`, async () => {
    const files = await fixtureFiles(vocabulary.files, name);
    assert.ok(files.size > 0, "the fixture has no files");
    await comesBackOut(files);
  });

test("literals that differ only by language or datatype, a statement three files make and a blank node two files label alike come back out", async () => {
  const parse = (text: string): Promise<Triple[]> =>
    new OxigraphStore().parse(
      `@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix : <urn:x:> . ${text}`,
      BASE,
    );
  await comesBackOut(
    new Map([
      [
        "one.ttl",
        await parse(
          `:a :says "chat", "chat"@en, "chat"@fr, "1", 1, "1"^^xsd:decimal, "", "a \\"quoted\\" line\\nand a tab\\t, é and \\\\" ;
             :at "2026-01-01T00:00:00+02:00"^^xsd:dateTime ; :has _:b . _:b :says "one" . :a :is :a .`,
        ),
      ],
      [
        "two files/té.ttl",
        await parse(`:a :is :a ; :has _:b . _:b :says "two" .`),
      ],
      ["three.ttl", await parse(`:a :is :a ; :says "chat"@en .`)],
    ]),
  );
});
