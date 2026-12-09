import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { heldInWords } from "cascade-runtime";

/**
 * What a pod holds beside a fact that names its field, in words: `heldInWords` words one for a person, once, for every
 * app.
 * @rule runtime/naming.feature N13
 */
describe("Showing a person what a pod holds beside a fact · heldInWords()", () => {
  describe("given a dosage that states only some of its parts", () => {
    const dosage = (...fields: [string, string][]) =>
      heldInWords({
        part: "structuredDosage 1",
        fields: fields.map(([name, value]) => ({ name, value })),
      });

    it("words what it states and nothing it does not, a period of more than one in the plural and a comparator it does not know as written", () => {
      assert.deepEqual(
        [
          dosage(),
          dosage(["dosageRepeatFrequency", "3"]),
          dosage(["dosageRepeatPeriod", "2"]),
          dosage(["dosageRepeatPeriodUnit", "wk"]),
          dosage(
            ["dosageRepeatFrequency", "3"],
            ["dosageRepeatPeriod", "2"],
            ["dosageRepeatPeriodUnit", "wk"],
          ),
          dosage(
            ["dosageRepeatFrequency", "3"],
            ["dosageRepeatPeriod", "1.0"],
            ["dosageRepeatPeriodUnit", "d"],
          ),
        ].flat(),
        [
          "Dosage: nothing stated",
          "Dosage: frequency 3",
          "Dosage: period 2",
          "Dosage: period unit week",
          "Dosage: 3 per 2 weeks",
          "Dosage: 3 per 1.0 day",
        ],
      );
      assert.deepEqual(
        heldInWords({
          part: "referenceRangeHigh",
          fields: [
            { name: "quantityComparator", value: "~" },
            { name: "writtenValue", value: "5" },
            { name: "ucumUnit", value: "mg" },
          ],
        }),
        ["Reference range high: ~ 5 mg"],
      );
    });
  });
});
