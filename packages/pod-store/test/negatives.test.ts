import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";

const record = (name: string, cls: string, said: string, at = "2026-01-01") =>
  `:${name} a cascade:${cls} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${said} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     prov:wasDerivedFrom :summary ; cascade:observedAsOf "${at}T00:00:00Z"^^xsd:dateTime .`;

const SULFA = "<https://ns.cascadeprotocol.org/codes/rxnorm/10180>";
const allergy = (name: string, said: string) =>
  record(name, "AllergyOrIntolerance", said);
const condition = (name: string, said: string) =>
  record(
    `c${name.replaceAll(" ", "")}`,
    "ProblemOrDiagnosis",
    `cascade:conditionName "${name}" ; ${said}`,
  );
const shot = (name: string, said: string) =>
  record(
    name.replaceAll(" ", ""),
    "Vaccination",
    `cascade:vaccineName "${name}" ; ${said}`,
  );
const medication = (name: string, said: string) =>
  record(
    name,
    "PrescribedOrReportedMedication",
    `cascade:drugName "${name}" ; cascade:prescribedOrReported "reportedUse" ; ${said}`,
  );

let store: PodStore;
let calls: EntryCalls;

before(async () => {
  store = newPodStore();
  // What says no is the vocabulary's scheme, kept in the store; no status code is written in the runtime.
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "negatives.ttl",
    `:subject a cascade:Subject . :summary a prov:Entity . :person a prov:Person .
     ${allergy("peanut", `cascade:allergenName "Peanut" ; cascade:allergenCode ${SULFA} ; cascade:verificationStatus "confirmed" ; cascade:allergyCriticality "low"`)}
     ${allergy("peanutRefuted", `cascade:allergenName "Peanut, ruled out" ; cascade:allergenCode ${SULFA} ; cascade:verificationStatus "refuted" ; cascade:allergyCriticality "high"`)}
     ${allergy("latex", `cascade:allergenName "Latex" ; cascade:clinicalStatus "active"`)}
     ${allergy("noKnown", 'cascade:noneKnownCode <http://snomed.info/id/716186003> ; cascade:clinicalStatus "active"')}
     ${allergy("noKnownRefuted", 'cascade:noneKnownCode <http://snomed.info/id/716186003> ; cascade:verificationStatus "refuted"')}
     ${allergy("byName", 'cascade:allergenName "NKDA"')}
     ${condition("Asthma", 'cascade:clinicalStatus "active"')}
     ${condition("Gout", 'cascade:verificationStatus "refuted"')}
     ${record("noProblemActive", "ProblemOrDiagnosis", 'cascade:noneKnownCode <http://snomed.info/id/64572001> ; cascade:clinicalStatus "active"')}
     ${record("noProblemUnstated", "ProblemOrDiagnosis", "cascade:noneKnownCode <http://snomed.info/id/64572001>")}
     ${shot("Fluzone", 'cascade:workflowStatus "completed"')}
     ${shot("Fluzone not given", 'cascade:workflowStatus "not-done"')}
     ${shot("Shingrix", "cascade:planned true")}
     ${medication("Ibuprofen", 'cascade:workflowStatus "active"')}
     ${medication("Aspirin", 'cascade:workflowStatus "active" ; cascade:medicationRequestIntent "proposal"')}
     ${medication("Warfarin", 'cascade:workflowStatus "active" ; cascade:doNotPerform true')}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :peanut , :peanutRefuted ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  calls = new EntryCalls(store.db, meanings);
});

const names = (asked: Parameters<EntryCalls["entries"]>[0]): string[] =>
  (
    calls.entries({ sort: "name", limit: 500, ...asked }).items as unknown as {
      name: string | null;
    }[]
  ).map(({ name }) => name ?? "(none)");

const counted = (kind: string, asked: object = {}): number =>
  calls.counts({ kind, ...asked }).reduce((all, one) => all + one.entries, 0);

describe("a record that says no is kept with its status and never counted as what the person has, takes or was given", () => {
  it("the scheme the store keeps is the vocabulary's: statuses, a boolean and a property of any value", () => {
    assert.deepEqual(
      store.db
        .prepare("SELECT property, value FROM negative_statement")
        .all()
        .map((row) => `${String(row["property"])} ${String(row["value"])}`)
        .sort(),
      [
        "cascade:doNotPerform true",
        "cascade:noneKnownCode ",
        "cascade:planned true",
        "cascade:verificationStatus entered-in-error",
        "cascade:verificationStatus refuted",
        "cascade:workflowStatus entered-in-error",
        "cascade:workflowStatus not-done",
        "cascade:workflowStatus not-taken",
      ],
    );
  });

  it("counts leaves out the refuted allergy, the none-known statements, the not-done and planned vaccinations, a do-not-perform medication and a proposal", () => {
    // Peanut (joined by a person's Same to the refuted one, which is not the entry's severity or status) and Latex; the
    // allergy that says none known by its name alone says no, so is not counted.
    assert.equal(counted("allergy"), 2);
    assert.equal(counted("immunization"), 1);
    assert.equal(counted("medication"), 1);
    assert.equal(counted("medication", { status: "active" }), 1);
  });

  it("an entry joined by a person's Same takes no criticality or status from the member that says no", () => {
    const peanut = calls.entries({
      kind: "allergy",
      q: "peanut",
      limit: 5,
      fields: ["criticality", "status"],
    }).items as unknown as {
      criticality: string | null;
      status: string | null;
    }[];
    assert.equal(peanut.length, 1);
    assert.equal(peanut[0]?.criticality, "low");
    assert.notEqual(peanut[0]?.status, "refuted");
  });

  it("a negative stays reachable: by its own status, by noneKnown, and a list with no status lists every entry", () => {
    assert.deepEqual(names({ kind: "immunization", status: "not-done" }), [
      "Fluzone not given",
    ]);
    assert.deepEqual(
      names({ kind: "immunization", status: ["completed", "not-done"] }),
      ["Fluzone", "Fluzone not given"],
    );
    assert.deepEqual(names({ kind: "immunization", status: "completed" }), [
      "Fluzone",
    ]);
    assert.deepEqual(names({ kind: "immunization", status: "all" }), [
      "Fluzone",
      "Fluzone not given",
      "Shingrix",
    ]);
    assert.equal(counted("immunization", { status: "not-done" }), 1);
    assert.deepEqual(names({ kind: "allergy" }).sort(), [
      "(none)",
      "(none)",
      "Latex",
      "NKDA",
      "Peanut",
    ]);
  });

  it("noneKnown is true for a version that states the term and no name, and for none that is otherwise negative", () => {
    assert.deepEqual(names({ kind: "allergy", noneKnown: true }).sort(), [
      "(none)",
      "NKDA",
    ]);
    assert.deepEqual(names({ kind: "allergy", noneKnown: false }), [
      "(none)",
      "Latex",
      "Peanut",
    ]);
    assert.equal(counted("allergy", { noneKnown: true }), 2);
    assert.deepEqual(
      calls
        .counts({ kind: "allergy", by: ["noneKnown"] })
        .map(({ noneKnown, entries }) => `${String(noneKnown)} ${entries}`)
        .sort(),
      ["false 2", "true 2"],
    );
  });
});

describe("a split keeps a negative only in the bucket whose own value names it", () => {
  it("by conditionStatus agrees with entries under each group: a none-known condition is in none, a refuted one is in refuted", () => {
    const split = calls
      .counts({ kind: "condition", entered: false, by: ["conditionStatus"] })
      .map(({ conditionStatus, entries }) => `${conditionStatus} ${entries}`)
      .sort();
    assert.deepEqual(split, ["current 1", "refuted 1"]);
    assert.deepEqual(names({ kind: "condition", conditionStatus: "current" }), [
      "Asthma",
    ]);
    assert.deepEqual(names({ kind: "condition", conditionStatus: "refuted" }), [
      "Gout",
    ]);
    assert.deepEqual(
      names({ kind: "condition", conditionStatus: "unstated" }),
      [],
    );
  });

  it("by noneKnown with no status filter counts no refuted allergy under false", () => {
    assert.deepEqual(
      calls
        .counts({ kind: "allergy", by: ["noneKnown"] })
        .map(({ noneKnown, entries }) => `${String(noneKnown)} ${entries}`)
        .sort(),
      ["false 2", "true 2"],
    );
  });

  it("an allergy named by none known with no term is negative, so counted nowhere as one the person has", () => {
    assert.equal(counted("allergy"), 2);
    const byName = calls.entries({ kind: "allergy", q: "NKDA", limit: 5 })
      .items as unknown as { negative: boolean }[];
    assert.equal(byName[0]?.negative, true);
  });

  it("each entry says whether it is negative, additively", () => {
    const rows = calls.entries({ kind: "allergy", sort: "name", limit: 50 })
      .items as unknown as { name: string | null; negative?: true }[];
    assert.ok(rows.length > 0);
    for (const row of rows)
      assert.equal(
        row.negative,
        row.name === null || row.name === "NKDA" ? true : undefined,
        String(row.name),
      );
    const peanut = rows.find((row) => row.name === "Peanut");
    assert.ok(peanut !== undefined && !("negative" in peanut));
  });
});
