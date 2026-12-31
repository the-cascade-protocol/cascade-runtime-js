import assert from "node:assert/strict";
import { test } from "node:test";
import type { PodStore } from "../src/index.js";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";

const unread = { read: () => Promise.resolve(undefined) };

/** A condition's record, version and revision, each number `n` its own file. */
const condition = async (n: number) => ({
  path: `conditions/${n}.ttl`,
  triples: await parsed(
    `${PREFIXES}:r${n} a cascade:Condition .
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
      appliesTo: new Set(["https://ns.cascadeprotocol.org/cascade#Condition"]),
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
