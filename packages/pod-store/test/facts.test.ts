import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { priyasPod } from "./priyas-pod.js";

// Kestrel Harbor's C-CDA of Priya's (the vocabulary's conformance/priya-natarajan, E3) imported into a pod with no
// build. What the facts calls give is what the document says of each entry's lead: its potassium result of 4.1 mmol/l
// on 27 March 2025 (LOINC 2823-3), lisinopril 10 MG Oral Tablet from 15 June 2023 (RxNorm 314076, the translation of
// the formulary code the source selected) and amlodipine 5 MG Oral Tablet from 1 April 2025 (RxNorm 197361), both
// active, which rule L1 classes MedicationActive.

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const ACTIVE = "https://ns.cascadeprotocol.org/cascade#MedicationActive";

describe("what a screen reads of each entry, from the store", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  it("gives the potassium result's value, unit and time", () => {
    const [potassium, ...more] = priya.index.facts.labResults();
    assert.equal(more.length, 0);
    assert.equal(
      potassium?.test,
      "Potassium [Moles/volume] in Serum or Plasma",
    );
    assert.ok(potassium?.code?.endsWith("2823-3"), potassium?.code);
    assert.equal(potassium?.value, "4.1");
    assert.equal(potassium?.unit, "mmol/l");
    assert.ok(potassium?.performed?.startsWith("2025-03-27"));
  });

  it("gives one test's series when asked by its code, and none for a code the pod has no result for", () => {
    const code = priya.index.facts.labResults()[0]?.code ?? "";
    assert.notEqual(code, "");
    assert.equal(priya.index.facts.labResults({ code }).length, 1);
    assert.deepEqual(priya.index.facts.labResults({ code: `${code}-not` }), []);
  });

  it("gives each medication its RxNorm code, its L1 lifecycle and the day its use started", () => {
    const shown = priya.index.facts
      .medicationHistory()
      .map(({ medication, code, lifecycle, started }) => ({
        medication,
        code,
        lifecycle,
        started: started?.slice(0, 10),
      }));
    assert.deepEqual(shown, [
      {
        medication: "amlodipine 5 MG Oral Tablet",
        code: `${RXNORM}197361`,
        lifecycle: ACTIVE,
        started: "2025-04-01",
      },
      {
        medication: "lisinopril 10 MG Oral Tablet",
        code: `${RXNORM}314076`,
        lifecycle: ACTIVE,
        started: "2023-06-15",
      },
    ]);
  });

  it("names no table as joining an entry no matcher Same joined", () => {
    assert.deepEqual(priya.index.facts.joinedBy(), []);
  });
});
