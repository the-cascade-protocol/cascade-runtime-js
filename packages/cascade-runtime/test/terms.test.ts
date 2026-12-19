import assert from "node:assert/strict";
import { describe, it } from "node:test";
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
});
