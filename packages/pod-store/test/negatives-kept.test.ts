import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFiles } from "@cascade-runtime/runtime";
import { keptStore } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { matching } from "./kept-arrivals.js";

// A store kept with no `terms` (a browser's opens that way) learns the vocabulary's negative statements from the matcher's
// rule list, after its entries are worked out: a record that says no is negative all the same, from the first read.

const ADDRESS = "https://pod.example/";

const allergy = (name: string, said: string) =>
  `:${name} a cascade:AllergyOrIntolerance .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${said} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     prov:wasDerivedFrom :summary ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

test("a store kept with no terms marks the entries that say no as negative, and counts none of them", async () => {
  const files = new MemoryFiles(ADDRESS);
  await files.write(
    "records/allergies.ttl",
    new TextEncoder().encode(`${PREFIXES}
     :subject a cascade:Subject . :summary a prov:Entity .
     ${allergy("latex", 'cascade:allergenName "Latex" ; cascade:clinicalStatus "active"')}
     ${allergy("peanut", 'cascade:allergenName "Peanut" ; cascade:verificationStatus "refuted"')}`),
  );
  const kept = await keptStore(files, ADDRESS, undefined, await matching());
  const rows = kept.index.calls.entries({ kind: "allergy", limit: 50 })
    .items as unknown as { name: string; negative?: true }[];
  assert.deepEqual(
    rows.map(({ name, negative }) => `${name} ${negative === true}`).sort(),
    ["Latex false", "Peanut true"],
  );
  const counted = kept.index.calls
    .counts({ kind: "allergy" })
    .reduce((all, one) => all + one.entries, 0);
  assert.equal(counted, 1);
  await kept.close?.();
});
