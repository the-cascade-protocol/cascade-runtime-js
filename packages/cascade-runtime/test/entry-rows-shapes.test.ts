import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { EntryRows } from "@cascade-runtime/pod-store/node";
import { storeBeside } from "../src/node/resolved.js";
import { openedAt } from "./perf-job.js";
import { type Shape, SHAPES } from "./store-shapes.js";
import { appsOrder } from "./store-work.js";

// A pod of each shape the store's work is counted on, through an app's order of calls and a refresh of twenty records
// more. The entry rows it leaves, written for many entries at once and not again for a record only given again, are
// those worked out one entry at a time.

for (const shape of Object.keys(SHAPES) as Shape[])
  test(`${SHAPES[shape]}: the entry rows a pod leaves are those worked out one entry at a time`, async () => {
    const folder = await mkdtemp(join(tmpdir(), "entry-rows-"));
    const at = join(folder, "pod");
    try {
      await appsOrder(
        async () => {
          const pod = await openedAt(at, false);
          return { pod, reads: () => pod.store };
        },
        shape,
        60,
        // The reads write nothing.
        async (step, work) =>
          step.startsWith("read ") ? (undefined as never) : work(),
      );
      const db = openDatabase(storeBeside(at));
      const kept = () =>
        [
          "SELECT * FROM entry ORDER BY iri",
          "SELECT * FROM entry_member ORDER BY record",
          "SELECT * FROM short_reference WHERE what = 'entry' ORDER BY id, kind",
        ].map((sql) => db.prepare(sql).all());
      try {
        const left = kept();
        assert.ok(left[0]!.length > 0);
        db.exec(
          "DELETE FROM entry; DELETE FROM short_reference WHERE what = 'entry'; UPDATE entry_member SET place = 0, directions_differ = 0, passed_over = 0",
        );
        const rows = new EntryRows(db);
        for (const { entry } of db
          .prepare("SELECT DISTINCT entry FROM entry_member")
          .all())
          rows.workOut([String(entry)]);
        assert.deepEqual(kept(), left);
      } finally {
        db.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
