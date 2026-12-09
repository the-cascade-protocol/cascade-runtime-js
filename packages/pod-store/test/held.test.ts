import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { StoreHeld } from "../src/held.js";
import { newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";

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
