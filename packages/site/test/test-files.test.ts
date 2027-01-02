import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** The script, as the compiled test reaches it: this file is in packages/site/dist/test. */
const SCRIPT = new URL("../../../../scripts/test-files.mjs", import.meta.url);
const { compiledTests, partOf, SLOW, suiteOptions } = (await import(
  SCRIPT.href
)) as {
  compiledTests: () => string[];
  partOf: (files: readonly string[], part: string) => string[];
  SLOW: Readonly<Record<string, number>>;
  suiteOptions: (
    given?: string[],
    env?: Record<string, string>,
    processors?: number,
  ) => string[];
};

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
  });

  describe("given a part of the suite to run, as `CASCADE_TEST_PART` names it", () => {
    const every = compiledTests();

    it("puts every test file in exactly one of the parts", () => {
      for (const total of [1, 2, 3, 5]) {
        const parts = Array.from({ length: total }, (_, at) =>
          partOf(every, `${at}/${total}`),
        );
        assert.deepEqual(parts.flat().sort(), [...every].sort());
        assert.ok(
          parts.every((files) => files.length > 0),
          `${total} parts`,
        );
      }
    });

    it("puts a file it has no time of in one of them too", () => {
      const added = [...every, "packages/site/dist/test/added.test.js"];
      assert.deepEqual(
        [...partOf(added, "0/2"), ...partOf(added, "1/2")].sort(),
        [...added].sort(),
      );
    });

    it("names no slow file that is not there", () => {
      const there = every.map((path) => path.replaceAll("\\", "/"));
      assert.deepEqual(
        Object.keys(SLOW).filter((path) => !there.includes(path)),
        [],
      );
    });

    it("refuses a part that is not one of them", () => {
      for (const bad of ["2/2", "1", "a/2", "0/0", "-1/2"])
        assert.throws(() => partOf(every, bad), /CASCADE_TEST_PART/, bad);
    });
  });
});
