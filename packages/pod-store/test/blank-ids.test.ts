import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MemoryFiles, podRevision } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";
import { loadTableRows } from "../src/tables.js";
import { type Kept, keptStore, newPodStore } from "../src/node.js";
import { parsed, vocabulary } from "./fixtures.js";
import { copied, everyRead, matching } from "./kept-arrivals.js";
import { priyasPod } from "./priyas-pod.js";

// A blank node's id, where an answer carries one (a writer in `from`), is the same in a store filled import by import and
// in one made whole from the same files: it does not depend on the order the files were loaded in.

const ADDRESS = "https://pod.example/";
const folder = mkdtempSync(join(tmpdir(), "blank-ids-"));
after(() => rmSync(folder, { recursive: true, force: true }));

test("a store filled import by import answers every read, blank node ids included, as one made whole from the same files", async () => {
  const writer = await priyasPod();
  const pod = new MemoryFiles(ADDRESS);
  const inputs = await matching();
  const filled = await keptStore(pod, ADDRESS, undefined, inputs);
  for (const [folder, when] of [
    ["x-e2/apple_health_export", "2025-03-29T18:45:04Z"],
    ["kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z"],
    ["fernhill-family-clinic-summary.xml", "2025-04-04T09:20:04Z"],
  ] as const) {
    await writer.imported(folder, when);
    const landed = await copied(writer.files, pod);
    assert.ok(landed.length > 0);
    await filled.written(landed.map((path) => ({ path })));
  }
  const whole = await keptStore(pod, ADDRESS, undefined, inputs);
  const mine = everyRead(filled);
  assert.match(
    JSON.stringify(mine["entries"]),
    /"id":"_:/,
    "the answers carry a blank node's id",
  );
  assert.deepEqual(mine, everyRead(whole));
  await filled.close?.();
  await whole.close?.();
});

// What a blank node's id is, so that a store filled file by file, a store made whole and a store made again after a file
// was taken away or rewritten from outside all give the same ids, and no answer carries a file's path.

/** `_:` and a digest of the file's path, `.`, and the label. */
const BLANK_ID = /^_:[0-9a-f]{16}\.[^\s#/]+$/;

/** Every blank node the store keeps in `other`, with the path of the file it came from, in an order of its own. */
function blanks(kept: Kept) {
  return kept.index.store.db
    .prepare(
      `SELECT file.path AS path, other.subject AS subject, other.object AS object
         FROM other JOIN file ON file.id = other.file
        WHERE other.subject LIKE '_:%' OR other.object LIKE '_:%'
        ORDER BY file.path, other.subject, other.predicate, other.object`,
    )
    .all();
}

test("an answer carries no file's path, and a blank node's id is a short digest and its label", async () => {
  const writer = await priyasPod();
  const pod = new MemoryFiles(ADDRESS);
  const inputs = await matching();
  await writer.imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const landed = await copied(writer.files, pod);
  assert.ok(landed.length > 0);
  const store = await keptStore(pod, ADDRESS, undefined, inputs);
  const answered = JSON.stringify(everyRead(store));
  const ids = [...answered.matchAll(/"id":"(_:[^"]*)"/g)].map(
    (found) => found[1] as string,
  );
  assert.ok(ids.length > 0, "the answers carry a blank node's id");
  for (const id of ids) assert.match(id, BLANK_ID);
  for (const path of landed)
    for (const shape of [path, encodeURIComponent(path)])
      assert.ok(!answered.includes(shape), `an answer carries ${shape}`);
  for (const row of blanks(store)) {
    for (const cell of [row["subject"], row["object"]] as string[])
      if (cell.startsWith("_:")) assert.match(cell, BLANK_ID);
  }
  await store.close?.();
});

/** Two files that each name a blank node `b0`. */
async function twoFiles() {
  const turtle = (value: string) =>
    `@prefix ex: <https://e.example/> .\n_:b0 ex:value "${value}" .\n_:b0 ex:next _:b1 .\n_:b1 ex:value "${value} again" .\n`;
  return [
    ["records/a.ttl", await parsed(turtle("one"), "a.ttl")],
    ["records/b.ttl", await parsed(turtle("two"), "b.ttl")],
  ] as const;
}

const cells = (store: PodStore) =>
  store.db
    .prepare(
      `SELECT file.path AS path, other.subject AS subject, other.predicate AS predicate, other.object AS object
         FROM other JOIN file ON file.id = other.file ORDER BY 1, 2, 3, 4`,
    )
    .all();

test("the same label in two files is two blank nodes, and each is the same whichever file is loaded first", async () => {
  const [one, other] = await twoFiles();
  const forward = newPodStore();
  forward.load(...one);
  forward.load(...other);
  const backward = newPodStore();
  backward.load(...other);
  backward.load(...one);
  const together = newPodStore();
  together.loadAll([one, other]);
  const mine = cells(forward);
  assert.deepEqual(cells(backward), mine);
  assert.deepEqual(cells(together), mine);
  const subjects = mine.map((row) => String(row["subject"]));
  assert.equal(new Set(subjects).size, 4, "b0 and b1 of each file are apart");
  for (const subject of subjects) assert.match(subject, BLANK_ID);
  for (const store of [forward, backward, together]) store.db.close();
});

test("a reference table's rows keep their blank nodes apart from each other's and from a pod file's, whichever table is loaded first", async () => {
  const [one] = await twoFiles();
  const rows = (name: string) =>
    parsed(
      `@prefix ex: <https://e.example/> .\n_:b0 ex:value "${name}" .\n`,
      "rows.ttl",
    );
  const [first, second] = ["https://v.example/one", "https://v.example/two"];
  const ids = (store: PodStore) =>
    store.db
      .prepare(
        "SELECT origin, subject FROM reference_row ORDER BY origin, subject",
      )
      .all();
  const forward = newPodStore();
  loadTableRows(forward.db, first as string, await rows("a"));
  loadTableRows(forward.db, second as string, await rows("b"));
  const backward = newPodStore();
  loadTableRows(backward.db, second as string, await rows("b"));
  loadTableRows(backward.db, first as string, await rows("a"));
  assert.deepEqual(ids(backward), ids(forward));
  const subjects = ids(forward).map((row) => String(row["subject"]));
  assert.equal(new Set(subjects).size, 2);
  for (const subject of subjects) assert.match(subject, BLANK_ID);
  // A pod file at a path that is the table's own name does not meet the table's blank node.
  forward.load(String(ids(forward)[0]?.["origin"]), one[1]);
  const filed = cells(forward).map((row) => String(row["subject"]));
  for (const subject of filed) assert.ok(!subjects.includes(subject));
  // A table loaded again in place of its rows gives the ids it gave.
  loadTableRows(forward.db, first as string, await rows("a"));
  assert.deepEqual(ids(forward), ids(backward));
  forward.db.close();
  backward.db.close();
});

/** A pod with one import in it, a store kept beside it, and what the pod does as files arrive, go and change. */
async function keptPod() {
  const writer = await priyasPod();
  await writer.imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await writer.imported(
    "fernhill-family-clinic-summary.xml",
    "2025-04-04T09:20:04Z",
  );
  const pod = new MemoryFiles(ADDRESS);
  await copied(writer.files, pod);
  const dir = mkdtempSync(join(folder, "beside-"));
  const beside = {
    path: join(dir, "store.db"),
    revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
  };
  const inputs = await matching();
  const first = await keptStore(pod, ADDRESS, beside, inputs);
  const before = blanks(first);
  await first.close?.();
  /** A third import arrives, so that the store kept beside the pod is no longer at its files. */
  const arrive = async () => {
    await writer.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
    return copied(writer.files, pod);
  };
  return { pod, beside, inputs, before, arrive };
}

test("a file taken away from outside drops exactly its blank nodes, and the store made again is the one made whole", async () => {
  const { pod, beside, inputs, before } = await keptPod();
  const paths = [...new Set(before.map((row) => String(row["path"])))];
  assert.ok(paths.length >= 2, "blank nodes in more than one file");
  const gone = paths[0] as string;
  pod.remove([gone]);
  const taken = await keptStore(pod, ADDRESS, beside, inputs);
  const whole = await keptStore(pod, ADDRESS, undefined, inputs);
  assert.equal(taken.made, true);
  assert.deepEqual(
    blanks(taken),
    before.filter((row) => row["path"] !== gone),
  );
  assert.deepEqual(blanks(taken), blanks(whole));
  assert.deepEqual(everyRead(taken), everyRead(whole));
  await taken.close?.();
  await whole.close?.();
});

test("a file rewritten from outside changes only its own blank nodes, and the store made again is the one made whole", async () => {
  const { pod, beside, inputs, before, arrive } = await keptPod();
  const rewritten = before
    .map((row) => String(row["path"]))
    .find((path) => path.endsWith(".ttl")) as string;
  assert.ok(rewritten !== undefined);
  const text = new TextDecoder().decode(await pod.read(rewritten));
  await arrive();
  await pod.write(rewritten, new TextEncoder().encode(`${text}\n# edited\n`));
  const taken = await keptStore(pod, ADDRESS, beside, inputs);
  const whole = await keptStore(pod, ADDRESS, undefined, inputs);
  assert.equal(taken.made, true);
  assert.deepEqual(blanks(taken), blanks(whole));
  const held = new Set(before.map((row) => row["path"]));
  held.delete(rewritten);
  assert.deepEqual(
    blanks(taken).filter((row) => held.has(row["path"])),
    before.filter((row) => held.has(row["path"])),
  );
  assert.deepEqual(everyRead(taken), everyRead(whole));
  await taken.close?.();
  await whole.close?.();
});
