import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MemoryFiles, podRevision } from "@cascade-runtime/runtime";
import { keptStore } from "../src/node.js";
import { arrivedFrom, copied, everyRead, matching } from "./kept-arrivals.js";
import { ownerAbout } from "./claims.js";
import { vocabulary } from "./fixtures.js";
import { priyasPod } from "./priyas-pod.js";

// The rule a store kept between sessions answers to: it holds what a store made whole from the pod's files holds, every
// read of it the same. Files that arrived from outside are taken in rather than the store made again, so each way a pod
// changes is taken in here and compared with a store made whole, on every read the store gives, not on the names of its
// entries.

const ADDRESS = "https://pod.example/";
const SUBJECT = "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70";
const folder = mkdtempSync(join(tmpdir(), "kept-arrivals-"));
after(() => rmSync(folder, { recursive: true, force: true }));

type Writer = Awaited<ReturnType<typeof priyasPod>>;

const APPLE = "x-e2/apple_health_export";
const KESTREL = "kestrel-harbor-health-summary.xml";
const FERNHILL = "fernhill-family-clinic-summary.xml";
const KESTREL_3 = "kestrel-harbor-health-summary-3.xml";

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
`;

/** A step of the person's the pod files: the judgment in `turtle`, taken into the writer's own store. */
async function judged(writer: Writer, turtle: string): Promise<string[]> {
  const done = await writer.pod.judge({
    name: "judgment.ttl",
    base: ADDRESS,
    bytes: new TextEncoder().encode(PREFIXES + turtle),
  });
  assert.equal(done.refused, undefined, done.refused);
  await writer.took();
  return [...done.wrote];
}

const stamped = (day: string) =>
  `prov:generatedAtTime "2025-05-${day}T00:00:00Z"^^xsd:dateTime ; prov:wasAttributedTo <${SUBJECT}>`;

/** The one entry of allergies the writer's pod has two records in, and its lead, its other member, and each one's current revision. */
function joinedAllergy(writer: Writer) {
  const entry = writer.index.calls
    .entries({ kind: "allergy", limit: 20, include: ["lead", "members"] })
    .items.find((each) => (each.members ?? []).length === 2);
  assert.ok(entry?.lead !== undefined, "two allergy records are one entry");
  const lead = entry.lead.record;
  const other = (entry.members ?? [])
    .map(({ record }) => record)
    .find((each) => each !== lead) as string;
  const current = (record: string) =>
    String(
      writer.index.store.db
        .prepare("SELECT revision FROM current WHERE record = ?")
        .get(record)?.["revision"],
    );
  const document = (record: string) =>
    String(
      writer.index.store.db
        .prepare(
          `SELECT read.document FROM current JOIN revision_document read ON read.revision = current.revision
           WHERE current.record = ? ORDER BY read.document LIMIT 1`,
        )
        .get(record)?.["document"],
    );
  return { lead, other, current, document };
}

/** Two allergy records of the writer's pod that are in two entries, which a Same joins. */
function twoAllergies(writer: Writer): [string, string] {
  const items = writer.index.calls
    .entries({ kind: "allergy", limit: 20, include: ["members"] })
    .items.filter((each) => (each.members ?? []).length === 1);
  const [one, two] = items;
  assert.ok(one !== undefined && two !== undefined, "two entries of allergies");
  return [
    (one.members ?? [])[0]?.record as string,
    (two.members ?? [])[0]?.record as string,
  ];
}

/** The first record of the first medication entry of the writer's pod. */
function aMedication(writer: Writer): string {
  const [entry] = writer.index.calls.entries({
    kind: "medication",
    limit: 20,
    include: ["members"],
  }).items;
  const record = entry?.members?.[0]?.record;
  assert.ok(record !== undefined, "the pod holds a medication");
  return record;
}

/** The first record of each medication entry of the writer's pod, in the entries' order. */
function medications(writer: Writer): string[] {
  return writer.index.calls
    .entries({ kind: "medication", limit: 500, include: ["members"] })
    .items.map((entry) => entry.members?.[0]?.record as string);
}

const answered = (writer: Writer, to: boolean) =>
  writer.index.calls.entries({ kind: "medication", answered: to, limit: 500 })
    .items.length;

/** The first record of each medication entry a person's answer stands over, in the entries' order. */
const answeredRecords = (writer: Writer): string[] =>
  writer.index.calls
    .entries({
      kind: "medication",
      answered: true,
      limit: 500,
      include: ["members"],
    })
    .items.map((entry) => entry.members?.[0]?.record as string);

const TAKING = "7e7e7e7e-2222-4333-8444-555566667777";

const takes = (medication: string, day: string) =>
  `<urn:uuid:${TAKING}> a cascade:Judgment ; cascade:verdict cascade:Taking ; prov:hadMember <${medication}> ; ${stamped(day)} .`;

const REPLACING = "6b6b6b6b-3333-4444-8555-666677778888";

/** A person's answer to whether they take each of `medications`, named `name`, that replaces the judgment `replaced` when it names one. */
const answer = (
  name: string,
  medications: readonly string[],
  day: string,
  replaced?: string,
) =>
  `<urn:uuid:${name}> a cascade:Judgment ; cascade:verdict cascade:Taking ;
  prov:hadMember ${medications.map((each) => `<${each}>`).join(", ")} ; ${replaced === undefined ? "" : `<http://purl.org/dc/terms/replaces> <urn:uuid:${replaced}> ; `}${stamped(day)} .`;

const retraction = (name: string) =>
  `<urn:uuid:${randomUUID()}> a prov:Activity ; prov:invalidated <urn:uuid:${name}> ;
  prov:wasAssociatedWith <${SUBJECT}> ; prov:startedAtTime "2025-05-09T00:00:00Z"^^xsd:dateTime .`;

const NOTE = "c1c1c1c1-1111-4222-8333-444455556666";
const EDITED_NOTE = "c2c2c2c2-1111-4222-8333-444455556666";

/** A note a person made about `record`. */
const noted = (record: string, text: string, name = NOTE) =>
  `@prefix oa: <http://www.w3.org/ns/oa#> . @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
<urn:uuid:${name}> a oa:Annotation ; oa:motivatedBy oa:commenting ; oa:hasTarget <${record}> ;
  oa:hasBody [ a oa:TextualBody ; rdf:value "${text}" ] ; ${stamped("04")} .`;

/** The texts of the notes that stand about the allergy `record` is in. */
const notesAbout = (writer: Writer, record: string): string[] =>
  (
    writer.index.calls
      .entries({ kind: "allergy", limit: 500, include: ["members", "notes"] })
      .items.find((entry) =>
        (entry.members ?? []).some((member) => member.record === record),
      )?.notes ?? []
  ).map((each) => String(each.text));

/** The texts of the notes the list of notes gives, newest first. */
const listedNotes = (writer: Writer): string[] =>
  writer.index.calls
    .notes({ limit: 500 })
    .items.map((each) => String(each.text));

const LINK = "http://purl.obolibrary.org/obo/RO_0002351";
const ENTRY_SESSION = "urn:uuid:5d0c7f3a-1b2e-4c68-9a47-3e8f2b6d1c90";
const REVISING_SESSION = "urn:uuid:8e1f4a6b-2c3d-4e57-8b90-1a2c3d4e5f60";

/**
 * What a person enters by hand: their session, and the drafts, each `[class, what its version states, other statements]`,
 * named output-0, output-1 and so on.
 */
const handEntry = (
  drafts: readonly (readonly [string, string, string?])[],
  session = ENTRY_SESSION,
) => `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
<${session}> a prov:Activity ; rdfs:label "entered in the Cascade app" ;
  prov:qualifiedAssociation [ prov:agent <${SUBJECT}> ; prov:hadRole cascade:AuthorRole , cascade:PatientRole ] .
${drafts
  .map(
    (
      [kind, said, other = ""],
      at,
    ) => `<urn:cascade:output-${at}> a cascade:${kind} .
<urn:cascade:output-${at}-version> prov:specializationOf <urn:cascade:output-${at}> ; cascade:patient <${SUBJECT}> ; ${said} .
${other}`,
  )
  .join("\n")}`;

/** A revision by hand of records the pod holds: the person's session, and each record's new version, `[record, class, what it states]`. */
const handRevision = (
  records: readonly (readonly [string, string, string])[],
) => `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
<${REVISING_SESSION}> a prov:Activity ; rdfs:label "changed in the Cascade app" ;
  prov:qualifiedAssociation [ prov:agent <${SUBJECT}> ; prov:hadRole cascade:AuthorRole , cascade:PatientRole ] .
${records
  .map(
    ([record, kind, said], at) => `<${record}> a cascade:${kind} .
<urn:cascade:revision-${at}-version> prov:specializationOf <${record}> ; cascade:patient <${SUBJECT}> ; ${said} .`,
  )
  .join("\n")}`;

/** A step of the person's the pod files: the entry in `turtle`, taken into the writer's own store. */
async function entered(
  writer: Writer,
  turtle: string,
  when = "2025-05-05T09:00:00Z",
): Promise<string[]> {
  writer.time.begin(when);
  const done = await writer.pod.enter({
    name: "entry.ttl",
    base: ADDRESS,
    bytes: new TextEncoder().encode(turtle),
  });
  assert.equal(done.refused, undefined, done.refused);
  await writer.took();
  return [...done.wrote];
}

/** The subject says the records that name them are theirs, as every pod's person does: the entries they enter are in entries. */
async function claimed(writer: Writer): Promise<void> {
  writer.time.begin("2025-05-01T00:00:00Z");
  const done = await writer.pod.judge(
    ownerAbout(SUBJECT, SUBJECT, "2025-05-01T00:00:00Z", ADDRESS),
  );
  assert.equal(done.refused, undefined, done.refused);
  await writer.took();
}

/** How many entries of `kind` the writer's store lists under `filters`. */
const listed = (writer: Writer, kind: string, filters: object): number =>
  writer.index.calls.entries({ kind, limit: 500, ...filters }).items.length;

/** The first record of the entry of `kind` named `name`. */
function recordNamed(writer: Writer, kind: string, name: string): string {
  const [found] = writer.index.calls
    .entries({ kind, q: name, limit: 500, include: ["members"] })
    .items.filter((entry) => entry.name === name);
  const record = found?.members?.[0]?.record;
  assert.ok(record !== undefined, `the pod holds a ${kind} named ${name}`);
  return record;
}

/** What a person's entry states: none known, an ECG report that names its result, a screen's total, a report and a note with text. */
const ENTRY_DRAFTS: readonly (readonly [string, string, string?])[] = [
  [
    "AllergyOrIntolerance",
    'cascade:allergenName "No known allergies" ; cascade:clinicalStatus "active"',
  ],
  [
    "DiagnosticReport",
    `cascade:reportName "12 lead ECG" ; cascade:reportCode <http://loinc.org/rdf/11524-6> ; cascade:narrativeText "Sinus rhythm." ; <${LINK}> <urn:cascade:output-2>`,
  ],
  [
    "LaboratoryTestResult",
    'cascade:testName "QT interval" ; cascade:testCode <http://loinc.org/rdf/8625-6> ; cascade:resultValueKind cascade:TextResultValue ; cascade:resultValueText "400"',
  ],
  [
    "LaboratoryTestResult",
    'cascade:testName "PHQ-9 total score" ; cascade:testCode <http://loinc.org/rdf/44261-6> ; cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity <urn:cascade:output-3-version#q>',
    '<urn:cascade:output-3-version#q> cascade:decimalValue "9"^^<http://www.w3.org/2001/XMLSchema#decimal> ; cascade:writtenValue "9" .',
  ],
  [
    "DiagnosticReport",
    'cascade:reportName "Discharge summary" ; cascade:narrativeText "Went home."',
  ],
  [
    "ClinicalNoteOrDocument",
    'cascade:noteOrDocumentTypeName "Visit note" ; cascade:narrativeText "Seen today."',
  ],
];

const same = (
  members: readonly string[],
  day: string,
  name = randomUUID(),
) => ({
  name: `urn:uuid:${name}`,
  turtle: `<urn:uuid:${name}> a cascade:Judgment ; cascade:verdict cascade:Same ;
  prov:hadMember ${members.map((each) => `<${each}>`).join(", ")} ; ${stamped(day)} .`,
});

interface Shape {
  /** What the pod holds before the store is first kept: the writer's work, which the pod the store is kept beside is given whole. */
  before(writer: Writer): Promise<void>;
  /** What arrives from outside after it: the writer's work, returning nothing; its new files are what arrives. */
  work(writer: Writer): Promise<void>;
  /** The files that arrive in each batch, when not all at once; every batch brings the manifest. */
  batches?(arrived: readonly string[]): readonly (readonly string[])[];
}

const kestrelAndFernhill = async (writer: Writer) => {
  await writer.imported(KESTREL, "2025-04-03T09:20:04Z");
  await writer.imported(FERNHILL, "2025-04-04T09:20:04Z");
};

/** That each filter `entries` and `counts` take lists what `ENTRY_DRAFTS` is, so that the reads of them are not empty in both stores. */
function assertEntered(writer: Writer): void {
  const by = { entered: true };
  assert.equal(listed(writer, "allergy", { ...by, noneKnown: true }), 1);
  assert.equal(listed(writer, "report", { ...by, class: "ecg" }), 1);
  assert.equal(
    listed(writer, "report", { ...by, class: "other", hasText: true }),
    1,
  );
  assert.equal(listed(writer, "lab-result", { ...by, class: "ecg" }), 1);
  assert.equal(
    listed(writer, "lab-result", { ...by, class: "questionnaire" }),
    1,
  );
  assert.equal(listed(writer, "note", { ...by, hasText: true }), 1);
}

/** A Same of two allergies, the Before that moves its lead, and the retraction of that Before, one after the other. */
const SHAPES: Readonly<Record<string, Shape>> = {
  "a new record": {
    before: async () => undefined,
    work: async (writer) => {
      await writer.imported(FERNHILL, "2025-04-04T09:20:04Z");
    },
  },
  "a lab result": {
    before: async () => undefined,
    work: async (writer) => {
      await writer.imported(KESTREL, "2025-04-03T09:20:04Z");
      assert.ok(
        writer.index.calls.entries({ kind: "lab-result" }).items.length > 1,
        "the import brought a lab result",
      );
    },
  },
  "a new version of an entry": {
    before: async (writer) => {
      await writer.imported(KESTREL, "2025-04-03T09:20:04Z");
    },
    work: async (writer) => {
      const versions = () =>
        writer.index.store.db
          .prepare("SELECT count(*) AS n FROM revision")
          .get()?.["n"];
      const before = versions();
      await writer.imported(KESTREL_3, "2025-04-06T09:20:04Z");
      assert.ok(Number(versions()) > Number(before), "a new revision arrived");
    },
  },
  "a Same that joins two entries": {
    before: kestrelAndFernhill,
    work: async (writer) => {
      const entries = () =>
        writer.index.calls.entries({ kind: "allergy", limit: 50 }).items.length;
      const was = entries();
      await judged(writer, same(twoAllergies(writer), "01").turtle);
      assert.equal(entries(), was - 1, "the Same joined two entries");
    },
  },
  "a person's answer to whether they take a medication": {
    before: kestrelAndFernhill,
    work: async (writer) => {
      assert.equal(answered(writer, true), 0);
      await judged(writer, takes(aMedication(writer), "01"));
      assert.equal(answered(writer, true), 1, "the answer stands");
    },
  },
  "the retraction of that answer": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(writer, takes(aMedication(writer), "01"));
      assert.equal(answered(writer, true), 1);
    },
    work: async (writer) => {
      await judged(
        writer,
        `<urn:uuid:${randomUUID()}> a prov:Activity ; prov:invalidated <urn:uuid:${TAKING}> ;
  prov:wasAssociatedWith <${SUBJECT}> ; prov:startedAtTime "2025-05-03T00:00:00Z"^^xsd:dateTime .`,
      );
      assert.equal(answered(writer, true), 0, "the retraction took it back");
    },
  },
  "a judgment that replaces an answer, which answers for another medication": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(writer, takes(aMedication(writer), "01"));
      assert.deepEqual(answeredRecords(writer), [aMedication(writer)]);
    },
    work: async (writer) => {
      const [first, second] = medications(writer);
      assert.ok(second !== undefined, "two medication entries");
      await judged(writer, answer(REPLACING, [second], "02", TAKING));
      assert.deepEqual(
        answeredRecords(writer),
        [second],
        "the answer for the second stands, the first is replaced away",
      );
      assert.notEqual(first, second);
    },
  },
  "the retraction of a replacement, which named fewer medications than the answer it replaced":
    {
      before: async (writer) => {
        await kestrelAndFernhill(writer);
        const [first, second] = medications(writer);
        assert.ok(first !== undefined && second !== undefined);
        await judged(writer, answer(TAKING, [first, second], "01"));
        assert.equal(answered(writer, true), 2);
        await judged(writer, answer(REPLACING, [first], "02", TAKING));
        assert.deepEqual(answeredRecords(writer), [first]);
      },
      work: async (writer) => {
        await judged(writer, retraction(REPLACING));
        assert.equal(
          answered(writer, true),
          2,
          "the retraction brought the first answer back, over both medications",
        );
      },
    },
  "an answer, and then a Different that separates the answered record from its entry mate":
    {
      before: async (writer) => {
        await kestrelAndFernhill(writer);
        const [first, second] = medications(writer);
        assert.ok(first !== undefined && second !== undefined);
        const was = medications(writer).length;
        await judged(writer, same([first, second], "01").turtle);
        assert.equal(
          medications(writer).length,
          was - 1,
          "the Same joined them",
        );
        await judged(writer, takes(first, "02"));
        assert.equal(answered(writer, true), 1);
      },
      work: async (writer) => {
        const entries = () =>
          writer.index.calls.entries({
            kind: "medication",
            limit: 500,
            include: ["members"],
          }).items;
        const was = entries().length;
        const joined = entries().find(
          (entry) => (entry.members ?? []).length === 2,
        );
        assert.ok(joined !== undefined, "the answered entry holds two records");
        const members = (joined.members ?? []).map(({ record }) => record);
        await judged(
          writer,
          `<urn:uuid:${randomUUID()}> a cascade:Judgment ; cascade:verdict cascade:Different ;
  prov:hadMember ${members.map((each) => `<${each}>`).join(", ")} ; ${stamped("03")} .`,
        );
        assert.equal(entries().length, was + 1, "the Different separated them");
        assert.equal(answered(writer, true), 1, "the answer stays with one");
        assert.equal(
          answered(writer, false),
          was,
          "its former mate is as unanswered as the rest",
        );
      },
    },
  "a note about an allergy": {
    before: kestrelAndFernhill,
    work: async (writer) => {
      const [record] = twoAllergies(writer);
      assert.deepEqual(notesAbout(writer, record as string), []);
      assert.deepEqual(listedNotes(writer), []);
      await judged(writer, noted(record as string, "Sneezes near the cat."));
      assert.deepEqual(notesAbout(writer, record as string), [
        "Sneezes near the cat.",
      ]);
      assert.deepEqual(listedNotes(writer), ["Sneezes near the cat."]);
    },
  },
  "the retraction of that note": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(
        writer,
        noted(twoAllergies(writer)[0], "Sneezes near the cat."),
      );
    },
    work: async (writer) => {
      const [record] = twoAllergies(writer);
      assert.equal(notesAbout(writer, record).length, 1);
      assert.equal(listedNotes(writer).length, 1);
      await judged(writer, retraction(NOTE));
      assert.deepEqual(notesAbout(writer, record), []);
      assert.deepEqual(listedNotes(writer), []);
    },
  },
  "a note edited: the first taken back and the new text annotated": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(
        writer,
        noted(twoAllergies(writer)[0], "Sneezes near the cat."),
      );
    },
    work: async (writer) => {
      const [record] = twoAllergies(writer);
      await judged(writer, retraction(NOTE));
      await judged(
        writer,
        noted(record, "Sneezes near the cat and the dog.", EDITED_NOTE),
      );
      assert.deepEqual(listedNotes(writer), [
        "Sneezes near the cat and the dog.",
      ]);
    },
  },
  "a hand entry of a none-known allergy, an ECG report that names a result, a screen's total, a report and a note with text":
    {
      before: async (writer) => {
        await kestrelAndFernhill(writer);
        await claimed(writer);
      },
      work: async (writer) => {
        await entered(writer, handEntry(ENTRY_DRAFTS));
        assertEntered(writer);
      },
    },
  "a hand entry whose session's files arrive after its records'": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await claimed(writer);
    },
    work: async (writer) => {
      await entered(writer, handEntry(ENTRY_DRAFTS));
      assertEntered(writer);
    },
    batches: (arrived) => {
      const session = (path: string) =>
        path.startsWith("provenance/activities/");
      assert.ok(arrived.some(session), "the entry's session is a file");
      return [
        arrived.filter((path) => !session(path)),
        arrived.filter(session),
      ];
    },
  },
  "later revisions by hand of a report's name, text and code, and of a lab result's code":
    {
      before: async (writer) => {
        await kestrelAndFernhill(writer);
        await claimed(writer);
        await entered(
          writer,
          handEntry([
            [
              "DiagnosticReport",
              'cascade:reportName "Discharge summary" ; cascade:narrativeText "Went home."',
            ],
            [
              "LaboratoryTestResult",
              'cascade:testName "Weekly total" ; cascade:testCode <http://a.example/code> ; cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity <urn:cascade:output-1-version#q>',
              '<urn:cascade:output-1-version#q> cascade:decimalValue "9"^^<http://www.w3.org/2001/XMLSchema#decimal> ; cascade:writtenValue "9" .',
            ],
          ]),
        );
        const by = { entered: true };
        assert.equal(listed(writer, "report", { ...by, class: "ecg" }), 0);
        assert.equal(
          listed(writer, "lab-result", { ...by, class: "questionnaire" }),
          0,
        );
      },
      work: async (writer) => {
        const report = recordNamed(writer, "report", "Discharge summary");
        const result = recordNamed(writer, "lab-result", "Weekly total");
        await entered(
          writer,
          handRevision([
            [
              report,
              "DiagnosticReport",
              'cascade:reportName "Electrocardiogram" ; cascade:reportCode <http://loinc.org/rdf/11524-6> ; cascade:narrativeText "Normal."',
            ],
            [
              result,
              "LaboratoryTestResult",
              'cascade:testName "Weekly total" ; cascade:testCode <http://a.example/code> , <http://loinc.org/rdf/44261-6> ; cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity <urn:cascade:revision-1-version#q> .\n<urn:cascade:revision-1-version#q> cascade:decimalValue "9"^^<http://www.w3.org/2001/XMLSchema#decimal> ; cascade:writtenValue "9"',
            ],
          ]),
          "2025-05-06T09:00:00Z",
        );
        const by = { entered: true };
        assert.equal(listed(writer, "report", { ...by, class: "ecg" }), 1);
        assert.equal(
          listed(writer, "lab-result", { ...by, class: "questionnaire" }),
          1,
        );
      },
    },
  "a Before that changes a lead": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(writer, same(twoAllergies(writer), "01").turtle);
    },
    work: async (writer) => {
      const { lead, other, document } = joinedAllergy(writer);
      const id = `urn:uuid:${randomUUID()}`;
      await judged(
        writer,
        `<${id}> a cascade:Judgment ; cascade:verdict cascade:Before ;
  prov:hadMember <${lead}>, <${other}> ;
  cascade:earlierState <urn:cascade:this-judgment#earlier> ; cascade:laterState <urn:cascade:this-judgment#later> ; ${stamped("02")} .
<urn:cascade:this-judgment#earlier> cascade:stateOfRecord <${lead}> ; cascade:stateInDocument <${document(lead)}> .
<urn:cascade:this-judgment#later> cascade:stateOfRecord <${other}> ; cascade:stateInDocument <${document(other)}> .`,
      );
      assert.notEqual(
        joinedAllergy(writer).lead,
        lead,
        "the Before moved the lead",
      );
    },
  },
  "a retraction of a Same": {
    before: async (writer) => {
      await kestrelAndFernhill(writer);
      const made = same(
        twoAllergies(writer),
        "01",
        "5a5a5a5a-1111-4222-8333-444455556666",
      );
      await judged(writer, made.turtle);
    },
    work: async (writer) => {
      await judged(
        writer,
        `<urn:uuid:${randomUUID()}> a prov:Activity ; prov:invalidated <urn:uuid:5a5a5a5a-1111-4222-8333-444455556666> ;
  prov:wasAssociatedWith <${SUBJECT}> ; prov:startedAtTime "2025-05-03T00:00:00Z"^^xsd:dateTime .`,
      );
      const joined = writer.index.calls
        .entries({ kind: "allergy", limit: 50, include: ["members"] })
        .items.filter((each) => (each.members ?? []).length === 2);
      assert.equal(joined.length, 0, "the retraction split the entry");
    },
  },
  "a judgment that arrives before the records it names, then the records": {
    before: async () => undefined,
    work: async (writer) => {
      await kestrelAndFernhill(writer);
      await judged(writer, same(twoAllergies(writer), "01").turtle);
      await judged(writer, takes(aMedication(writer), "03"));
      assert.equal(answered(writer, true), 1);
    },
    batches: (arrived) => [
      arrived.filter((path) => path.startsWith("judgments/")),
      arrived.filter((path) => !path.startsWith("judgments/")),
    ],
  },
  "files that arrive in two batches": {
    before: async () => undefined,
    work: async (writer) => {
      await writer.imported(KESTREL, "2025-04-03T09:20:04Z");
    },
    batches: (arrived) => {
      const files = arrived.filter((path) => path !== "manifest.ttl");
      const half = Math.floor(files.length / 2);
      return [files.slice(0, half), files.slice(half)];
    },
  },
};

for (const [name, shape] of Object.entries(SHAPES))
  test(`a store kept before ${name} arrived from outside takes it in and holds what a store made whole from the pod holds, on every read`, async () => {
    const writer = await priyasPod();
    await writer.imported(APPLE, "2025-03-29T18:45:04Z");
    await shape.before(writer);
    const pod = new MemoryFiles(ADDRESS);
    await copied(writer.files, pod);
    const path = join(folder, `${randomUUID()}.db`);
    const inputs = await matching();
    const beside = {
      path,
      revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
    };
    const first = await keptStore(pod, ADDRESS, beside, inputs);
    assert.equal(first.made, true);
    await first.close?.();

    await shape.work(writer);
    const everything = await arrivedFrom(writer.files, pod);
    assert.ok(everything.length > 0);
    const batches = shape.batches?.(everything) ?? [everything];
    for (const [at, batch] of batches.entries()) {
      for (const each of [...batch, "manifest.ttl"])
        await copied(writer.files, pod, (path) => path === each);
      const whole = await keptStore(pod, ADDRESS, undefined, inputs);
      const taken = await keptStore(pod, ADDRESS, beside, inputs);
      assert.equal(taken.made, false, `batch ${at}: the files were taken in`);
      assert.deepEqual(everyRead(taken), everyRead(whole), `batch ${at}`);
      await taken.close?.();
      const again = await keptStore(pod, ADDRESS, beside, inputs);
      assert.equal(again.made, false, `batch ${at}: kept as taken in`);
      assert.deepEqual(everyRead(again), everyRead(whole), `batch ${at}, kept`);
      await again.close?.();
      await whole.close?.();
    }
  });

// A sync tool or a second device lands files while a session has the store open. The session closes after them, and the
// pod's revision then lists them, so a store kept at it would be trusted as current by the next open: the store is kept
// at no revision instead, and the next open takes the files in or makes it again, never trusting it.

/** A store kept beside `pod` once, then opened again; `during` lands files from outside while that session has it open. */
async function closedAfter(
  before: (writer: Writer) => Promise<void>,
  during: (writer: Writer, pod: MemoryFiles) => Promise<void>,
) {
  const writer = await priyasPod();
  await writer.imported(APPLE, "2025-03-29T18:45:04Z");
  await before(writer);
  const pod = new MemoryFiles(ADDRESS);
  await copied(writer.files, pod);
  const path = join(folder, `${randomUUID()}.db`);
  const inputs = await matching();
  const beside = {
    path,
    revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
  };
  const first = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(first.made, true);
  await first.close?.();
  const open = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(open.made, false);
  await during(writer, pod);
  await open.close?.();
  const whole = await keptStore(pod, ADDRESS, undefined, inputs);
  for (const session of ["next", "after it"]) {
    const next = await keptStore(pod, ADDRESS, beside, inputs);
    assert.deepEqual(everyRead(next), everyRead(whole), session);
    await next.close?.();
  }
  await whole.close?.();
}

for (const name of ["a new record", "a Same that joins two entries"]) {
  const shape = SHAPES[name] as Shape;
  test(`${name} landed from outside while a session has the store open: the store kept at its close holds what a store made whole holds, on every read`, async () => {
    let landed: string[] = [];
    await closedAfter(shape.before, async (writer, pod) => {
      await shape.work(writer);
      landed = await copied(writer.files, pod);
      assert.ok(landed.length > 0);
    });
  });
}

test("a file taken away from outside while a session has the store open: the store kept at its close holds what a store made whole holds, on every read", async () => {
  await closedAfter(kestrelAndFernhill, async (_writer, pod) => {
    const gone = (await pod.list("records/"))[0] as string;
    assert.ok(gone !== undefined);
    pod.remove([gone]);
  });
});
