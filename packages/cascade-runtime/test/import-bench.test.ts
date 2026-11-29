import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPod } from "cascade-runtime";
import { probing } from "@cascade-runtime/runtime/probe";
import {
  HOT_SPOTS,
  importBench,
  type Measured,
  profileOf,
  syntheticPull,
  syntheticPulls,
  tableOf,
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

/** Each rebuild of the pod the run made, named by the steps it followed, with how many were made. */
function rebuildsOf(run: Measured): [string, number][] {
  return run.spans
    .filter(({ name }) => name.startsWith("core-pod.step.rebuild:"))
    .map(({ name, calls }): [string, number] => [name, calls])
    .sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * The import bench imports a synthetic pull of one hospital as the app does, and reports the time and the counts of
 * each place an import spends it, so that a speed-up is argued from a measurement.
 */
describe("Timing an import by mechanism · importBench(), syntheticPull(), probing()", () => {
  let run: Measured;

  before(async () => {
    run = await importBench(200);
  });

  describe("given a pull of 200 resources", () => {
    it("imports it, with nothing refused", () => {
      assert.equal(run.refused, undefined);
      assert.ok(run.wrote > 0);
    });

    it("reports every hot spot's span with a non-zero count of calls", () => {
      for (const name of HOT_SPOTS.spans)
        assert.ok(
          (run.spans.find((span) => span.name === name)?.calls ?? 0) > 0,
          `${name} was not measured`,
        );
    });

    it("rebuilds the pod twice, once for the import and the judgment that claims its patient and once after the matcher's run, not after each of the three steps", () => {
      assert.deepEqual(rebuildsOf(run), [
        ["core-pod.step.rebuild:import+judge", 1],
        ["core-pod.step.rebuild:match", 1],
      ]);
    });

    it("prints the table, with a row for each hot spot", () => {
      const table = tableOf(run);
      for (const name of [...HOT_SPOTS.spans, ...HOT_SPOTS.counts])
        assert.ok(table.includes(name), `${name} is not in the table`);
    });
  });

  describe("given the same pull imported into two pods, one probed, one not", () => {
    it("holds the same triples, the probe running the views one at a time and a plain import running them together", async () => {
      const profiles = await profileOf("first");
      const imported = async (probed: boolean) => {
        const folder = await mkdtemp(join(tmpdir(), "import-probed-"));
        const pod = await openPod(folder);
        try {
          const pull = () =>
            pod.import(syntheticPull(40, { hospital: "first" }), {
              claimProfiles: profiles,
            });
          if (probed) await probing(pull);
          else await pull();
          return (await pod.ask("record/Which entry shows it"))
            .map((row) =>
              JSON.stringify([
                row.recordLabel,
                row.entryLabel,
                String(row.view).split("/").at(-1),
              ]),
            )
            .sort();
        } finally {
          await pod.close();
          await rm(folder, { recursive: true, force: true });
        }
      };
      const plain = await imported(false);
      assert.ok(plain.length > 0);
      assert.deepEqual(await imported(true), plain);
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
