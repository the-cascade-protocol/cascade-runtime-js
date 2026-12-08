import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import {
  type AdapterDocument,
  isAdapterError,
  type Adapter,
} from "../src/adapter.js";
import { MemoryFiles } from "../src/files.js";
import { documentName } from "../src/names.js";
import { savedOutputAdapter } from "../src/saved-output-adapter.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const PEANUT = "s/export/clinical-records/AllergyIntolerance-peanut.json";

/** A document of the story's export, named as a runtime names it. */
async function documentOf(text: string): Promise<AdapterDocument> {
  const content = bytes(text);
  return { iri: await documentName(content), bytes: content };
}

/**
 * A kit saves, beside each export, the graph its adapter made of each document. `savedOutputAdapter` answers a conversion
 * from those files, so a story replays where no adapter can run, and what the kit saved stays the expected output every
 * runtime is held to.
 */
describe("Converting from a kit's saved output · savedOutputAdapter()", () => {
  const peanut = '{"resourceType": "AllergyIntolerance", "id": "peanut"}';
  const mango = '{"resourceType": "AllergyIntolerance", "id": "mango"}';
  const graph = bytes("<urn:record> a <urn:Allergy> .");
  const story = new MemoryFiles("https://vocabulary.example/");

  before(async () => {
    for (const [name, text] of [
      ["peanut", peanut],
      ["mango", mango],
    ] as const)
      await story.write(
        `s/export/clinical-records/AllergyIntolerance-${name}.json`,
        bytes(text),
      );
    await story.write("s/bridge/AllergyIntolerance-peanut/graph.ttl", graph);
  });

  describe("given a step whose export is a folder of documents", () => {
    let adapter: Adapter;

    before(async () => {
      adapter = await savedOutputAdapter(story, {
        export: "s/export",
        converted: "s/bridge",
      });
    });

    it("converts it to the graph saved under its file's name", async () => {
      const converted = await adapter.convert(await documentOf(peanut));
      assert.deepEqual(converted.graph, graph);
      assert.deepEqual(converted.findings, []);
    });

    it("accepts every document, one the step saved nothing for too", async () => {
      assert.equal(await adapter.accepts(await documentOf(mango)), true);
    });

    it("rejects the conversion of that document with an AdapterError of kind `fault`", async () => {
      await assert.rejects(
        adapter.convert(await documentOf(mango)),
        (error) => isAdapterError(error) && error.kind === "fault",
      );
    });
  });

  describe("given a step whose export is one document", () => {
    it("converts the document to the graph saved under its file's name", async () => {
      const adapter = await savedOutputAdapter(story, {
        export: PEANUT,
        converted: "s/bridge",
      });
      assert.deepEqual(
        (await adapter.convert(await documentOf(peanut))).graph,
        graph,
      );
    });
  });
});
