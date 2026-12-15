import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Reads, type PodStore } from "../src/index.js";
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

let labs: PodStore;
let sharing: PodStore;
before(async () => {
  labs = await labsStore(2000);
  new ShortReferences(labs.db).workOut(0);
  sharing = await medicationsStore(75, { sharing: true });
});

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
  const calls = new EntryCalls(labs.db);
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
  const reads = new Reads(sharing.db);
  const items = reads.review();
  assert.ok(items.length >= 2700, `${items.length} items`);
  const took = fastest(() => reads.review());
  assert.ok(took < 60, `${took.toFixed(1)} ms for ${items.length} items`);
});

test("review runs as many queries for 300 pairs of medications as for 2,775", async () => {
  const review = (store: PodStore) =>
    statementsRun(store, (db) => new Reads(db).review());
  assert.equal(
    review(await medicationsStore(25, { sharing: true })),
    review(sharing),
  );
});

test("500 lab result entries with value, unit and flag run as many queries as one", () => {
  const queries = (limit: number) =>
    statementsRun(labs, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag"],
        limit,
      }),
    );
  assert.equal(queries(1), queries(500));
});
