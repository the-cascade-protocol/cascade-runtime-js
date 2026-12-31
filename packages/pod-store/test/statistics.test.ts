import assert from "node:assert/strict";
import { test } from "node:test";
import type { PodStore } from "../src/index.js";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { Reads } from "../src/reads.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";

const unread = { read: () => Promise.resolve(undefined) };

/** A condition's record, version and revision, each number `n` its own file. */
const condition = async (n: number) => ({
  path: `conditions/${n}.ttl`,
  triples: await parsed(
    `${PREFIXES}:patient a cascade:Subject . :r${n} a cascade:ProblemOrDiagnosis .
     :v${n} prov:specializationOf :r${n} ; cascade:patient :patient ; cascade:conditionName "condition ${n}" ;
       cascade:conditionCode <http://snomed.info/id/${n % 40}> .
     :s${n} a cascade:Revision ; cascade:revisionOf :r${n} ; cascade:version :v${n} ;
       prov:generatedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy :import .`,
    `conditions/${n}.ttl`,
  ),
});

/** How the store looks up whether one record is the subject's, a step of SQLite's plan a line. */
const lookup = (store: PodStore): string[] =>
  store.db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT 1 FROM not_the_subjects WHERE record = ?",
    )
    .all("r")
    .map((row) => String(row["detail"]));

test("after a first import into a store measured while it held almost nothing, whether one record is the subject's is looked up, not found by reading every version", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  store.db.exec("ANALYZE");
  assert.ok(
    lookup(store).some((step) => step.startsWith("SCAN version")),
    "measured with one version, the store reads them all",
  );
  await index.take(
    await Promise.all(Array.from({ length: 200 }, (_, n) => condition(n + 1))),
  );
  assert.deepEqual(
    lookup(store).filter((step) => step.startsWith("SCAN")),
    [],
  );
});

test("a write of a few files into a store of many does not measure it again", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take(
    await Promise.all(Array.from({ length: 200 }, (_, n) => condition(n))),
  );
  store.db.exec("DELETE FROM sqlite_stat1");
  await index.take([await condition(200)]);
  assert.deepEqual(store.db.prepare("SELECT tbl FROM sqlite_stat1").all(), []);
});

test("the matcher looks for the pairs of one record from that record, not from every code the pod holds", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take(
    await Promise.all(Array.from({ length: 2000 }, (_, n) => condition(n))),
  );
  store.db.exec("PRAGMA analysis_limit=1000; ANALYZE");
  const plans: string[][] = [];
  const db = new Proxy(store.db, {
    get: (target, key) => {
      if (key === "prepare")
        return (sql: string) => {
          if (sql.includes("theirs.record AS other"))
            plans.push(
              target
                .prepare(`EXPLAIN QUERY PLAN ${sql.replaceAll("?", "'x'")}`)
                .all()
                .map((row) => String(row["detail"])),
            );
          return target.prepare(sql);
        };
      const member: unknown = Reflect.get(target, key);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const spied = new Proxy(store, {
    get: (target, key) => {
      if (key === "db") return db;
      const member: unknown = Reflect.get(target, key);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const matcher = new PodMatcher(spied, vocabulary.layout, {
    version: "urn:x:rule-list",
    rules: [],
  });
  matcher.matches(
    {
      term: "urn:x:rule",
      justification: "",
      appliesTo: new Set([
        "https://ns.cascadeprotocol.org/cascade#ProblemOrDiagnosis",
      ]),
      query: "queries/matcher/same-code-key-joined-first.rq",
      hash: "",
    },
    ["urn:x:r1"],
  );
  assert.deepEqual(
    plans.map(([first]) => first),
    ["SCAN taken"],
  );
});

/** The rows the planner takes each of `tables` to hold, by table. */
const believed = (store: PodStore, ...tables: string[]): number[] =>
  tables.map((table) =>
    Math.max(
      0,
      ...store.db
        .prepare("SELECT stat FROM sqlite_stat1 WHERE tbl = ?")
        .all(table)
        .map((row) => Number(String(row["stat"]).split(" ")[0])),
    ),
  );

test("after a first import the tables worked out from it are measured full, as those it loads are", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  store.db.exec("ANALYZE");
  await index.take(
    await Promise.all(Array.from({ length: 200 }, (_, n) => condition(n + 1))),
  );
  assert.deepEqual(
    believed(store, "version", "current", "entry", "entry_member"),
    [201, 201, 201, 201],
  );
});

test("a store that grows by small writes is measured as it doubles", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  for (let n = 0; n < 130; n += 10)
    await index.take(
      await Promise.all(Array.from({ length: 10 }, (_, m) => condition(n + m))),
    );
  assert.ok((believed(store, "version")[0] ?? 0) >= 65);
});

test("a first import that is undone is measured when it is made again", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  store.db.exec("ANALYZE");
  const files = await Promise.all(
    Array.from({ length: 200 }, (_, n) => condition(n + 1)),
  );
  // A file with no path the store can keep fails the take, and so undoes it.
  await assert.rejects(
    index.take([...files, { path: null as unknown as string, triples: [] }]),
  );
  await index.take(files);
  assert.deepEqual(believed(store, "version", "current"), [201, 201]);
});

test("a table of a few rows is left unmeasured, so its rows are looked up once the matcher has filled it", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  store.db.exec(
    "INSERT INTO judgment (iri, file, verdict) VALUES ('urn:x:first', 1, 'cascade:Same')",
  );
  await index.take(
    await Promise.all(Array.from({ length: 200 }, (_, n) => condition(n + 1))),
  );
  assert.deepEqual(believed(store, "judgment", "version"), [0, 201]);
});

/** Makes each statement `fails` picks fail, as a full disk might, having first run `before`. */
const failing = (
  store: PodStore,
  fails: (sql: string) => boolean,
  before: () => void = () => {},
): void => {
  const exec = store.db.exec.bind(store.db);
  store.db.exec = (sql: string) => {
    if (!fails(sql)) return exec(sql);
    before();
    throw new Error("database or disk is full");
  };
};

test("an import whose measuring fails is taken in all the same", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  failing(store, (sql) => sql.includes("ANALYZE"));
  await index.take(
    await Promise.all(Array.from({ length: 200 }, (_, n) => condition(n + 1))),
  );
  const [row] = store.db.prepare("SELECT count(*) AS held FROM current").all();
  assert.equal(row?.["held"], 201);
});

test("an import whose measuring undid the whole transaction is told as failed", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  const exec = store.db.exec.bind(store.db);
  failing(
    store,
    (sql) => sql.includes("ANALYZE"),
    () => exec("ROLLBACK"),
  );
  await assert.rejects(
    index.take(
      await Promise.all(
        Array.from({ length: 200 }, (_, n) => condition(n + 1)),
      ),
    ),
    /database or disk is full/,
  );
});

test("the review list looks for medications that share a code from the medications, not from every code the pod holds", async () => {
  const store = newPodStore();
  const index = new PodIndex(store, unread, ADDRESS);
  await index.take([await condition(0)]);
  // The sizes of a pod of 6,000 records, a third of them prescriptions of 80 medicines.
  store.db.exec(`ANALYZE; DELETE FROM sqlite_stat1;
    INSERT INTO sqlite_stat1 (tbl, idx, stat) VALUES
      ('other', 'other', '80000 5 5 1 1 1 1'), ('other', 'other_subject', '80000 13 1'),
      ('other', 'other_value', '80000 5000 25'), ('current', 'current', '6000 1'),
      ('current', 'current_version', '6000 1'), ('record', 'record', '6000 1'),
      ('entry_member', 'entry_member', '6000 1');
    ANALYZE sqlite_schema`);
  const asked: string[] = [];
  const prepare = store.db.prepare.bind(store.db);
  store.db.prepare = (sql: string) => {
    asked.push(sql);
    return prepare(sql);
  };
  new Reads(store.db).review();
  const [query] = asked.filter((sql) => sql.includes("JOIN other ob"));
  assert.ok(query);
  const plan = prepare(`EXPLAIN QUERY PLAN ${query}`)
    .all()
    .map((row) => String(row["detail"]));
  const at = (table: string) =>
    plan.findIndex((step) =>
      new RegExp(`^(SCAN|SEARCH) ${table}\\b`).test(step),
    );
  assert.ok(at("ca") >= 0 && at("ca") < at("ob"), plan.join("\n"));
});
