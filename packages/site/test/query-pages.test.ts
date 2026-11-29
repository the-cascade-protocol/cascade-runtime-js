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
cascade:vaccineCode a owl:ObjectProperty ; rdfs:domain cascade:Vaccination .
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
  await put("queries/derivations/no comment here.rq", BARE);
  await put("queries/labels.rq", BARE);
  await put("runtime/vaccines.feature", FEATURE);
  return files;
}

const manyRows = Array.from({ length: 130 }, (_, n) => ({
  vaccine: `https://pod.example/v${n}`,
  vaccineLabel: `Shot ${n}`,
  given: `2025-10-${String((n % 28) + 1).padStart(2, "0")}`,
}));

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
          "queries/index.html",
          "queries/labels/labels.html",
          "queries/questions/pod/my-vaccines--DIGEST.html",
          "queries/questions/pod/my-vaccines--DIGEST.html",
          "queries/views/vaccines.html",
        ],
      );
    });

    it("gives two names that slug alike each a page, told apart by a digest", () => {
      const pages = [...tree.keys()].filter((path) =>
        path.startsWith("queries/questions/pod/"),
      );
      assert.equal(pages.length, 2);
      assert.notEqual(pages[0], pages[1]);
      const heads = pages.map((path) => readPage(read(tree, path)).h1).sort();
      assert.deepEqual(heads, ["My vaccines", "My-vaccines"]);
    });

    it("lists each query on the index under its kind, with the first sentence of its leading comment", () => {
      const index = readPage(
        read(tree, "queries/index.html"),
        "queries/index.html",
      );
      for (const id of ["questions", "views", "derivations", "labels"])
        assert.ok(index.ids.has(id), `no #${id}`);
      assert.match(
        index.said,
        /Each vaccination with its code\./,
        "the view's purpose",
      );
      assert.doesNotMatch(index.said, /read from the view alone/);
      assert.match(
        index.said,
        /Every vaccine the person has had, newest first\./,
      );
      assert.doesNotMatch(index.said, /A second sentence/);
      assert.ok(index.hrefs.includes("queries/views/vaccines.html"));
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

  describe("given a question with more rows than a page shows", () => {
    it("shows the first ten, says how many there are and links the explorer and the file for the rest", async () => {
      const files = await vocabulary();
      const tree = await build(
        files,
        alex({ "pod/My vaccines": { key: "k", rows: manyRows } }),
      );
      const page = [...tree.keys()].find((path) =>
        read(tree, path).includes("Shot 0"),
      );
      assert.ok(page);
      const html = read(tree, page);
      assert.equal((html.match(/<tr><td/g) ?? []).length, 10);
      assert.match(readPage(html).said, /first 10 of 130 rows/);
      const { hrefs } = readPage(html, page);
      assert.ok(hrefs.includes("alex-rivera/answers.json"));
      assert.ok(hrefs.includes("alex-rivera/index.html"));
    });
  });

  describe("given answer rows of which the first lacks a column a later row has", () => {
    it("shows every column any shown row has, in the order each first appears", async () => {
      const files = await vocabulary();
      const tree = await build(
        files,
        alex({
          "pod/My vaccines": {
            key: "k",
            rows: [
              { vaccine: "https://pod.example/v1" },
              { vaccine: "https://pod.example/v2", given: "2025-10-15" },
              { vaccine: "https://pod.example/v3", reason: "travel" },
            ],
          },
        }),
      );
      const page = [...tree.keys()].find((path) =>
        read(tree, path).includes("2025-10-15"),
      );
      assert.ok(page, "a page shows the later row's column");
      const html = read(tree, page);
      const heads = [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(
        (match) => match[1],
      );
      assert.deepEqual(heads, ["vaccine", "given", "reason"]);
      assert.match(html, /travel/);
    });
  });

  describe("given answer rows with a list column, kept as an array", () => {
    it("shows each value of the list, one after another in its cell", async () => {
      const files = await vocabulary();
      const tree = await build(
        files,
        alex({
          "pod/My vaccines": {
            key: "k",
            rows: [
              {
                vaccine: "https://pod.example/v1",
                given: ["2025-10-15", "2025-10-16"],
              },
            ],
          },
        }),
      );
      const page = [...tree.keys()].find((path) =>
        read(tree, path).includes("2025-10-15"),
      );
      assert.ok(page, "a page shows the row");
      assert.match(read(tree, page), /2025-10-15; 2025-10-16/);
    });
  });

  describe("given matcher rules whose rule list says the class each applies to", () => {
    const run = (what: string) =>
      `# Two ${what} match when their current versions share a code, the documents they come from name one organization, and the shorter text begins the longer, a record its source sends again as it grows, a long run-on sentence that never stops for a full stop in all its length and keeps going.
SELECT ?s WHERE { ?s ?p ?o }
`;
    const LIST = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
[] a cascade:RuleListRow ; cascade:appliesToClass cascade:Vaccination ; cascade:queryPath "matcher/same-code-key-joined-first.rq" .
[] a cascade:RuleListRow ; cascade:appliesToClass cascade:Vaccination , cascade:LaboratoryTestResult ; cascade:queryPath "matcher/same-code-and-day-or-exact-time-key-joined-first.rq" .
[] a cascade:RuleListRow ; cascade:appliesToClass cascade:LaboratoryTestResult ; cascade:queryPath "matcher/same-variation-key-joined-first.rq" .
[] a cascade:RuleListRow ; cascade:appliesToClass cascade:Vaccination ; cascade:queryPath "matcher/same-code-key-joined-first.rq" .
`;
    const folded = (html: string, summary: string) =>
      new RegExp(
        `<details class="family"><summary>${summary}</summary>([\\s\\S]*?)</details>`,
      ).exec(html)?.[0];
    const names = (html: string | undefined) =>
      readPage(html ?? "").hrefs.map((href) => href.split("/").at(-1));

    it("folds the rules under the label of the class each applies to, with a count, a rule of two classes under both, and a rule of none under Other", async () => {
      const files = await vocabulary();
      await files.write(
        "ontologies/cascade.ttl",
        text(
          `${ONTOLOGY}cascade:LaboratoryTestResult a owl:Class ; rdfs:label "Laboratory test result"@en .\n`,
        ),
      );
      await files.write("runtime/rule-list/v1.ttl", text(LIST));
      for (const name of [
        "same-code-key-joined-first",
        "same-code-and-day-or-exact-time-key-joined-first",
        "same-variation-key-joined-first",
        "same-ndc-code-and-overlapping-exposure-periods",
      ])
        await files.write(`queries/matcher/${name}.rq`, text(run(name)));
      const html = read(await build(files, alex()), "queries/index.html");
      assert.deepEqual(
        names(folded(html, "Laboratory test result · 2 rules")),
        [
          "same-code-and-day-or-exact-time-key-joined-first.html",
          "same-variation-key-joined-first.html",
        ],
      );
      assert.deepEqual(names(folded(html, "Vaccination · 2 rules")), [
        "same-code-and-day-or-exact-time-key-joined-first.html",
        "same-code-key-joined-first.html",
      ]);
      assert.deepEqual(names(folded(html, "Other · 1 rule")), [
        "same-ndc-code-and-overlapping-exposure-periods.html",
      ]);
      const order = ["Laboratory test result", "Vaccination", "Other"].map(
        (label) => html.indexOf(`<summary>${label} · `),
      );
      assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
      );
      assert.ok(order.every((at) => at > 0));
    });
  });

  describe("given no pod of Alex Rivera", () => {
    it("builds each page and says the pod is not in this build", async () => {
      const files = await vocabulary();
      const tree = await queriesSection.build({
        ...contextOf(files, alex()),
        examples: async () => [],
      } as unknown as PagesContext);
      assert.equal(tree.size, 6);
      assert.match(
        readPage(read(tree, "queries/views/vaccines.html")).said,
        /not built here/i,
      );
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
