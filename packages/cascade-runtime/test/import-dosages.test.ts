import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { pullFiles } from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// A FHIR prescription with two dosages, one of them with a bound written to the minute. The runtime evaluates the
// node shapes' SPARQL constraints on an import, so a dosage the shapes would refuse is a refused import: this one is
// not. Each dosage is a node of its own, named by cascade:NestedNodeNamingRule from the version, and the facts the pod
// gives of the entry tell the two apart by it.

const BASE = "https://fhir.example/r4";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

const prescription = (dosages: object[]) =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "pat-1",
      source: "Dosage Hospital",
      retrievedAt: "2026-11-01T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: `${BASE}/MedicationRequest/rx-1`,
            resource: {
              resourceType: "MedicationRequest",
              id: "rx-1",
              status: "active",
              intent: "order",
              medicationCodeableConcept: {
                coding: [
                  {
                    system: "http://www.nlm.nih.gov/research/umls/rxnorm",
                    code: "617312",
                    display: "atorvastatin calcium 10 MG Oral Tablet",
                  },
                ],
              },
              subject: { reference: "Patient/pat-1" },
              authoredOn: "2026-03-02",
              dosageInstruction: dosages,
            },
          },
        ],
      },
    },
    "pull",
  );

const dosage = (frequency: number, start: string) => ({
  text: `Take ${frequency} a day`,
  timing: {
    repeat: {
      boundsPeriod: { start },
      frequency,
      period: 1,
      periodUnit: "d",
    },
  },
});

describe("two dosages of one FHIR prescription, imported · session.import(), store.entry()", () => {
  const rows: { value: string; node: string | undefined }[][] = [];
  const padded: { value: string; node: string | undefined }[][] = [];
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
      padded.push(of("paddedDateTime"));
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

  it("names a bound written to the minute as the padded time of its dosage's node, `<node>-padded-dosageBoundsPeriodStart`", () => {
    const [first] = rows as [(typeof rows)[number]];
    const [link] = padded as [(typeof padded)[number]];
    assert.ok(link.length > 0, "a padded time is carried");
    for (const { value, node } of link)
      assert.ok(
        first.some((each) => each.node === node) &&
          value === `${node}-padded-dosageBoundsPeriodStart`,
        `${value} is under ${node}`,
      );
  });
});
