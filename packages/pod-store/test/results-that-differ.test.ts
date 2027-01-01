import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import { type Case, CASES, filesOf, FLAG } from "./differing-results.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { meanings } from "./meanings.js";

// A result's row shows the flags of the value it shows, and says when another record gives another value (the vocabulary's
// C6i, #1564): a 7.1 never reads as normal by the flag of a 4.1, and a critical flag of a number not shown is said.

const unread = { read: () => Promise.resolve(undefined) };

/** A store that took each file in turn. */
async function taking(files: ReturnType<typeof filesOf>): Promise<PodIndex> {
  const index = new PodIndex(
    newPodStore(),
    unread,
    ADDRESS,
    undefined,
    meanings,
  );
  for (const [path, turtle] of files)
    await index.take([{ path, triples: await parsed(turtle, path) }]);
  return index;
}

const IN_WORDS = "a newer final record with a reason in words alone";

describe("the row of a result whose records a Same joins", () => {
  for (const [name, case_] of Object.entries<Case>({
    ...CASES,
    [`${IN_WORDS}, which the matcher joined`]: {
      ...CASES[IN_WORDS]!,
      matched: true,
    },
  }))
    it(`of ${name}, shows ${(case_.flags ?? ["no flag"]).join(", ")} and says ${(case_.words ?? ["nothing"]).join(", ")}, in either order`, async () => {
      const files = filesOf(case_);
      for (const order of [files, [...files].reverse()]) {
        const index = await taking(order);
        const { items } = index.calls.entries({
          kind: "lab-result",
          fields: ["id", "flag"],
        });
        assert.equal(items.length, 1);
        const [row] = items;
        assert.deepEqual(
          {
            flags: [row?.flag ?? []].flat(),
            words: row?.disagreements ?? [],
          },
          {
            flags: (case_.flags ?? []).map((flag) => FLAG + flag),
            words: case_.words ?? [],
          },
        );
        const entry = index.calls.entry(
          String((row as unknown as Record<string, unknown>)["id"]),
        );
        assert.deepEqual(entry?.disagreements ?? [], case_.words ?? []);
        // What the review asks of two results is the matcher's finding of them, and no item of these words.
        assert.deepEqual(
          index.reads
            .review()
            .map(({ kind }) => kind)
            .filter((kind) => kind !== "says-no"),
          [],
        );
      }
    });

  it("is said again where a report lists its results", async () => {
    const index = await taking([
      ...filesOf(
        CASES["an ordinary number beside an older one flagged critical"]!,
      ),
      [
        "records/report.ttl",
        `${PREFIXES}:report a cascade:DiagnosticReport .
         :reportV prov:specializationOf :report ; cascade:patient :subject ; <http://purl.obolibrary.org/obo/RO_0002351> :south .
         :reportR a cascade:Revision ; cascade:revisionOf :report ; cascade:version :reportV ;
           cascade:observedAsOf "2026-03-06T00:00:00Z"^^xsd:dateTime .`,
      ],
    ]);
    const { items } = index.calls.entries({
      kind: "report",
      include: [{ name: "results", fields: ["value", "flag"] }],
    });
    const results = (
      items[0] as unknown as { results: readonly Record<string, unknown>[] }
    ).results;
    assert.deepEqual(
      results.map(({ value, flag, disagreements }) => ({
        value,
        flag,
        disagreements,
      })),
      [
        {
          value: "4.1",
          flag: undefined,
          disagreements: [
            "different-result-values",
            "critical-value-not-shown",
          ],
        },
      ],
    );
  });
});
