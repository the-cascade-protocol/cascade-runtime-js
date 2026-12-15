import assert from "node:assert/strict";
import { test } from "node:test";
import { MemoryFiles } from "@cascade-runtime/runtime";
import { keptStore } from "../src/node.js";
import { copied, everyRead, matching } from "./kept-arrivals.js";
import { priyasPod } from "./priyas-pod.js";

// A blank node's id, where an answer carries one (a writer in `from`), is the same in a store filled import by import and
// in one made whole from the same files: it does not depend on the order the files were loaded in.

const ADDRESS = "https://pod.example/";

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
