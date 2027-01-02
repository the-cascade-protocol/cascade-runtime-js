import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkReply,
  heldInWords,
  FACT_FIELDS,
  type CheckedFact,
  type PodFacts,
  downloadsSource,
  numberedReply,
  replyErrors,
  replySchema,
  type Ran,
  recordsReplySchema,
  type Source,
} from "cascade-runtime";
import type { EntryFact } from "@cascade-runtime/pod-store";
import { checkCopiedReply } from "cascade-runtime/copied-reply";
import { readConfig, resolveVocabulary } from "@cascade-runtime/runtime/node";
// The package does not export it: it exists to be held to the vocabulary, which is what the last leaf does.
import { POD_FIELDS } from "../src/citations.js";

const read = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(`../../test/fixtures/reply/${name}`, import.meta.url),
      ),
      "utf8",
    ),
  );

// The reply is a model's answer in a recorded eval run (history/2026-11-03-1822d32-custom), with the calls it ran, its
// facts re-pointed by hand to the contract in which a fact names an entry and a field and copies nothing.
const reply = read("blood-clot.json");
const ran = read("blood-clot.calls.json") as Ran[];

const NS = "https://ns.cascadeprotocol.org/cascade#";
const LOINC = "http://loinc.org/rdf/";
const MEMBER = "urn:uuid:1889f959-6178-8833-9850-96a22a25cc04";
const entry = (file: string, start: string) =>
  `pod://p/clinical/${file}.ttl#${start.padEnd(64, "0")}`;
const REPORT = entry(
  "reports",
  "de64c5136ee1f407e99705e33b2f3ecd40608a404c14e75d22a432798cce2d89",
);
const PROCEDURE = entry("procedures", "7eb7ac1d");
const CONDITION = entry("conditions", "9f080aa6");
const LAB = entry("lab-results", "41e35923");

const shown = (
  which: string,
  fields: [string, string][],
  from = "urn:uuid:other",
) =>
  fields.map(([field, value]) => ({
    entry: which,
    field: NS + field,
    value,
    record: from,
    version: "",
    lead: false,
  }));

const WHAT_IT_SHOWS = [
  ...shown(
    REPORT,
    [
      ["reportName", "CT angiography chest (pulmonary embolism protocol)"],
      ["reportCode", `${LOINC}24627-2`],
      ["workflowStatus", "final"],
      ["reportEffectiveTime", "2025-07-08T22:30:00Z"],
      [
        "reportConclusion",
        "No pulmonary embolism. Lungs are clear. No pleural or pericardial effusion. Mild degenerative changes of the thoracic spine.",
      ],
    ],
    MEMBER,
  ),
  ...shown(PROCEDURE, [
    ["procedureName", "CT angiography of the chest"],
    ["workflowStatus", "completed"],
    ["procedureDate", "2025-07-08"],
  ]),
  ...shown(CONDITION, [
    ["conditionName", "Pulmonary embolism"],
    ["conditionCode", "http://snomed.info/id/59282003"],
    ["verificationStatus", "refuted"],
    ["onsetDate", "2025-07-08"],
  ]),
  ...shown(LAB, [
    ["testName", "D-dimer"],
    ["testCode", `${LOINC}48065-7`],
    ["resultValueText", "0.92"],
    ["resultUnitText", "mg/L{FEU}"],
    ["workflowStatus", "final"],
    ["resultClinicallyRelevantTime", "2025-07-08T09:00:00Z"],
  ]),
];

/** The pod of the blood clot reply: the facts of its four entries, and none of the person. */
const BLOOD_CLOT: PodFacts = {
  facts: async () => WHAT_IT_SHOWS,
  person: async () => [],
};

// Priya's pod (the eval case priya-natarajan), cut to the facts the checker reads of her and of two entries: her
// hemoglobin A1c of
// 2025-09-22, which came from both her clinic (S3, Fernhill Family Clinic) and the lab (S12, Northbay Clinical
// Laboratories), and a plan of care note two records state, each with its own date.
const priya = read("priya.facts.json") as {
  facts: EntryFact[];
  person: EntryFact[];
};
const PRIYA: PodFacts = {
  facts: async () => priya.facts,
  person: async () => priya.person,
};
const POD = "pod://62c61be2-abd9-4485-b614-87ee83666495/clinical";
const HBA1C = `${POD}/lab-results.ttl#cd05f84f584f21389ebd613489d46ab9634387697c9a20caf6af151360307712`;
const NOTE = `${POD}/notes-and-documents.ttl#fcb7c333e0d9e541d59f84463ba670e117eb6456da13886edf00b9c1e7261e20`;
const PERSON = "urn:uuid:a6a69b65-6745-4520-b1cd-fc8321062ab3";

/** The reply of one item resting on the facts. */
const replyOf = (...facts: Record<string, unknown>[]) => ({
  answer: "…",
  short: "…",
  items: [{ says: "…", why: "…", confidence: "high", facts }],
});

/** The facts checked against `pod`; none breaks the contract. */
const pointedIn = async (
  pod: PodFacts,
  ...facts: Record<string, unknown>[]
) => {
  const checked = await checkReply(replyOf(...facts), {
    pod,
    ran: [],
  });
  assert.deepEqual(checked.errors, []);
  return checked.items[0]!.facts;
};
const pointed = (...facts: Record<string, unknown>[]) =>
  pointedIn(PRIYA, ...facts);
const fact = (entry: string, field: string, more = {}) => ({
  says: "…",
  cite: { entry },
  field,
  ...more,
});
const reasons = (facts: readonly CheckedFact[]) =>
  facts.map(({ verdict }) =>
    verdict.ok ? "ok" : `${verdict.reason}: ${verdict.missing.join(", ")}`,
  );
const A1C_LABEL = "Hemoglobin A1c/Hemoglobin.total in Blood";

/** Each place a schema uses what a provider's structured output does not take; a map of schemas by name is no schema. */
function beyondStructuredOutput(
  schema: unknown,
  at = "",
  map = false,
): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  if (Array.isArray(schema))
    return schema.flatMap((it, i) => beyondStructuredOutput(it, `${at}/${i}`));
  const it = schema as Record<string, unknown>;
  if (map)
    return Object.entries(it).flatMap(([name, value]) =>
      beyondStructuredOutput(value, `${at}/${name}`),
    );
  const found = [
    "$schema",
    "oneOf",
    "not",
    "if",
    "dependentRequired",
    "dependentSchemas",
    "pattern",
    "patternProperties",
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "maxItems",
    "minProperties",
    "maxProperties",
    "uniqueItems",
  ]
    .filter((word) => word in it)
    .map((word) => `${at} ${word}`);
  if (typeof it.minItems === "number" && it.minItems > 1)
    found.push(`${at} minItems ${it.minItems}`);
  if (Array.isArray(it.type)) found.push(`${at} type ${String(it.type)}`);
  if (it.type === "object" && it.additionalProperties !== false)
    found.push(`${at} open object`);
  return [
    ...found,
    ...Object.entries(it).flatMap(([key, value]) =>
      key === "enum"
        ? []
        : beyondStructuredOutput(
            value,
            `${at}/${key}`,
            key === "properties" || key === "$defs",
          ),
    ),
  ];
}

/** The properties the vocabulary's ontology declares: by local name, and for Dublin Core and PAV by prefixed name (`dct:issued`). */
async function declaredProperties(): Promise<string[]> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const { folder } = await resolveVocabulary(root, await readConfig(root));
  const text = await readFile(
    join(folder, "ontologies", "cascade.ttl"),
    "utf8",
  );
  return [
    ...text.matchAll(
      /^(cascade|dct|pav):(\w+) a owl:(?:Datatype|Object)Property\b/gm,
    ),
  ]
    .map(([, prefix, name]) =>
      prefix === "cascade" ? name! : `${prefix}:${name}`,
    )
    .sort();
}

/**
 * A model that answers about a person's records replies in a fixed JSON form, the reply contract: items, each resting
 * on facts that cite a record and on absences. `checkReply` holds a reply to the contract and each fact to the record it
 * cites, and returns what the pod itself holds of that record, so an app shows the pod's words and never the model's.
 * @rule runtime/naming.feature N13
 */
describe("Checking a model's reply against a person's records · checkReply(), replyErrors(), replySchema, numberedReply()", () => {
  describe("given a reply about a pod (`pod`)", () => {
    it("returns in `filled` what the pod holds of the view entry: its IRI, its name, its value with its unit, and its date", async () => {
      const [result] = await pointed(fact(HBA1C, "value"));
      const { entry, label, value, date, dateKind } = result!.filled!;
      assert.deepEqual(
        { entry, label, value, date, dateKind },
        {
          entry: `${POD}/lab-results.ttl#cd05f84f584f21389ebd613489d46ab9634387697c9a20caf6af151360307712`,
          label: A1C_LABEL,
          value: "6.9 %",
          date: "2025-09-22",
          dateKind: "when",
        },
      );
    });

    it("checks a fact about the person, cited by the subject's IRI", async () => {
      const [born] = await pointed(fact(PERSON, "date"));
      assert.deepEqual(reasons([born!]), ["ok"]);
      assert.deepEqual(
        [
          born!.filled?.entry,
          born!.filled?.date,
          born!.filled?.held.map((item) => item.fields),
        ],
        [
          PERSON,
          "1968-11-04",
          [[{ name: "dateOfBirth", value: "1968-11-04" }]],
        ],
      );
    });
  });

  describe("given a fact that names a `source`", () => {
    it("returns `no such source` for a source that is none of the view entry's", async () => {
      const [lacking] = await pointed(fact(HBA1C, "value", { source: "S1" }));
      assert.deepEqual(reasons([lacking!]), ["no such source: source S1"]);
    });
  });

  describe("given a fact that names a `property`", () => {
    it("never takes a value on a part for a value of the view entry: a reference bound is read by its own name, and the result stays the result", async () => {
      const S3 = "urn:uuid:2a2516eb-46b0-8352-9042-93639f23ae9c";
      const LAB_ENTRY = `${POD}/lab-results.ttl#cd05f84f584f21389ebd613489d46ab9634387697c9a20caf6af151360307712`;
      const row = (field: string, value: string, part?: string) => ({
        entry: LAB_ENTRY,
        field: NS + field,
        value,
        record: S3,
        version: "",
        lead: false,
        ...(part === undefined ? {} : { part }),
      });
      const [result, high] = await pointedIn(
        {
          ...PRIYA,
          facts: async () => [
            ...priya.facts,
            row("referenceRangeHigh", `${LAB_ENTRY}-high`),
            // a name a kind is mapped to, written on a part: the bound is still not the result
            row("writtenValue", "5.6", "referenceRangeHigh"),
            row("resultValueText", "5.6", "referenceRangeHigh"),
          ],
        },
        fact(HBA1C, "value"),
        fact(HBA1C, "value", { property: "referenceRangeHigh" }),
      );
      assert.deepEqual(
        result!.filled!.held.map((item) => item.fields),
        [[{ name: "resultValueText", value: "6.9" }]],
      );
      assert.equal(result!.filled!.value, "6.9 %");
      assert.deepEqual(
        high!.filled!.held.map(({ part, fields }) => ({ part, fields })),
        [
          {
            part: "referenceRangeHigh",
            fields: [
              { name: "resultValueText", value: "5.6" },
              { name: "writtenValue", value: "5.6" },
            ],
          },
        ],
      );
    });

    it("holds a value by the label the pod gives it, beside its code", async () => {
      const [route] = await pointedIn(
        {
          ...PRIYA,
          facts: async () => [
            ...priya.facts,
            {
              entry: HBA1C,
              field: `${NS}dosageRouteCode`,
              value: "http://snomed.info/id/26643006",
              valueLabel: "Oral route",
              record: "urn:uuid:2a2516eb-46b0-8352-9042-93639f23ae9c",
              version: "",
              lead: false,
            },
          ],
        },
        fact(HBA1C, "value", { property: "dosageRouteCode" }),
      );
      assert.deepEqual(
        route!.filled!.held.flatMap((item) => item.fields),
        [
          {
            name: "dosageRouteCode",
            value: "http://snomed.info/id/26643006",
            label: "Oral route",
          },
        ],
      );
    });

    it("returns `no such field` for a property the view entry does not hold", async () => {
      const [none] = await pointed(
        fact(HBA1C, "value", { property: "dispenseDaysSupply" }),
      );
      assert.deepEqual(reasons([none!]), ["no such field: dispenseDaysSupply"]);
    });

    it("takes the property as a full IRI, a prefixed name or the bare name", async () => {
      const facts = await pointed(
        ...[
          `${NS}referenceRangeText`,
          "cascade:referenceRangeText",
          "referenceRangeText",
        ].map((property) => fact(HBA1C, "value", { property })),
      );
      assert.deepEqual(reasons(facts), ["ok", "ok", "ok"]);
    });
  });

  describe("given a fact the pod does not bear out", () => {
    it("returns `no such field` when the view entry holds no value of the field", async () => {
      const [lacking] = await pointed(fact(HBA1C, "end"));
      assert.deepEqual(reasons([lacking!]), ["no such field: end"]);
    });

    it("returns `says otherwise` for a quote that is not words of the view entry's text", async () => {
      const facts = await pointed(
        fact(NOTE, "text", { quote: "new diagnosis of type 1 diabetes" }),
        fact(HBA1C, "value", { quote: "new diagnosis of type 2 diabetes" }),
      );
      assert.deepEqual(reasons(facts), [
        "says otherwise: quote new diagnosis of type 1 diabetes",
        "says otherwise: quote new diagnosis of type 2 diabetes",
      ]);
    });

    it("returns `quote too short` for a quote of fewer than three words", async () => {
      const facts = await pointed(
        fact(NOTE, "text", { quote: "the" }),
        fact(NOTE, "text", { quote: "new diagnosis" }),
      );
      assert.deepEqual(reasons(facts), [
        "quote too short: quote the",
        "quote too short: quote new diagnosis",
      ]);
    });

    it("returns `ok: true` for a quote of three words or more, and for one that is the whole of a shorter text", async () => {
      const seen = entry("reports", "5ee00001");
      const seenPod: PodFacts = {
        facts: async () =>
          shown(seen, [
            ["reportName", "Chest film"],
            ["reportConclusion", "Not seen"],
          ]),
        person: async () => [],
      };
      const [long] = await pointed(
        fact(NOTE, "text", { quote: "new diagnosis of type 2 diabetes" }),
      );
      const [whole, part] = await pointedIn(
        seenPod,
        fact(seen, "text", { quote: "Not seen" }),
        fact(seen, "text", { quote: "seen" }),
      );
      assert.deepEqual(reasons([long!]), ["ok"], "three words or more");
      assert.deepEqual(
        reasons([whole!]),
        ["ok"],
        "the whole of a shorter text",
      );
      assert.deepEqual(
        reasons([part!]),
        ["quote too short: quote seen"],
        "part of a shorter text",
      );
    });

    it("returns `nothing to check` for the field `text` with no quote", async () => {
      const [bare] = await pointed(fact(NOTE, "text"));
      assert.deepEqual(reasons([bare!]), ["nothing to check: quote"]);
    });

    it("returns `filled` for a field the view entry lacks", async () => {
      const [lacking] = await pointed(fact(HBA1C, "end"));
      assert.equal(lacking!.filled?.label, A1C_LABEL);
    });
  });

  describe("given a pod that cannot be read", () => {
    it("rejects with the pod's own error, leaving no rejection unhandled", async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (why: unknown) => unhandled.push(why);
      process.on("unhandledRejection", onUnhandled);
      try {
        for (const [what, cited] of [
          ["a fact citing a view entry", HBA1C],
          ["a fact citing the person", PERSON],
        ] as const) {
          const failing: PodFacts = {
            facts: () => Promise.reject(new Error("cannot read the facts")),
            person: () => Promise.reject(new Error("cannot read the person")),
          };
          await assert.rejects(
            checkReply(replyOf(fact(cited, "value")), {
              pod: failing,
              ran: [],
            }),
            /cannot read/,
            what,
          );
        }
        await new Promise((done) => setImmediate(done));
        assert.deepEqual(unhandled, []);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    });
  });

  describe("given a reply that breaks the contract", () => {
    const broken = { answer: "x", short: "y", items: [] };

    it("returns the contract's errors, one line for each, saying where in the reply", async () => {
      assert.deepEqual(await replyErrors(broken), [
        "/items must NOT have fewer than 1 items",
      ]);
      assert.deepEqual(
        (await checkReply(broken, { pod: BLOOD_CLOT, ran })).errors,
        await replyErrors(broken),
      );
    });

    it("returns no checked items", async () => {
      assert.deepEqual(
        (await checkReply(broken, { pod: BLOOD_CLOT, ran })).items,
        [],
      );
    });

    it("returns an error for what `replySchema` cannot say: a blank `answer`, an eleventh item, two items numbered alike", async () => {
      const item = (n?: number) => ({
        says: "…",
        why: "…",
        confidence: "high",
        facts: [],
        ...(n === undefined ? {} : { n }),
      });
      for (const [what, given, expected] of [
        [
          "a blank answer",
          { answer: "   ", short: "y", items: [item()] },
          ["/answer must NOT have fewer than 1 characters"],
        ],
        [
          "an eleventh item",
          {
            answer: "x",
            short: "y",
            items: Array.from({ length: 11 }, () => item()),
          },
          ["/items must NOT have more than 10 items"],
        ],
        [
          "two items numbered alike",
          { answer: "x", short: "y", items: [item(2), item()] },
          [
            "/items more than one item has n 2 (an item without n is numbered by its place)",
          ],
        ],
      ] as const)
        assert.deepEqual(await replyErrors(given), expected, what);
    });
  });

  describe("given a reply that draws links", () => {
    const item = (n: number) => ({
      n,
      says: "…",
      why: "…",
      confidence: "high",
      facts: [{ says: "…", cite: { entry: HBA1C }, field: "value" }],
    });
    const linked = (link: unknown) => ({
      answer: "x",
      short: "y",
      items: [item(1), item(2)],
      links: [link],
    });
    const says = "the later copy closes the earlier one";

    it("returns no error for a link from a fact of one item to a fact of another", async () => {
      assert.deepEqual(
        await replyErrors(
          linked({
            from: { item: 1, fact: 0 },
            to: { item: 2, fact: 0 },
            says,
          }),
        ),
        [],
      );
    });

    it("returns an error for a link that names its facts by number, not by their item and place", async () => {
      assert.notDeepEqual(
        await replyErrors(linked({ from: 1, to: 2, says })),
        [],
      );
    });

    it("returns an error, at the link, for a link that names item 0 or a fact before the first", async () => {
      assert.deepEqual(
        await replyErrors(
          linked({
            from: { item: 0, fact: 0 },
            to: { item: 2, fact: 0 },
            says,
          }),
        ),
        ["/links/0 must name items from 1 and facts from 0"],
      );
      assert.deepEqual(
        await replyErrors(
          linked({
            from: { item: 1, fact: 0 },
            to: { item: 2, fact: -1 },
            says,
          }),
        ),
        ["/links/0 must name items from 1 and facts from 0"],
      );
    });

    it("returns an error, at the link, for a link within an item that names a fact before the first", async () => {
      const within = {
        answer: "x",
        short: "y",
        items: [{ ...item(1), links: [{ from: -1, to: 0, says }] }],
      };
      assert.deepEqual(await replyErrors(within), [
        "/items/0/links/0 must name facts from 0",
      ]);
    });
  });

  describe("given a reply with an item that rests on no fact and no absence", () => {
    it("returns no error for an item that gives only the model's own knowledge", async () => {
      assert.deepEqual(
        await replyErrors({
          answer: "x",
          short: "y",
          items: [
            {
              says: "…",
              why: "…",
              confidence: "low",
              knowledge: { says: "Allergy to a drug can fade over years." },
            },
          ],
        }),
        [],
      );
    });
  });

  describe("given a reply written to the other contract", () => {
    const files: Source = { at: async () => undefined };
    const copied = {
      answer: "…",
      short: "…",
      items: [
        {
          says: "…",
          why: "…",
          confidence: "high",
          facts: [
            {
              says: "D-dimer was raised.",
              provider: "Cascade North Demo Hospital",
              cite: { entry: LAB },
              name: "D-dimer",
            },
          ],
        },
      ],
    };

    it("returns errors for a reply about a pod whose facts copy what the record says, and for a reply about downloads whose facts name a field", async () => {
      assert.notDeepEqual(
        (await checkReply(copied, { pod: BLOOD_CLOT, ran })).errors,
        [],
        "an app's reply that copies is turned away",
      );
      assert.notDeepEqual(
        (await checkReply(reply, { files, ran })).errors,
        [],
        "a reply that names a field is no reply about downloads",
      );
    });
  });

  describe("given `files` in place of `pod`, for a reply about downloads", () => {
    it("checks each fact's citation against the file it cites, and returns that file in `record.source`", async () => {
      const files = downloadsSource(
        fileURLToPath(
          new URL("../../test/fixtures/citations/", import.meta.url),
        ),
      );
      const checked = await checkReply(
        replyOf({
          says: "LDL was 131 mg/dL.",
          provider: "Cascade North Demo Hospital",
          cite: { file: "bundle.json", resource: "Observation/ldl-1" },
          value: 131,
          unit: "mg/dL",
        }),
        { files, ran: [] },
      );
      assert.deepEqual(checked.errors, []);
      const [result] = checked.items[0]!.facts;
      assert.equal(result!.verdict.ok, true);
      assert.deepEqual(result!.record?.source, ["bundle.json"]);
    });

    it("returns `nothing to check against` for a fact that cites a view entry", async () => {
      const files: Source = { at: async () => undefined };
      const checked = await checkReply(
        replyOf({
          says: "D-dimer was raised.",
          provider: "Cascade North Demo Hospital",
          cite: { entry: LAB },
          name: "D-dimer",
        }),
        { files, ran },
      );
      assert.deepEqual(checked.errors, []);
      assert.deepEqual(
        checked.items[0]!.facts.map(
          ({ verdict }) => !verdict.ok && verdict.reason,
        ),
        ["nothing to check against"],
      );
    });
  });

  describe("given neither `pod` nor `files`", () => {
    it("rejects, naming both", async () => {
      // @ts-expect-error a call names a pod to ask or the downloads to read, and at least one of them
      const neither = checkReply(reply, { ran });
      await assert.rejects(neither, /`pod`.*`files`.*neither/);
    });
  });

  describe("checkCopiedReply(reply, { pod, ran })", () => {
    it("checks a reply that copies what a view entry says against the pod's rows", async () => {
      const copied = {
        answer: "…",
        short: "…",
        items: [
          {
            says: "…",
            why: "…",
            confidence: "high",
            facts: [
              {
                says: "D-dimer was raised.",
                provider: "Cascade North Demo Hospital",
                cite: { entry: LAB },
                name: "D-dimer",
              },
            ],
          },
        ],
      };
      const answered = await checkCopiedReply(copied, {
        pod: BLOOD_CLOT,
        ran,
      });
      assert.deepEqual(answered.errors, []);
      assert.deepEqual(
        answered.items[0]!.facts.map(({ verdict }) => verdict.ok),
        [true],
      );
    });
  });

  describe("numberedReply(reply)", () => {
    const items = (reply as { items: object[] }).items.map((item) =>
      Object.fromEntries(Object.entries(item).filter(([key]) => key !== "n")),
    );
    const numbers = (value: unknown): number[] =>
      (value as { items: { n: number }[] }).items.map(({ n }) => n);

    it("numbers an item without `n` by its place, from 1", () => {
      assert.ok(items.length >= 3, "the recorded reply has items to number");
      assert.deepEqual(
        numbers(numberedReply({ ...(reply as object), items })),
        items.map((_item, at) => at + 1),
      );
    });

    it("keeps an `n` that an item is given", () => {
      const given = items.map((item, at) =>
        at === 1 ? { ...item, n: 7 } : item,
      );
      assert.deepEqual(
        numbers(numberedReply({ ...(reply as object), items: given })),
        items.map((_item, at) => (at === 1 ? 7 : at + 1)),
      );
    });
  });

  describe("replySchema", () => {
    it("uses only the JSON Schema keywords a provider's structured output takes", () => {
      assert.deepEqual(beyondStructuredOutput(replySchema), []);
      assert.notDeepEqual(
        beyondStructuredOutput(recordsReplySchema),
        [],
        "the check finds what the contract that copies what a file says uses",
      );
    });
  });

  describe("given the properties the vocabulary's ontology declares", () => {
    it("declares every field a kind is mapped to", async () => {
      const fields = await declaredProperties();
      assert.ok(fields.length > 40, "the ontology was read");
      assert.deepEqual(
        Object.keys(POD_FIELDS).filter((name) => !fields.includes(name)),
        [],
        "a field the ontology does not declare is no field of a record: remove it from POD_FIELDS",
      );
    });
  });
});

describe("Checking a reply about a family history · checkReply()", () => {
  const entry = "urn:cascade:entry:family-history:mother";
  const C = "https://ns.cascadeprotocol.org/cascade#";
  const said = (field: string, value: string, more = {}) => ({
    entry,
    record: "urn:x:mother",
    version: "urn:x:motherV",
    lead: true,
    field: `${C}${field}`,
    value,
    ...more,
  });
  const MOTHER: PodFacts = {
    facts: async () =>
      [
        said("relationshipToSubjectText", "Mother"),
        said("dateOfDeath", "2001-03-04"),
        said("familyMemberCondition", "urn:x:motherV#condition"),
        said("familyConditionText", "Huntington disease", {
          part: "familyMemberCondition",
          node: "urn:x:motherV#condition",
        }),
      ] as unknown as EntryFact[],
    person: async () => [],
  };

  it("says whose each value it fills is: by the label, and on each held item and in its words", async () => {
    const [death, condition, name] = await pointedIn(
      MOTHER,
      fact(entry, "end"),
      fact(entry, "text", { property: `${C}familyMemberCondition` }),
      fact(entry, "name"),
    );
    assert.equal(death!.filled!.label, "Mother");
    // The name is the relationship, as the field that states it.
    assert.deepEqual(name!.filled!.held.flatMap(heldInWords), [
      "Relationship to subject text: Mother",
    ]);
    for (const { filled } of [death!, condition!]) {
      assert.deepEqual(
        filled!.held.map(({ relative }) => relative),
        ["Mother"],
      );
      for (const line of filled!.held.flatMap(heldInWords))
        assert.match(line, /^Mother: /);
    }
  });
});

/** The statements of the vocabulary's cascade:NegativeStatements, each as `<property> <value>`; one of any value as its property. */
async function negativeStatements(): Promise<string[]> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const { folder } = await resolveVocabulary(root, await readConfig(root));
  const text = await readFile(
    join(folder, "ontologies", "cascade.ttl"),
    "utf8",
  );
  return text
    .split(/\n(?=cascade:\w+ a )/)
    .filter((block) =>
      block.includes("skos:inScheme cascade:NegativeStatements"),
    )
    .map((block) => {
      const property = /cascade:negativeProperty cascade:(\w+)/.exec(block)![1];
      const value = /cascade:negativeValue "?([\w-]+)"?/.exec(block)?.[1];
      return [property, value].filter(Boolean).join(" ");
    })
    .sort();
}

describe("Checking a fact about a record that says no · checkReply(), heldInWords()", () => {
  /** What a reader is told first of a record that states each statement, by `<property> <value>`. */
  const SAID: Readonly<Record<string, RegExp>> = {
    "verificationStatus refuted": /^Disproven: /,
    "verificationStatus entered-in-error": /^Entered in error: /,
    "workflowStatus entered-in-error": /^Entered in error: /,
    "noteOrDocumentContentStatus entered-in-error": /^Entered in error: /,
    "familyHistoryStatus entered-in-error": /^Mother: Entered in error: /,
    "workflowStatus not-done": /^Not done or not given: /,
    "workflowStatus not-taken": /^Not taken: /,
    "workflowStatus cancelled": /^Called off: /,
    "workflowStatus declined": /^Declined: /,
    "doNotPerform true": /^Do not take: /,
    noneKnownCode: /^None known: No known allergy \(snomed:716186003\)$/,
    "planned true": /^Planned only: /,
    "statedAbsent true": /^Not found: /,
  };
  const PROPOSAL = "medicationRequestIntent proposal";
  const NO = entry("any", "n0");
  /** A pod of one entry that states `statement` and, beside it, a value of every field a fact may name. */
  const saying = (statement: string, more: [string, string][] = []) => {
    const [property, value = "http://snomed.info/id/716186003"] =
      statement.split(" ") as [string, string?];
    return {
      facts: async () =>
        shown(NO, [
          ["drugName", "Ibuprofen 200 mg tablet"],
          ["resultValueText", "Positive"],
          ["rxNormCode", "https://ns.cascadeprotocol.org/codes/rxnorm/310965"],
          ["clinvarVariationId", "17661"],
          ["prescribedOrReported", "prescribed"],
          ["onsetDate", "2026-11-20"],
          ["medicationUseEndDate", "2026-11-21"],
          ["recordedDate", "2026-11-22"],
          ["reportConclusion", "words of the record"],
          ["assertedDate", "2026-11-23"],
          ["noteOrDocumentIndexedDate", "2026-11-24"],
          ["plannedTime", "2026-11-25"],
          ["vaccineExpirationDate", "2026-11-26"],
          ...(property.startsWith("family")
            ? [["relationshipToSubjectText", "Mother"] as [string, string]]
            : []),
          ...more,
          [property, value],
        ]).concat(shown(NO, []), {
          ...shown(NO, [["x", "2026-11-27"]])[0]!,
          field: "http://purl.org/dc/terms/issued",
        }),
      person: async () => [],
    } satisfies PodFacts;
  };
  const lines = ({ filled }: CheckedFact) => filled!.held.flatMap(heldInWords);

  it("has words for every statement the vocabulary's scheme names, and no other", async () => {
    assert.deepEqual(Object.keys(SAID).sort(), await negativeStatements());
  });

  it("says no first, in words, whatever field or property the fact names", async () => {
    for (const [statement, said] of [
      ...Object.entries(SAID),
      [PROPOSAL, /^Proposed only: /] as const,
    ]) {
      const facts = [
        ...FACT_FIELDS.map((field) =>
          fact(
            NO,
            field,
            field === "text" ? { quote: "words of the record" } : {},
          ),
        ),
        fact(NO, "name", { property: "drugName" }),
        fact(NO, "name", { property: "noSuchProperty" }),
        fact(NO, "name", { property: statement.split(" ")[0] }),
      ];
      const checked = await pointedIn(saying(statement), ...facts);
      checked.forEach((each, at) => {
        const what = `${statement}: ${JSON.stringify(facts[at])}`;
        assert.match(lines(each)[0] ?? "", said, what);
        assert.equal(
          each.verdict.ok,
          at !== facts.length - 2,
          `${what} ${JSON.stringify(each.verdict)}`,
        );
        assert.equal(
          lines(each).filter((line) => said.test(line)).length,
          1,
          what,
        );
      });
    }
  });

  it("says nothing of the kind of a record that says yes, whose properties hold other values", async () => {
    for (const [property, value] of [
      ["doNotPerform", "false"],
      ["statedAbsent", "false"],
      ["planned", "false"],
      ["workflowStatus", "completed"],
      ["verificationStatus", "confirmed"],
      ["medicationRequestIntent", "order"],
    ] as const) {
      const [status] = await pointedIn(
        saying(`${property} ${value}`),
        fact(NO, "name"),
      );
      assert.deepEqual(
        lines(status!),
        ["Drug name: Ibuprofen 200 mg tablet"],
        property,
      );
    }
  });

  it("says of a vaccine that it is not to be given, of a procedure that it is not to be done, and of a medicine do not take", async () => {
    for (const [field, lead, disagrees] of [
      [
        "vaccineName",
        /^Not to be given: /,
        "One record says it is not to be given",
      ],
      [
        "procedureName",
        /^Not to be done: /,
        "One record says it is not to be done",
      ],
      ["drugName", /^Do not take: /, "One record says do not take"],
    ] as const) {
      const pod = {
        facts: async () =>
          shown(NO, [
            [field, "Influenza"],
            ["doNotPerform", "true"],
          ]),
        person: async () => [],
        disagreements: async () => ["do-not-take"],
      };
      const [one] = await pointedIn(pod, fact(NO, "name"));
      assert.match(lines(one!)[0]!, lead);
      assert.deepEqual(one!.filled!.disagreementsInWords, [disagrees]);
    }
  });

  it("reads a boolean the store gives as 1, and no statement on a part of the record", async () => {
    const [one] = await pointedIn(saying("doNotPerform 1"), fact(NO, "name"));
    assert.match(lines(one!)[0]!, /^Do not take: /);
    const [part] = await pointedIn(
      {
        facts: async () => [
          ...shown(NO, [["testName", "Panel"]]),
          ...shown(NO, [["statedAbsent", "true"]]).map((it) => ({
            ...it,
            part: "component",
          })),
        ],
        person: async () => [],
      },
      fact(NO, "name"),
    );
    assert.deepEqual(lines(part!), ["Test name: Panel"]);
  });

  const noneKnown = (code = "716186003", label?: string): PodFacts => ({
    facts: async () =>
      shown(NO, [
        ["clinicalStatus", "active"],
        ["verificationStatus", "confirmed"],
        ["noneKnownCode", `http://snomed.info/id/${code}`],
      ]).map((each) =>
        label !== undefined && each.field.endsWith("noneKnownCode")
          ? { ...each, valueLabel: label }
          : each,
      ),
    person: async () => [],
  });

  it("no known allergies is cited by name, in the words of its code, and never reads as an active, confirmed allergy", async () => {
    const checked = await pointedIn(
      noneKnown(),
      fact(NO, "name"),
      fact(NO, "status"),
      fact(NO, "code"),
      fact(NO, "status", { property: "clinicalStatus" }),
      fact(NO, "status", { property: "verificationStatus" }),
    );
    for (const each of checked) {
      assert.deepEqual(reasons([each]), ["ok"]);
      assert.deepEqual(lines(each), [
        "None known: No known allergy (snomed:716186003)",
      ]);
      assert.equal(each.filled!.label, "No known allergy");
      assert.ok(each.verdict.ok);
      assert.equal(each.verdict.shows, "No known allergy · status none known");
    }
  });

  it("words each none-known code the vocabulary names, a condition's as no known conditions, any other by its label or its code", async () => {
    for (const [code, label, words] of [
      ["409137002", undefined, "No known drug allergy"],
      ["429625007", undefined, "No known food allergy"],
      ["428607008", undefined, "No known environmental allergy"],
      ["1003774007", undefined, "No known latex allergy"],
      ["64572001", "Disease", "No known conditions"],
      ["55607006", "Problem", "No known conditions"],
      ["1", "No known nut allergy", "No known nut allergy"],
    ] as const) {
      const [name] = await pointedIn(noneKnown(code, label), fact(NO, "name"));
      assert.deepEqual(lines(name!), [`None known: ${words} (snomed:${code})`]);
    }
    const [bare] = await pointedIn(noneKnown("2"), fact(NO, "name"));
    assert.deepEqual(lines(bare!), ["None known: snomed:2"]);
  });

  it("says yes of an entry a person joined a record that says no to, and no only of that record, when the fact names it", async () => {
    const both: PodFacts = {
      facts: async () => [
        ...shown(
          NO,
          [
            ["allergenName", "Peanut"],
            ["clinicalStatus", "active"],
          ],
          "urn:x:yes",
        ),
        ...shown(
          NO,
          [
            ["allergenName", "Peanuts"],
            ["verificationStatus", "refuted"],
          ],
          "urn:x:no",
        ),
      ],
      person: async () => [],
    };
    const [all, yes, no] = await pointedIn(
      both,
      fact(NO, "name"),
      fact(NO, "name", { source: "urn:x:yes" }),
      fact(NO, "name", { source: "urn:x:no" }),
    );
    assert.deepEqual(
      all!.filled!.held.map((item) => [item.records, heldInWords(item)[0]]),
      [[["urn:x:yes"], "Allergen name: Peanut"]],
    );
    assert.equal(all!.filled!.label, "Peanut");
    assert.deepEqual(
      no!.filled!.held.map((item) => [item.records, heldInWords(item)[0]]),
      [
        [["urn:x:no"], "Disproven: the source ruled it out"],
        [["urn:x:no"], "Allergen name: Peanuts"],
      ],
    );
    assert.deepEqual(lines(yes!), ["Allergen name: Peanut"]);
    // Of both records, a value the one that says yes alone states.
    const [criticality] = await pointedIn(
      {
        ...both,
        facts: async () => [
          ...(await both.facts()),
          ...shown(NO, [["allergyCriticality", "high"]], "urn:x:yes"),
        ],
      },
      fact(NO, "name", { property: "allergyCriticality" }),
    );
    assert.deepEqual(lines(criticality!), ["Allergy criticality: high"]);
  });

  it("shows no current status of a record that says no: active, a recurrence or a relapse, and shows a past one", async () => {
    for (const [value, shows] of [
      ["active", false],
      ["recurrence", false],
      ["relapse", false],
      ["resolved", true],
    ] as const) {
      const [said] = await pointedIn(
        saying("verificationStatus refuted", [["clinicalStatus", value]]),
        fact(NO, "status"),
      );
      assert.equal(
        lines(said!).some((line) => line.includes(value)),
        shows,
        value,
      );
    }
  });
});
