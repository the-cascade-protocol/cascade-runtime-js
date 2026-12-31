import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { statementsRun } from "./statements-run.js";

// An observation (a vital sign, a smoking status, a vital signs panel) reads as a lab result does: its value, unit, flag
// and range, its components, and the members of a panel; and a systolic and a diastolic blood pressure are shown as one
// only inside one observation or one panel (the vocabulary's rule C6d, queries/derivations/blood-pressure-pairs.rq and its
// fixtures). The expected answers are written from the vocabulary's fixtures (a-blood-pressure-of-two-components-is-one-pair,
// a-systolic-and-a-diastolic-in-one-panel-are-one-pair, a-member-two-panels-name-is-paired-in-neither,
// an-offset-and-the-instant-it-names-are-paired and their neighbours), not from what the runtime gives.

type Loose = Record<string, unknown>;

const LOINC = "http://loinc.org/rdf/";
const SYSTOLIC = `<${LOINC}8480-6>`;
const DIASTOLIC = `<${LOINC}8462-4>`;
const HAS_MEMBER = "<http://purl.obolibrary.org/obo/RO_0002351>";

const REVISION = (name: string) =>
  `:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
    cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

/** A quantity node under `owner`, `<owner>-<link>-<hash>`, with its written value and UCUM unit. */
const quantity = (owner: string, link: string, written: string, unit: string) =>
  `<urn:x:${owner}-${link}-${written.replace(/\W/g, "")}> cascade:writtenValue "${written}" ; cascade:ucumUnit "${unit}" .`;

/** An observation `name`, its current version stating `says`, and the nodes `nodes`. */
function observation(
  name: string,
  says: string,
  nodes = "",
  kind = "cascade:Observation",
) {
  return `:${name} a ${kind} .
    :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
    ${REVISION(name)}
    ${nodes}`;
}

/** An observation of one quantity: `70 kg`. */
const measured = (
  name: string,
  code: string,
  written: string,
  unit: string,
  time?: string,
  testName = name,
) =>
  observation(
    name,
    `cascade:testName "${testName}" ; cascade:testCode ${code} ; cascade:resultValueKind cascade:QuantityResultValue ;
      cascade:resultQuantity <urn:x:${name}V-result-quantity-${written.replace(/\W/g, "")}>
      ${time === undefined ? "" : `; cascade:resultClinicallyRelevantTime "${time}"^^xsd:dateTime`}`,
    quantity(`${name}V`, "result-quantity", written, unit),
  );

/** A panel `name` naming `members` (observation records), its own name and kind as given. */
const panel = (
  name: string,
  members: readonly string[],
  kind = "cascade:Observation",
  testName = "Vital signs",
) =>
  observation(
    name,
    `cascade:testName "${testName}" ; cascade:testCode <http://snomed.info/id/46680005> ;
      ${HAS_MEMBER} ${members.map((member) => `:${member}`).join(" , ")}`,
    "",
    kind,
  );

/** A blood pressure as FHIR sends it: one observation whose components are a systolic and a diastolic. */
function bloodPressure(name: string, components: readonly [string, string][]) {
  const nodes = components.map(
    ([code, written], at) =>
      [
        `${name}V#component-${String.fromCharCode(65 + at).repeat(16)}`,
        code,
        written,
      ] as const,
  );
  return observation(
    name,
    `cascade:testName "Blood pressure" ; cascade:testCode <${LOINC}85354-9> ;
      cascade:resultClinicallyRelevantTime "2026-03-02T07:30:00Z"^^xsd:dateTime ;
      ${nodes.map(([node]) => `cascade:component <urn:x:${node}>`).join(" ; ")}`,
    nodes
      .map(
        ([node, code, written]) =>
          `<urn:x:${node}> cascade:testName "${code === SYSTOLIC ? "Systolic" : "Diastolic"}" ; cascade:testCode ${code} ;
            cascade:resultValueKind cascade:QuantityResultValue ;
            cascade:resultQuantity <urn:x:${node}-result-quantity-${written}> .
          <urn:x:${node}-result-quantity-${written}> cascade:writtenValue "${written}" ; cascade:ucumUnit "mm[Hg]" .`,
      )
      .join("\n"),
  );
}

async function podOf(turtle: string): Promise<PodStore> {
  const store = newPodStore();
  await loadTurtle(
    store,
    "observations.ttl",
    `:subject a cascade:Subject .\n${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

/** The entry of the record `name` with its members. */
function entryOf(store: PodStore, name: string): Loose {
  const calls = new EntryCalls(store.db);
  const all = [
    ...calls.entries({ kind: "observation", fields: ["id"], limit: 100 }).items,
    ...calls.entries({ kind: "lab-result", fields: ["id"], limit: 100 }).items,
  ];
  for (const item of all) {
    const entry = calls.entry(item.id!, {
      include: ["members"],
    }) as unknown as Loose & { members: Loose[] };
    if (entry.members.some((member) => member["name"] === name)) return entry;
  }
  throw new Error(`no entry of ${name}`);
}

const memberOf = (entry: Loose): Loose =>
  (entry["members"] as Loose[])[0] as Loose;

/** The row of the one entry of `kind`, the fields it gives. */
const rowOf = (store: PodStore, kind: string, fields: string[]): Loose =>
  Object.fromEntries(
    Object.entries(
      new EntryCalls(store.db).entries({ kind, fields }).items[0] ?? {},
    ).filter(([field]) => !["id", "ref", "name", "laboratory"].includes(field)),
  );

describe("an observation's row reads its value as a lab result's does", () => {
  it("shows a weight of 70 kg with no flag", async () => {
    const store = await podOf(
      measured("weight", `<${LOINC}29463-7>`, "70", "kg"),
    );
    assert.deepEqual(
      rowOf(store, "observation", ["id", "value", "unit", "flag"]),
      {
        value: "70",
        unit: "kg",
      },
    );
  });

  it("shows a smoking status as its text, and gives its code as a fact of the member", async () => {
    const store = await podOf(
      observation(
        "smoking",
        `cascade:testName "Tobacco smoking status" ; cascade:testCode <${LOINC}72166-2> ;
          cascade:resultValueKind cascade:CodedResultValue ; cascade:resultValueText "Former smoker" ;
          cascade:resultValueCode <http://snomed.info/id/8517006>`,
      ),
    );
    assert.deepEqual(rowOf(store, "observation", ["id", "value", "unit"]), {
      value: "Former smoker",
    });
    const fields = memberOf(entryOf(store, "Tobacco smoking status"))[
      "fields"
    ] as Loose[];
    assert.ok(
      fields.some(
        (fact) =>
          fact["field"] ===
            "https://ns.cascadeprotocol.org/cascade#resultValueCode" &&
          fact["value"] === "http://snomed.info/id/8517006",
      ),
    );
  });

  it("shows a vital sign's flag and its one normal range as a lab result's row does", async () => {
    const store = await podOf(
      observation(
        "heart",
        `cascade:testName "Heart rate" ; cascade:resultValueKind cascade:QuantityResultValue ;
          cascade:resultQuantity <urn:x:heartV-result-quantity-110> ;
          cascade:resultInterpretationCode <https://ns.cascadeprotocol.org/codes/observationinterpretation/H> ;
          cascade:referenceRange <urn:x:heartV-reference-range-AAAA>`,
        `${quantity("heartV", "result-quantity", "110", "/min")}
         <urn:x:heartV-reference-range-AAAA> cascade:referenceRangeLow <urn:x:heartV-reference-range-AAAA-low> ;
           cascade:referenceRangeHigh <urn:x:heartV-reference-range-AAAA-high> .
         <urn:x:heartV-reference-range-AAAA-low> cascade:writtenValue "60" ; cascade:ucumUnit "/min" .
         <urn:x:heartV-reference-range-AAAA-high> cascade:writtenValue "100" ; cascade:ucumUnit "/min" .`,
      ),
    );
    assert.deepEqual(
      rowOf(store, "observation", [
        "id",
        "value",
        "unit",
        "flag",
        "rangeLow",
        "rangeLowUnit",
        "rangeHigh",
        "rangeHighUnit",
      ]),
      {
        value: "110",
        unit: "/min",
        flag: "https://ns.cascadeprotocol.org/codes/observationinterpretation/H",
        rangeLow: "60",
        rangeLowUnit: "/min",
        rangeHigh: "100",
        rangeHighUnit: "/min",
      },
    );
    const ranges = memberOf(entryOf(store, "Heart rate"))["ranges"] as Loose[];
    assert.equal(ranges.length, 1);
    assert.equal(ranges[0]?.["row"], true);
  });
});

describe("a blood pressure of two components (rule C6d)", () => {
  const bp = () =>
    bloodPressure("bp", [
      [SYSTOLIC, "120"],
      [DIASTOLIC, "80"],
    ]);

  it("lists the systolic and the diastolic with their values and units, the systolic paired with the diastolic", async () => {
    const store = await podOf(bp());
    const components = memberOf(entryOf(store, "Blood pressure"))[
      "components"
    ] as Loose[];
    assert.deepEqual(components, [
      {
        node: "urn:x:bpV#component-AAAAAAAAAAAAAAAA",
        name: "Systolic",
        codes: [`${LOINC}8480-6`],
        value: "120",
        unit: "mm[Hg]",
        pairedDiastolic: "urn:x:bpV#component-BBBBBBBBBBBBBBBB",
      },
      {
        node: "urn:x:bpV#component-BBBBBBBBBBBBBBBB",
        name: "Diastolic",
        codes: [`${LOINC}8462-4`],
        value: "80",
        unit: "mm[Hg]",
      },
    ]);
  });

  it("pairs none when the version holds two systolics", async () => {
    const store = await podOf(
      bloodPressure("bp", [
        [SYSTOLIC, "120"],
        [SYSTOLIC, "130"],
        [DIASTOLIC, "80"],
      ]),
    );
    const components = memberOf(entryOf(store, "Blood pressure"))[
      "components"
    ] as Loose[];
    assert.equal(components.length, 3);
    assert.deepEqual(
      components.filter((one) => one["pairedDiastolic"] !== undefined),
      [],
    );
  });

  it("pairs nothing when one component states both the systolic and the diastolic code", async () => {
    const store = await podOf(
      bloodPressure("bp", [[`${SYSTOLIC} , ${DIASTOLIC}`, "120"]]),
    );
    const components = memberOf(entryOf(store, "Blood pressure"))[
      "components"
    ] as Loose[];
    assert.equal(components.length, 1);
    assert.equal(components[0]!["pairedDiastolic"], undefined);
  });

  it("gives the facts of the member its components' statements, each with its node and part", async () => {
    const store = await podOf(bp());
    const fields = memberOf(entryOf(store, "Blood pressure"))[
      "fields"
    ] as Loose[];
    const written = fields.filter(
      (fact) =>
        fact["field"] === "https://ns.cascadeprotocol.org/cascade#writtenValue",
    );
    assert.deepEqual(
      written.map((fact) => [fact["value"], fact["node"], fact["part"]]),
      [
        [
          "120",
          "urn:x:bpV#component-AAAAAAAAAAAAAAAA-result-quantity-120",
          "component/resultQuantity",
        ],
        [
          "80",
          "urn:x:bpV#component-BBBBBBBBBBBBBBBB-result-quantity-80",
          "component/resultQuantity",
        ],
      ],
    );
  });

  it("runs as many statements for a page of nine observations with components as for a page of one", async () => {
    const store = await podOf(
      Array.from({ length: 9 }, (_, at) =>
        bloodPressure(`bp${at}`, [
          [SYSTOLIC, "120"],
          [DIASTOLIC, "80"],
        ]).replace(/"Blood pressure"/g, `"Blood pressure ${at}"`),
      ).join("\n"),
    );
    const query = (limit: number) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "observation",
          include: ["members"],
          limit,
        }),
      );
    assert.equal(query(9), query(1));
    assert.equal(
      new EntryCalls(store.db).entries({ kind: "observation", limit: 9 }).items
        .length,
      9,
    );
  });
});

describe("a panel's members (rule C6d)", () => {
  const members = (extra = "") =>
    `${measured("sys", SYSTOLIC, "148", "mm[Hg]", "2026-03-02T07:30:00Z", "Systolic")}
     ${measured("dia", DIASTOLIC, "92", "mm[Hg]", "2026-03-02T07:30:00Z", "Diastolic")}
     ${extra}`;
  const named = (store: PodStore, panelName = "Vital signs") =>
    (memberOf(entryOf(store, panelName))["members"] as Loose[] | undefined) ??
    [];

  it("names each member record, the systolic paired with the diastolic of the same panel", async () => {
    const store = await podOf(
      `${members()}\n${panel("vitals", ["sys", "dia"])}`,
    );
    assert.deepEqual(
      named(store).map(({ record, pairedDiastolic }) => [
        record,
        pairedDiastolic,
      ]),
      [
        ["urn:x:dia", undefined],
        ["urn:x:sys", "urn:x:dia"],
      ],
    );
  });

  it("reads a laboratory panel as it reads a vital signs panel: the same members, one statement", async () => {
    const store = await podOf(
      `${members()}\n${panel("labs", ["sys", "dia"], "cascade:LaboratoryTestResult", "Panel")}`,
    );
    assert.equal(named(store, "Panel").length, 2);
  });

  it("pairs a member two panels name in neither", async () => {
    const store = await podOf(
      `${members()}\n${panel("vitals", ["sys", "dia"])}\n${panel("again", ["sys", "dia"], "cascade:Observation", "Again")}`,
    );
    assert.deepEqual(
      named(store).filter(
        ({ pairedDiastolic }) => pairedDiastolic !== undefined,
      ),
      [],
    );
  });

  it("pairs each systolic with the diastolic of its own time when the panel names two blood pressures", async () => {
    const store = await podOf(
      `${measured("s1", SYSTOLIC, "150", "mm[Hg]", "2026-03-02T02:30:00-05:00", "Systolic 1")}
       ${measured("d1", DIASTOLIC, "95", "mm[Hg]", "2026-03-02T07:30:00Z", "Diastolic 1")}
       ${measured("s2", SYSTOLIC, "132", "mm[Hg]", "2026-03-02T08:00:00", "Systolic 2")}
       ${measured("d2", DIASTOLIC, "84", "mm[Hg]", "2026-03-02T08:00:00Z", "Diastolic 2")}
       ${panel("vitals", ["s1", "d1", "s2", "d2"])}`,
    );
    assert.deepEqual(
      named(store)
        .filter(({ pairedDiastolic }) => pairedDiastolic !== undefined)
        .map(({ record, pairedDiastolic }) => [record, pairedDiastolic]),
      [["urn:x:s1", "urn:x:d1"]],
    );
  });

  // Where a panel names more than one of either, two times pair only when they have the same datatype and are equal (C6d).
  const timed = (name: string, code: string, time: string, type: string) =>
    observation(
      name,
      `cascade:testName "${name}" ; cascade:testCode ${code} ; cascade:resultClinicallyRelevantTime "${time}"^^xsd:${type}`,
    );
  const pairsOfTwo = async (
    first: readonly [string, string],
    second: readonly [string, string],
    type: readonly [string, string],
  ) => {
    const store = await podOf(
      `${timed("s1", SYSTOLIC, first[0], type[0])}
       ${timed("d1", DIASTOLIC, first[1], type[1])}
       ${timed("s2", SYSTOLIC, second[0], type[0])}
       ${timed("d2", DIASTOLIC, second[1], type[1])}
       ${panel("vitals", ["s1", "d1", "s2", "d2"])}`,
    );
    return named(store)
      .filter(({ pairedDiastolic }) => pairedDiastolic !== undefined)
      .map(({ record, pairedDiastolic }) => [record, pairedDiastolic]);
  };

  it("pairs readings timed by the same date, month or year, each with the diastolic of its own", async () => {
    const own = [
      ["urn:x:s1", "urn:x:d1"],
      ["urn:x:s2", "urn:x:d2"],
    ];
    for (const [type, one, two] of [
      ["date", "2026-03-01", "2026-03-02"],
      ["gYearMonth", "2026-03", "2026-04"],
      ["gYear", "2025", "2026"],
    ] as const)
      assert.deepEqual(
        await pairsOfTwo([one, one], [two, two], [type, type]),
        own,
        type,
      );
  });

  it("pairs a panel's only systolic and diastolic whatever their times, or with none", async () => {
    for (const [first, second] of [
      [
        ["2026-03-02T07:30:00Z", "dateTime"],
        ["2026-03-02T07:45:00Z", "dateTime"],
      ],
      [
        ["2026-03-02", "date"],
        ["2026-03-02T07:30:00Z", "dateTime"],
      ],
      [["2026-03-02T07:30:00Z", "dateTime"], undefined],
      [undefined, undefined],
    ] as const) {
      const reading = (
        name: string,
        code: string,
        time: readonly [string, string] | undefined,
      ) =>
        time === undefined
          ? observation(
              name,
              `cascade:testName "${name}" ; cascade:testCode ${code}`,
            )
          : timed(name, code, time[0], time[1]);
      const store = await podOf(
        `${reading("s1", SYSTOLIC, first)}
         ${reading("d1", DIASTOLIC, second)}
         ${panel("vitals", ["s1", "d1"])}`,
      );
      assert.equal(
        named(store).filter(({ pairedDiastolic }) => pairedDiastolic).length,
        1,
        `${first?.[0]} and ${second?.[0]}`,
      );
    }
  });

  it("never pairs a date with a date-time", async () => {
    assert.deepEqual(
      await pairsOfTwo(
        ["2026-03-01", "2026-03-01T00:00:00"],
        ["2026-03-02", "2026-03-02T00:00:00"],
        ["date", "dateTime"],
      ),
      [],
    );
  });

  it("pairs nothing in a panel with a systolic and no diastolic, and nothing for a member in no panel", async () => {
    const store = await podOf(`${members()}\n${panel("vitals", ["sys"])}`);
    assert.deepEqual(
      named(store).filter(
        ({ pairedDiastolic }) => pairedDiastolic !== undefined,
      ),
      [],
    );
  });

  it("lists no members of an observation that names none", async () => {
    const store = await podOf(
      measured("weight", `<${LOINC}29463-7>`, "70", "kg"),
    );
    assert.equal(memberOf(entryOf(store, "weight"))["members"], undefined);
  });

  it("runs as many statements for a page of nine panels as for a page of one", async () => {
    const pod = (panels: number) =>
      podOf(
        Array.from(
          { length: panels },
          (_, at) =>
            `${measured(`s${at}`, SYSTOLIC, "148", "mm[Hg]", "2026-03-02T07:30:00Z", `Systolic ${at}`)}
             ${measured(`d${at}`, DIASTOLIC, "92", "mm[Hg]", "2026-03-02T07:30:00Z", `Diastolic ${at}`)}
             ${panel(`p${at}`, [`s${at}`, `d${at}`], "cascade:Observation", `Panel ${at}`)}`,
        ).join("\n"),
      );
    const run = async (panels: number) =>
      statementsRun(await pod(panels), (db) =>
        new EntryCalls(db).entries({
          kind: "observation",
          include: ["members"],
          limit: panels * 3,
        }),
      );
    assert.equal(await run(9), await run(1));
  });
});
