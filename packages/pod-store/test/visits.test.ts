import assert from "node:assert/strict";
import { test } from "node:test";
import { PodMatcher, Reads } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { Facts } from "../src/facts.js";
import { keepNegatives } from "../src/negatives.js";
import { PodIndex } from "../src/pod-index.js";
import { ShortReferences } from "../src/short-references.js";
import { workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { matcherRules } from "./rule-list.js";

// Visits, clinicians and who did what (runtime#1536): what a visit's version says, the records that name a visit, the
// visits records name and no source sent, and every participant under the part its link names.

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix pav: <http://purl.org/pav/> . @prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> . @prefix : <urn:x:> . `;
const X = "urn:x:";
const ACT = "urn:oid:2.16.840.1.113883.5.4";

/** A record of `kind`, its version saying `says`, and the revision that makes the version current. */
const stated = (name: string, kind: string, says: string, patient = true) =>
  `:${name} a cascade:${kind} .
   :${name}V prov:specializationOf :${name} ${patient ? "; cascade:patient :subject" : ""} ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const practitioner = (name: string, says: string) =>
  stated(name, "HealthcarePractitioner", `foaf:name "${says}"`, false);

/** A participant node under `version`, naming the clinician `who` as written. */
const part = (version: string, step: string, who: string, more = "") =>
  `<urn:x:${version}#${step}> a cascade:HealthcareParticipant ; foaf:name "${who}" ${more} .`;
const link = (version: string, step: string) => `<urn:x:${version}#${step}>`;

const VISITS = `
  ${stated(
    "done",
    "HealthcareEncounter",
    `cascade:workflowStatus "finished" ; cascade:encounterClassCode "AMB"^^<${ACT}> ;
     cascade:encounterTypeName "Office visit" , "Follow-up" ;
     cascade:encounterPeriodStart "2026-03-01T09:00:00Z"^^xsd:dateTime ;
     cascade:encounterPeriodEnd "2026-03-01T09:30:00Z"^^xsd:dateTime ;
     cascade:encounterDischargeDispositionText "Home" ; cascade:encounterDiagnosis :condition ;
     cascade:encounterParticipant ${link("doneV", "participant-a")} ; prov:wasAttributedTo :clinic ;
     cascade:locationName "Room 2" ; cascade:reasonText "Cough"`,
  )}
  ${part("doneV", "participant-a", "Dr. Visit", "; cascade:participantPractitioner :visitor")}
  ${stated(
    "planned",
    "HealthcareEncounter",
    `cascade:workflowStatus "planned" ; cascade:planned true ; cascade:encounterTypeName "Check-up" ;
     cascade:plannedTime "2027-01-05"^^xsd:date`,
  )}
  ${stated(
    "plannedDocument",
    "HealthcareEncounter",
    `cascade:planned true ; cascade:encounterTypeName "Consultation"`,
  )}
  ${stated(
    "cancelled",
    "HealthcareEncounter",
    `cascade:workflowStatus "cancelled" ; cascade:encounterTypeName "Scan" ;
     cascade:encounterPeriodStart "2026-05-01"^^xsd:date`,
  )}
  ${stated(
    "mistaken",
    "HealthcareEncounter",
    `cascade:workflowStatus "entered-in-error" ; cascade:encounterTypeName "Wrong" ;
     cascade:encounterPeriodStart "2026-06-01"^^xsd:date`,
  )}
  ${stated(
    "stay",
    "HealthcareEncounter",
    `cascade:workflowStatus "finished" ; cascade:encounterTypeName "Admission" ;
     cascade:encounterPeriodStart "2026-02-01"^^xsd:date ; dct:isPartOf :elsewhere`,
  )}
  ${stated(
    "ward",
    "HealthcareEncounter",
    `cascade:encounterTypeName "Ward round" ; cascade:encounterPeriodStart "2026-02-02"^^xsd:date ;
     dct:isPartOf :stay`,
  )}
  ${practitioner("visitor", "Dr. Visit")}`;

/** A record of each clinical kind that can name a visit, each naming the finished one. */
const LINKING = [
  ["allergy", "AllergyOrIntolerance", 'cascade:allergenName "Latex"'],
  ["condition", "ProblemOrDiagnosis", 'cascade:conditionName "Asthma"'],
  ["vaccination", "Vaccination", 'cascade:vaccineName "Flu"'],
  ["procedure", "MedicalProcedure", 'cascade:procedureName "Biopsy"'],
  ["medication", "PrescribedOrReportedMedication", 'cascade:drugName "Drug"'],
  ["dispense", "MedicationDispense", 'cascade:drugName "Drug"'],
  ["lab", "LaboratoryTestResult", 'cascade:testName "Sodium"'],
  ["observation", "Observation", 'cascade:testName "Height"'],
  ["variant", "GeneticVariantFinding", 'cascade:geneSymbol "BRCA1"'],
  [
    "interpretation",
    "VariantInterpretation",
    'cascade:acmgClassification "benign"',
  ],
  ["report", "DiagnosticReport", 'cascade:reportName "CT"'],
  [
    "note",
    "ClinicalNoteOrDocument",
    'cascade:noteOrDocumentTypeName "Progress note"',
  ],
] as const;

/** The participant links of each kind, and the member key each is given under. */
const PARTS: readonly (readonly [string, string, string])[] = [
  ["procedure", "performer", "performers"],
  ["procedure", "recorder", "recorder"],
  ["procedure", "asserter", "asserter"],
  ["condition", "informationSource", "informationSources"],
  ["lab", "resultPerformer", "resultPerformers"],
  ["report", "reportIssuer", "reportIssuers"],
  ["report", "resultsInterpreter", "resultsInterpreters"],
  ["medication", "requester", "requesters"],
  ["medication", "intendedPerformer", "intendedPerformers"],
  ["medication", "manufacturer", "manufacturer"],
  ["dispense", "medicationReceiver", "medicationReceivers"],
  ["note", "author", "authors"],
  ["note", "authenticator", "authenticators"],
  ["note", "legalAuthenticator", "legalAuthenticator"],
  ["note", "custodian", "custodian"],
  ["note", "dataEnterer", "dataEnterer"],
  ["note", "intendedRecipient", "intendedRecipients"],
  ["note", "documentedServicePerformer", "documentedServicePerformers"],
];
const ONE = new Set([
  "recorder",
  "asserter",
  "manufacturer",
  "legalAuthenticator",
  "custodian",
  "dataEnterer",
]);

const linking = LINKING.map(([name, kind, says]) => {
  const parts = PARTS.filter(([of]) => of === name).map(
    ([, property]) =>
      `cascade:${property} ${link(`${name}V`, property)} ; cascade:encounter ${name === "note" ? ":done , :gone" : ":done"}`,
  );
  return `${stated(name, kind, [says, `cascade:encounter ${name === "note" ? ":done , :gone" : ":done"}`, ...parts].join(" ; "))}
  ${PARTS.filter(([of]) => of === name)
    .map(([, property]) => part(`${name}V`, property, `${property} Person`))
    .join("\n")}`;
}).join("\n");

const DISPENSING = `
  :medicationV cascade:dispenseRequest ${link("medicationV", "request")} .
  ${link("medicationV", "request")} cascade:requester ${link("medicationV", "request-requester")} ;
    cascade:intendedDispenser ${link("medicationV", "dispenser")} .
  ${part("medicationV", "request-requester", "Order Person")}
  ${link("medicationV", "dispenser")} a cascade:HealthcareParticipant ;
    cascade:participantOrganization :pharmacy ; cascade:participantOrganizationName "Corner Pharmacy" .
  :dispenseV cascade:dispensedSubstitution ${link("dispenseV", "substitution")} ;
    cascade:performer ${link("dispenseV", "performer")} ; cascade:locationName "Counter" .
  ${link("dispenseV", "substitution")} cascade:wasSubstituted true ;
    cascade:substitutionResponsibleParty ${link("dispenseV", "responsible")} .
  ${part("dispenseV", "responsible", "Substituting Person")}
  ${link("dispenseV", "performer")} a cascade:HealthcareParticipant ; foaf:name "Full Person" ;
    cascade:participantPractitioner :drFull ; cascade:participantOrganization :clinic ;
    cascade:participantOrganizationName "The Clinic" ; cascade:participantTypeCode "PRF"^^<${ACT}> ;
    cascade:specialtyText "Pharmacy" ; cascade:participantPeriodStart "2026-01-01"^^xsd:date ;
    cascade:participantPeriodEnd "2026-01-02"^^xsd:date .
  ${practitioner("drFull", "Full Person")} ${practitioner("drNobody", "Named By Nothing")}
  ${practitioner("drHeader", "Header Person")}
  :document pav:retrievedOn "2026-01-01T00:00:00Z"^^xsd:dateTime ;
    cascade:author ${link("document", "author")} ; cascade:legalAuthenticator ${link("document", "legal")} .
  ${part("document", "author", "Header Person", "; cascade:participantPractitioner :drHeader")}
  ${part("document", "legal", "Legal Person")}
  :noteR prov:wasDerivedFrom :document .
  :clinic a cascade:Organization . :clinicV prov:specializationOf :clinic ; foaf:name "The Clinic" .
  :clinicR a cascade:Revision ; cascade:revisionOf :clinic ; cascade:version :clinicV ;
    cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const visits = () => pod(`${VISITS} ${linking} ${DISPENSING}`);

/** A store of the statements `says`, worked out, and its calls. */
async function pod(says: string) {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  store.load(
    "visits.ttl",
    await parsed(
      `${PREFIXES}:subject a cascade:Subject . ${says}`,
      "visits.ttl",
    ),
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return { store, calls: new EntryCalls(store.db, meanings) };
}

type Fields = Record<string, unknown>;

/** Each record's member, `urn:x:` left off, of the entries of a page asked with its members. */
function membersOf(calls: EntryCalls): Map<string, Fields> {
  const page = calls.entries({
    include: ["members", "from"],
    limit: 200,
  });
  return new Map(
    page.items.flatMap(({ members }) =>
      (members ?? []).map(
        (member) =>
          [member.record.replace(X, ""), member as unknown as Fields] as const,
      ),
    ),
  );
}

/** A value with its short references left out. */
const plain = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value ?? null, (key, each: unknown) =>
      key === "ref" ? undefined : each,
    ),
  ) as unknown;

const records = (value: unknown): string[] =>
  ((value ?? []) as { record: string }[]).map(({ record }) =>
    record.replace(X, ""),
  );

test("a visits read dates a visit by its period, a planned one by when it is planned for, and marks what did not happen", async () => {
  const { calls, store } = await visits();
  const rows = calls
    .entries({ kind: "encounter", sort: "name", limit: 100 })
    .items.map((row) => {
      const { name, status, date, dateBasis, negative } = row as unknown as {
        [key: string]: unknown;
      };
      return { name, status, date, dateBasis, negative };
    });
  const visit = (
    name: string,
    status: string | undefined,
    date: string | undefined,
    negative?: true,
    dateBasis?: string,
  ) => ({ name, status, date, dateBasis, negative });
  assert.deepEqual(rows, [
    visit("Admission", "finished", "2026-02-01"),
    visit("Check-up", "planned", "2027-01-05", true, "planned-time"),
    visit("Consultation", undefined, undefined, true),
    visit("Follow-up", "finished", "2026-03-01T09:00:00Z"),
    visit("Scan", "cancelled", "2026-05-01", true),
    visit("Ward round", undefined, "2026-02-02"),
  ]);
  const counted = calls.counts().find(({ kind }) => kind === "encounter");
  assert.equal(counted?.entries, 3, "what did not happen is not counted");
  assert.deepEqual(
    new Reads(store.db)
      .leftOut()
      .filter(({ record }) => record === `${X}mistaken`)
      .map(({ reason }) => reason.split("#")[1]),
    ["EnteredInErrorAtSource"],
  );
  const whole = calls.entries({ kind: "encounter", limit: 100 }, "whole");
  assert.deepEqual(
    whole.items
      .filter(({ negative }) => negative)
      .map(({ name }) => name)
      .sort(),
    ["Check-up", "Consultation", "Scan"],
  );
});

test("a visit's member says what its version says, the records that name it and the visits inside it", async () => {
  const { calls } = await visits();
  const members = membersOf(calls);
  const done = members.get("done") ?? {};
  assert.deepEqual(
    plain({
      encounterClass: done["encounterClass"],
      encounterTypes: done["encounterTypes"],
      encounterPeriod: done["encounterPeriod"],
      dischargeDisposition: done["dischargeDisposition"],
      encounterDiagnoses: done["encounterDiagnoses"],
      encounterParticipants: done["encounterParticipants"],
      serviceProvider: done["serviceProvider"],
      locationNames: done["locationNames"],
      reason: done["reason"],
    }),
    {
      encounterClass: { system: ACT, code: "AMB" },
      encounterTypes: { texts: ["Follow-up", "Office visit"] },
      encounterPeriod: {
        start: "2026-03-01T09:00:00Z",
        end: "2026-03-01T09:30:00Z",
      },
      dischargeDisposition: { text: "Home" },
      encounterDiagnoses: [{ record: `${X}condition` }],
      encounterParticipants: [
        {
          node: `${X}doneV#participant-a`,
          name: "Dr. Visit",
          practitioner: { record: `${X}visitor` },
        },
      ],
      serviceProvider: { record: `${X}clinic` },
      locationNames: ["Room 2"],
      reason: { texts: ["Cough"] },
    },
  );
  assert.deepEqual(
    records(done["recordsOfVisit"]),
    LINKING.map(([name]) => name).sort(),
  );
  assert.deepEqual(records(members.get("stay")?.["partsOfVisit"]), ["ward"]);
  assert.deepEqual(plain(members.get("ward")?.["partOf"]), {
    record: `${X}stay`,
  });
  assert.equal(members.get("planned")?.["encounterPeriod"], undefined);
});

test("every kind that names a visit gives the visit, a note every one of its visits, sent or not", async () => {
  const { calls } = await visits();
  const members = membersOf(calls);
  for (const [name] of LINKING)
    assert.deepEqual(
      records(members.get(name)?.["encounters"]),
      name === "note" ? ["done", "gone"] : ["done"],
      name,
    );
});

test("a visit no source sent is listed with the records that name it and their dates, on the first page alone", async () => {
  const { calls } = await visits();
  const first = calls.entries({ kind: "encounter", limit: 1 });
  // A visit only another visit's partOf names (`elsewhere`) is not one a record names.
  assert.deepEqual(plain(first.visitsNotSent), [
    { record: `${X}gone`, records: [{ record: `${X}note` }] },
  ]);
  assert.equal(
    calls.entries({ kind: "encounter", limit: 1, cursor: first.next })
      .visitsNotSent,
    undefined,
  );
  assert.equal(calls.entries({ kind: "condition" }).visitsNotSent, undefined);
  const given = (asked: object) =>
    calls.entries(asked, "whole").visitsNotSent?.length;
  assert.equal(given({ kind: ["condition", "encounter"] }), 1);
  assert.equal(given({ kind: "encounter", status: "all" }), 1);
  for (const asked of [
    {},
    { kind: "encounter", q: "o" },
    { kind: "encounter", status: "finished" },
    { kind: "encounter", notStatus: "cancelled" },
  ])
    assert.equal(given(asked), undefined, JSON.stringify(asked));
});

test("a status filter lists the visits whose source states that status, a planned one too, and counts none unasked", async () => {
  const { calls } = await visits();
  const named = (status: string | null) =>
    calls
      .entries({ kind: "encounter", status: [status], sort: "name" })
      .items.map(({ name }) => name);
  assert.deepEqual(named("planned"), ["Check-up"]);
  assert.deepEqual(named("cancelled"), ["Scan"]);
  // A visit planned by its mood alone states no status, and is listed under none, as for every kind.
  assert.deepEqual(named(null), ["Ward round"]);
  const counted = (asked: object) =>
    calls.counts(asked).find(({ kind }) => kind === "encounter")?.entries;
  assert.equal(counted({ status: "planned" }), 1);
  assert.equal(counted({}), 3);
});

test("a visit not sent is dated by positive entries alone", async () => {
  const { calls } = await pod(
    `${stated(
      "undone",
      "MedicalProcedure",
      'cascade:procedureName "Undone" ; cascade:workflowStatus "not-done" ; cascade:procedureDate "2026-03-03"^^xsd:date ; cascade:encounter :gone',
    )}
    ${stated(
      "intended",
      "MedicalProcedure",
      'cascade:procedureName "Intended" ; cascade:planned true ; cascade:plannedTime "2027-03-03"^^xsd:date ; cascade:encounter :gone',
    )}`,
  );
  assert.deepEqual(plain(calls.entries({ kind: "encounter" }).visitsNotSent), [
    {
      record: `${X}gone`,
      records: [{ record: `${X}intended` }, { record: `${X}undone` }],
    },
  ]);
});

test("the date word of members and lead gives a visit's period", async () => {
  const { calls } = await visits();
  for (const name of ["members", "lead"] as const) {
    const [item] = calls.entries({
      kind: "encounter",
      q: "Follow-up",
      include: [{ name, fields: ["date"] }],
    }).items;
    assert.match(JSON.stringify(item), /cascade#encounterPeriodStart/, name);
  }
});

/** A person's judgment that the two records are one thing. */
const same = (one: string, other: string) =>
  `:same-${one} a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :${one} , :${other} ;
     prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`;

// Each negative record's name sorts first, so that it ranks first among members stated at one time.
const visit = (name: string, says: string) =>
  stated(name, "HealthcareEncounter", says);
const JOINED = `:person a prov:Person .
  ${visit("a1", 'cascade:workflowStatus "planned" ; cascade:planned true ; cascade:encounterTypeName "Future check" ; cascade:plannedTime "2027-05-05"^^xsd:date')}
  ${visit("b1", 'cascade:workflowStatus "finished" ; cascade:encounterTypeName "Office visit" ; cascade:encounterPeriodStart "2026-03-02"^^xsd:date')}
  ${same("a1", "b1")}
  ${visit("a2", 'cascade:workflowStatus "cancelled" ; cascade:encounterTypeName "Cancelled scan" ; cascade:encounterPeriodStart "2026-06-06"^^xsd:date')}
  ${visit("b2", 'cascade:workflowStatus "finished"')}
  ${same("a2", "b2")}
  ${stated(
    "a3",
    "PrescribedOrReportedMedication",
    'cascade:drugName "Drug" ; cascade:workflowStatus "not-taken" ; cascade:medicationUseStartDate "2020-01-01"^^xsd:date ; cascade:prescriptionWrittenDate "2028-01-01"^^xsd:date',
  )}
  ${stated("b3", "PrescribedOrReportedMedication", 'cascade:drugName "Drug" ; cascade:workflowStatus "active"')}
  ${same("a3", "b3")}`;

test("a record that says no never gives an entry's name or date where one that says yes is joined to it", async () => {
  const { calls, store } = await pod(JOINED);
  const rows = calls
    .entries({ sort: "name", limit: 100 })
    .items.map(({ name, status, date, dateBasis, negative }: Fields) => ({
      name,
      status,
      date,
      dateBasis,
      negative,
    }));
  const none = { date: undefined, dateBasis: undefined, negative: undefined };
  assert.deepEqual(rows, [
    // The positive member states no name and no date: the name falls back, the date does not.
    { ...none, name: "Cancelled scan", status: "finished" },
    { ...none, name: "Drug", status: "active" },
    { ...none, name: "Office visit", status: "finished", date: "2026-03-02" },
  ]);
  const [history] = new Facts(store.db).medicationHistory();
  assert.equal(history?.started, undefined);
  assert.equal(history?.written, undefined);
});

test("a practitioner named by a header that arrives after its document is held has an entry", async () => {
  const store = newPodStore();
  const index = new PodIndex(
    store,
    { read: async () => undefined },
    "https://pod.example/",
    undefined,
    meanings,
  );
  const take = async (path: string, says: string) =>
    index.take([{ path, triples: await parsed(`${PREFIXES}${says}`, path) }]);
  await take(
    "one.ttl",
    `:subject a cascade:Subject . ${practitioner("late", "Dr. Late")}
     :document pav:retrievedOn "2026-01-01T00:00:00Z"^^xsd:dateTime .
     ${stated("done", "MedicalProcedure", 'cascade:procedureName "Done"')} :doneR prov:wasDerivedFrom :document .`,
  );
  await take(
    "two.ttl",
    `:document cascade:documentedServicePerformer ${link("document", "performer")} .
     ${part("document", "performer", "Dr. Late", "; cascade:participantPractitioner :late")}`,
  );
  assert.equal(
    new EntryCalls(store.db, meanings).entries({ kind: "practitioner" }).items
      .length,
    1,
  );
});

test("each participant is under the part its link names, and no other", async () => {
  const { calls } = await visits();
  const members = membersOf(calls);
  const keys = [...new Set(PARTS.map(([, , key]) => key))];
  for (const [name] of LINKING) {
    const member = members.get(name) ?? {};
    const given = keys.flatMap((key) => {
      const value = member[key];
      if (value === undefined) return [];
      const all = (Array.isArray(value) ? value : [value]) as {
        name?: string;
      }[];
      assert.equal(Array.isArray(value), !ONE.has(key), key);
      return all.map(({ name: who }) => `${key}: ${who}`);
    });
    const stated = PARTS.filter(([of]) => of === name).map(
      ([, property, key]) => `${key}: ${property} Person`,
    );
    // The dispense's performer is the fully stated participant below.
    if (name === "dispense") continue;
    assert.deepEqual(given.sort(), stated.sort(), name);
  }
  const names = (value: unknown) =>
    (value as { name?: string }[] | undefined)?.map(({ name }) => name);
  assert.deepEqual(names(members.get("medication")?.["dispenseRequesters"]), [
    "Order Person",
  ]);
  assert.deepEqual(plain(members.get("medication")?.["intendedDispensers"]), [
    {
      node: `${X}medicationV#dispenser`,
      organization: { record: `${X}pharmacy` },
      organizationName: "Corner Pharmacy",
    },
  ]);
  const substitution = members.get("dispense")?.["dispensedSubstitution"] as {
    responsibleParties?: { name?: string }[];
  };
  assert.deepEqual(names(substitution.responsibleParties), [
    "Substituting Person",
  ]);
  assert.deepEqual(plain(members.get("dispense")?.["performers"]), [
    {
      node: `${X}dispenseV#performer`,
      name: "Full Person",
      practitioner: { record: `${X}drFull` },
      organization: { record: `${X}clinic` },
      organizationName: "The Clinic",
      types: [{ system: ACT, code: "PRF" }],
      specialty: { texts: ["Pharmacy"] },
      periodStart: "2026-01-01",
      periodEnd: "2026-01-02",
    },
  ]);
  assert.deepEqual(members.get("dispense")?.["locationNames"], ["Counter"]);
});

test("a kept document's header gives whom it names, and each clinician a record or a header names has an entry", async () => {
  const { calls, store } = await visits();
  const [document] =
    (
      membersOf(calls).get("note")?.["from"] as {
        documents?: Fields[];
      }
    )?.documents ?? [];
  assert.deepEqual(plain(document?.["authors"]), [
    {
      node: `${X}document#author`,
      name: "Header Person",
      practitioner: { record: `${X}drHeader` },
    },
  ]);
  assert.deepEqual(plain(document?.["legalAuthenticator"]), {
    node: `${X}document#legal`,
    name: "Legal Person",
  });
  assert.deepEqual(
    calls
      .entries({ kind: "practitioner", sort: "name" })
      .items.map(({ name }) => name),
    ["Dr. Visit", "Full Person", "Header Person"],
  );
  assert.deepEqual(
    new Reads(store.db)
      .leftOut()
      .map(({ record, reason }) => [record, reason.split("#")[1]])
      .filter(([record]) => record === `${X}drNobody`),
    [[`${X}drNobody`, "NamedByNoKeptRecord"]],
  );
});

test("two practitioners with one NPI, each named by a record, are two entries and no judgment", async () => {
  const npi = 'dct:identifier "1234567893"^^<http://hl7.org/fhir/sid/us-npi>';
  const named = (procedure: string, who: string) =>
    `${stated(procedure, "MedicalProcedure", `cascade:procedureName "${procedure}" ; cascade:performer ${link(`${procedure}V`, "performer")}`)}
     ${part(`${procedure}V`, "performer", "Dr. One", `; cascade:participantPractitioner :${who}`)}
     ${stated(who, "HealthcarePractitioner", `foaf:name "Dr. One" ; ${npi}`, false)}`;
  const store = newPodStore();
  store.load(
    "two.ttl",
    await parsed(
      `${PREFIXES}:subject a cascade:Subject . ${named("first", "fromServer")} ${named("second", "fromDocument")}`,
      "two.ttl",
    ),
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: "urn:uuid:2bb1663a-9588-4f16-a37c-bf5140f12a46",
    rules: await matcherRules(),
  });
  const written = await matcher.run([`${X}fromServer`, `${X}fromDocument`]);
  assert.deepEqual(written, []);
  assert.equal(
    new EntryCalls(store.db).entries({ kind: "practitioner" }).items.length,
    2,
  );
});

test("a profile gives whom the person named as their care provider and the organization keeping their record", async () => {
  const store = newPodStore();
  store.load(
    "profile.ttl",
    await parsed(
      `${PREFIXES}:subject a cascade:Subject .
       ${stated("me", "PatientProfile", `cascade:generalPractitioner ${link("meV", "general-practitioner")} ; cascade:managingOrganization :clinic`, false)}
       ${part("meV", "general-practitioner", "Dr. Family", "; cascade:participantPractitioner :family")}
       ${practitioner("family", "Dr. Family")}
       :person a prov:Person .
       :about a cascade:Judgment ; cascade:verdict cascade:About ; cascade:subject :subject ; prov:hadMember :me ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
      "profile.ttl",
    ),
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const profile = new Reads(store.db).record(`${X}me`)?.profile;
  assert.deepEqual(
    profile?.generalPractitioners?.map(({ name, practitioner }) => [
      name,
      practitioner?.record,
    ]),
    [["Dr. Family", `${X}family`]],
  );
  assert.equal(profile.managingOrganization?.record, `${X}clinic`);
  assert.equal(
    new EntryCalls(store.db).entries({ kind: "practitioner" }).items.length,
    1,
  );
});
