import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { negativeStatements } from "../src/negatives.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { CASCADE } from "../src/step.js";
import { vocabulary } from "./vocabulary.js";

/**
 * @rule runtime/matcher.feature M26
 */
describe("What says no, of which kinds · negativeStatements()", () => {
  it("names the kinds of a statement that says no for some alone: a cancelled prescription says no, a cancelled vaccination is not named", async () => {
    const statements = await negativeStatements(
      await vocabulary(),
      () => new OxigraphStore(),
    );
    const of = (property: string, value: string) =>
      statements.find(
        (each) =>
          each.property === `${CASCADE}${property}` && each.value === value,
      );
    const cancelled = of("workflowStatus", "cancelled")?.classes ?? [];
    assert.ok(
      cancelled.includes(`${CASCADE}PrescribedOrReportedMedication`),
      String(cancelled),
    );
    assert.ok(!cancelled.includes(`${CASCADE}Vaccination`), String(cancelled));
    const refuted = of("verificationStatus", "refuted");
    assert.ok(refuted !== undefined && refuted.classes === undefined);
  });

  it("names a visit among the kinds a cancelled status says no for, and planned for every kind", async () => {
    const statements = await negativeStatements(
      await vocabulary(),
      () => new OxigraphStore(),
    );
    const of = (property: string, value: string) =>
      statements.find(
        (each) =>
          each.property === `${CASCADE}${property}` && each.value === value,
      );
    const cancelled = of("workflowStatus", "cancelled")?.classes ?? [];
    assert.ok(
      cancelled.includes(`${CASCADE}HealthcareEncounter`),
      String(cancelled),
    );
    const planned = of("planned", "true");
    assert.ok(planned !== undefined && planned.classes === undefined);
  });
});
