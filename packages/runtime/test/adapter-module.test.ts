import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MODULE_GLUE, MODULE_WASM } from "../src/adapter-module.js";
import { type Bridge, isBridgeError } from "../src/bridge.js";
import { MemoryFiles } from "../src/files.js";
import { loadAdapter } from "../src/load-adapter.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** A module that answers each conversion with what it was given, fails a document `no`, and traps on `trap`. */
const GLUE = `
  export function initSync() {}
  export class Adapter {
    static mediaType() { return "application/x-test"; }
    static files() { return ["tables/", "codes.ttl"]; }
    constructor(files) {
      this.files = [...files.keys()].sort().join(" ");
      globalThis.adapterModuleStarts = (globalThis.adapterModuleStarts ?? 0) + 1;
    }
    accepts(document) { return new TextDecoder().decode(document) !== "no"; }
    convert(document, facts, factsIri) {
      const given = new TextDecoder().decode(document);
      if (given === "trap") throw new WebAssembly.RuntimeError("unreachable");
      if (given === "no")
        throw Object.assign(new Error("not read"), { name: "BridgeError", kind: "document" });
      return { graph: new TextEncoder().encode([this.files, given, facts, factsIri].join("|")) };
    }
    free() {}
  }
`;

const noBridge: Bridge = {
  describe: () => Promise.reject(new Error("the Bridge was asked")),
  load: () => Promise.reject(new Error("the Bridge was asked")),
};

describe("An adapter whose files hold its own module", () => {
  it("is loaded by the module, not the Bridge, with the files the module lists, and restarted after a trap", async () => {
    const files = new MemoryFiles("https://adapter.example/tree/");
    for (const [path, content] of [
      [MODULE_GLUE, GLUE],
      [MODULE_WASM, ""],
      ["tables/all.yaml", "rows: []"],
      ["tables/patient.yaml", "rows: []"],
      ["codes.ttl", ""],
      ["README.md", "not listed"],
    ] as const)
      await files.write(path, bytes(content));
    const { description, adapter } = await loadAdapter(
      noBridge,
      { iri: files.iri, files },
      () => Promise.resolve(undefined),
    );
    assert.equal(description.sourceMediaType, "application/x-test");

    const document = (content: string) => ({
      iri: "ni:///sha-256;x",
      bytes: bytes(content),
      facts: { iri: "ni:///sha-256;x#facts", bytes: bytes("the facts") },
    });
    const converted = await adapter.convert(document("{}"));
    assert.equal(
      text(converted.graph),
      "codes.ttl tables/all.yaml tables/patient.yaml|{}|the facts|ni:///sha-256;x#facts",
    );
    assert.equal(converted.detected, true);

    assert.equal(await adapter.accepts(document("no")), false);
    await assert.rejects(
      adapter.convert(document("no")),
      (error) => isBridgeError(error) && error.kind === "document",
    );

    const starts = (): unknown =>
      (globalThis as { adapterModuleStarts?: number }).adapterModuleStarts;
    const before = starts();
    await assert.rejects(
      adapter.convert(document("trap")),
      (error) => isBridgeError(error) && error.kind === "bridge",
    );
    await adapter.convert(document("{}"));
    assert.equal(starts(), Number(before) + 1);
    await adapter.free();
  });
});
