import assert from "node:assert/strict";
import { test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { ADDRESS, fixtureFiles, fixtureNames, vocabulary } from "./fixtures.js";
import { ruleListOf } from "./rule-list.js";
import { takeFixtureRows } from "./table-rows.js";

// A store kept beside a pod works out again, at each write, only what the write touches. Whatever it touches, the
// store must hold what a store built whole from the same files holds. Each fixture of the vocabulary is written one file
// at a time, in two orders: as its paths sort, and with the files that file or take back a judgment last, as a person
// judges what is already in the pod. After every file, and after the matcher's recheck (M7) at the end, every table the
// store works out is compared with a store built whole from the files so far.

const DERIVED = [
  "current",
  "entry_member",
  "entry",
  "medication",
  "matcher_stale",
];

const JUDGING = new Set([
  "https://ns.cascadeprotocol.org/cascade#verdict",
  "http://www.w3.org/ns/prov#invalidated",
]);

type File = readonly [path: string, triples: readonly Triple[]];

const unread = { read: () => Promise.resolve(undefined) };

/** Every row of every table the store works out, as lines in order. */
function derived(index: PodIndex): string[] {
  return DERIVED.flatMap((table) =>
    index.store.db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .sort(),
  );
}

/** A store built whole from the files, everything it works out worked out at once, the recheck run when asked. */
async function whole(
  fixture: string,
  files: readonly File[],
  recheck: boolean,
): Promise<PodIndex> {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  for (const [path, triples] of files) index.store.load(path, triples);
  if (recheck) await rechecked(index, fixture);
  index.workOutAll();
  return index;
}

/** The recheck of the matcher's Sames (M7) under the rule list and tables the fixture holds; false when it holds none. */
async function rechecked(index: PodIndex, fixture: string): Promise<boolean> {
  const list = await ruleListOf(index.store);
  if (list === undefined) return false;
  await takeFixtureRows(index.store, fixture);
  await new PodMatcher(index.store, vocabulary.layout, list).recheck(false);
  return true;
}

for (const fixture of await fixtureNames(vocabulary.files))
  test(`${fixture}: written file by file, the store holds what a store built whole holds`, async () => {
    const files = [...(await fixtureFiles(vocabulary.files, fixture))];
    const judging = ([, triples]: File) =>
      triples.some(([, predicate]) => JUDGING.has(predicate.value));
    const last = [
      ...files.filter((file) => !judging(file)),
      ...files.filter(judging),
    ];
    const orders = last.every((file, at) => file === files[at])
      ? [files]
      : [files, last];
    for (const order of orders) {
      const index = new PodIndex(newPodStore(), unread, ADDRESS);
      for (const [at, [path, triples]] of order.entries()) {
        await index.take([{ path, triples }]);
        const so = order.slice(0, at + 1);
        assert.deepEqual(
          derived(index),
          derived(await whole(fixture, so, false)),
          `after ${so.map(([each]) => each).join(", ")}`,
        );
      }
      if (await rechecked(index, fixture))
        assert.deepEqual(
          derived(index),
          derived(await whole(fixture, order, true)),
          `after ${order.map(([each]) => each).join(", ")} and the recheck`,
        );
    }
  });
