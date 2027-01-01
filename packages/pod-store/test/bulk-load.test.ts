import assert from "node:assert/strict";
import { test } from "node:test";
import type { Database, Triple } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { inserter } from "../src/batch.js";
import { PodStore } from "../src/index.js";
import { derivedSql, layoutSql, newPodStore, PodIndex } from "../src/node.js";
import { openWasmDatabase, sqlite } from "../src/wasm-database.js";
import { PREFIXES } from "./derived.js";
import {
  ADDRESS,
  fixtureFiles,
  fixtureNames,
  parsed,
  vocabulary,
} from "./fixtures.js";
import { priyasPod } from "./priyas-pod.js";
import { counting } from "./statements-run.js";

// A load of many files writes its rows in bulk. What it leaves is what the same files leave loaded one by one.

type File = readonly [path: string, triples: readonly Triple[]];

const unread = { read: () => Promise.resolve(undefined) };

/** Every row of every table, a table's in one order, and the indexes the store has. */
function held(store: PodStore): Record<string, unknown> {
  const tables = store.db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row["name"]));
  return {
    indexes: store.db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
      )
      .all(),
    ...Object.fromEntries(
      tables.map((name) => [
        name,
        store.db
          .prepare(`SELECT * FROM ${name}`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    ),
  };
}

const onNode = () => newPodStore();
const onWasm = async () => {
  const store = PodStore.made(openWasmDatabase(await sqlite()), layoutSql());
  store.db.exec(derivedSql());
  return store;
};

/** Holds that the files loaded at once, and as a second load into a store of the first half, leave what one by one they do. */
function assertSame(
  what: string,
  files: readonly File[],
  made: () => PodStore,
): void {
  const single = made();
  for (const [path, triples] of files) single.load(path, triples);
  const wanted = held(single);
  single.db.close();
  for (const [how, first] of [
    ["at once", 0],
    ["into a store that holds half", files.length >> 1],
  ] as const) {
    const store = made();
    if (first > 0) store.loadAll(files.slice(0, first));
    store.loadAll(files.slice(first), { reindexing: true });
    assert.deepEqual(held(store), wanted, `${what}, ${how}`);
    store.db.close();
  }
}

/**
 * Files `n` of each of the ways one file bears on another's rows: a record and its version said again, and said
 * otherwise; a class given later; a document and an agent described before, and after, what names them; a value that fits
 * no column; a state given again; a record twice in its file.
 */
const crossing = async (n: number): Promise<File[]> => {
  const files = [
    `:who${n} rdfs:label "Named later ${n}" ; :says "x" . :doc${n} prov:wasAttributedTo :who${n} ; cascade:serverBaseUrl "https://a.example" .`,
    `:r${n} a cascade:ProblemOrDiagnosis ; cascade:sourceRecordId "${n}" ; cascade:serverBaseUrl "https://a.example" .
     :v${n} prov:specializationOf :r${n} ; cascade:patient :p ; cascade:conditionName "one", "two" .
     :r${n} a cascade:ProblemOrDiagnosis ; cascade:sourceRecordId "${n}" .`,
    `:s${n} a cascade:Revision ; cascade:revisionOf :r${n} ; cascade:version :v${n} ; prov:wasDerivedFrom :doc${n}, :later${n} ;
       prov:generatedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy :act${n} .`,
    `:r${n} a cascade:AllergyOrIntolerance ; cascade:sourceRecordId "${n}" ; cascade:serverBaseUrl "https://a.example", "https://b.example" .`,
    `:r${n} a cascade:Vaccination ; cascade:sourceRecordId "another" .
     :v${n} prov:specializationOf :r${n} ; cascade:patient :someone-else .`,
    `:later${n} pav:retrievedOn "2026-12-01T00:00:00Z"^^xsd:dateTime ; cascade:receivedOn "2026-12-02" ; prov:wasAttributedTo :server${n} .`,
    `:later${n} cascade:repeatsState :s${n} . :doc${n} cascade:repeatsState :s${n} .`,
    `:act${n} prov:qualifiedAssociation [ prov:agent :who${n} ] ; prov:used :later${n} . :server${n} rdfs:label "Server"@en .`,
    `:act${n} prov:qualifiedAssociation [ prov:agent :who${n} ] ; prov:used :later${n}, :doc${n} .`,
  ];
  return Promise.all(
    files.map(async (turtle, at): Promise<File> => {
      const path = `${at}/${n}.ttl`;
      return [
        path,
        await parsed(
          `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n${PREFIXES}${turtle}`,
          path,
        ),
      ];
    }),
  );
};

test("files loaded in bulk leave, table for table, what they leave loaded one by one: every fixture, and a kit's imports, one repeated", async () => {
  // All in one store: what one fixture says of a name another uses is one more way files bear on each other.
  const fixtures: File[] = [];
  for (const name of await fixtureNames(vocabulary.files))
    for (const [path, triples] of await fixtureFiles(vocabulary.files, name))
      fixtures.push([`${name}/${path}`, triples]);
  assertSame("the fixtures", fixtures, onNode);

  const { index, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
  await imported("kestrel-harbor-health-summary-3.xml", "2025-06-03T09:20:04Z");
  const byPath = new Map<string, Triple[]>();
  for (const [path, triple] of index.store.statements()) {
    const triples = byPath.get(path);
    if (triples === undefined) byPath.set(path, [triple]);
    else triples.push(triple);
  }
  const kit = [...byPath].sort(([a], [b]) => (a < b ? -1 : 1));
  assert.ok(kit.length > 50, `${kit.length} files`);
  assertSame("the kit", kit, onNode);
});

for (const [host, make] of [
  ["the native binding", () => Promise.resolve(onNode)],
  [
    "SQLite's WebAssembly build",
    async () => {
      await sqlite();
      const ready = await Promise.all(Array.from({ length: 6 }, onWasm));
      return () => ready.pop() as PodStore;
    },
  ],
] as const)
  test(`on ${host}, files that say again, otherwise or later what others of the load say leave what they do one by one, whatever their order`, async () => {
    const files = (
      await Promise.all(Array.from({ length: 40 }, (_, n) => crossing(n)))
    ).flat();
    const byKind = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
    const made = await make();
    assertSame("in the order of their kinds", byKind, made);
    assertSame("the other way round", byKind.reverse(), made);
  });

test("files loaded in bulk run fewer statements than there are records, into an empty store and a full one", async () => {
  const { db, runs } = counting(openDatabase(":memory:"));
  const store = PodStore.made(db, layoutSql());
  const RECORDS = 400;
  for (const [what, from] of [
    ["an empty store", 0],
    ["a full one", RECORDS],
  ] as const) {
    const files = await Promise.all(
      Array.from({ length: RECORDS }, (_, n) => crossing(from + n)),
    );
    runs();
    store.loadAll(files.flat());
    const ran = runs();
    assert.ok(ran < RECORDS, `${ran} statements into ${what}`);
  }
  db.close();
});

test("a take of as many files as the store holds leaves every index, and `other` measured by each", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  const before = held(store)["indexes"];
  const files = await Promise.all(
    Array.from({ length: 40 }, (_, n) => crossing(n)),
  );
  await index.take(files.flat().map(([path, triples]) => ({ path, triples })));
  assert.deepEqual(held(store)["indexes"], before);
  assert.deepEqual(
    store.db
      .prepare("SELECT idx FROM sqlite_stat1 WHERE tbl = 'other' ORDER BY idx")
      .all()
      .map((row) => row["idx"]),
    ["other", "other_subject", "other_value"],
  );
  store.db.close();
});

/** A database that tells `seen` each statement it is given to prepare or run. */
function watched(seen: (sql: string) => void): Database {
  const db = openDatabase(":memory:");
  return {
    ...db,
    exec: (sql) => (seen(sql), db.exec(sql)),
    prepare: (sql) => (seen(sql), db.prepare(sql)),
  };
}

/** `n` files of one record each, numbered from `from`, as a take is given them. */
const records = (from: number, n: number) =>
  Promise.all(
    Array.from({ length: n }, async (_, at) => {
      const path = `records/${from + at}.ttl`;
      return {
        path,
        triples: await parsed(
          `${PREFIXES}:r${from + at} a cascade:ProblemOrDiagnosis .`,
          path,
        ),
      };
    }),
  );

test("a small take that brings the store to twice what was last measured rebuilds no index", async () => {
  let dropped = 0;
  const store = PodStore.made(
    watched((sql) => {
      if (sql.startsWith("DROP INDEX")) dropped++;
    }),
    layoutSql(),
  );
  store.db.exec(derivedSql());
  store.loadAll(
    (await records(0, 40)).map(({ path, triples }) => [path, triples]),
  );
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take(await records(40, 30));
  await index.take(await records(70, 10));
  assert.equal(dropped, 0);
  store.db.close();
});

test("loads of many sizes keep only a few statements a table", () => {
  const prepared: string[] = [];
  const db = watched((sql) => {
    if (sql.startsWith("INSERT")) prepared.push(sql);
  });
  db.exec("CREATE TABLE t (n INTEGER, m INTEGER)");
  const insert = inserter(db, "INSERT INTO t (n, m) VALUES", 2);
  let next = 0;
  for (let size = 1; size <= 600; size++)
    assert.equal(
      insert(Array.from({ length: size }, () => [next++, size])),
      size,
    );
  // One for a full batch of 500, and one for each power of two below it.
  assert.ok(prepared.length <= 10, `${prepared.length} statements`);
  assert.deepEqual(
    { ...db.prepare("SELECT COUNT(DISTINCT n) AS n FROM t").get() },
    { n: next },
  );
  db.close();
});

test("a load that gives many rows held already another class prepares that change once", async () => {
  let updates = 0;
  const store = PodStore.made(
    watched((sql) => {
      if (sql.startsWith("UPDATE")) updates++;
    }),
    layoutSql(),
  );
  const all = await Promise.all(
    Array.from({ length: 10 }, (_, n) => crossing(n)),
  );
  store.loadAll(all.map((files) => files[1] as File));
  updates = 0;
  store.loadAll(all.map((files) => files[3] as File));
  assert.equal(updates, 1);
  store.db.close();
});

test("a take that rebuilds the indexes of `other`, undone, leaves its indexes and statistics as they were", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  const files = async (from: number) =>
    (
      await Promise.all(
        Array.from({ length: 40 }, (_, n) => crossing(from + n)),
      )
    )
      .flat()
      .map(([path, triples]) => ({ path, triples }));
  await index.take(await files(0));
  const other = () => ({
    indexes: held(store)["indexes"],
    statistics: store.db
      .prepare(
        "SELECT idx, stat FROM sqlite_stat1 WHERE tbl = 'other' ORDER BY idx",
      )
      .all(),
  });
  const before = other();
  const more = await files(40);
  await assert.rejects(
    store.step(async () => {
      await index.take(more);
      assert.notDeepEqual(other().statistics, before.statistics);
      throw new Error("undo");
    }),
    /undo/,
  );
  assert.deepEqual(other(), before);
  store.db.close();
});

/** Where a take is stopped: at the first statement picked, given those the take ran before it. */
const STOPS: Readonly<Record<string, (sql: string, ran: string[]) => boolean>> =
  {
    "at a full batch": (sql) => othersPut(sql) === 500,
    "among the rows left after the full batches": (sql, ran) =>
      othersPut(sql) < 500 && ran.some((each) => othersPut(each) === 500),
    "as an index is made again": (sql, ran) =>
      sql.startsWith("CREATE INDEX") &&
      ran.some((each) => each.startsWith("CREATE INDEX")),
    "as what the files say is worked out": (sql) =>
      sql.startsWith("INSERT OR REPLACE INTO current ("),
  };

/** How many rows the statement puts in `other`; not a number for any other statement. */
const othersPut = (sql: string): number =>
  sql.startsWith("INSERT INTO other (")
    ? (sql.split("VALUES")[1]?.split("(").length ?? 1) - 1
    : NaN;

test("a take stopped part way leaves nothing of its files, in the store or in memory, and made again leaves all of them", async () => {
  const files = async (from: number, n: number) =>
    (
      await Promise.all(
        Array.from({ length: n }, (_, at) => crossing(from + at)),
      )
    )
      .flat()
      .map(([path, triples]) => ({ path, triples }));
  const [first, more] = [await files(0, 40), await files(40, 60)];
  const fresh = newPodStore();
  const whole = new PodIndex(fresh, unread, ADDRESS);
  await whole.take(first);
  const before = held(fresh);
  await whole.take(more);

  let stop: ((sql: string, ran: string[]) => boolean) | undefined;
  let ran: string[] = [];
  const running = <T>(sql: string, run: () => T): T => {
    if (stop?.(sql, ran) === true) throw new Error("stopped");
    ran.push(sql);
    return run();
  };
  const db = openDatabase(":memory:");
  const store = PodStore.made(
    {
      ...db,
      exec: (sql) => running(sql, () => db.exec(sql)),
      prepare: (sql) => {
        const statement = db.prepare(sql);
        return {
          ...statement,
          run: (...values) => running(sql, () => statement.run(...values)),
        };
      },
    },
    layoutSql(),
  );
  store.db.exec(derivedSql());
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take(first);
  for (const [where, at] of Object.entries(STOPS)) {
    stop = at;
    ran = [];
    await assert.rejects(index.take(more), /stopped/, where);
    stop = undefined;
    assert.deepEqual(held(store), before, where);
  }
  await index.take(more);
  assert.deepEqual(held(store), held(fresh));
  store.db.close();
  fresh.db.close();
});
