import assert from "node:assert/strict";
import { test } from "node:test";
import { type PodReads, TOOLS } from "cascade-runtime/tools";
import {
  STORE_TOOLS,
  type StoreReads,
  toolsFor,
} from "cascade-runtime/tools/propose";

// The store's read tools pass what the model asks for to the store's calls, and are offered only when switched on.

const asked: unknown[] = [];
const STORE: StoreReads = {
  record: (id, options) => (id === "urn:x:a" ? { id, options } : undefined),
  counts: () => [{ kind: "allergy", records: 1, current: 1, entries: 1 }],
  review: () => [],
  leftOut: () => [],
  imports: (options) => (asked.push(options), { items: [] }),
  import: () => undefined,
  activity: (options) => (asked.push(options), { items: [] }),
  subject: () => ({ id: "urn:x:ada", name: null, profiles: [] }),
};
const reads = (store?: StoreReads): PodReads =>
  ({
    pods: async () => ({ pods: [{ name: "p" }] }),
    store: async () => store,
  }) as unknown as PodReads;
const run = (name: string, input: object, store: StoreReads | null = STORE) =>
  STORE_TOOLS.find((tool) => tool.name === name)!.run(
    reads(store ?? undefined),
    {
      pod: "p",
      ...input,
    },
  );

test("the tools are the store's, and ask is none of them", () => {
  const names = toolsFor({ canAsk: false }).map(({ name }) => name);
  assert.deepEqual(
    names,
    TOOLS.map(({ name }) => name),
  );
  assert.ok(!names.includes("ask"));
  for (const { name } of STORE_TOOLS) assert.ok(names.includes(name));
});

test("get_record passes the record and whether history is asked for", async () => {
  assert.deepEqual(
    await run("get_record", { record: "urn:x:a", history: true }),
    {
      id: "urn:x:a",
      options: { history: true },
    },
  );
});

test("a record the pod does not hold is refused by name", async () => {
  await assert.rejects(
    run("get_record", { record: "urn:x:none" }),
    /urn:x:none/,
  );
});

test("list_imports passes only what is asked", async () => {
  asked.length = 0;
  await run("list_imports", { limit: 2 });
  assert.deepEqual(asked, [{ limit: 2 }]);
});

test("list_activity passes only what is asked", async () => {
  asked.length = 0;
  await run("list_activity", { limit: 3 });
  assert.deepEqual(asked, [{ limit: 3 }]);
});

test("a host that keeps no store refuses, and so does a store that lists no entries yet", async () => {
  await assert.rejects(run("counts", {}, null), /no store/);
  await assert.rejects(run("list_entries", { kind: "allergy" }), /entries/);
});

test("input the schema does not allow is refused", async () => {
  await assert.rejects(
    run("get_record", { record: "urn:x:a", history: "yes" }),
    /true or false/,
  );
});
