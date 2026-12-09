import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  HOT_SPOTS,
  importBench,
  type Measured,
  syntheticPulls,
} from "./import-bench.js";

interface Entry {
  resourceType: string;
  id: string;
  result?: { reference: string }[];
  context?: { related: { reference: string }[] };
  code?: { coding: { code: string }[] };
  vaccineCode?: { coding: { code: string }[] };
  medicationCodeableConcept?: { coding: { code: string }[] };
  effectiveDateTime?: string;
  onsetDateTime?: string;
  authoredOn?: string;
  occurrenceDateTime?: string;
  performedDateTime?: string;
}

/** The entries of each pull of `total` resources, as the Bundles hold them. */
function entriesOf(total: number, repeats?: boolean): { resource: Entry }[][] {
  return syntheticPulls(total, { repeats }).map(
    (pull) =>
      (
        JSON.parse(new TextDecoder().decode(pull.get("pull/bundle.json"))) as {
          entry: { resource: Entry }[];
        }
      ).entry,
  );
}

/** The records of the pulls that stand for themselves, each once: every entry but the reports and notes made from laboratory results. */
function bundleOf(
  total: number,
  repeats?: boolean,
): { entry: { resource: Entry }[] } {
  return {
    entry: [
      ...new Map(
        entriesOf(total, repeats)
          .flat()
          .filter(({ resource }) => /^r[0-9]+$/.test(resource.id))
          .map((one) => [one.resource.id, one]),
      ).values(),
    ],
  };
}

/**
 * The import bench imports a synthetic pull of one hospital as the app does, and reports the time and the counts of
 * each place an import spends it, so that a speed-up is argued from a measurement.
 */
// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("import-bench.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  describe("Timing an import by mechanism · importBench(), syntheticPull(), probing()", () => {
    let run: Measured;

    before(async () => {
      run = await importBench(200);
    });

    describe("given a pull of 200 resources", () => {
      it("imports it, with nothing refused, and reports every hot spot's span with a non-zero count of calls", () => {
        assert.equal(run.refused, undefined);
        assert.ok(run.wrote > 0);
        for (const name of HOT_SPOTS.spans)
          assert.ok(
            (run.spans.find((span) => span.name === name)?.calls ?? 0) > 0,
            `${name} was not measured`,
          );
      });
    });

    describe("given a pull of no resources, one, and ten", () => {
      it("saves a Bundle of that many entries, each with an id of its own", () => {
        for (const total of [0, 1, 10]) {
          const { entry } = bundleOf(total);
          assert.equal(entry.length, total);
          assert.equal(new Set(entry.map((e) => e.resource.id)).size, total);
        }
      });
    });
  });
});
