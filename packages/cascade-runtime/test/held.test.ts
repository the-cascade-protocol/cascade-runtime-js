import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { heldInWords } from "cascade-runtime";
import { entryFieldRows, ofProperty } from "../src/citations.js";
import { heldItems } from "../src/held.js";
import { claimingImport } from "./claiming.js";
import { dosage, prescriptions } from "./dosage-bundles.js";
import { openWithSession, written } from "./writing.js";

/**
 * What a pod holds beside a fact that names its field, in words: `heldInWords` words one for a person, once, for every
 * app.
 * @rule runtime/naming.feature N13
 */
describe("Showing a person what a pod holds beside a fact · heldInWords()", () => {
  describe("given a report a procedure names and the pod does not hold", () => {
    it("says the source named one and did not send it, by its label and no name of the pod's", () => {
      assert.deepEqual(
        heldInWords({
          fields: [
            {
              name: "procedureReport",
              value: "urn:uuid:5d0c1b7e-6666-8666-a666-666666666666",
              label: "a report the source named and did not send",
            },
          ],
        }),
        ["Procedure report: a report the source named and did not send"],
      );
    });
  });

  describe("given a participant that names the pod's records", () => {
    it("says who was written and leaves the records' IRIs out", () => {
      assert.deepEqual(
        heldInWords({
          part: "performer",
          fields: [
            { name: "name", value: "Performer Written" },
            {
              name: "participantPractitioner",
              value: "urn:uuid:f2102ac0-6666-8666-a666-666666666666",
            },
            {
              name: "participantOrganization",
              value: "urn:uuid:a2102ac0-6666-8666-a666-666666666666",
            },
          ],
        }),
        ["Performer: name Performer Written"],
      );
    });
  });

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
      // Each date is worded by what it is.
      assert.deepEqual(
        heldInWords({
          fields: [
            ["plannedTime", "2026-05-01"],
            ["noteOrDocumentDate", "2026-01-01"],
            ["noteOrDocumentIndexedDate", "2026-01-02"],
            ["issued", "2026-01-03"],
            ["variantInterpretationDate", "2026-01-04"],
            ["dispenseHandedOverTime", "2026-01-05"],
            ["dispensePreparedTime", "2026-01-06"],
            ["medicationUseTime", "2026-01-07"],
          ].map(([name, value]) => ({ name: name!, value: value! })),
        }),
        [
          "Planned for: 2026-05-01",
          "Written: 2026-01-01",
          "Indexed: 2026-01-02",
          "Issued: 2026-01-03",
          "Effective: 2026-01-04",
          "Handed over: 2026-01-05",
          "Prepared: 2026-01-06",
          "Statement is about: 2026-01-07",
        ],
      );
      assert.deepEqual(dosage(["dosageBoundsPeriodStart", "2026-03-01"]), [
        "Dosage: planned from 2026-03-01",
      ]);
      // A planned end is never a stop date, and a status-changed time is the day the status is as of.
      assert.deepEqual(
        [
          dosage(["dosageBoundsPeriodEnd", "2026-03-31"]),
          heldInWords({
            fields: [{ name: "statusChangedTime", value: "2026-02-01" }],
          }),
        ].flat(),
        ["Dosage: planned through 2026-03-31", "Status as of: 2026-02-01"],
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

  describe("given a component of a blood pressure, and a panel", () => {
    const fields = (...pairs: [string, string][]) =>
      pairs.map(([name, value]) => ({ name, value }));

    it("words a component as one line, its name, its quantity as written and its interpretation", () => {
      assert.deepEqual(
        heldInWords({
          part: "component",
          fields: fields(
            ["testName", "Systolic"],
            ["testCode", "http://loinc.org/rdf/8480-6"],
            ["resultInterpretationCode", "H"],
          ),
          parts: [
            {
              part: "component/resultQuantity",
              fields: fields(["writtenValue", "120"], ["ucumUnit", "mm[Hg]"]),
            },
          ],
        }),
        ["Systolic: 120 mm[Hg] · flag H"],
      );
    });

    it("words a sampled series with the time between its samples, never its period, and says when its trace was not sent; a true or false, and a span of time", () => {
      const sampled = (...more: [string, string][]) =>
        heldInWords({
          part: "sampledData",
          fields: fields(
            ["sampleIntervalMilliseconds", "10"],
            ["sampledDataDimensions", "1"],
            ...more,
          ),
          parts: [
            {
              part: "sampledData/sampledDataOrigin",
              fields: fields(["writtenValue", "0"], ["ucumUnit", "mV"]),
            },
          ],
        });
      assert.deepEqual(sampled(), [
        "A sampled series: 10 ms between samples · measured from 0 mV · the trace was not sent",
      ]);
      assert.deepEqual(sampled(["sampledDataValues", "1 2 E"]), [
        "A sampled series: 10 ms between samples · measured from 0 mV",
      ]);
      const component = (...said: [string, string][]) =>
        heldInWords({
          part: "component",
          fields: fields(["testName", "Fasting"], ...said),
        });
      assert.deepEqual(component(["resultValueBoolean", "true"]), [
        "Fasting: true",
      ]);
      assert.deepEqual(
        component(
          ["resultValuePeriodStart", "2026-03-01"],
          ["resultValuePeriodEnd", "2026-03-02"],
        ),
        ["Fasting: from 2026-03-01 to 2026-03-02"],
      );
      assert.deepEqual(
        heldInWords({
          part: "media",
          fields: fields(["mediaComment", "Slide 1"], ["mediaLink", "x.png"]),
        }),
        ["Media: Slide 1 · x.png"],
      );
    });

    it("words a coded value by its text and its code, a component with no name by its code, and one that states nothing as so", () => {
      assert.deepEqual(
        [
          heldInWords({
            part: "component",
            fields: fields(
              ["testName", "Smoking"],
              ["resultValueText", "Former smoker"],
              ["resultValueCode", "http://snomed.info/id/8517006"],
            ),
          }),
          heldInWords({
            part: "component",
            fields: fields(["testCode", "http://loinc.org/rdf/8462-4"]),
          }),
          heldInWords({ part: "component", fields: [] }),
        ].flat(),
        [
          "Smoking: Former smoker · code snomed:8517006",
          "loinc:8462-4: nothing stated",
          "Component: nothing stated",
        ],
      );
    });

    it("words a panel as one line for each member it names", () => {
      assert.deepEqual(
        heldInWords({
          fields: fields([
            "RO_0002351",
            "urn:uuid:7a8b0000-0000-4000-8000-000000000001",
          ]),
        }),
        ["Member: urn:uuid:7a8b0000-0000-4000-8000-000000000001"],
      );
    });
  });

  describe("given a reaction, a node of an allergy's version", () => {
    const reaction = (...fields: [string, string][]) =>
      heldInWords({
        part: "reaction",
        fields: fields.map(([name, value]) => ({ name, value })),
      });

    it("reads as one line: its signs and symptoms and its severity, then what else it holds, says a severity no word ranks with its code, and gives the code of a severity that has a word no line", () => {
      assert.deepEqual(
        [
          reaction(),
          reaction(
            ["reactionManifestationText", "hives"],
            ["reactionSeverity", "mild"],
          ),
          reaction(
            ["reactionManifestationText", "hives"],
            ["reactionSeverity", "mild"],
            ["reactionSeverityCode", "http://snomed.info/id/255604002"],
          ),
          reaction(
            ["reactionManifestationText", "hives"],
            ["reactionManifestationText", "itching"],
            ["reactionSeverityCode", "http://snomed.info/id/371924009"],
            ["onsetDate", "2026-01-02"],
            ["reactionDescription", "within minutes"],
          ),
        ].flat(),
        [
          "Reaction: nothing stated",
          "Reaction: hives, mild",
          "Reaction: hives, mild",
          "Reaction: hives, itching, severity not ranked · onset 2026-01-02 · description within minutes · reaction severity code snomed:371924009",
        ],
      );
    });
  });

  describe("given a dosage that states nothing but a dose quantity under it, as the pod holds it", () => {
    it("reads as the dosage and not as a dose of its own, whichever way the facts name the nodes", () => {
      const rows = [
        {
          name: "writtenValue",
          value: "10",
          part: "structuredDosage/dosageDoseQuantity",
          node: "urn:x:rxV#structured-dosage-a1-dosage-dose-quantity-b2",
          record: "urn:x:rx",
        },
        {
          name: "ucumUnit",
          value: "mg",
          part: "structuredDosage/dosageDoseQuantity",
          node: "urn:x:rxV#structured-dosage-a1-dosage-dose-quantity-b2",
          record: "urn:x:rx",
        },
      ];
      assert.deepEqual(
        heldItems(rows, (record) => record).flatMap(heldInWords),
        ["Dosage: 10 mg"],
      );
    });
  });

  describe("given a dose quantity met alone, with no dosage above it", () => {
    it("is worded as a dosage, never as a dose of its own", () => {
      assert.deepEqual(
        heldInWords({
          part: "structuredDosage/dosageDoseQuantity",
          fields: [
            { name: "writtenValue", value: "10" },
            { name: "ucumUnit", value: "mg" },
          ],
        }),
        ["Dosage: 10 mg"],
      );
    });
  });

  describe("given prescriptions imported from a FHIR source, with the facts the pod gives", () => {
    const night = dosage(2, "2026-03-02T21:30Z");
    const day = dosage(1, "2026-03-02T09:15:00Z", { value: 10, unit: "mg" });
    const held = async (prescribed: object[][]) => {
      const { pod, session } = await openWithSession();
      try {
        written(await claimingImport(pod, session, prescriptions(prescribed)));
        const rows = pod.store
          .entries({ kind: "medication" })
          .items.flatMap((row) => pod.store.entry(row.ref!)!.fields)
          .map((fact) => ({ ...fact, from: fact.record }));
        return heldItems(
          ofProperty(
            entryFieldRows(rows as unknown as Record<string, string>[]),
            "dosageRepeatFrequency",
          ),
          (record) => record,
        );
      } finally {
        await pod.close();
      }
    };

    it("joins the identical dosages of two records by what they state, the dose as the source wrote it", async () => {
      const items = await held([[day], [day]]);
      assert.equal(items.length, 1);
      assert.equal(items[0]!.records.length, 2);
      assert.deepEqual(items.flatMap(heldInWords), [
        "Dosage: 10 mg · 1 per 1 day · planned from 2026-03-02T09:15:00Z · dosage text Take 1 a day",
      ]);
      assert.deepEqual(
        items[0]!.parts?.map(({ part }) => part),
        ["structuredDosage/dosageDoseQuantity"],
      );
    });

    it("holds two dosages of one record as items of their own, whatever order the source lists them, a bound written to the minute as the source wrote it", async () => {
      const said = async (order: object[]) =>
        (await held([order])).flatMap(heldInWords);
      const forward = await said([day, night]);
      assert.deepEqual(forward, await said([night, day]));
      assert.equal(forward.length, 2);
      // The pod holds the bound padded to the second; the padded time's node holds what the source wrote.
      assert.ok(
        forward.some((it) => it.includes("planned from 2026-03-02T21:30Z")),
        forward.join("\n"),
      );
      assert.ok(!forward.some((it) => it.includes("21:30:00")));
    });
  });

  describe("given a held lab result's reference ranges", () => {
    const bound = (name: string, written: string, ucum: string) => ({
      part: `referenceRange/${name}`,
      fields: [
        { name: "ucumUnit", value: ucum },
        { name: "writtenValue", value: written },
      ],
    });
    const MEANING =
      "https://ns.cascadeprotocol.org/codes/referencerange-meaning/";

    it("reads each as one line: its type, its text or else its bounds with units, and the population or age it states", () => {
      assert.deepEqual(
        [
          heldInWords({
            part: "referenceRange",
            fields: [
              { name: "referenceRangeTypeCode", value: `${MEANING}normal` },
            ],
            parts: [
              bound("referenceRangeLow", "3.5", "mmol/L"),
              bound("referenceRangeHigh", "5.1", "mmol/L"),
            ],
          }),
          heldInWords({
            part: "referenceRange",
            fields: [{ name: "referenceRangeTypeText", value: "Critical" }],
            parts: [bound("referenceRangeLow", "6.0", "mmol/L")],
          }),
          heldInWords({
            part: "referenceRange",
            fields: [
              {
                name: "referenceRangeAppliesToText",
                value: "Female, pregnant",
              },
              { name: "referenceRangeText", value: "3.0-4.5" },
            ],
            parts: [
              bound("referenceRangeAgeLow", "18", "a"),
              bound("referenceRangeAgeHigh", "40", "a"),
            ],
          }),
        ].flat(),
        [
          "Reference range: normal 3.5 to 5.1 mmol/L",
          "Reference range: Critical at least 6.0 mmol/L",
          "Reference range: 3.0-4.5 · for Female, pregnant · age 18 to 40 a",
        ],
      );
    });
  });
});
