import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  CorePod,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  StoryTime,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { newPodStore, PodIndex } from "../src/node.js";
import { vocabulary } from "./fixtures.js";

// Priya's kit (the vocabulary's conformance/priya-natarajan) imported into a pod with no build, its files taken into
// the store as each import writes them. Kestrel Harbor sends her aspirin allergy as FHIR through Apple Health (E2,
// KHF-ALG-ASPIRIN) and as a C-CDA (E3, KHC-ALG-ASPIRIN), each saying it is active. No matcher runs here, so the two
// stay two entries until a Same joins them (P1).

const ADDRESS = "https://pod.example/";
const DOWNLOADS = "conformance/priya-natarajan/scripted-input/priya/downloads/";

/** A pod of Priya's, with nothing imported yet, and its store. */
async function priyasPod() {
  const files = new MemoryFiles(ADDRESS);
  const time = new StoryTime();
  const taken: WrittenFile[] = [];
  const pod = new CorePod({
    runtime: await thisRuntime(),
    pod: files,
    address: ADDRESS,
    subject: "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70",
    title: "",
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    newStore: () => new OxigraphStore(),
    time,
    importers: importersNamed(vocabulary.config.importers),
    references: () => Promise.reject(new Error("an import reads no table")),
    written: (files) => {
      taken.push(...files);
      return Promise.resolve();
    },
  });
  const index = new PodIndex(newPodStore(), files, ADDRESS);
  /** Imports the export or download named at `when`, and takes what it wrote into the store. */
  const imported = async (folder: string, when: string) => {
    time.begin(when);
    const done = await pod.import(
      vocabulary.files,
      DOWNLOADS + folder,
      adaptersOfCheckouts,
    );
    assert.equal(done.refused, undefined, done.refused);
    await index.take(taken.splice(0));
    return done;
  };
  return { index, imported };
}

describe("allergies imported into the store, read by the entry calls", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  it("lists each source's aspirin allergy as an entry of its own, named by its allergen", () => {
    const { entries } = priya.index.calls.entries({ kind: "allergy" });
    assert.deepEqual(
      entries.map(({ kind, name, sources }) => ({ kind, name, sources })),
      [
        { kind: "allergy", name: "Aspirin", sources: 1 },
        { kind: "allergy", name: "Aspirin", sources: 1 },
      ],
    );
  });

  it("gives an entry the status its member states, and filters by it", () => {
    const { entries } = priya.index.calls.entries({ kind: "allergy" });
    assert.deepEqual(
      entries.map(({ status }) => status),
      ["active", "active"],
    );
    assert.equal(
      priya.index.calls.entries({ kind: "allergy", status: "active" }).entries
        .length,
      2,
    );
    assert.equal(
      priya.index.calls.entries({ kind: "allergy", status: "inactive" }).entries
        .length,
      0,
    );
  });

  it("pages by cursor: a page of one, then the other, then none after", () => {
    const first = priya.index.calls.entries({ kind: "allergy", limit: 1 });
    assert.equal(first.entries.length, 1);
    assert.ok(first.next);
    const second = priya.index.calls.entries({
      kind: "allergy",
      limit: 1,
      cursor: first.next,
    });
    assert.equal(second.entries.length, 1);
    assert.equal(second.next, undefined);
    assert.notEqual(second.entries[0]?.id, first.entries[0]?.id);
  });

  it("shows one entry with its record, its current version and the document it was read from", () => {
    const [listed] = priya.index.calls.entries({ kind: "allergy" }).entries;
    const shown = priya.index.calls.entry(listed?.id ?? "");
    assert.equal(shown?.members.length, 1);
    const [member] = shown?.members ?? [];
    assert.equal(member?.lead, true);
    assert.equal(member?.name, "Aspirin");
    assert.equal(member?.status, "active");
    assert.ok(member?.version);
    assert.equal(member?.documents.length, 1);
  });

  it("a download again whose entries say the same revises no allergy (P7)", async () => {
    const before = priya.index.calls.entries({ kind: "allergy" });
    const done = await priya.imported(
      "kestrel-harbor-health-summary-2.xml",
      "2025-04-20T08:15:04Z",
    );
    const records = priya.index.store.db
      .prepare(
        `SELECT revision.iri FROM revision JOIN record ON record.iri = revision.record
         WHERE record.kind = 'cascade:AllergyOrIntolerance'
           AND revision.file IN (SELECT id FROM file WHERE path IN (SELECT value FROM json_each(?)))`,
      )
      .all(JSON.stringify(done.wrote));
    assert.equal(records.length, 0);
    assert.deepEqual(priya.index.calls.entries({ kind: "allergy" }), before);
  });

  it("a download with the reaction's severity changed makes the new version the record's current one (P8)", async () => {
    await priya.imported(
      "kestrel-harbor-health-summary-3.xml",
      "2025-05-05T17:45:04Z",
    );
    const severities = priya.index.store.db
      .prepare(
        `SELECT severity.object AS severity, current.version IS NOT NULL AS current
         FROM other severity LEFT JOIN current ON current.version = severity.subject
         WHERE severity.predicate = 'cascade:allergySeverity' ORDER BY severity.object`,
      )
      .all()
      .map((row) => [row["severity"], Number(row["current"])]);
    assert.deepEqual(severities, [
      ["mild", 0],
      ["moderate", 1],
    ]);
    assert.equal(
      priya.index.calls.entries({ kind: "allergy" }).entries.length,
      2,
    );
  });
});
