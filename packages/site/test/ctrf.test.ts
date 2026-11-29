import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NODE_UNLISTED } from "./runner-reports.js";
import {
  CTRF_NAME,
  CTRF_SUITE,
  ctrfOf,
  ctrfPath,
  DESCRIBED,
  GROUPED,
  pageWith,
  R,
  RUN,
  unmeasuredCtrf,
} from "./tests-page.js";

/**
 * Beside each page the site writes the same results as CTRF, a JSON format for test reports, for an agent that would
 * rather read data than a page. It holds what the page shows: levels, descriptions and rule links.
 */
describe("Test results for an agent · <repository>.ctrf.json", () => {
  describe("with a run's report", () => {
    it("writes the file beside the suite's page", async () => {
      const { tree } = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
      assert.ok(tree.has(ctrfPath(R)));
    });

    it("holds every case with the names of the levels above it, its status and its duration", async () => {
      const { tree } = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
      assert.deepEqual(
        ctrfOf(tree).results.tests.map(
          ({ suite = [], name, status, duration }) => [
            [...suite, name],
            status,
            duration,
          ],
        ),
        [
          [["a pod", "accepts a record"], "passed", 2],
          [["a pod", "rejects a gap"], "failed", 500],
        ],
      );
    });

    it("counts as the page does", async () => {
      const { page, tree } = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
      const { summary } = ctrfOf(tree).results;
      assert.equal(summary["tests"], 2);
      assert.equal(summary["passed"], 1);
      assert.equal(summary["failed"], 1);
      assert.match(page.said, /1 of 2 cases fail/);
    });

    it("counts a failure node reports outside the cases as failed", async () => {
      const { tree } = await pageWith({
        runtime: { report: NODE_UNLISTED, ...RUN },
      });
      assert.equal(ctrfOf(tree).results.summary["failed"], 1);
    });
  });

  describe("with a suite whose report is CTRF", () => {
    it("carries the marker that no case was timed, and the run's real start and stop", async () => {
      const { tree } = await pageWith({}, [
        {
          suite: CTRF_SUITE,
          run: { ...RUN, report: unmeasuredCtrf(1000, 4500) },
        },
      ]);
      const written = ctrfOf(tree, CTRF_NAME) as unknown as {
        results: {
          extra?: { caseDurations?: string };
          summary: { start: number; stop: number; duration: number };
          tests: { duration: number }[];
        };
      };
      assert.equal(written.results.extra?.caseDurations, "unmeasured");
      assert.ok(written.results.tests.every((t) => t.duration === 0));
      const { start, stop, duration } = written.results.summary;
      assert.equal(start, 1000);
      assert.equal(stop, 4500);
      assert.equal(duration, 3500);
    });
  });

  describe("with doc comments and rules", () => {
    it("carries the description and rule links of each level above a case, and the case's own description", async () => {
      const { tree } = await pageWith({
        runtime: { report: GROUPED, ...RUN },
      });
      const one = ctrfOf(tree).results.tests.find(
        (t) => t.name === "keeps the records unclaimed",
      );
      assert.equal(one?.extra?.description, "Nothing is dropped.");
      assert.deepEqual(one?.extra?.levels, [
        {
          name: "Importing a health export",
          description: "Reads an export into the pod.\n\nThe pod keeps it.",
          rules: [
            {
              feature: "pod-import",
              id: "R19",
              href: "../../../spec/pod-import.html#r19",
            },
          ],
        },
        {
          name: "when nobody has claimed the patient",
          description: "A patient nobody claimed.",
        },
      ]);
    });
  });
});
