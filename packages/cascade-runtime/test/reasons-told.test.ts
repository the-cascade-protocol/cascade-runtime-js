import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { type Exported, podReplyParts, pullFiles } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import type { PodReads } from "cascade-runtime/tools";
import { STORE_TOOLS } from "cascade-runtime/tools/propose";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";

// What a model is told of a result's `notKnown`, beside what its tools answer for two results the sentence has to be true
// of: one whose reason is what the laboratory found, and one whose whole has a reason while its parts have numbers.

const described = (name: string) =>
  STORE_TOOLS.find((tool) => tool.name === name)!.description;

/** The sentences on `notKnown` that a model reads, without quotation marks and line breaks. */
const TOLD = [
  ["list_entries", described("list_entries")],
  ["get_entry", described("get_entry")],
  ["the reply prompt", podReplyParts.cite],
].map(([where, told]) => [
  where!,
  told!.replace(/[`"]/g, "").replace(/\s+/g, " "),
]) as readonly (readonly [string, string])[];

interface Shown {
  readonly id: string;
  readonly name: string;
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string;
  readonly flagWords?: readonly string[];
  readonly notKnown?: readonly { labels?: string[]; component?: object }[];
  readonly flaggedComponents?: readonly { name: string; value: string }[];
}

interface Opened extends Shown {
  readonly fields: readonly { field: string; value: string; part?: string }[];
}

/** The entry whose name starts with `name`, as list_entries and as get_entry answer it, of a pod that took `files`. */
async function answered(
  files: Exported,
  kind: string,
  name: string,
): Promise<{ row: Shown; entry: Opened }> {
  const { pod, session } = await openWithSession();
  try {
    written(await claimingImport(pod, session, files, { match: false }));
    const reads = {
      pods: async () => ({ pods: [{ name: "p" }] }),
      store: async () => pod.store,
    } as unknown as PodReads;
    const run = (tool: string, input: object) =>
      STORE_TOOLS.find((each) => each.name === tool)!.run(reads, {
        pod: "p",
        ...input,
      });
    const { items } = (await run("list_entries", { kind })) as {
      items: readonly Shown[];
    };
    const row = items.find((each) => each.name.startsWith(name));
    assert.ok(row, JSON.stringify(items.map((each) => each.name)));
    return {
      row,
      entry: (await run("get_entry", { entry: row.id })) as Opened,
    };
  } finally {
    await pod.close();
  }
}

const labelsOf = (shown: Shown) =>
  shown.notKnown?.map(({ labels, component }) => ({ labels, component }));

describe("What a model is told of a result with a reason in place of its number", () => {
  for (const [flavor, label] of [
    ["TRC", "trace"],
    ["PINF", "positive infinity"],
  ] as const)
    it(`gives a C-CDA potassium of null flavor ${flavor} as "${label}", and says that this is the laboratory's result`, async () => {
      const summary = await readFile(
        await kitDownload(
          "priya-natarajan",
          "kestrel-harbor-health-summary.xml",
        ),
        "utf8",
      );
      const number = '<value xsi:type="PQ" value="4.1" unit="mmol/l"/>';
      assert.equal(summary.split(number).length, 2);
      const { row, entry } = await answered(
        new Map([
          [
            "summary.xml",
            new TextEncoder().encode(
              summary.replace(
                number,
                `<value xsi:type="PQ" nullFlavor="${flavor}"/>`,
              ),
            ),
          ],
        ]),
        "lab-result",
        "Potassium",
      );
      for (const shown of [row, entry]) {
        assert.equal(shown.value ?? undefined, undefined);
        assert.deepEqual(labelsOf(shown), [
          { labels: [label], component: undefined },
        ]);
      }
      for (const [where, told] of TOLD) {
        assert.match(
          told,
          /trace and positive or negative infinity are what the laboratory found/,
          where,
        );
        assert.doesNotMatch(told, /no finding|gave no number/, where);
      }
    });

  it("gives the numbers of a blood pressure's parts beside the reason of the whole, and says where they are", async () => {
    const LOINC = "http://loinc.org";
    const part = (code: string, display: string, value: number) => ({
      code: { coding: [{ system: LOINC, code, display }] },
      valueQuantity: {
        value,
        unit: "mmHg",
        system: "http://unitsofmeasure.org",
        code: "mm[Hg]",
      },
    });
    const coded = (system: string, code: string) => ({
      coding: [
        { system: `http://terminology.hl7.org/CodeSystem/${system}`, code },
      ],
    });
    const { row, entry } = await answered(
      pullFiles(
        {
          fhirBase: "https://fhir.example/r4",
          patient: "pat-1",
          source: "Vitals Hospital",
          retrievedAt: "2026-11-01T09:00:00Z",
          searches: [{ type: "Observation", category: "vital-signs" }],
          bundle: {
            resourceType: "Bundle",
            type: "collection",
            entry: [
              {
                fullUrl: "https://fhir.example/r4/Observation/bp",
                resource: {
                  resourceType: "Observation",
                  id: "bp",
                  status: "final",
                  category: [coded("observation-category", "vital-signs")],
                  code: {
                    coding: [
                      {
                        system: LOINC,
                        code: "85354-9",
                        display: "Blood pressure panel",
                      },
                    ],
                  },
                  subject: { reference: "Patient/pat-1" },
                  effectiveDateTime: "2026-03-02T07:30:00Z",
                  dataAbsentReason: coded(
                    "data-absent-reason",
                    "not-applicable",
                  ),
                  component: [
                    {
                      ...part("8480-6", "Systolic", 210),
                      interpretation: [
                        coded("v3-ObservationInterpretation", "HH"),
                      ],
                    },
                    part("8462-4", "Diastolic", 80),
                  ],
                },
              },
            ],
          },
        },
        "pull",
      ),
      "observation",
      "Blood pressure",
    );
    assert.deepEqual(labelsOf(row), [
      { labels: ["Not Applicable"], component: undefined },
    ]);
    // The row has the flagged part alone; the entry's fields have every part.
    for (const shown of [row, entry])
      assert.deepEqual(
        shown.flaggedComponents?.map(({ value }) => value),
        ["210"],
      );
    assert.deepEqual(
      entry.fields
        .filter(
          ({ part, field }) =>
            part === "component/resultQuantity" &&
            field.endsWith("#writtenValue"),
        )
        .map(({ value }) => value)
        .sort(),
      ["210", "80"],
    );
    for (const [where, told] of TOLD)
      assert.match(
        told,
        /with no component is of the whole.*parts may still have numbers.*get_entry.*fields whose part starts with component/,
        where,
      );
  });
});

describe("What a model is told of a result that its laboratory flagged", () => {
  /** A potassium of 7.1, as list_entries and get_entry answer it, with this interpretation. */
  const potassium = (interpretation: object) =>
    answered(
      pullFiles(
        {
          fhirBase: "https://fhir.example/r4",
          patient: "pat-1",
          source: "Example Laboratory",
          retrievedAt: "2026-11-01T09:00:00Z",
          searches: [{ type: "Observation", category: "laboratory" }],
          bundle: {
            resourceType: "Bundle",
            type: "collection",
            entry: [
              {
                fullUrl: "https://fhir.example/r4/Observation/k",
                resource: {
                  resourceType: "Observation",
                  id: "k",
                  status: "final",
                  category: [
                    {
                      coding: [
                        {
                          system:
                            "http://terminology.hl7.org/CodeSystem/observation-category",
                          code: "laboratory",
                        },
                      ],
                    },
                  ],
                  code: {
                    coding: [
                      {
                        system: "http://loinc.org",
                        code: "2823-3",
                        display: "Potassium",
                      },
                    ],
                  },
                  subject: { reference: "Patient/pat-1" },
                  effectiveDateTime: "2026-03-02T07:30:00Z",
                  valueQuantity: {
                    value: 7.1,
                    unit: "mmol/L",
                    system: "http://unitsofmeasure.org",
                    code: "mmol/L",
                  },
                  interpretation: [interpretation],
                },
              },
            ],
          },
        },
        "pull",
      ),
      "lab-result",
      "Potassium",
    );

  it("lists a result with its number, its unit and the code of its flag, and says which codes are critical", async () => {
    const { row } = await potassium({
      coding: [
        {
          system:
            "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
          code: "HH",
        },
      ],
    });
    assert.equal(row.value, "7.1");
    assert.equal(row.unit, "mmol/L");
    assert.match(row.flag ?? "", /\bHH$/);
    assert.match(
      described("list_entries"),
      /`value`, its `unit` and its `flag`.*`HH` is critical high, `LL` critical low and `AA` critical abnormal/,
    );
  });

  it("gives the words of a flag where the texts say that they are", async () => {
    const { row, entry } = await potassium({ text: "Critical high" });
    assert.deepEqual(row.flagWords, ["Critical high"]);
    assert.equal(row.flag, undefined);
    assert.deepEqual(
      entry.fields
        .filter(({ field }) => field.endsWith("#resultInterpretationText"))
        .map(({ value }) => value),
      ["Critical high"],
    );
    for (const [where, told] of TOLD) {
      assert.match(
        told,
        /flag-words-not-shown.*get_entry gives in its fields, as resultInterpretationText/,
        where,
      );
      assert.doesNotMatch(told, /interpretationTexts/, where);
    }
  });
});
