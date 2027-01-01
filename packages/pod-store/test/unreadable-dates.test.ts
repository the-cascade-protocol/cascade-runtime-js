import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

/** How long one case may take: each takes a few hundredths of a second. */
const LIMIT = 20_000;

test("C6: an entry has its members in order, and a pod opens, whichever date of a record is no date", async () => {
  // In a worker, since a loop that never ends would keep a time limit of this thread from being looked at.
  const worker = new Worker(new URL("unreadable-dates.js", import.meta.url));
  let running = "the first";
  let cases = 0;
  try {
    await new Promise<void>((ended, failed) => {
      const late = () => {
        failed(new Error(`does not end: ${running}`));
      };
      let limit = setTimeout(late, LIMIT);
      worker.on("error", failed);
      worker.on("exit", () => {
        clearTimeout(limit);
        ended();
      });
      worker.on("message", (name: string) => {
        running = name;
        if (name !== "") cases += 1;
        clearTimeout(limit);
        limit = setTimeout(late, LIMIT);
      });
    });
  } finally {
    await worker.terminate();
  }
  assert.equal(running, "", "every case ran");
  assert.ok(cases > 0);
});
