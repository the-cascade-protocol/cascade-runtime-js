import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { PREFIXES } from "./derived.js";

// A person answers "are you taking this?" over the records of one entry; a later Separate then parts one record from
// the rest. The answer stays with the group: it stands on the entry of its anchor, the least member whose entry holds
// no Separate's from record parted from another entry of the answer, or the least member an entry holds when every entry
// is parted or no Separate names a side (a Different names none), whichever record has the least IRI (vocabulary#753,
// item 5). The entry the record went to asks again: no takingAnswer and `answered` false.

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
    "Separate",
    "cascade:fromMember :m3 ; prov:hadMember :m3 , :m1 , :m2",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/apart-first.ttl": judgment(
    SPLIT,
    "Separate",
    "cascade:fromMember :m1 ; prov:hadMember :m1 , :m2 , :m3",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/apart-second.ttl": judgment(
    "urn:uuid:2c8e5b19-6f40-4d73-a1e8-0b9d3c7f5a24",
    "Separate",
    "cascade:fromMember :m2 ; prov:hadMember :m2 , :m3",
    "2026-03-03T00:00:00Z",
  ),
  "judgments/different-m3-m1.ttl": judgment(
    "urn:uuid:8d1f7a43-2e65-4b90-9c3a-5e0b6d2f8a17",
    "Different",
    "prov:hadMember :m3 , :m1",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/different-m3-m2.ttl": judgment(
    "urn:uuid:4a6c9e02-7b18-4f35-8d6e-1c3a5b7d9f20",
    "Different",
    "prov:hadMember :m3 , :m2",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/different-m1-m2.ttl": judgment(
    "urn:uuid:b3e5d7f9-0a2c-4e68-9b1d-3f5a7c9e1b42",
    "Different",
    "prov:hadMember :m1 , :m2",
    "2026-03-01T00:00:00Z",
  ),
  "judgments/different-m1-m3.ttl": judgment(
    "urn:uuid:f1a3c5e7-9b0d-4d26-8f4a-6c8e0a2b4d61",
    "Different",
    "prov:hadMember :m1 , :m3",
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

test("a record a Separate parts from the group a taking answer stands over asks again: the answer stays with the group", async () => {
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

test("an answer said after the split, over every record, stays with the group, whichever record has the least IRI and whichever order the files came in", async () => {
  // Separate m3: the group is m1 m2. Separate m1, the least: the group is m2 m3.
  for (const [apart, parted, group] of [
    ["judgments/apart-last.ttl", "m3", "m2"],
    ["judgments/apart-first.ttl", "m1", "m2"],
  ] as const) {
    const orders = [
      ["records.ttl", "judgments/same.ttl", apart, "judgments/taking.ttl"],
      ["records.ttl", apart, "judgments/same.ttl", "judgments/taking.ttl"],
      ["records.ttl", "judgments/taking.ttl", apart, "judgments/same.ttl"],
    ];
    for (const order of orders) {
      const [, , , asks] = await steps(order, parted);
      const [, , , stays] = await steps(order, group);
      assert.deepEqual(asks?.answered ?? false, false, order.join(", "));
      assert.deepEqual(stays?.answer ?? null, "taking", order.join(", "));
    }
  }
});

test("a Separate of the least record leaves the answer with the others, which ask no more, and the separated record asks again", async () => {
  const order = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking.ttl",
    "judgments/apart-first.ttl",
  ];
  const [, , , lone] = await steps(order, "m1");
  assert.deepEqual(lone, {
    members: "m1",
    answered: false,
    answer: null,
    answers: 0,
  });
  const [, , , others] = await steps(order, "m2");
  assert.deepEqual(others, {
    members: "m2 m3",
    answered: true,
    answer: "taking",
    answers: 1,
  });
});

test("a second Separate parts another record, and the answer stays on the one never parted", async () => {
  // m1 from m2 and m3, then m2 from m3: three entries, and the answer is on m3's, the only one nothing parted.
  const order = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking.ttl",
    "judgments/apart-first.ttl",
    "judgments/apart-second.ttl",
  ];
  const [, , , , one] = await steps(order, "m1");
  const [, , , , two] = await steps(order, "m2");
  const [, , , , three] = await steps(order, "m3");
  assert.equal(one?.answered, false);
  assert.equal(two?.answered, false);
  assert.deepEqual(three, {
    members: "m3",
    answered: true,
    answer: "taking",
    answers: 1,
  });
  for (const reversed of [
    [...order.slice(0, 3), order[4]!, order[3]!],
    [order[0]!, order[4]!, order[3]!, order[1]!, order[2]!],
  ]) {
    assert.equal(
      (await steps(reversed, "m3")).at(-1)?.answered,
      true,
      reversed.join(", "),
    );
    assert.equal((await steps(reversed, "m1")).at(-1)?.answered, false);
  }
});

test("a Different that names no side leaves the answer on the entry of the least member, as before", async () => {
  // m3 is parted from m1 and from m2 by Differents over their members alone: m1 m2 keep the answer.
  const parted = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking.ttl",
    "judgments/different-m3-m1.ttl",
    "judgments/different-m3-m2.ttl",
  ];
  const [, , , , lastApart] = await steps(parted, "m3");
  assert.equal(lastApart?.answered, false);
  assert.equal((await steps(parted, "m1")).at(-1)?.answer, "taking");
  // m1 is parted from m2 and from m3 the same way: the least member's entry keeps the answer, which is m1's alone.
  const least = [
    "records.ttl",
    "judgments/same.ttl",
    "judgments/taking.ttl",
    "judgments/different-m1-m2.ttl",
    "judgments/different-m1-m3.ttl",
  ];
  assert.deepEqual((await steps(least, "m1")).at(-1), {
    members: "m1",
    answered: true,
    answer: "taking",
    answers: 1,
  });
  assert.equal((await steps(least, "m2")).at(-1)?.answered, false);
});

test("when the record an answer's anchor is leaves every entry, the answer moves to the entry of the next, though no write touched that entry", async () => {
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
