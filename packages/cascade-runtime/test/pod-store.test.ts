import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { keptStore } from "@cascade-runtime/pod-store/node";
import { type KeepStore, openPod, type Pod } from "cascade-runtime";
import {
  APP,
  enterAsSubject,
  openWithSession,
  subjectSession,
  written,
} from "./writing.js";
import { claimingImport } from "./claiming.js";
import { checkedPod } from "./answers.js";
import { kitDownload } from "cascade-runtime/fixtures";
import type { PodReads } from "cascade-runtime/tools";
import { STORE_TOOLS } from "cascade-runtime/tools/propose";

// A pod keeps a store (#1124), which answers the store's calls, and the model's tools read them. Priya's kit: Kestrel Harbor sends her aspirin allergy through Apple Health (E2) and as a C-CDA (E3), each
// active; Priya claims the profiles each names, and with no matcher run, the two stay two entries.

const KIT = "priya-natarajan";

describe("a pod that keeps a store", () => {
  let pod: Pod;
  before(async () => {
    pod = await checkedPod(await openPod(undefined, { app: APP }));
    const session = await subjectSession(pod);
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      written(await claimingImport(pod, session, download, { match: false }));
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
    // The tools keep the rows they gave before references: whole, with no `ref`.
    assert.equal("ref" in first!, false);
    assert.equal("ref" in entry, false);
    assert.equal("ref" in (entry.members[0] as object), false);
    assert.equal("documentRefs" in (entry.members[0] as object), false);
    const imports = (await run("list_imports", {})) as {
      items: object[];
    };
    assert.equal("documentRefs" in imports.items[0]!, false);
  });

  const potassium = (fields?: string[]) =>
    pod.store
      .entries({
        kind: "lab-result",
        ...(fields === undefined ? {} : { fields }),
      })
      .items.find(({ name }) => name?.startsWith("Potassium"))!;

  it("lists lab results as short rows with a reference each, and adds the fields asked for", () => {
    const row = potassium();
    assert.deepEqual(Object.keys(row).sort(), [
      "date",
      "laboratory",
      "name",
      "ref",
    ]);
    const entry = pod.refs.resolve(row.ref!);
    assert.equal(entry?.is, "entry");
    assert.equal(entry?.kind, "lab-result");

    const more = potassium(["value", "unit", "flag", "date"]);
    assert.equal(more.ref, row.ref);
    assert.equal(more.date, row.date);
    assert.equal(more.value, "4.1");
    assert.equal(more.unit, "mmol/L");
    assert.equal("id" in more, false);
  });

  it("gives an entry's members their record's and version's references, and takes a reference for a name", () => {
    const row = potassium();
    const entry = pod.store.entry(row.ref!);
    assert.equal(entry?.ref, row.ref);
    const [member] = entry!.members;
    const record = pod.refs.resolve(member!.ref!);
    assert.equal(record?.is, "record");
    assert.equal(record?.iri, member!.record);
    const version = pod.refs.resolve(member!.versionRef!);
    assert.equal(version?.is, "version");
    assert.equal(version?.iri, member!.version);
    assert.deepEqual(
      member!.documentRefs!.map((each) => pod.refs.resolve(each)?.iri),
      member!.documents,
    );
    assert.equal(pod.refs.resolve(member!.documentRefs![0]!)?.is, "document");

    const read = pod.store.record(member!.ref!);
    assert.equal(read?.id, member!.record);
    assert.equal(read?.ref, member!.ref);
    assert.equal(read?.entryRef, row.ref);
    assert.equal(read?.current?.versionRef, member!.versionRef);
    assert.equal(pod.store.record(row.ref!), undefined);
  });

  it("gives the reads of the pod's people and of an import their references", () => {
    const [subject] = pod.store.subjects();
    assert.equal(pod.refs.resolve(subject!.ref!)?.iri, subject!.id);
    const [started] = pod.store.imports().items;
    assert.equal("ref" in started!, false);
    assert.deepEqual(
      started!.documentRefs!.map((each) => pod.refs.resolve(each)?.iri),
      started!.documents,
    );
    const [lead] = pod.store.entry(potassium().ref!)!.members;
    const revisions = pod.store.record(lead!.ref!, {
      history: true,
    })!.revisions!;
    assert.deepEqual(
      revisions[0]!.documentRefs!.map((each) => pod.refs.resolve(each)?.iri),
      revisions[0]!.documents,
    );
    const [written] = pod.store.import(started!.id)!.records;
    assert.equal(pod.refs.resolve(written!.ref!)?.iri, written!.record);
  });

  it("refuses a field list that is not one, each way once", () => {
    const refused: [unknown, RegExp][] = [
      ["value", /a list of field names/],
      [[1], /a list of field names/],
      [["Value"], /not a field name/],
      [["a b"], /not a field name/],
      [[""], /not a field name/],
    ];
    for (const [fields, why] of refused)
      assert.throws(
        () =>
          pod.store.entries({ kind: "lab-result", fields: fields as string[] }),
        why,
      );
  });
});

// The vocabulary's answer schemas do not name `include` yet, so this pod is not held to them as the others are.
describe("the opened pod's store takes include", () => {
  let pod: Pod;
  before(async () => {
    pod = await openPod(undefined, { app: APP });
    const session = await subjectSession(pod);
    written(
      await claimingImport(
        pod,
        session,
        await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
        { match: false },
      ),
    );
  });
  after(() => pod.close());

  it("on entries and on entry, the same joins by either, and refuses one it does not know", () => {
    const include = ["lead", "members", "history", "from"] as const;
    const page = pod.store.entries({ kind: "allergy", include: [...include] });
    assert.equal(page.items.length, 1);
    for (const item of page.items) {
      const listed = item as unknown as Record<string, unknown>;
      const shown = pod.store.entry(item.ref!, {
        include: [...include],
      }) as unknown as Record<string, unknown>;
      assert.ok(
        listed["lead"] && listed["members"] && listed["from"] === undefined,
      );
      for (const join of ["lead", "members", "history"])
        assert.deepEqual(shown[join], listed[join], join);
      assert.equal((listed["members"] as unknown[]).length, 1);
    }
    assert.equal(
      (
        pod.store.entry(page.items[0]!.ref!) as unknown as Record<
          string,
          unknown
        >
      )["lead"],
      undefined,
      "no include, no join",
    );
    for (const read of [
      () => pod.store.entries({ include: ["all"] as never }),
      () => pod.store.entry(page.items[0]!.ref!, { include: ["all"] as never }),
    ])
      assert.throws(
        read,
        /no include "all": one of lead, members, history, from, judgments, report, results, notes/,
      );
  });
});

describe("a pod that keeps a store and matches what it imports", () => {
  // Kestrel Harbor's aspirin is RxNorm 1191 in its FHIR and its C-CDA: the matcher joins them by the same code (M2),
  // here answered by the store.
  let pod: Pod;
  before(async () => {
    pod = await checkedPod(await openPod(undefined, { app: APP }));
    const session = await subjectSession(pod);
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      written(await claimingImport(pod, session, download));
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
    const entered = await enterAsSubject(pod, typed);
    assert.equal(entered.refused, undefined, entered.refused);
    const page = pod.store.entries({
      kind: "medication",
      q: "loratadine",
      fields: ["sources"],
    });
    assert.deepEqual(
      page.items.map(({ name, sources }) => ({ name, sources })),
      [{ name: "loratadine 10 MG Oral Tablet", sources: 1 }],
    );
  });

  it("lists Kestrel Harbor's two aspirin allergies as one entry of two sources", () => {
    const page = pod.store.entries({
      kind: "allergy",
      q: "aspirin",
      fields: ["sources"],
    });
    assert.deepEqual(
      page.items.map(({ name, sources }) => ({ name, sources })),
      [{ name: "Aspirin", sources: 2 }],
    );
  });

  it("keeps the aspirin Same through a recheck over the store, whose rule list and tables are unchanged (M7)", async () => {
    const rechecked = await pod.match();
    assert.equal(rechecked.refused, undefined, rechecked.refused);
    const page = pod.store.entries({
      kind: "allergy",
      q: "aspirin",
      fields: ["sources"],
    });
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
    const { pod: first, session } = await openWithSession(folder, {
      store: keeping,
    });
    written(
      await session.import(
        join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
        { match: false },
      ),
    );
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
    const { pod: first, session } = await openWithSession(folder, {
      store: keptStore,
    });
    const imported = written(
      await claimingImport(
        first,
        session,
        join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
        { match: false },
      ),
    );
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
