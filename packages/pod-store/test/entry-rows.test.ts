import assert from "node:assert/strict";
import { test } from "node:test";
import { type EntryRow, EntryRows, newPodStore } from "../src/node.js";
import { entryOf, fixtureStore, loadTurtle, workOutAll } from "./derived.js";

// Each fact of an entry's row on the vocabulary's fixture made for it; the values are those its expected rows give.

/** The row of the entry each record of the fixture is in. */
async function rowOf(
  fixture: string,
): Promise<(record: string) => EntryRow | undefined> {
  const store = await fixtureStore(fixture);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return (record) => rows.row(entryOf(store, record) ?? "");
}

test("an allergy entry shows the highest criticality its members state", async () => {
  const row = await rowOf("highest-criticality");
  assert.equal(row("urn:x:high")?.criticality, "high");
});

test("the lead is the member at the latest source change time, and one the person entered over any pulled", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:older")?.lead, "urn:x:newer");
  assert.equal(row("urn:x:pulled")?.lead, "urn:x:entered");
});

test("an allergy entry takes its status only from a member read from a document", async () => {
  const row = await rowOf("status-from-the-latest-that-states-one");
  assert.equal(row("urn:x:allergyEntered")?.status, "active");
  assert.equal(row("urn:x:allergyEnteredAlone")?.status, null);
});

test("the lead is the member a person's Before does not place before another member's current revision", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:clocksFirst")?.lead, "urn:x:shownFirst");
});

test("a member from a document whose clock a person discounted stands beside the one observed last, and the least IRI leads", async () => {
  const row = await rowOf("a-document-whose-clock-is-discounted");
  assert.equal(
    row("urn:x:migrainePulledByThemLater")?.lead,
    "urn:x:migraineNotedOnTheSkewedClock",
  );
});

/** The row of the one entry the Turtle's records are joined into by the person's Same of `members`. */
async function joined(
  records: string,
  members: readonly string[],
  more = "",
): Promise<EntryRow | undefined> {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     ${records}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${members.map((each) => `:${each}`).join(" , ")} ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .
     ${more}`,
  );
  workOutAll(store);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return rows.row(entryOf(store, `urn:x:${members[0] ?? ""}`) ?? "");
}

/** A condition, its version and its current revision: `says` of the version, `revision` of the revision. */
const condition = (name: string, says: string, revision: string) =>
  `:${name} a cascade:ProblemOrDiagnosis .
   :${name}Version prov:specializationOf :${name} ; cascade:patient :subject ; cascade:conditionName "Asthma" ${says} .
   :${name}Revision a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}Version ; ${revision} .`;

test("the status comes from the latest change time among the members that state one, not among every member", async () => {
  // status-sources.rq: a1 states none, so its change time of June 2025 ranks nothing; of a2 (changed January 2024)
  // and a3 (no change time), a2 was observed last.
  const row = await joined(
    [
      condition(
        "a1",
        "",
        `prov:wasDerivedFrom :document ; pav:lastUpdateOn "2025-06-01T00:00:00Z"^^xsd:dateTime ;
         cascade:observedAsOf "2025-06-02T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "a2",
        `; cascade:clinicalStatus "inactive"`,
        `prov:wasDerivedFrom :document ; pav:lastUpdateOn "2024-01-01T00:00:00Z"^^xsd:dateTime ;
         cascade:observedAsOf "2025-07-01T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "a3",
        `; cascade:clinicalStatus "active"`,
        `prov:wasDerivedFrom :document ; cascade:observedAsOf "2023-01-01T00:00:00Z"^^xsd:dateTime`,
      ),
    ].join("\n"),
    ["a1", "a2", "a3"],
  );
  assert.equal(row?.status, "inactive");
  assert.equal(row?.statusFrom, "urn:x:a2");
});

test("of two members, a Before of their states places one behind the other in the lead", async () => {
  // lead-member-candidates.rq: e1, observed last, is placed before e2, so e2 leads.
  const row = await joined(
    [
      condition(
        "e1",
        "",
        `prov:wasDerivedFrom :e1Document ; cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "e2",
        "",
        `prov:wasDerivedFrom :e2Document ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime`,
      ),
      `:e1Document cascade:statesVersion :e1Version . :e2Document cascade:statesVersion :e2Version .`,
    ].join("\n"),
    ["e1", "e2"],
    `:e1First a cascade:Judgment ; cascade:verdict cascade:Before ;
       prov:hadMember :e1 , :e2 ;
       cascade:earlierState <urn:x:e1First#earlier-state> ; cascade:laterState <urn:x:e1First#later-state> ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-03-02T00:00:00Z"^^xsd:dateTime .
     <urn:x:e1First#earlier-state> cascade:stateOfRecord :e1 ; cascade:stateInDocument :e1Document .
     <urn:x:e1First#later-state> cascade:stateOfRecord :e2 ; cascade:stateInDocument :e2Document .`,
  );
  assert.equal(row?.lead, "urn:x:e2");
});
