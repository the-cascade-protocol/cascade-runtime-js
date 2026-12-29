import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kitDownload } from "cascade-runtime/fixtures";
import { pullFiles } from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// Vital signs as the adapters carry them, read through the pod: the C-CDA Vital Signs Organizer of the Kestrel Harbor
// summary reads as a panel with its members' values and units, and a blood pressure from FHIR reads as one record whose
// components are a systolic and a diastolic (the vocabulary's rule C6d: queries/derivations/blood-pressure-pairs.rq).

const BASE = "https://fhir.example/r4";
const LOINC = "http://loinc.org";
const CATEGORY = "http://terminology.hl7.org/CodeSystem/observation-category";

const vital = (id: string, code: string, display: string, extra: object) => ({
  fullUrl: `${BASE}/Observation/${id}`,
  resource: {
    resourceType: "Observation",
    id,
    status: "final",
    category: [{ coding: [{ system: CATEGORY, code: "vital-signs" }] }],
    code: { coding: [{ system: LOINC, code, display }] },
    subject: { reference: "Patient/pat-1" },
    effectiveDateTime: "2026-03-02T07:30:00Z",
    ...extra,
  },
});

const mmHg = (value: number) => ({
  valueQuantity: {
    value,
    unit: "mmHg",
    system: "http://unitsofmeasure.org",
    code: "mm[Hg]",
  },
});

const bundle = () =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "pat-1",
      source: "Vitals Hospital",
      retrievedAt: "2026-11-01T09:00:00Z",
      searches: [{ type: "Observation", category: "vital-signs" }],
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          vital("bp", "85354-9", "Blood pressure panel", {
            component: [
              {
                code: {
                  coding: [
                    { system: LOINC, code: "8480-6", display: "Systolic" },
                  ],
                },
                ...mmHg(120),
              },
              {
                code: {
                  coding: [
                    { system: LOINC, code: "8462-4", display: "Diastolic" },
                  ],
                },
                ...mmHg(80),
              },
            ],
          }),
          vital("sys", "8480-6", "Systolic", mmHg(148)),
          vital("dia", "8462-4", "Diastolic", mmHg(92)),
          vital("panel", "85353-1", "Vital signs panel", {
            hasMember: [
              { reference: "Observation/sys" },
              { reference: "Observation/dia" },
            ],
          }),
        ],
      },
    },
    "pull",
  );

describe("Reading vital signs as the adapters carry them", () => {
  it("reads a FHIR blood pressure as one record whose components are a systolic and a diastolic, and a vital signs panel by its members", async () => {
    const { pod, session } = await openWithSession();
    try {
      written(await claimingImport(pod, session, bundle()));
      const entries = pod.store.entries({
        kind: "observation",
        fields: ["id", "value", "unit"],
        include: ["members"],
      }).items;
      const shown = entries.map((entry) => ({
        name: entry.name,
        value: entry.value,
        unit: entry.unit,
        components: (entry.members ?? []).flatMap(
          (member) => member.components ?? [],
        ),
        members: (entry.members ?? []).flatMap(
          (member) => member.members ?? [],
        ),
      }));
      const pressure = shown.find(({ components }) => components.length > 0);
      // The components come in the order of their nodes' names, which are hashes; the unit is as the source wrote it.
      assert.deepEqual(
        pressure?.components
          .map(({ name, value, unit, pairedDiastolic }) => [
            name,
            value,
            unit,
            pairedDiastolic !== undefined,
          ])
          .sort(),
        [
          ["Diastolic", "80", "mmHg", false],
          ["Systolic", "120", "mmHg", true],
        ],
      );
      const panel = shown.find(({ members }) => members.length > 0);
      assert.equal(panel?.members.length, 2);
      assert.equal(
        panel?.members.filter(({ pairedDiastolic }) => pairedDiastolic).length,
        1,
      );
      assert.deepEqual(
        shown
          .filter(({ value }) => value !== undefined)
          .map(({ value, unit }) => [value, unit])
          .sort(),
        [
          ["148", "mmHg"],
          ["92", "mmHg"],
        ],
      );
    } finally {
      await pod.close();
    }
  });

  it("reads the Vital Signs Organizer of the Kestrel Harbor C-CDA as a panel, its members 148 over 92 mm[Hg] as one pair", async () => {
    const { pod, session } = await openWithSession();
    try {
      written(
        await claimingImport(
          pod,
          session,
          await kitDownload(
            "priya-natarajan",
            "kestrel-harbor-health-summary.xml",
          ),
        ),
      );
      const entries = pod.store.entries({
        kind: "observation",
        fields: ["id", "value", "unit"],
        include: ["members"],
      }).items;
      const panels = entries.filter((entry) =>
        (entry.members ?? []).some(
          (member) => (member.members ?? []).length > 0,
        ),
      );
      assert.equal(panels.length, 1);
      const [panel] = panels;
      const named = (panel?.members ?? []).flatMap(
        (member) => member.members ?? [],
      );
      assert.equal(named.length, 2);
      assert.equal(
        named.filter(({ pairedDiastolic }) => pairedDiastolic).length,
        1,
      );
      const values = entries
        .filter(({ value }) => value === "148" || value === "92")
        .map(({ value, unit }) => [value, unit])
        .sort();
      assert.deepEqual(values, [
        ["148", "mm[Hg]"],
        ["92", "mm[Hg]"],
      ]);
    } finally {
      await pod.close();
    }
  });
});
