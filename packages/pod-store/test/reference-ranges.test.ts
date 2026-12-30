import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { Facts } from "../src/facts.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { statementsRun } from "./statements-run.js";

// A lab result's reference ranges are nodes of its version (the vocabulary's cascade:referenceRange, rule C6c). The
// expected answers are written from the vocabulary's rule (queries/derivations/row-ranges.rq and its fixtures), not from
// what the runtime gives: the row shows the one normal range for everyone the lead's current version states, when it
// states exactly one, and else no range and how many it states; the page lists every range with its type and population.

type Loose = Record<string, unknown>;

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const OI = "https://ns.cascadeprotocol.org/codes/observationinterpretation/";
const MEANING = "https://ns.cascadeprotocol.org/codes/referencerange-meaning/";

/** One range of a version, each value as Turtle (`"text"`, `<iri>`) or a bound as `[written, ucum]`. */
interface Range {
  readonly text?: string;
  readonly low?: readonly [string, string];
  readonly high?: readonly [string, string];
  /** The type, as Turtle objects: `<iri>`, written out. */
  readonly types?: readonly string[];
  readonly typeText?: string;
  /** Type codes in a system with no IRI form: literals typed by the system's URI. */
  readonly typesElsewhere?: readonly (readonly [
    system: string,
    code: string,
  ])[];
  readonly appliesTo?: readonly string[];
  readonly appliesToElsewhere?: readonly (readonly [string, string])[];
  readonly appliesToText?: string;
  readonly ageLow?: readonly [string, string];
  readonly ageHigh?: readonly [string, string];
}

const bound = (
  node: string,
  link: string,
  [written, unit]: readonly [string, string],
) =>
  `:${node} cascade:${link} :${node}-${link} . :${node}-${link} cascade:writtenValue "${written}" ; cascade:ucumUnit "${unit}" .`;

/** A lab result `name`, 5.9 mmol/L, whose current version states these ranges, each a node `:<name>V-range-<n>`. */
function lab(name: string, ranges: readonly Range[], test = "Potassium") {
  const nodes = ranges.map((_, at) => `${name}V-range-${at + 1}`);
  return `:${name} a cascade:LaboratoryTestResult .
    :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${test}" ;
      cascade:resultValueText "5.9" ; cascade:resultUnitText "mmol/L"
      ${nodes.map((node) => `; cascade:referenceRange :${node}`).join(" ")} .
    :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
      cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
    ${ranges
      .map((range, at) => {
        const node = nodes[at]!;
        return `${range.text === undefined ? "" : `:${node} cascade:referenceRangeText "${range.text}" .`}
          ${range.low === undefined ? "" : bound(node, "referenceRangeLow", range.low)}
          ${range.high === undefined ? "" : bound(node, "referenceRangeHigh", range.high)}
          ${(range.types ?? []).map((type) => `:${node} cascade:referenceRangeTypeCode ${type} .`).join("\n")}
          ${range.typeText === undefined ? "" : `:${node} cascade:referenceRangeTypeText "${range.typeText}" .`}
          ${(range.typesElsewhere ?? []).map(([system, code]) => `:${node} cascade:referenceRangeTypeCodeInOtherSystem "${code}"^^<${system}> .`).join("\n")}
          ${(range.appliesTo ?? []).map((code) => `:${node} cascade:referenceRangeAppliesToCode ${code} .`).join("\n")}
          ${(range.appliesToElsewhere ?? []).map(([system, code]) => `:${node} cascade:referenceRangeAppliesToCodeInOtherSystem "${code}"^^<${system}> .`).join("\n")}
          ${range.appliesToText === undefined ? "" : `:${node} cascade:referenceRangeAppliesToText "${range.appliesToText}" .`}
          ${range.ageLow === undefined ? "" : bound(node, "referenceRangeAgeLow", range.ageLow)}
          ${range.ageHigh === undefined ? "" : bound(node, "referenceRangeAgeHigh", range.ageHigh)}`;
      })
      .join("\n")}`;
}

async function podOf(turtle: string): Promise<PodStore> {
  const store = newPodStore();
  await loadTurtle(
    store,
    "ranges.ttl",
    `:subject a cascade:Subject .\n${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

const RANGE_FIELDS = [
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
  "rangeText",
  "rangeCount",
];

/** The row of the one lab result entry, the range fields it gives. */
const rowOf = (store: PodStore): Loose => {
  const [row] = new EntryCalls(store.db).entries({
    kind: "lab-result",
    fields: ["id", "value", "unit", ...RANGE_FIELDS],
  }).items as unknown as Loose[];
  return Object.fromEntries(
    Object.entries(row ?? {}).filter(
      ([field]) => !["id", "ref", "name", "laboratory"].includes(field),
    ),
  );
};

/** The ranges the one lab result entry's member lists, each by the fields it has. */
const rangesOf = (store: PodStore): Loose[] => {
  const calls = new EntryCalls(store.db);
  const [row] = calls.entries({ kind: "lab-result", fields: ["id"] }).items;
  const entry = calls.entry(row!.id!, { include: ["members"] }) as unknown as {
    members: { ranges?: Loose[] }[];
  };
  return entry.members[0]?.ranges ?? [];
};

const compareNames = (a: Loose, b: Loose) =>
  String(a["name"]).localeCompare(String(b["name"]));

const NORMAL = { low: ["3.5", "mmol/L"], high: ["5.1", "mmol/L"] } as const;
const CRITICAL = {
  low: ["6.0", "mmol/L"],
  types: [`<${OI}HH>`],
} as const;

describe("a lab result's row shows the one normal range for everyone (C6c)", () => {
  it("gives a potassium of 5.9 whose normal range is 3.5 to 5.1, with a critical range beside it, the normal one and no count", async () => {
    const store = await podOf(
      lab("k", [{ ...NORMAL, types: [`<${MEANING}normal>`] }, CRITICAL]),
    );
    assert.deepEqual(rowOf(store), {
      value: "5.9",
      unit: "mmol/L",
      rangeLow: "3.5",
      rangeLowUnit: "mmol/L",
      rangeHigh: "5.1",
      rangeHighUnit: "mmol/L",
    });
  });

  it("lists both ranges on the member with their types, the row's range said to be it", async () => {
    const store = await podOf(
      lab("k", [{ ...NORMAL, types: [`<${MEANING}normal>`] }, CRITICAL]),
    );
    const ranges = rangesOf(store);
    assert.equal(ranges.length, 2);
    const byType = new Map(
      ranges.map((range) => [
        String((range["typeCodes"] as string[])[0]),
        range,
      ]),
    );
    assert.deepEqual(
      { ...byType.get(`${MEANING}normal`), node: undefined },
      {
        node: undefined,
        row: true,
        low: "3.5",
        lowUnit: "mmol/L",
        high: "5.1",
        highUnit: "mmol/L",
        typeCodes: [`${MEANING}normal`],
      },
    );
    assert.deepEqual(
      { ...byType.get(`${OI}HH`), node: undefined },
      {
        node: undefined,
        low: "6.0",
        lowUnit: "mmol/L",
        typeCodes: [`${OI}HH`],
      },
    );
    assert.deepEqual(
      ranges.map((range) => range["node"]),
      ["urn:x:kV-range-1", "urn:x:kV-range-2"],
    );
  });

  it("takes a range with no type as the normal one, and reads its text as the source wrote it", async () => {
    const store = await podOf(lab("n", [{ text: "Negative" }], "Nitrite"));
    assert.deepEqual(rowOf(store), {
      value: "5.9",
      unit: "mmol/L",
      rangeText: "Negative",
    });
  });

  it("gives no range and a count for two normal ranges, an adult's and a child's, and lists both with the population each is for", async () => {
    const store = await podOf(
      lab("k", [
        {
          low: ["3.5", "mmol/L"],
          high: ["5.1", "mmol/L"],
          types: [`<${OI}N>`],
          appliesTo: ["<http://snomed.info/id/133936004>"],
        },
        {
          low: ["3.4", "mmol/L"],
          high: ["5.6", "mmol/L"],
          types: [`<${OI}N>`],
          appliesToText: "Child",
        },
      ]),
    );
    assert.deepEqual(rowOf(store), {
      value: "5.9",
      unit: "mmol/L",
      rangeCount: 2,
    });
    assert.deepEqual(
      rangesOf(store).map(({ row, appliesToCodes, appliesToTexts }) => [
        row,
        appliesToCodes,
        appliesToTexts,
      ]),
      [
        [undefined, ["http://snomed.info/id/133936004"], undefined],
        [undefined, undefined, ["Child"]],
      ],
    );
    // Two normal ranges for everyone give the count too, and an adult's alone no more than one range.
    const twice = await podOf(
      lab("k", [
        { ...NORMAL, types: [`<${OI}N>`] },
        { low: ["3.4", "mmol/L"], high: ["5.6", "mmol/L"] },
      ]),
    );
    assert.deepEqual(rowOf(twice)["rangeCount"], 2);
    assert.equal(rowOf(twice)["rangeLow"], undefined);
  });

  it("gives no range and a count of one for a lone range typed H, whatever its bounds", async () => {
    const store = await podOf(
      lab("k", [{ low: ["5.1", "mmol/L"], types: [`<${OI}H>`] }]),
    );
    assert.deepEqual(rowOf(store), {
      value: "5.9",
      unit: "mmol/L",
      rangeCount: 1,
    });
  });

  it("gives a count and no range for a type in words alone, a type code in another system, and a code of another meaning", async () => {
    for (const type of [
      { typeText: "Normal" },
      { typesElsewhere: [["urn:x:system", "NRM"]] as const },
      { types: [`<${MEANING}pre>`] },
    ])
      assert.deepEqual(
        rowOf(await podOf(lab("k", [{ ...NORMAL, ...type }]))),
        { value: "5.9", unit: "mmol/L", rangeCount: 1 },
        JSON.stringify(type),
      );
  });

  it("gives a lone normal range that states a population or an age no row range, one at a time", async () => {
    for (const population of [
      { appliesTo: ["<http://snomed.info/id/248152002>"] },
      {
        appliesToElsewhere: [
          ["http://terminology.hl7.org/CodeSystem/v3-Race", "2106-3"],
        ] as const,
      },
      { appliesToText: "Pregnant" },
      { ageLow: ["1", "a"] as const },
      { ageHigh: ["17", "a"] as const },
    ])
      assert.deepEqual(
        rowOf(await podOf(lab("k", [{ ...NORMAL, ...population }]))),
        { value: "5.9", unit: "mmol/L", rangeCount: 1 },
        JSON.stringify(population),
      );
  });

  it("gives nothing for a result that states no range", async () => {
    assert.deepEqual(rowOf(await podOf(lab("k", []))), {
      value: "5.9",
      unit: "mmol/L",
    });
    assert.deepEqual(rangesOf(await podOf(lab("k", []))), []);
  });

  it("follows the version: a newer version that states other ranges replaces the row's range and the count", async () => {
    const store = await podOf(
      `${lab("k", [NORMAL])}
       :kV2 prov:specializationOf :k ; cascade:patient :subject ; cascade:testName "Potassium" ; cascade:resultValueText "5.9" ;
         cascade:referenceRange :kV2-range-1 , :kV2-range-2 .
       :kV2-range-1 cascade:referenceRangeTypeCode <${OI}N> . :kV2-range-2 cascade:referenceRangeTypeCode <${OI}N> .
       :kR2 a cascade:Revision ; cascade:revisionOf :k ; cascade:version :kV2 ; prov:wasRevisionOf :kR ;
         cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
    );
    assert.deepEqual(rowOf(store)["rangeCount"], 2);
    assert.equal(rowOf(store)["rangeLow"], undefined);
  });
});

describe("a member's ranges list every range its version states (C6c)", () => {
  it("gives each part as the version states it: type codes, in another system as { system, code }, words, population and age", async () => {
    const store = await podOf(
      lab("k", [
        {
          text: "3.5-5.1 mmol/L",
          ...NORMAL,
          types: [`<${OI}H>`, `<${MEANING}treatment>`],
          typeText: "Elevated",
          typesElsewhere: [["urn:x:system-a", "hi"]],
          appliesTo: [
            "<http://snomed.info/id/248152002>",
            "<http://snomed.info/id/77386006>",
          ],
          appliesToElsewhere: [["urn:x:system-b", "pop"]],
          appliesToText: "Female, pregnant",
          ageLow: ["1", "a"],
          ageHigh: ["17", "a"],
        },
      ]),
    );
    const [range, ...more] = rangesOf(store);
    assert.deepEqual(more, []);
    assert.deepEqual(range, {
      node: "urn:x:kV-range-1",
      text: "3.5-5.1 mmol/L",
      low: "3.5",
      lowUnit: "mmol/L",
      high: "5.1",
      highUnit: "mmol/L",
      typeCodes: [`${MEANING}treatment`, `${OI}H`].sort(),
      typeCodesInOtherSystem: [{ system: "urn:x:system-a", code: "hi" }],
      typeText: "Elevated",
      appliesToCodes: [
        "http://snomed.info/id/248152002",
        "http://snomed.info/id/77386006",
      ],
      appliesToCodesInOtherSystem: [{ system: "urn:x:system-b", code: "pop" }],
      appliesToTexts: ["Female, pregnant"],
      ageLow: "1",
      ageLowUnit: "a",
      ageHigh: "17",
      ageHighUnit: "a",
    });
  });

  it("lists no range for a medication, nor for a lab result whose include asked for fields that leave its ranges out", async () => {
    const store = await podOf(
      `${lab("k", [NORMAL])}
       :rx a cascade:PrescribedOrReportedMedication .
       :rxV prov:specializationOf :rx ; cascade:patient :subject ; cascade:drugName "Lisinopril" .
       :rxR a cascade:Revision ; cascade:revisionOf :rx ; cascade:version :rxV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
    );
    const calls = new EntryCalls(store.db);
    const [rx] = calls.entries({ kind: "medication", fields: ["id"] }).items;
    const entry = calls.entry(rx!.id!, {
      include: ["members"],
    }) as unknown as { members: Loose[] };
    assert.equal(entry.members[0]?.["ranges"], undefined);
    const members = (fields: string[]) =>
      (
        calls.entries({
          kind: "lab-result",
          include: [{ name: "members", fields }],
        }).items[0] as unknown as { members: Loose[] }
      ).members[0]?.["ranges"];
    // With fields, a member holds its ranges only with the term of them asked.
    assert.equal(members(["value"]), undefined);
    assert.equal((members(["referenceRange"]) as Loose[]).length, 1);
  });

  it("gives a bound's values with the bound's node and the way to it, so that a fact says whose bound it is", async () => {
    const store = await podOf(lab("k", [NORMAL, CRITICAL]));
    const calls = new EntryCalls(store.db);
    const [row] = calls.entries({ kind: "lab-result", fields: ["id"] }).items;
    const lows = calls
      .facts(row!.id!)
      .filter(
        ({ field, part }) =>
          field === `${CASCADE}writtenValue` &&
          part === "referenceRange/referenceRangeLow",
      )
      .map(({ value, node }) => [value, node]);
    assert.deepEqual(lows, [
      ["3.5", "urn:x:kV-range-1-referenceRangeLow"],
      ["6.0", "urn:x:kV-range-2-referenceRangeLow"],
    ]);
  });

  it("runs as many statements for a page of nine lab results with ranges as for a page of one", async () => {
    const store = await podOf(
      Array.from({ length: 9 }, (_, at) =>
        lab(`n${at}`, [NORMAL, CRITICAL, { text: "Child" }]).replaceAll(
          '"Potassium"',
          `"Potassium ${at}"`,
        ),
      ).join("\n"),
    );
    const query = (limit: number) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "lab-result",
          include: ["members"],
          limit,
        }),
      );
    assert.equal(query(9), query(1));
    // The ranges cost six statements for the page, measured against nine results with none, whatever its size: four read the ranges' nodes and the row's range, and two the rest of the read.
    const bare = await podOf(
      Array.from({ length: 9 }, (_, at) =>
        lab(`n${at}`, []).replaceAll('"Potassium"', `"Potassium ${at}"`),
      ).join("\n"),
    );
    const without = statementsRun(bare, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        include: ["members"],
        limit: 9,
      }),
    );
    assert.ok(
      query(9) - without <= 6,
      `the ranges ran ${query(9) - without} statements for a page of nine`,
    );
    assert.equal(
      new EntryCalls(store.db).entries({ kind: "lab-result", limit: 9 }).items
        .length,
      9,
    );
  });
});

describe("the other reads of a result give the row's range and the count", () => {
  it("gives labResults the row's range, its text and the count, and a report's results include them", async () => {
    const store = await podOf(
      `${lab("k", [{ ...NORMAL, text: "3.5-5.1" }, CRITICAL])}
       ${lab(
         "m",
         [
           { ...NORMAL, types: [`<${OI}N>`] },
           { ...NORMAL, types: [`<${OI}N>`], low: ["3", "mmol/L"] },
         ],
         "Sodium",
       )}
       :p a cascade:DiagnosticReport .
       :pV prov:specializationOf :p ; cascade:patient :subject ; cascade:reportName "Panel" ;
         <http://purl.obolibrary.org/obo/RO_0002351> :k , :m .
       :pR a cascade:Revision ; cascade:revisionOf :p ; cascade:version :pV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
    );
    const labs = new Map(
      new Facts(store.db).labResults().map((each) => [each.lead, each]),
    );
    const k = (labs.get("urn:x:k") ?? {}) as unknown as Loose;
    assert.deepEqual(
      [k["rangeLow"], k["rangeHigh"], k["rangeText"], k["rangeCount"]],
      ["3.5", "5.1", "3.5-5.1", undefined],
    );
    const m = labs.get("urn:x:m") as unknown as Loose;
    assert.deepEqual(
      [m["rangeLow"], m["rangeText"], m["rangeCount"]],
      [undefined, undefined, 2],
    );
    const calls = new EntryCalls(store.db);
    const [report] = calls.entries({
      kind: "report",
      fields: ["id"],
      include: ["results"],
    }).items;
    const results = (report as unknown as { results: Loose[] }).results;
    assert.deepEqual(
      results
        .sort((a, b) => compareNames(a, b))
        .map((each) => [
          each["rangeLow"],
          each["rangeText"],
          each["rangeCount"],
        ]),
      [
        ["3.5", "3.5-5.1", undefined],
        [undefined, undefined, 2],
      ],
    );
  });
});
