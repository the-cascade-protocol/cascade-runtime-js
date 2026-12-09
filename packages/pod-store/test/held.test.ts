import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { StoreHeld } from "../src/held.js";
import { newPodStore } from "../src/node.js";
import { loadTurtle, PREFIXES, workOutAll } from "./derived.js";
import { parsed } from "./fixtures.js";

// A pod of one allergy with two revisions, the later from a document and the earlier from another, one condition entered
// by hand, and a table series of which the pod's own files describe two versions, the second revising the first.
// What the store holds gives each record's current revision (C2), the documents a judgment names its members by
// (naming.feature: a Same names the document each member was shown from), and the version the pod names (M10).

const POD = `
:allergy a cascade:AllergyRecord .
:allergyV1 prov:specializationOf :allergy .
:allergyV2 prov:specializationOf :allergy .
:allergyR1 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV1 ;
  prov:wasDerivedFrom :first ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:allergyR2 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV2 ; prov:wasRevisionOf :allergyR1 ;
  prov:wasDerivedFrom :second ; cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime .
:condition a cascade:ConditionRecord .
:conditionV prov:specializationOf :condition .
:conditionR a cascade:Revision ; cascade:revisionOf :condition ; cascade:version :conditionV .
:series a cascade:ReferenceSeries .
:table1 prov:specializationOf :series .
:table2 prov:specializationOf :series ; prov:wasRevisionOf :table1 .
`;

describe("what the store kept beside a pod gives a step", () => {
  let held: StoreHeld;
  before(async () => {
    const store = newPodStore();
    await loadTurtle(store, "records.ttl", POD);
    workOutAll(store);
    held = new StoreHeld(store);
  });

  it("gives a record the documents of its current revision, a revision its own, and one entered by hand none", () => {
    assert.deepEqual(
      held.shownFrom(["urn:x:allergy", "urn:x:allergyR1", "urn:x:condition"]),
      new Map([
        ["urn:x:allergy", new Set(["urn:x:second"])],
        ["urn:x:allergyR1", new Set(["urn:x:first"])],
        ["urn:x:condition", new Set()],
      ]),
    );
  });

  it("leaves out a name that is neither a record nor a revision", () => {
    assert.deepEqual(held.shownFrom(["urn:x:allergyV1"]), new Map());
  });

  it("names of each series the version the pod's files describe that none of them revises", () => {
    assert.deepEqual(
      held.namedVersions(),
      new Map([["urn:x:series", ["urn:x:table2"]]]),
    );
  });
});

// M1: the matcher takes an arrival once a matcher run is informed by it. An import, a session of hand entry, a connect to
// a server and a sync are arrivals; a sync brought what the acts it names generated. One whose records are neither the
// subject's (a version naming the subject as its patient) nor a server's brought nothing the matcher takes (M2).
const ARRIVALS = `
:me a cascade:Subject .
:labs a cascade:LaboratoryTestResult .
:labsV prov:specializationOf :labs ; cascade:patient :me .
:server a cascade:Server .
:serverV prov:specializationOf :server .
:other a cascade:ProblemOrDiagnosis .
:otherV prov:specializationOf :other .
:labsR a cascade:Revision ; cascade:revisionOf :labs ; cascade:version :labsV ; prov:wasRevisionOf :taken ;
  prov:wasGeneratedBy :late .
:taken a cascade:Revision ; cascade:revisionOf :labs ; cascade:version :labsV ; prov:wasGeneratedBy :done .
:serverR a cascade:Revision ; cascade:revisionOf :server ; cascade:version :serverV ; prov:wasGeneratedBy :elsewhere .
:otherR a cascade:Revision ; cascade:revisionOf :other ; cascade:version :otherV ; prov:wasGeneratedBy :typed .
:late a cascade:DocumentImport ; prov:startedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .
:done a cascade:DocumentImport ; prov:startedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
:sync a cascade:SyncFromAnotherWriter ; prov:wasInformedBy :elsewhere ;
  prov:startedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
:elsewhere a prov:Activity .
:typed a cascade:HandEntrySession ; prov:startedAtTime "2026-01-15T00:00:00Z"^^xsd:dateTime .
:run a cascade:MatcherRun ; prov:wasInformedBy :done .
`;

describe("the arrivals the matcher has not taken", () => {
  it("lists, oldest first, each arrival no matcher run is informed by that brought the subject's or a server's records", async () => {
    const store = newPodStore();
    await loadTurtle(store, "acts.ttl", ARRIVALS);
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).notTaken(), [
      "urn:x:sync",
      "urn:x:late",
    ]);
  });
});

describe("a record's current version with files the store does not hold yet", () => {
  it("is the ladder's pick over them too, and leaves what the store holds as it was (C2)", async () => {
    const store = newPodStore();
    await loadTurtle(store, "records.ttl", POD);
    workOutAll(store);
    const held = new StoreHeld(store);
    const later = {
      path: "later.ttl",
      triples: await parsed(
        `${PREFIXES}
        :allergyV3 prov:specializationOf :allergy .
        :allergyR3 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV3 ;
          prov:wasRevisionOf :allergyR2 ; cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
        "later.ttl",
      ),
    };
    assert.deepEqual(
      held.currentWith(["urn:x:allergy"], [later]),
      new Map([["urn:x:allergy", "urn:x:allergyV3"]]),
    );
    assert.deepEqual(
      held.currentOf(["urn:x:allergy"]),
      new Map([["urn:x:allergy", "urn:x:allergyV2"]]),
    );
  });
});

// M7: a matcher Same applied one version of a series; once the pod names another, that Same counts on what the version
// it names finds. A Same whose every assertion a release retracted counts on nothing.
const USED = `
:series a cascade:ReferenceSeries .
:table1 prov:specializationOf :series .
:table2 prov:specializationOf :series ; prov:wasRevisionOf :table1 .
:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  prov:wasDerivedFrom :table1 .
:asserted a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :same .
:other a cascade:ReferenceSeries .
:otherTable prov:specializationOf :other .
:retracted a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  prov:wasDerivedFrom :otherOld .
:otherOld prov:specializationOf :other .
:otherTable prov:wasRevisionOf :otherOld .
:gone a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :retracted .
:release a prov:Activity ; prov:invalidated :gone .
`;

describe("the versions a pod names over those its matcher's Sames used", () => {
  it("names the series' named version for a Same an assertion still keeps, and none for one retracted (M7)", async () => {
    const store = newPodStore();
    await loadTurtle(store, "used.ttl", USED);
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).namedOverUsed(), ["urn:x:table2"]);
  });
});
