import assert from "node:assert/strict";
import { test } from "node:test";
import type { Database, Triple } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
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
  let runs = 0;
  const db = openDatabase(":memory:");
  const counted: Database = {
    ...db,
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        ...statement,
        all: (...bound) => (runs++, statement.all(...bound)),
        get: (...bound) => (runs++, statement.get(...bound)),
        run: (...bound) => (runs++, statement.run(...bound)),
      };
    },
  };
  const store = PodStore.made(counted, layoutSql());
  const RECORDS = 400;
  for (const [what, from] of [
    ["an empty store", 0],
    ["a full one", RECORDS],
  ] as const) {
    const files = await Promise.all(
      Array.from({ length: RECORDS }, (_, n) => crossing(from + n)),
    );
    runs = 0;
    store.loadAll(files.flat());
    assert.ok(runs < RECORDS, `${runs} statements into ${what}`);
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
