import assert from "node:assert/strict";
import { test } from "node:test";
import { Reads } from "../src/index.js";
import { EntryCalls, EntryRows, named, newPodStore } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { fixtureStore, workOutAll } from "./derived.js";
import { fixtureFiles, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";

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

test("an import and a record say what the adapter reported of each document, and that a document kept before does not say", async () => {
  // Expected as tests/fixtures/an-adapter-says-what-it-did-not-write expects it.
  const store = newPodStore();
  for (const [path, triples] of await fixtureFiles(
    vocabulary.files,
    "an-adapter-says-what-it-did-not-write",
  ))
    store.load(path, triples);
  const read = new Reads(store.db);
  const dose = {
    kind: "https://adapter.example/gaps#doseAndRateNotCarried",
    at: "/entry/0/resource/dosageInstruction/0/doseAndRate/1",
    value: "2 tablets",
    record: `${X}metformin`,
  };
  const other = {
    ...dose,
    at: "/entry/0/resource/dosageInstruction/1/doseAndRate/1",
    value: null,
  };
  const unreferenced = (gaps: unknown) =>
    JSON.parse(
      JSON.stringify(gaps, (key, value: unknown) =>
        /Ref$/.test(key) ? undefined : value,
      ),
    ) as unknown;
  assert.deepEqual(unreferenced(read.import(`${X}import`)?.adapterGaps), [
    {
      document: `${X}bundle`,
      gaps: [
        dose,
        other,
        {
          kind: "https://adapter.example/gaps#resourceTypeNotMapped",
          at: "/entry/1",
          value: null,
          record: null,
        },
      ],
    },
    { document: `${X}nothingLeftOut`, gaps: [] },
  ]);
  assert.deepEqual(unreferenced(read.import(`${X}earlier`)?.adapterGaps), [
    { document: `${X}beforeGapsWereKept`, gaps: null },
  ]);
  const record = read.record(`${X}metformin`, { include: ["adapterGaps"] });
  assert.deepEqual(unreferenced(record?.adapterGaps), [
    { document: `${X}bundle`, gaps: [dose, other] },
  ]);
  assert.equal(read.record(`${X}metformin`)?.adapterGaps, undefined);
  assert.throws(
    () => read.record(`${X}metformin`, { include: ["gaps" as "adapterGaps"] }),
    /adapterGaps/,
  );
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

const current = (record: string, type: string, said: string) =>
  `:${record} a ${type} . :${record}V prov:specializationOf :${record} ; ${said} .
  :${record}R a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}V ;
    cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const DESCRIBED = `@prefix foaf: <http://xmlns.com/foaf/0.1/> . @prefix vcard: <http://www.w3.org/2006/vcard/ns#> .
@prefix org: <http://www.w3.org/ns/org#> . ${PROFILE}
${current(
  "profile",
  "cascade:PatientProfile",
  `cascade:name :old, :legal ; cascade:address :home ; cascade:contactPoint :phone ; cascade:communication :spoken ;
    cascade:race :race ; cascade:tribalAffiliation :tribe ; cascade:contactParty :mum ; cascade:valueAbsentForReason :absent , :withheld ;
    dct:identifier "078-05-1120"^^<http://hl7.org/fhir/sid/us-ssn> ; cascade:dateOfBirth "1980-05-04"^^xsd:date ;
    cascade:birthSex "OTH"^^<http://terminology.hl7.org/CodeSystem/v3-NullFlavor> ; cascade:genderIdentityText "woman" ;
    cascade:maritalStatusText "Married" ; cascade:multipleBirth true ; cascade:birthOrder 2`,
)}
:legal a cascade:PersonName ; cascade:nameUse "official" ; foaf:givenName "Rosa" ; foaf:familyName "Lind" ; cascade:otherGivenNames "May" .
:old a cascade:PersonName ; cascade:nameUse "old" ; foaf:givenName "Rosa" ; foaf:familyName "Berg" .
:home a cascade:Address ; cascade:addressUse "home" ; vcard:street-address "1 Fern Way" ; vcard:postal-code "97301" .
:phone a cascade:ContactPoint ; cascade:contactPointSystem "phone" ; cascade:contactPointValue "555-0100" ; cascade:contactPointRank 1 .
:spoken a cascade:Communication ; dct:language "es" ; cascade:languagePreferred true .
:race a cascade:Race ; cascade:raceCode "2106-3"^^<urn:oid:2.16.840.1.113883.6.238> ; cascade:raceText "White" .
:tribe a cascade:TribalAffiliation ; cascade:tribalAffiliationText "Modoc Nation" ; cascade:tribalEnrolled false .
:mum a cascade:ContactParty ; cascade:relationshipToSubjectText "mother" ; cascade:name :mumName ; cascade:contactPoint :mumPhone .
:mumName a cascade:PersonName ; cascade:nameUse "official" ; foaf:name "Ada Berg" .
:mumPhone a cascade:ContactPoint ; cascade:contactPointValue "555-0199" .
:withheld a cascade:ValueAbsentForReason ; cascade:absentValueProperty cascade:sex ; cascade:absentReasonText "Prefers not to say" .
:absent a cascade:ValueAbsentForReason ; cascade:absentValueProperty cascade:deceased ; cascade:absentReasonCode <http://terminology.hl7.org/CodeSystem/data-absent-reason#asked-unknown> .
${current(
  "clinic",
  "cascade:Organization",
  `foaf:name "Larkspur Clinic" ; org:identifier "1234567893"^^<http://hl7.org/fhir/sid/us-npi> ;
    cascade:organizationTypeText "Hospital" ; cascade:address :clinicStreet`,
)}
:clinicStreet a cascade:Address ; vcard:locality "Salem" .`;

test("a patient profile's record gives what its current version says, each node as written, a contact party's apart, and no identifier unasked", async () => {
  const read = await reads({ "s.ttl": DESCRIBED });
  const profile = read.record(`${X}profile`)?.profile;
  assert.deepEqual(profile, {
    name: "Rosa Lind",
    names: [
      {
        node: `${X}legal`,
        use: "official",
        given: "Rosa",
        otherGiven: "May",
        family: "Lind",
      },
      { node: `${X}old`, use: "old", given: "Rosa", family: "Berg" },
    ],
    addresses: [
      {
        node: `${X}home`,
        use: "home",
        street: "1 Fern Way",
        postalCode: "97301",
      },
    ],
    contactPoints: [
      { node: `${X}phone`, system: "phone", value: "555-0100", rank: 1 },
    ],
    identifiersHeld: 1,
    birthDate: "1980-05-04",
    birthSex: [
      {
        system: "http://terminology.hl7.org/CodeSystem/v3-NullFlavor",
        code: "OTH",
      },
    ],
    genderIdentity: { texts: ["woman"] },
    race: [
      {
        node: `${X}race`,
        codes: [{ system: "urn:oid:2.16.840.1.113883.6.238", code: "2106-3" }],
        text: "White",
      },
    ],
    tribalAffiliations: [
      {
        node: `${X}tribe`,
        affiliation: { text: "Modoc Nation" },
        enrolled: false,
      },
    ],
    communications: [{ node: `${X}spoken`, language: "es", preferred: true }],
    maritalStatus: { text: "Married" },
    multipleBirth: true,
    birthOrder: 2,
    contactParties: [
      {
        node: `${X}mum`,
        relationshipTexts: ["mother"],
        names: [{ node: `${X}mumName`, use: "official", text: "Ada Berg" }],
        contactPoints: [{ node: `${X}mumPhone`, value: "555-0199" }],
      },
    ],
    notKnown: [
      {
        property: `${C}deceased`,
        reasons: [
          "http://terminology.hl7.org/CodeSystem/data-absent-reason#asked-unknown",
        ],
      },
      { property: `${C}sex`, reasons: [], words: ["Prefers not to say"] },
    ],
  });
  assert.doesNotMatch(
    JSON.stringify(read.record(`${X}profile`, { history: true })),
    /078-05-1120/,
  );
  assert.deepEqual(
    read.record(`${X}profile`, { include: ["identifiers"] })?.profile
      ?.identifiers,
    [{ system: "http://hl7.org/fhir/sid/us-ssn", value: "078-05-1120" }],
  );
  assert.throws(
    () => read.record(`${X}profile`, { include: ["ssn"] as never }),
    /include takes/,
  );
});

test("an organization's record gives its name, type and address, and its identifiers only when asked", async () => {
  const read = await reads({ "s.ttl": DESCRIBED });
  assert.deepEqual(read.record(`${X}clinic`)?.organization, {
    name: "Larkspur Clinic",
    addresses: [{ node: `${X}clinicStreet`, locality: "Salem" }],
    identifiersHeld: 1,
    type: { texts: ["Hospital"] },
  });
  assert.deepEqual(
    read.record(`${X}clinic`, { include: ["identifiers"] })?.organization
      ?.identifiers,
    [{ system: "http://hl7.org/fhir/sid/us-npi", value: "1234567893" }],
  );
});

test("a profile or an organization a judgment calls erroneous gives nothing it says", async () => {
  const read = await reads({
    "s.ttl": `${DESCRIBED}
    :wrong a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:hadMember :profile, :clinic ;
      prov:wasAttributedTo :alex ; prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .`,
  });
  assert.equal(read.record(`${X}profile`)?.profile, undefined);
  assert.equal(read.record(`${X}clinic`)?.organization, undefined);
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

// What a member of each kind says beyond its name and status: the fields of a condition, an allergy, a vaccination, a
// procedure and of every kind (the vocabulary's api/entry.schema.json), each in the source's words with its code beside it.

const SNOMED = "http://snomed.info/id/";
const OTHER = "urn:oid:2.16.840.1.113883.19.5.99999.9";
const ROOT = "urn:oid:2.16.840.1.113883.19.5.99999.2";
const BREAST_CANCER = `${SNOMED}254837009`;

/** A record of `kind`, its version saying `says`, and the revision that makes the version current. */
const stated = (name: string, kind: string, says: string) =>
  `:${name} a cascade:${kind} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const node = (version: string, step: string) => `<urn:x:${version}#${step}>`;
const age = (of: string, value: string, more = "") =>
  `${of} cascade:decimalValue ${value}.0 ; cascade:writtenValue "${value}" ; cascade:ucumUnit "a" ${more} .`;

const CONDITION = `${stated(
  "condition",
  "ProblemOrDiagnosis",
  `cascade:conditionName "Breast cancer" ; cascade:snomedCode <${BREAST_CANCER}> ;
   cascade:conditionCategory "problem-list-item" , "health-concern" ;
   cascade:conditionTypeText "Problem" ; cascade:conditionTypeCode <${SNOMED}55607006> ;
   cascade:conditionSeverityText "Severe" ; cascade:conditionSeverityCode <${SNOMED}24484000> ;
   cascade:conditionSeverityCodeInOtherSystem "3"^^<${OTHER}> ;
   cascade:bodySiteText "Left breast" , "Left axilla" ; cascade:bodySiteCode <${SNOMED}80248007> ;
   dct:identifier "COND-1"^^<${ROOT}> ;
   cascade:addedNoteText "Seen again in May" , "Asked about it" ;
   cascade:stage ${node("conditionV", "stage-a")} ; cascade:evidence ${node("conditionV", "evidence-a")} ;
   cascade:ageAtOnset ${node("conditionV", "age-at-onset-a")} ;
   cascade:ageAtOnsetRangeLow ${node("conditionV", "low-a")} ; cascade:ageAtOnsetRangeHigh ${node("conditionV", "high-a")} ;
   cascade:onsetPeriodStart "2019"^^xsd:gYear ; cascade:onsetPeriodEnd "2020-03"^^xsd:gYearMonth ;
   cascade:onsetText "around her second pregnancy" ;
   cascade:abatementPeriodStart "2022-01-05"^^xsd:date ; cascade:abatementText "after surgery"`,
)}
  ${node("conditionV", "stage-a")} cascade:stageSummaryText "Stage IIA" ; cascade:stageSummaryCode <${SNOMED}258215001> ;
    cascade:stageTypeText "Clinical" ; cascade:stageTypeCodeInOtherSystem "c"^^<${OTHER}> ;
    cascade:stageAssessment :observed , :notSent .
  ${node("conditionV", "evidence-a")} cascade:evidenceText "Lump" , "Skin dimpling" ;
    cascade:evidenceCode <${SNOMED}89164003> ; cascade:evidenceDetail :notSent .
  ${age(node("conditionV", "age-at-onset-a"), "42", '; cascade:unitText "years" ; cascade:quantityComparator "<"')}
  ${age(node("conditionV", "low-a"), "40")} ${age(node("conditionV", "high-a"), "45")}
  ${stated("observed", "Observation", 'cascade:testName "Biopsy" ; dct:identifier "A-77"')}`;

const ALLERGY = `${stated(
  "allergy",
  "AllergyOrIntolerance",
  `cascade:allergenName "Penicillin" ; cascade:allergyCategory "medication" , "biologic" ;
   cascade:ageAtAbatement ${node("allergyV", "age-a")} ; cascade:abatementText "outgrown" ;
   cascade:onsetText "childhood" ; cascade:reaction ${node("allergyV", "reaction-a")}`,
)}
  ${age(node("allergyV", "age-a"), "12")}
  ${node("allergyV", "reaction-a")} cascade:reactionManifestationText "Hives" ;
    cascade:reactionSubstanceText "Amoxicillin" ;
    cascade:reactionSubstanceCode <https://ns.cascadeprotocol.org/codes/rxnorm/723> ;
    cascade:reactionExposureRouteText "Oral" ; cascade:reactionExposureRouteCode <${SNOMED}26643006> ;
    cascade:abatementDate "1999-06-02"^^xsd:date .`;

const VACCINATION = `${stated(
  "vaccination",
  "Vaccination",
  `cascade:vaccineName "Influenza" ; cascade:workflowStatus "not-done" ;
   dct:identifier "IMM-2"^^<${ROOT}> , "IMM-1"^^<${ROOT}> ;
   cascade:reasonCode <${SNOMED}195662009> ; cascade:reasonText "Work requirement" , "Seasonal" ;
   cascade:statusReasonText "Patient objection" ; cascade:statusReasonCode <${SNOMED}105480006> ;
   cascade:bodySiteText "Left deltoid" ; cascade:bodySiteCode <${SNOMED}368208006> ;
   cascade:vaccineExpirationDate "2027-01-31"^^xsd:date ;
   cascade:vaccinationRouteText "Intramuscular" ; cascade:vaccinationRouteCode <${SNOMED}78421000> ;
   cascade:vaccinationRouteCodeInOtherSystem "C28161"^^<${OTHER}> ;
   cascade:subpotent false ; cascade:subpotentReasonText "Partial dose" , "Cold chain break" ;
   cascade:reportOriginText "Parent's recall" ;
   cascade:vaccinationOccurrenceText "the autumn after he started school" ;
   cascade:protocolApplied ${node("vaccinationV", "protocol-applied-a")} , ${node("vaccinationV", "protocol-applied-b")} ;
   cascade:vaccinationReaction ${node("vaccinationV", "vaccination-reaction-a")}`,
)}
  ${node("vaccinationV", "protocol-applied-a")} cascade:doseNumber 2 ; cascade:protocolSeries "Primary series" ;
    cascade:seriesDoses 3 ; cascade:targetDiseaseText "Influenza" ; cascade:targetDiseaseCode <${SNOMED}6142004> .
  ${node("vaccinationV", "protocol-applied-b")} cascade:doseNumber "booster" ; cascade:seriesDoses "yearly" .
  ${node("vaccinationV", "vaccination-reaction-a")} cascade:vaccinationReactionDate "2026-10-02"^^xsd:date ;
    cascade:vaccinationReactionDetail :observed ; cascade:vaccinationReactionReported true ;
    cascade:reactionManifestationText "Fever" ; cascade:reactionManifestationCode <${SNOMED}386661006> ;
    cascade:reactionManifestationCodeInOtherSystem "F"^^<${OTHER}> .`;

const PROCEDURE = `${stated(
  "procedure",
  "MedicalProcedure",
  `cascade:procedureName "Knee replacement" ; cascade:reasonText "Arthritis" ; cascade:reasonCondition :condition ;
   cascade:statusReasonText "Infection" ; cascade:bodySiteText "Patella" , "Left knee" ;
   cascade:procedureOutcomeText "Successful" ; cascade:procedureOutcomeCode <${SNOMED}385669000> ;
   cascade:procedureComplicationText "Bleeding" , "Fever" ; cascade:procedureComplicationCondition :condition ;
   cascade:procedureFollowUpText "Remove sutures" ; cascade:procedureMethodText "Open" ;
   cascade:procedureUsedText "Implant" ; cascade:procedureUsedCode <${SNOMED}304120007> ;
   cascade:procedureCategory "387713003"^^<http://snomed.info/sct> ;
   cascade:focalDevice ${node("procedureV", "focal-device-a")} ; cascade:procedureReport :notSent ;
   cascade:ageAtProcedureRangeLow ${node("procedureV", "age-a")} ; cascade:procedurePerformedText "during the winter"`,
)}
  ${node("procedureV", "focal-device-a")} cascade:focalDeviceActionText "Implanted" ;
    cascade:focalDeviceText "Knee prosthesis" ; cascade:focalDeviceLink "Device/123"^^xsd:anyURI .
  ${age(node("procedureV", "age-a"), "61")}`;

const LOINC = "http://loinc.org/";
const quantity = (of: string, value: string) =>
  `${of} cascade:decimalValue ${value}.0 ; cascade:writtenValue "${value}" ; cascade:ucumUnit "a" .`;

const MEDICATION = `${stated(
  "medication",
  "PrescribedOrReportedMedication",
  `cascade:drugName "Amlodipine" ; cascade:prescribedOrReported "prescribed" ;
   cascade:medicationFormText "Tablet" ; cascade:medicationFormCode <${SNOMED}385055001> ;
   cascade:ingredient ${node("medicationV", "ingredient-a")} ; cascade:batch ${node("medicationV", "batch-a")} ;
   cascade:medicationPackageAmountNumerator ${node("medicationV", "package-a")} ;
   cascade:medicationCategory "community"^^<${OTHER}> ; cascade:medicationRequestPriority "urgent" ;
   cascade:requestedSubstitution ${node("medicationV", "requested-a")} ;
   cascade:dispenseRequest ${node("medicationV", "request-a")}`,
)}
  ${node("medicationV", "ingredient-a")} cascade:ingredientText "Amlodipine besylate" ; cascade:ingredientIsActive true ;
    cascade:ingredientStrengthNumerator ${node("medicationV", "strength-a")} .
  ${quantity(node("medicationV", "strength-a"), "5")}
  ${node("medicationV", "batch-a")} cascade:batchLotNumber "A1" ; cascade:batchExpirationDate "2027-05"^^xsd:gYearMonth .
  ${quantity(node("medicationV", "package-a"), "30")}
  ${node("medicationV", "requested-a")} cascade:substitutionAllowed true ; cascade:substitutionReasonText "Formulary" .
  ${node("medicationV", "request-a")} cascade:dispenseInterval ${node("medicationV", "interval-a")} ;
    cascade:initialFill ${node("medicationV", "fill-a")} .
  ${quantity(node("medicationV", "interval-a"), "1")}
  ${node("medicationV", "fill-a")} cascade:initialFillDuration ${node("medicationV", "fill-duration-a")} ;
    cascade:initialFillQuantity ${node("medicationV", "fill-quantity-a")} .
  ${quantity(node("medicationV", "fill-duration-a"), "2")} ${quantity(node("medicationV", "fill-quantity-a"), "60")}
  ${stated(
    "dispense",
    "MedicationDispense",
    `cascade:drugName "Amlodipine" ; cascade:dispensedSubstitution ${node("dispenseV", "dispensed-a")}`,
  )}
  ${node("dispenseV", "dispensed-a")} cascade:wasSubstituted false ; cascade:substitutionTypeText "None" ;
    cascade:substitutionReasonText "Prescriber" , "Out of stock" .`;

/** A kept source document with the identifier `value` under `ROOT`, one `named` record's version was read from. */
const kept = (name: string, named: string, value: string, more = "") =>
  `:${name} pav:retrievedOn "2026-01-01T00:00:00Z"^^xsd:dateTime ; dct:identifier "${value}"^^<${ROOT}> ${more} .
   :${named}R prov:wasDerivedFrom :${name} .`;

// What a note replaces has a short reference only under a name of one of the reference forms.
const OLD = "urn:uuid:0d1a9c3e-5b24-4f6a-9e10-7c2d8b4a6f11";
const OLD_DOCUMENT =
  "ni:///sha-256;L7Aq5iaUc_UqFtztmg97xtu1_5BAox3JtpOGELZzQww";

// Two held documents of one identifier, each under a name that has a short reference of its own.
const TWICE_A = "ni:///sha-256;LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ";
const TWICE_B = "ni:///sha-256;n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg";

const NOTES = `${stated(
  "note",
  "ClinicalNoteOrDocument",
  `cascade:noteTitle "Discharge summary" ; cascade:noteOrDocumentCategory "clinical-note"^^<${OTHER}> ;
   cascade:documentedActText "Admission" ; cascade:facilityTypeCode <${SNOMED}22232009> ;
   cascade:practiceSettingText "Cardiology" ;
   dct:replaces <${OLD}> ; cascade:appends :never ;
   cascade:replacesDocumentIdentifier "OLD-1"^^<${ROOT}> ;
   cascade:appendsToDocumentIdentifier "TWICE"^^<${ROOT}>`,
)}
  ${stated(
    "old",
    "ClinicalNoteOrDocument",
    `cascade:noteTitle "Draft" ; dct:identifier "OLD-NOTE"^^<${ROOT}> ;
     dct:replaces <${OLD}> ; cascade:appendsToDocumentIdentifier "OLD-NOTE"^^<${ROOT}>`,
  ).replace(/:old\b/g, `<${OLD}>`)}
  ${stated("other", "ClinicalNoteOrDocument", 'cascade:noteTitle "Other"')}
  ${kept(
    "document",
    "note",
    "DOC-1",
    `; dct:title "Summary of care" ; dct:language "en-US" ; pav:version "2" ;
     cascade:documentSetIdentifier "SET-1"^^<${ROOT}> ;
     cascade:noteOrDocumentTypeCode <${LOINC}34133-9> ; cascade:documentedActText "Admission" ;
     cascade:replacesDocumentIdentifier "OLD-NOTE"^^<${ROOT}>`,
  )}
  <${OLD_DOCUMENT}> pav:retrievedOn "2026-01-01T00:00:00Z"^^xsd:dateTime ; dct:identifier "OLD-1"^^<${ROOT}> .
  ${kept("twiceA", "old", "TWICE").replace(/:twiceA\b/g, `<${TWICE_A}>`)}
  ${kept("twiceB", "other", "TWICE").replace(/:twiceB\b/g, `<${TWICE_B}>`)}`;

const FAMILY = `${stated(
  "mother",
  "FamilyMemberHistory",
  `cascade:familyHistoryStatus "partial" ; cascade:relationshipToSubjectText "Mother" ;
   cascade:relationshipToSubject <${SNOMED}72705000> , "MTH"^^<${OTHER}> ;
   <http://xmlns.com/foaf/0.1/name> "Joan" ; cascade:birthSex "F"^^<${OTHER}> ;
   cascade:administrativeGender "female" ; cascade:dateOfBirth "1950"^^xsd:gYear ;
   cascade:relativeAge ${node("motherV", "relative-age-a")} ; cascade:relativeAgeIsEstimated true ;
   cascade:deceased true ; cascade:dateOfDeath "2001-03-04"^^xsd:date ;
   cascade:ageAtDeathRangeLow ${node("motherV", "death-low-a")} ; cascade:deceasedText "in her fifties" ;
   cascade:familyMemberCondition ${node("motherV", "condition-a")} , ${node("motherV", "condition-b")}`,
)}
  ${quantity(node("motherV", "relative-age-a"), "50")} ${quantity(node("motherV", "death-low-a"), "50")}
  ${node("motherV", "condition-a")} cascade:familyConditionText "Breast cancer" ;
    cascade:familyConditionCode <${BREAST_CANCER}> ; cascade:familyConditionOutcomeText "Died of it" ;
    cascade:contributedToDeath true ; cascade:onsetText "in her forties" ;
    cascade:ageAtOnset ${node("motherV", "onset-a")} ; cascade:addedNoteText "Treated" .
  ${quantity(node("motherV", "onset-a"), "45")}
  ${node("motherV", "condition-b")} cascade:familyConditionText "Migraine" .
  ${stated(
    "uncle",
    "FamilyMemberHistory",
    `cascade:familyHistoryStatus "health-unknown" ; cascade:relationshipToSubjectText "Uncle" ;
     cascade:valueAbsentForReason ${node("uncleV", "absent-a")} , ${node("uncleV", "absent-b")}`,
  )}
  ${node("uncleV", "absent-a")} cascade:absentValueProperty cascade:familyMemberCondition ;
    cascade:absentReasonCode <${SNOMED}261665006> .
  ${node("uncleV", "absent-b")} cascade:absentValueProperty cascade:dateOfBirth ;
    cascade:absentReasonText "Adopted, records sealed" .
  ${stated(
    "mistake",
    "FamilyMemberHistory",
    'cascade:familyHistoryStatus "entered-in-error" ; cascade:relationshipToSubjectText "Aunt"',
  )}`;

async function kinds() {
  const store = newPodStore();
  store.load(
    "kinds.ttl",
    await parsed(
      `${PREFIXES}:subject a cascade:Subject . ${CONDITION} ${ALLERGY} ${VACCINATION} ${PROCEDURE}
       ${MEDICATION} ${NOTES} ${FAMILY}`,
      "kinds.ttl",
    ),
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return store;
}

/** The member of the record `name` of an entries page asked with its members, and the entry it is in. */
function memberOf(
  store: Awaited<ReturnType<typeof kinds>>,
  name: string,
  fields?: readonly string[],
): { member: Record<string, unknown>; entry: Record<string, unknown> } {
  const include =
    fields === undefined ? "members" : { name: "members", fields };
  const page = new EntryCalls(store.db, meanings).entries({
    include: [include as "members"],
    limit: 100,
  });
  for (const item of page.items as unknown as Record<string, unknown>[])
    for (const member of item["members"] as Record<string, unknown>[])
      if (member["record"] === `${X}${name}`) return { member, entry: item };
  return assert.fail(`no entry holds ${name}`);
}

/** The keys of `member` that `expected` names, each as the member gives it, without the short references. */
function picked(
  member: Record<string, unknown>,
  expected: Record<string, unknown>,
): Record<string, unknown> {
  const plain = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(plain)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "ref")
              .map(([key, each]) => [key, plain(each)]),
          )
        : value;
  return Object.fromEntries(
    Object.keys(expected).map((key) => [key, plain(member[key])]),
  );
}

const linked = (name: string) => ({ record: `${X}${name}` });

test("a condition's member gives its severity, type, stages, evidence, body sites, identifiers, notes and every time its source gave as no date", async () => {
  const expected = {
    conditionSeverity: {
      text: "Severe",
      codes: [`${SNOMED}24484000`],
      codesInOtherSystem: [{ system: OTHER, code: "3" }],
    },
    conditionType: { text: "Problem", codes: [`${SNOMED}55607006`] },
    stages: [
      {
        node: `${X}conditionV#stage-a`,
        summary: { text: "Stage IIA", codes: [`${SNOMED}258215001`] },
        type: {
          text: "Clinical",
          codesInOtherSystem: [{ system: OTHER, code: "c" }],
        },
        assessments: [linked("notSent"), linked("observed")],
      },
    ],
    evidence: [
      {
        node: `${X}conditionV#evidence-a`,
        code: {
          texts: ["Lump", "Skin dimpling"],
          codes: [`${SNOMED}89164003`],
        },
        details: [linked("notSent")],
      },
    ],
    bodySites: {
      texts: ["Left axilla", "Left breast"],
      codes: [`${SNOMED}80248007`],
    },
    bodySite: undefined,
    identifiers: [{ system: ROOT, value: "COND-1" }],
    addedNoteTexts: ["Asked about it", "Seen again in May"],
    statedOnset: {
      age: { value: "42", unit: "a", unitText: "years", comparator: "<" },
      ageRange: {
        low: { value: "40", unit: "a" },
        high: { value: "45", unit: "a" },
      },
      period: { start: "2019", end: "2020-03" },
      text: "around her second pregnancy",
    },
    statedAbatement: {
      period: { start: "2022-01-05" },
      text: "after surgery",
    },
  };
  const store = await kinds();
  const { member, entry } = memberOf(store, "condition");
  assert.deepEqual(picked(member, expected), expected);
  assert.equal(entry["date"], undefined, "no time but a date dates an entry");
  // Every category is listed, neither picked.
  const [both] = new EntryCalls(store.db).entries({
    kind: "condition",
    fields: ["conditionCategory"],
  }).items as unknown as { conditionCategory: string[] }[];
  assert.deepEqual(both?.conditionCategory, [
    "health-concern",
    "problem-list-item",
  ]);
  // A result's identifier whose source stated no system has none.
  assert.deepEqual(memberOf(store, "observed").member["identifiers"], [
    { value: "A-77" },
  ]);
  // Named in `fields`, the identifiers alone.
  const asked = memberOf(store, "condition", ["identifier"]).member;
  assert.deepEqual(asked["identifiers"], expected.identifiers);
  assert.equal(asked["stages"], undefined);
});

test("an allergy's member gives its stated times and each reaction's substance, exposure route and end", async () => {
  const store = await kinds();
  const { member, entry } = memberOf(store, "allergy");
  const expected = {
    statedOnset: { text: "childhood" },
    statedAbatement: { age: { value: "12", unit: "a" }, text: "outgrown" },
    reactions: [
      {
        node: `${X}allergyV#reaction-a`,
        manifestationTexts: ["Hives"],
        substance: {
          text: "Amoxicillin",
          codes: ["https://ns.cascadeprotocol.org/codes/rxnorm/723"],
        },
        exposureRoute: { text: "Oral", codes: [`${SNOMED}26643006`] },
        abatement: "1999-06-02",
      },
    ],
  };
  assert.deepEqual(picked(member, expected), expected);
  assert.equal(entry["date"], undefined);
});

test("a reaction says it ended on a date unknown for the null flavor UNK alone", async () => {
  const codes = "https://ns.cascadeprotocol.org/codes/";
  for (const [reason, abatement] of [
    ["nullflavor/UNK", "date unknown"],
    ["nullflavor/NI", undefined],
    ["nullflavor/NA", undefined],
    ["nullflavor/PINF", undefined],
    ["data-absent-reason/masked", undefined],
    ["data-absent-reason/not-applicable", undefined],
    ["data-absent-reason/unknown", undefined],
  ] as const) {
    const store = newPodStore();
    store.load(
      "kinds.ttl",
      await parsed(
        `${PREFIXES}:subject a cascade:Subject . ${stated(
          "allergy",
          "AllergyOrIntolerance",
          `cascade:allergenName "Penicillin" ; cascade:reaction ${node("allergyV", "reaction-a")}`,
        )}
         ${node("allergyV", "reaction-a")} cascade:reactionManifestationText "Hives" ;
           cascade:valueAbsentForReason ${node("allergyV", "absent")} .
         ${node("allergyV", "absent")} cascade:absentValueProperty cascade:abatementDate ;
           cascade:absentReasonCode <${codes}${reason}> .`,
        "kinds.ttl",
      ),
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    new ShortReferences(store.db).workOut(0);
    const [shown] = memberOf(store, "allergy").member["reactions"] as {
      abatement?: string;
    }[];
    assert.equal(shown?.abatement, abatement, reason);
  }
});

test("a vaccination's member gives its route, expiry, subpotency, protocols, reactions, reasons and report origin", async () => {
  const expected = {
    identifiers: [
      { system: ROOT, value: "IMM-1" },
      { system: ROOT, value: "IMM-2" },
    ],
    reason: {
      texts: ["Seasonal", "Work requirement"],
      codes: [`${SNOMED}195662009`],
    },
    statusReason: {
      texts: ["Patient objection"],
      codes: [`${SNOMED}105480006`],
    },
    bodySite: { text: "Left deltoid", codes: [`${SNOMED}368208006`] },
    bodySites: undefined,
    vaccineExpirationDate: "2027-01-31",
    route: {
      text: "Intramuscular",
      codes: [`${SNOMED}78421000`],
      codesInOtherSystem: [{ system: OTHER, code: "C28161" }],
    },
    subpotent: false,
    subpotentReason: { texts: ["Cold chain break", "Partial dose"] },
    reportOrigin: { text: "Parent's recall" },
    occurrenceText: "the autumn after he started school",
    protocolsApplied: [
      {
        node: `${X}vaccinationV#protocol-applied-a`,
        doseNumber: 2,
        series: "Primary series",
        seriesDoses: 3,
        targetDisease: {
          texts: ["Influenza"],
          codes: [`${SNOMED}6142004`],
        },
      },
      {
        node: `${X}vaccinationV#protocol-applied-b`,
        doseNumber: "booster",
        seriesDoses: "yearly",
      },
    ],
    vaccinationReactions: [
      {
        node: `${X}vaccinationV#vaccination-reaction-a`,
        date: "2026-10-02",
        detail: linked("observed"),
        reported: true,
        manifestationTexts: ["Fever"],
        manifestationCodes: [`${SNOMED}386661006`],
        manifestationCodesInOtherSystem: [{ system: OTHER, code: "F" }],
      },
    ],
    reactions: undefined,
  };
  const { member } = memberOf(await kinds(), "vaccination");
  assert.deepEqual(picked(member, expected), expected);
  assert.equal(member["status"], "not-done");
});

test("a procedure's member gives its outcome, complications, devices, reports and when it was performed in words", async () => {
  const expected = {
    reason: { texts: ["Arthritis"], conditions: [linked("condition")] },
    statusReason: { texts: ["Infection"] },
    bodySites: { texts: ["Left knee", "Patella"] },
    outcome: { text: "Successful", codes: [`${SNOMED}385669000`] },
    complication: { texts: ["Bleeding", "Fever"] },
    complicationConditions: [linked("condition")],
    followUp: { texts: ["Remove sutures"] },
    procedureMethod: { texts: ["Open"] },
    usedItems: { texts: ["Implant"], codes: [`${SNOMED}304120007`] },
    procedureCategories: [
      { system: "http://snomed.info/sct", code: "387713003" },
    ],
    focalDevices: [
      {
        node: `${X}procedureV#focal-device-a`,
        action: { text: "Implanted" },
        text: "Knee prosthesis",
        link: "Device/123",
      },
    ],
    reports: [linked("notSent")],
    statedPerformed: {
      ageRange: { low: { value: "61", unit: "a" } },
      text: "during the winter",
    },
  };
  const store = await kinds();
  const { member } = memberOf(store, "procedure");
  assert.deepEqual(picked(member, expected), expected);
  // The report the source named and did not send says so where its value is shown.
  const report = (
    member["fields"] as { field: string; valueLabel?: string }[]
  ).find(({ field }) => field === `${C}procedureReport`);
  assert.equal(
    report?.valueLabel,
    "a report the source named and did not send",
  );
});

test("a medication says its product and what the prescriber allows, and a dispense what was done", async () => {
  const store = await kinds();
  const request = {
    medicationForm: { text: "Tablet", codes: [`${SNOMED}385055001`] },
    ingredients: [
      {
        node: `${X}medicationV#ingredient-a`,
        item: { text: "Amlodipine besylate" },
        isActive: true,
        strength: { numerator: { value: "5", unit: "a" } },
      },
    ],
    batch: {
      node: `${X}medicationV#batch-a`,
      lotNumber: "A1",
      expirationDate: "2027-05",
    },
    packageAmount: { numerator: { value: "30", unit: "a" } },
    medicationCategories: [{ system: OTHER, code: "community" }],
    requestPriority: "urgent",
    requestedSubstitution: {
      node: `${X}medicationV#requested-a`,
      allowed: true,
      reason: { text: "Formulary" },
    },
    dispensedSubstitution: undefined,
    dispenseInterval: { value: "1", unit: "a" },
    initialFill: {
      node: `${X}medicationV#fill-a`,
      duration: { value: "2", unit: "a" },
      quantity: { value: "60", unit: "a" },
    },
  };
  assert.deepEqual(
    picked(memberOf(store, "medication").member, request),
    request,
  );
  const handed = {
    requestedSubstitution: undefined,
    dispensedSubstitution: {
      node: `${X}dispenseV#dispensed-a`,
      wasSubstituted: false,
      type: { text: "None" },
      reason: { texts: ["Out of stock", "Prescriber"] },
    },
  };
  assert.deepEqual(picked(memberOf(store, "dispense").member, handed), handed);
});

test("a note says what it replaces and adds to, by record or by the identifier one held document has, and its kept document its own header", async () => {
  const store = await kinds();
  const identifier = (value: string) => ({ system: ROOT, value });
  const note = {
    noteCategories: [{ system: OTHER, code: "clinical-note" }],
    documentedActs: { texts: ["Admission"] },
    facilityType: { codes: [`${SNOMED}22232009`] },
    practiceSetting: { text: "Cardiology" },
    replaces: [{ record: OLD }, { identifier: identifier("OLD-1") }],
    appends: [linked("never"), { identifier: identifier("TWICE") }],
  };
  const { member } = memberOf(store, "note");
  assert.deepEqual(picked(member, note), note);
  const refs = (links: unknown) =>
    (links as { ref?: string }[]).map(({ ref }) => ref?.split(":")[0]);
  // A record the pod does not hold has no reference, and neither does an identifier two documents have.
  assert.deepEqual(refs(member["replaces"]), ["note@r", "doc"]);
  assert.deepEqual(refs(member["appends"]), [undefined, undefined]);
  const label = (member["fields"] as { field: string; valueLabel?: string }[])
    .filter(({ field }) => field === `${C}appends`)
    .map(({ valueLabel }) => valueLabel);
  assert.deepEqual(label, ["a document this pod does not have"]);

  const header = {
    title: "Summary of care",
    language: "en-US",
    version: "2",
    identifiers: [identifier("DOC-1")],
    setIdentifier: identifier("SET-1"),
    type: { codes: [`${LOINC}34133-9`] },
    documentedActs: { texts: ["Admission"] },
    replaces: [{ identifier: identifier("OLD-NOTE") }],
  };
  const noted = new EntryCalls(store.db, meanings)
    .entries({ include: ["members", "from"], limit: 100 })
    .items.flatMap(({ members }) => members ?? [])
    .find(({ record }) => record === `${X}note`);
  const [document] = noted?.from?.documents ?? [];
  assert.deepEqual(picked({ ...document }, header), header);
  assert.equal(document?.replaces?.[0]?.ref?.split(":")[0], "note@r");
  // A record that names itself, by record or by identifier, gets no reference to itself.
  const old = new EntryCalls(store.db, meanings)
    .entries({ include: ["members"], limit: 100 })
    .items.flatMap(({ members }) => members ?? [])
    .find(({ record }) => record === OLD);
  assert.deepEqual(old?.replaces, [{ record: OLD }]);
  assert.deepEqual(old?.appends, [{ identifier: identifier("OLD-NOTE") }]);
});

test("a relative's history is read as the relative's alone, and one entered in error is left out", async () => {
  const store = await kinds();
  const years = (value: string) => ({ value, unit: "a" });
  const mother = {
    familyHistoryStatus: "partial",
    relationship: {
      text: "Mother",
      codes: [`${SNOMED}72705000`],
      codesInOtherSystem: [{ system: OTHER, code: "MTH" }],
    },
    relativeName: "Joan",
    birthSex: [{ system: OTHER, code: "F" }],
    administrativeGender: "female",
    born: { date: "1950" },
    relativeAge: { age: years("50"), estimated: true },
    deceased: true,
    dateOfDeath: "2001-03-04",
    ageAtDeath: { ageRange: { low: years("50") } },
    deceasedText: "in her fifties",
    conditions: [
      {
        node: `${X}motherV#condition-a`,
        condition: { text: "Breast cancer", codes: [BREAST_CANCER] },
        outcome: { text: "Died of it" },
        contributedToDeath: true,
        onset: { age: years("45"), text: "in her forties" },
        addedNoteTexts: ["Treated"],
      },
      {
        node: `${X}motherV#condition-b`,
        condition: { text: "Migraine" },
      },
    ],
    notKnown: undefined,
    identifiers: undefined,
  };
  const { member, entry } = memberOf(store, "mother");
  assert.deepEqual(picked(member, mother), mother);
  assert.deepEqual(
    [entry["name"], entry["date"], entry["status"]],
    ["Mother", undefined, undefined],
  );
  const unknown = {
    familyHistoryStatus: "health-unknown",
    conditions: undefined,
    notKnown: [
      {
        property: `${C}dateOfBirth`,
        reasons: [],
        words: ["Adopted, records sealed"],
      },
      {
        property: `${C}familyMemberCondition`,
        reasons: [`${SNOMED}261665006`],
      },
    ],
  };
  assert.deepEqual(picked(memberOf(store, "uncle").member, unknown), unknown);

  const calls = new EntryCalls(store.db, meanings);
  const conditions = calls.entries({ kind: "condition", fields: ["codes"] });
  assert.deepEqual(
    conditions.items.map(({ name }) => name),
    ["Breast cancer"],
    "a relative's condition is never one of the person's",
  );
  assert.deepEqual(
    calls.entries({ q: "Breast" }).items.map(({ name }) => name),
    ["Breast cancer"],
  );
  assert.deepEqual(
    calls
      .entries({ kind: "family-history" })
      .items.map(({ name }) => name)
      .sort(),
    ["Mother", "Uncle"],
  );
  assert.deepEqual(
    new Reads(store.db).leftOut().map(({ record, reason }) => [record, reason]),
    [[`${X}mistake`, `${C}EnteredInErrorAtSource`]],
  );
});

test("the pod's subject is read without their identifiers, saying so, and with each and its system when asked", async () => {
  const store = newPodStore();
  store.load(
    "profile.ttl",
    await parsed(
      `${PREFIXES}:subject a cascade:Subject . :person a prov:Person .
       :profile a cascade:PatientProfile .
       :profileV prov:specializationOf :profile ; cascade:contactParty :mum ;
         dct:identifier "078-05-1120"^^<http://hl7.org/fhir/sid/us-ssn> .
       :mum cascade:name :mum-name . :mum-name <http://xmlns.com/foaf/0.1/givenName> "Ann" .
       :profileR a cascade:Revision ; cascade:revisionOf :profile ; cascade:version :profileV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
       :about a cascade:Judgment ; cascade:verdict cascade:About ; prov:hadMember :profile ; cascade:subject :subject ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
      "profile.ttl",
    ),
  );
  workOutAll(store);
  const calls = new EntryCalls(store.db);
  const IDENTIFIER = "http://purl.org/dc/terms/identifier";
  const identifiers = (facts: ReturnType<EntryCalls["personFacts"]>) =>
    facts
      .filter(({ field }) => field === IDENTIFIER)
      .map(({ value, system, leftOut }) => ({ value, system, leftOut }));
  const unasked = calls.personFacts();
  assert.deepEqual(identifiers(unasked), [
    { value: "", system: undefined, leftOut: true },
  ]);
  assert.doesNotMatch(JSON.stringify(unasked), /078-05-1120/);
  assert.deepEqual(
    unasked
      .filter(({ value }) => value === "Ann")
      .map(({ field, part }) => [part, field]),
    [["contactParty/name", "http://xmlns.com/foaf/0.1/givenName"]],
    "a contact party's name is said under its part",
  );
  assert.deepEqual(identifiers(calls.personFacts({ identifiers: true })), [
    {
      value: "078-05-1120",
      system: "http://hl7.org/fhir/sid/us-ssn",
      leftOut: undefined,
    },
  ]);
});
