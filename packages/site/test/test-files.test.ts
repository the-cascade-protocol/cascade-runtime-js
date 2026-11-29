import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/** The script, as the compiled test reaches it: this file is in packages/site/dist/test. */
const SCRIPT = new URL("../../../../scripts/test-files.mjs", import.meta.url);
const { compiledTests, suiteOptions } = (await import(SCRIPT.href)) as {
  compiledTests: (group?: "listed" | "unlisted") => string[];
  suiteOptions: (
    given?: string[],
    env?: Record<string, string>,
    processors?: number,
  ) => string[];
};

const files = (group?: "listed" | "unlisted"): string[] =>
  compiledTests(group).map((path) => path.split("\\").join("/"));

/**
 * `scripts/test-files.mjs` names the compiled test files `scripts/test.mjs` runs. CI runs the files each package's
 * `test/spec.json` lists as `randomOrder` in a random order and the rest as written, so the suite is run once, whole.
 */
describe("Choosing the files a suite runs · scripts/test-files.mjs", () => {
  describe("with the suite in two parts, listed and unlisted", () => {
    it("names every file once between them", () => {
      const all = files();
      const parts = [...files("listed"), ...files("unlisted")];
      assert.ok(all.length > 100, `${all.length} files`);
      assert.deepEqual([...parts].sort(), [...all].sort());
      assert.equal(new Set(parts).size, parts.length);
    });
  });
});

const count = (options: string[], flag: string): string | undefined =>
  options
    .find((option) => option.startsWith(`${flag}=`))
    ?.slice(flag.length + 1);

/**
 * `scripts/test.mjs` passes `node --test` the options `suiteOptions()` names, so that a suite on a laptop runs few files at
 * once, a test that hangs fails by name, and `npm test` is the unit suite: the case that runs the whole conformance command
 * is skipped unless a report is named, which `conformance (native)` writes and asserts on in every CI run.
 */
describe("Setting how a suite runs · scripts/test-files.mjs", () => {
  describe("given a machine with some number of processors", () => {
    it("runs at most 3 files at once, and one fewer than the processors when that is less", () => {
      const caps = [1, 2, 4, 8, 64].map((processors) =>
        count(suiteOptions([], {}, processors), "--test-concurrency"),
      );
      assert.deepEqual(caps, ["1", "1", "3", "3", "3"]);
    });

    it("refuses a variable that is not a whole number above 0", () => {
      for (const bad of ["0", "many"])
        assert.throws(
          () => suiteOptions([], { CASCADE_TEST_TIMEOUT: bad }, 8),
          /CASCADE_TEST_TIMEOUT/,
          bad,
        );
    });

    it("does not end the run before its reporters have the last events, which leaves a describe unclosed in the JUnit report", () => {
      assert.ok(!suiteOptions([], {}, 8).includes("--test-force-exit"));
    });
  });

  describe("given a conformance report, or none", () => {
    const skips = (env: Record<string, string>): string[] =>
      suiteOptions([], env, 8)
        .filter((option) => option.startsWith("--test-skip-pattern="))
        .map((option) => option.slice("--test-skip-pattern=".length));

    it("runs that case against the report CASCADE_CONFORMANCE_REPORT names", () => {
      assert.deepEqual(skips({ CASCADE_CONFORMANCE_REPORT: "earl.nt" }), []);
    });

    it("skips a heading that conformance.test.ts still has", () => {
      const source = readFileSync(
        "packages/runtime/test/conformance.test.ts",
        "utf8",
      );
      const [pattern = ""] = skips({});
      assert.ok(source.includes(`describe("${pattern} ·`), pattern);
    });
  });
});
