import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BloodPressure } from "../src/blood-pressure.js";
import { Facts, type PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { entryOf, loadTurtle, reads, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";

// Each read that skips a negative, one test for each statement of cascade:NegativeStatements its kind can state.

const NONE_KNOWN = "cascade:noneKnownCode <http://snomed.info/id/716186003>";
const ENTERED_IN_ERROR = 'cascade:workflowStatus "entered-in-error"';

/** An allergy's and a condition's. */
const ASSERTED: Readonly<Record<string, string>> = {
  "verification refuted": 'cascade:verificationStatus "refuted"',
  "verification entered-in-error":
    'cascade:verificationStatus "entered-in-error"',
  "stated absent": "cascade:statedAbsent true",
  "none known": NONE_KNOWN,
};
const MEDICATION: Readonly<Record<string, string>> = {
  "entered-in-error": ENTERED_IN_ERROR,
  "not-done": 'cascade:workflowStatus "not-done"',
  "not-taken": 'cascade:workflowStatus "not-taken"',
  cancelled: 'cascade:workflowStatus "cancelled"',
  "do not perform": "cascade:doNotPerform true",
};
/** A lab result's and an observation's. */
const RESULT: Readonly<Record<string, string>> = {
  "stated absent": "cascade:statedAbsent true",
  cancelled: 'cascade:workflowStatus "cancelled"',
  "entered-in-error": ENTERED_IN_ERROR,
};

const record = (name: string, cls: string, says: string) =>
  `:${name} a cascade:${cls} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     prov:wasDerivedFrom :summary ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

async function stored(turtle: string): Promise<PodStore> {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "skip.ttl",
    `:subject a cascade:Subject . :summary a prov:Entity . :person a prov:Person .
     ${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

const reviewed = (store: PodStore, kind: string): string[][] =>
  reads(store)
    .review()
    .filter((item) => item.kind === kind)
    .map(({ names }) => names.map(({ iri }) => iri).sort());

/** Two allergies a person says are the same: a positive one, mild and of low criticality, and one that says `no`. */
const allergies = (no: string) =>
  stored(
    `${record("yes", "AllergyOrIntolerance", 'cascade:allergenName "Peanut" ; cascade:allergyCriticality "low" ; cascade:severityStatedForAllergy "mild"')}
     ${record("no", "AllergyOrIntolerance", `cascade:allergenName "Peanut" ; cascade:allergyCriticality "high" ; cascade:severityStatedForAllergy "severe" ; ${no}`)}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :yes , :no ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );

describe("an allergy's negative member gives the entry no criticality or severity, and nothing to disagree with", () => {
  for (const [value, says] of Object.entries(ASSERTED))
    it(value, async () => {
      const store = await allergies(says);
      const row = new EntryRows(store.db).row(
        entryOf(store, "urn:x:yes") ?? "",
      );
      assert.equal(row?.criticality, "low");
      assert.equal(row?.severity, "mild");
      assert.deepEqual(reviewed(store, "criticality-disagrees"), []);
      assert.deepEqual(reviewed(store, "severity-disagrees"), []);
    });

  it("while two positive members that differ are listed", async () => {
    const store = await allergies('cascade:clinicalStatus "active"');
    assert.equal(reviewed(store, "criticality-disagrees").length, 1);
    assert.equal(reviewed(store, "severity-disagrees").length, 1);
  });
});

/** Two conditions of one code with no onset, in two entries: the dates cannot tell whether they are one. */
const conditions = (one: string, other: string) =>
  stored(
    [
      ["one", one],
      ["other", other],
    ]
      .map(([name, says]) =>
        record(
          name!,
          "ProblemOrDiagnosis",
          `cascade:conditionName "Asthma" ; cascade:conditionCode <http://snomed.info/id/195967001> ; ${says}`,
        ),
      )
      .join("\n"),
  );
const PLAIN = 'cascade:clinicalStatus "active"';

describe("two conditions whose dates cannot tell are not asked about when one is negative and the other is not", () => {
  for (const [value, says] of Object.entries(ASSERTED))
    it(value, async () => {
      assert.deepEqual(
        reviewed(await conditions(PLAIN, says), "dates-cannot-tell"),
        [],
      );
    });

  it("while two positive ones, and two negative ones, are asked about", async () => {
    for (const says of [PLAIN, 'cascade:verificationStatus "refuted"'])
      assert.equal(
        reviewed(await conditions(says, says), "dates-cannot-tell").length,
        1,
      );
  });
});

/** Two medications of one RxNorm code in two entries. */
const medications = (one: string, other: string) =>
  stored(
    [
      ["one", one],
      ["other", other],
    ]
      .map(([name, says]) =>
        record(
          name!,
          "PrescribedOrReportedMedication",
          `cascade:drugName "${name}" ; cascade:rxNormCode <https://ns.cascadeprotocol.org/codes/rxnorm/197361> ; cascade:prescribedOrReported "reportedUse" ; ${says}`,
        ),
      )
      .join("\n"),
  );
const TAKEN = 'cascade:workflowStatus "active"';

describe("two medications are not offered as one when one is negative and the other is not", () => {
  for (const [value, says] of Object.entries(MEDICATION))
    it(value, async () => {
      assert.deepEqual(
        reviewed(await medications(TAKEN, says), "possibly-same-medication"),
        [],
      );
    });

  it("while two positive ones, and two negative ones, are offered", async () => {
    for (const says of [TAKEN, 'cascade:workflowStatus "not-taken"'])
      assert.equal(
        reviewed(await medications(says, says), "possibly-same-medication")
          .length,
        1,
      );
  });
});

const SYSTOLIC = "cascade:testCode <http://loinc.org/rdf/8480-6>";
const DIASTOLIC = "cascade:testCode <http://loinc.org/rdf/8462-4>";

/**
 * A blood pressure as an observation's two components, and one as a panel of two observations, `no` said by the
 * observation, the panel or the panel's systolic member.
 */
async function pairs(
  no: string,
  saidBy: "observation" | "panel" | "member",
): Promise<number> {
  const says = (by: string) => (by === saidBy ? ` ; ${no}` : "");
  const store = await stored(
    `${
      saidBy === "observation"
        ? `${record("bp", "Observation", `cascade:testName "Blood pressure" ; cascade:component :s , :d${says("observation")}`)}
           :s ${SYSTOLIC} . :d ${DIASTOLIC} .`
        : `${record("panel", "Observation", `cascade:testName "Blood pressure" ; <http://purl.obolibrary.org/obo/RO_0002351> :sys , :dia${says("panel")}`)}
           ${record("sys", "Observation", `cascade:testName "Systolic" ; ${SYSTOLIC}${says("member")}`)}
           ${record("dia", "Observation", `cascade:testName "Diastolic" ; ${DIASTOLIC}`)}`
    }`,
  );
  return new BloodPressure(store.db).all().length;
}

describe("a negative observation gives no blood pressure pair: its own components', a panel's or a panel member's", () => {
  for (const [value, says] of Object.entries(RESULT))
    it(value, async () => {
      for (const saidBy of ["observation", "panel", "member"] as const)
        assert.equal(await pairs(says, saidBy), 0, saidBy);
    });

  it("while a final one gives one of each", async () => {
    for (const saidBy of ["observation", "panel", "member"] as const)
      assert.equal(
        await pairs('cascade:workflowStatus "final"', saidBy),
        1,
        saidBy,
      );
  });
});

it("an observation entered in error is left out of the entries, as excluded-at-source.rq lists its kind", async () => {
  const store = await stored(
    record(
      "wrong",
      "Observation",
      `cascade:testName "Weight" ; ${ENTERED_IN_ERROR}`,
    ),
  );
  assert.equal(entryOf(store, "urn:x:wrong"), undefined);
});

/** A record the fact reads give a row of. */
const lab = (name: string, says: string) =>
  record(
    name,
    "LaboratoryTestResult",
    `cascade:testName "Glucose" ; cascade:resultValueText "400" ; ${says}`,
  );
const medication = (name: string, says: string) =>
  record(
    name,
    "PrescribedOrReportedMedication",
    `cascade:drugName "${name}" ; cascade:prescribedOrReported "reportedUse" ; ${says}`,
  );
const variant = (name: string, says: string) =>
  record(
    name,
    "GeneticVariantFinding",
    `cascade:geneSymbol "MLH1" ; cascade:clinvarVariationId "17096" ; ${says}`,
  );
const interpretation = (name: string, says: string) =>
  record(
    name,
    "VariantInterpretation",
    `cascade:subjectVariant :held ; cascade:acmgClassification cascade:AcmgPathogenic ; ${says}`,
  );

const FINAL = 'cascade:workflowStatus "final"';

/** The fact reads of a pod holding one record that says no, by `says`, beside one that does not. */
async function facts(
  of: (name: string, says: string) => string,
  says: string,
  plain: string,
  beside = "",
) {
  const store = await stored(
    `${of("yes", plain)}\n${of("no", says)}\n${beside}`,
  );
  return {
    facts: new Facts(store.db),
    yes: entryOf(store, "urn:x:yes") ?? "",
    no: entryOf(store, "urn:x:no") ?? "",
  };
}

const full = (name: string) => `urn:cascade:entry:${name.split(":").pop()}`;

describe("labResults gives no lab result that says no", () => {
  for (const [value, says] of Object.entries(RESULT))
    it(value, async () => {
      const read = await facts(lab, says, FINAL);
      assert.deepEqual(
        read.facts.labResults().map(({ entry }) => entry),
        [full(read.yes)],
      );
    });
});

describe("medicationHistory gives no medication that says no, and historyOf still reads it", () => {
  for (const [value, says] of Object.entries(MEDICATION))
    it(value, async () => {
      const read = await facts(medication, says, TAKEN);
      assert.deepEqual(
        read.facts.medicationHistory().map(({ entry }) => entry),
        [full(read.yes)],
      );
      assert.equal(read.facts.historyOf([full(read.no)]).size, 1);
    });

  // "nullified" is in error (L1) and no negative statement (M26); the record passed over does not make its entry a yes.
  it("one that says no beside one in error, in the exact code or another word", async () => {
    for (const word of ["entered-in-error", "nullified"]) {
      const store = await stored(
        `${medication("no", MEDICATION["do not perform"]!)}
         ${medication("wrong", `cascade:workflowStatus "${word}"`)}
         :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :no , :wrong ;
           prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
      );
      assert.deepEqual(new Facts(store.db).medicationHistory(), [], word);
    }
  });
});

describe("variants gives no variant that says no", () => {
  for (const [value, says] of Object.entries(RESULT))
    it(value, async () => {
      const read = await facts(variant, says, FINAL);
      assert.deepEqual(
        [...new Set(read.facts.variants().map((row) => row.variant))],
        [full(read.yes)],
      );
    });
});

describe("variantReports gives no interpretation that says no", () => {
  for (const [value, says] of Object.entries(RESULT))
    it(value, async () => {
      const read = await facts(
        interpretation,
        says,
        FINAL,
        variant("held", FINAL),
      );
      assert.deepEqual(
        read.facts.variantReports().map(({ report }) => report),
        [full(read.yes)],
      );
    });
});

describe("notStatus alone keeps no negative, named or not; status and conditionStatus ask for one", () => {
  const RETRACTED = ["ruled out", "refuted", "entered-in-error"];
  const conditions = (name: string, says: string) =>
    record(
      name,
      "ProblemOrDiagnosis",
      `cascade:conditionName "${name}" ; ${says}`,
    );
  const held = () =>
    stored(
      `${conditions("asthma", PLAIN)}
       ${conditions("lupus", "cascade:statedAbsent true")}
       ${record("dispense", "MedicationDispense", 'cascade:workflowStatus "cancelled"')}`,
    );

  it("in counts and entries", async () => {
    const calls = new EntryCalls((await held()).db, meanings);
    const counted = (kind: string) =>
      calls.counts({ kind, notStatus: RETRACTED }).map((row) => row.entries);
    assert.deepEqual(counted("condition"), [1]);
    assert.deepEqual(counted("dispense"), [0]);
    assert.deepEqual(
      calls
        .entries({ kind: "condition", notStatus: RETRACTED })
        .items.map(({ name }) => name),
      ["asthma"],
    );
    assert.deepEqual(
      calls
        .entries({
          kind: "condition",
          status: "stated-absent",
          notStatus: RETRACTED,
        })
        .items.map(({ name }) => name),
      ["lupus"],
    );
  });
});

describe("a report and its results that say no say so beside their values, whatever fields are asked", () => {
  const LINK = "<http://purl.obolibrary.org/obo/RO_0002351>";
  const report = (says: string) =>
    record(
      "report",
      "DiagnosticReport",
      `cascade:reportName "Metabolic panel" ; ${LINK} :result ; ${says}`,
    );

  it("include: results gives a stated-absent result negative: true and its status", async () => {
    const calls = new EntryCalls(
      (
        await stored(
          `${report(FINAL)}\n${lab("result", "cascade:statedAbsent true")}`,
        )
      ).db,
      meanings,
    );
    for (const include of [
      ["results"],
      [{ name: "results", fields: ["value"] }],
    ] as const) {
      const [item] = calls.entries({ kind: "report", include }).items;
      const [result] = item!.results as unknown as Record<string, unknown>[];
      assert.deepEqual(
        [result?.["value"], result?.["negative"], result?.["status"]],
        ["400", true, "stated-absent"],
      );
    }
  });

  it("include: report gives a cancelled report negative: true and its status", async () => {
    const calls = new EntryCalls(
      (
        await stored(
          `${report('cascade:workflowStatus "cancelled"')}\n${lab("result", FINAL)}`,
        )
      ).db,
      meanings,
    );
    const [item] = calls.entries({
      kind: "lab-result",
      include: ["report"],
    }).items;
    const shown = item!.report as unknown as Record<string, unknown>;
    assert.deepEqual([shown["negative"], shown["status"]], [true, "cancelled"]);
  });
});

describe("a number a record says was not observed is no value of the entry, though that record leads, beside one that waits (C6g)", () => {
  it("stated absent", async () => {
    const store = await stored(
      `${record("no", "LaboratoryTestResult", 'cascade:testName "Potassium" ; cascade:resultValueKind cascade:TextResultValue ; cascade:resultValueText "7.1" ; cascade:statedAbsent true')}
       ${record("waiting", "LaboratoryTestResult", 'cascade:testName "Potassium" ; cascade:workflowStatus "registered"')}
       :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :no , :waiting ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
    );
    const [lab] = new Facts(store.db).labResults();
    assert.equal(lab?.lead, "urn:x:no");
    assert.equal(lab.value, undefined);
    assert.equal(lab.status, "registered");
  });
});
