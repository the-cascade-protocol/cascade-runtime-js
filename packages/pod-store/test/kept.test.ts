import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { keptStore } from "../src/node.js";
import { priyasPod } from "./priyas-pod.js";

// A store kept in a file beside a pod between sessions: opened as it is while the pod is at the revision it was kept at,
// made again from the pod's files when the pod changed without it.

const ADDRESS = "https://pod.example/";
const folder = mkdtempSync(join(tmpdir(), "kept-store-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const names = (page: { entries: readonly { name: string | null }[] }) =>
  page.entries.map(({ name }) => name);

test("a store kept at the pod's revision opens as it was kept, and one kept at another is made again", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const path = join(folder, "store.db");
  let revision = "one";
  const beside = { path, revision: () => Promise.resolve(revision) };

  const first = await keptStore(files, ADDRESS, beside);
  assert.equal(first.made, true);
  const listed = names(first.reads.entries({ kind: "allergy" }));
  assert.ok(listed.length > 0);
  await first.close?.();

  const again = await keptStore(files, ADDRESS, beside);
  assert.equal(again.made, false);
  assert.deepEqual(names(again.reads.entries({ kind: "allergy" })), listed);
  await again.close?.();

  revision = "two";
  const changed = await keptStore(files, ADDRESS, beside);
  assert.equal(changed.made, true);
  assert.deepEqual(names(changed.reads.entries({ kind: "allergy" })), listed);
  await changed.close?.();
});
