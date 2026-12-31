import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import {
  CorePod,
  DatabaseKeyRefused,
  Layout,
  MemoryFiles,
  OxigraphStore,
  podRevision,
  StoryTime,
} from "@cascade-runtime/runtime";
import {
  FolderFiles,
  openDatabase,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { type Kept, keptStore } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { copied, everyRead } from "./kept-arrivals.js";
import { priyasPod } from "./priyas-pod.js";

// A store kept in a file beside a pod between sessions: opened as it is while the pod is at the revision it was kept at,
// made again from the pod's files when the pod changed without it. An encrypted pod's is sealed under a key its pod gives.

const ADDRESS = "https://pod.example/";
const folder = mkdtempSync(join(tmpdir(), "kept-store-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const inputs = { layout: vocabulary.layout };

const names = (page: { items: readonly { name: string | null }[] }) =>
  page.items.map(({ name }) => name);

/** The key an encrypted pod's store is sealed under, as its pod gives it: a new copy at each open. */
const KEY = new Uint8Array(32).map((_, at) => (at * 37 + 11) % 256);
const sealing = { key: () => Promise.resolve(new Uint8Array(KEY)) };

test("a store kept at the pod's revision opens as it was kept, and one kept at another is made again, sealed or not", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  for (const sealed of [false, true]) {
    const path = join(folder, sealed ? "sealed.db" : "store.db");
    let revision = "one";
    const beside = {
      path,
      revision: () => Promise.resolve(revision),
      ...(sealed ? sealing : {}),
    };

    const first = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(first.made, true);
    const listed = names(first.reads.entries({ kind: "allergy" }));
    assert.ok(listed.length > 0);
    await first.close?.();

    const again = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(again.made, false, `sealed: ${sealed}`);
    assert.deepEqual(names(again.reads.entries({ kind: "allergy" })), listed);
    await again.close?.();

    revision = "two";
    const changed = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(changed.made, true);
    assert.deepEqual(names(changed.reads.entries({ kind: "allergy" })), listed);
    await changed.close?.();
  }
});

test("a store kept before files arrived from outside takes them in and is kept as it opens, as sealed or not; one kept before a file went is made again", async () => {
  for (const sealed of [false, true]) {
    const { files, imported } = await priyasPod();
    await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
    const path = join(folder, sealed ? "arrived-sealed.db" : "arrived.db");
    let revision = "one";
    const beside = {
      path,
      revision: () => Promise.resolve(revision),
      ...(sealed ? sealing : {}),
    };
    await (await keptStore(files, ADDRESS, beside, inputs)).close?.();

    const before = new Set(await files.list(""));
    await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
    const added = (await files.list("")).filter((each) => !before.has(each));
    assert.ok(added.length > 0);
    revision = "two";
    const whole = await keptStore(files, ADDRESS, undefined, inputs);
    const everything = (kept: Kept) =>
      names(kept.reads.entries({ limit: 500 })).sort();
    const filed = (kept: Kept) =>
      kept.index.store.db
        .prepare(
          "SELECT count(*) AS n FROM file WHERE path NOT LIKE 'tables/%'",
        )
        .get()?.["n"];

    const taken = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(taken.made, false, `sealed: ${sealed}`);
    assert.deepEqual(everything(taken), everything(whole));
    assert.equal(filed(taken), filed(whole));
    await taken.close?.();

    const again = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(again.made, false, `sealed: ${sealed}, kept again`);
    assert.equal(filed(again), filed(whole));
    await again.close?.();

    // A file that went from the pod: the store holds what the pod does not, and is made again.
    revision = "three";
    const loaded = new Set(
      whole.index.store.db
        .prepare("SELECT path FROM file")
        .all()
        .map((row) => String(row["path"])),
    );
    const gone = added.find((each) => loaded.has(each)) as string;
    assert.ok(gone !== undefined);
    const without = {
      read: (path: string) => files.read(path),
      list: async (folder: string) =>
        (await files.list(folder)).filter((each) => each !== gone),
    };
    const removed = await keptStore(without, ADDRESS, beside, inputs);
    assert.equal(removed.made, true, `sealed: ${sealed}, a file removed`);
    assert.equal(Number(filed(removed)), Number(filed(whole)) - 1);
    await removed.close?.();
    await whole.close?.();
  }
});

test("a store made again takes in the tables' rows its last session found for the pod's codes, sealed or not, and asks for none of them", async () => {
  const V1 = "ni:///sha-256;mfQf1uccDdLJ_urp_klfVjRogedk-P026HuAJ7vftqA";
  const index = await parsed(
    `${PREFIXES}:ingredients a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "1" .`,
    "references.ttl",
  );
  for (const sealed of [false, true]) {
    const { files, imported } = await priyasPod();
    await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
    const at = mkdtempSync(join(folder, "rows-"));
    const path = join(at, "store.db");
    let revision = "one";
    const beside = {
      path,
      revision: () => Promise.resolve(revision),
      ...(sealed ? sealing : {}),
    };
    const asked: string[] = [];
    const matching = {
      ...inputs,
      matcher: () =>
        Promise.resolve({
          tables: {
            index,
            rows: () => Promise.reject(new Error("no version is read whole")),
            rowsAbout: (
              _version: string,
              found: { readonly literals: ReadonlySet<string> },
            ) => {
              asked.push(...found.literals);
              return Promise.resolve(
                parsed(
                  `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
                   :row a owl:Axiom ; owl:annotatedSource <urn:code:1> .`,
                  "rows.ttl",
                ),
              );
            },
          },
          ruleList: () => Promise.resolve(undefined),
        }),
    };
    const first = await keptStore(files, ADDRESS, beside, matching);
    assert.equal(first.made, true);
    assert.ok(
      asked.length > 0,
      "the first make asks the tables for the pod's codes",
    );
    const rowsOf = (kept: Kept) =>
      kept.index.store.db
        .prepare("SELECT count(*) AS n FROM reference_row")
        .get()?.["n"];
    const rows = rowsOf(first);
    assert.ok(Number(rows) > 0);
    await first.close?.();
    const found = asked.length;

    // The store is gone, as after a session killed while it had the store open, or a file removed from the pod.
    revision = "two";
    for (const each of [path, `${path}-kept`]) rmSync(each, { force: true });
    const again = await keptStore(files, ADDRESS, beside, matching);
    assert.equal(again.made, true);
    assert.equal(
      asked.length,
      found,
      `sealed: ${sealed}: no code is asked for again`,
    );
    assert.equal(rowsOf(again), rows);
    await again.close?.();
    if (sealed) assert.deepEqual(inTheClear(at, [...new Set(asked)]), []);
  }
});

/**
 * Each file under `at` that holds one of `values`, or the key, in the clear, with what it holds. A value shorter than
 * {@link SHORTEST} bytes is not sought: a sealed file's bytes are random, and a few megabytes of them hold a
 * three-byte value such as a code's `low` by chance often enough to fail a run (cascade-runtime-js#1425's did).
 */
function inTheClear(at: string, values: readonly string[]): string[] {
  const sought = [
    ...values
      .map((value) => [value, Buffer.from(value)] as const)
      .filter(([, bytes]) => bytes.length >= SHORTEST),
    ["the key", Buffer.from(KEY)] as const,
  ];
  return readdirSync(at, { recursive: true, withFileTypes: true })
    .filter((each) => each.isFile())
    .flatMap((each) => {
      const bytes = readFileSync(join(each.parentPath, each.name));
      return sought
        .filter(([, value]) => bytes.includes(value))
        .map(([what]) => `${each.name}: ${what}`);
    });
}

/** The fewest bytes a value sought in the clear has: random bytes hold one of 6 by chance about once in 2^48 offsets. */
const SHORTEST = 6;

test("a sealed store is in the clear in no file, kept, while a step writes or after a session killed as it writes; the kill leaves none kept, so the next open makes it again", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const at = mkdtempSync(join(folder, "sealed-"));
  const path = join(at, "store.db");
  const beside = { path, revision: () => Promise.resolve("one"), ...sealing };
  const first = await keptStore(files, ADDRESS, beside, inputs);
  const listed = names(first.reads.entries({ kind: "allergy" }));
  await first.close?.();
  assert.ok(existsSync(path));
  const values = [...new Set(listed.map(String))];
  assert.deepEqual(inTheClear(at, values), []);

  const MARKER = "written-while-open";
  const open = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(open.made, false);
  open.index.store.db.exec("CREATE TABLE written (v TEXT)");
  open.index.store.db.prepare("INSERT INTO written VALUES (?)").run(MARKER);
  assert.ok(readdirSync(at).some((name) => name.endsWith("-wal")));
  assert.deepEqual(inTheClear(at, [...values, MARKER]), []);
  await open.close?.();
  const reopened = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(reopened.made, false);
  assert.deepEqual(
    reopened.index.store.db.prepare("SELECT v FROM written").all(),
    [{ v: MARKER }],
  );
  await reopened.close?.();

  // Another process opens the kept store and loads files into it in bulk, never committing, until it is killed: with a small cache, so
  // that what it writes spills to the log on disk at once.
  const KILLED = "written-as-killed";
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { keptStore } = await import(${JSON.stringify(new URL("../src/node.js", import.meta.url).href)});
const kept = await keptStore({ read: async () => undefined, list: async () => [] }, ${JSON.stringify(ADDRESS)},
  { path: ${JSON.stringify(path)}, revision: async () => "one", key: async () => new Uint8Array(${JSON.stringify([...KEY])}) },
  { layout: (await import(${JSON.stringify(new URL("./fixtures.js", import.meta.url).href)})).vocabulary.layout });
if (kept.made) throw new Error("the child made the store");
const db = kept.index.store.db;
db.exec("PRAGMA cache_size=-2000");
const literal = { termType: "Literal", value: "${KILLED}", language: "", datatype: { value: "urn:x:text" } };
const files = (load) => Array.from({ length: 2000 }, (_, n) =>
  ["records/" + load + "-" + n + ".ttl", [[{ termType: "NamedNode", value: "urn:x:" + n }, { value: "urn:x:says" }, literal]]]);
db.transaction(() => { for (let load = 0; ; load++) kept.index.store.loadAll(files(load)); });`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let failed = "";
  child.stderr.on("data", (chunk) => (failed += String(chunk)));
  const exited = new Promise((done) => child.on("exit", done));
  const log = () =>
    readdirSync(at)
      .filter((name) => name.endsWith("-wal"))
      .reduce((size, name) => size + statSync(join(at, name)).size, 0);
  for (let waited = 0; log() < 4_000_000; waited += 50) {
    assert.ok(waited < 60_000 && child.exitCode === null, failed);
    await new Promise((done) => setTimeout(done, 50));
  }
  child.kill("SIGKILL");
  await exited;
  assert.equal(
    existsSync(path),
    false,
    "a killed session leaves no store kept",
  );
  assert.deepEqual(inTheClear(at, [...values, MARKER, KILLED]), []);

  const next = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(next.made, true);
  assert.deepEqual(names(next.reads.entries({ kind: "allergy" })), listed);
  await next.close?.();
  assert.ok(existsSync(path));
});

/** SQLite's page, the unit a sealed store's file is sealed in. */
const PAGE = 4096;

test("a sealed store with one byte changed, a page of an older copy of itself spliced in, or kept by another build, is made again from the pod's files, never read", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "tampered.db");
  const beside = { path, revision: () => Promise.resolve("one"), ...sealing };
  const first = await keptStore(files, ADDRESS, beside, inputs);
  const listed = names(first.reads.entries({ kind: "allergy" }));
  await first.close?.();
  assert.throws(() => openDatabase(path), DatabaseKeyRefused);

  // A copy taken, then a session that writes: each page it writes is sealed anew, and a page of the copy still opens
  // under the key where it was.
  const older = readFileSync(path);
  const writing = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(writing.made, false);
  writing.index.store.db.exec("CREATE TABLE written (v TEXT)");
  await writing.close?.();
  const current = readFileSync(path);
  const page = [...Array(Math.floor(older.length / PAGE)).keys()]
    .slice(1)
    .find(
      (at) =>
        !older
          .subarray(at * PAGE, (at + 1) * PAGE)
          .equals(current.subarray(at * PAGE, (at + 1) * PAGE)),
    );
  assert.ok(page !== undefined);
  older.copy(current, page * PAGE, page * PAGE, (page + 1) * PAGE);
  writeFileSync(path, current);
  const spliced = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(spliced.made, true, `page ${page} of an older copy`);
  assert.deepEqual(names(spliced.reads.entries({ kind: "allergy" })), listed);
  await spliced.close?.();

  const size = statSync(path).size;
  for (const byte of [100, Math.floor(size / 2), size - 1]) {
    const bytes = readFileSync(path);
    bytes[byte] = (bytes[byte] ?? 0) ^ 1;
    writeFileSync(path, bytes);
    const opened = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(opened.made, true, `byte ${byte} of ${size}`);
    assert.deepEqual(names(opened.reads.entries({ kind: "allergy" })), listed);
    await opened.close?.();
  }

  const kept = openDatabase(path, { key: KEY });
  kept.exec("UPDATE kept SET made_by = 'another build'");
  kept.close();
  const rebuilt = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(rebuilt.made, true);
  await rebuilt.close?.();
});

test("a sealed store is made again when a write-ahead log with frames is beside it as it opens", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "planted.db");
  const beside = { path, revision: () => Promise.resolve("one"), ...sealing };
  const first = await keptStore(files, ADDRESS, beside, inputs);
  const listed = names(first.reads.entries({ kind: "allergy" }));
  await first.close?.();

  // The log of a session that wrote to a copy and did not close: frames the kept file does not hold.
  const copy = join(folder, "planted-copy.db");
  copyFileSync(path, copy);
  const writer = openDatabase(copy, { key: KEY });
  writer.exec("CREATE TABLE planted (v TEXT)");
  const frames = readFileSync(`${copy}-wal`);
  assert.ok(frames.length > 0);
  writer.close();

  // Planted as the store is moved to its working name, so after nothing has checked the log and before the file is opened.
  const rename = fs.renameSync;
  mock.method(fs, "renameSync", (from: string, to: string) => {
    rename(from, to);
    if (to === `${path}-open`) writeFileSync(`${to}-wal`, frames);
  });
  syncBuiltinESMExports();
  try {
    const opened = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(opened.made, true);
    assert.deepEqual(names(opened.reads.entries({ kind: "allergy" })), listed);
    await opened.close?.();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a store a session left without closing is made again, while that session still has it open", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "left-open.db");
  const beside = { path, revision: () => Promise.resolve("one") };

  const open = await keptStore(files, ADDRESS, beside, inputs);
  const listed = names(open.reads.entries({ kind: "allergy" }));
  const again = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(again.made, true);
  assert.deepEqual(names(again.reads.entries({ kind: "allergy" })), listed);
  await again.close?.();
  await open.close?.();
});

test("a kept store that cannot be removed leaves the file alone, and this open's store is in memory", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  // A folder where the file would be: removing it fails, as removing a file another open holds fails on Windows.
  const path = join(folder, "held.db");
  mkdirSync(path);
  writeFileSync(join(path, "inside"), "");
  const store = await keptStore(
    files,
    ADDRESS,
    { path, revision: () => Promise.resolve("one") },
    inputs,
  );
  assert.equal(store.made, true);
  assert.ok(names(store.reads.entries({ kind: "allergy" })).length > 0);
  await store.close?.();
});

test("a sealed store whose every move Windows refuses at first, as while antivirus or the indexer holds a file just closed, is kept and opens as it was kept", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "refused-moves.db");
  const beside = { path, revision: () => Promise.resolve("one"), ...sealing };
  const rename = fs.renameSync;
  let tries = 0;
  mock.method(fs, "renameSync", (from: string, to: string) => {
    if ((tries += 1) % 2 === 1)
      throw Object.assign(new Error("EBUSY: resource busy or locked"), {
        code: "EBUSY",
      });
    rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    await (await keptStore(files, ADDRESS, beside, inputs)).close?.();
    const again = await keptStore(files, ADDRESS, beside, inputs);
    assert.equal(again.made, false);
    await again.close?.();
    assert.ok(tries > 0);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("a store a step's files failed to land in is not kept at the pod's revision, though a later step lands, so the next open makes it again", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "failed-take.db");
  const beside = { path, revision: () => Promise.resolve("one") };

  await (await keptStore(files, ADDRESS, beside, inputs)).close?.();
  const opened = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(opened.made, false);
  await assert.rejects(opened.written([{ path: "records/not-written.ttl" }]));
  await opened.written([]);
  await opened.close?.();

  const next = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(next.made, true);
  await next.close?.();
});

test("a store that took in files no step then gave it, as a matcher run's for a step that failed, is made again", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "flushed.db");
  const beside = { path, revision: () => Promise.resolve("one") };

  await (await keptStore(files, ADDRESS, beside, inputs)).close?.();
  const opened = await keptStore(files, ADDRESS, beside, inputs);
  opened.index.store.load("judgments/never-committed.ttl", []);
  await opened.close?.();

  const next = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(next.made, true);
  await next.close?.();
});

test("a pod copied through macOS, with an AppleDouble file beside a record, opens with the store holding what it did", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const before = await keptStore(files, ADDRESS, undefined, inputs);
  const listed = names(before.reads.entries({ kind: "allergy" }));
  await before.close?.();

  // An AppleDouble file's header: its magic number and version, then filler, which no Turtle parser reads.
  const appleDouble = new Uint8Array(82);
  appleDouble.set([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]);
  await files.write("records/ab/._x.ttl", appleDouble);
  const after = await keptStore(files, ADDRESS, undefined, inputs);
  assert.deepEqual(names(after.reads.entries({ kind: "allergy" })), listed);
  await after.close?.();
});

/** A pod in memory whose disk fills: once armed, it takes `room` more files and refuses the rest. */
class FillingFiles extends MemoryFiles {
  room = Infinity;
  override async write(path: string, bytes: Uint8Array): Promise<void> {
    if (this.room <= 0) throw new Error("disk full");
    this.room -= 1;
    return super.write(path, bytes);
  }
}

/** Two medications a person takes, entered by hand: their step writes a file for each, then its act. */
const ENTRY = (subject: string) => `
@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

<urn:uuid:2395a875-79a6-4324-ab55-43680a9d8e5e> a prov:Activity ;
  rdfs:label "entered in the Cascade app" ;
  prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:AuthorRole , cascade:PatientRole ] .

<urn:cascade:output-0> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  cascade:drugName "loratadine 10 MG Oral Tablet" ;
  cascade:prescribedOrReported "reportedUse" ;
  cascade:workflowStatus "active" ;
  cascade:patient <${subject}> .

<urn:cascade:output-1> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-1-version> prov:specializationOf <urn:cascade:output-1> ;
  cascade:drugName "cetirizine 10 MG Oral Tablet" ;
  cascade:prescribedOrReported "reportedUse" ;
  cascade:workflowStatus "active" ;
  cascade:patient <${subject}> .
`;

/** Every file a store holds, by path. */
const held = (kept: Kept) =>
  kept.index.store.db
    .prepare("SELECT path FROM file ORDER BY path")
    .all()
    .map((row) => String(row["path"]));

/**
 * A pod of Priya's in memory whose disk fills partway through an entry, its store kept beside it at `place`, else in
 * memory: the entry's step fails with its first file in the pod, then, when `retried`, is made again and lands.
 */
async function enteredTwice(place: string | undefined, retried = true) {
  const subject = "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70";
  const files = new FillingFiles(ADDRESS);
  const time = new StoryTime();
  const beside =
    place === undefined
      ? undefined
      : {
          path: place,
          revision: () => podRevision(files, vocabulary.layout, ADDRESS),
        };
  let kept: Kept | undefined;
  const pod = new CorePod({
    runtime: await thisRuntime(),
    pod: files,
    address: ADDRESS,
    subject,
    title: "",
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    newStore: () => new OxigraphStore(),
    time,
    importers: [],
    references: () => Promise.reject(new Error("an entry reads no table")),
    keptStore: async () =>
      (kept ??= await keptStore(files, ADDRESS, beside, inputs)),
  });
  time.begin("2026-01-05T09:00:00Z");
  assert.equal((await pod.create()).refused, undefined);
  const entry = {
    bytes: new TextEncoder().encode(ENTRY(subject)),
    base: `${ADDRESS}entry.ttl`,
    name: "entry.ttl",
  };
  time.begin("2026-01-05T09:10:00Z");
  files.room = 1;
  await assert.rejects(pod.enter(entry), /disk full/);
  files.room = Infinity;
  if (retried) {
    time.begin("2026-01-05T09:11:00Z");
    const entered = await pod.enter(entry);
    assert.equal(entered.refused, undefined, entered.refused);
  }
  return { files, kept: kept!, beside };
}

test("a store kept after a step whose files landed in part, then the step made again, holds what a store made from the pod's files holds", async () => {
  const { files, kept, beside } = await enteredTwice(
    join(folder, "partly-written.db"),
  );
  await kept.close?.();

  const reopened = await keptStore(files, ADDRESS, beside, inputs);
  const fromFiles = await keptStore(files, ADDRESS, undefined, inputs);
  assert.deepEqual(held(reopened), held(fromFiles));
  await reopened.close?.();
  await fromFiles.close?.();
});

test("a store a step's retry wrote to holds every file of the step, those an earlier try left in the pod among them", async () => {
  const { files, kept } = await enteredTwice(undefined);
  const fromFiles = await keptStore(files, ADDRESS, undefined, inputs);
  assert.deepEqual(held(kept), held(fromFiles));
  await kept.close?.();
  await fromFiles.close?.();
});

test("a store kept after a step whose files landed in part is made again at the next open", async () => {
  const { files, kept, beside } = await enteredTwice(
    join(folder, "partly-written-once.db"),
    false,
  );
  await kept.close?.();

  const reopened = await keptStore(files, ADDRESS, beside, inputs);
  const fromFiles = await keptStore(files, ADDRESS, undefined, inputs);
  assert.deepEqual(held(reopened), held(fromFiles));
  await reopened.close?.();
  await fromFiles.close?.();
});

test("a step whose savepoint SQLite took back with the whole transaction throws the step's own error, and its store is made again at the next open", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "savepoint-gone.db");
  const beside = { path, revision: () => Promise.resolve("one") };

  await (await keptStore(files, ADDRESS, beside, inputs)).close?.();
  const opened = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(opened.made, false);
  // On SQLITE_FULL, IOERR, NOMEM or BUSY SQLite may roll the whole transaction back itself, the step's savepoint with it.
  await assert.rejects(
    opened.step!(async () => {
      opened.index.store.load("records/never-kept.ttl", []);
      opened.index.store.db.exec("ROLLBACK");
      throw new Error("disk full");
    }),
    /disk full/,
  );
  await opened.close?.();

  const next = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(next.made, true);
  await next.close?.();
});

const FERNHILL = "fernhill-family-clinic-summary.xml";
const APPLE = "x-e2/apple_health_export";

/**
 * Priya's pod as a store is first kept beside it, and what arrives from outside after: the files a second import wrote,
 * copied in, the pod's own revision with them.
 */
async function arriving(where: "memory" | "folder" = "memory") {
  const writer = await priyasPod();
  await writer.imported(APPLE, "2025-03-29T18:45:04Z");
  const dir = mkdtempSync(join(folder, "pod-"));
  const pod =
    where === "memory"
      ? new MemoryFiles(ADDRESS)
      : new FolderFiles(dir, ADDRESS);
  await copied(writer.files, pod);
  const beside = {
    path: join(mkdtempSync(join(folder, "beside-")), "store.db"),
    revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
  };
  await (await keptStore(pod, ADDRESS, beside, inputs)).close?.();
  return {
    pod,
    dir,
    beside,
    writer,
    arrive: async () => {
      await writer.imported(FERNHILL, "2025-04-04T09:20:04Z");
      return copied(writer.files, pod);
    },
  };
}

test("entriesOf of a kept store takes a record by its reference or its name, and gives the entry as record gives it, none for what is no record", async () => {
  const { files, imported } = await priyasPod();
  await imported(APPLE, "2025-03-29T18:45:04Z");
  const kept = await keptStore(files, ADDRESS, undefined, inputs);
  const { reads } = kept;
  const members = reads
    .entries({ limit: 200, include: ["members"] })
    .items.flatMap((item) => item.members ?? []);
  const refs = members.flatMap((member) =>
    member.ref === undefined ? [] : [member.ref],
  );
  assert.ok(refs.length >= 3 && members.length >= 3);
  const [byRef, byName, another] = [
    refs[0] as string,
    members[1]?.record as string,
    members[2]?.record as string,
  ];
  // What `record` says of each: the entry, its reference, and the record's own name.
  const says = (asked: readonly string[]) =>
    asked.flatMap((record) => {
      const read = reads.record(record);
      return read?.entry == null
        ? []
        : [
            {
              record: read.id,
              entry: read.entry,
              ...(read.entryRef === undefined
                ? {}
                : { entryRef: read.entryRef }),
            },
          ];
    });
  for (const asked of [
    [byRef],
    [byName],
    [byRef, byName, another],
    [another, "urn:x:nowhere", byRef],
    ["urn:x:nowhere"],
    [],
  ]) {
    assert.deepEqual(reads.entriesOf(asked), says(asked), asked.join(" "));
  }
  const [named] = reads.entriesOf([byRef]);
  assert.equal(named?.record, reads.record(byRef)?.id, "named, not as asked");
  assert.notEqual(named?.record, byRef);
  assert.ok(named?.entryRef);
  await kept.close?.();
});

test("a file rewritten in place from outside, beside files that arrived, is not kept as it was: the store is made again, as a folder or not", async () => {
  for (const where of ["memory", "folder"] as const) {
    const { pod, dir, beside, arrive } = await arriving(where);
    let rewritten = "";
    for (const path of await pod.list("records/")) {
      const text = new TextDecoder().decode(await pod.read(path));
      if (text.includes("Aspirin")) rewritten = path;
    }
    assert.ok(rewritten !== "");
    const text = new TextDecoder().decode(await pod.read(rewritten));
    const other = new TextEncoder().encode(
      text.replaceAll("Aspirin", "Aspirib"),
    );
    await arrive();
    if (where === "folder") writeFileSync(join(dir, rewritten), other);
    else await pod.write(rewritten, other);
    const whole = await keptStore(pod, ADDRESS, undefined, inputs);
    const taken = await keptStore(pod, ADDRESS, beside, inputs);
    assert.ok(
      names(whole.reads.entries({ kind: "allergy" })).includes("Aspirib"),
      "the rewrite is in the pod",
    );
    assert.equal(taken.made, true, where);
    assert.deepEqual(everyRead(taken), everyRead(whole), where);
    await taken.close?.();
    await whole.close?.();
  }
});

test("a file taken away from outside beside files that arrived, makes the store again", async () => {
  const { pod, beside, arrive } = await arriving();
  // A file the store holds: the first listed after the arrival may be one that arrived, which the store never held.
  const gone = (await pod.list("records/"))[0] as string;
  await arrive();
  (pod as MemoryFiles).remove([gone]);
  const taken = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(taken.made, true);
  await taken.close?.();
});

test("a store kept at no revision (a session that did not close, a spoiled step, a failed take) is made again when files arrive from outside, never taken in", async () => {
  const left: Record<string, (kept: Kept) => Promise<void>> = {
    "a session that did not close": async (kept) => {
      kept.index.store.db.close();
    },
    "a step SQLite took back whole": async (kept) => {
      await assert.rejects(
        kept.step!(async () => {
          kept.index.store.load("records/never-kept.ttl", []);
          kept.index.store.db.exec("ROLLBACK");
          throw new Error("disk full");
        }),
        /disk full/,
      );
      await kept.close?.();
    },
    "a take that failed": async (kept) => {
      await assert.rejects(kept.written([{ path: "records/not-written.ttl" }]));
      await kept.close?.();
    },
  };
  for (const [what, leave] of Object.entries(left)) {
    const { pod, beside, arrive } = await arriving();
    const opened = await keptStore(pod, ADDRESS, beside, inputs);
    assert.equal(opened.made, false, what);
    await leave(opened);
    await arrive();
    const next = await keptStore(pod, ADDRESS, beside, inputs);
    assert.equal(next.made, true, what);
    const whole = await keptStore(pod, ADDRESS, undefined, inputs);
    assert.deepEqual(everyRead(next), everyRead(whole), what);
    await next.close?.();
    await whole.close?.();
  }
});

/** The matcher's inputs for a tables index of the given series, none of whose versions holds rows. */
async function tablesOf(series: readonly string[]) {
  const versions = series.map(
    (name, at) => `ni:///sha-256;${String(at).padStart(43, "A")}`,
  );
  const index = await parsed(
    series
      .map(
        (
          name,
          at,
        ) => `${PREFIXES}:${name} a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${versions[at]}> .
<${versions[at]}> a prov:Entity ; prov:specializationOf :${name} ; pav:version "1" .`,
      )
      .join("\n"),
    "references.ttl",
  );
  return {
    ...inputs,
    matcher: () =>
      Promise.resolve({
        tables: { index, rows: () => Promise.resolve(undefined) },
        ruleList: () => Promise.resolve(undefined),
      }),
  };
}

const tablePaths = (kept: Kept) =>
  kept.index.store.db
    .prepare("SELECT path FROM file WHERE path LIKE 'tables/%' ORDER BY path")
    .all()
    .map((row) => String(row["path"]));

test("a store that took files in holds the tables' index it holds as a store made whole does, one, whether the tables changed or not", async () => {
  for (const changed of [false, true]) {
    const writer = await priyasPod();
    await writer.imported(APPLE, "2025-03-29T18:45:04Z");
    const pod = new MemoryFiles(ADDRESS);
    await copied(writer.files, pod);
    const beside = {
      path: join(mkdtempSync(join(folder, "tables-")), "store.db"),
      revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
    };
    const first = await keptStore(
      pod,
      ADDRESS,
      beside,
      await tablesOf(["ingredients"]),
    );
    assert.equal(first.made, true);
    assert.equal(tablePaths(first).length, 1);
    await first.close?.();
    await writer.imported(FERNHILL, "2025-04-04T09:20:04Z");
    await copied(writer.files, pod);
    const now = await tablesOf(
      changed ? ["ingredients", "another"] : ["ingredients"],
    );
    const whole = await keptStore(pod, ADDRESS, undefined, now);
    const taken = await keptStore(pod, ADDRESS, beside, now);
    assert.deepEqual(
      tablePaths(taken),
      tablePaths(whole),
      `changed: ${changed}`,
    );
    assert.equal(taken.made, changed, `changed: ${changed}`);
    assert.deepEqual(everyRead(taken), everyRead(whole), `changed: ${changed}`);
    await taken.close?.();
    await whole.close?.();
  }
});

test("a store made again by another build does not take in the rows an earlier build found for the pod's codes, and one made by the same build does", async () => {
  const V1 = "ni:///sha-256;mfQf1uccDdLJ_urp_klfVjRogedk-P026HuAJ7vftqA";
  const index = await parsed(
    `${PREFIXES}:ingredients a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "1" .`,
    "references.ttl",
  );
  const { files, imported } = await priyasPod();
  await imported(APPLE, "2025-03-29T18:45:04Z");
  const path = join(mkdtempSync(join(folder, "rows-build-")), "store.db");
  const beside = { path, revision: () => Promise.resolve("one") };
  let asked = 0;
  const matching = (layout: Layout) => ({
    layout,
    matcher: () =>
      Promise.resolve({
        tables: {
          index,
          rows: () => Promise.reject(new Error("no version is read whole")),
          rowsAbout: () => {
            asked += 1;
            return Promise.resolve(
              parsed(
                `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
                 :row a owl:Axiom ; owl:annotatedSource <urn:code:1> .`,
                "rows.ttl",
              ),
            );
          },
        },
        ruleList: () => Promise.resolve(undefined),
      }),
  });
  const now = vocabulary.layout;
  const other = Layout.of(`${now.turtle}\n# another version\n`, now.placements);
  await (await keptStore(files, ADDRESS, beside, matching(now))).close?.();
  assert.ok(asked > 0);
  for (const [layout, asksAgain] of [
    [now, false],
    [other, true],
  ] as const) {
    asked = 0;
    for (const each of [path, `${path}-kept`]) rmSync(each, { force: true });
    const kept = await keptStore(files, ADDRESS, beside, matching(layout));
    assert.equal(kept.made, true);
    assert.equal(
      asked > 0,
      asksAgain,
      layout === now ? "the same build" : "another build",
    );
    await kept.close?.();
  }
});

test("a store kept by a build whose layout of the vocabulary differs is made again, not opened", async () => {
  const { files, imported } = await priyasPod();
  await imported(APPLE, "2025-03-29T18:45:04Z");
  const beside = {
    path: join(mkdtempSync(join(folder, "layout-")), "store.db"),
    revision: () => Promise.resolve("one"),
  };
  await (await keptStore(files, ADDRESS, beside, inputs)).close?.();
  const same = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(same.made, false);
  await same.close?.();
  const now = vocabulary.layout;
  const other = Layout.of(`${now.turtle}\n# another version\n`, now.placements);
  const changed = await keptStore(files, ADDRESS, beside, { layout: other });
  assert.equal(changed.made, true);
  await changed.close?.();
});
