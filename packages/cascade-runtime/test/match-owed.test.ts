import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  openPod,
  type Pod,
  pullFiles,
  readPod,
  type Session,
  tablesBeside,
} from "cascade-runtime";
import { claimProfiles } from "./claiming.js";
import { removed } from "./settled.js";
import { readsOf } from "./store-reads.js";
import { APP, subjectSession, written } from "./writing.js";

// Records shown before their matching is done (#1582). Two made-up hospitals send one medicine, the first as an active
// order and the second as a "do not take": until the matcher has run over the second import nothing sets one against the
// other, and every read has to say so.

const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm";

function pull(
  hospital: string,
  id: string,
  order: object,
): ReadonlyMap<string, Uint8Array> {
  return pulled(hospital, "2026-11-21T09:00:00Z", [
    {
      resourceType: "Patient",
      id: "p1",
      name: [{ family: "Example", given: ["Synthetic"] }],
      birthDate: "1979-02-14",
    },
    {
      resourceType: "MedicationRequest",
      id,
      status: "active",
      intent: "order",
      medicationCodeableConcept: {
        coding: [{ system: RXNORM, code: "243670" }],
        text: "Aspirin 81 MG tablet",
      },
      subject: { reference: "Patient/p1" },
      authoredOn: "2026-11-20",
      ...order,
    },
  ]);
}

/** What a hospital gave at a time, as a pull's files. */
function pulled(
  hospital: string,
  retrievedAt: string,
  resources: readonly {
    readonly resourceType: string;
    readonly id: string;
    readonly [element: string]: unknown;
  }[],
): ReadonlyMap<string, Uint8Array> {
  const base = `https://${hospital}.example.invalid/R4`;
  return pullFiles(
    {
      fhirBase: base,
      patient: "p1",
      source: hospital,
      retrievedAt,
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: resources.map((resource) => ({
          fullUrl: `${base}/${resource.resourceType}/${resource.id}`,
          resource,
        })),
      },
    },
    hospital,
  );
}

/** Imports and claims, and leaves the match to the caller: the import's act. */
async function broughtIn(
  pod: Pod,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<string> {
  const session = await subjectSession(pod);
  const done = written(await session.import(files, { match: false }));
  await claimProfiles(pod, session, done.unclaimedProfiles);
  assert.ok(done.activity !== undefined);
  return done.activity;
}

/** Has the tables kept beside the pods in `folder` say the pod was last opened with none of those there are now. */
const tablesOlder = async (folder: string, address: string) =>
  (await tablesBeside(folder)).recordOpen(address, []);

const owed = async (pod: Pod) =>
  (await readPod(pod, [{ read: "counts" }])).matchOwed;

for (const encrypted of [false, true])
  describe(`Reading ${encrypted ? "an encrypted" : "an unencrypted"} pod whose import is not matched yet`, () => {
    let folder: string;
    let pod: Pod;
    let imported: string;
    const open = () =>
      openPod(join(folder, "pod"), {
        app: APP,
        ...(encrypted
          ? { secret: "t-shirt abacus yo-yo zoom drop-down felt-tip" }
          : {}),
      });
    before(async () => {
      folder = await mkdtemp(join(tmpdir(), "match-owed-"));
      pod = await open();
      const first = await broughtIn(pod, pull("north", "m1", {}));
      await pod.match(first);
      assert.equal(await owed(pod), false, "nothing is owed once matched");
      imported = await broughtIn(
        pod,
        pull("south", "m2", { doNotPerform: true }),
      );
    });
    after(async () => {
      await pod.close();
      await removed(folder);
    });

    it("says a match is owed with every read the store offers, while the order and the do-not-take stand apart", async () => {
      const said = await pod.readAtRevision(
        (store) =>
          store.entries({ kind: "medication", fields: ["negative"] }).items,
      );
      assert.deepEqual(
        said.value.map(({ negative }) => negative === true).sort(),
        [false, true],
      );
      for (const [name, read] of readsOf(pod.store, pod.subject))
        assert.equal(
          (await pod.readAtRevision(() => read())).matchOwed,
          true,
          name,
        );
      assert.equal(await owed(pod), true, "readPod");
    });

    it("still says so when the pod is closed before the match and opened again, until the open has matched it", async () => {
      await pod.close();
      pod = await open();
      assert.equal(await owed(pod), true);
      await pod.opened;
      assert.equal(await owed(pod), false);
    });

    it("says so from a reopen with newer tables until the open has given the pod them, by every way of asking", async () => {
      await pod.close();
      await tablesOlder(folder, pod.address);
      pod = await open();
      assert.equal(pod.store.matchOwed(), true, "store.matchOwed");
      assert.equal(await owed(pod), true, "readPod");
      assert.equal(
        (await pod.readAtRevision(() => 0)).matchOwed,
        true,
        "readAtRevision",
      );
      await pod.opened;
      assert.equal(await owed(pod), false);
      assert.equal(pod.store.matchOwed(), false);
    });

    it("still says so when the open that gives the pod newer tables fails", async () => {
      await pod.close();
      await tablesOlder(folder, pod.address);
      pod = await open();
      const held = join(folder, ".tables", "tables.json");
      const kept = await readFile(held);
      await writeFile(held, "not JSON");
      try {
        await assert.rejects(pod.opened);
        assert.equal(await owed(pod), true);
      } finally {
        await writeFile(held, kept);
        await pod.close();
        pod = await open();
        await pod.opened;
      }
      assert.equal(await owed(pod), false);
    });

    it("says so until the match of a new import ends, at a revision that listeners are told of", async () => {
      const again = await broughtIn(
        pod,
        pull("east", "m3", { status: "completed" }),
      );
      const before = await readPod(pod, [{ read: "review" } as never]);
      assert.equal(before.matchOwed, true, "a refused read says it too");
      const heard: string[] = [];
      const stop = pod.onRevision((revision) => void heard.push(revision));
      await pod.match(again);
      stop();
      const after = await readPod(pod, [{ read: "counts" }]);
      assert.equal(after.matchOwed, false);
      assert.notEqual(after.revision, before.revision);
      assert.deepEqual(heard, [after.revision]);
      assert.notEqual(again, imported);
    });
  });

// One import that holds two hospitals' records, each under a profile of its own, as a phone's export does (#976). The
// person says yes to one hospital at once and to the other later, after the import was matched. What she then reads is
// what she reads when she says yes to both at once.
describe("An import of several patients' records, confirmed one at a time", () => {
  let folder: string;
  let pods = 0;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "match-owed-patients-"));
  });
  after(() => removed(folder));

  /** A phone's export with one allergy from each hospital, to one thing, each naming the patient its own hospital knows. */
  const phoneExport = (...hospitals: readonly string[]) => {
    const files = new Map<string, Uint8Array>();
    const put = (path: string, text: string) =>
      files.set(`apple_health_export/${path}`, new TextEncoder().encode(text));
    const at = "2026-11-21 09:00:00 +0000";
    put(
      "export.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
 <ExportDate value="${at}"/>
${hospitals
  .map(
    (hospital) =>
      ` <ClinicalRecord type="HKClinicalTypeIdentifierAllergyRecord" identifier="${hospital}-1" sourceName="${hospital}" sourceURL="https://${hospital}.example.invalid/R4/AllergyIntolerance/${hospital}-1" fhirVersion="4.0.1" receivedDate="${at}" resourceFilePath="/clinical-records/AllergyIntolerance-${hospital}-1.json"/>`,
  )
  .join("\n")}
</HealthData>
`,
    );
    for (const hospital of hospitals)
      put(
        `clinical-records/AllergyIntolerance-${hospital}-1.json`,
        JSON.stringify({
          resourceType: "AllergyIntolerance",
          id: `${hospital}-1`,
          clinicalStatus: {
            coding: [
              {
                system:
                  "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
                code: "active",
              },
            ],
          },
          code: {
            coding: [{ system: RXNORM, code: "5640" }],
            text: "Ibuprofen",
          },
          patient: { reference: "Patient/p1" },
        }),
      );
    return files;
  };
  /** How many allergy entries there are and of how many sources each, and what the review lists. */
  const shown = (pod: Pod) => ({
    sources: pod.store
      .entries({ kind: "allergy", status: "all", fields: ["sources"] })
      .items.map(({ sources }) => sources)
      .sort(),
    review: pod.store
      .review()
      .map(({ kind }) => kind)
      .sort(),
  });
  /** A pod that holds the home clinic's allergy, matched, and an import of two hospitals, whose profiles are given. */
  async function started() {
    const pod = await openPod(join(folder, `pod-${pods++}`), { app: APP });
    await pod.match(await broughtIn(pod, phoneExport("home")));
    const session = await subjectSession(pod);
    const done = written(
      await session.import(phoneExport("north", "east"), { match: false }),
    );
    assert.equal(done.unclaimedProfiles.length, 2);
    return { pod, session, done };
  }

  for (const first of [0, 1])
    it(`reads the same once the second is confirmed, the ${first === 0 ? "first" : "second"} named having been confirmed before the match`, async () => {
      const at = await started();
      const [early, late] = [first, 1 - first].map(
        (index) => at.done.unclaimedProfiles[index] as string,
      );
      await claimProfiles(at.pod, at.session, [early as string]);
      await at.pod.match(at.done.activity);
      assert.equal(await owed(at.pod), false, "nobody claims the other");
      assert.deepEqual(shown(at.pod).sources, [2]);

      await claimProfiles(at.pod, at.session, [late as string]);
      assert.equal(await owed(at.pod), true);
      assert.deepEqual(shown(at.pod).sources, [1, 2]);
      const { wrote } = await at.pod.match();
      assert.ok(wrote.length > 0);
      assert.equal(await owed(at.pod), false);
      assert.deepEqual((await at.pod.match()).wrote, [], "nothing is left");

      const atOnce = await started();
      await claimProfiles(
        atOnce.pod,
        atOnce.session,
        atOnce.done.unclaimedProfiles,
      );
      await atOnce.pod.match(atOnce.done.activity);
      assert.deepEqual(shown(at.pod), shown(atOnce.pod));
      assert.deepEqual(shown(at.pod).sources, [3]);
      await at.pod.close();
      await atOnce.pod.close();
    });

  /** What a person files over a profile, and takes back: each gives its judgment's name. */
  const filed = async (
    pod: Pod,
    session: Session,
    verdict: "about" | "notAbout",
    profile: string,
  ) => {
    const id = `urn:uuid:${crypto.randomUUID()}`;
    written(
      await session.write.judge({
        id,
        verdict,
        subject: pod.refs.of(pod.subject) ?? pod.subject,
        members: [pod.refs.of(profile) ?? profile],
      }),
    );
    return id;
  };
  const takenBack = async (session: Session, what: string) =>
    written(
      await session.write.retract({
        id: `urn:uuid:${crypto.randomUUID()}`,
        what,
      }),
    );

  for (const [how, leave, comeBack] of [
    [
      "takes her yes back and says yes again",
      (_: Pod, session: Session, __: string, yes: string) =>
        takenBack(session, yes),
      (pod: Pod, session: Session, profile: string) =>
        filed(pod, session, "about", profile),
    ],
    [
      "says no and takes the no back",
      (pod: Pod, session: Session, profile: string) =>
        filed(pod, session, "notAbout", profile),
      (_: Pod, session: Session, __: string, no: unknown) =>
        takenBack(session, no as string),
    ],
  ] as const)
    it(`checks a first hospital's record against one that came while she had changed her mind, when she ${how}`, async () => {
      const pod = await openPod(join(folder, `pod-${pods++}`), { app: APP });
      const session = await subjectSession(pod);
      const north = written(
        await session.import(phoneExport("north"), { match: false }),
      );
      const profile = north.unclaimedProfiles[0] as string;
      const yes = await filed(pod, session, "about", profile);
      await pod.match(north.activity);

      const left = await leave(pod, session, profile, yes);
      assert.equal(await owed(pod), false);
      await pod.match(await broughtIn(pod, phoneExport("home")));
      assert.deepEqual(shown(pod).sources, [1]);

      await comeBack(pod, session, profile, left);
      assert.equal(await owed(pod), true);
      await pod.match();
      assert.equal(await owed(pod), false);
      assert.deepEqual(shown(pod), { sources: [2], review: [] });
      assert.deepEqual((await pod.match()).wrote, [], "nothing is left");
      await pod.close();
    });

  it("checks every record of an import the app names, and not only those claimed since, when one of them was given its patient by a later file", async () => {
    const pod = await openPod(join(folder, `pod-${pods++}`), { app: APP });
    const session = await subjectSession(pod);
    // Allergies, which one code joins with no table: a medicine's wait for the drug products table.
    const allergy = (
      id: string,
      text: string,
      code: string,
      at: string,
      patient?: string,
    ) => ({
      resourceType: "AllergyIntolerance",
      id,
      clinicalStatus: {
        coding: [
          {
            system:
              "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical",
            code: "active",
          },
        ],
      },
      code: { coding: [{ system: RXNORM, code }], text },
      ...(patient === undefined
        ? {}
        : { patient: { reference: `Patient/${patient}` } }),
      meta: { lastUpdated: at },
    });
    const [november, december] = [
      "2026-11-21T09:00:00Z",
      "2026-12-21T09:00:00Z",
    ];
    /** The hospital's file of two patients, each with an allergy, and of one to ibuprofen, whose patient it may not say. */
    const north = (at: string, ibuprofenOf?: string) =>
      pulled("north", at, [
        ...["p1", "p2"].map((id) => ({
          resourceType: "Patient",
          id,
          name: [{ family: "Example", given: [id] }],
          birthDate: "1979-02-14",
        })),
        allergy("a1", "Aspirin", "1191", at, "p1"),
        allergy("a2", "Codeine", "2670", at, "p2"),
        allergy("a3", "Ibuprofen", "5640", at, ibuprofenOf),
      ]);
    const allergies = () =>
      pod.store
        .entries({ kind: "allergy", status: "all", fields: ["sources"] })
        .items.map(({ name, sources }) => `${name} ${sources}`)
        .sort();

    await pod.match(await broughtIn(pod, phoneExport("home")));
    const first = written(
      await session.import(north(november), { match: false }),
    );
    const [early, late] = first.unclaimedProfiles as [string, string];
    await claimProfiles(pod, session, [early]);
    await pod.match(first.activity);
    const hers = allergies().includes("Aspirin 1") ? "p1" : "p2";
    const second = written(
      await session.import(north(december, hers), { match: false }),
    );
    assert.equal(
      allergies().filter((allergy) => allergy === "Ibuprofen 1").length,
      2,
      "the hospital's ibuprofen allergy is hers now, and is not matched yet",
    );

    await claimProfiles(pod, session, [late]);
    await pod.match(first.activity);
    assert.deepEqual(allergies(), ["Aspirin 1", "Codeine 1", "Ibuprofen 2"]);
    await pod.match(second.activity);
    assert.deepEqual(allergies(), ["Aspirin 1", "Codeine 1", "Ibuprofen 2"]);
    assert.equal(await owed(pod), false);
    await pod.close();
  });
});
