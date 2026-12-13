import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime";
import {
  connectFiles,
  type NotWritten,
  openPod,
  type Pod,
  pullFiles,
} from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { enterTurtle, judgeTurtle } from "../src/turtle-writes.js";
import { checkedPod } from "./answers.js";

// A pod an app opens names the app by its package.json, reads only, and takes every write on a session that names the
// person it is made for. Each write leaves an audit record, a refused one too (runtime/audit.feature, U1): an import
// and a connect are writes too, made on a session.

const APP = { name: "example-health", version: "0.9.0" };
const BASE = "https://fhir.example-hospital.invalid/r4";

/** A pull of one allergy of one patient, retrieved at `at`: a pull retrieved at another time is other bytes. */
const pulled = (at = "2026-11-01T09:00:00Z", allergy = "Peanuts") =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "p1",
      source: "Example Hospital",
      retrievedAt: at,
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        timestamp: at,
        entry: [
          {
            fullUrl: `${BASE}/AllergyIntolerance/a1`,
            resource: {
              resourceType: "AllergyIntolerance",
              id: "a1",
              code: { text: allergy },
              patient: { reference: "Patient/p1" },
            },
          },
        ],
      },
    },
    "pull",
  );

/** The connect an app saves once it has signed in to the hospital. */
const signedIn = () =>
  connectFiles(
    {
      fhirBase: BASE,
      clientId: "example-health",
      capability: { resourceType: "CapabilityStatement" },
    },
    "hospital",
  );

/** What a call that wrote answered, failing the test where it wrote nothing. */
function wrote<T extends object>(answer: T | NotWritten): T {
  assert.ok(!("written" in answer), JSON.stringify(answer));
  return answer as T;
}

/** An entry of one medication, the subject's, under a session the app mints. */
function entry(subject: string): string {
  return `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:${crypto.randomUUID()}> a prov:Activity ;
    prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:AuthorRole, cascade:PatientRole ] .
<urn:cascade:output-0> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
    cascade:drugName "loratadine 10 MG Oral Tablet" ;
    cascade:prescribedOrReported "reportedUse" ; cascade:workflowStatus "active" ; cascade:patient <${subject}> .`;
}

describe("Writing for a person, through an app · openPod({ app }), pod.session(), pod.store.audit()", () => {
  let pod: Pod;
  let noApp: Pod;
  before(async () => {
    [pod, noApp] = await Promise.all([
      openPod(undefined, { app: APP }).then(checkedPod),
      openPod(),
    ]);
  });
  after(() => Promise.all([pod.close(), noApp.close()]));

  it("gives a pod no write of its own, an import and a connect among them: every write is made on a session", () => {
    // @ts-expect-error a pod has no import: a session's does
    void pod.import;
    // @ts-expect-error a pod has no connect: a session's does
    void pod.connect;
    assert.deepEqual(
      ["enter", "judge", "import", "connect"].filter((write) => write in pod),
      [],
    );
  });

  it("records each write a session makes, a refused one too, an import and a connect among them: the person, the app's package, the call, how it ended, and what it wrote, an act and the documents it kept but never their records", async () => {
    const session = await pod.session({ requestingPerson: pod.subject });
    const entered = await enterTurtle(session, entry(pod.subject));
    assert.equal(entered.refused, undefined, entered.refused);
    const refused = await judgeTurtle(session, "no Turtle at all");
    assert.notEqual(refused.refused, undefined);
    const id = `urn:uuid:${crypto.randomUUID()}`;
    const imported = wrote(
      await session.import(pulled(), { match: false, id }),
    );
    const connected = wrote(
      await session.connect(signedIn(), { match: false }),
    );
    const [medication] = pod.store.entries({
      kind: "medication",
      fields: ["id"],
    }).items;
    const record = pod.store.entry(medication?.id ?? "")?.members[0]?.record;
    const { documents = [] } = pod.store.import(imported.activity ?? "") ?? {};
    const { items } = pod.store.audit();
    assert.deepEqual(
      items
        .map(
          ({
            action,
            outcome,
            refusedBecause,
            requestedBy,
            app,
            entities,
          }) => ({
            action,
            outcome,
            saysWhy: refusedBecause !== null,
            requestedBy: requestedBy?.name,
            app,
            entities: [...entities].sort(),
          }),
        )
        .sort((a, b) => (a.action < b.action ? -1 : 1)),
      [
        {
          action: "connect",
          outcome: "succeeded",
          saysWhy: false,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [connected.activity],
        },
        {
          action: "enter",
          outcome: "succeeded",
          saysWhy: false,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [record],
        },
        {
          action: "import",
          outcome: "succeeded",
          saysWhy: false,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [imported.activity, ...documents].sort(),
        },
        {
          action: "judge",
          outcome: "refused",
          saysWhy: true,
          requestedBy: "the patient",
          app: "pkg:npm/example-health@0.9.0",
          entities: [],
        },
      ],
    );
    assert.equal(documents.length, 1);
    assert.equal(items.find(({ action }) => action === "import")?.callId, id);
  });

  it("answers, for each import, the profiles its versions name, each by its reference and whether it is claimed, and how many records arrived that the pod already held, each counted once, and none for a record a kept file only repeated", async () => {
    const fresh = await openPod(undefined, { app: APP }).then(checkedPod);
    try {
      const session = await fresh.session({ requestingPerson: fresh.subject });
      const of = (allergy: string, at?: string) => pulled(at, allergy);
      // The pull the pod keeps already, its bytes held as views of another kind than Uint8Array, at an offset in their buffer, which the reader takes.
      const asViews = new Map(
        [...pulled()].map(([path, file]) => {
          const padded = new Uint8Array(file.byteLength + 7);
          padded.set(file, 7);
          const inside = padded.subarray(7);
          return [
            path,
            new DataView(inside.buffer, inside.byteOffset, inside.byteLength),
          ];
        }),
      );
      const pullsKept = wrote(await session.import(pulled(), { match: false }));
      const keptAlready = wrote(
        await session.import(asViews as never, { match: false }),
      );
      const named = wrote(
        await session.import(of("Tree nuts"), { match: false }),
      );
      const [profile] = named.profiles;
      wrote(
        await session.write.judge({
          id: `urn:uuid:${crypto.randomUUID()}`,
          verdict: "about",
          subject: fresh.refs.of(fresh.subject) ?? fresh.subject,
          members: [profile?.ref ?? ""],
        }),
      );
      const claiming = wrote(
        await session.import(of("Shellfish"), { match: false }),
      );
      const repeating = wrote(
        await session.import(of("Shellfish", "2026-11-02T09:00:00Z"), {
          match: false,
        }),
      );
      assert.match(profile?.ref ?? "", /^patient-profile:[0-9a-f]{12}$/);
      assert.deepEqual(
        [pullsKept, keptAlready, named, claiming, repeating].map(
          ({ wrote: files, profiles, unclaimedProfiles, unchanged }) => ({
            wrote: files.length > 0,
            profiles: profiles.map(({ ref, claimed }) => ({
              same: ref === profile?.ref,
              claimed,
            })),
            unclaimed: unclaimedProfiles.length,
            unchanged,
          }),
        ),
        [
          {
            wrote: true,
            profiles: [{ same: true, claimed: false }],
            unclaimed: 1,
            unchanged: 0,
          },
          { wrote: false, profiles: [], unclaimed: 0, unchanged: 1 },
          {
            wrote: true,
            profiles: [{ same: true, claimed: false }],
            unclaimed: 1,
            unchanged: 0,
          },
          {
            wrote: true,
            profiles: [{ same: true, claimed: true }],
            unclaimed: 0,
            unchanged: 0,
          },
          {
            wrote: true,
            profiles: [],
            unclaimed: 0,
            unchanged:
              fresh.store.import(claiming.activity ?? "")?.records.length ?? -1,
          },
        ],
      );

      const clinical = "apple_health_export/clinical-records/";
      const htn = "Condition-cond-htn-1.json";
      const download = async (name: string) => {
        const folder = join(
          await kitDownload("alex-rivera", name),
          "apple_health_export",
        );
        const listing = await readFile(join(folder, "export.xml"), "utf8");
        return {
          folder,
          listing: listing.split("\n").find((line) => line.includes(htn)) ?? "",
          htn: () => readFile(join(folder, "clinical-records", htn)),
        };
      };
      const [e2, e4, e6] = await Promise.all(
        ["x-e2", "x-e4", "x-e6"].map(download),
      );
      // One folder: the kept x-e2 copy of a condition beside x-e6's changed copy of it, one record twice over.
      const bothCopies = async () =>
        new Map([
          [
            "apple_health_export/export.xml",
            new TextEncoder().encode(
              `<HealthData>\n${e2!.listing}\n${e6!.listing.replace(htn, `changed-${htn}`)}\n</HealthData>`,
            ),
          ],
          [`${clinical}${htn}`, new Uint8Array(await e2!.htn())],
          [`${clinical}changed-${htn}`, new Uint8Array(await e6!.htn())],
        ]);
      const answers: [string, number, boolean][] = [];
      for (const [what, files] of [
        ["x-e2", e2!.folder],
        ["x-e2 again", e2!.folder],
        ["x-e4", e4!.folder],
        ["x-e2's condition and x-e6's copy of it", bothCopies],
        ["x-e6", e6!.folder],
        ["x-e6 again", e6!.folder],
      ] as const) {
        const filed = wrote(
          await session.import(
            typeof files === "string" ? files : ((await files()) as never),
            { match: false },
          ),
        );
        answers.push([what, filed.unchanged, filed.wrote.length > 0]);
      }
      assert.deepEqual(answers, [
        ["x-e2", 0, true],
        ["x-e2 again", 9, false],
        ["x-e4", 9, true],
        ["x-e2's condition and x-e6's copy of it", 1, true],
        ["x-e6", 9, true],
        ["x-e6 again", 16, false],
      ]);
    } finally {
      await fresh.close();
    }
  });

  it("refuses an import the pod cannot take, writing nothing but its audit record", async () => {
    const session = await pod.session({ requestingPerson: pod.subject });
    const bytes = (text: string) => new TextEncoder().encode(text);
    const asked: [string, ReadonlyMap<string, Uint8Array>, object, string][] = [
      ["no file", new Map(), {}, "refused"],
      [
        "two exports",
        new Map([
          ["one/a.xml", bytes("<a/>")],
          ["two/b.xml", bytes("<b/>")],
        ]),
        {},
        "refused",
      ],
      [
        "a file no adapter takes",
        new Map([["note.txt", bytes("hello")]]),
        {},
        "refused",
      ],
      [
        "a file that is neither bytes nor a Blob",
        new Map([["x/a.xml", "<a/>" as never]]),
        {},
        "refused",
      ],
      ["an option it does not take", pulled(), { matches: false }, "refused"],
      ["an id that is no urn:uuid:", pulled(), { id: "import-1" }, "refused"],
      [
        "a sourceSchema that is no boolean",
        pulled(),
        { sourceSchema: "yes" },
        "refused",
      ],
      [
        "a claim of profiles, which an import no longer makes",
        pulled(),
        { claimProfiles: ["patient-profile:000000000000"] },
        "refused",
      ],
    ];
    const refusedBefore = pod.store
      .audit()
      .items.filter(
        ({ action, outcome }) => action === "import" && outcome === "refused",
      ).length;
    const imports = pod.store.imports().items.length;
    const answered: [string, string][] = [];
    for (const [what, files, options] of asked) {
      const answer = await session.import(files, options as never);
      answered.push([
        what,
        "written" in answer
          ? Object.keys(answer).filter((key) => key !== "written")[0]!
          : "written",
      ]);
    }
    assert.deepEqual(
      answered,
      asked.map(([what, , , answer]) => [what, answer]),
    );
    assert.equal(pod.store.imports().items.length, imports);
    assert.equal(
      pod.store
        .audit()
        .items.filter(
          ({ action, outcome }) => action === "import" && outcome === "refused",
        ).length - refusedBefore,
      asked.length,
    );
  });

  it("refuses a connect the pod cannot take, writing nothing but its audit record", async () => {
    const session = await pod.session({ requestingPerson: pod.subject });
    const saved = signedIn();
    const asked: [string, ReadonlyMap<string, Uint8Array>, object][] = [
      [
        "two folders",
        new Map([
          ...saved,
          ...[...saved].map(
            ([path, file]) =>
              [path.replace("hospital/", "clinic/"), file] as const,
          ),
        ]),
        {},
      ],
      [
        "no connect.json",
        new Map([...saved].filter(([path]) => !path.endsWith("/connect.json"))),
        {},
      ],
      [
        "a file that is neither bytes nor a Blob",
        new Map([...saved].map(([path]) => [path, 7 as never] as const)),
        {},
      ],
      ["an option it does not take", saved, { matches: false }],
      ["an id that is no urn:uuid:", saved, { id: "connect-1" }],
    ];
    const refused = () =>
      pod.store
        .audit()
        .items.filter(
          ({ action, outcome }) =>
            action === "connect" && outcome === "refused",
        ).length;
    const before = refused();
    const taken: string[] = [];
    for (const [what, files, options] of asked)
      if (!("written" in (await session.connect(files, options as never))))
        taken.push(what);
    assert.deepEqual(taken, []);
    assert.equal(refused() - before, asked.length);
  });

  it("refuses an entry and a judgment on a session for no one when the Turtle names no recorder, and records each refusal as asked by no one", async () => {
    const session = await pod.session({ requestingPerson: null });
    const [medication] = pod.store.entries({
      kind: "medication",
      fields: ["id"],
    }).items;
    const member = pod.store.entry(medication?.id ?? "")?.members[0]?.record;
    const judgment = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:cascade:this-judgment> a cascade:Judgment ;
    cascade:verdict cascade:Erroneous ;
    prov:hadMember <${member}> ;
    prov:wasAttributedTo <${pod.subject}> ;
    prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${pod.subject}> ; prov:hadRole cascade:PatientRole ] ] .`;
    const refused = [
      await enterTurtle(session, entry(pod.subject)),
      await judgeTurtle(session, judgment),
    ].map((done) => done.refused ?? "");
    for (const why of refused) assert.match(why, /names no recorder/);
    assert.deepEqual(
      pod.store
        .audit()
        .items.filter(({ requestedBy }) => requestedBy === null)
        .map(({ action, outcome }) => ({ action, outcome }))
        .sort((x, y) => (x.action < y.action ? -1 : 1)),
      [
        { action: "enter", outcome: "refused" },
        { action: "judge", outcome: "refused" },
      ],
    );
  });

  it("takes the subject by a person: reference, and no one when null is given on purpose", async () => {
    const [byReference, forNoOne] = await Promise.all([
      pod.session({ requestingPerson: pod.refs.of(pod.subject)! }),
      pod.session({ requestingPerson: null }),
    ]);
    assert.deepEqual(
      [byReference.requestingPerson, forNoOne.requestingPerson],
      [pod.subject, null],
    );
  });

  it("refuses a session for anyone the pod does not hold, for no one not named on purpose, and on a pod opened with no app", async () => {
    const asked: [string, () => Promise<unknown>][] = [
      [
        "a person the pod does not hold",
        () =>
          pod.session({
            requestingPerson: "urn:uuid:7d1c2b3a-0f4e-4a5b-9c6d-8e7f6a5b4c3d",
          }),
      ],
      [
        "a person: reference to no one",
        () => pod.session({ requestingPerson: "person:000000000000" }),
      ],
      [
        "an empty requesting person",
        () => pod.session({ requestingPerson: "" }),
      ],
      ["no requesting person", () => pod.session({} as never)],
      [
        "a requesting person that is no string",
        () => pod.session({ requestingPerson: 7 as never }),
      ],
      [
        "a pod opened with no app",
        () => noApp.session({ requestingPerson: null }),
      ],
    ];
    const taken: string[] = [];
    for (const [what, call] of asked)
      try {
        await call();
        taken.push(what);
      } catch (error) {
        assert.ok(error instanceof Refusal, `${what}: ${String(error)}`);
      }
    assert.deepEqual(taken, []);
  });

  it("refuses an app that is no package's name and version", async () => {
    const given: [string, unknown][] = [
      ["no name", { version: "1.0.0" }],
      ["an empty version", { name: "example-health", version: "" }],
      ["a version with a slash", { name: "example-health", version: "1/0" }],
      ["a string", "example-health@1.0.0"],
    ];
    const taken: string[] = [];
    for (const [what, app] of given)
      try {
        await (await openPod(undefined, { app: app as never })).close();
        taken.push(what);
      } catch (error) {
        assert.ok(error instanceof TypeError, `${what}: ${String(error)}`);
      }
    assert.deepEqual(taken, []);
  });
});
