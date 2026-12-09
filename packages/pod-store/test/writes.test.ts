import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore } from "../src/node.js";
import { PodWrites, WriteRefused } from "../src/writes.js";
import { parsed, vocabulary } from "./fixtures.js";

const { layout } = vocabulary;
const ID = "urn:uuid:0d9b7a52-5b3f-4b6a-9d55-3c1e8f0a2b11";
const SECOND = "urn:uuid:7c2f1e44-9a0b-4c3d-8e5f-1a2b3c4d5e6f";
const ids = (...queue: string[]) => ({
  newId: () => queue.shift() ?? assert.fail("no id left"),
  now: () => "2026-03-01T00:00:00Z",
});
const ana = { agent: "urn:x:ana", role: "PatientRole" };

/** Two allergy records of one person, each with a revision and a version. */
async function pod(...queue: string[]) {
  const store = newPodStore();
  store.load(
    "records.ttl",
    await parsed(
      `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> . @prefix : <urn:x:> .
      :ana a prov:Person .
      :a a cascade:AllergyOrIntolerance . :aV prov:specializationOf :a . :aR a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV .
      :b a cascade:AllergyOrIntolerance . :bV prov:specializationOf :b . :bR a cascade:Revision ; cascade:revisionOf :b ; cascade:version :bV .`,
      "records.ttl",
    ),
  );
  return { store, writes: new PodWrites(store, layout, ids(...queue)) };
}

test("a judgment is filed where the layout files judgments, under the name it was minted, and touches its members' records", async () => {
  const { store, writes } = await pod(ID);
  const written = writes.judge({
    verdict: "Same",
    members: ["urn:x:a", "urn:x:bR"],
    by: ana,
  });
  assert.equal(
    written.path,
    "judgments/0d/0d9b7a52-5b3f-4b6a-9d55-3c1e8f0a2b11.ttl",
  );
  assert.deepEqual(written.touched, ["urn:x:a", "urn:x:b"]);
  assert.deepEqual(
    store.db.prepare("SELECT verdict, attributed_to FROM judgment").all(),
    [{ verdict: "cascade:Same", attributed_to: "urn:x:ana" }],
  );
});

test("a judgment names who recorded it when someone else typed it in (N10)", async () => {
  const { writes } = await pod();
  const { triples } = writes.judge({
    iri: "urn:uuid:00000000-0000-4000-8000-000000000001",
    verdict: "Different",
    members: ["urn:x:a", "urn:x:b"],
    by: { ...ana, recorder: "urn:x:scribe" },
  });
  const roles = triples
    .filter(([, p]) => p.value.endsWith("#hadRole"))
    .map(([, , o]) => o.value.split("#")[1])
    .sort();
  assert.deepEqual(roles, ["EntererRole", "PatientRole"]);
});

test("a change is a judgment that replaces the one it changes, and touches the records of both", async () => {
  const { writes } = await pod();
  writes.judge({
    iri: "urn:uuid:00000000-0000-4000-8000-000000000002",
    verdict: "Same",
    members: ["urn:x:a", "urn:x:b"],
    by: ana,
  });
  const changed = writes.judge({
    iri: "urn:uuid:00000000-0000-4000-8000-000000000003",
    verdict: "Different",
    members: ["urn:x:a", "urn:x:aR"],
    replaces: ["urn:uuid:00000000-0000-4000-8000-000000000002"],
    by: ana,
  });
  assert.deepEqual(changed.touched, ["urn:x:a", "urn:x:b"]);
});

test("a withdrawal is filed with the retractions and touches the withdrawn judgment's records", async () => {
  const { store, writes } = await pod(ID, SECOND);
  const judged = writes.judge({
    verdict: "Same",
    members: ["urn:x:a", "urn:x:b"],
    by: ana,
  });
  const withdrawn = writes.withdraw({
    thing: judged.iri,
    by: ana,
    description: "Taken back.",
  });
  assert.equal(
    withdrawn.path,
    "judgments/retractions/7c/7c2f1e44-9a0b-4c3d-8e5f-1a2b3c4d5e6f.ttl",
  );
  assert.deepEqual(withdrawn.touched, ["urn:x:a", "urn:x:b"]);
  assert.deepEqual(
    store.db.prepare("SELECT thing FROM activity_invalidated").all(),
    [{ thing: ID }],
  );
});

test("a note is filed with the annotations, touches nothing, and can be withdrawn", async () => {
  const { writes } = await pod(ID, SECOND);
  const note = writes.note({
    target: "urn:x:a",
    text: "He had it again on Sunday.",
    by: ana,
  });
  assert.equal(
    note.path,
    "annotations/0d/0d9b7a52-5b3f-4b6a-9d55-3c1e8f0a2b11.ttl",
  );
  assert.deepEqual(note.touched, []);
  assert.deepEqual(writes.withdraw({ thing: note.iri, by: ana }).touched, []);
});

test("what names nothing the pod holds, or says what cannot be, is refused and nothing is loaded", async () => {
  const { store, writes } = await pod();
  const refused = [
    () =>
      writes.judge({
        verdict: "Same",
        members: ["urn:x:a", "urn:x:nowhere"],
        by: ana,
      }),
    () => writes.judge({ verdict: "Same", members: ["urn:x:a"], by: ana }),
    () =>
      writes.judge({
        verdict: "Before",
        members: ["urn:x:aR", "urn:x:bR"],
        by: ana,
      }),
    () =>
      writes.judge({
        verdict: "Same",
        members: ["urn:x:a", "urn:x:b"],
        replaces: ["urn:x:aR"],
        by: ana,
      }),
    () => writes.withdraw({ thing: "urn:x:a", by: ana }),
    () => writes.note({ target: "urn:x:nowhere", text: "?", by: ana }),
  ];
  for (const write of refused) assert.throws(write, WriteRefused);
  assert.deepEqual(
    store.db.prepare("SELECT count(*) AS files FROM file").all(),
    [{ files: 1 }],
  );
});

test("a withdrawn judgment is not changed", async () => {
  const { writes } = await pod();
  writes.judge({
    iri: "urn:uuid:00000000-0000-4000-8000-000000000002",
    verdict: "Same",
    members: ["urn:x:a", "urn:x:b"],
    by: ana,
  });
  writes.withdraw({
    iri: "urn:uuid:00000000-0000-4000-8000-000000000004",
    thing: "urn:uuid:00000000-0000-4000-8000-000000000002",
    by: ana,
  });
  assert.throws(
    () =>
      writes.judge({
        verdict: "Different",
        members: ["urn:x:a", "urn:x:b"],
        replaces: ["urn:uuid:00000000-0000-4000-8000-000000000002"],
        by: ana,
      }),
    WriteRefused,
  );
});
