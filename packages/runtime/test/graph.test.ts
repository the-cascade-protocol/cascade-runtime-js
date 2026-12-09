import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readNTriples } from "../src/graph.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { written } from "../src/rdf.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const lines = (
  triples: readonly (readonly Parameters<typeof written>[0][])[],
) => triples.map((triple) => triple.map(written).join(" ")).sort();

/** N-Triples as an adapter's conversion writes it: every kind of term, escapes and a blank node. */
const CONVERSION = `<urn:uuid:a> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <https://ns.example/Record> .
_:b1 <http://purl.org/pav/version> "1" .
_:b1 <http://purl.org/pav/lastUpdateOn> "2020-01-02T03:04:05Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
<urn:uuid:a> <https://ns.example/note> "line one\\nline \\"two\\" \\u00e9 \\U0001F600 back\\\\slash" .
<urn:uuid:a> <https://ns.example/name> "Aspirin"@en-gb .
<urn:uuid:a> <https://ns.example/arrived> _:b1 .
`;

describe("an adapter's N-Triples read without a store", () => {
  it("gives the triples a store's parse gives", async () => {
    const read = readNTriples(bytes(CONVERSION));
    const parsed = await new OxigraphStore().parse(CONVERSION, "urn:base");
    assert.ok(read !== undefined);
    assert.deepEqual(lines(read), lines(parsed));
  });

  it("makes a term written twice once", () => {
    const read = readNTriples(bytes(CONVERSION)) ?? [];
    assert.equal(read[0]?.[0], read[3]?.[0]);
  });

  for (const [what, turtle] of [
    [
      "a prefix",
      "@prefix ex: <https://ns.example/> .\n<urn:a> ex:b <urn:c> .\n",
    ],
    ["a relative IRI", "<#a> <https://ns.example/b> <urn:c> .\n"],
    [
      "an abbreviated list of objects",
      "<urn:a> <https://ns.example/b> <urn:c>, <urn:d> .\n",
    ],
    ["a number written bare", "<urn:a> <https://ns.example/b> 3 .\n"],
    [
      "a statement over two lines",
      "<urn:a> <https://ns.example/b>\n  <urn:c> .\n",
    ],
  ] as const)
    it(`leaves Turtle holding ${what} to a store`, () => {
      assert.equal(readNTriples(bytes(turtle)), undefined);
    });
});
