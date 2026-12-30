import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { priyasPod } from "./priyas-pod.js";

// Kestrel Harbor's C-CDA of Priya's (the vocabulary's conformance/priya-natarajan, E3) imported into a pod with no
// build, its files taken into the store as the import writes them. The names are those the document gives.

describe("each kind imported into the store, listed by the entry calls", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  /** The names `entries` lists for a kind, in order. */
  const names = (kind: string): (string | null)[] =>
    priya.index.calls
      .entries({ kind, limit: 100 })
      .items.map(({ name }) => name)
      .sort();

  it("lists Kestrel Harbor's medications by the drug each names (P2, P4)", () => {
    assert.deepEqual(names("medication"), [
      "amlodipine 5 MG Oral Tablet",
      "lisinopril 10 MG Oral Tablet",
    ]);
  });

  it("lists its problem by the condition it names", () => {
    assert.deepEqual(names("condition"), ["Essential hypertension"]);
  });

  it("lists its potassium by the test it names (P3)", () => {
    const labs = names("lab-result");
    assert.ok(labs.includes("Potassium [Moles/volume] in Serum or Plasma"));
    // Its source calls each blood pressure a vital sign, so neither is one.
    assert.ok(!labs.some((name) => /blood pressure/i.test(name ?? "")));
    assert.equal(
      names("observation").filter((name) => /blood pressure/i.test(name ?? ""))
        .length,
      2,
    );
  });

  it("gives its potassium the LOINC code the document states, as a table finds it", () => {
    const [potassium] = priya.index.calls.entries({
      kind: "lab-result",
      q: "potassium",
      fields: ["codes"],
    }).items;
    assert.deepEqual(potassium?.codes, ["http://loinc.org/rdf/2823-3"]);
  });

  it("gives its problem the SNOMED CT code the document states", () => {
    const [problem] = priya.index.calls.entries({
      kind: "condition",
      fields: ["codes"],
    }).items;
    assert.deepEqual(problem?.codes, ["http://snomed.info/id/59621000"]);
  });

  it("finds a status whatever its case", () => {
    const { calls } = priya.index;
    const active = calls.entries({
      kind: "medication",
      status: "active",
    }).items;
    assert.ok(active.length > 0);
    assert.deepEqual(
      calls.entries({ kind: "medication", status: "ACTIVE" }).items,
      active,
    );
  });

  it("gives every kind the word KINDS gives it", () => {
    assert.ok(priya.index.calls.kinds().includes("lab-result"));
    assert.ok(priya.index.calls.kinds().includes("note"));
    assert.ok(priya.index.calls.kinds().includes("dispense"));
  });

  it("takes visits and practitioners as kinds", () => {
    for (const kind of ["encounter", "practitioner"])
      assert.ok(priya.index.calls.kinds().includes(kind), kind);
  });
});
