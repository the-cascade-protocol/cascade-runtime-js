import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryFiles } from "@cascade-runtime/runtime";
import { adaptersOfCheckouts } from "@cascade-runtime/runtime/node";
import { EntryCalls } from "../src/node.js";
import { priyasPod } from "./priyas-pod.js";

// Two hospital documents, the second saying it replaces the first, each imported from an export of its own, and a
// prescription and a relative's history imported the same way, all converted by the FHIR adapter.

const OID = "urn:oid:2.16.840.1.113883.19.5.99999.2";

const resource = (said: object): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(said));

const document = (id: string, more = {}): Uint8Array =>
  resource({
    resourceType: "DocumentReference",
    id,
    identifier: [{ system: OID, value: id }],
    status: "current",
    subject: { reference: "Patient/ann" },
    type: { text: "Progress note" },
    date: "2026-01-02T10:00:00Z",
    content: [
      {
        attachment: {
          contentType: "text/plain",
          data: Buffer.from(`The note ${id}.`).toString("base64"),
        },
      },
    ],
    ...more,
  });

const FIRST = document("first");
// One relation by the target's reference and one by its identifier alone.
const SECOND = document("second", {
  relatesTo: [
    { code: "replaces", target: { reference: "DocumentReference/first" } },
    {
      code: "replaces",
      target: { identifier: { system: OID, value: "first" } },
    },
  ],
});

/** An Apple Health export of the one document. */
async function exported(
  source: MemoryFiles,
  folder: string,
  bytes: Uint8Array,
): Promise<void> {
  await source.write(
    `${folder}/apple_health_export/export.xml`,
    new TextEncoder().encode(
      `<?xml version="1.0" encoding="UTF-8"?><HealthData locale="en_US"><ExportDate value="2026-01-03 10:00:00 +0000"/><ClinicalRecord type="HKClinicalTypeIdentifierClinicalNoteRecord" identifier="${folder}" sourceName="Example Hospital" sourceURL="https://fhir.example.org/r4/DocumentReference/${folder}" fhirVersion="4.0.1" receivedDate="2026-01-03 10:00:00 +0000" resourceFilePath="/clinical-records/note.json"/></HealthData>`,
    ),
  );
  await source.write(
    `${folder}/apple_health_export/clinical-records/note.json`,
    bytes,
  );
}

/** The note records `pod` holds, as its entries give them. */
const notes = (pod: Awaited<ReturnType<typeof priyasPod>>) =>
  new EntryCalls(pod.index.store.db)
    .entries({ kind: "note", include: ["members"] })
    .items.flatMap((entry) => entry.members ?? []);

/** The name the first document's note takes in a pod, the same in every one. */
async function firstRecord(source: MemoryFiles): Promise<string> {
  const pod = await priyasPod();
  await pod.imported("first/apple_health_export", "2026-01-04T10:00:00Z", {
    source,
    adapters: await adaptersOfCheckouts(),
  });
  const [note] = notes(pod);
  assert.ok(note);
  return note.record;
}

describe("a document that replaces another, imported", () => {
  it("names what it replaces, whichever of the two arrives first, and makes no judgment", async () => {
    const source = new MemoryFiles("https://story.example/");
    await exported(source, "first", FIRST);
    await exported(source, "second", SECOND);
    const record = await firstRecord(source);

    for (const order of [
      ["first", "second"],
      ["second", "first"],
    ]) {
      const pod = await priyasPod();
      for (const [at, folder] of order.entries())
        await pod.imported(
          `${folder}/apple_health_export`,
          `2026-01-0${at + 4}T10:00:00Z`,
          { source, adapters: await adaptersOfCheckouts() },
        );
      const members = notes(pod);
      assert.equal(members.length, 2, `${order}: each listed on its own`);
      const [by, ...more] = members.filter(
        ({ replaces }) => replaces !== undefined,
      );
      assert.equal(more.length, 0);
      const ref = members.find((each) => each.record === record)?.ref;
      assert.ok(ref, `${order}: the replaced document is still listed`);
      assert.deepEqual(by?.replaces, [
        { record, ref },
        { identifier: { system: OID, value: "first" }, ref },
      ]);
      // Only her claim of the one patient the two name.
      assert.deepEqual(
        pod.index.store.db
          .prepare("SELECT verdict FROM judgment")
          .all()
          .map(({ verdict }) => verdict),
        ["cascade:About"],
        `${order}: no judgment of the replacing`,
      );
    }
  });
});

const ANN = { reference: "Patient/ann" };

describe("a prescription and a family history, imported", () => {
  it("gives the prescription's first fill, and the relative's condition under the relative alone", async () => {
    const source = new MemoryFiles("https://story.example/");
    await exported(
      source,
      "order",
      resource({
        resourceType: "MedicationRequest",
        id: "order",
        status: "active",
        intent: "order",
        subject: ANN,
        medicationCodeableConcept: { text: "Metformin 500 MG Oral Tablet" },
        dispenseRequest: {
          initialFill: {
            duration: {
              value: 30,
              unit: "days",
              system: "http://unitsofmeasure.org",
              code: "d",
            },
          },
        },
      }),
    );
    await exported(
      source,
      "mother",
      resource({
        resourceType: "FamilyMemberHistory",
        id: "mother",
        status: "completed",
        patient: ANN,
        relationship: { text: "Mother" },
        condition: [{ code: { text: "Huntington disease" } }],
      }),
    );
    const pod = await priyasPod();
    for (const [at, folder] of ["order", "mother"].entries())
      await pod.imported(
        `${folder}/apple_health_export`,
        `2026-01-0${at + 4}T10:00:00Z`,
        { source, adapters: await adaptersOfCheckouts() },
      );
    const calls = new EntryCalls(pod.index.store.db);
    const members = (kind: string) =>
      calls
        .entries({ kind, include: ["members"] })
        .items.flatMap((entry) => entry.members ?? []);
    const [order] = members("medication");
    assert.equal(
      (order as { initialFill?: { duration?: { value: string } } } | undefined)
        ?.initialFill?.duration?.value,
      "30",
    );
    assert.deepEqual(
      calls.entries({ kind: "family-history" }).items.map(({ name }) => name),
      ["Mother"],
    );
    const [mother] = members("family-history");
    assert.deepEqual(
      (
        mother as { conditions?: { condition?: { text?: string } }[] }
      )?.conditions?.map(({ condition }) => condition?.text),
      ["Huntington disease"],
    );
    assert.deepEqual(calls.entries({ kind: "condition" }).items, []);
  });
});
