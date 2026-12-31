import assert from "node:assert/strict";
import { test } from "node:test";
import type { PodStore } from "../src/index.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";

const unread = { read: () => Promise.resolve(undefined) };

/** A condition's record, version and revision, each number `n` its own file. */
const condition = async (n: number) => ({
  path: `conditions/${n}.ttl`,
  triples: await parsed(
    `${PREFIXES}:r${n} a cascade:Condition .
     :v${n} prov:specializationOf :r${n} ; cascade:patient :patient ; cascade:conditionName "condition ${n}" .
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
  assert.deepEqual(
    store.db.prepare("SELECT tbl FROM sqlite_stat1").all(),
    [],
  );
});
