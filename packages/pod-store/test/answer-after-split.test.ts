import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { PREFIXES } from "./derived.js";

// A person answers "are you taking this?" over the records of one entry; a later Different then separates one record
// from the rest. The answer stands on the entry that holds the answer's first member, the least of the records it
// names that are in an entry, which is the entry that keeps the name the answer was said over (vocabulary#753, item 5).
// The entry the record went to asks again: no takingAnswer and `answered` false.

const PERSON = "urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58";
const SAID = "urn:uuid:d356363e-e8cb-4420-93f8-1846894d87f2";
const SPLIT = "urn:uuid:7a41c9de-0b36-4d58-8e2f-91c3b5a07d64";

const medication = (
  name: string,
  drug: string,
) => `:${name} a cascade:PrescribedOrReportedMedication .
:${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "${drug}" ;
  cascade:prescribedOrReported "reportedUse" ; cascade:workflowStatus "active" .
:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
  prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const judgment = (name: string, verdict: string, body: string, at: string) =>
  `<${name}> a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${body} ;
  prov:wasAttributedTo <${PERSON}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${PERSON}> ; prov:hadRole cascade:PatientRole ] ] ;
  prov:generatedAtTime "${at}"^^xsd:dateTime .`;

const FILES: Record<string, string> = {
  "records.ttl": `:subject a cascade:Subject .
<${PERSON}> a cascade:RelatedPerson , prov:Person .
${medication("m1", "Ventolin")}
${medication("m2", "Albuterol")}
${medication("m3", "Salbutamol")}`,
  "judgments/same.ttl": judgment(
    "urn:uuid:3e2d1c0b-9a87-4654-8321-0fedcba98765",
    "Same",
    "prov:hadMember :m1 , :m2 , :m3",
    "2026-01-02T00:00:00Z",
  ),
  "judgments/taking.ttl": judgment(
    SAID,
    "Taking",
    "prov:hadMember :m1 , :m2 , :m3",
    "2026-02-01T00:00:00Z",
  ),
  "judgments/taking-ends.ttl": judgment(
    SAID,
    "Taking",
    "prov:hadMember :m1 , :m3",
    "2026-02-01T00:00:00Z",
  ),
  "judgments/m1-in-error.ttl": judgment(
    "urn:uuid:c0ffee00-1a2b-4c3d-8e4f-5a6b7c8d9e0f",
    "Erroneous",
    "prov:hadMember :m1",
    "2026-03-05T00:00:00Z",
  ),
  "judgments/apart-last.ttl": judgment(
    SPLIT,
    "Different",
    "cascade:fromMember :m3 ; prov:hadMember :m3 , :m1 , :m2",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/apart-first.ttl": judgment(
    SPLIT,
    "Different",
    "cascade:fromMember :m1 ; prov:hadMember :m1 , :m2 , :m3",
    "2026-03-01T00:00:00Z",
  ),
  "retractions/apart.ttl": `<urn:uuid:b8f6e4d2-1c0a-4e9f-a7b5-3d1c9e8f7a60> a prov:Activity ; prov:invalidated <${SPLIT}> ;
  prov:wasAssociatedWith <${PERSON}> ;
  prov:startedAtTime "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
};

async function file(path: string) {
  return {
    path,
    triples: await parsed(PREFIXES + FILES[path]!, path),
  };
}

const unread = { read: () => Promise.resolve(undefined) };

/** What a record's entry shows: who is with it, whether an answer stands over it and the answer. */
function shown(index: PodIndex, record: string) {
  const { db } = index.store;
  const row = db
    .prepare(
      `SELECT entry.iri, entry.answered FROM entry_member member JOIN entry ON entry.iri = member.entry WHERE member.record = ?`,
    )
    .get(`urn:x:${record}`);
  assert.ok(row !== undefined, `${record} is in no entry`);
  const members = db
    .prepare("SELECT record FROM entry_member WHERE entry = ? ORDER BY record")
    .all(String(row["iri"]))
    .map((each) => String(each["record"]).replace("urn:x:", ""));
  const entry = index.calls.entry(String(row["iri"]));
  return {
    members: members.join(" "),
    answered: row["answered"] === 1,
    answer: entry?.takingAnswer?.answer ?? null,
    answers: (entry?.takingAnswers ?? []).length,
  };
}

/** Every entry's rows as the store holds them, in order, to compare one store with another. */
function held(index: PodIndex): string[] {
  return ["entry_member", "entry"].flatMap((table) =>
    index.store.db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .sort(),
  );
}

/** The files so far in a store built whole: the rows worked out at once. */
async function whole(paths: readonly string[]): Promise<PodIndex> {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  for (const path of paths) {
    const { triples } = await file(path);
    index.store.load(path, triples);
  }
  index.workOutAll();
  return index;
}

/** Takes the files in the order given, one at a time, and says what the record's entry shows after each; each step equals a store built whole. */
async function steps(paths: readonly string[], record: string) {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const found = [];
  for (const [at, path] of paths.entries()) {
    await index.take([await file(path)]);
    assert.deepEqual(
      held(index),
      held(await whole(paths.slice(0, at + 1))),
      `after ${path}`,
    );
    found.push(
      paths.slice(0, at + 1).includes("records.ttl") &&
        paths.slice(0, at + 1).includes("judgments/same.ttl")
        ? shown(index, record)
        : undefined,
    );
  }
  return found;
}

const ALL = {
  members: "m1 m2 m3",
  answered: true,
  answer: "taking",
  answers: 1,
};
const GROUP = {
  members: "m1 m2",
  answered: true,
  answer: "taking",
  answers: 1,
};
const ASKS = { members: "m3", answered: false, answer: null, answers: 0 };

test("a record a Different separates from the group a taking answer stands over asks again: the answer stays with the group", async () => {
  const [, , answered, split, joined] = await steps(
    [
      "records.ttl",
      "judgments/same.ttl",
      "judgments/taking.ttl",
      "judgments/apart-last.ttl",
      "retractions/apart.ttl",
    ],
    "m3",
  );
  assert.deepEqual(answered, ALL);
  assert.deepEqual(split, ASKS);
  assert.deepEqual(
    joined,
    ALL,
    "the split taken back: the one entry carries the answer again",
  );
  const [, , , group] = await steps(
    [
      "records.ttl",
      "judgments/same.ttl",
      "judgments/taking.ttl",
      "judgments/apart-last.ttl",
    ],
    "m1",
  );
  assert.deepEqual(group, GROUP);
});

test("an answer said after the split, over every record, stands on the entry that holds its first member, whichever order the files came in", async () => {
  const orders = [
    [
      "records.ttl",
      "judgments/same.ttl",
      "judgments/apart-last.ttl",
      "judgments/taking.ttl",
    ],
    [
      "records.ttl",
      "judgments/apart-last.ttl",
      "judgments/same.ttl",
      "judgments/taking.ttl",
    ],
    [
      "records.ttl",
      "judgments/taking.ttl",
      "judgments/apart-last.ttl",
      "judgments/same.ttl",
    ],
  ];
  for (const order of orders) {
    const [, , , last] = await steps(order, "m3");
    const [, , , group] = await steps(order, "m2");
    assert.deepEqual(last?.answered ?? false, false, order.join(", "));
    assert.deepEqual(group?.answer ?? null, "taking", order.join(", "));
  }
});

test("the first member is the least record the answer names that an entry holds: separate the least and the answer stays with the entry it names", async () => {
  const order = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking.ttl",
    "judgments/apart-first.ttl",
  ];
  const [, , , lone] = await steps(order, "m1");
  assert.deepEqual(lone, {
    members: "m1",
    answered: true,
    answer: "taking",
    answers: 1,
  });
  const [, , , others] = await steps(order, "m2");
  assert.deepEqual(others, {
    members: "m2 m3",
    answered: false,
    answer: null,
    answers: 0,
  });
});

test("when the record an answer's first member is leaves every entry, the answer moves to the entry of the next, though no write touched that entry", async () => {
  const order = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking-ends.ttl",
    "judgments/apart-last.ttl",
    "judgments/m1-in-error.ttl",
  ];
  const [, , , , gone] = await steps(order, "m3");
  assert.deepEqual(gone, {
    members: "m3",
    answered: true,
    answer: "taking",
    answers: 1,
  });
  const [, , , before] = await steps(order.slice(0, 4), "m3");
  assert.equal(before?.answered, false);
});
