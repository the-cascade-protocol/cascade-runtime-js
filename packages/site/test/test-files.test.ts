import assert from "node:assert/strict";
import { describe, it } from "node:test";

/** The script, as the compiled test reaches it: this file is in packages/site/dist/test. */
const SCRIPT = new URL("../../../../scripts/test-files.mjs", import.meta.url);
const { suiteOptions } = (await import(SCRIPT.href)) as {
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

    it("does not end the run before its reporters have the last events, which leaves a describe unclosed in the JUnit report", () => {
      assert.ok(!suiteOptions([], {}, 8).includes("--test-force-exit"));
    });
  });
});
