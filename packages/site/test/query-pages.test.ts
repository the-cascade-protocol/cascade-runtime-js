import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Files, MemoryFiles } from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { agentFiles } from "../src/agents.js";
import type { Example } from "../src/front-page.js";
import { PLAIN } from "../src/html.js";
import type { PagesContext } from "../src/hub/context.js";
import { queriesSection } from "../src/hub/queries.js";
import { FINISHERS, SECTIONS } from "../src/node/hub/index.js";
import { buildTree } from "../src/sections.js";
import { readPage } from "./page.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const TREE =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/tree/abc123/";
const BLOB =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/blob/abc123/";
const text = (value: string) => new TextEncoder().encode(value);
const read = (tree: ReadonlyMap<string, Uint8Array>, path: string) =>
  new TextDecoder().decode(tree.get(path));

const ONTOLOGY = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

<https://ns.cascadeprotocol.org/cascade#> a owl:Ontology .

cascade:Vaccination a owl:Class ; rdfs:label "Vaccination"@en .
cascade:vaccineCode a owl:ObjectProperty ; rdfs:label "vaccine code"@en ; rdfs:domain cascade:Vaccination .
`;
const SHAPES = `@prefix sh: <http://www.w3.org/ns/shacl#> .\n`;

const VIEW = `# Each vaccination with its code. It is read from the view alone.
PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
CONSTRUCT { ?v cascade:vaccineCode ?c } WHERE { ?v cascade:vaccineCode ?c }
`;
const QUESTION = `# Every vaccine the person has had,
# newest first. A second sentence.
PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
SELECT ?vaccine WHERE { ?vaccine cascade:vaccineCode ?c }
`;
const CODED = `# Each vaccination with its code.
PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
CONSTRUCT { ?v a cascade:Vaccination ; cascade:vaccineCode ?c } WHERE { ?v cascade:vaccineCode ?c }
`;
const COUNTING = `# Which vaccinations count.
PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
CONSTRUCT { ?v cascade:vaccineCode ?c } WHERE { ?v a cascade:Vaccination . ?v cascade:vaccineCode ?c }
`;
const POINTERS = `# Each vaccination points at where its code came from.
PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
CONSTRUCT { ?v ?pointer ?from } WHERE {
  VALUES (?property ?pointer) {
    (cascade:vaccineCode cascade:vaccineCodeFrom)
    (cascade:vaccineLot  cascade:vaccineLotFrom)
  }
  ?v ?property ?c .
  ?from cascade:vaccineCode ?c .
}
`;
const CRATE = JSON.stringify({
  "@graph": [
    {
      "@id": "./",
      mentions: [{ "@id": "#phase-1" }, { "@id": "#phase-2" }],
    },
    {
      "@id": "#phase-2",
      "@type": "HowToSection",
      name: "Which count",
      position: 2,
      itemListElement: [{ "@id": "queries/lenses/everyday.rq" }],
    },
    {
      "@id": "#phase-1",
      "@type": "HowToSection",
      name: "Reading",
      position: 1,
      itemListElement: [{ "@id": "queries/derivations/vaccines-coded.rq" }],
    },
  ],
});
const SECOND = `# A look-alike whose name slugs as the other does.
SELECT ?s WHERE { ?s ?p ?o }
`;
const BARE = `SELECT ?s WHERE { ?s ?p ?o }
`;
const FEATURE = `Feature: Vaccines
  Rule: V1. A vaccine is coded
    My vaccines are listed by queries/questions/pod/My
    vaccines.rq and by no other.

    Example: a code
      Then the pod holds <https://ns.cascadeprotocol.org/cascade#Vaccination>
`;

async function vocabulary(): Promise<Files> {
  const files = new MemoryFiles(TREE);
  const put = (path: string, body: string) => files.write(path, text(body));
  await put("ontologies/cascade.ttl", ONTOLOGY);
  await put("ontologies/cascade.shapes.ttl", SHAPES);
  await put("queries/views/vaccines.rq", VIEW);
  await put("queries/questions/pod/My vaccines.rq", QUESTION);
  await put("queries/questions/pod/My-vaccines.rq", SECOND);
  await put("ro-crate-metadata.json", CRATE);
  await put("queries/derivations/vaccines-coded.rq", CODED);
  await put("queries/lenses/everyday.rq", COUNTING);
  await put("queries/derivations/no comment here.rq", BARE);
  await put("queries/derivations/pointers.rq", POINTERS);
  await put("queries/labels.rq", BARE);
  await put("runtime/vaccines.feature", FEATURE);
  return files;
}

/** Alex Rivera's built site, as far as the query pages read it: its answers and its explorer's views. */
function alex(answers: unknown = {}): Example {
  const files = new Map<string, Uint8Array>([
    ["answers.json", text(JSON.stringify({ everyday: answers }))],
    [
      "explorer.json",
      text(
        JSON.stringify({
          pod: { lens: "everyday" },
          queries: [{ path: "queries/views/vaccines.rq" }],
          views: [
            {
              file: "clinical/vaccines.ttl",
              query: 0,
              entries: [
                {
                  id: "clinical/vaccines.ttl#a",
                  label: "Flu shot",
                  page: "entries/flu-shot.html",
                  fields: [{ term: "cascade:vaccineCode", entry: "CVX 207" }],
                },
              ],
            },
          ],
        }),
      ),
    ],
  ]);
  return { folder: "alex-rivera", title: "Alex Rivera", site: files };
}

const contextOf = (files: Files, example: Example): PagesContext =>
  ({
    vocabulary: async () => ({ files, builtFrom: [], at: "2027-01-01" }),
    examples: async () => [example],
    chrome: PLAIN,
  }) as unknown as PagesContext;

const build = (files: Files, example: Example) =>
  queriesSection.build(contextOf(files, example));

/**
 * Every query the vocabulary publishes has a page under `queries/`, and an index of them by kind: its purpose as its
 * file states it, its text, the terms it reads, the rules and notes that name it, and for a question or a view its rows
 * on Alex Rivera's pod.
 */
describe("Every query of the vocabulary has a page · queryPages(), queriesSection", () => {
  describe("given a small vocabulary and Alex Rivera's answers", () => {
    let tree: ReadonlyMap<string, Uint8Array>;
    let files: Files;

    before(async () => {
      files = await vocabulary();
      tree = await build(
        files,
        alex({
          "pod/My vaccines": {
            key: "k",
            rows: [
              {
                vaccine: "https://pod.example/v1",
                vaccineLabel: "Flu shot",
                given: "2025-10-15",
              },
            ],
          },
        }),
      );
    });

    it("writes the index and one page for each query, a name with spaces given a slug", () => {
      assert.deepEqual(
        [...tree.keys()]
          .map((path) => path.replace(/--[0-9a-f]+/, "--DIGEST"))
          .sort(),
        [
          "queries/derivations/no-comment-here.html",
          "queries/derivations/pointers.html",
          "queries/derivations/vaccines-coded.html",
          "queries/index.html",
          "queries/labels/labels.html",
          "queries/lenses/everyday.html",
          "queries/questions/pod/my-vaccines--DIGEST.html",
          "queries/questions/pod/my-vaccines--DIGEST.html",
          "queries/views/vaccines.html",
        ],
      );
    });

    const stepRows = () =>
      [...read(tree, "queries/index.html").matchAll(/<tr>(.*?)<\/tr>/gs)].map(
        ([, row]) =>
          [...(row ?? "").matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/gs)].map(
            ([, cell]) => (cell ?? "").replace(/<[^>]*>/g, "").trim(),
          ),
      );

    it("shows a step the crate does not list in no section, with nothing added", () => {
      const row = stepRows().find((one) => one[3] === "no comment here");
      assert.deepEqual(row?.slice(1), ["", "", "no comment here"]);
    });

    it("shows the terms a template writes by a variable a VALUES block gives, by prefixed name where the ontology has none", () => {
      const row = stepRows().find((one) => one[3] === "pointers");
      assert.equal(row?.[2], "cascade:vaccineCodeFrom; cascade:vaccineLotFrom");
    });

    it("lists the derivations in the order the build runs them, under their sections", () => {
      const html = read(tree, "queries/index.html");
      const cells = stepRows().filter(
        (row) => row[3] === "vaccines-coded" || row[3] === "everyday",
      );
      assert.deepEqual(cells, [
        ["1", "Reading", "Vaccination; vaccine code", "vaccines-coded"],
        ["2", "Which count", "vaccine code", "everyday"],
      ]);
      const { hrefs } = readPage(html, "queries/index.html");
      assert.ok(hrefs.includes("queries/derivations/vaccines-coded.html"));
      assert.ok(hrefs.includes("queries/lenses/everyday.html"));
      assert.doesNotMatch(html, /Which vaccinations count/);
    });

    it("shows the query's text, with each term it reads linked to the term reference", () => {
      const path = "queries/views/vaccines.html";
      const page = readPage(read(tree, path), path);
      assert.match(read(tree, path), /CONSTRUCT/);
      assert.ok(
        page.hrefs.includes("terms/cascade/properties/vaccineCode.html"),
      );
      assert.match(page.said, /cascade:vaccineCode/);
    });

    it("names the rules whose text gives its path, one that wraps a line included", () => {
      const named = [...tree.keys()].find((page) =>
        read(tree, page).includes("V1. A vaccine is coded"),
      );
      assert.ok(named, "a page names rule V1");
      assert.ok(
        readPage(read(tree, named), named).hrefs.includes(
          "spec/vaccines.html#v1",
        ),
      );
    });

    it("shows a question's rows on Alex Rivera's pod as a table, a label in place of the IRI it labels", () => {
      const page = [...tree.keys()].find((path) =>
        read(tree, path).includes("Flu shot"),
      );
      assert.ok(page, "a page shows the row");
      const html = read(tree, page);
      assert.match(html, /<table[^>]*class="[^"]*rows/);
      assert.match(html, /2025-10-15/);
      assert.doesNotMatch(html, /pod\.example\/v1/);
    });

    it("shows a view's entries on Alex Rivera's pod, each linked to its page in that pod", () => {
      const path = "queries/views/vaccines.html";
      const page = readPage(read(tree, path), path);
      assert.ok(page.hrefs.includes("alex-rivera/entries/flu-shot.html"));
      assert.match(page.said, /CVX 207/);
    });

    it("ends each page with its source on GitHub, at the commit read", () => {
      for (const [path, bytes] of tree) {
        if (path === "queries/index.html") continue;
        const hrefs = readPage(new TextDecoder().decode(bytes), path).hrefs;
        assert.ok(
          hrefs.at(-1)?.startsWith(BLOB),
          `${path}'s last link is ${hrefs.at(-1)}`,
        );
      }
    });
  });

  describe("given the vocabulary beside this checkout", () => {
    let paths: string[];
    let tree: ReadonlyMap<string, Uint8Array>;

    before(async () => {
      const { files } = await localVocabulary(ROOT);
      paths = (await files.list("queries")).filter((path) =>
        path.endsWith(".rq"),
      );
      tree = await build(files, alex());
    });

    it("has exactly one page for each .rq under queries/, and no other page but the index", () => {
      assert.ok(paths.length > 100, `${paths.length} queries`);
      const sources = new Map<string, number>();
      for (const [path, bytes] of tree) {
        if (path === "queries/index.html") continue;
        const link = readPage(new TextDecoder().decode(bytes), path).hrefs.at(
          -1,
        );
        const source = decodeURI(link ?? "").replace(/^.*\/blob\/[^/]+\//, "");
        sources.set(source, (sources.get(source) ?? 0) + 1);
      }
      assert.deepEqual(
        [...sources.keys()].sort(),
        [...paths].sort(),
        "a page for each query",
      );
      assert.ok([...sources.values()].every((count) => count === 1));
    });

    it("finds a real question's rows by its path under queries/questions/, and shows them as a table", async () => {
      const { files } = await localVocabulary(ROOT);
      const real = await build(
        files,
        alex({
          "pod/My immunizations": {
            key: "k",
            rows: [
              {
                vaccine: "https://pod.example/v1",
                vaccineLabel: "Flu shot",
                given: "2025-10-15",
              },
            ],
          },
        }),
      );
      const page = read(real, "queries/questions/pod/my-immunizations.html");
      assert.match(page, /<table[^>]*class="[^"]*rows/);
      assert.match(page, /Flu shot/);
      assert.match(page, /2025-10-15/);
    });

    it("links each index anchor the website links: questions, views, matcher, derivations, lenses and tables", () => {
      const { ids } = readPage(read(tree, "queries/index.html"));
      for (const id of [
        "questions",
        "views",
        "matcher",
        "derivations",
        "lenses",
        "tables",
      ])
        assert.ok(ids.has(id), `no #${id}`);
    });
  });

  describe("given the hub's sections", () => {
    it("lists the pages in search.json as kind `query`, and in index.json and llms.txt", async () => {
      const files = await vocabulary();
      const section = {
        ...queriesSection,
        build: (ctx: PagesContext) => queriesSection.build(ctx),
      };
      const ctx = contextOf(files, alex());
      const { tree } = await buildTree({
        sections: [section],
        ctx,
        front: () => new Map([["index.html", text("<html></html>")]]),
        finishers: FINISHERS,
      });
      const search = JSON.parse(read(tree, "search.json")) as {
        path: string;
        kind: string;
      }[];
      const kinds = search
        .filter(({ path }) => path.startsWith("queries/"))
        .map(({ path, kind }) => [path, kind]);
      assert.ok(kinds.length >= 6, "a row for each page");
      assert.ok(
        kinds.every(
          ([path, kind]) =>
            kind === (path === "queries/index.html" ? "page" : "query"),
        ),
      );
      assert.match(read(tree, "llms.txt"), /queries\//);
      assert.ok(
        read(tree, "index.json").includes('"queries/views/vaccines.html"'),
      );
      assert.ok(typeof agentFiles === "function");
    });

    it("includes the section once, so the front page links `queries/` once", () => {
      assert.equal(
        SECTIONS.filter(({ path }) => path === "queries/index.html").length,
        1,
      );
    });
  });
});
