import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod } from "cascade-runtime";
import { nodeHost, podApi } from "cascade-runtime/app";
import { kitDownload } from "cascade-runtime/fixtures";
import { keptStore } from "cascade-runtime/store";

// The app's API answers the store's calls (#1124) over a pod its host opens keeping a store. Priya's kit: Kestrel
// Harbor sends her aspirin allergy through Apple Health (E2) and as a C-CDA (E3), each active; Priya claims the
// profiles each names, so the records are hers; the matcher joins them
// by their one code (M2), so the pod holds one allergy entry of two records.

const KIT = "priya-natarajan";

describe("the app's API over a pod that keeps a store", () => {
  let folder: string;
  let other: string;
  let api: ReturnType<typeof podApi>;
  let plain: ReturnType<typeof podApi>;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "store-calls-"));
    // Imported keeping a store, so that its matcher files the Same.
    const pod = await openPod(join(folder, "priya"), { store: keptStore });
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await pod.import(download, {
        claimProfiles: (named) => named,
      });
      assert.equal(imported.refused, undefined, imported.refused);
    }
    await pod.close();
    api = podApi(nodeHost({ folder, store: keptStore }));
    // Another folder, since a pod is open in one app at a time.
    other = await mkdtemp(join(tmpdir(), "no-store-"));
    await (await openPod(join(other, "empty"))).close();
    plain = podApi(nodeHost({ folder: other }));
  });
  after(async () => {
    await api.close();
    await plain.close();
    for (const each of [folder, other])
      await rm(each, { recursive: true, force: true });
  });

  it("lists the one aspirin allergy, active, of two sources", async () => {
    const page = (await api.entries({ pod: "priya", kind: "allergy" })) as {
      entries: {
        name: string | null;
        status: string | null;
        sources: number;
      }[];
    };
    assert.deepEqual(
      page.entries.map(({ name, status, sources }) => ({
        name,
        status,
        sources,
      })),
      [{ name: "Aspirin", status: "active", sources: 2 }],
    );
  });

  it("draws the trend from the store: Kestrel Harbor's potassium of 4.1 mmol/l (E3), beside its medications", async () => {
    const trend = (await api.trend({ pod: "priya", named: false })) as {
      series: {
        test: { code: string };
        results: { value: number; unit: string; date: string }[];
      };
      timeline: { name: string }[];
    };
    assert.ok(trend.series.test.code.endsWith("2823-3"));
    assert.deepEqual(
      trend.series.results.map(({ value, unit, date }) => ({
        value,
        unit,
        date,
      })),
      [{ value: 4.1, unit: "mmol/l", date: "2025-03-27" }],
    );
    assert.deepEqual(
      [...new Set(trend.timeline.map(({ name }) => name))].sort(),
      ["amlodipine 5 MG Oral Tablet", "lisinopril 10 MG Oral Tablet"],
    );
  });

  it("gives the entry with its two records, and each record with its history", async () => {
    const [listed] = (
      (await api.entries({ pod: "priya", kind: "allergy" })) as {
        entries: { id: string }[];
      }
    ).entries;
    const entry = (await api.entry({ pod: "priya", entry: listed!.id })) as {
      members: { record: string; lead: boolean }[];
    };
    assert.equal(entry.members.length, 2);
    assert.equal(entry.members.filter(({ lead }) => lead).length, 1);
    const record = (await api.record({
      pod: "priya",
      record: entry.members[0]!.record,
      history: true,
    })) as { entry: string; revisions: unknown[] };
    assert.equal(record.entry, listed!.id);
    assert.equal(record.revisions.length, 1);
  });

  it("counts the allergy kind and lists the two imports", async () => {
    const { kinds } = (await api.counts({ pod: "priya" })) as {
      kinds: { kind: string; entries: number; records: number }[];
    };
    assert.deepEqual(
      kinds.find(({ kind }) => kind === "allergy"),
      { kind: "allergy", records: 2, current: 2, entries: 1 },
    );
    const { items } = (await api.imports({ pod: "priya" })) as {
      items: { id: string }[];
    };
    assert.equal(items.length, 2);
  });

  it("refuses an entry the pod does not hold", async () => {
    await assert.rejects(
      api.entry({ pod: "priya", entry: "urn:uuid:not-there" }),
      /the pod holds no entry urn:uuid:not-there/,
    );
  });

  it("refuses the store's calls where the host opens pods without a store", async () => {
    await assert.rejects(
      plain.counts({ pod: "empty" }),
      /this pod keeps no store/,
    );
  });
});
