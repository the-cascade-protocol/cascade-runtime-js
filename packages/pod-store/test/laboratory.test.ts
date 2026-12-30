import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Facts, type PodStore } from "../src/index.js";
import { EntryCalls, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { takeTables } from "../src/tables.js";
import { EntryRows } from "../src/entry-rows.js";
import { loadTurtle, PREFIXES, workOutAll } from "./derived.js";
import { parsed } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { statementsOfCall } from "./statements-run.js";

// Whether a result is a laboratory's (the vocabulary's rule C11): its source's word, else the class the pod's table gives
// its code, else unknown; and what the lists, the counts and the trends hold by it.
//
// This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. and the
// Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at
// http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc.

const LOINC = "http://loinc.org/rdf/";
/** Class 1, a laboratory's; class 2, clinical; class 4, a survey's. */
const CREATININE = `cascade:testCode <${LOINC}2160-0>`;
const SYSTOLIC = `cascade:testCode <${LOINC}8480-6>`;
const DRINKS = `cascade:testCode <${LOINC}72109-2>`;

const V1 = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f1";
const V2 = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f2";
/** The first version of the table lacks the survey's code, and the second has it. */
const ROWS: Readonly<Record<string, string>> = {
  [V1]: `<${LOINC}2160-0> cascade:codeClass "1" . <${LOINC}8480-6> cascade:codeClass "2" .`,
  [V2]: `<${LOINC}2160-0> cascade:codeClass "1" . <${LOINC}8480-6> cascade:codeClass "2" .
         <${LOINC}72109-2> cascade:codeClass "4" .`,
};

const classes = async (
  current: string,
): Promise<Parameters<typeof takeTables>[1]> => ({
  index: await parsed(
    `${PREFIXES}:classes a cascade:ReferenceSeries ; cascade:tableKind cascade:CodeClasses ; cascade:defaultTableVersion <${current}> .
     <${V1}> a prov:Entity ; prov:specializationOf :classes .
     <${V2}> a prov:Entity ; prov:specializationOf :classes ; prov:wasRevisionOf <${V1}> .`,
    "references.ttl",
  ),
  rows: (version) => parsed(PREFIXES + ROWS[version], "rows.ttl"),
});

const HL7 = "http://terminology.hl7.org/CodeSystem/observation-category";
const category = (code: string, system = HL7) =>
  `cascade:observationCategory "${code}"^^<${system}>`;

const result = (name: string, says: string, kind = "Observation") =>
  `:${name} a cascade:${kind} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:resultValueText "1.1" ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const same = (name: string, ...of: string[]) =>
  `:${name} a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${of.map((one) => `:${one}`).join(" , ")} ;
     prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`;

async function podOf(turtle: string): Promise<PodStore> {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "results.ttl",
    `:subject a cascade:Subject . :person a prov:Person . ${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

type Item = {
  readonly name: string;
  readonly laboratory: { readonly answer: string; readonly table?: string };
  readonly negative?: true;
  readonly members: readonly {
    readonly name: string;
    readonly laboratory: { readonly answer: string };
  }[];
};

const listed = (
  store: PodStore,
  asked: Parameters<EntryCalls["entries"]>[0],
): Item[] =>
  new EntryCalls(store.db, meanings).entries({
    sort: "name",
    limit: 500,
    include: ["members"],
    ...asked,
  }).items as unknown as Item[];

const names = (...asked: Parameters<typeof listed>) =>
  listed(...asked).map(({ name }) => name);

/** Each entry's answer, and the version of the table that gave it. */
const answers = (store: PodStore) =>
  Object.fromEntries(
    listed(store, { kind: ["lab-result", "observation"] }).map(
      ({ name, laboratory: { answer, table } }) => [
        name,
        table === undefined ? answer : `${answer} ${table}`,
      ],
    ),
  );

const RESULTS = `
  ${result("sodium", 'cascade:testCodeInOtherSystem "NA"^^<urn:oid:1.2.3>', "LaboratoryTestResult")}
  ${result("labByCategory", category("laboratory"))}
  ${result("labBySection", `${category("LAB", "http://terminology.hl7.org/CodeSystem/v2-0074")} , "exam"^^<${HL7}>`)}
  ${result("creatinine", CREATININE)}
  ${result("ownCategory", `${category("CHEM", "urn:oid:1.2.3")} ; ${CREATININE}`)}
  ${result("systolic", SYSTOLIC)}
  ${result("vitalSign", `${category("vital-signs")} ; ${CREATININE}`)}
  ${result("drinks", DRINKS)}
  ${result("uncoded", 'cascade:testCodeInOtherSystem "K"^^<urn:oid:1.2.3>')}
  ${result("both", CREATININE, "LaboratoryTestResult")} ${result("bothUnsaid", 'cascade:testCodeInOtherSystem "CR"^^<urn:oid:1.2.3>')}
  ${same("joined", "both", "bothUnsaid")}`;

describe("a result says how it is known to be a laboratory's (C11)", () => {
  let store: PodStore;
  let calls: EntryCalls;
  before(async () => {
    store = await podOf(RESULTS);
    calls = new EntryCalls(store.db, meanings);
  });

  it("without a table, by its source's word alone: unknown is never no", () => {
    assert.deepEqual(answers(store), {
      both: "stated",
      creatinine: "unknown",
      drinks: "unknown",
      labByCategory: "stated",
      labBySection: "stated",
      ownCategory: "unknown",
      sodium: "stated",
      systolic: "unknown",
      uncoded: "unknown",
      vitalSign: "no",
    });
  });

  it("with one, by the class of its code where its source gave no category of HL7's, naming the table", async () => {
    await takeTables(store, await classes(V1));
    assert.deepEqual(answers(store), {
      both: "stated",
      creatinine: `by-table ${V1}`,
      drinks: "unknown",
      labByCategory: "stated",
      labBySection: "stated",
      ownCategory: `by-table ${V1}`,
      sodium: "stated",
      systolic: `no ${V1}`,
      uncoded: "unknown",
      vitalSign: "no",
    });
  });

  it("lists an unknown one as a lab result and as an observation, once in a list of both, and every other in one", () => {
    const labs = names(store, { kind: "lab-result" });
    const observations = names(store, { kind: "observation" });
    assert.deepEqual(labs, [
      "both",
      "creatinine",
      "drinks",
      "labByCategory",
      "labBySection",
      "ownCategory",
      "sodium",
      "uncoded",
    ]);
    assert.deepEqual(observations, [
      "drinks",
      "systolic",
      "uncoded",
      "vitalSign",
    ]);
    const every = names(store, { kind: ["lab-result", "observation"] });
    assert.deepEqual(every, [...new Set([...labs, ...observations])].sort());
  });

  it("counts the entries each list holds, in one statement, and the records of each kind's own class", () => {
    assert.deepEqual(calls.counts(), [
      { kind: "lab-result", records: 2, current: 2, entries: 8 },
      { kind: "observation", records: 9, current: 9, entries: 4 },
    ]);
    // Narrowed, the records are those of the entries counted, of both classes.
    assert.deepEqual(calls.counts({ kind: "lab-result", q: "both" }), [
      { kind: "lab-result", records: 2, current: 2, entries: 1 },
    ]);
    assert.deepEqual(
      calls
        .counts({ by: ["class"] })
        .map(({ kind, entries }) => [kind, entries]),
      [
        ["lab-result", 8],
        ["observation", 2],
        ["observation", 2],
      ],
    );
    assert.equal(
      statementsOfCall(store, (counting) => counting.counts()),
      1,
    );
  });

  it("keeps each member's own answer in an entry that takes the first of them", () => {
    const [entry] = listed(store, { kind: "lab-result", q: "both" });
    assert.deepEqual(
      Object.fromEntries(
        (entry?.members ?? []).map(({ name, laboratory }) => [
          name,
          laboratory.answer,
        ]),
      ),
      { both: "stated", bothUnsaid: "unknown" },
    );
  });

  it("trends every entry of the lab results list, once", () => {
    assert.deepEqual(
      new Facts(store.db)
        .labResults()
        .map(({ test }) => test)
        .sort(),
      names(store, { kind: "lab-result" }),
    );
  });

  it("answers from the version the pod's table is at now, writing no record", async () => {
    const statements = () =>
      store.db
        .prepare(
          "SELECT count(*) AS n FROM other WHERE file IN (SELECT id FROM file WHERE path = 'results.ttl')",
        )
        .get()?.["n"];
    const held = statements();
    await takeTables(store, await classes(V2));
    const now = answers(store);
    assert.equal(now["creatinine"], `by-table ${V2}`);
    assert.equal(now["drinks"], `no ${V2}`);
    assert.ok(!names(store, { kind: "lab-result" }).includes("drinks"));
    assert.equal(statements(), held);
  });
});

/** Every statement of the vocabulary's cascade:NegativeStatements a version of any kind, or an observation, states. */
const NEGATIVES = meanings.negatives.flatMap(
  ({ property, value, classes: kinds }) =>
    kinds?.some((kind) => kind.endsWith("#Observation")) === false
      ? []
      : [{ property, value }],
);

describe("a result that says no is in no count and no trend of the list it joins, and is listed only by its name", () => {
  for (const { property, value } of NEGATIVES)
    it(`${property} ${value ?? "of any value"}`, async () => {
      const says = `<${property}> ${
        value === undefined
          ? "<http://snomed.info/id/716186003>"
          : value === "true"
            ? value
            : `"${value}"`
      }`;
      const store = await podOf(
        `${result("creatinine", `${CREATININE} ; cascade:workflowStatus "final"`)}
         ${result("said no", `${CREATININE} ; ${says}`).replaceAll(":said no", ":saidNo")}`,
      );
      await takeTables(store, await classes(V1));
      const calls = new EntryCalls(store.db, meanings);
      for (const asked of [{}, { q: "said" }, { by: ["class"] as const }])
        assert.equal(
          calls
            .counts({ kind: "lab-result", ...asked })
            .reduce((all, { entries }) => all + entries, 0),
          "q" in asked ? 0 : 1,
        );
      assert.deepEqual(
        new Facts(store.db).labResults().map(({ test }) => test),
        ["creatinine"],
      );
      assert.deepEqual(
        listed(store, { kind: "lab-result", q: "said" }).map(
          ({ name, negative }) => [name, negative],
        ),
        // One entered in error is in no entry: the pod's list of what is left out names it.
        value === "entered-in-error" ? [] : [["said no", true]],
      );
      assert.deepEqual(
        names(store, { kind: "lab-result", notStatus: ["preliminary"] }),
        ["creatinine"],
      );
    });
});
