import assert from "node:assert/strict";
import { test } from "node:test";
import { keptOn } from "../src/kept.js";
import { PodStore } from "../src/index.js";
import { derivedSql, keptStore, layoutSql, newPodStore } from "../src/node.js";
import { openWasmDatabase, sqlite } from "../src/wasm-database.js";
import { type StoreImages, wasmShelf } from "../src/wasm-shelf.js";
import { PREFIXES } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { priyasPod } from "./priyas-pod.js";

// The store a browser keeps, over SQLite's WebAssembly build, run here on that build's Node module: it answers what the
// store on the native binding answers, and kept as its database file it opens again as it was kept.

const ADDRESS = "https://pod.example/";
const SQL = { layout: layoutSql(), derived: derivedSql(), build: "test" };
const { layout } = vocabulary;

/** Images kept in a map, as a browser keeps them in IndexedDB. */
function inMemory(): StoreImages & { readonly held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    read: async (place) => held.get(place),
    write: async (place, image) => void held.set(place, image),
    remove: async (place) => void held.delete(place),
  };
}

test("on SQLite's WebAssembly build the store answers the calls as it does on the native binding", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
  const native = await keptStore(files, ADDRESS, undefined, { layout });
  const wasm = await keptOn(
    wasmShelf(await sqlite(), SQL, inMemory()),
    SQL,
    files,
    ADDRESS,
    undefined,
    { layout },
  );
  for (const kind of ["allergy", "medication", "condition", "lab-result"])
    assert.deepEqual(
      wasm.reads.entries({ kind, limit: 500 }),
      native.reads.entries({ kind, limit: 500 }),
      kind,
    );
  const [first] = native.reads.entries({ kind: "allergy" }).items;
  assert.ok(first !== undefined);
  assert.deepEqual(
    wasm.reads.entry(first.ref!),
    native.reads.entry(first.ref!),
  );
  assert.deepEqual(wasm.reads.counts(), native.reads.counts());
  assert.deepEqual(wasm.reads.review(), native.reads.review());
  assert.deepEqual(wasm.reads.subjects(), native.reads.subjects());
  await native.close?.();
  await wasm.close?.();
});

test("a store kept as its database file opens again as it was kept, and is made again at another revision", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const images = inMemory();
  const shelf = wasmShelf(await sqlite(), SQL, images);
  let revision = "one";
  const beside = { path: "priya", revision: () => Promise.resolve(revision) };

  const first = await keptOn(shelf, SQL, files, ADDRESS, beside, { layout });
  assert.equal(first.made, true);
  const listed = first.reads.entries({ kind: "allergy" });
  assert.ok(listed.items.length > 0);
  await first.close?.();
  assert.ok(images.held.has("priya"));

  const again = await keptOn(shelf, SQL, files, ADDRESS, beside, { layout });
  assert.equal(again.made, false);
  assert.deepEqual(again.reads.entries({ kind: "allergy" }), listed);
  await again.close?.();

  revision = "two";
  const changed = await keptOn(shelf, SQL, files, ADDRESS, beside, { layout });
  assert.equal(changed.made, true);
  assert.deepEqual(changed.reads.entries({ kind: "allergy" }), listed);
  await changed.close?.();
});

test("a store made in memory takes in the tables' rows and is kept at once, and kept again at the pod's revision after a step", async () => {
  const { files, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  const images = inMemory();
  const shelf = wasmShelf(await sqlite(), SQL, images);
  let revision = "one";
  const beside = { path: "priya", revision: () => Promise.resolve(revision) };
  const VERSION = "ni:///sha-256;mfQf1uccDdLJ_urp_klfVjRogedk-P026HuAJ7vftqA";
  const ASPIRIN = "https://ns.cascadeprotocol.org/codes/rxnorm/1191";
  const tables = {
    index: await parsed(
      `${PREFIXES}:names a cascade:ReferenceSeries ; cascade:tableKind cascade:CodeNames ; cascade:defaultTableVersion <${VERSION}> .
       <${VERSION}> a prov:Entity ; prov:specializationOf :names ; pav:version "1" .`,
      "references.ttl",
    ),
    rows: () =>
      parsed(
        `@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
         <${ASPIRIN}> skos:prefLabel "Aspirin, as the table names it" .`,
        "rows.ttl",
      ),
  };
  const named = [
    { code: ASPIRIN, label: "Aspirin, as the table names it", origin: VERSION },
  ];

  const made = await keptOn(shelf, SQL, files, ADDRESS, beside, {
    matcher: async () => ({ tables, ruleList: async () => undefined }),
    layout,
  });
  assert.equal(made.made, true);
  assert.deepEqual(made.reads.codeNames([ASPIRIN]), named);
  const opened = await keptOn(shelf, SQL, files, ADDRESS, beside, { layout });
  assert.equal(opened.made, false, "kept as it was made, before any close");
  assert.deepEqual(opened.reads.codeNames([ASPIRIN]), named);
  await opened.close?.();

  revision = "two";
  await made.keep?.();
  const after = await keptOn(shelf, SQL, files, ADDRESS, beside, { layout });
  assert.equal(after.made, false, "kept again at the revision after the step");
  await after.close?.();
  await made.close?.();
});

test("work nested in a transaction is kept with it, or undone with it when it throws", async () => {
  const db = openWasmDatabase(await sqlite());
  db.exec("CREATE TABLE t (n INTEGER)");
  const insert = db.prepare("INSERT INTO t (n) VALUES (?)");
  db.transaction(() => {
    insert.run(1);
    db.transaction(() => insert.run(2));
    assert.throws(() =>
      db.transaction(() => {
        insert.run(3);
        throw new Error("undone");
      }),
    );
  });
  assert.deepEqual(db.prepare("SELECT n FROM t ORDER BY n").all(), [
    { n: 1 },
    { n: 2 },
  ]);
  assert.equal(insert.run(4).changes, 1);
  assert.deepEqual(db.prepare("SELECT n FROM t ORDER BY n").columns(), ["n"]);
  db.close();
});

test("a transaction whose commit fails is taken back, and the next one, nested work and all, runs as the first did", async () => {
  const db = openWasmDatabase(await sqlite());
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("CREATE TABLE parent (id INTEGER PRIMARY KEY)");
  db.exec(
    "CREATE TABLE child (parent INTEGER REFERENCES parent DEFERRABLE INITIALLY DEFERRED)",
  );
  assert.throws(() =>
    db.transaction(() => db.prepare("INSERT INTO child VALUES (7)").run()),
  );
  db.transaction(() => {
    db.prepare("INSERT INTO parent VALUES (1)").run();
    db.transaction(() => db.prepare("INSERT INTO child VALUES (1)").run());
  });
  assert.deepEqual(db.prepare("SELECT parent FROM child").all(), [
    { parent: 1 },
  ]);
  db.close();
});

for (const [name, made] of [
  ["the native binding", () => Promise.resolve(newPodStore())],
  [
    "SQLite's WebAssembly build",
    async () => PodStore.made(openWasmDatabase(await sqlite()), layoutSql()),
  ],
] as const)
  test(`on ${name}, a step's transactions nest in it, and a step that throws undoes all it wrote, leaving the next transaction clean`, async () => {
    const store = await made();
    const files = () =>
      store.db
        .prepare("SELECT path FROM file ORDER BY path")
        .all()
        .map((row) => row["path"]);
    await assert.rejects(
      store.step(async () => {
        store.load("a.ttl", []);
        store.transaction(() => store.load("b.ttl", []));
        assert.throws(() =>
          store.transaction(() => {
            store.load("c.ttl", []);
            throw new Error("inner");
          }),
        );
        // The inner transaction that threw took back its own file alone.
        assert.deepEqual(files(), ["a.ttl", "b.ttl"]);
        throw new Error("step");
      }),
      /step/,
    );
    assert.deepEqual(files(), []);
    store.transaction(() => store.load("d.ttl", []));
    await store.step(async () => {
      store.load("e.ttl", []);
      store.transaction(() => store.load("f.ttl", []));
    });
    assert.deepEqual(files(), ["d.ttl", "e.ttl", "f.ttl"]);
    store.db.close();
  });

// On SQLITE_FULL, IOERR, NOMEM or BUSY SQLite may roll the whole transaction back itself, the savepoints in it with it.
for (const [name, made] of [
  ["the native binding", () => Promise.resolve(newPodStore())],
  [
    "SQLite's WebAssembly build",
    async () => PodStore.made(openWasmDatabase(await sqlite()), layoutSql()),
  ],
] as const) {
  test(`on ${name}, a step whose transaction SQLite took back whole throws the transaction's own error, and its store is not kept`, async () => {
    const store = await made();
    await assert.rejects(
      store.step(async () => {
        store.transaction(() => {
          store.load("a.ttl", []);
          store.db.exec("ROLLBACK");
          throw new Error("disk full");
        });
      }),
      /disk full/,
    );
    assert.equal(store.spoiled, true);
    store.transaction(() => store.load("b.ttl", []));
    assert.equal(store.loads, 1);
    store.db.close();
  });

  test(`on ${name}, a step that goes on after SQLite took its savepoint back gives what it did, and its store is not kept`, async () => {
    const store = await made();
    const done = await store.step(async () => {
      store.load("a.ttl", []);
      store.db.exec("ROLLBACK");
      return "landed";
    });
    assert.equal(done, "landed");
    assert.equal(store.spoiled, true);
    store.transaction(() => store.load("b.ttl", []));
    assert.equal(store.loads, 1);
    store.db.close();
  });
}
