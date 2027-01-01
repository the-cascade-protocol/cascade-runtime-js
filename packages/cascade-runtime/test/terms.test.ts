import assert from "node:assert/strict";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { JUDGE_VERDICTS, VERDICTS } from "../src/api.generated.js";
import { terms } from "../src/terms.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

describe("terms", () => {
  it("serves the IRI of every verdict judge writes, under the verdict's term", () => {
    const served = terms as Readonly<Record<string, unknown>>;
    for (const verdict of JUDGE_VERDICTS) {
      const local = VERDICTS[verdict].term.replace(/^cascade:/, "");
      assert.equal(served[local], `${CASCADE}${local}`, verdict);
    }
  });

  it("serves every class the vocabulary gives a medication's status", async () => {
    const { files } = await localVocabulary(
      findRoot(dirname(fileURLToPath(import.meta.url))),
    );
    const ontology = await readText(files, "ontologies/cascade.ttl");
    const classes = [
      ...ontology.matchAll(
        /^cascade:(\w+) a skos:Concept ;\s+skos:inScheme cascade:MedicationLifecycle\b/gm,
      ),
    ].map(([, local]) => local!);
    assert.ok(classes.includes("MedicationActive"));
    assert.deepEqual(
      classes.filter((local) => !(local in terms)),
      [],
    );
  });
});
