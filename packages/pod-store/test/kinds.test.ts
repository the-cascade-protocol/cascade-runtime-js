import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  CorePod,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  StoryTime,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { newPodStore, PodIndex } from "../src/node.js";
import { vocabulary } from "./fixtures.js";

// Kestrel Harbor's C-CDA of Priya's (the vocabulary's conformance/priya-natarajan, E3) imported into a pod with no
// build, its files taken into the store as the import writes them. The names are those the document gives.

const ADDRESS = "https://pod.example/";
const DOWNLOADS = "conformance/priya-natarajan/scripted-input/priya/downloads/";

/** A pod of Priya's, with nothing imported yet, and its store. */
async function priyasPod() {
  const files = new MemoryFiles(ADDRESS);
  const time = new StoryTime();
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
    await index.take(done.wrote);
    return done;
  };
  return { index, imported };
}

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
      .entries.map(({ name }) => name)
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
    assert.deepEqual(names("lab-result"), [
      "Potassium [Moles/volume] in Serum or Plasma",
    ]);
  });

  it("gives every kind the word KINDS gives it", () => {
    assert.ok(priya.index.calls.kinds().includes("lab-result"));
    assert.ok(priya.index.calls.kinds().includes("note"));
    assert.ok(priya.index.calls.kinds().includes("dispense"));
  });
});
