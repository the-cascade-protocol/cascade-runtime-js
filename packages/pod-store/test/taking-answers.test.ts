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

// Who is answered, from the same fixture: Albuterol and Ventolin's entry, Lisinopril, Warfarin and Amlodipine have an
// answer that stands; Metformin's only answer was taken back, and Atorvastatin has none.

const ANSWERED = ["albuterol", "amlodipine", "lisinopril", "warfarin"];
const UNANSWERED = ["atorvastatin", "metformin"];

test("answered keeps the entries a person's answer stands over and counts the same ones, one whose answers were all taken back or replaced away being as unanswered as one with none", async () => {
  const store = await fixtureStore("a-persons-answer-beside-the-status");
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db);
  const names = (answered?: boolean) =>
    calls
      .entries({
        kind: "medication",
        sort: "name",
        limit: 500,
        ...(answered === undefined ? {} : { answered }),
      })
      .items.map(({ name }) => name);
  assert.deepEqual(names(true), ANSWERED);
  assert.deepEqual(names(false), UNANSWERED);
  assert.deepEqual(names(), [...ANSWERED, ...UNANSWERED].sort());
  const entries = (answered?: boolean) =>
    calls
      .counts({
        kind: "medication",
        ...(answered === undefined ? {} : { answered }),
      })
      .map(({ kind, entries: each }) => `${kind} ${each}`);
  assert.deepEqual(entries(true), [`medication ${ANSWERED.length}`]);
  assert.deepEqual(entries(false), [`medication ${UNANSWERED.length}`]);
  assert.deepEqual(entries(), [
    `medication ${ANSWERED.length + UNANSWERED.length}`,
  ]);
  // A page of the answered ones is the answered ones, and no more, from the first page to the last.
  const seen: (string | null)[] = [];
  for (
    let page = calls.entries({ kind: "medication", answered: true, limit: 3 });
    ;
    page = calls.entries({
      kind: "medication",
      answered: true,
      limit: 3,
      cursor: page.next!,
    })
  ) {
    seen.push(...page.items.map(({ name }) => name));
    if (page.next === undefined) break;
  }
  assert.deepEqual(seen, ANSWERED);
});

test("answered is true or false, and only for a kind whose rows carry an answer: any other is refused with the kinds that do", async () => {
  const store = await fixtureStore("a-persons-answer-beside-the-status");
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db);
  const refused = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return String((error as Error).message);
    }
    return "";
  };
  for (const answered of ["yes", 1, null, "true"])
    assert.match(
      refused(() =>
        calls.entries({ kind: "medication", answered: answered as never }),
      ),
      /answered is true or false/,
      String(answered),
    );
  for (const kind of [undefined, "allergy"]) {
    const asked = { answered: true, ...(kind === undefined ? {} : { kind }) };
    assert.match(
      refused(() => calls.entries(asked)),
      /answered is for the kinds whose rows carry an answer: medication/,
      String(kind),
    );
    assert.match(
      refused(() => calls.counts(asked)),
      /answered is for the kinds whose rows carry an answer: medication/,
      String(kind),
    );
  }
});
