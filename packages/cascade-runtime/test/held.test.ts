import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { heldInWords } from "cascade-runtime";
import { heldItems } from "../src/held.js";

/**
 * What a pod holds beside a fact that names its field, in words: `heldInWords` words one for a person, once, for every
 * app.
 * @rule runtime/naming.feature N13
 */
describe("Showing a person what a pod holds beside a fact · heldInWords()", () => {
  describe("given a dosage that states only some of its parts", () => {
    const dosage = (...fields: [string, string][]) =>
      heldInWords({
        part: "structuredDosage",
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

  describe("given two dosages of one record, which share their way", () => {
    const row = (node: string, name: string, value: string, part?: string) => ({
      name,
      value,
      part: part ?? "structuredDosage",
      node,
      record: "urn:x:rx",
    });
    const rows = [
      row("urn:x:rx#v#structured-dosage-night", "dosageRepeatFrequency", "2"),
      row("urn:x:rx#v#structured-dosage-day", "dosageRepeatFrequency", "1"),
      row(
        "urn:x:rx#v#structured-dosage-day-dosage-dose-quantity-q",
        "writtenValue",
        "10",
        "structuredDosage/dosageDoseQuantity",
      ),
    ];

    it("holds each as an item of its own, the nodes it is told by never numbers, whatever order the rows come in", () => {
      const said = (all: typeof rows) =>
        heldItems(all, (record) => record).flatMap(heldInWords);
      assert.deepEqual(said(rows), said([...rows].reverse()));
      assert.deepEqual(said(rows), [
        "Dosage: 10 · frequency 1",
        "Dosage: frequency 2",
      ]);
      assert.deepEqual(
        heldItems(rows, (record) => record).map(({ part, parts }) => [
          part,
          parts?.map((it) => it.part),
        ]),
        [
          ["structuredDosage", ["structuredDosage/dosageDoseQuantity"]],
          ["structuredDosage", undefined],
        ],
      );
    });
  });
});
