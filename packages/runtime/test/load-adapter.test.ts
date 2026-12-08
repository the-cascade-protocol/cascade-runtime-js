import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAdapterError } from "../src/adapter.js";
import { MemoryFiles } from "../src/files.js";
import {
  type LoadedAdapter,
  loadAdapter,
  MODULE_GLUE,
  MODULE_WASM,
  ofMediaType,
} from "../src/load-adapter.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/**
 * A module that answers each conversion with the files it was made from and what it was given, fails a document `no`,
 * and faults on `trap`.
 */
const GLUE = `
  export default async function init() {}
  export class Adapter {
    static mediaType() { return "application/x-test"; }
    static files() { return ["tables/", "codes.ttl"]; }
    static schemaFiles() { return ["schema/"]; }
    constructor(files) {
      this.files = [...files.keys()].sort().join(" ");
      globalThis.adapterModuleStarts = (globalThis.adapterModuleStarts ?? 0) + 1;
    }
    accepts(document) { return new TextDecoder().decode(document) !== "no"; }
    convert(document, facts, factsIri, notCarried, sourceSchema) {
      const given = new TextDecoder().decode(document);
      if (given === "trap") throw new WebAssembly.RuntimeError("unreachable");
      if (given === "no")
        throw Object.assign(new Error("not read"), { name: "BridgeError", kind: "document" });
      return {
        graph: new TextEncoder().encode([this.files, given, facts, factsIri].join("|")),
        findings: sourceSchema ? [{ gap: "urn:gap", record: "/a", at: "/b", value: '"broken"' }] : [],
        timings: new Map([["run the rows", 0.5]]),
      };
    }
    free() {}
  }
`;

async function adapterFiles(): Promise<MemoryFiles> {
  const files = new MemoryFiles("https://adapter.example/tree/");
  for (const [path, content] of [
    [MODULE_GLUE, GLUE],
    [MODULE_WASM, ""],
    ["tables/all.yaml", "rows: []"],
    ["tables/patient.yaml", "rows: []"],
    ["codes.ttl", ""],
    ["schema/format.xsd", ""],
    ["README.md", "not listed"],
  ] as const)
    await files.write(path, bytes(content));
  return files;
}

const document = (content: string) => ({
  iri: "ni:///sha-256;x",
  bytes: bytes(content),
  facts: { iri: "ni:///sha-256;x#facts", bytes: bytes("the facts") },
});

const starts = (): number =>
  (globalThis as { adapterModuleStarts?: number }).adapterModuleStarts ?? 0;

describe("Loading an adapter · loadAdapter()", () => {
  it("says the media type its module reads, and the files it is made from", async () => {
    const files = await adapterFiles();
    const loaded = await loadAdapter({ iri: files.iri, files });
    assert.equal(loaded.mediaType, "application/x-test");
    assert.deepEqual(loaded.files, [
      MODULE_GLUE,
      MODULE_WASM,
      "tables/all.yaml",
      "tables/patient.yaml",
      "codes.ttl",
    ]);
    assert.deepEqual(loaded.schemaFiles, ["schema/format.xsd"]);
    await loaded.adapter.free();
  });

  it("rejects a call on an adapter that lacks a file its module lists, naming the file, with an AdapterError of kind `adapter`", async () => {
    const files = await adapterFiles();
    await files.remove(["codes.ttl"]);
    const { adapter } = await loadAdapter({ iri: files.iri, files });
    await assert.rejects(
      adapter.convert(document("{}")),
      (error) =>
        isAdapterError(error) &&
        error.kind === "adapter" &&
        /codes\.ttl/.test(error.message),
    );
  });

  it("gives the module the files it lists, each document, and what was said of it", async () => {
    const files = await adapterFiles();
    const { adapter } = await loadAdapter({ iri: files.iri, files });
    const converted = await adapter.convert(document("{}"));
    assert.equal(
      text(converted.graph),
      "codes.ttl tables/all.yaml tables/patient.yaml|{}|the facts|ni:///sha-256;x#facts",
    );
    assert.deepEqual(converted.findings, []);
    assert.deepEqual([...converted.timings], [["run the rows", 0.5]]);
    await adapter.free();
  });

  it("gives the module the source schema's files only once a conversion asks for its check", async () => {
    const files = await adapterFiles();
    const { adapter } = await loadAdapter({ iri: files.iri, files });
    await adapter.convert(document("{}"));
    const checked = await adapter.convert(document("{}"), {
      sourceSchema: true,
    });
    assert.match(text(checked.graph), /^codes\.ttl schema\/format\.xsd tables/);
    assert.deepEqual(checked.findings, [
      { gap: "urn:gap", record: "/a", at: "/b", value: '"broken"' },
    ]);
    await adapter.free();
  });

  it("rejects a document the adapter does not read with an AdapterError of kind `document`", async () => {
    const files = await adapterFiles();
    const { adapter } = await loadAdapter({ iri: files.iri, files });
    assert.equal(await adapter.accepts(document("no")), false);
    await assert.rejects(
      adapter.convert(document("no")),
      (error) => isAdapterError(error) && error.kind === "document",
    );
    await adapter.free();
  });

  it("rejects the document its module faults on with an AdapterError of kind `fault`, and starts the module again for the next", async () => {
    const files = await adapterFiles();
    const { adapter } = await loadAdapter({ iri: files.iri, files });
    await adapter.convert(document("{}"));
    const before = starts();
    await assert.rejects(
      adapter.convert(document("trap")),
      (error) => isAdapterError(error) && error.kind === "fault",
    );
    await adapter.convert(document("{}"));
    assert.equal(starts(), before + 1);
    await adapter.free();
  });

  it("rejects files that hold no built module, saying what makes one", async () => {
    const files = new MemoryFiles("https://adapter.example/tree/");
    await files.write("tables/all.yaml", bytes("rows: []"));
    await assert.rejects(
      loadAdapter({ iri: files.iri, files }),
      /holds no built adapter.*crates\/wasm\/build\.sh/,
    );
  });
});

describe("The adapters of a media type · ofMediaType(loaded)", () => {
  const adapter = (mediaType: string): LoadedAdapter => ({
    iri: `https://adapter.example/${mediaType}/`,
    mediaType,
    files: [],
    schemaFiles: [],
    adapter: {
      accepts: () => Promise.resolve(true),
      convert: () => Promise.reject(new Error("unreached")),
      free: () => Promise.resolve(),
    },
  });
  const loaded = [
    "application/fhir+json",
    "application/cda+xml",
    "application/xml",
    "Application/CDA+XML",
  ].map(adapter);
  const of = ofMediaType(loaded);
  const [fhir, cda, , otherCda] = loaded.map(({ adapter }) => adapter);

  it("returns the adapters that read the media type, in the order they were loaded", () => {
    assert.deepEqual(of("application/fhir+json"), [fhir]);
    assert.deepEqual(of("application/cda+xml"), [cda, otherCda]);
  });

  it("compares media types without their parameters and whatever their case", () => {
    assert.deepEqual(of("application/cda+xml; charset=utf-8"), [cda, otherCda]);
    assert.deepEqual(of("APPLICATION/cda+XML"), [cda, otherCda]);
  });

  it("returns none for a media type no adapter reads", () => {
    assert.deepEqual(of("text/plain"), []);
  });
});
