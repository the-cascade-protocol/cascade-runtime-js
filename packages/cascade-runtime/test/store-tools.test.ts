import assert from "node:assert/strict";
import { test } from "node:test";
import { type PodReads, TOOLS } from "cascade-runtime/tools";
import {
  STORE_TOOLS,
  type StoreCalls,
  toolsFor,
} from "cascade-runtime/tools/propose";

// The store's read tools pass what the model asks for to the store's calls, through the adapter the app API uses too.

const asked: unknown[] = [];
const STORE = {
  record: (id: string, options: object) => (
    asked.push(options),
    id === "urn:x:a"
      ? {
          id,
          current: { revision: "urn:x:r2" },
          revisions: [
            { id: "urn:x:r1", documents: ["urn:x:read"] },
            { id: "urn:x:r2", documents: ["urn:x:old"] },
          ],
          adapterGaps: [
            { document: "urn:x:old", gaps: null },
            {
              document: "urn:x:read",
              gaps: [{ kind: "urn:x#dose", at: "/0", value: "2", record: id }],
            },
          ],
        }
      : undefined
  ),
  counts: () => [{ kind: "allergy", records: 1, current: 1, entries: 1 }],
  review: () => [],
  leftOut: () => [],
  imports: (options: object) => (asked.push(options), { items: [] }),
  import: () => undefined,
  activity: (options: object) => (
    asked.push(options),
    {
      items: [
        {
          id: "urn:x:act",
          proposedByModel: true,
          proposedBy: { id: "urn:x:model", label: "Drafter", version: null },
        },
      ],
    }
  ),
  entries: (options: object) => (asked.push(options), { items: [] }),
  subjects: () => [],
} as unknown as StoreCalls;
const reads = (store: StoreCalls): PodReads =>
  ({
    pods: async () => ({ pods: [{ name: "p" }] }),
    store: async () => store,
  }) as unknown as PodReads;
const run = (name: string, input: object, store: StoreCalls = STORE) =>
  STORE_TOOLS.find((tool) => tool.name === name)!.run(reads(store), {
    pod: "p",
    ...input,
  });

test("the tools are the store's, and ask is none of them", () => {
  const names = toolsFor({ canAsk: false }).map(({ name }) => name);
  assert.deepEqual(
    names,
    TOOLS.map(({ name }) => name),
  );
  assert.ok(!names.includes("ask"));
  for (const { name } of STORE_TOOLS) assert.ok(names.includes(name));
});

test("get_record gives the revisions only when history is asked for, and says of a document kept before gaps were that they are not known", async () => {
  const record = {
    id: "urn:x:a",
    current: { revision: "urn:x:r2" },
    adapterGaps: "not known",
  };
  assert.deepEqual(await run("get_record", { record: "urn:x:a" }), record);
  const { revisions, ...rest } = (await run("get_record", {
    record: "urn:x:a",
    history: true,
  })) as { revisions: unknown[] };
  assert.deepEqual(rest, record);
  assert.equal(revisions.length, 2);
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
  const answered = (await run("list_activity", { limit: 3 })) as {
    items: { proposedBy: unknown }[];
  };
  assert.deepEqual(asked, [{ limit: 3 }]);
  assert.deepEqual(answered.items[0]?.proposedBy, {
    id: "urn:x:model",
    label: "Drafter",
    version: null,
  });
});

test("list_entries passes its filters, sort and order", async () => {
  asked.length = 0;
  await run("list_entries", {
    kind: "allergy",
    q: "pea",
    sort: "date",
    order: "desc",
  });
  assert.deepEqual(asked, [
    { kind: "allergy", q: "pea", sort: "date", order: "desc" },
  ]);
});

test("list_entries refuses a sort it does not take", async () => {
  await assert.rejects(run("list_entries", { sort: "size" }), /name, date/);
});

test("list_subjects answers no subject when no one is known", async () => {
  assert.deepEqual(await run("list_subjects", {}), { subjects: [] });
});

test("input the schema does not allow is refused", async () => {
  await assert.rejects(
    run("get_record", { record: "urn:x:a", history: "yes" }),
    /true or false/,
  );
});

test("list_entries tells a model of the family history kind, and whose it is", () => {
  const listed = STORE_TOOLS.find((tool) => tool.name === "list_entries")!;
  assert.match(listed.description, /relative's family history/);
  assert.match(
    JSON.stringify(listed.inputSchema),
    /specimen, family-history, encounter, practitioner\./,
  );
});

test("list_entries and get_entry tell a model, of every kind, that an entry with negative: true is none the person has", () => {
  for (const name of ["list_entries", "get_entry"]) {
    const { description } = STORE_TOOLS.find((tool) => tool.name === name)!;
    assert.match(
      description,
      /`negative: true` is one its source says no of, whatever its kind and its status \(.*\), so never state it as something the person has, takes or had done\./,
    );
  }
});

test("list_entries, get_entry and review tell a model to say what the records disagree on, and never which is right", () => {
  const told = (name: string) =>
    STORE_TOOLS.find((tool) => tool.name === name)!.description;
  for (const name of ["list_entries", "get_entry"])
    assert.match(
      told(name),
      /`disagreements`.*`do-not-take`.*`says-no`.*beside its status.*never say which record is right/,
    );
  assert.match(told("review"), /`do-not-take`.*`says-no`/);
});

test("list_entries gives at most twenty visits not sent, each with its number of records, and says how many more", async () => {
  const visitsNotSent = Array.from({ length: 23 }, (_, at) => ({
    record: `urn:x:visit${at}`,
    records: [{ record: "urn:x:a" }, { record: "urn:x:b" }],
    earliest: "2026-01-01",
    latest: "2026-02-01",
  }));
  const answered = (await run("list_entries", { kind: "encounter" }, {
    entries: () => ({ items: [], visitsNotSent }),
  } as unknown as StoreCalls)) as {
    visitsNotSent: unknown[];
    moreVisitsNotSent?: number;
  };
  assert.equal(answered.visitsNotSent.length, 20);
  assert.deepEqual(answered.visitsNotSent[0], {
    record: "urn:x:visit0",
    records: 2,
    earliest: "2026-01-01",
    latest: "2026-02-01",
  });
  assert.equal(answered.moreVisitsNotSent, 3);
});
