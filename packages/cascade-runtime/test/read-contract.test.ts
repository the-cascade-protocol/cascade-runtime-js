import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  openPod,
  type Pod,
  readPod,
  readStore,
  type ReadAsk as Asked,
} from "cascade-runtime";
import type {
  EntriesPage,
  EntrySummary,
  ReadAnswer,
  ReadAsk,
} from "cascade-runtime/reads";
import type * as Store from "@cascade-runtime/pod-store";
import { kitDownload } from "cascade-runtime/fixtures";
import { answerProblems } from "./answers.js";
import { claimingImport } from "./claiming.js";
import { removed } from "./settled.js";
import { APP, openWithSession, subjectSession, written } from "./writing.js";

// The store's reads by name, as an app that is a separate process asks for them: `cascade-runtime/reads` names each read's
// ask and answer in one file that imports nothing, `readStore` answers an ask with the store's own value or `{ refused }`,
// and `pod.revision()` says whether an answer read before is still the pod's. The pod is Priya Natarajan's Kestrel Harbor
// C-CDA, claimed, in a sealed pod in a folder, opened as an app opens one.

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/** Each read's ask and answer in `cascade-runtime/reads` are the store's own, so the file cannot drift from the store. */
const SAME: [
  Equal<ReadAnswer<{ read: "entries" }>, EntriesPage<EntrySummary>>,
  Equal<EntriesPage<EntrySummary>, Store.EntriesPage<Store.EntrySummary>>,
  Equal<
    ReadAnswer<{ read: "entry" }>,
    NonNullable<ReturnType<Store.StoreCalls["entry"]>> | null
  >,
  Equal<
    ReadAnswer<{ read: "record" }>,
    NonNullable<ReturnType<Store.StoreCalls["record"]>> | null
  >,
  Equal<ReadAnswer<{ read: "counts" }>, ReturnType<Store.StoreCalls["counts"]>>,
  Equal<
    ReadAnswer<{ read: "imports" }>,
    ReturnType<Store.StoreCalls["imports"]>
  >,
  Equal<
    ReadAnswer<{ read: "import" }>,
    NonNullable<ReturnType<Store.StoreCalls["import"]>> | null
  >,
  Equal<
    ReadAnswer<{ read: "entriesOf" }>,
    ReturnType<Store.StoreCalls["entriesOf"]>
  >,
  Equal<ReadAnswer<{ read: "notes" }>, ReturnType<Store.StoreCalls["notes"]>>,
  Equal<
    ReadAnswer<{ read: "candidates" }>,
    ReturnType<Store.StoreCalls["candidates"]>
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "candidates" }>, "read">,
    Parameters<Store.StoreCalls["candidates"]>[0]
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "entries" }>, "read">,
    Store.EntriesAsked
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "counts" }>, "read">,
    NonNullable<Parameters<Store.StoreCalls["counts"]>[0]>
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "entry" }>, "read" | "id">,
    NonNullable<Parameters<Store.StoreCalls["entry"]>[1]>
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "record" }>, "read" | "id">,
    NonNullable<Parameters<Store.StoreCalls["record"]>[1]>
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "imports" }>, "read">,
    NonNullable<Parameters<Store.StoreCalls["imports"]>[0]>
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "import" }>, "read">,
    { readonly id: Parameters<Store.StoreCalls["import"]>[0] }
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "entriesOf" }>, "read">,
    { readonly records: Parameters<Store.StoreCalls["entriesOf"]>[0] }
  >,
  Equal<
    Omit<Extract<ReadAsk, { read: "notes" }>, "read">,
    NonNullable<Parameters<Store.StoreCalls["notes"]>[0]>
  >,
  Equal<Asked, ReadAsk>,
] = [
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
];

const READS = fileURLToPath(new URL("../../src/reads.ts", import.meta.url));
const MANIFEST = fileURLToPath(new URL("../../package.json", import.meta.url));

describe("The read contract, `cascade-runtime/reads`", () => {
  it("is the store's own asks and answers, read by read", () => {
    assert.ok(SAME.every((same) => same));
  });

  it("is a subpath that holds types and no code", async () => {
    const { exports } = JSON.parse(await readFile(MANIFEST, "utf8")) as {
      exports: Record<string, unknown>;
    };
    assert.deepEqual(exports["./reads"], { types: "./dist/src/reads.d.ts" });
  });

  it("is one declaration file that imports nothing and type-checks alone, so an app can keep a copy of it", async () => {
    const { outputText, diagnostics } = ts.transpileDeclaration(
      await readFile(READS, "utf8"),
      {
        fileName: READS,
        compilerOptions: { isolatedDeclarations: true, strict: true },
      },
    );
    assert.deepEqual(diagnostics ?? [], []);
    assert.doesNotMatch(outputText, /^\s*import\b|\bimport\(|\brequire\(/m);
    assert.match(outputText, /export type ReadAsk\b/);

    const copy = READS.replaceAll("\\", "/").replace(
      /reads\.ts$/,
      "reads-copy.d.ts",
    );
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      types: [],
      target: ts.ScriptTarget.ES2023,
      lib: ["lib.es2023.d.ts"],
    };
    const host = ts.createCompilerHost(options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) =>
      name === copy
        ? ts.createSourceFile(name, outputText, ts.ScriptTarget.ES2023)
        : read(name, ...rest);
    const exists = host.fileExists.bind(host);
    host.fileExists = (name) => name === copy || exists(name);
    const program = ts.createProgram([copy], options, host);
    assert.deepEqual(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
      [],
    );
  });
});

describe("Reading a pod by name, `readStore(store, ask)`, and its revision, `pod.revision()`", () => {
  let pods: string;
  let pod: Pod;
  let opened: string;
  let imported: string;
  before(async () => {
    pods = await mkdtemp(join(tmpdir(), "read-contract-"));
    pod = await openPod(join(pods, "priya"), {
      secret: "t-shirt abacus yo-yo zoom drop-down felt-tip",
      app: APP,
    });
    await pod.opened;
    opened = await pod.revision();
    written(
      await claimingImport(
        pod,
        await subjectSession(pod),
        await kitDownload(
          "priya-natarajan",
          "kestrel-harbor-health-summary.xml",
        ),
      ),
    );
    imported = await pod.revision();
  });
  after(async () => {
    await pod.close();
    await removed(pods);
  });

  it("answers each of the nine reads with the store's own value", async () => {
    const { store } = pod;
    const medicines = store.entries({ kind: "medication" }).items;
    assert.ok(medicines.length >= 2);
    const [medicine, other] = medicines.map(({ ref }) => ref!);
    const opened = store.entry(medicine!, { include: ["judgments"] });
    const [entry] = store.entries({ kind: "allergy" }).items;
    const shown = store.entry(entry!.ref!, { include: ["members"] });
    const record = shown!.members[0]!.record;
    const [act] = store.imports({}).items;
    const asks: [ReadAsk, unknown][] = [
      [
        { read: "entries", kind: "allergy", fields: ["sources"] },
        store.entries({ kind: "allergy", fields: ["sources"] }),
      ],
      [{ read: "entry", id: entry!.ref!, include: ["members"] }, shown],
      [
        { read: "record", id: record, history: true },
        store.record(record, { history: true }),
      ],
      [{ read: "counts", kind: "allergy" }, store.counts({ kind: "allergy" })],
      [{ read: "imports", order: "desc" }, store.imports({ order: "desc" })],
      [{ read: "import", id: act!.id }, store.import(act!.id)],
      [
        { read: "entriesOf", records: [record, "urn:x:none"] },
        store.entriesOf([record, "urn:x:none"]),
      ],
      [{ read: "notes", limit: 5 }, store.notes({ limit: 5 })],
      [{ read: "entry", id: medicine!, include: ["judgments"] }, opened],
      [
        { read: "candidates", entry: [medicine!, other!] },
        store.candidates({ entry: [medicine!, other!] }),
      ],
    ];
    for (const [ask, direct] of asks)
      assert.deepEqual(readStore(store, ask), direct, ask.read);
    // The medicines screen's reads hold to the vocabulary's answers: an entry's judgments, its ingredient name and the
    // candidates, asked by a reference or a full name.
    assert.equal(
      (opened?.judgments ?? []).length,
      opened?.members.length,
      "one item a member",
    );
    for (const [call, answer] of [
      ["entry", opened],
      [
        "entries",
        store.entries({ kind: "medication", fields: ["ingredientName"] }),
      ],
      ["candidates", store.candidates({ entry: medicine! })],
      ["candidates", store.candidates({ entry: [opened!.id, other!] })],
    ] as const)
      assert.equal(await answerProblems(call, answer), undefined, call);
  });

  it("answers `from`, each writer with its kind, as the vocabulary's answers say", async () => {
    const { store } = pod;
    const [entry] = store.entries({ kind: "allergy" }).items;
    const lead = store.entry(entry!.ref!, { include: ["from"] });
    const members = store.entry(entry!.ref!, { include: ["members", "from"] });
    const writers = lead?.from?.writers ?? [];
    assert.ok(writers.length > 0, "a writer");
    for (const writer of writers) assert.ok("kind" in writer, "a kind");
    for (const [call, answer] of [
      ["entry", lead],
      ["entry", members],
      ["entries", store.entries({ kind: "allergy", include: ["from"] })],
    ] as const)
      assert.equal(await answerProblems(call, answer), undefined, call);
  });

  it("answers null for an entry, a record or an import the pod does not hold", () => {
    for (const read of ["entry", "record", "import"] as const)
      assert.equal(readStore(pod.store, { read, id: "urn:x:none" }), null);
  });

  it("answers an ask the store refuses, or a read it does not have, as `{ refused }` with the refusal's words", () => {
    const why = (call: () => unknown): string => {
      try {
        call();
      } catch (error) {
        return (error as Error).message;
      }
      assert.fail("the store did not refuse it");
    };
    assert.deepEqual(readStore(pod.store, { read: "entries", limit: 0 }), {
      refused: why(() => pod.store.entries({ limit: 0 })),
    });
    const offList = readStore(pod.store, {
      read: "activity",
    } as unknown as ReadAsk);
    assert.ok(offList !== null && "refused" in offList);
    assert.match(offList.refused, /activity/);
  });

  it("answers an id that is not a string, and records that are not an array, as `{ refused }`, and never throws", () => {
    const probes = [
      { read: "entriesOf" },
      { read: "entriesOf", records: "urn:x" },
      { read: "entriesOf", records: [5] },
      { read: "import" },
      { read: "import", id: 5 },
      { read: "entry" },
      { read: "entry", id: 5 },
      { read: "record" },
      { read: "record", id: 5 },
    ] as unknown as ReadAsk[];
    for (const ask of probes) {
      const answer = readStore(pod.store, ask);
      assert.ok(
        answer !== null &&
          "refused" in answer &&
          typeof answer.refused === "string",
        JSON.stringify(ask),
      );
    }
  });

  it("gives the pod's revision as a string that a write changes and a read does not", async () => {
    assert.equal(typeof opened, "string");
    assert.notEqual(imported, opened);
    readStore(pod.store, { read: "entries" });
    pod.store.counts();
    assert.equal(await pod.revision(), imported);
  });

  it("keeps the revision through a retitle", async () => {
    await pod.retitle("Priya's pod, renamed");
    assert.equal(await pod.revision(), imported);
  });
});

describe("Reading a pod's asks with its revision, `readPod(pod, asks)`, and `pod.onRevision(listener)`", () => {
  const SUMMARY = [
    "priya-natarajan",
    "kestrel-harbor-health-summary.xml",
  ] as const;
  const health = async () =>
    join(await kitDownload("priya-natarajan", "x-e2"), "apple_health_export");
  const ASKS: ReadAsk[] = [
    { read: "counts" },
    { read: "entries", kind: "allergy" },
    { read: "entry", id: "no-such-entry" },
    { read: "no-such-read" } as unknown as ReadAsk,
  ];
  let pod: Pod;
  let session: Awaited<ReturnType<typeof subjectSession>>;
  before(async () => {
    ({ pod, session } = await openWithSession());
    await pod.opened;
  });
  after(() => pod.close());

  it("answers every ask over the one revision, which is the revision taken before them, a refused ask as `{ refused }`", async () => {
    const before = await pod.revision();
    const empty = await readPod(pod, ASKS);
    assert.equal(empty.revision, before);
    assert.equal(empty.answers.length, ASKS.length);
    assert.deepEqual(
      empty.answers.slice(0, 3),
      ASKS.slice(0, 3).map((ask) => readStore(pod.store, ask)),
    );
    assert.deepEqual(empty.answers[2], null);
    assert.match((empty.answers[3] as { refused: string }).refused, /no read/);
    assert.deepEqual((await readPod(pod, [])).answers, []);
  });

  it("is never older than the revision it names, and never newer than its answers: a write before it is in both, a write behind it in neither", async () => {
    const { pod, session } = await openWithSession();
    try {
      const empty = await pod.revision();
      const counts = { read: "counts" } as const;
      const emptyCounts = readStore(pod.store, counts);
      const before = readPod(pod, [counts]);
      const importing = claimingImport(
        pod,
        session,
        await kitDownload(...SUMMARY),
      );
      const behind = await before;
      written(await importing);
      assert.equal(behind.revision, empty);
      assert.deepEqual(behind.answers, [emptyCounts]);

      const importingMore = session.import(await health());
      const after = await readPod(pod, [counts]);
      written(await importingMore);
      assert.equal(after.revision, await pod.revision());
      assert.deepEqual(after.answers, [readStore(pod.store, counts)]);
      assert.notDeepEqual(after.answers, behind.answers);
    } finally {
      await pod.close();
    }
  });

  it("calls a listener with the new revision after a step that changed it, and after no call that only read", async () => {
    // A listener that throws or rejects neither fails the step nor keeps the next listener from being called.
    pod.onRevision(() => {
      throw new Error("a listener's own");
    });
    pod.onRevision(() => Promise.reject(new Error("an async listener's own")));
    const heard: string[] = [];
    const stop = pod.onRevision((revision) => heard.push(revision));
    await readPod(pod, ASKS);
    await pod.retitle("Priya's pod, renamed");
    assert.deepEqual(heard, []);

    const again = await health();
    written(await session.import(again));
    assert.deepEqual(heard, [await pod.revision()]);

    // A call that reads through the pod's queue, and one that only reads.
    await pod.agreement();
    await pod.medicationClasses();
    assert.equal(heard.length, 1);

    stop();
    written(await claimingImport(pod, session, await kitDownload(...SUMMARY)));
    assert.equal(heard.length, 1);
  });

  it("tells listeners of a call that throws after it wrote", async () => {
    const { pod, session } = await openWithSession();
    try {
      const heard: string[] = [];
      pod.onRevision((revision) => void heard.push(revision));
      const before = await pod.revision();
      await assert.rejects(
        session.import(await kitDownload(...SUMMARY), {
          onProgress: ({ part }) => {
            if (part === "judging")
              throw new Error("a progress callback's own");
          },
        }),
        /progress callback/,
      );
      const after = await pod.revision();
      assert.notEqual(after, before);
      assert.deepEqual(heard, [after]);
    } finally {
      await pod.close();
    }
  });
});
