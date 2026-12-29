import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { VITAL_SIGNS } from "@cascade-runtime/fhir-pull";
import { componentsOf } from "@cascade-runtime/runtime/node";

/** fhir-pull says an Observation's kind before the adapter reads it, so it keeps a copy of the adapter's list. */
describe("the LOINC codes fhir-pull takes for vital signs", () => {
  it("are the ones the fhir-r4 adapter lists in vocab/fhir-vital-signs.ttl", async () => {
    const components = await componentsOf(
      fileURLToPath(new URL("../../", import.meta.url)),
    );
    const adapter = components.config.adapters.find(({ repository }) =>
      repository.endsWith("cascade-bridge-adapter-fhir-r4"),
    );
    assert.ok(adapter, "cascade-runtime.json names no fhir-r4 adapter");
    const listed = await readFile(
      join(
        (await components.resolve(adapter)).folder,
        "vocab/fhir-vital-signs.ttl",
      ),
      "utf8",
    );
    assert.deepEqual(
      [...VITAL_SIGNS].sort(),
      [...listed.matchAll(/skos:notation "([^"]+)"/g)]
        .map(([, code]) => code)
        .sort(),
    );
  });
});
