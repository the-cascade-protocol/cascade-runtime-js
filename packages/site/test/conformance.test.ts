import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { MemoryFiles } from "@cascade-runtime/runtime";
import type { SpecPages } from "../src/spec.js";
import {
  ASSERTIONS,
  hubWith,
  kimVocabulary,
  NAMING,
  pagesOf,
  RAN_WITH,
  TREE,
  treeText,
} from "./kim-vocabulary.js";
import { readPage } from "./page.js";

const OTHER =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/tree/def/";

/** The result of the first example of the naming feature's page. */
const resultOfOne = (pages: SpecPages): string | undefined =>
  new Map(
    [
      ...new TextDecoder()
        .decode(pages.files.get("naming.html"))
        .matchAll(
          /<details class="example ([\w-]+)">\n<summary><span[^>]*>[^<]*<\/span>([^<]*)<\/summary>/g,
        ),
    ].map(([, outcome, name]) => [name ?? "", outcome ?? ""]),
  ).get("one content is one version");

/** The warnings about the results, as their text. */
const reported = ({ warnings }: SpecPages): string[] =>
  warnings.filter(({ kind }) => kind === "report").map(({ what }) => what);

/**
 * A conformance run writes each example's result in EARL. `readSpecReport()` reads them, each example's page shows its
 * own, and the conformance page counts them for each feature, so a reader sees how much of the specification the runtime
 * passes.
 */
describe("Conformance results on the specification · readSpecReport(), specSection", () => {
  let vocabulary: MemoryFiles;

  before(async () => {
    vocabulary = await kimVocabulary();
  });

  describe("`readSpecReport()`", () => {
    const test = `${NAMING}one-content-is-one-version`;
    const twice = (
      order: readonly ["passed", "failed"] | readonly ["failed", "passed"],
    ) =>
      pagesOf(
        vocabulary,
        order.map((outcome) => ({ test, name: "", outcome })),
        RAN_WITH,
      );

    it("shows a fail where one test has two results, whatever their order", async () => {
      for (const order of [
        ["passed", "failed"],
        ["failed", "passed"],
      ] as const)
        assert.equal(resultOfOne(await twice(order)), "failed", order.join());
    });

    it("matches results of another commit of the vocabulary by path, with a warning", async () => {
      const moved = await pagesOf(
        vocabulary,
        ASSERTIONS.map((one) => ({
          ...one,
          test: one.test.replace(TREE, OTHER),
        })),
        [{ name: "cascade-vocabulary", iri: OTHER, revision: "def" }],
      );
      assert.deepEqual(reported(moved), [
        `the report was run with ${OTHER}, the pages are built from ${TREE}`,
      ]);
      assert.equal(resultOfOne(moved), "passed");
    });

    it("warns when the results name no vocabulary, and when none matches an example", async () => {
      const none = await pagesOf(
        vocabulary,
        ASSERTIONS.map((one) => ({
          ...one,
          test: one.test.replace(TREE, OTHER),
        })),
        [],
      );
      assert.deepEqual(reported(none), [
        "the report names no cascade-vocabulary it was run with",
        "no result of the report joins an example of the pages",
      ]);
    });
  });

  describe("`specSection`", () => {
    const table = new TextEncoder().encode("| rule | result |\n");
    let tree: ReadonlyMap<string, Uint8Array>;

    before(async () => {
      tree = await hubWith(vocabulary, ASSERTIONS, {
        earl: new TextEncoder().encode("# earl\n"),
        table,
      });
    });

    it("writes the specification under `spec/`, and the conformance page, its JSON, the EARL file and the table under `conformance/`", () => {
      for (const path of [
        "spec/index.html",
        "spec/naming.html",
        "spec/kim.html",
        "spec/spec.css",
        "conformance/index.html",
        "conformance/results.json",
        "conformance/earl.ttl",
        "conformance/table.md",
      ])
        assert.ok(tree.has(path), path);
    });
  });

  describe("with no conformance results", () => {
    let tree: ReadonlyMap<string, Uint8Array>;
    let conformance: ReturnType<typeof readPage>;

    before(async () => {
      tree = await hubWith(vocabulary, []);
      conformance = readPage(treeText(tree, "conformance/index.html"));
    });

    it("shows every example as not run", () => {
      assert.match(conformance.said, /No result of a conformance report/);
      assert.match(conformance.said, /Naming 4 2 0 0 3/);
    });
  });
});
