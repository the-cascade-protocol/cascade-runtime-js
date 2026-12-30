import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { kitDownload } from "cascade-runtime/fixtures";
import { openPod, type Pod, pullFiles } from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { APP, openWithSession, written } from "./writing.js";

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

/** The potassium results both lists hold, each by its reference and how it is known to be a lab result, and the counts. */
const classed = (pod: Pod) => ({
  potassium: pod.store
    .entries({ kind: ["lab-result", "observation"], q: "potassium" })
    .items.map(({ ref, laboratory }) => [ref, laboratory?.answer]),
  counts: pod.store
    .counts()
    .filter(({ kind }) => kind === "lab-result" || kind === "observation"),
});

describe("A result two documents give two classes, with nothing else different", () => {
  it("is listed and counted the same in whichever order they are imported, also once the kept store is made again (C11)", async () => {
    const root = await mkdtemp(join(tmpdir(), "classes-"));
    try {
      const xml = await readFile(
        await kitDownload(
          "priya-natarajan",
          "fernhill-family-clinic-summary-3.xml",
        ),
        "utf8",
      );
      const category = `<sdtc:category xmlns:sdtc="urn:hl7-org:sdtc" code="laboratory" codeSystem="2.16.840.1.113883.4.642.1.1125"/>`;
      const document = async (name: string, after: string) => {
        const path = join(root, `${name}.xml`);
        const changed = xml
          .replace("FFC-CCD-0812B-20931", `FFC-${name}`)
          .replace(
            /(extension="LAB-3302"\/>[\s\S]*?<\/referenceRange>)/,
            `$1${after}`,
          );
        assert.notEqual(changed, xml);
        await writeFile(path, changed);
        return path;
      };
      const plain = await document("PLAIN", "");
      const lab = await document("LAB", category);
      const seen = [];
      for (const [at, order] of [
        [plain, lab],
        [lab, plain],
      ].entries()) {
        const folder = join(root, `pod-${at}`);
        const { pod, session } = await openWithSession(folder);
        for (const each of order)
          written(await claimingImport(pod, session, each));
        const imported = classed(pod);
        await pod.close();
        // A copy of the pod's folder has no store kept beside it: one is made from its files.
        await cp(folder, `${folder}-copy`, { recursive: true });
        const again = await openPod(`${folder}-copy`, { app: APP });
        assert.deepEqual(classed(again), imported);
        await again.close();
        seen.push(imported);
      }
      assert.deepEqual(seen[0], seen[1]);
      assert.deepEqual(
        seen[0]?.potassium.map(([, answer]) => answer),
        ["stated"],
      );
    } finally {
      // Windows may still hold a closed store's file: the folder is the system's temporary one.
      await rm(root, { recursive: true, force: true }).catch(() => {});
    }
  });
});
