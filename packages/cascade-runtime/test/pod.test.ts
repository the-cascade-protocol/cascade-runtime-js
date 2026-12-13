import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod, ownerAbout, tablesBeside } from "cascade-runtime";
import { judgeAsSubject, openWithSession, written } from "./writing.js";
import type { Pod, Tables } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";

// A pod as an app opens it, looks into an export with, and imports into. The exports are the conformance kits':
// Alex Rivera's Apple Health export x-e12, from two Larkspur servers and one Meridian server, and Priya Natarajan's
// C-CDA summary from Kestrel Harbor Hospital.

const UUID4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let pods: string;
before(async () => {
  pods = await mkdtemp(join(tmpdir(), "pod-"));
});
after(() => rm(pods, { recursive: true, force: true }));

const kestrel = () =>
  kitDownload("priya-natarajan", "kestrel-harbor-health-summary.xml");

/** The owner's retraction of a judgment they filed. */
function retraction(by: Pod, filed: string): string {
  return `@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
<urn:cascade:this-judgment> a prov:Activity ;
    prov:invalidated <${filed}> ;
    prov:wasAssociatedWith <${by.owner}> ;
    prov:qualifiedAssociation [ prov:agent <${by.owner}> ; prov:hadRole cascade:PatientRole ] .
<${by.owner}> a prov:Person .`;
}

describe("Opening a pod · openPod()", () => {
  it("gives a new pod the address `pod://`, a version-4 UUID and a slash", async () => {
    const pod = await openPod(join(pods, "new"));
    const [, base] = /^pod:\/\/([^/]+)\/$/.exec(pod.address) ?? [];
    await pod.close();
    assert.match(base ?? "", UUID4);
  });

  it("gives each new pod an address of its own", async () => {
    const [one, two] = [await openPod(), await openPod()];
    assert.notEqual(one.address, two.address);
    await Promise.all([one.close(), two.close()]);
  });

  it("refuses a folder that holds files but no pod, and leaves the folder as it was", async () => {
    const folder = join(pods, "not-a-pod");
    await mkdir(folder);
    await writeFile(join(folder, "notes.txt"), "mine");
    await assert.rejects(openPod(folder));
    assert.deepEqual(await readdir(folder), ["notes.txt"]);
    assert.equal(await readFile(join(folder, "notes.txt"), "utf8"), "mine");
  });
});

/**
 * The reference tables beside a folder of pods are kept in memory while a pod opened from that folder is open, and let
 * go once the last one closes, so a process that opens many folders does not grow with them.
 */
describe("Letting go of a folder's reference tables · tablesBeside()", () => {
  /** What was seen of one folder's tables as two pods from it open, close one by one, and one opens again. */
  const seen = {
    keptAtStart: 0,
    keptWhileOneOpen: 0,
    keptAfterLastClose: -1,
    sameAfterReopen: false,
    recorded: {} as Record<string, string[]>,
  };

  /** The folder's tables once the release the last close starts has ended. */
  async function released(parent: string): Promise<Tables> {
    const tables = await tablesBeside(parent);
    await tables.idle();
    await new Promise((resolve) => setImmediate(resolve));
    return tables;
  }

  before(async () => {
    const parent = join(pods, "tables");
    const first = await openPod(join(parent, "first"));
    const second = await openPod(join(parent, "second"));
    const held = await tablesBeside(parent);
    await held.held();
    seen.keptAtStart = held.keptInMemory();
    await first.close();
    seen.keptWhileOneOpen = (await released(parent)).keptInMemory();
    await second.close();
    seen.keptAfterLastClose = (await released(parent)).keptInMemory();
    const reopened = await openPod(join(parent, "first"));
    const reopenedTables = await tablesBeside(parent);
    seen.sameAfterReopen = reopenedTables === held;
    await Promise.all([
      held.recordOpen("urn:test:app-pod", ["a"], "app"),
      reopenedTables.recordOpen("urn:test:reopened-pod", ["b"], "reopened"),
    ]);
    await reopened.close();
    seen.recorded = (
      JSON.parse(
        await readFile(join(parent, ".tables", "tables.json"), "utf8"),
      ) as { pods: Record<string, string[]> }
    ).pods;
  });

  it("keeps the tables in memory while a pod opened from the folder is open", () => {
    assert.ok(seen.keptAtStart > 0, "kept nothing to start with");
    assert.ok(seen.keptWhileOneOpen > 0);
  });

  it("keeps nothing of the tables in memory once the last pod opened from the folder has closed", () => {
    assert.equal(seen.keptAfterLastClose, 0);
  });

  it("gives a pod reopened after the release the same tables, which an app may still hold", () => {
    assert.equal(seen.sameAfterReopen, true);
  });

  it("lands both of two writes made together, through tables an app held over the release and by a reopened pod", () => {
    assert.deepEqual(seen.recorded["urn:test:app-pod"], ["a"]);
    assert.deepEqual(seen.recorded["urn:test:reopened-pod"], ["b"]);
  });
});

/**
 * `look` lists an export's sources and saves nothing, so an app can say whose records an export holds before it imports
 * them. An Apple Health export holds the records of every hospital server the phone connects to; a C-CDA document is
 * one portal's summary.
 */
describe("Looking into an export before importing · pod.look()", () => {
  it("returns one source for each server of an Apple Health export, with the server's name and address", async () => {
    const pod = await openPod();
    const sources = await pod.look(
      join(await kitDownload("alex-rivera", "x-e12"), "apple_health_export"),
    );
    await pod.close();
    assert.deepEqual(
      sources.map(({ name, server }) => [name, server]),
      [
        ["Larkspur Valley Health", "https://ehr.larkspur.example/fhir/R4"],
        ["Larkspur Valley Health", "https://fhir.larkspur.example/r4"],
        ["Meridian Health System", "https://fhir.meridian.example/api/FHIR/R4"],
      ],
    );
  });

  it("counts an Apple Health server's records, one for each clinical record the export names it on", async () => {
    const pod = await openPod();
    const sources = await pod.look(
      join(await kitDownload("alex-rivera", "x-e12"), "apple_health_export"),
    );
    await pod.close();
    const total = (records: Record<string, number>) =>
      Object.values(records).reduce((sum, count) => sum + count, 0);
    assert.deepEqual(
      sources.map(({ records }) => total(records)),
      [6, 6, 14],
    );
  });

  it("writes nothing to the pod's folder", async () => {
    const folder = join(pods, "looked");
    const pod = await openPod(folder);
    const before = await readdir(folder, { recursive: true });
    await pod.look(await kestrel());
    const after = await readdir(folder, { recursive: true });
    await pod.close();
    assert.deepEqual(after.sort(), before.sort());
  });

  it("returns one source for a C-CDA document, named for its custodian, with no server and no records counted", async () => {
    const pod = await openPod();
    const sources = await pod.look(await kestrel());
    await pod.close();
    assert.deepEqual(
      sources.map(({ name, server, records }) => ({ name, server, records })),
      [{ name: "Kestrel Harbor Hospital", server: undefined, records: {} }],
    );
  });

  it("gives a C-CDA source its sections by title and the document's time as when it was received", async () => {
    const pod = await openPod();
    const [source] = await pod.look(await kestrel());
    await pod.close();
    assert.deepEqual(Object.keys(source?.sections ?? {}).sort(), [
      "Allergies",
      "Medications",
      "Problems",
      "Results",
      "Social History",
      "Vital Signs",
    ]);
    assert.deepEqual(source?.received, ["2025-04-03T09:15:22Z"]);
  });

  it("returns the same sources for a C-CDA document held in memory as for its path", async () => {
    const pod = await openPod();
    const path = await kestrel();
    const byPath = await pod.look(path);
    const held = await pod.look(
      new Map([["summary.xml", new Uint8Array(await readFile(path))]]),
    );
    await pod.close();
    assert.deepEqual(held, byPath);
  });

  it("throws, naming the reader that failed, for a document that is not well-formed XML", async () => {
    const notXml = join(pods, "broken.xml");
    await writeFile(notXml, '<ClinicalDocument xmlns="urn:hl7-org:v3"><id>');
    const pod = await openPod();
    await assert.rejects(
      pod.look(notXml),
      /^Error: ccda-download cannot read /,
    );
    await pod.close();
  });
});

/** An import's records show only once the owner has said the patient they name is them (A14). */
describe("Claiming the patient an import names · session.import(), an About on a session", () => {
  it("shows none of an import's records until the owner claims its patient, and shows them after", async () => {
    const { pod, session } = await openWithSession();
    const { unclaimedProfiles } = written(
      await session.import(await kestrel(), {
        match: false,
      }),
    );
    const before = pod.store.entries().items.length;
    for (const profile of unclaimedProfiles)
      await judgeAsSubject(pod, ownerAbout(pod, profile));
    const after = pod.store.entries().items.length;
    await pod.close();
    assert.equal(unclaimedProfiles.length, 1);
    assert.equal(before, 0);
    assert.ok(after > 0, "no entry once claimed");
  });

  it("asks again for a patient whose claim the owner retracted, at a later import naming it", async () => {
    const { pod, session } = await openWithSession();
    const {
      unclaimedProfiles: [profile],
    } = written(await session.import(await kestrel(), { match: false }));
    assert.ok(profile);
    const { judgment } = await judgeAsSubject(pod, ownerAbout(pod, profile));
    assert.ok(judgment);
    await judgeAsSubject(pod, retraction(pod, judgment));
    const later = written(
      await session.import(
        await kitDownload(
          "priya-natarajan",
          "kestrel-harbor-health-summary-2.xml",
        ),
        { match: false },
      ),
    );
    await pod.close();
    assert.deepEqual(later.claimedProfiles, []);
    assert.deepEqual(later.unclaimedProfiles, [profile]);
  });
});
