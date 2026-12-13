import assert from "node:assert/strict";
import { test } from "node:test";
import { EntryCalls, EntryRows } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { fixtureStore, loadTurtle, workOutAll } from "./derived.js";

// The vocabulary's a-persons-answer-beside-the-status, whose people and judgments are named by hand (`urn:x:`), and so
// by no reference. Beside Sally's newest answer about albuterol, a runtime-written one older than hers.

test("an entry's newest standing answer is the entry's, even where it has no reference: an older answer that has one is never shown in its place", async () => {
  const store = await fixtureStore("a-persons-answer-beside-the-status");
  await loadTurtle(
    store,
    "judgments/older.ttl",
    `<urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58> a cascade:RelatedPerson, prov:Person .
<urn:uuid:d356363e-e8cb-4420-93f8-1846894d87f2> a cascade:Judgment ; cascade:verdict cascade:Taking ; prov:hadMember :albuterol ;
  prov:wasAttributedTo <urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58> ; prov:hadRole cascade:RelatedPersonRole ] ] ;
  prov:generatedAtTime "2026-02-15T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const calls = new EntryCalls(store.db);
  const albuterol = calls
    .entries({ kind: "medication", q: "albuterol", fields: ["id"] })
    .items.map(({ id }) => calls.entry(id!)!)[0]!;
  assert.equal(albuterol.name, "albuterol");
  assert.equal("takingAnswer" in albuterol, false);
  assert.equal("takingAnswers" in albuterol, false);
  const listed = calls.entries({ kind: "medication", q: "albuterol" })
    .items[0]!;
  assert.equal("takingAnswer" in listed, false);
});
