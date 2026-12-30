import assert from "node:assert/strict";
import { test } from "node:test";
import { Reads } from "../src/index.js";
import { named, newPodStore } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { fixtureStore, workOutAll } from "./derived.js";
import { fixtureFiles, parsed, vocabulary } from "./fixtures.js";

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix : <urn:x:> .
@prefix pav: <http://purl.org/pav/> . @prefix dct: <http://purl.org/dc/terms/> . @prefix oa: <http://www.w3.org/ns/oa#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> . `;
const X = "urn:x:";
const C = "https://ns.cascadeprotocol.org/cascade#";

async function reads(files: Readonly<Record<string, string>>): Promise<Reads> {
  const store = newPodStore();
  for (const [path, turtle] of Object.entries(files))
    store.load(path, await parsed(PREFIXES + turtle, path));
  workOutAll(store);
  new ShortReferences(store.db).workOut(0);
  return new Reads(store.db);
}

const TWO_ALLERGIES_AND_AN_ENTRY = {
  "a.ttl": `
:pull a prov:Activity, cascade:DocumentImport ; rdfs:label "Larkspur download" ; prov:used :bundle ;
  prov:startedAtTime "2026-03-01T09:00:00Z"^^xsd:dateTime ;
  prov:qualifiedAssociation [ prov:hadPlan [ a prov:Plan ; rdfs:label "fhir-r4" ] ] .
:entered a prov:Activity, cascade:HandEntrySession ; prov:startedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .
:a a cascade:AllergyOrIntolerance .
:aR1 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV1 ; prov:wasGeneratedBy :pull ;
  prov:wasDerivedFrom :bundle ; cascade:observedAsOf "2026-03-01T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromRetrieved ; prov:generatedAtTime "2026-03-01T09:00:05Z"^^xsd:dateTime .
:b a cascade:AllergyOrIntolerance .
:bR1 a cascade:Revision ; cascade:revisionOf :b ; cascade:observedAsOf "2026-03-01T09:00:00Z"^^xsd:dateTime ; cascade:version :bV1 ; prov:wasGeneratedBy :pull ;
  prov:wasDerivedFrom :bundle ; prov:generatedAtTime "2026-03-01T09:00:05Z"^^xsd:dateTime .
:aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ; prov:wasGeneratedBy :entered ;
  prov:wasRevisionOf :aR1 ; cascade:observedAsOf "2026-03-02T09:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .
:c a cascade:AllergyOrIntolerance .
:cR1 a cascade:Revision ; cascade:revisionOf :c ; cascade:observedAsOf "2026-03-02T09:00:00Z"^^xsd:dateTime ; cascade:version :cV1 ; prov:wasGeneratedBy :entered ;
  prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .`,
};

test("a record's head is the revision no later one follows, and its history is every revision in the order written", async () => {
  const read = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).record(`${X}a`, {
    history: true,
  });
  assert.deepEqual(read?.heads, [`${X}aR2`]);
  assert.deepEqual(
    read?.revisions?.map(({ observedAsOfBasis }) => observedAsOfBasis),
    ["retrieved", null],
  );
  assert.deepEqual(
    read?.revisions?.map(({ id, acts, follows }) => ({ id, acts, follows })),
    [
      { id: `${X}aR1`, acts: [`${X}pull`], follows: [] },
      { id: `${X}aR2`, acts: [`${X}entered`], follows: [`${X}aR1`] },
    ],
  );
});

test("a record carries the ladder's pick, here the latest observed, with its version (C2) and the entry it is in", async () => {
  const read = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).record(`${X}a`);
  assert.deepEqual(read?.current, { revision: `${X}aR2`, version: `${X}aV2` });
  assert.equal(read?.entry, named(`${X}a`));
});

test("counts give each kind's records, those with a current version, and its entries", async () => {
  assert.deepEqual((await reads(TWO_ALLERGIES_AND_AN_ENTRY)).counts(), [
    { kind: "allergy", records: 3, current: 3, entries: 3 },
  ]);
});

test("the clinical folder holds a file per kind, each record of it as the record call gives it", async () => {
  const read = await reads(TWO_ALLERGIES_AND_AN_ENTRY);
  const files = read.clinical();
  assert.deepEqual([...files.keys()], ["allergy.json"]);
  assert.deepEqual(files.get("allergy.json"), [
    read.record(`${X}a`),
    read.record(`${X}b`),
    read.record(`${X}c`),
  ]);
});

test("a record asked for without its history leaves the revisions out", async () => {
  const read = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).record(`${X}a`);
  assert.equal(read?.kind, "allergy");
  assert.equal(read?.revisions, undefined);
});

test("a record the pod does not hold is not found", async () => {
  assert.equal(
    (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).record(`${X}nothing`),
    undefined,
  );
});

test("a judgment naming a record, or a revision of it, is listed with it once, says which revision a Before puts earlier, and does not stand once withdrawn", async () => {
  const pod = await reads({
    ...TWO_ALLERGIES_AND_AN_ENTRY,
    "j.ttl": `:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a, :c ;
      prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-03T09:00:00Z"^^xsd:dateTime .
    :undo a prov:Activity ; prov:invalidated :same ; prov:wasAssociatedWith :alex .
    :within a cascade:Judgment ; cascade:verdict cascade:Before ; cascade:earlierMember :aR2 ; prov:hadMember :aR1, :aR2 ;
      prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-04T09:00:00Z"^^xsd:dateTime .
    :across a cascade:Judgment ; cascade:verdict cascade:Before ; cascade:earlierMember :bR1 ; prov:hadMember :bR1, :cR1 ;
      prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-05T09:00:00Z"^^xsd:dateTime .`,
  });
  const listed = (record: string) =>
    pod
      .record(`${X}${record}`)
      ?.judgments.map(({ id, verdict, stands, earlier }) => ({
        id,
        verdict: verdict?.replace(C, ""),
        stands,
        ...(earlier === undefined ? {} : { earlier }),
      }));
  const same = { id: `${X}same`, verdict: "Same", stands: false };
  const before = (id: string, earlier: string) => ({
    id: `${X}${id}`,
    verdict: "Before",
    stands: true,
    earlier: `${X}${earlier}`,
  });
  assert.deepEqual(listed("a"), [same, before("within", "aR2")]);
  assert.deepEqual(listed("b"), [before("across", "bR1")]);
  assert.deepEqual(listed("c"), [same, before("across", "bR1")]);

  // A record with three revisions, two Befores of its third and two Erroneous (one over a revision, one over the record and one): the
  // members, as references, tell them apart. Named as a pod names things, so that each has a reference.
  const u = (n: number, kind: string) =>
    `<urn:uuid:a000000${n}-0000-4000-8000-000000000000> a cascade:${kind}`;
  const named3 = await reads({
    "u.ttl": `${u(0, "AllergyOrIntolerance")} .
${[1, 2, 3].map((n) => `${u(n, "Revision")} ; cascade:revisionOf <urn:uuid:a0000000-0000-4000-8000-000000000000> ; cascade:observedAsOf "2026-03-0${n}T09:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-03-0${n}T09:00:05Z"^^xsd:dateTime .`).join("\n")}
${[
  ["b1", "Before", [1, 3]],
  ["b2", "Before", [2, 3]],
  ["e1", "Erroneous", [1]],
  ["e2", "Erroneous", [0, 2]],
]
  .map(
    ([id, verdict, members], index) =>
      `<urn:uuid:b000000${index}-0000-4000-8000-000000000000> a cascade:Judgment ; cascade:verdict cascade:${verdict} ;
  ${verdict === "Before" ? "cascade:earlierMember <urn:uuid:a0000003-0000-4000-8000-000000000000> ;" : ""}
  prov:hadMember ${(members as number[]).map((n) => `<urn:uuid:a000000${n}-0000-4000-8000-000000000000>`).join(", ")} ;
  prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-1${index}T09:00:00Z"^^xsd:dateTime . # ${String(id)}`,
  )
  .join("\n")}
<urn:uuid:b0000009-0000-4000-8000-000000000000> a cascade:Judgment ; cascade:verdict cascade:Erroneous ;
  prov:hadMember <urn:uuid:a0000001-0000-4000-8000-000000000000>, :unnamed ;
  prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-19T09:00:00Z"^^xsd:dateTime .`,
  });
  const rows = named3
    .record("urn:uuid:a0000000-0000-4000-8000-000000000000")
    ?.judgments.map(({ verdict, members }) => [
      verdict?.replace(C, ""),
      members,
    ]);
  assert.deepEqual(rows, [
    ["Before", ["revision:a00000010000", "revision:a00000030000"]],
    ["Before", ["revision:a00000020000", "revision:a00000030000"]],
    ["Erroneous", ["revision:a00000010000"]],
    ["Erroneous", ["allergy@r:a00000000000", "revision:a00000020000"]],
    ["Erroneous", undefined], // a member with no reference leaves members out
  ]);
});

test("an import counts the records it began and those it revised, and an entry session is listed beside it", async () => {
  const { items } = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).imports();
  assert.deepEqual(
    items.map(({ id, kind, adapter, added, changed }) => ({
      id,
      kind,
      adapter,
      added,
      changed,
    })),
    [
      {
        id: `${X}pull`,
        kind: "import",
        adapter: "fhir-r4",
        added: 2,
        changed: 0,
      },
      { id: `${X}entered`, kind: "entry", adapter: null, added: 1, changed: 1 },
    ],
  );
});

test("imports come a page at a time, the cursor taking up after the last", async () => {
  const pod = await reads(TWO_ALLERGIES_AND_AN_ENTRY);
  const first = pod.imports({ limit: 1 });
  assert.deepEqual(
    first.items.map(({ id }) => id),
    [`${X}pull`],
  );
  const second = pod.imports({ limit: 1, cursor: first.next ?? "" });
  assert.deepEqual(
    second.items.map(({ id }) => id),
    [`${X}entered`],
  );
  assert.equal(second.next, undefined);
});

test("imports come newest first when asked in descending order, the cursor taking up after the last", async () => {
  const pod = await reads(TWO_ALLERGIES_AND_AN_ENTRY);
  const first = pod.imports({ order: "desc", limit: 1 });
  assert.deepEqual(
    first.items.map(({ id }) => id),
    [`${X}entered`],
  );
  const second = pod.imports({
    order: "desc",
    limit: 1,
    cursor: first.next ?? "",
  });
  assert.deepEqual(
    second.items.map(({ id }) => id),
    [`${X}pull`],
  );
  assert.equal(second.next, undefined);
});

test("imports since a time leave out those that started before it", async () => {
  const { items } = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).imports({
    since: "2026-03-02",
  });
  assert.deepEqual(
    items.map(({ id }) => id),
    [`${X}entered`],
  );
});

test("one import lists each record it wrote, as added or changed", async () => {
  const read = (await reads(TWO_ALLERGIES_AND_AN_ENTRY)).import(`${X}entered`);
  assert.deepEqual(
    read?.records.map(({ record, arrived }) => ({ record, arrived })),
    [
      { record: `${X}a`, arrived: "changed" },
      { record: `${X}c`, arrived: "added" },
    ],
  );
});

test("an entry session lists the documents it used and none of the messages it used", async () => {
  const read = await reads({
    "a.ttl": `
:entered a prov:Activity, cascade:HandEntrySession ; prov:startedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime ;
  prov:used :bundle , :m1 .
:m1 a cascade:ConversationMessage ; dct:isPartOf :talk ; cascade:positionInConversation 1 ; rdf:value "Add it." ;
  prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-02T08:00:00Z"^^xsd:dateTime .
:a a cascade:AllergyOrIntolerance .
:aR1 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV1 ; prov:wasGeneratedBy :entered ;
  cascade:observedAsOf "2026-03-02T09:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .`,
  });
  assert.deepEqual(read.import(`${X}entered`)?.documents, [`${X}bundle`]);
  assert.deepEqual(
    read.imports().items.map(({ documents }) => documents),
    [[`${X}bundle`]],
  );
});

test("the message reads answer for one conversation, one thing or one message, and for none the pod does not hold", async () => {
  const store = await fixtureStore(
    "what-was-made-from-a-conversation-names-its-messages",
  );
  const read = new Reads(store.db);
  const ids = (rows: readonly { message: string }[]) =>
    rows.map(({ message }) => message.replace(X, ""));
  assert.deepEqual(ids(read.messages(`${X}wheezing`)), ["m2", "m3", "m5"]);
  assert.deepEqual(read.messages(`${X}elsewhere`), []);
  assert.deepEqual(
    read.conversations().map(({ conversation, messages, tookPart }) => ({
      conversation,
      messages,
      tookPart: tookPart.map((who) => who.replace(X, "")),
    })),
    [
      {
        conversation: `${X}wheezing`,
        messages: 3,
        tookPart: ["alex", "assistant"],
      },
    ],
  );
  assert.deepEqual(ids(read.madeFromMessages({ thing: `${X}suggestion` })), [
    "m2",
    "m3",
  ]);
  assert.deepEqual(
    read
      .madeFromMessages({ message: `${X}m5` })
      .map(({ thing, kind }) => ({ thing: thing.replace(X, ""), kind })),
    [
      { thing: "decline", kind: "judgment" },
      { thing: "question", kind: "note" },
    ],
  );
  assert.deepEqual(read.madeFromMessages({ message: `${X}m3` }).length, 1);
  assert.deepEqual(
    read.aiInvolvement({ thing: `${X}m2` }).map(({ kind, involvement }) => ({
      kind,
      involvement: involvement.replace(C, ""),
    })),
    [{ kind: "message", involvement: "AIGenerated" }],
  );
  assert.deepEqual(read.aiInvolvement({ thing: `${X}m3` }), []);
});

test("an import lists what its document held that the adapter did not carry, the place counted most first", async () => {
  // Expected as tests/fixtures/a-document-holds-two-fields-its-adapter-did-not-carry expects it.
  const store = newPodStore();
  for (const [path, triples] of await fixtureFiles(
    vocabulary.files,
    "a-document-holds-two-fields-its-adapter-did-not-carry",
  ))
    store.load(path, triples);
  assert.deepEqual(new Reads(store.db).import(`${X}import`)?.notCarried, [
    {
      document: `${X}allergy`,
      place: "Annotation/authorString",
      count: 2,
      first: "/reaction/0/note/0/authorString",
    },
    {
      document: `${X}allergy`,
      place: "AllergyIntolerance/onsetString",
      count: 1,
      first: "/onsetString",
    },
  ]);
});

const PROFILE = `:alex a cascade:Subject, prov:Person .
:about a cascade:Judgment ; cascade:verdict cascade:About ; prov:hadMember :profile ; cascade:subject :alex ;
  prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-01T09:00:00Z"^^xsd:dateTime .`;

test("a profile a standing About ties to the subject is counted as theirs (M2)", async () => {
  const [subject] = (await reads({ "s.ttl": PROFILE })).subjects();
  assert.deepEqual(
    subject?.profiles.map(({ id, counted }) => ({ id, counted })),
    [{ id: `${X}profile`, counted: true }],
  );
});

test("a person's standing NotAbout keeps a profile from the subject, whatever About counts (M2a)", async () => {
  const [subject] = (
    await reads({
      "s.ttl": `${PROFILE}
    :notAbout a cascade:Judgment ; cascade:verdict cascade:NotAbout ; prov:hadMember :profile ; cascade:subject :alex ;
      prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .`,
    })
  ).subjects();
  assert.equal(subject?.profiles[0]?.counted, false);
});

const CLOCK = `:skewed a prov:Activity, cascade:DocumentImport .
:r a cascade:Revision ; cascade:revisionOf :rec ; prov:wasGeneratedBy :skewed .
:rec a cascade:ProblemOrDiagnosis .
:finn a prov:Person .
:behind a cascade:FindingForReview ; oa:hasBody cascade:ClockBehind ; oa:hasTarget :r .`;

test("a finding that a writer's clock was behind waits on the person, naming its revision (A19)", async () => {
  assert.deepEqual((await reads({ "f.ttl": CLOCK })).review(), [
    {
      kind: "clock-behind",
      about: `${X}behind`,
      names: [{ iri: `${X}r`, is: "revision" }],
    },
  ]);
});

test("a person's acknowledgement of that kind naming the act answers the clock finding (A19)", async () => {
  const pod = await reads({
    "f.ttl": `${CLOCK}
    :ack a cascade:Judgment ; cascade:verdict cascade:Acknowledged ; cascade:answersWarningOfKind cascade:ClockBehind ;
      prov:hadMember :skewed ; prov:wasAttributedTo :finn .`,
  });
  assert.deepEqual(pod.review(), []);
});

test("an acknowledgement of another kind answers no clock finding (A19)", async () => {
  const pod = await reads({
    "f.ttl": `${CLOCK}
    :ack a cascade:Judgment ; cascade:verdict cascade:Acknowledged ;
      cascade:answersWarningOfKind cascade:MatcherJudgmentsNoLongerReached ;
      prov:hadMember :skewed ; prov:wasAttributedTo :finn .`,
  });
  assert.equal(pod.review().length, 1);
});

test("a person's judgment another withdrew waits on the person", async () => {
  const pod = await reads({
    "j.ttl": `:alex a prov:Person . :sam a prov:Person .
    :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a, :b ; prov:wasAttributedTo :alex .
    :undo a prov:Activity ; prov:invalidated :same ; prov:wasAssociatedWith :sam .`,
  });
  assert.deepEqual(pod.review(), [
    {
      kind: "withdrawn-by-another",
      about: `${X}same`,
      names: [
        { iri: `${X}a`, is: "record" },
        { iri: `${X}b`, is: "record" },
      ],
    },
  ]);
});

test("the audit records of one call id are found by the call id's index, and every record is listed without an id", () => {
  const store = newPodStore();
  const asked: string[] = [];
  const spy = new Proxy(store.db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql: string) => (asked.push(sql), target.prepare(sql))
        : Reflect.get(target, key).bind?.(target),
  });
  const audit = new Reads(spy);
  audit.audit({ callId: `${X}call` });
  audit.audit();
  const [byId, all] = asked.filter((sql) => sql.includes("write_audit_record"));
  const plan = (sql: string, ...values: string[]) =>
    store.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...values, null, null, null, null, 1)
      .map((row) => String(row["detail"]));
  assert.match(
    plan(byId!, "x").join("\n"),
    /USING INDEX write_audit_record_call/,
  );
  assert.doesNotMatch(plan(all!).join("\n"), /write_audit_record_call/);
});
