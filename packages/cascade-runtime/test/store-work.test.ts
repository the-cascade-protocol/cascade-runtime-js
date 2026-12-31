import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openPod } from "cascade-runtime";
import { readsMissing } from "./store-reads.js";
import { readStatistics, statisticsDigest } from "./store-work-kept.js";
import { statementName } from "./store-work.js";
import { compare, readTable, tableOf, writeTable } from "./store-work-table.js";

// What the check of the store's work (store-work-run.ts) stands on. The check itself is a job of its own.

/** A table of one pod, of each statement's steps in one step of the order. */
const table = (counts: Record<string, number>) =>
  tableOf(
    ["pod"],
    Object.entries(counts).map(([statement, steps]) => ({
      step: "read review",
      statement,
      counts: [steps],
    })),
  );
const moved = (main: Record<string, number>, now: Record<string, number>) => {
  const { rises, falls } = compare(table(main), table(now));
  return {
    rises: rises.map(({ statement }) => statement),
    falls: falls.map(({ statement }) => statement),
  };
};

describe("The check of the store's work", () => {
  it("names the statements that cost more than twice main's count, and those that cost less than half", () => {
    const main = { a: 14_000, b: 30_000, c: 50_000 };
    const cases: [string, Record<string, number>, string[], string[]][] = [
      ["as on main", main, [], []],
      ["twice, no more", { ...main, a: 28_000 }, [], []],
      ["more than twice", { ...main, a: 28_001 }, ["a"], []],
      ["less than half", { ...main, b: 14_000 }, [], ["b"]],
      ["written again, as dear", { a: 14_000, b: 30_000, d: 60_000 }, [], []],
      ["written again, dearer", { a: 14_000, b: 30_000, d: 1e6 }, ["d"], []],
      [
        "written again as two",
        { a: 14_000, b: 30_000, d: 90_000, e: 80_000 },
        ["d"],
        [],
      ],
      ["gone", { a: 14_000, b: 30_000 }, [], ["c"]],
      ["a new one of few steps", { ...main, d: 3_000 }, [], []],
      ["a new one of many", { ...main, d: 9_000 }, ["d"], []],
    ];
    for (const [name, now, rises, falls] of cases)
      assert.deepEqual(moved(main, now), { rises, falls }, name);
  });

  it("reads back the table it writes", () => {
    const written = table({ a: 14_000, b: 30_000 });
    assert.deepEqual(readTable(writeTable(written)), written);
    assert.throws(() => readTable("step\tstatement\tpod\twhy\nx\ty\tmany\t"));
  });

  it("names a statement the same however many values it is given and however it is laid out", () => {
    const name = statementName("SELECT a FROM b WHERE c IN (?, ?)");
    assert.equal(statementName("SELECT a\n  FROM b WHERE c IN (?,?,?)"), name);
    assert.notEqual(statementName("SELECT a FROM b WHERE d IN (?, ?)"), name);
  });

  it("asks every read the store offers", async () => {
    const pod = await openPod();
    assert.deepEqual(readsMissing(pod.store), []);
    assert.deepEqual(readsMissing({ ...pod.store, another: () => 0 }), [
      "another",
    ]);
    await pod.close();
  });

  it("has a large pod's statistics of the schema, the measuring and the shapes as they are", async () => {
    assert.equal(
      readStatistics().digest,
      await statisticsDigest(),
      "take them again: npm run store-work -- statistics, then npm run store-work -- record",
    );
  });
});
