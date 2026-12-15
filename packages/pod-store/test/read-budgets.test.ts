import assert from "node:assert/strict";
import { test } from "node:test";
import { Reads } from "../src/index.js";
import { EntryCalls } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { labsStore } from "./lab-results.js";
import { medicationsStore } from "./medications-store.js";
import { statementsRun } from "./statements-run.js";

// The budgets of the reads a screen makes on a pod of 2,197 entries, held on stores of that size: the fastest of five
// runs after two that warm the statements and the compiler. A loaded machine only slows a run, so the fastest is kept.
const fastest = (read: () => unknown): number => {
  read();
  read();
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    read();
    times.push(performance.now() - started);
  }
  return Math.min(...times);
};

test("a page of 50 medication entries with every include takes under 20 ms", async () => {
  const store = await medicationsStore(200);
  const calls = new EntryCalls(store.db);
  const took = fastest(
    () =>
      calls.entries({
        kind: "medication",
        limit: 50,
        include: ["lead", "members", "history", "from"],
      }).items,
  );
  assert.ok(took < 20, `${took.toFixed(1)} ms`);
});

test("500 lab result entries with value, unit and flag take under 40 ms", async () => {
  const store = await labsStore(2000);
  new ShortReferences(store.db).workOut(0);
  const calls = new EntryCalls(store.db);
  const took = fastest(
    () =>
      calls.entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag"],
        limit: 500,
      }).items,
  );
  assert.ok(took < 40, `${took.toFixed(1)} ms`);
});

test("review of 2,700 pairs of medications that share a code takes under 60 ms", async () => {
  const store = await medicationsStore(75, { sharing: true });
  const reads = new Reads(store.db);
  const items = reads.review();
  assert.ok(items.length >= 2700, `${items.length} items`);
  const took = fastest(() => reads.review());
  assert.ok(took < 60, `${took.toFixed(1)} ms for ${items.length} items`);
});

test("review runs as many queries for 300 pairs of medications as for 4,900", async () => {
  const queries = async (count: number) =>
    statementsRun(await medicationsStore(count, { sharing: true }), (db) =>
      new Reads(db).review(),
    );
  assert.equal(await queries(25), await queries(75));
});
