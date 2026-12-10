import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { keptStore } from "../src/node.js";
import { vocabulary } from "./fixtures.js";
import { priyasPod } from "./priyas-pod.js";

// A store kept in a file beside a pod between sessions: opened as it is while the pod is at the revision it was kept at,
// made again from the pod's files when the pod changed without it.

const ADDRESS = "https://pod.example/";
const folder = mkdtempSync(join(tmpdir(), "kept-store-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const inputs = { layout: vocabulary.layout };

const names = (page: { items: readonly { name: string | null }[] }) =>
  page.items.map(({ name }) => name);

test("a store kept at the pod's revision opens as it was kept, and one kept at another is made again", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "store.db");
  let revision = "one";
  const beside = { path, revision: () => Promise.resolve(revision) };

  const first = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(first.made, true);
  const listed = names(first.reads.entries({ kind: "allergy" }));
  assert.ok(listed.length > 0);
  await first.close?.();

  const again = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(again.made, false);
  assert.deepEqual(names(again.reads.entries({ kind: "allergy" })), listed);
  await again.close?.();

  revision = "two";
  const changed = await keptStore(files, ADDRESS, beside, inputs);
  assert.equal(changed.made, true);
  assert.deepEqual(names(changed.reads.entries({ kind: "allergy" })), listed);
  await changed.close?.();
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
