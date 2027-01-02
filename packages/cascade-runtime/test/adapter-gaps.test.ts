import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Pod, pullFiles, type Session } from "cascade-runtime";
import {
  type Adapter,
  appPackageUrl,
  type Conversion,
} from "@cascade-runtime/runtime";
import { componentsOf } from "@cascade-runtime/runtime/node";
import { resolved } from "../src/node/resolved.js";
import { openPodWith } from "../src/pod.js";
import { type PodReads, TOOLS } from "../src/pod-tools.js";
import { claimingImport } from "./claiming.js";
import { APP, subjectSession, written } from "./writing.js";

// What an adapter refuses to write is read back after the import, whatever its kind: each real adapter's own findings of
// a document are what the reads give, and so is one finding of every kind the two adapters' schemes of gaps list.

type ConversionFinding = Conversion["findings"][number];

const BASE = "https://north.example.invalid/R4";
const KINDS = { fhir: "fhir-r4/v1-draft#", ccda: "ccda/v1-draft#" } as const;
const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));

/** A made-up hospital's answer: a glucose with a third range its adapter does not read, and a tablet with two doses. */
const fhir = () =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "p1",
      source: "North",
      retrievedAt: "2026-11-21T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            resourceType: "Patient",
            id: "p1",
            name: [{ family: "Example", given: ["Synthetic"] }],
          },
          {
            resourceType: "Observation",
            id: "glucose",
            status: "final",
            category: [
              {
                coding: [
                  {
                    system:
                      "http://terminology.hl7.org/CodeSystem/observation-category",
                    code: "laboratory",
                  },
                ],
              },
            ],
            code: {
              coding: [{ system: "http://loinc.org", code: "15074-8" }],
              text: "Glucose",
            },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-11-20",
            valueQuantity: {
              value: 6.3,
              unit: "mmol/L",
              system: "http://unitsofmeasure.org",
              code: "mmol/L",
            },
            referenceRange: [
              {
                low: { value: 3.1, unit: "mmol/L" },
                high: { value: 6.2, unit: "mmol/L" },
              },
              {
                text: "Above 9 mmol/L",
                type: {
                  coding: [
                    {
                      system:
                        "http://terminology.hl7.org/CodeSystem/referencerange-meaning",
                      code: "critical",
                    },
                  ],
                },
              },
            ],
          },
          {
            resourceType: "MedicationRequest",
            id: "tablet",
            status: "active",
            intent: "order",
            medicationCodeableConcept: { text: "Aspirin 81 MG tablet" },
            subject: { reference: "Patient/p1" },
            authoredOn: "2026-11-20",
            dosageInstruction: [
              {
                timing: {
                  repeat: { frequency: 3, period: 1, periodUnit: "d" },
                },
                doseAndRate: [1, 2].map((value) => ({
                  doseQuantity: { value, unit: "tablet" },
                })),
              },
            ],
          },
        ].map((resource) => ({
          fullUrl: `${BASE}/${resource.resourceType}/${resource.id}`,
          resource,
        })),
      },
    },
    "North",
  );

/** A made-up C-CDA document of one medication, whose author states more than is carried of an author. */
const ccda = () =>
  new Map([
    [
      "original.xml",
      new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/><typeId root="2.16.840.1.113883.1.3" extension="POCD_HD000040"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/><templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="2.16.840.1.113883.19.5.99999.1" extension="DOC-1"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/><title>Continuity of Care Document</title>
  <effectiveTime value="20261120090000+0000"/><confidentialityCode code="N" codeSystem="2.16.840.1.113883.5.25"/><languageCode code="en-US"/>
  <recordTarget><patientRole><id root="2.16.840.1.113883.19.5.99999.4" extension="MRN-1"/><patient><name use="L"><given>Synthetic</given><family>Example</family></name><administrativeGenderCode code="M" codeSystem="2.16.840.1.113883.5.1"/><birthTime value="19790214"/></patient></patientRole></recordTarget>
  <author><time value="20261120090000+0000"/><assignedAuthor><id root="2.16.840.1.113883.4.6" extension="1234567893"/><telecom use="WP" value="tel:+1-555-555-1212"/><representedOrganization><id root="2.16.840.1.113883.4.6" extension="1234567893"/><name>Example Hospital</name></representedOrganization></assignedAuthor></author>
  <custodian><assignedCustodian><representedCustodianOrganization><id root="2.16.840.1.113883.4.6" extension="1234567893"/><name>Example Hospital</name></representedCustodianOrganization></assignedCustodian></custodian>
  <component><structuredBody><component><section>
    <templateId root="2.16.840.1.113883.10.20.22.2.1.1" extension="2014-06-09"/><code code="10160-0" codeSystem="2.16.840.1.113883.6.1"/><title>Medications</title><text><paragraph>Aspirin.</paragraph></text>
    <entry typeCode="DRIV"><substanceAdministration classCode="SBADM" moodCode="INT"><templateId root="2.16.840.1.113883.10.20.22.4.16" extension="2014-06-09"/><id root="2.16.840.1.113883.19.5.99999.9" extension="M-1"/><statusCode code="active"/><effectiveTime xsi:type="IVL_TS"><low value="20261120"/></effectiveTime>
      <consumable><manufacturedProduct classCode="MANU"><templateId root="2.16.840.1.113883.10.20.22.4.23" extension="2014-06-09"/><manufacturedMaterial><code code="243670" displayName="aspirin 81 MG Oral Tablet" codeSystem="2.16.840.1.113883.6.88"/></manufacturedMaterial></manufacturedProduct></consumable></substanceAdministration></entry>
  </section></component></structuredBody></component>
</ClinicalDocument>`),
    ],
  ]);

/** Every kind of gap the adapters' schemes list, by the folders their files are read from. */
async function everyKind(): Promise<string[]> {
  const components = await componentsOf(PACKAGE);
  const kinds: string[] = [];
  for (const followed of components.config.adapters) {
    const { folder } = await components.adapter(followed);
    const vocab = join(folder, "vocab");
    for (const name of await readdir(vocab))
      if (/-gaps\.ttl$/.test(name)) {
        const text = await readFile(join(vocab, name), "utf8");
        for (const [, prefix, kind] of text.matchAll(
          /^(\w+):(\w+) a skos:Concept /gm,
        ))
          kinds.push(
            `https://ns.cascadeprotocol.org/adapter/${KINDS[prefix as keyof typeof KINDS]}${kind}`,
          );
      }
  }
  return kinds;
}

describe("What an adapter refused to write, looked up after the import · store.import(), store.record(), get_record, get_import", () => {
  /** What the adapters gave, in the order they converted. */
  const made: ConversionFinding[][] = [];
  /** Findings the next conversions say besides their own. */
  let more: readonly ConversionFinding[] = [];
  let pod: Pod;
  let session: Session;

  before(async () => {
    const parts = await resolved();
    pod = await openPodWith(
      {
        ...parts,
        loadAdapters: async () => {
          const loaded = await parts.loadAdapters();
          const telling = (adapter: Adapter): Adapter => ({
            accepts: (document) => adapter.accepts(document),
            convert: async (document, options) => {
              const conversion = await adapter.convert(document, options);
              const findings = [...conversion.findings, ...more];
              made.push(findings);
              return { ...conversion, findings };
            },
            free: () => adapter.free(),
          });
          return {
            ...loaded,
            adapters: (type) => loaded.adapters(type).map(telling),
          };
        },
      },
      undefined,
      { app: appPackageUrl(APP) },
    );
    session = await subjectSession(pod);
  });
  after(() => pod.close());

  const imported = async (files: ReadonlyMap<string, Uint8Array>) => {
    made.length = 0;
    const { activity } = written(await claimingImport(pod, session, files));
    return pod.store.import(activity!)!;
  };
  const gapsOf = (read: Awaited<ReturnType<typeof imported>>) =>
    read.adapterGaps.flatMap(({ gaps }) => gaps!);
  const kindsOf = (gaps: readonly { kind: string }[]) =>
    gaps.map(({ kind }) => kind).sort();
  const run = (name: string, input: object) =>
    TOOLS.find((tool) => tool.name === name)!.run(
      { store: async () => pod.store } as unknown as PodReads,
      { pod: "p", ...input },
    ) as Promise<Record<string, unknown>>;

  it("gives every finding each real adapter made, and files none of them for the person to review", async () => {
    for (const files of [fhir(), ccda()]) {
      const read = await imported(files);
      const findings = made.flat();
      assert.ok(findings.length > 0);
      assert.deepEqual(
        kindsOf(gapsOf(read)),
        kindsOf(findings.map(({ gap }) => ({ kind: gap }))),
      );
      assert.equal(
        gapsOf(read).filter(({ value }) => value !== null).length,
        findings.filter(({ value }) => value !== undefined).length,
      );
      assert.ok(gapsOf(read).every(({ at }) => at !== ""));
      assert.deepEqual(read.findings, []);
    }
    assert.deepEqual(
      pod.store.review().filter(({ kind }) => kind !== "profile-unanswered"),
      [],
    );
  });

  it("gives one of every kind the adapters' schemes of gaps list", async () => {
    const kinds = await everyKind();
    assert.ok(kinds.length > 100, `${String(kinds.length)} kinds`);
    more = kinds.map((gap) => ({ gap, record: "/entry/0", at: "/resource" }));
    try {
      const own = new Map(
        [...fhir()].map(([path, bytes]): [string, Uint8Array] => [
          path,
          path.endsWith(".json")
            ? new TextEncoder().encode(
                new TextDecoder()
                  .decode(bytes)
                  .replaceAll("2026-11-20", "2026-11-19"),
              )
            : bytes,
        ]),
      );
      const told = new Set(kindsOf(gapsOf(await imported(own))));
      assert.deepEqual(
        kinds.filter((kind) => !told.has(kind)),
        [],
      );
    } finally {
      more = [];
    }
  });

  it("tells an assistant that a record's dose or range did not come in, and where it stands in the source", async () => {
    for (const [kind, gap, at] of [
      ["medication", "doseAndRateNotCarried", /doseAndRate/],
      ["lab-result", "referenceRangeNotCarried", /referenceRange\/1/],
    ] as const) {
      const [row] = pod.store.entries({
        kind,
        q: kind === "medication" ? "aspirin" : "glucose",
        include: ["members"],
      }).items;
      const entry = pod.store.entry(row!.ref!)!;
      const { record } = entry.members[0]!;
      const counted = await run("get_record", { record });
      assert.ok(
        (counted["adapterGaps"] as Record<string, number>)[gap]! > 0,
        JSON.stringify(counted["adapterGaps"]),
      );
      const shown = (await run("get_entry", { entry: row!.ref }))[
        "members"
      ] as Record<string, unknown>[];
      assert.deepEqual(shown[0]!["adapterGaps"], counted["adapterGaps"]);
      const placed = (await run("get_record", { record, gaps: true }))[
        "adapterGaps"
      ] as { kind: string; at: string }[];
      assert.match(placed.find((each) => each.kind === gap)!.at, at);
    }
  });

  it("tells an assistant an import's gaps by kind with a count, and the places of a kind it asks for", async () => {
    const { items } = pod.store.imports({});
    const id = items.find(({ adapter }) => /ccda/i.test(adapter ?? ""))!.id;
    const counts = (await run("get_import", { import: id }))[
      "adapterGaps"
    ] as Record<string, number>;
    const [kind, count] = Object.entries(counts)[0]!;
    const places = (await run("get_import", { import: id, gaps: kind }))[
      "adapterGaps"
    ] as { kind: string; at: string }[];
    assert.equal(places.length, Math.min(count, 50));
    assert.ok(places.every((each) => each.kind === kind));
    assert.ok(places.every(({ at }) => /^\/ClinicalDocument/.test(at)));
  });
});
