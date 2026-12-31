import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { OxigraphStore, podStated } from "@cascade-runtime/runtime";
import {
  archivedFiles,
  findRoot,
  FolderFiles,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { keptStore } from "@cascade-runtime/pod-store/node";
import { openPod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { type ExplorerData, explorerBuild } from "../src/explorer.js";

// The explorer read from the store (#1124). Priya's kit: Kestrel Harbor sends her aspirin allergy through Apple Health
// (E2) and as a C-CDA (E3), each active; Priya claims the profiles each names; the matcher joins the two by their one
// code (M2), so the pod holds one allergy entry of two records, and the matcher's Same between them counts.

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const KIT = "priya-natarajan";
const APP = { name: "cascade-site-tests", version: "0.0.0" };

describe("the explorer of a pod read from the store", () => {
  let folder: string;
  let data: ExplorerData;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "store-explorer-"));
    const pod = await openPod(folder, { store: keptStore, app: APP });
    const session = await pod.session({ requestingPerson: pod.subject });
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await session.import(download, { match: false });
      assert.ok(!("written" in imported), JSON.stringify(imported));
      for (const profile of imported.unclaimedProfiles)
        await session.write.judge({
          id: `urn:uuid:${crypto.randomUUID()}`,
          verdict: "about",
          subject: pod.refs.of(pod.subject) ?? pod.subject,
          members: [pod.refs.of(profile) ?? profile],
        });
      if (imported.activity !== undefined) await pod.match(imported.activity);
    }
    await pod.close();
    const vocabulary = await localVocabulary(ROOT);
    const files = archivedFiles(
      new FolderFiles(folder),
      vocabulary.layout,
      () => new OxigraphStore(),
    );
    const { address } = await podStated(
      files,
      vocabulary.layout,
      new OxigraphStore(),
    );
    const kept = await keptStore(files, address, undefined, {
      layout: vocabulary.layout,
    });
    ({ data } = await explorerBuild({
      vocabulary: vocabulary.files,
      layout: vocabulary.layout,
      pod: files,
      address,
      title: "Priya",
      newStore: () => new OxigraphStore(),
      store: kept.reads,
    }));
  });
  after(() => rm(folder, { recursive: true, force: true }));

  it("lists the one allergy entry, its two records files of the pod, and the matcher's Same between them", () => {
    const allergies = data.entries.filter(({ kind }) => kind === "allergy");
    assert.equal(allergies.length, 1);
    const [allergy] = allergies;
    assert.equal(allergy?.members.length, 2);
    assert.ok(
      allergy?.members.every((file) => data.files[file]?.kind === "record"),
    );
    const same = allergy?.within.map((file) => data.files[file]?.judgment);
    assert.deepEqual(
      same?.map((judgment) => [
        judgment?.verdict,
        judgment?.by,
        judgment?.counts,
      ]),
      [["cascade:Same", "matcher", true]],
    );
  });

  it("lists an entry once, though a result nobody has classified is in the lab results list and the observations'", () => {
    const ids = data.entries.map(({ id }) => id);
    assert.deepEqual(ids, [...new Set(ids)]);
  });

  it("marks each record with the entry it is in", () => {
    const [allergy] = data.entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.kind === "allergy");
    for (const file of allergy?.entry.members ?? [])
      assert.equal(data.files[file]?.entry, allergy?.index);
  });

  it("gives the export lens call's row for the Same: both lenses count a same-code join", () => {
    const [allergy] = data.entries.filter(({ kind }) => kind === "allergy");
    const [same] = allergy?.within ?? [];
    assert.deepEqual(
      data.lenses.filter(({ judgment }) => judgment === same),
      [{ judgment: same, everyday: true, export: true }],
    );
  });

  it("puts the store's counts beside the vocabulary's reads/counts.rq, with the allergy kind's row", () => {
    const counts = data.reads.find(({ call }) => call === "counts");
    assert.equal(
      data.queries[counts?.query ?? -1]?.path,
      "queries/reads/counts.rq",
    );
    const kind = counts?.columns.indexOf("kind") ?? -1;
    const entries = counts?.columns.indexOf("entries") ?? -1;
    const allergy = counts?.rows.find((row) => row[kind] === "allergy");
    assert.equal(allergy?.[entries], "1");
  });

  it("lists no derivation among the store's queries", () => {
    assert.deepEqual(
      data.queries.filter(({ group }) => /^derivations/.test(group)),
      [],
    );
  });
});
