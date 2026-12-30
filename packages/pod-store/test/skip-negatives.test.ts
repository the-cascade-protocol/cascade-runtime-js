import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BloodPressure } from "../src/blood-pressure.js";
import type { PodStore } from "../src/index.js";
import { EntryRows, newPodStore } from "../src/node.js";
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
