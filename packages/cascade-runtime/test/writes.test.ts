import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  type AuditRow,
  openPod,
  type Pod,
  pullFiles,
  type Session,
} from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { requestBodyDigest } from "@cascade-runtime/runtime";
import { TOOL_READS } from "../src/store-tools.js";
import { canonicalJson } from "../src/writes.js";
import { APP, enterAsSubject } from "./writing.js";
import { importClaimingEveryProfile } from "./claiming.js";
import { checkedPod } from "./answers.js";

// An app writes a person's judgments, notes and retractions with JSON calls on a session (the vocabulary's
// runtime/writes.feature, D1, D2, D4-D6). Priya's kit gives the pod lab results and medications; Sally is a related
// person her subject entered. Each thing is reached through what a read returned, and cited by the reference the pod
// gives it. The tests run in order on one pod, each leaving what the next reads.

const KIT = "priya-natarajan";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const id = () => `urn:uuid:${crypto.randomUUID()}`;

/** A pull from a hospital whose two allergies each name another patient: an import of it names two profiles, and claims neither. */
const twoPatients = () => {
  const base = "https://fhir.two-patients.invalid/r4";
  return pullFiles(
    {
      fhirBase: base,
      patient: "kim",
      source: "Two Patients Hospital",
      retrievedAt: "2026-11-01T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: ["kim", "lee"].map((patient) => ({
          fullUrl: `${base}/AllergyIntolerance/a-${patient}`,
          resource: {
            resourceType: "AllergyIntolerance",
            id: `a-${patient}`,
            code: {
              coding: [
                {
                  system: "http://snomed.info/sct",
                  code: "91935009",
                  display: "Peanuts",
                },
              ],
            },
            patient: { reference: `Patient/${patient}` },
          },
        })),
      },
    },
    "pull",
  );
};

/** An entry a read lists, and its first record: by reference, by full name, and its current version's reference. */
interface Found {
  entry: string;
  ref: string;
  iri: string;
  version: string;
}

describe("A session writes a judgment, a note and a retraction as JSON · session.write", () => {
  let pod: Pod;
  let session: Session;
  let sally: Session;
  let forNoOne: Session;
  /** What the pod's reads gave: a lab result's record, two records of one medicine, another medicine, an allergy. */
  let lab: Found;
  let lisinopril: Found[];
  let amlodipine: Found;
  let allergy: Found;
  let sallyRef: string;
  /** A patient profile, which only About and NotAbout take, and a revision, which only Before takes, each by the reference a read gave. */
  let profileRef: string;
  let revisionRef: string;
  /** A condition the pod was told of, and a note a link was made from: what the link tests leave for the refusals. */
  let condition: string;
  let concern: string;

  const rows = <T extends object>(page: { items: readonly T[] }) => page.items;
  /** The reference of a record's current revision, as a read gives it. */
  const currentOf = (record: string) =>
    pod.store.record(record)?.current?.revisionRef ?? "";
  /** A record's state in the first document its current revision was read from, by the references a read gives. */
  const stateOf = (record: string) => ({
    record,
    document:
      pod.store
        .entry(pod.store.record(record)?.entryRef ?? "")
        ?.members.find(({ ref }) => ref === record)?.documentRefs?.[0] ?? "",
  });
  /** The full name of an import the pod holds: a thing it holds that no reference names. */
  const importName = () => rows(pod.store.imports())[0]!.id;
  const entryOf = (kind: string, name: string) =>
    rows(pod.store.entries({ kind, q: name, fields: ["id"] })).map(
      ({ id: entry, ref }) => {
        const [member] = pod.store.entry(entry ?? "")?.members ?? [];
        return {
          entry: ref ?? "",
          ref: member?.ref ?? "",
          iri: member?.record ?? "",
          version: member?.versionRef ?? "",
        };
      },
    );
  const audited = (call: string): AuditRow[] =>
    rows(pod.store.audit()).filter(({ callId }) => callId === call);
  /** What the pod holds that a write changes: its acts and what each kind counts. */
  const held = () =>
    JSON.stringify([rows(pod.store.activity()).length, pod.store.counts()]);

  before(async () => {
    pod = await checkedPod(await openPod(undefined, { app: APP }));
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await importClaimingEveryProfile(pod, download, {
        match: false,
      });
      assert.ok(!("written" in imported), JSON.stringify(imported));
    }
    const family = await enterAsSubject(
      pod,
      `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:5f0c2a7e-3b1d-4e8a-9c64-2d7b1e0a3f58> a prov:Activity ;
  prov:qualifiedAssociation [ prov:agent <${pod.subject}> ; prov:hadRole cascade:AuthorRole, cascade:PatientRole ] .
<urn:cascade:output-0> a cascade:RelatedPerson .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ; foaf:name "Sally" .
`,
    );
    assert.equal(family.refused, undefined, family.refused);
    const sallyIri = pod.store.people().find((one) => one !== pod.subject)!;
    sallyRef = pod.refs.of(sallyIri)!;
    [session, sally, forNoOne] = await Promise.all([
      pod.session({ requestingPerson: pod.subject }),
      pod.session({ requestingPerson: sallyIri }),
      pod.session({ requestingPerson: null }),
    ]);
    lab = entryOf("lab-result", "")[0]!;
    lisinopril = entryOf("medication", "lisinopril");
    amlodipine = entryOf("medication", "amlodipine")[0]!;
    allergy = entryOf("allergy", "")[0]!;
    profileRef = pod.store.subjects()[0]?.profiles[0]?.ref ?? "";
    revisionRef = pod.store.record(lab.iri)?.current?.revisionRef ?? "";
    assert.ok(
      profileRef && revisionRef,
      "the pod reads no profile or revision",
    );
  });
  after(() => pod.close());

  it("adds a question about a lab result read from a list, reads it back and finds its audit record; the same body again answers the first write", async () => {
    const question = {
      id: id(),
      text: "Should I be on a statin?",
      about: [lab.ref],
      purpose: "question" as const,
    };
    const written = await session.write.annotate(question);
    assert.match(
      (written as { annotation: string }).annotation,
      /^annotation:[0-9a-f]{12}$/,
    );
    const [note] = pod.refs.resolve([
      (written as { annotation: string }).annotation,
    ]);
    assert.equal(note?.is, "annotation");
    const acts = () =>
      rows(pod.store.activity()).filter(({ kind }) => kind === "note");
    const [act] = acts();
    assert.deepEqual(
      {
        id: act?.id,
        saidBy: act?.saidBy.map(({ name }) => name),
        records: act?.records,
      },
      { id: note?.iri, saidBy: ["the patient"], records: 1 },
    );
    const [first] = audited(question.id);
    assert.deepEqual(
      {
        action: first?.action,
        outcome: first?.outcome,
        requestedBy: first?.requestedBy?.name,
        entities: first?.entities,
        digest: first?.requestBodyDigest,
      },
      {
        action: "annotate",
        outcome: "succeeded",
        requestedBy: "the patient",
        entities: [note?.iri],
        digest: await requestBodyDigest(canonicalJson(question)),
      },
    );

    // Another person sends it again, its keys in another order: it is a retry, which writes nothing but its own record.
    const reordered = Object.fromEntries(Object.entries(question).reverse());
    assert.deepEqual(await sally.write.annotate(reordered as never), written);
    assert.deepEqual(
      acts().map(({ id: each, saidBy, started }) => [
        each,
        saidBy[0]?.name,
        started,
      ]),
      [[act?.id, "the patient", act?.started]],
    );
    assert.deepEqual(
      audited(question.id).map(({ outcome, entities, requestedBy }) => [
        outcome,
        entities,
        requestedBy?.name,
      ]),
      [
        ["succeeded", [note?.iri], "Sally"],
        ["succeeded", [note?.iri], "the patient"],
      ],
    );
  });

  it("retracts the question and leaves it where it is, and says what it took back", async () => {
    const [question] = rows(pod.store.activity()).filter(
      ({ kind }) => kind === "note",
    );
    const ref = pod.refs.of(question!.id)!;
    const called = id();
    assert.deepEqual(await session.write.retract({ id: called, what: ref }), {
      retracted: ref,
    });
    assert.equal(pod.refs.resolve(ref)?.is, "annotation");
    const [retraction] = rows(pod.store.activity()).filter(
      ({ kind }) => kind === "retraction",
    );
    assert.deepEqual(
      {
        records: retraction?.records,
        saidBy: retraction?.saidBy.map(({ name }) => name),
      },
      { records: 1, saidBy: ["the patient"] },
    );
    assert.deepEqual(
      audited(called).map(({ action, outcome }) => [action, outcome]),
      [["retract", "succeeded"]],
    );
    const onVersion = await session.write.annotate({
      id: id(),
      text: "And this reading?",
      about: [lab.version],
      purpose: "comment",
    });
    assert.ok("annotation" in onVersion, JSON.stringify(onVersion));
    const [again] = rows(pod.store.activity()).filter(
      ({ kind, id: noted }) =>
        kind === "note" &&
        noted ===
          pod.refs.resolve((onVersion as { annotation: string }).annotation)
            ?.iri,
    );
    assert.equal(again?.records, 1);
  });

  it("judges two records the same, and joins their entry; a later answer about a medicine replaces the one before and both stay, and the entry shows the answer that stands beside its status", async () => {
    const [one, other] = lisinopril;
    const medication = (name: string) =>
      rows(pod.store.entries({ kind: "medication", q: name }))[0]!;
    const statusBefore = medication("amlodipine").status;
    assert.equal(medication("amlodipine").takingAnswer, undefined);
    assert.equal(pod.store.entry(amlodipine.entry)?.takingAnswers, undefined);
    const before = rows(pod.store.entries({ kind: "medication" })).length;
    const written = await session.write.judge({
      id: id(),
      verdict: "same",
      members: [one!.ref, other!.ref],
    });
    assert.match(
      (written as { judgment: string }).judgment,
      /^judgment:[0-9a-f]{12}$/,
    );
    assert.equal(
      rows(pod.store.entries({ kind: "medication" })).length,
      before - 1,
    );
    assert.equal(
      pod.store.entry(pod.store.record(one!.ref)?.entryRef ?? "")?.members
        .length,
      2,
    );

    // An answer over each of the joined records, the later one a related person's: the entry's own answer is the newest,
    // every answer that stands is in its detail, and neither touches its status.
    const lisinoprilStatus = medication("lisinopril").status;
    const said = await session.write.judge({
      id: id(),
      verdict: "taking",
      members: [one!.ref],
    });
    const hers = await sally.write.judge({
      id: id(),
      verdict: "notSureIfTaking",
      members: [other!.ref],
    });
    const mine = (said as { judgment: string }).judgment;
    const sallys = (hers as { judgment: string }).judgment;
    const shownAnswers = pod.store.entry(
      medication("lisinopril").ref ?? "",
    )?.takingAnswers;
    assert.deepEqual(
      shownAnswers?.map(({ answer, saidBy, judgment }) => [
        answer,
        saidBy,
        judgment,
      ]),
      [
        ["notSureIfTaking", sallyRef, sallys],
        ["taking", pod.refs.of(pod.subject), mine],
      ],
    );
    assert.match(shownAnswers?.[0]?.at ?? "", /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(medication("lisinopril").takingAnswer, shownAnswers?.[0]);
    assert.deepEqual(
      pod.store.entry(medication("lisinopril").ref ?? "")?.takingAnswer,
      shownAnswers?.[0],
    );
    assert.equal(medication("lisinopril").status, lisinoprilStatus);
    // The model's tools are given the entry as before: the answers name a person and a judgment by reference.
    assert.deepEqual(
      Object.keys(
        TOOL_READS.entry(pod.store, medication("lisinopril").ref),
      ).filter((key) => key.startsWith("takingAnswer")),
      [],
    );

    const taking = await session.write.judge({
      id: id(),
      verdict: "taking",
      members: [amlodipine.ref],
    });
    const stopped = await session.write.judge({
      id: id(),
      verdict: "stoppedTaking",
      members: [amlodipine.ref],
    });
    const stands = pod.store
      .record(amlodipine.ref)
      ?.judgments.map(({ ref, verdict, stands: standing }) => [
        ref,
        verdict,
        standing,
      ]);
    assert.deepEqual(stands, [
      [(taking as { judgment: string }).judgment, `${CASCADE}Taking`, false],
      [
        (stopped as { judgment: string }).judgment,
        `${CASCADE}StoppedTaking`,
        true,
      ],
    ]);

    // Only the answer that stands is in the entry, the one it replaced is not, and the status is what it was.
    const answerOf = () => ({
      row: medication("amlodipine").takingAnswer,
      detail: pod.store.entry(amlodipine.entry)?.takingAnswers,
    });
    const asked = (verdict: string, judgment: unknown) => [
      verdict,
      (judgment as { judgment: string }).judgment,
    ];
    assert.deepEqual(
      [answerOf().row].map((row) => [row?.answer, row?.judgment]),
      [asked("stoppedTaking", stopped)],
    );
    assert.deepEqual(
      answerOf().detail?.map(({ answer, judgment }) => [answer, judgment]),
      [asked("stoppedTaking", stopped)],
    );
    assert.equal(medication("amlodipine").status, statusBefore);

    // The answer taken back no longer replaces the one before it, which stands again.
    await session.write.retract({
      id: id(),
      what: (stopped as { judgment: string }).judgment,
    });
    assert.deepEqual(
      pod.store
        .record(amlodipine.ref)
        ?.judgments.map(({ stands: standing }) => standing),
      [true, false],
    );
    assert.deepEqual(
      answerOf().detail?.map(({ answer, judgment }) => [answer, judgment]),
      [asked("taking", taking)],
    );

    // Taken back too, none stands, and the entry has no answer key at all.
    await session.write.retract({
      id: id(),
      what: (taking as { judgment: string }).judgment,
    });
    assert.deepEqual(answerOf(), { row: undefined, detail: undefined });
    assert.equal(medication("amlodipine").status, statusBefore);
  });

  it("places one record's state before another's, and the entry of the records a Same joined leads with the other; states of records no Same joins are filed too", async () => {
    const [one] = lisinopril;
    const entry = () =>
      pod.store.entry(pod.store.record(one!.ref)?.entryRef ?? "");
    const [leading, led] = entry()?.members.map(({ ref }) => ref ?? "") ?? [];
    assert.ok(
      leading && led && leading !== led,
      "the entry has no two members",
    );

    const written = await session.write.judge({
      id: id(),
      verdict: "before",
      members: [leading, led],
      earlier: stateOf(leading),
      later: stateOf(led),
    });
    assert.match(
      (written as { judgment: string }).judgment,
      /^judgment:[0-9a-f]{12}$/,
    );
    assert.deepEqual(
      entry()?.members.map(({ ref }) => ref),
      [led, leading],
    );

    // Each record's read lists it, saying which revision is earlier, so an app that kept no answer can find it to retract.
    const judgment = (written as { judgment: string }).judgment;
    const listed = (record: string) =>
      pod.store
        .record(record)
        ?.judgments.filter(({ ref }) => ref === judgment)
        .map(({ verdict, stands, earlier, earlierRef }) => [
          verdict,
          stands,
          earlier,
          earlierRef,
        ]);
    const standing = [
      `${CASCADE}Before`,
      true,
      pod.refs.resolve(currentOf(leading))?.iri,
      currentOf(leading),
    ];
    assert.deepEqual(listed(leading), [standing]);
    assert.deepEqual(listed(led), [standing]);
    await session.write.retract({ id: id(), what: judgment });
    for (const record of [leading, led])
      assert.deepEqual(
        listed(record)?.map(([, stands]) => stands),
        [false],
      );

    const unjoined = await session.write.judge({
      id: id(),
      verdict: "before",
      members: [amlodipine.ref, lab.ref],
      earlier: stateOf(amlodipine.ref),
      later: stateOf(lab.ref),
    });
    assert.match(
      (unjoined as { judgment: string }).judgment,
      /^judgment:[0-9a-f]{12}$/,
    );
  });

  it("attributes what Sally said to her, in her role, and writes it down as whoever runs the pod", async () => {
    const said = await session.write.annotate({
      id: id(),
      text: "Mum was on this too.",
      about: [lisinopril[0]!.ref],
      purpose: "comment",
      saidBy: sallyRef,
    });
    const own = await sally.write.annotate({
      id: id(),
      text: "I am writing this myself.",
      about: [lisinopril[0]!.ref],
      purpose: "comment",
    });
    const named = (answer: object) =>
      rows(pod.store.activity()).find(
        ({ id: each }) =>
          each ===
          pod.refs.resolve((answer as { annotation: string }).annotation)?.iri,
      );
    assert.deepEqual(
      [named(said), named(own)].map((act) => [
        act?.saidBy.map(({ name }) => name),
        act?.writtenDownBy.map(({ name }) => name),
      ]),
      [
        [["Sally"], ["the patient"]],
        [["Sally"], ["Sally"]],
      ],
    );
  });

  it("says which model drafted what the person said yes to, on each call, and the person still said it", async () => {
    const model = {
      iri: "https://app.example/models/drafter",
      label: "Drafter",
      version: "2026-11",
    };
    const by = { draftedByModel: model };
    const judged = await session.write.judge({
      id: id(),
      verdict: "agreed",
      members: [amlodipine.ref],
      ...by,
    });
    const noted = await session.write.annotate({
      id: id(),
      text: "Is this the dose I should be on?",
      about: [amlodipine.ref],
      purpose: "question",
      ...by,
    });
    const retraction = id();
    const retracted = await session.write.retract({
      id: retraction,
      what: (noted as { annotation: string }).annotation,
      ...by,
    });
    assert.equal(
      (retracted as { written?: boolean }).written,
      undefined,
      JSON.stringify(retracted),
    );
    const act = (name: string) =>
      rows(pod.store.activity({ limit: 500 })).find(
        ({ id: each }) => each === (pod.refs.resolve([name])[0]?.iri ?? name),
      );
    const drafted = [
      act((judged as { judgment: string }).judgment),
      act((noted as { annotation: string }).annotation),
      act(retraction),
    ];
    assert.deepEqual(
      drafted.map((one) => [
        one?.kind,
        one?.proposedByModel,
        one?.proposedBy?.label,
        one?.proposedBy?.version,
        one?.saidBy.map(({ name }) => name),
        one?.writtenDownBy.map(({ name }) => name),
      ]),
      [
        [
          "judgment",
          true,
          "Drafter",
          "2026-11",
          ["the patient"],
          ["the patient"],
        ],
        ["note", true, "Drafter", "2026-11", ["the patient"], ["the patient"]],
        [
          "retraction",
          true,
          "Drafter",
          "2026-11",
          ["the patient"],
          ["the patient"],
        ],
      ],
    );
    assert.deepEqual(
      new Set(drafted.map((one) => one?.proposedBy?.id)),
      new Set([model.iri]),
    );
    const own = await session.write.judge({
      id: id(),
      verdict: "declined",
      members: [amlodipine.ref],
    });
    assert.deepEqual(
      [act((own as { judgment: string }).judgment)].map((one) => [
        one?.proposedByModel,
        one?.proposedBy,
      ]),
      [[false, null]],
    );
  });

  it("makes the records of a profile an import left unanswered the person's by the review item's isMe sent with an id, and leaves another's out by its notMe, each with its audit record", async () => {
    const unanswered = () =>
      pod.store.review().filter(({ kind }) => kind === "profile-unanswered");
    const before = unanswered().map(({ aboutRef }) => aboutRef);
    const imported = id();
    const pulled = await session.import(twoPatients(), {
      id: imported,
      match: false,
    });
    assert.ok(!("written" in pulled), JSON.stringify(pulled));
    const [mine, theirs] = unanswered().filter(
      ({ aboutRef }) => !before.includes(aboutRef),
    );
    const leftOutFor = (item?: { aboutRef?: string }) =>
      pod.store
        .leftOut()
        .filter(({ becauseRef }) => becauseRef === item?.aboutRef);
    const records = leftOutFor(mine).map(({ ref }) => ref ?? "");
    assert.equal(records.length, 1);

    const about = id();
    const claimed = await session.write.judge({
      id: about,
      ...mine!.answers!.isMe,
    });
    assert.match(
      (claimed as { judgment: string }).judgment,
      /^judgment:[0-9a-f]{12}$/,
    );
    assert.deepEqual(leftOutFor(mine), []);
    assert.deepEqual(
      records.map((ref) => pod.store.record(ref)?.entryRef !== undefined),
      [true],
    );

    const reasons = () => leftOutFor(theirs).map(({ reason }) => reason);
    assert.deepEqual(reasons(), [`${CASCADE}PatientProfileNotClaimed`]);
    const notAbout = id();
    await session.write.judge({ id: notAbout, ...theirs!.answers!.notMe });
    assert.deepEqual(reasons(), [`${CASCADE}PatientProfileJudgedNotAbout`]);
    assert.deepEqual(
      [imported, about, notAbout].map((call) =>
        audited(call).map(({ action, outcome, requestedBy }) => [
          action,
          outcome,
          requestedBy?.name,
        ]),
      ),
      [
        [["import", "succeeded", "the patient"]],
        [["judge", "succeeded", "the patient"]],
        [["judge", "succeeded", "the patient"]],
      ],
    );
  });

  it("makes an import's records whose patient it does not hold the subject's by its `for`, leaves the reads as they were before it once that naming is retracted, and gives them back by a judge importedFor of the import's documents", async () => {
    const base = "https://fhir.no-patient-held.invalid/r4";
    const files = pullFiles(
      {
        fhirBase: base,
        patient: "p-1",
        source: "No Patient Held Clinic",
        retrievedAt: "2026-11-02T09:00:00Z",
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            {
              fullUrl: `${base}/AllergyIntolerance/a-1`,
              resource: {
                resourceType: "AllergyIntolerance",
                id: "a-1",
                code: {
                  coding: [
                    {
                      system: "http://snomed.info/sct",
                      code: "91935009",
                      display: "Peanuts",
                    },
                  ],
                },
                patient: { reference: "Patient/p-1" },
              },
            },
          ],
        },
      },
      "pull",
    );
    // What the reads show the person: each kind's entries, and the allergies listed.
    const reads = () =>
      JSON.stringify([
        pod.store.counts().map(({ kind, entries }) => [kind, entries]),
        rows(pod.store.entries({ kind: "allergy", fields: ["id"] })),
      ]);
    const before = reads();
    const leftOutBefore = pod.store.leftOut().map(({ record }) => record);

    const refused = await session.import(files, {
      match: false,
      for: { id: id(), subject: sallyRef },
    });
    assert.equal((refused as { written?: boolean }).written, false);
    assert.equal(reads(), before);

    const naming = id();
    const imported = (await session.import(files, {
      match: false,
      for: { id: naming, subject: pod.subject },
    })) as { activity?: string; importedFor?: string };
    assert.match(imported.importedFor ?? "", /^judgment:[0-9a-f]{12}$/);
    const named = reads();
    assert.notEqual(named, before);
    assert.deepEqual(
      pod.store
        .leftOut()
        .filter(({ record }) => !leftOutBefore.includes(record)),
      [],
    );

    await session.write.retract({ id: id(), what: imported.importedFor! });
    assert.equal(reads(), before);
    assert.deepEqual(
      pod.store
        .leftOut()
        .filter(({ record }) => !leftOutBefore.includes(record))
        .map(({ reason }) => reason),
      [`${CASCADE}PatientProfileNotClaimed`],
    );

    const again = await session.write.judge({
      id: id(),
      verdict: "importedFor",
      subject: pod.subject,
      members: [...(pod.store.import(imported.activity!)?.documents ?? [])],
    });
    assert.match((again as { judgment?: string }).judgment ?? "", /^judgment:/);
    assert.equal(reads(), named);
    assert.deepEqual(
      [naming].map((call) => audited(call).map(({ action }) => action)),
      [["judge"]],
    );
  });

  it("leaves no join behind once a naming is taken back: two courses a named statement bridged are two entries again, and the review is as it was", async () => {
    const ndc = "https://ns.cascadeprotocol.org/codes/ndc11/99999000011";
    for (const [drugName, from, to] of [
      ["Bridgepril, winter", "2024-01-01", "2024-03-31"],
      ["Bridgepril, summer", "2024-05-01", "2024-07-31"],
    ] as const) {
      const entered = await session.write.enter({
        id: id(),
        records: [
          {
            kind: "medication",
            fields: {
              drugName,
              ndcCode: ndc,
              prescribedOrReported: "reportedUse",
              medicationUseStartDate: from,
              medicationUseEndDate: to,
            },
          },
        ],
      });
      assert.ok(!("refused" in entered), JSON.stringify(entered));
    }
    const base = "https://fhir.bridge-statement.invalid/r4";
    const files = pullFiles(
      {
        fhirBase: base,
        patient: "p-bridge",
        source: "Bridge Pharmacy",
        retrievedAt: "2026-11-03T09:00:00Z",
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            {
              fullUrl: `${base}/MedicationStatement/ms-1`,
              resource: {
                resourceType: "MedicationStatement",
                id: "ms-1",
                status: "completed",
                medicationCodeableConcept: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/sid/ndc",
                      code: "99999000011",
                    },
                  ],
                  text: "Bridgepril, spring",
                },
                subject: { reference: "Patient/p-bridge" },
                effectivePeriod: { start: "2024-02-01", end: "2024-06-30" },
              },
            },
          ],
        },
      },
      "pull",
    );
    // The medicine's entries, each by its members' names, and what the review lists.
    const entries = () =>
      rows(
        pod.store.entries({
          kind: "medication",
          q: "Bridgepril",
          fields: ["id"],
        }),
      )
        .map(({ id: entry }) =>
          (pod.store.entry(entry ?? "")?.members ?? [])
            .map(({ name }) => name)
            .sort()
            .join(" + "),
        )
        .sort();
    const review = () =>
      pod.store
        .review()
        .map(
          ({ kind, names }) =>
            `${kind} ${names.map(({ iri }) => iri).join(" ")}`,
        );
    const leftOutBefore = pod.store.leftOut().map(({ record }) => record);
    // The profile the statement's record names, once it is left out.
    const statement = () =>
      pod.store
        .leftOut()
        .filter(({ record }) => !leftOutBefore.includes(record))
        .map(({ because }) => because)
        .join(" ");
    const [entriesBefore, reviewBefore] = [entries(), review()];
    assert.deepEqual(entriesBefore, [
      "Bridgepril, summer",
      "Bridgepril, winter",
    ]);

    const imported = (await session.import(files, {
      for: { id: id(), subject: pod.subject },
    })) as { importedFor?: string };
    assert.deepEqual(entries(), [
      "Bridgepril, spring + Bridgepril, summer + Bridgepril, winter",
    ]);

    await session.write.retract({ id: id(), what: imported.importedFor! });
    assert.deepEqual(entries(), entriesBefore);
    // As an import named for no one leaves it: the statement's profile is asked about again, and nothing else is new.
    assert.deepEqual(
      review().filter((item) => !reviewBefore.includes(item)),
      [`profile-unanswered ${statement()}`],
    );
    assert.deepEqual(
      reviewBefore.filter((item) => !review().includes(item)),
      [],
    );
  });

  it("refuses, before the import writes, each `for` the judge call filing it would refuse", async () => {
    const files = twoPatients();
    const used = id();
    const earlier = (await session.write.enter({
      id: used,
      records: [{ kind: "condition", fields: { conditionName: "Hay fever" } }],
    })) as object;
    assert.ok(!("refused" in earlier), JSON.stringify(earlier));
    const own = id();
    for (const [what, on, options, refused] of [
      [
        "its own id for the naming's",
        session,
        { id: own, for: { id: own, subject: pod.subject } },
        /is the import's own id/,
      ],
      [
        "an id an earlier call carried",
        session,
        { for: { id: used, subject: pod.subject } },
        /names what another call wrote/,
      ],
      [
        "a session for no one",
        forNoOne,
        { for: { id: id(), subject: pod.subject } },
        /the session is for no one/,
      ],
    ] as const) {
      const before = held();
      const answer = (await on.import(files, { match: false, ...options })) as {
        written?: boolean;
        refused?: string;
      };
      assert.equal(answer.written, false, what);
      assert.match(answer.refused ?? "", refused, what);
      assert.equal(held(), before, what);
    }
  });

  it("says whom an import is for in the imports read and in the import's own, by the naming that stands, and null once it is taken back", async () => {
    const base = "https://fhir.named-import.invalid/r4";
    const files = pullFiles(
      {
        fhirBase: base,
        patient: "p-named",
        source: "Named Import Clinic",
        retrievedAt: "2026-11-05T09:00:00Z",
        bundle: {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            {
              fullUrl: `${base}/Immunization/i-1`,
              resource: {
                resourceType: "Immunization",
                id: "i-1",
                status: "completed",
                vaccineCode: {
                  coding: [
                    { system: "http://hl7.org/fhir/sid/cvx", code: "115" },
                  ],
                  text: "Tdap",
                },
                patient: { reference: "Patient/p-named" },
                occurrenceDateTime: "2026-05-30",
              },
            },
          ],
        },
      },
      "pull",
    );
    const imported = (await session.import(files, {
      match: false,
      for: { id: id(), subject: pod.subject },
    })) as { activity: string; importedFor: string };
    const said = () => [
      rows(pod.store.imports()).find(({ id: act }) => act === imported.activity)
        ?.importedFor,
      pod.store.import(imported.activity)?.importedFor,
    ];
    const named = {
      judgment: imported.importedFor,
      person: pod.refs.of(pod.subject),
    };
    assert.deepEqual(said(), [named, named]);
    await session.write.retract({ id: id(), what: imported.importedFor });
    assert.deepEqual(said(), [null, null]);
  });

  it("gives a naming none of the records of a profile an earlier import brought, and does not ask about a profile whose records it gives", async () => {
    const base = "https://fhir.mom-and-finn.invalid/r4";
    const pull = (patient: string, entry: object[]) =>
      pullFiles(
        {
          fhirBase: base,
          patient,
          source: "Mom and Finn Clinic",
          retrievedAt: "2026-11-04T09:00:00Z",
          bundle: { resourceType: "Bundle", type: "collection", entry },
        },
        "pull",
      );
    const allergy = (key: string, patient: string, display: string) => ({
      fullUrl: `${base}/AllergyIntolerance/${key}`,
      resource: {
        resourceType: "AllergyIntolerance",
        id: key,
        code: {
          coding: [
            { system: "http://snomed.info/sct", code: "91935009", display },
          ],
        },
        patient: { reference: `Patient/${patient}` },
      },
    });
    const mom = await session.import(
      pull("mom", [
        {
          fullUrl: `${base}/Patient/mom`,
          resource: {
            resourceType: "Patient",
            id: "mom",
            name: [{ family: "Lindqvist", given: ["Ingrid"] }],
          },
        },
      ]),
      { match: false },
    );
    assert.ok(!("refused" in mom), JSON.stringify(mom));
    const unanswered = () =>
      pod.store
        .review()
        .filter(({ kind }) => kind === "profile-unanswered")
        .map(({ about }) => about);
    const leftOut = () => pod.store.leftOut().map(({ record }) => record);
    const [askedBefore, leftOutBefore] = [unanswered(), leftOut()];
    await session.import(
      pull("finn", [
        allergy("a-mom", "mom", "Peanuts, Mom's"),
        allergy("a-finn", "finn", "Peanuts, Finn's"),
      ]),
      { match: false, for: { id: id(), subject: pod.subject } },
    );
    // Mom's allergy names a profile the pod holds, and stays unclaimed, its profile asked about; Finn's names one it does
    // not, and is the subject's, its profile not asked about.
    assert.deepEqual(
      pod.store
        .leftOut()
        .filter(({ record }) => !leftOutBefore.includes(record))
        .map(({ reason }) => reason),
      [`${CASCADE}PatientProfileNotClaimed`],
    );
    const asked = unanswered().filter(
      (profile) => !askedBefore.includes(profile),
    );
    assert.equal(asked.length, 1);
    // The profile asked about is Mom's, which the pod holds; Finn's, which it does not, is not asked about.
    assert.deepEqual(
      asked.map((profile) => pod.store.record(profile)?.sourceRecordId),
      ["mom"],
    );
  });

  it("says in one body what a medicine was given for, and the link stands on the medicine and on the condition", async () => {
    const entered = (await session.write.enter({
      id: id(),
      records: [{ kind: "condition", fields: { conditionName: "Asthma" } }],
    })) as { records: { ref: string }[] };
    condition = entered.records[0]!.ref;
    const written = await session.write.judge({
      id: id(),
      verdict: "givenForLink",
      from: amlodipine.ref,
      to: [condition],
    });
    const { judgment } = written as { judgment: string };
    assert.match(judgment, /^judgment:[0-9a-f]{12}$/);
    const linksOf = (record: string) =>
      pod.store
        .record(record)
        ?.judgments.filter(({ ref }) => ref === judgment)
        .map(({ verdict, stands, from, fromRef }) => [
          verdict,
          stands,
          from,
          fromRef,
        ]);
    const medicine = pod.store.record(amlodipine.ref)?.id;
    const link = [[`${CASCADE}GivenForLink`, true, medicine, amlodipine.ref]];
    assert.deepEqual(
      [linksOf(amlodipine.ref), linksOf(condition)],
      [link, link],
    );
  });

  it("links a concern, a note, to a condition: the link stands on the condition and the note stays about what it was about", async () => {
    const noted = await session.write.annotate({
      id: id(),
      text: "Is my cough this?",
      about: [lab.ref],
      purpose: "question",
    });
    concern = (noted as { annotation: string }).annotation;
    const written = await session.write.judge({
      id: id(),
      verdict: "isAboutLink",
      from: concern,
      to: [condition],
    });
    const { judgment } = written as { judgment: string };
    const stands = (record: string) =>
      pod.store
        .record(record)
        ?.judgments.filter(({ ref }) => ref === judgment)
        .map(({ verdict, stands: standing }) => [verdict, standing]);
    assert.deepEqual(stands(condition), [[`${CASCADE}IsAboutLink`, true]]);
    assert.deepEqual(stands(lab.ref), []);
    const acts = [];
    for (let page = pod.store.activity(); ;) {
      acts.push(...rows(page));
      if (page.next === undefined) break;
      page = pod.store.activity({ cursor: page.next });
    }
    const [note] = acts.filter(
      ({ kind, id: each }) =>
        kind === "note" && each === pod.refs.resolve([concern])[0]?.iri,
    );
    assert.equal(note?.records, 1);
  });

  describe("refuses what the rules refuse, writes nothing, and says why", () => {
    /** Each call of `session` with `body` must answer `{ written: false, ... }`, change nothing and leave a refused audit record. */
    async function refusedAll(
      call: "judge" | "annotate" | "retract",
      table: readonly [
        why: string,
        body: () => unknown,
        answer:
          { refused: RegExp } | { invalid: { key: string; ref: string }[] },
        by?: () => Session,
      ][],
    ) {
      const failures: string[] = [];
      for (const [why, body, answer, by] of table) {
        const before = held();
        const asked = body();
        const done = await (by?.() ?? session).write[call](asked as never);
        const [latest] = rows(pod.store.audit());
        const refusal = "refused" in answer ? answer.refused : undefined;
        if (/\[object /.test(JSON.stringify(done)))
          failures.push(
            `${why}: names a thing as an object: ${JSON.stringify(done)}`,
          );
        const as =
          refusal === undefined
            ? JSON.stringify(done) ===
                JSON.stringify({ written: false, ...answer }) &&
              latest?.refusedBecause ===
                `${(answer as { invalid: { key: string; ref: string }[] }).invalid.map(({ key, ref }) => `${key} ${ref}`).join(", ")} ${(answer as { invalid: unknown[] }).invalid.length === 1 ? "is" : "are"} no valid reference`
            : (done as { written?: boolean }).written === false &&
              refusal.test((done as { refused?: string }).refused ?? "");
        if (
          !as ||
          held() !== before ||
          latest?.outcome !== "refused" ||
          latest.entities.length > 0
        )
          failures.push(`${why}: ${JSON.stringify(done)}`);
      }
      assert.deepEqual(failures, []);
    }

    const ids = {
      judgment: id(),
    };
    const drafter = "https://app.example/models/drafter";
    const drafting: [why: string, model: unknown, refused: RegExp][] = [
      ["that is no object", "Drafter", /draftedByModel is an object/],
      ["with no label", { iri: drafter }, /draftedByModel takes label/],
      ["with no iri", { label: "Drafter" }, /draftedByModel takes iri/],
      [
        "with an iri that is no IRI",
        { iri: "the drafter", label: "Drafter" },
        /draftedByModel\.iri is malformed/,
      ],
      [
        "with an iri written as a short reference",
        { iri: "person:abcdefabcdef", label: "Drafter" },
        /draftedByModel\.iri is malformed: The model's full name, an IRI of the app's choosing, which is no short reference\. It got "person:abcdefabcdef"\.$/,
      ],
      [
        "with a label of spaces",
        { iri: drafter, label: "  " },
        /draftedByModel\.label is malformed: What the model is called: at least one character that is not a space\./,
      ],
      [
        "with an empty version",
        { iri: drafter, label: "Drafter", version: "" },
        /draftedByModel\.version is at least 1 character/,
      ],
      [
        "with a key it does not take",
        { iri: drafter, label: "Drafter", name: "Drafter" },
        /draftedByModel takes no name/,
      ],
    ];
    const judgeBody = (over: object = {}) => ({
      id: id(),
      verdict: "same",
      members: lisinopril.map(({ ref }) => ref),
      ...over,
    });
    const about = (over: object = {}) =>
      judgeBody({
        verdict: "about",
        subject: pod.store.subjects()[0]?.ref,
        members: [profileRef],
        ...over,
      });

    const link = (over: object = {}, without?: string) =>
      Object.fromEntries(
        Object.entries({
          id: id(),
          verdict: "givenForLink",
          from: amlodipine.ref,
          to: [condition],
          ...over,
        }).filter(([key]) => key !== without),
      );

    const before = (over: object = {}, without?: string) =>
      Object.fromEntries(
        Object.entries({
          id: id(),
          verdict: "before",
          members: [lab.ref, amlodipine.ref],
          earlier: stateOf(lab.ref),
          later: stateOf(amlodipine.ref),
          ...over,
        }).filter(([key]) => key !== without),
      );

    /** A document the lab result's current revision was not read from. */
    const elsewhere = () => {
      const documentsOf = (record: string) =>
        pod.store
          .entry(pod.store.record(record)?.entryRef ?? "")
          ?.members.find(({ ref }) => ref === record)?.documentRefs ?? [];
      const labs = documentsOf(lab.ref);
      return (
        [amlodipine.ref, allergy.ref, ...lisinopril.map(({ ref }) => ref)]
          .flatMap(documentsOf)
          .find((document) => !labs.includes(document)) ?? ""
      );
    };

    it("judge: a body of no shape, a thing the call does not take, and a bad name", async () => {
      await session.write.judge({
        id: ids.judgment,
        verdict: "declined",
        members: [allergy.ref],
      });
      const absent = "medication@r:000000000000";
      await refusedAll("judge", [
        [
          "a body that is no object",
          () => "same",
          { refused: /no JSON object/ },
        ],
        [
          "a key it does not take: the verdict's arm names its keys",
          () => judgeBody({ replaces: "x" }),
          {
            refused:
              /^same takes no replaces: its keys are id, verdict, saidBy, draftedByModel and members\./,
          },
        ],
        [
          "no members: the arm says what members takes",
          () => ({ ...judgeBody(), members: undefined }),
          { refused: /^same takes members: A record, by .*\. It got none\.$/ },
        ],
        [
          "an id in capitals",
          () => judgeBody({ id: id().toUpperCase() }),
          { refused: /lower case/ },
        ],
        [
          "a verdict of another call",
          () => judgeBody({ verdict: "acknowledged" }),
          {
            refused:
              /^verdict is one of .+, not "acknowledged"\. A verdict no arm takes is refused: it is written another way\.$/,
          },
        ],
        [
          "no verdict: the shared arm says what verdict takes",
          () => ({ ...judgeBody(), verdict: undefined }),
          {
            refused:
              /^judge takes verdict: The verdict's local name, its first letter in lower case\. It got none\.$/,
          },
        ],
        [
          "a verdict that is no string",
          () => judgeBody({ verdict: 7 }),
          {
            refused:
              /^verdict is a string: The verdict's local name, its first letter in lower case\. It got 7\.$/,
          },
        ],
        [
          "no member",
          () => judgeBody({ members: [] }),
          { refused: /members is a list of at least 2/ },
        ],
        [
          "an empty saidBy",
          () => judgeBody({ saidBy: "" }),
          { refused: /saidBy is at least 1 character/ },
        ],
        ...drafting.map(
          ([why, model, refused]): [
            string,
            () => unknown,
            { refused: RegExp },
          ] => [
            `a drafting model ${why}`,
            () => judgeBody({ draftedByModel: model }),
            { refused },
          ],
        ),
        [
          "a drafting model named like a record",
          () =>
            judgeBody({
              draftedByModel: { iri: lisinopril[0]!.iri, label: "Drafter" },
            }),
          { refused: /holds that is no model/ },
        ],
        [
          "a drafting model named like the call's own id",
          () => {
            const own = id();
            return judgeBody({
              id: own,
              draftedByModel: { iri: own, label: "Drafter" },
            });
          },
          { refused: /name this call gives what it writes/ },
        ],
        [
          "a drafting model the pod holds under another version",
          () =>
            judgeBody({
              draftedByModel: {
                iri: drafter,
                label: "Drafter",
                version: "2027-01",
              },
            }),
          { refused: /another label or version/ },
        ],
        [
          "one record the same: the arm refuses it for its shape",
          () => judgeBody({ members: [lisinopril[0]!.ref] }),
          { refused: /members is a list of at least 2/ },
        ],
        [
          "one record named twice the same: the rules refuse it",
          () =>
            judgeBody({ members: [lisinopril[0]!.ref, lisinopril[0]!.ref] }),
          { refused: /at least 2 records/ },
        ],
        [
          "a version for a member",
          () => judgeBody({ members: [lab.version, lisinopril[0]!.ref] }),
          {
            refused: new RegExp(
              `^${lab.version.replace(/\W/g, "\\$&")} is a version`,
            ),
          },
        ],
        [
          "an entry for a member",
          () => judgeBody({ members: [allergy.entry, lisinopril[1]!.ref] }),
          { refused: /is an entry/ },
        ],
        [
          "a patient profile for a member",
          () => judgeBody({ members: [profileRef, lisinopril[1]!.ref] }),
          { refused: /is a profile/ },
        ],
        [
          "a revision for a member",
          () => judgeBody({ members: [revisionRef, lisinopril[1]!.ref] }),
          { refused: /is a revision/ },
        ],
        [
          "a Before that names no earlier",
          () => before({}, "earlier"),
          { refused: /^before takes earlier: .*It got none\.$/ },
        ],
        [
          "a Before that names no later",
          () => before({}, "later"),
          { refused: /^before takes later: .*It got none\.$/ },
        ],
        [
          "a Before that names no members",
          () => before({}, "members"),
          { refused: /^before takes members: .*It got none\.$/ },
        ],
        [
          "a Before of one state as both",
          () => before({ members: [lab.ref], later: stateOf(lab.ref) }),
          {
            refused:
              /^before takes earlier and later that are two states: .* is both$/,
          },
        ],
        [
          "a Before whose earlier state is of a revision",
          () =>
            before({
              earlier: {
                record: revisionRef,
                document: stateOf(lab.ref).document,
              },
            }),
          {
            refused:
              /^\S+ is a revision: before's record is a record, named by an @r reference or a full name$/,
          },
        ],
        [
          "a Before whose later state is in a record, not a document",
          () =>
            before({
              later: { record: amlodipine.ref, document: allergy.ref },
            }),
          { refused: /is a record/ },
        ],
        [
          "a Before whose state is of a record it does not name among its members",
          () => before({ members: [lab.ref, lisinopril[0]!.ref] }),
          {
            refused:
              /^before's later is a state of .*, which is not among its members: a state's record is one of them$/,
          },
        ],
        [
          "a Before whose state is in a document that gave its record no state",
          () =>
            before({
              earlier: { record: lab.ref, document: elsewhere() },
            }),
          {
            refused:
              /no state: no import states that the document gives a version of that record/,
          },
        ],
        [
          "an Erroneous over a revision",
          () => judgeBody({ verdict: "erroneous", members: [revisionRef] }),
          {
            refused:
              /^\S+ is a revision: erroneous's members are records or documents, named by /,
          },
        ],
        [
          "an Erroneous over an import",
          () => judgeBody({ verdict: "erroneous", members: [importName()] }),
          {
            refused:
              /has no reference: erroneous's members are records or documents, named by/,
          },
        ],
        [
          "a link that names no from",
          () => link({}, "from"),
          { refused: /^givenForLink takes from: .*It got none\.$/ },
        ],
        [
          "a link that names no to",
          () => link({}, "to"),
          { refused: /^givenForLink takes to: .*It got none\.$/ },
        ],
        [
          "a link to nothing",
          () => link({ to: [] }),
          { refused: /to is a list of at least 1/ },
        ],
        [
          "a link with members, which it does not take",
          () => link({ members: [amlodipine.ref] }),
          { refused: /^givenForLink takes no members: its keys are / },
        ],
        [
          "a link from one of the records it is to",
          () => link({ to: [condition, amlodipine.ref] }),
          {
            refused:
              /^givenForLink takes from and to that are two records: .* is both$/,
          },
        ],
        [
          "an IsAboutLink from one of the records it is to",
          () =>
            link({ verdict: "isAboutLink", to: [condition, amlodipine.ref] }),
          {
            refused:
              /^isAboutLink takes from and to that are two records: .* is both$/,
          },
        ],
        [
          "a GivenForLink from a note",
          () => link({ from: concern }),
          {
            refused:
              /is an annotation: givenForLink's from is a record, named by an @r reference or a full name$/,
          },
        ],
        [
          "an IsAboutLink to a note",
          () => link({ verdict: "isAboutLink", to: [concern] }),
          {
            refused:
              /is an annotation: isAboutLink's to are records, named by an @r reference or a full name$/,
          },
        ],
        [
          "an IsAboutLink from an entry",
          () => link({ verdict: "isAboutLink", from: allergy.entry }),
          {
            refused:
              /is an entry: isAboutLink's from is a record or a note, named by an @r reference or an annotation: reference or a full name$/,
          },
        ],
        [
          "a link from a patient profile",
          () => link({ from: profileRef }),
          { refused: /is a profile: givenForLink's from is a record/ },
        ],
        [
          "a link to a revision",
          () => link({ to: [revisionRef] }),
          { refused: /is a revision: givenForLink's to are records/ },
        ],
        [
          "taking an allergy",
          () => judgeBody({ verdict: "taking", members: [allergy.ref] }),
          { refused: /taking takes medications only/ },
        ],
        [
          "an About that names no subject",
          () => judgeBody({ verdict: "about", members: [profileRef] }),
          {
            refused: /^about takes subject: The pod's subject.*It got none\.$/,
          },
        ],
        [
          "an About over a record",
          () => about({ members: [allergy.ref] }),
          { refused: /is a record: about's members are patient profiles/ },
        ],
        [
          "an About over two members",
          () => about({ members: [profileRef, allergy.ref] }),
          { refused: /^members is a list of at most 1/ },
        ],
        [
          "an About for a related person",
          () => about({ subject: sallyRef }),
          {
            refused:
              /is a related person: about's subject is the pod's subject, named by a person: reference or a full name: the pod's own subject, as store\.subjects\(\) gives it$/,
          },
        ],
        [
          "a NotAbout for a record",
          () => about({ verdict: "notAbout", subject: allergy.ref }),
          { refused: /is a record: notAbout's subject is the pod's subject/ },
        ],
        [
          "an About for a person the pod does not hold, over a profile it does not hold: each says its key",
          () =>
            about({
              subject: "person:000000000000",
              members: ["patient-profile:000000000000"],
            }),
          {
            invalid: [
              { key: "subject", ref: "person:000000000000" },
              { key: "members", ref: "patient-profile:000000000000" },
            ],
          },
        ],
        [
          "said by an allergy",
          () => judgeBody({ saidBy: allergy.ref }),
          { refused: /no person of this pod/ },
        ],
        [
          "an id another body used",
          () => judgeBody({ id: ids.judgment }),
          { refused: /names what another call wrote/ },
        ],
        [
          "an id that names the subject, which no call of the pod carries",
          () => judgeBody({ id: pod.subject }),
          { refused: /already holds.*no call/ },
        ],
        [
          "an id that names an import, whatever the call",
          () => judgeBody({ id: importName() }),
          { refused: /already holds.*no call/ },
        ],
        [
          "an import's full name for a Same's member: an import, which no judgment takes",
          () => judgeBody({ members: [importName(), lisinopril[0]!.ref] }),
          {
            refused:
              /is held by the pod and has no reference: same's members are records, named by/,
          },
        ],
        [
          "a record for an importedFor's member",
          () =>
            judgeBody({
              verdict: "importedFor",
              subject: pod.refs.of(pod.subject),
              members: [lisinopril[0]!.ref],
            }),
          { refused: /is a record: importedFor's members are documents/ },
        ],
        [
          "an import for an importedFor's member",
          () =>
            judgeBody({
              verdict: "importedFor",
              subject: pod.refs.of(pod.subject),
              members: [importName()],
            }),
          {
            refused:
              /has no reference: importedFor's members are documents, named by/,
          },
        ],
        [
          "no one who said it",
          () => judgeBody(),
          { refused: /no one said it/ },
          () => forNoOne,
        ],
        [
          "a medicine and a person the pod does not hold, each once",
          () =>
            judgeBody({
              members: [absent, lisinopril[0]!.ref, absent],
              saidBy: "person:000000000000",
            }),
          {
            invalid: [
              { key: "members", ref: absent },
              { key: "saidBy", ref: "person:000000000000" },
            ],
          },
        ],
      ]);
    });

    it("annotate: a body of no shape, a thing a note is not about, and no one who said it", async () => {
      const first = {
        id: id(),
        text: "Is this still right?",
        about: [lisinopril[0]!.ref],
        purpose: "question",
      };
      await session.write.annotate(first as never);
      const body = (over: object = {}) => ({ ...first, id: id(), ...over });
      await refusedAll("annotate", [
        [
          "about nothing",
          () => body({ about: [] }),
          { refused: /about is a list of at least 1/ },
        ],
        [
          "no text",
          () => body({ text: "" }),
          { refused: /text is at least 1 character/ },
        ],
        [
          "text that is no string",
          () => body({ text: 7 }),
          { refused: /text is a string/ },
        ],
        [
          "a purpose that is a reminder",
          () => body({ purpose: "reminder" }),
          { refused: /purpose is one of question, comment/ },
        ],
        [
          "an entry",
          () => body({ about: [allergy.entry] }),
          { refused: /is an entry/ },
        ],
        [
          "a person",
          () => body({ about: [sallyRef] }),
          { refused: /is a person/ },
        ],
        [
          "a patient profile",
          () => body({ about: [profileRef] }),
          { refused: /is a profile/ },
        ],
        [
          "a revision",
          () => body({ about: [revisionRef] }),
          { refused: /is a revision/ },
        ],
        [
          "an id with another text",
          () => ({ ...first, text: "Reworded." }),
          { refused: /names what another call wrote/ },
        ],
        [
          "a session for no one and no saidBy",
          () => body(),
          { refused: /no one said it/ },
          () => forNoOne,
        ],
        [
          "a saidBy on a session for no one: the recorder is no one",
          () => body({ saidBy: pod.refs.of(pod.subject) }),
          { refused: /names no recorder/ },
          () => forNoOne,
        ],
        [
          "a reference to nothing",
          () => body({ about: ["allergy@r:000000000000"] }),
          { invalid: [{ key: "about", ref: "allergy@r:000000000000" }] },
        ],
      ]);
    });

    it("retract: a body of no shape, and a thing that is no judgment, note or record", async () => {
      const body = (what: string) => ({ id: id(), what });
      await refusedAll("retract", [
        [
          "nothing named",
          () => body(""),
          { refused: /what is at least 1 character/ },
        ],
        ["a version", () => body(lab.version), { refused: /is a version/ }],
        ["an entry", () => body(allergy.entry), { refused: /is an entry/ }],
        ["a person", () => body(sallyRef), { refused: /is a person/ }],
        [
          "a patient profile",
          () => body(profileRef),
          { refused: /is a profile/ },
        ],
        ["a revision", () => body(revisionRef), { refused: /is a revision/ }],
        [
          "an import's full name: held, but with no reference",
          () => body(importName()),
          { refused: /has no reference/ },
        ],
        [
          "a question the pod does not hold",
          () => body("annotation:000000000000"),
          { invalid: [{ key: "what", ref: "annotation:000000000000" }] },
        ],
      ]);
    });

    it("leaves the id of a write that wrote nothing free", async () => {
      const call = id();
      const body = {
        id: call,
        text: "A reminder.",
        about: [lisinopril[0]!.ref],
        purpose: "reminder",
      };
      assert.equal(
        ((await session.write.annotate(body as never)) as { written?: boolean })
          .written,
        false,
      );
      const fixed = await session.write.annotate({
        ...body,
        purpose: "comment",
      });
      assert.match(
        (fixed as { annotation: string }).annotation,
        /^annotation:/,
      );
      assert.deepEqual(
        audited(call).map(({ outcome }) => outcome),
        ["succeeded", "refused"],
      );
    });
  });

  it("writes the body's canonical JSON: the digest of the vocabulary's worked example, and no digest for what is no I-JSON", async () => {
    const body = {
      id: "urn:uuid:a81f3c09-d6e2-4b7a-9c15-3e8d2f6b0a47",
      text: "Should I be on a statin?",
      about: ["lab-result@r:4ce8a2d917c3"],
      purpose: "question",
    };
    assert.equal(
      await requestBodyDigest(canonicalJson(body)),
      "ni:///sha-256;5bRN7a5gkLUdiGjwrfq5qleOj9umIjdQ_y46os3gAg0",
    );
    assert.equal(
      await requestBodyDigest(
        canonicalJson({ ...body, text: "Should I stop the statin?" }),
      ),
      "ni:///sha-256;k14B4g0qHkptmv9LmhwSd6qTP6yBF_4RhpGDec3KwCc",
    );
    assert.equal(
      canonicalJson({ b: [true, null, "é"], a: 1 }),
      '{"a":1,"b":[true,null,"é"]}',
    );
    assert.deepEqual(
      [undefined, "\ud800", { "\udc00": 1 }].map((bad) => canonicalJson(bad)),
      [undefined, undefined, undefined],
    );
    const refused = await session.write.judge({
      id: id(),
      verdict: "same",
      members: ["\ud800"],
    } as never);
    assert.match((refused as { refused: string }).refused, /I-JSON/);
  });
});
