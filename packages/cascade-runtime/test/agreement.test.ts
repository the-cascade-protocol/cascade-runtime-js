import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agreementOf } from "../src/table-checks.js";

// How a report's ACMG value stands to what one ClinVar row holds: a conflicting row is "labs disagree" whatever else it
// holds; else the report's value among the row's agrees; else a row holding one of the five ACMG values differs; and a
// row holding none of the five is as ClinVar writes it. Sub-tiers are not among the five.

const C = "https://ns.cascadeprotocol.org/cascade#";

describe("agreementOf(acmg, held)", () => {
  it("returns `labs disagree` for a row holding a conflicting classification, even beside the report's own", () => {
    assert.equal(
      agreementOf(`${C}Pathogenic`, [
        `${C}Pathogenic`,
        `${C}ClinVarConflictingData`,
      ]),
      "labs disagree",
    );
  });

  it("returns `agrees` for a row holding the report's value", () => {
    assert.equal(agreementOf(`${C}Benign`, [`${C}Benign`]), "agrees");
  });

  it("returns `differs` for a row holding another of the five", () => {
    assert.equal(
      agreementOf(`${C}Pathogenic`, [`${C}UncertainSignificance`]),
      "differs",
    );
  });

  it("returns `as ClinVar writes it` for a row holding none of the five", () => {
    assert.equal(
      agreementOf(`${C}Pathogenic`, [`${C}LowPenetrance`]),
      "as ClinVar writes it",
    );
  });
});
