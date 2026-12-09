import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCrate } from "../src/crate.js";
import { Derivations } from "../src/derive.js";
import { MemoryFiles } from "../src/files.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { questions } from "../src/questions.js";
import { iri, literal, type Triple, written } from "../src/rdf.js";
import { Union } from "../src/store.js";

const P = "urn:test:p";
const triple = (subject: string, object: string): Triple => [
  iri(subject),
  iri(P),
  literal(object),
];
const rows = (triples: readonly Triple[]): string[] =>
  triples.map((t) => t.map(written).join(" "));
const construct = (...objects: string[]): string =>
  `CONSTRUCT { ${objects.map((o) => `<urn:test:a> <${P}> "${o}" .`).join(" ")} } WHERE {}`;
const NEVER = `CONSTRUCT { ?s <urn:test:never> ?o } WHERE { ?s <urn:test:none> ?o }`;

/** A store whose CONSTRUCT answers every triple twice, as a store need not deduplicate. */
class Repeating extends OxigraphStore {
  override async construct(
    query: string,
    union: ReadonlySet<string>,
  ): Promise<Triple[]> {
    const triples = await super.construct(query, union);
    return [...triples, ...triples];
  }
}

async function derivedBy(
  derivations: string[],
  asserted: Triple[],
  store: OxigraphStore = new OxigraphStore(),
): Promise<string[][]> {
  const vocabulary = new MemoryFiles("urn:test:vocabulary/");
  const enc = new TextEncoder();
  const graph = derivations.map((_, at) => ({
    "@id": `queries/derivations/${at}.rq`,
    position: at,
  }));
  await vocabulary.write(
    "ro-crate-metadata.json",
    enc.encode(
      JSON.stringify({
        "@graph": [...graph, { "@id": "queries/lenses/l.rq", position: 99 }],
      }),
    ),
  );
  for (const [at, query] of derivations.entries())
    await vocabulary.write(`queries/derivations/${at}.rq`, enc.encode(query));
  await vocabulary.write("queries/lenses/l.rq", enc.encode(NEVER));
  const union = new Union(store);
  await union.add(asserted, "urn:test:asserted");
  const steps = await (await Derivations.of(vocabulary)).derive(union, "l");
  return steps.slice(0, derivations.length).map((s) => rows(s.added));
}

/**
 * What a pod shows is derived from its files by the vocabulary's CONSTRUCT queries, the derivations, run in a fixed order
 * and ending with the query of the lens asked for, which makes its choice of judgments. `derive` returns what each one added, and gets one of them, `entries.rq`, by a faster route
 * that returns the same triples.
 */
// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("derive.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  describe("Deriving a pod's state with the vocabulary's queries · Derivations.derive(), entries()", () => {
    describe("Derivations.derive(union, lens)", () => {
      it("leaves out of `added` a triple the union already states", async () => {
        assert.deepEqual(
          await derivedBy([construct("1", "2")], [triple("urn:test:a", "1")]),
          [rows([triple("urn:test:a", "2")])],
        );
      });

      it("returns once a triple that a CONSTRUCT returns twice", async () => {
        assert.deepEqual(
          await derivedBy([construct("1")], [], new Repeating()),
          [rows([triple("urn:test:a", "1")])],
        );
      });

      it("leaves out of `added` a triple an earlier derivation added", async () => {
        assert.deepEqual(
          await derivedBy([construct("1"), construct("1", "2")], []),
          [
            rows([triple("urn:test:a", "1")]),
            rows([triple("urn:test:a", "2")]),
          ],
        );
      });

      it("gives a derivation whose file name holds a space the position of its percent-encoded `@id` in the crate", async () => {
        const vocabulary = new MemoryFiles("urn:test:vocabulary/");
        const enc = new TextEncoder();
        await vocabulary.write(
          "ro-crate-metadata.json",
          enc.encode(
            JSON.stringify({
              "@graph": [
                { "@id": "queries/derivations/a%20b.rq", position: 0 },
                { "@id": "queries/lenses/l.rq", position: 99 },
              ],
            }),
          ),
        );
        await vocabulary.write(
          "queries/derivations/a b.rq",
          enc.encode(construct("1")),
        );
        await vocabulary.write("queries/lenses/l.rq", enc.encode(NEVER));
        const union = new Union(new OxigraphStore());
        const steps = await (
          await Derivations.of(vocabulary)
        ).derive(union, "l");
        assert.deepEqual(
          steps.map((step) => [step.path, rows(step.added)]),
          [
            ["queries/derivations/a b.rq", rows([triple("urn:test:a", "1")])],
            ["queries/lenses/l.rq", []],
          ],
        );
      });

      it("refuses a crate whose `@id` is not a percent-encoded path", async () => {
        const vocabulary = new MemoryFiles("urn:test:vocabulary/");
        await vocabulary.write(
          "ro-crate-metadata.json",
          new TextEncoder().encode(
            JSON.stringify({ "@graph": [{ "@id": "queries/100%.rq" }] }),
          ),
        );
        await assert.rejects(
          Derivations.of(vocabulary),
          /queries\/100%\.rq is not a percent-encoded path/,
        );
      });
    });

    describe("parseCrate(text)", () => {
      it("reads an `@id` that is an absolute URL or a `#fragment` as written, whatever percent escape it holds", () => {
        assert.deepEqual(
          parseCrate(
            JSON.stringify([
              { "@id": "https://x.org/a%2Fb" },
              { "@id": "#frag%20x" },
              { "@id": "queries/a%20b.rq" },
            ]),
          ),
          [
            { "@id": "https://x.org/a%2Fb" },
            { "@id": "#frag%20x" },
            { "@id": "queries/a b.rq" },
          ],
        );
      });
    });

    describe("questions(vocabulary)", () => {
      it("gives a question whose file name holds a space the list columns its percent-encoded `@id` declares in the crate", async () => {
        const vocabulary = new MemoryFiles("urn:test:vocabulary/");
        const enc = new TextEncoder();
        await vocabulary.write(
          "ro-crate-metadata.json",
          enc.encode(
            JSON.stringify({
              "@graph": [
                {
                  "@id": "queries/questions/pod/My%20list%2C%20here.rq",
                  "csvw:tableSchema": { "@id": "#columns" },
                },
                { "@id": "#columns", "csvw:column": [{ "@id": "#column" }] },
                {
                  "@id": "#column",
                  "csvw:name": "items",
                  "csvw:separator": "\u001f",
                },
              ],
            }),
          ),
        );
        await vocabulary.write(
          "queries/questions/pod/My list, here.rq",
          enc.encode("SELECT ?items WHERE {}"),
        );
        assert.deepEqual(
          (await questions(vocabulary)).get("pod/My list, here")?.lists,
          [{ column: "items", separator: "\u001f" }],
        );
      });
    });
  });
});
