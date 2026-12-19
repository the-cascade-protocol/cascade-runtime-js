import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { nodeHost, podApi } from "cascade-runtime/app";
import { kitDownload } from "cascade-runtime/fixtures";
import { claimingImport } from "../claiming.js";
import { openWithSession, judgeAsSubject, written } from "../writing.js";

// The app's API answers the store's calls (#1124) over a pod its host opens keeping a store. Priya's kit: Kestrel
// Harbor sends her aspirin allergy through Apple Health (E2) and as a C-CDA (E3), each active; Priya claims the
// profiles each names, so the records are hers; the matcher joins them
// by their one code (M2), so the pod holds one allergy entry of two records.

const KIT = "priya-natarajan";

describe("the app's API over a pod that keeps a store", () => {
  let folder: string;
  let api: ReturnType<typeof podApi>;
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "store-calls-"));
    // Imported keeping a store, so that its matcher files the Same.
    const { pod, session } = await openWithSession(join(folder, "priya"));
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      written(await claimingImport(pod, session, download));
    }
    // One write, refused: Turtle that holds no judgment.
    await judgeAsSubject(pod, "");
    await pod.close();
    api = podApi(nodeHost({ folder }));
  });
  after(async () => {
    await api.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("lists the one aspirin allergy, active, of two sources", async () => {
    const page = await api.entries({
      pod: "priya",
      kind: "allergy",
      fields: ["sources"],
    });
    assert.deepEqual(
      page.items.map(({ name, status, sources }) => ({
        name,
        status,
        sources,
      })),
      [{ name: "Aspirin", status: "active", sources: 2 }],
    );
  });

  it("lists and counts the medications by whether a person has answered over them, and refuses an answered that is not true or false or is asked of a kind that carries no answer", async () => {
    const medications = async (answered?: boolean) => {
      const asked = { pod: "priya", kind: "medication" } as const;
      const withAnswered =
        answered === undefined ? asked : { ...asked, answered };
      const { kinds } = (await api.counts(withAnswered)) as {
        kinds: { kind: string; entries: number }[];
      };
      return [
        (await api.entries({ ...withAnswered, limit: 500 })).items.length,
        kinds.find(({ kind }) => kind === "medication")?.entries,
      ];
    };
    const [all] = await medications();
    assert.ok(all! > 0, "Priya has medications");
    // Nobody has answered over her medications.
    assert.deepEqual(await medications(true), [0, 0]);
    assert.deepEqual(await medications(false), [all, all]);
    for (const answered of ["yes", 1, null])
      for (const read of [api.entries, api.counts])
        await assert.rejects(
          read({ pod: "priya", kind: "medication", answered } as never),
          /answered must be true or false/,
        );
    await assert.rejects(
      api.entries({ pod: "priya", answered: true }),
      /answered is for the kinds whose rows carry an answer: medication/,
    );
  });

  it("lists and counts by the status words, a list of them with null for none stated, what the family entered and what a name says, and refuses a filter it does not take", async () => {
    const both = async (asked: Record<string, unknown>) => {
      const found = { pod: "priya", kind: "allergy", ...asked } as {
        pod: string;
      };
      const { kinds } = (await api.counts(found)) as {
        kinds: { entries: number }[];
      };
      const listed = (await api.entries({ ...found, limit: 500 })).items.length;
      assert.equal(kinds[0]?.entries ?? 0, listed, JSON.stringify(asked));
      return listed;
    };
    assert.equal(await both({ status: ["active", null] }), 1);
    assert.equal(await both({ status: ["inactive"] }), 0);
    assert.equal(await both({ notStatus: ["inactive"] }), 1);
    assert.equal(await both({ noneKnown: false }), 1);
    assert.equal(await both({ noneKnown: true }), 0);
    assert.equal(await both({ entered: true }), 0, "Priya imported it");
    for (const asked of [
      { status: [1] },
      { notStatus: 1 },
      { hasText: "yes" },
      { class: 1 },
      { conditionStatus: 1 },
    ])
      for (const read of [api.entries, api.counts])
        await assert.rejects(
          read({ pod: "priya", kind: "allergy", ...asked } as never),
          /must be/,
          JSON.stringify(asked),
        );
    await assert.rejects(
      api.entries({ pod: "priya", kind: "allergy", class: "ecg" }),
      /class is for one kind that has one: lab-result, note, report/,
    );
    await assert.rejects(
      api.entries({ pod: "priya", kind: "allergy", conditionStatus: "past" }),
      /conditionStatus is for kind condition alone/,
    );
    // The store is given the vocabulary's terms, so the reads that need them answer.
    await api.entries({
      pod: "priya",
      kind: "condition",
      conditionStatus: ["current", "past"],
    });
    await api.entries({
      pod: "priya",
      kind: "lab-result",
      fields: ["flag", "flagMeaning"],
    });
  });

  it("takes a lab result's test key, and lists the results of that test and no other", async () => {
    const rows = (
      await api.entries({
        pod: "priya",
        kind: "lab-result",
        fields: ["test"],
        limit: 500,
      })
    ).items as readonly { test?: string }[];
    const counted = new Map<string, number>();
    for (const { test } of rows)
      if (test !== undefined) counted.set(test, (counted.get(test) ?? 0) + 1);
    const [test, results] = [...counted].sort((a, b) => b[1] - a[1])[0] ?? [];
    assert.ok(
      test !== undefined && results! > 0,
      "Priya has lab results with a test key",
    );
    const history = (
      await api.entries({
        pod: "priya",
        kind: "lab-result",
        test,
        fields: ["test"],
        limit: 500,
      })
    ).items as readonly { test?: string }[];
    assert.equal(history.length, results);
    assert.ok(history.every((row) => row.test === test));
    await assert.rejects(
      api.entries({ pod: "priya", kind: "lab-result", test: 5 } as never),
      /test must be a string/,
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
    const [listed] = (await api.entries({ pod: "priya", kind: "allergy" }))
      .items;
    const entry = await api.entry({ pod: "priya", entry: listed!.ref });
    assert.equal(entry.members.length, 2);
    assert.equal(entry.members.filter(({ lead }) => lead).length, 1);
    const record = await api.record({
      pod: "priya",
      record: entry.members[0]!.record,
      history: true,
    });
    assert.equal(record.entry, entry.id);
    assert.equal(record.entryRef, listed!.ref);
    assert.equal(record.revisions?.length, 1);
  });

  it("counts the allergy kind and lists the two imports", async () => {
    const { kinds } = (await api.counts({ pod: "priya" })) as {
      kinds: { kind: string; entries: number; records: number }[];
    };
    assert.deepEqual(
      kinds.find(({ kind }) => kind === "allergy"),
      { kind: "allergy", records: 2, current: 2, entries: 1 },
    );
    const { items } = await api.imports({ pod: "priya" });
    assert.equal(items.length, 2);
  });

  it("lists the audit record of each write of the pod, the two imports, the About that claims the profile of each and the refused judgment, made for the patient through the app the pod was opened with", async () => {
    const { items } = await api.audit({ pod: "priya" });
    assert.deepEqual(
      items
        .map(({ action, outcome, requestedBy, app }) => ({
          action,
          outcome,
          requestedBy: requestedBy?.name,
          app,
        }))
        .sort((a, b) =>
          `${a.action}${a.outcome}` < `${b.action}${b.outcome}` ? -1 : 1,
        ),
      [
        { action: "import", outcome: "succeeded" },
        { action: "import", outcome: "succeeded" },
        { action: "judge", outcome: "refused" },
        { action: "judge", outcome: "succeeded" },
        { action: "judge", outcome: "succeeded" },
      ].map((record) => ({
        ...record,
        requestedBy: "the patient",
        app: "pkg:npm/cascade-runtime-tests@0.0.0",
      })),
    );
    assert.deepEqual(
      items.find(({ outcome }) => outcome === "refused")?.entities,
      [],
    );
  });

  it("gives each code asked once, with no name and no retirement for a code no table holds", async () => {
    assert.deepEqual(
      await api.codes({
        pod: "priya",
        codes: ["urn:code:none", "urn:code:none"],
      }),
      { codes: [{ code: "urn:code:none" }] },
    );
  });

  it("refuses an entry the pod does not hold", async () => {
    await assert.rejects(
      api.entry({ pod: "priya", entry: "urn:uuid:not-there" }),
      /the pod holds no entry urn:uuid:not-there/,
    );
  });
});
