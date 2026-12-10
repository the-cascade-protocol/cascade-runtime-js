import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { keptStore } from "@cascade-runtime/pod-store/node";
import { type KeepStore, openPod, type Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import type { PodReads } from "cascade-runtime/tools";
import { STORE_TOOLS } from "cascade-runtime/tools/propose";

// A pod keeps a store (#1124), which answers the store's calls, and the model's tools read them. Priya's kit: Kestrel Harbor sends her aspirin allergy through Apple Health (E2) and as a C-CDA (E3), each
// active; Priya claims the profiles each names, and with no matcher run, the two stay two entries.

const KIT = "priya-natarajan";

describe("a pod that keeps a store", () => {
  let pod: Pod;
  before(async () => {
    pod = await openPod();
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await pod.import(download, {
        match: false,
        claimProfiles: (named) => named,
      });
      assert.equal(imported.refused, undefined, imported.refused);
    }
  });
  after(() => pod.close());

  it("lists the entries its imports wrote, as the store's calls give them", () => {
    const page = pod.store.entries({ kind: "allergy" });
    assert.deepEqual(
      page.items.map(({ name, status }) => ({ name, status })),
      [
        { name: "Aspirin", status: "active" },
        { name: "Aspirin", status: "active" },
      ],
    );
  });

  it("answers the model's list_entries and get_entry tools from the store", async () => {
    const reads = {
      pods: async () => ({ pods: [{ name: "priya" }] }),
      store: async () => pod.store,
    } as unknown as PodReads;
    const run = (name: string, input: object) =>
      STORE_TOOLS.find((tool) => tool.name === name)!.run(reads, {
        pod: "priya",
        ...input,
      });
    const listed = (await run("list_entries", { kind: "allergy" })) as {
      items: { id: string }[];
    };
    assert.equal(listed.items.length, 2);
    const [first] = listed.items;
    const entry = (await run("get_entry", { entry: first!.id })) as {
      id: string;
      members: unknown[];
    };
    assert.equal(entry.id, first!.id);
    assert.equal(entry.members.length, 1);
  });
});

describe("a pod that keeps a store and matches what it imports", () => {
  // Kestrel Harbor's aspirin is RxNorm 1191 in its FHIR and its C-CDA: the matcher joins them by the same code (M2),
  // here answered by the store.
  let pod: Pod;
  before(async () => {
    pod = await openPod();
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await pod.import(download, {
        claimProfiles: (named) => named,
      });
      assert.equal(imported.refused, undefined, imported.refused);
    }
  });
  after(() => pod.close());

  it("lists a medication Priya enters by hand as an entry of its own", async () => {
    // Her loratadine (E7, P15), entered as the kit holds it, with her for the kit's Priya.
    const typed = (
      await readFile(
        join(await kitDownload(KIT, "x-e2"), "../../entries/a1.ttl"),
        "utf8",
      )
    ).replaceAll(
      "<urn:uuid:1df86788-b7f6-4417-87bc-5e36cd211759>",
      `<${pod.subject}>`,
    );
    const entered = await pod.enter(typed);
    assert.equal(entered.refused, undefined, entered.refused);
    const page = pod.store.entries({
      kind: "medication",
      q: "loratadine",
    });
    assert.deepEqual(
      page.items.map(({ name, sources }) => ({ name, sources })),
      [{ name: "loratadine 10 MG Oral Tablet", sources: 1 }],
    );
  });

  it("lists Kestrel Harbor's two aspirin allergies as one entry of two sources", () => {
    const page = pod.store.entries({ kind: "allergy", q: "aspirin" });
    assert.deepEqual(
      page.items.map(({ name, sources }) => ({ name, sources })),
      [{ name: "Aspirin", sources: 2 }],
    );
  });

  it("keeps the aspirin Same through a recheck over the store, whose rule list and tables are unchanged (M7)", async () => {
    const rechecked = await pod.match();
    assert.equal(rechecked.refused, undefined, rechecked.refused);
    const page = pod.store.entries({ kind: "allergy", q: "aspirin" });
    assert.deepEqual(
      page.items.map(({ sources }) => sources),
      [2],
    );
  });
});

describe("a pod in a folder that keeps a store", () => {
  // The store is kept in a file beside the pod between sessions: the next open reads it as it was kept, and takes in
  // none of the pod's files.
  let folder: string;
  /** Whether each open made its store from the pod's files. */
  const made: boolean[] = [];
  const keeping: KeepStore = async (...args) => {
    const kept = await keptStore(...args);
    made.push(kept.made);
    return kept;
  };
  before(async () => {
    folder = join(await mkdtemp(join(tmpdir(), "kept-store-pod-")), "priya");
  });
  after(() => rm(join(folder, ".."), { recursive: true, force: true }));

  it("is opened as it was kept, after an import, by the next session", async () => {
    const first = await openPod(folder, { store: keeping });
    const imported = await first.import(
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      { match: false },
    );
    assert.equal(imported.refused, undefined, imported.refused);
    const listed = first.store.entries({ kind: "allergy" });
    await first.close();

    const again = await openPod(folder, { store: keeping });
    try {
      assert.deepEqual(again.store.entries({ kind: "allergy" }), listed);
    } finally {
      await again.close();
    }
    assert.deepEqual(made, [true, false]);
  });
});

describe("a pod reopened after an import whose matcher run never came", () => {
  let folder: string;
  before(async () => {
    folder = join(await mkdtemp(join(tmpdir(), "owed-pod-")), "priya");
  });
  after(() => rm(join(folder, ".."), { recursive: true, force: true }));

  it("matches the import at the open", async () => {
    const first = await openPod(folder, { store: keptStore });
    const imported = await first.import(
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      { match: false, claimProfiles: (named) => named },
    );
    assert.equal(imported.refused, undefined, imported.refused);
    await first.close();

    const again = await openPod(folder, { store: keptStore });
    try {
      const opened = await again.opened;
      assert.equal(opened?.refused, undefined, opened?.refused);
      const runs = again.store
        .activity()
        .items.filter(({ kind }) => kind === "matcher");
      assert.deepEqual(
        runs.flatMap(({ cause }) => (cause === null ? [] : [cause])),
        [imported.activity],
      );
    } finally {
      await again.close();
    }
  });
});

describe("a pod whose store cannot be kept after a step", () => {
  // A browser's shelf can refuse to save (its quota is full): the step's files are written, so the step stands, and
  // the failed keep is said beside it.
  const full: KeepStore = async (...args) => ({
    ...(await keptStore(...args)),
    keep: async () => {
      throw new Error("the shelf is full");
    },
  });

  it("gives the import as done, and says the store was not kept", async () => {
    const pod = await openPod(undefined, { store: full });
    try {
      const imported = await pod.import(
        join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
        { match: false },
      );
      assert.equal(imported.refused, undefined, imported.refused);
      assert.notEqual(imported.activity, undefined);
      assert.ok(imported.wrote.length > 0);
      assert.equal(imported.notKept, "the shelf is full");
    } finally {
      await pod.close();
    }
  });
});
