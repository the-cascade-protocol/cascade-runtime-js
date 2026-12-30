import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type Adapter,
  type AdaptersOf,
  documentName,
  MemoryFiles,
} from "@cascade-runtime/runtime";
import { adaptersOfCheckouts } from "@cascade-runtime/runtime/node";
import { EntryCalls } from "../src/node.js";
import { priyasPod } from "./priyas-pod.js";

// Two hospital documents, the second saying it replaces the first, each imported from an export of its own. The FHIR
// adapter states no DocumentReference.relatesTo yet (cascade-bridge-adapter-fhir-r4#207), so the second's conversion
// is given the statements the vocabulary says it makes.

const OID = "urn:oid:2.16.840.1.113883.19.5.99999.2";
const DCT = "http://purl.org/dc/terms/";

const document = (id: string): Uint8Array =>
  new TextEncoder().encode(
    JSON.stringify({
      resourceType: "DocumentReference",
      id,
      identifier: [{ system: OID, value: id }],
      status: "current",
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
    }),
  );

const FIRST = document("first");
const SECOND = document("second");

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

const VERSION =
  /<([^>]+)> <http:\/\/www\.w3\.org\/ns\/prov#specializationOf> <([^>]+)> \./;

/** The adapters, the second document's conversion saying it replaces `replaced` by record and by identifier. */
async function replacing(replaced: () => string): Promise<AdaptersOf> {
  const loaded = await adaptersOfCheckouts();
  const second = await documentName(SECOND);
  return (mediaType) =>
    loaded(mediaType).map(
      (adapter): Adapter => ({
        accepts: (asked) => adapter.accepts(asked),
        free: () => adapter.free(),
        convert: async (asked, options) => {
          const made = await adapter.convert(asked, options);
          if (asked.iri !== second) return made;
          const graph = new TextDecoder().decode(made.graph);
          const [, version] = VERSION.exec(graph) ?? [];
          return {
            ...made,
            graph: new TextEncoder().encode(
              `${graph}<${version}> <${DCT}replaces> <${replaced()}> .\n<${version}> <https://ns.cascadeprotocol.org/cascade#replacesDocumentIdentifier> "first"^^<${OID}> .\n`,
            ),
          };
        },
      }),
    );
}

/** The record the adapters name the first document's note. */
async function firstRecord(): Promise<string> {
  const loaded = await adaptersOfCheckouts();
  for (const adapter of loaded("application/fhir+json")) {
    const asked = { iri: await documentName(FIRST), bytes: FIRST };
    if (!(await adapter.accepts(asked))) continue;
    const { graph } = await adapter.convert(asked);
    const [, , record] = VERSION.exec(new TextDecoder().decode(graph)) ?? [];
    assert.ok(record);
    return record;
  }
  return assert.fail("no adapter reads the document");
}

describe("a document that replaces another, imported", () => {
  it("names what it replaces, whichever of the two arrives first, and makes no judgment", async () => {
    const source = new MemoryFiles("https://story.example/");
    await exported(source, "first", FIRST);
    await exported(source, "second", SECOND);
    const record = await firstRecord();
    const adapters = await replacing(() => record);

    for (const order of [
      ["first", "second"],
      ["second", "first"],
    ]) {
      const priya = await priyasPod();
      for (const [at, folder] of order.entries()) {
        priya.time.begin(`2026-01-0${at + 4}T10:00:00Z`);
        const done = await priya.pod.import(
          source,
          `${folder}/apple_health_export`,
          () => Promise.resolve(adapters),
        );
        assert.equal(done.refused, undefined, done.refused);
        await priya.took();
      }
      const calls = new EntryCalls(priya.index.store.db);
      const members = calls
        .entries({ kind: "note", include: ["members"] })
        .items.flatMap((entry) => entry.members ?? []);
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
      assert.equal(
        priya.index.store.db
          .prepare("SELECT count(*) AS n FROM judgment")
          .get()?.["n"],
        0,
        `${order}: no judgment`,
      );
    }
  });
});
