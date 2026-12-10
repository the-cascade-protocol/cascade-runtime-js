import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CorePod,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  StoryTime,
  type Triple,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { newPodStore, PodIndex } from "../src/node.js";
import { vocabulary } from "./fixtures.js";

// A store takes a step's files from the statements the runtime wrote them from, and reads back only the files it was
// given no statements for. Either way it holds the same rows.

const ADDRESS = "https://pod.example/";
const DOWNLOADS = "conformance/priya-natarajan/scripted-input/priya/downloads/";
const DOWNLOAD = `${DOWNLOADS}x-e2/apple_health_export`;
/** A statement as text, every blank node the same, so two loads of one file compare whatever labels they gave. */
function said([path, [s, p, o]]: readonly [string, Triple]): string {
  const of = (term: Triple[0] | Triple[2]): string =>
    term.termType === "BlankNode"
      ? "_"
      : term.termType === "Literal"
        ? `"${term.value}"^^${term.datatype.value}@${term.language}`
        : term.value;
  return `${path} ${of(s)} ${p.value} ${of(o)}`;
}

describe("a step's files taken into the store", () => {
  it("are taken from their statements, and hold the rows a read back of the same files holds", async () => {
    const files = new MemoryFiles(ADDRESS);
    const time = new StoryTime();
    const written: WrittenFile[] = [];
    const beside = new PodIndex(newPodStore(), files, ADDRESS);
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
      keptStore: async () => ({
        held: beside.held,
        written: async (step) => {
          written.push(...step);
          await beside.take(step);
        },
      }),
    });
    time.begin("2025-03-29T18:45:04Z");
    const done = await pod.import(
      vocabulary.files,
      DOWNLOAD,
      adaptersOfCheckouts,
    );
    assert.equal(done.refused, undefined, done.refused);

    const stated = new PodIndex(newPodStore(), files, ADDRESS);
    const took = await stated.take(written);
    const readBack = new PodIndex(newPodStore(), files, ADDRESS);
    const read = await readBack.take(written.map(({ path }) => path));

    const rdf = written.filter(({ path }) => path.endsWith(".ttl"));
    assert.deepEqual(
      rdf
        .filter(({ triples }) => triples === undefined)
        .map(({ path }) => path),
      [],
      "every RDF file the import wrote came with its statements",
    );
    assert.equal(took.files, read.files);
    assert.deepEqual(
      [...stated.store.statements()].map(said).sort(),
      [...readBack.store.statements()].map(said).sort(),
    );
  });
});
