import assert from "node:assert/strict";
import { test } from "node:test";
import { misplacedRecordFiles } from "../src/kit.js";
import { iri, RDF, type Triple } from "../src/rdf.js";
import { layout } from "./vocabulary.js";

// Check 4 of the kit (the vocabulary's runtime/the-kit.feature): every file the runtime wrote is where pod-layout.ttl
// says, a record's Turtle file among them.

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RECORD = "urn:uuid:0a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6";
const VERSION = "urn:uuid:1a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6";

const allergy: Triple = [
  iri(RECORD),
  iri(`${RDF}type`),
  iri(`${CASCADE}AllergyOrIntolerance`),
];
const version: Triple = [
  iri(VERSION),
  iri("http://www.w3.org/ns/prov#specializationOf"),
  iri(RECORD),
];

test("check 4 finds an allergy's file and its version's under the conditions' folder", async () => {
  const placed = await layout();
  const allergies = placed.place(`${CASCADE}AllergyOrIntolerance`);
  const conditions = placed.place(`${CASCADE}ProblemOrDiagnosis`);
  const elsewhere = new Map([
    [allergies.path(RECORD, conditions.folder), [allergy]],
    [placed.version(conditions, VERSION), [version]],
  ]);
  assert.equal(misplacedRecordFiles(placed, elsewhere).length, 2);
});

test("check 4 passes an allergy's file and its version's in the allergies' folder", async () => {
  const placed = await layout();
  const allergies = placed.place(`${CASCADE}AllergyOrIntolerance`);
  const home = new Map([
    [allergies.path(RECORD), [allergy]],
    [placed.version(allergies, VERSION), [version]],
  ]);
  assert.deepEqual(misplacedRecordFiles(placed, home), []);
});
