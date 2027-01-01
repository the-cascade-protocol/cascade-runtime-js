import assert from "node:assert/strict";
import { test } from "node:test";
import { CurrentRevisions } from "../src/index.js";
import { Entries, named } from "../src/node.js";
import { entries, entryOf, fixtureStore, loadTurtle } from "./derived.js";
import { newPodStore } from "../src/node.js";
import { fixtureFiles, vocabulary } from "./fixtures.js";

// Each fact of the entry derivations on the fixture made for it; the groups are those its manifest expects.

test("records joined through a third are one entry, named from the least of them", async () => {
  const store = await fixtureStore("joined-through-a-third-record");
  assert.deepEqual(entries(store), ["a b c"]);
  assert.equal(entryOf(store, "urn:x:c"), named("urn:x:a"));
  assert.equal(
    named("urn:x:a"),
    "urn:cascade:entry:e8cda6a64d052138dd3afeccd925bbd16d8ac0be8ce46a3fba054b5432fad7a1",
  );
});

test("records of two kinds are never joined", async () => {
  const store = await fixtureStore("kinds-never-join");
  assert.deepEqual(entries(store), ["allergy", "condition"]);
});

test("a Same with a pair judged different still joins that pair through its other members", async () => {
  const store = await fixtureStore(
    "a-same-with-a-different-pair-keeps-its-other-pairs",
  );
  assert.deepEqual(entries(store), ["a1 a2 a3"]);
});

test("a counting matcher judgment joins its members", async () => {
  const store = await fixtureStore(
    "a-matcher-judgment-joins-its-members-to-the-least",
  );
  assert.deepEqual(entries(store), ["a1 a2 a3", "b1 b2"]);
});

test("a matcher's Same of conditions does not join one that is ruled out now with one that is not, and joins the others (M26)", async () => {
  const store = await fixtureStore(
    "a-condition-ruled-out-after-the-matcher-joined-it",
  );
  assert.deepEqual(entries(store), [
    "a1",
    "a2 a3",
    "b1 b2",
    "b3",
    "c1 c2",
    "d1 d2",
  ]);
});

test("a Same withdrawn is worked out from one member, and splits the entry", async () => {
  const store = await fixtureStore("joined-through-a-third-record");
  await loadTurtle(
    store,
    "withdrawal.ttl",
    `:withdrawal a prov:Activity ; prov:invalidated :sameBC .`,
  );
  new Entries(store.db).workOut(["urn:x:b"]);
  assert.deepEqual(entries(store), ["a b", "c"]);
  assert.equal(entryOf(store, "urn:x:c"), named("urn:x:c"));
});

test("one Same of 600 lab results makes one entry", async () => {
  const store = newPodStore();
  const members = Array.from(
    { length: 600 },
    (_, n) => `:r${String(n).padStart(3, "0")}`,
  );
  await loadTurtle(
    store,
    "records.ttl",
    members
      .map(
        (r) =>
          `${r} a cascade:LaboratoryTestResult . ${r}V prov:specializationOf ${r} ; cascade:patient :subject .
           ${r}Revision a cascade:Revision ; cascade:revisionOf ${r} ; cascade:version ${r}V .`,
      )
      .join("\n") +
      `\n:subject a cascade:Subject . :person a prov:Person .
        :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo :person ;
        prov:hadMember ${members.join(", ")} .`,
  );
  new CurrentRevisions(store.db).workOutAll();
  new Entries(store.db).workOut(["urn:x:r300"]);
  assert.equal(entries(store).length, 1);
  assert.equal(entryOf(store, "urn:x:r599"), named("urn:x:r000"));
});

test("a Same of two servers, written later, is worked out from one server and joins the records under both", async () => {
  const fixture = "records-under-servers-judged-one";
  const store = await fixtureStore(fixture, ["judgments.ttl"]);
  const judgments = (await fixtureFiles(vocabulary.files, fixture)).get(
    "judgments.ttl",
  );
  store.load("judgments.ttl", judgments ?? []);
  new Entries(store.db).workOut([
    "urn:uuid:302e31f3-700b-8db9-b523-9bde7ea71b66",
  ]);
  const [oldA1, newA1, clinicA1] = [
    "urn:uuid:fa930b35-e0db-86a1-b23c-90fc2c6b0dba",
    "urn:uuid:ef5b6fbf-f412-872f-8bf1-129f07d79429",
    "urn:uuid:eeec6b1e-b538-87ac-bebb-839281f51375",
  ].map((record) => entryOf(store, record));
  assert.equal(newA1, oldA1);
  assert.notEqual(clinicA1, oldA1);
});

test("a person's Same keeps its other members joined when one is left out; a matcher's, naming one, joins none", async () => {
  const store = await fixtureStore(
    "a-persons-same-keeps-its-other-members-joined-a-matchers-does-not",
  );
  assert.deepEqual(entries(store), ["b c", "e", "f"]);
});

test("a matcher's Same naming a record left out does not undo two servers' records of one id", async () => {
  const store = await fixtureStore(
    "a-server-join-stands-when-a-matchers-same-names-a-left-out-record",
  );
  const [hospitalA1, clinicA1] = [
    "urn:uuid:fa930b35-e0db-86a1-b23c-90fc2c6b0dba",
    "urn:uuid:eeec6b1e-b538-87ac-bebb-839281f51375",
  ].map((record) => entryOf(store, record));
  assert.equal(hospitalA1, clinicA1);
  assert.notEqual(hospitalA1, undefined);
});
