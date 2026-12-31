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
  const base = `https://${hospital}.example.invalid/R4`;
  const resources = [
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
  ];
  return pullFiles(
    {
      fhirBase: base,
      patient: "p1",
      source: hospital,
      retrievedAt: "2026-11-21T09:00:00Z",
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
