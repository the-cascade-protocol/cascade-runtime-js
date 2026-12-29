import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { claimingImport } from "./claiming.js";
import { CASCADE, dosage, prescriptions } from "./dosage-bundles.js";
import { openWithSession, written } from "./writing.js";

// A FHIR prescription with two dosages, one of them with a bound written to the minute. The runtime evaluates the
// node shapes' SPARQL constraints on an import, so a dosage the shapes would refuse is a refused import: this one is
// not. Each dosage is a node of its own, named by cascade:NestedNodeNamingRule from the version, and the facts the pod
// gives of the entry tell the two apart by it.

const prescription = (dosages: object[]) => prescriptions([dosages]);

describe("two dosages of one FHIR prescription, imported · session.import(), store.entry()", () => {
  const rows: { value: string; node: string | undefined }[][] = [];
  const padded: {
    value: string;
    node: string | undefined;
    part: string | undefined;
  }[][] = [];
  const nodes = (order: object[]) => async () => {
    const { pod, session } = await openWithSession();
    try {
      written(await claimingImport(pod, session, prescription(order)));
      const [row] = pod.store.entries({ kind: "medication" }).items;
      const facts = pod.store.entry(row!.ref!)!.fields;
      const of = (field: string) =>
        facts
          .filter((fact) => fact.field === `${CASCADE}${field}`)
          .map(({ value, node }) => ({ value, node }));
      rows.push(of("dosageRepeatFrequency"));
      padded.push(
        facts
          .filter((fact) => fact.field === `${CASCADE}timeAsWritten`)
          .map(({ value, node, part }) => ({ value, node, part })),
      );
    } finally {
      await pod.close();
    }
  };
  const day = dosage(1, "2026-03-02T09:15:00Z");
  const night = dosage(2, "2026-03-02T21:30Z");
  before(async () => {
    await nodes([day, night])();
    await nodes([night, day])();
  });

  it("is not refused, and gives each dosage's frequency on a node of its own, whichever order the source lists them", () => {
    for (const each of rows) {
      assert.equal(each.length, 2);
      assert.equal(new Set(each.map(({ node }) => node)).size, 2);
      assert.ok(each.every(({ node }) => node !== undefined));
    }
    assert.deepEqual(
      rows.map((each) => each.map(({ value }) => value).sort()),
      [
        ["1", "2"],
        ["1", "2"],
      ],
    );
    // The same dosage is the same step of its version's name, in either order the source lists them (the two sources
    // are two documents, so the versions differ).
    const named = (each: (typeof rows)[number]) =>
      each.map(({ value, node }) => `${value} ${node?.split("#")[1]}`).sort();
    assert.deepEqual(named(rows[0]!), named(rows[1]!));
  });

  it("holds a bound written to the minute as a padded time on a node under its dosage's node, `<node>-padded-dosageBoundsPeriodStart`, with what the source wrote", () => {
    for (const [i, each] of padded.entries()) {
      assert.equal(each.length, 1, "one padded time, on the night dosage");
      const [{ part, node, value }] = each as [(typeof each)[number]];
      assert.equal(part, "structuredDosage/paddedDateTime");
      assert.equal(value, "2026-03-02T21:30Z");
      assert.ok(node?.endsWith("-padded-dosageBoundsPeriodStart"), node);
      assert.ok(
        rows[i]!.some((dosage) => node?.startsWith(`${dosage.node}-`)),
        `${node} is under one of the dosages' nodes`,
      );
    }
  });
});
