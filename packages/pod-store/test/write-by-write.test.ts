import assert from "node:assert/strict";
import { test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore, PodIndex } from "../src/node.js";
import {
  ADDRESS,
  fixtureFiles,
  fixtureNames,
  parsed,
  vocabulary,
} from "./fixtures.js";
import { PREFIXES } from "./derived.js";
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

/** A store built whole from the files, everything it works out worked out at once, and again after the recheck when asked. */
async function whole(
  fixture: string,
  files: readonly File[],
  recheck: boolean,
): Promise<PodIndex> {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  for (const [path, triples] of files) index.store.load(path, triples);
  index.workOutAll();
  // The recheck reads the current versions, as it does after a store takes the pod's files in.
  if (recheck && (await rechecked(index, fixture))) index.workOutAll();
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

// C7, written as a person answers a clock finding: the discount after the pulls. Before it, the revision from the
// document whose clock was behind is not current; filed, it stands beside the latest and the least IRI picks it;
// retracted, the ranking is as it was.
test("a ClockDiscounted filed after the pulls makes current a revision of the document that was not, and its retraction undoes it (C7)", async () => {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const take = async (path: string, turtle: string) =>
    index.take([{ path, triples: await parsed(PREFIXES + turtle, path) }]);
  const current = () =>
    index.store.db
      .prepare("SELECT revision FROM current WHERE record = 'urn:x:gout'")
      .get()?.["revision"];
  await take(
    "records.ttl",
    `:subject a cascade:Subject .
:gout a cascade:ProblemOrDiagnosis .
:goutActive prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:goutResolved prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:aSkewed a cascade:Revision ; cascade:revisionOf :gout ; cascade:version :goutActive ; prov:wasGeneratedBy :skewedPull ;
  prov:wasDerivedFrom :skewedBundle ;
  prov:generatedAtTime "2026-01-20T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-20T00:00:00Z"^^xsd:dateTime .
:bLater a cascade:Revision ; cascade:revisionOf :gout ; cascade:version :goutResolved ; prov:wasGeneratedBy :theirPull ;
  prov:generatedAtTime "2026-01-25T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-25T00:00:00Z"^^xsd:dateTime .
:person a prov:Person .`,
  );
  assert.equal(current(), "urn:x:bLater");
  await take(
    "judgments/discounted.ttl",
    `:discounted a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :skewedBundle ;
  prov:wasAttributedTo :person ; prov:generatedAtTime "2026-01-26T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(current(), "urn:x:aSkewed");
  await take(
    "retractions/discounted.ttl",
    `:retraction a prov:Activity ; prov:invalidated :discounted ; prov:wasAssociatedWith :person ;
  prov:startedAtTime "2026-01-27T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(current(), "urn:x:bLater");
});

// C8 and A11, written as a second writer's import arrives after a person's judgment: the document an Erroneous's state
// is in is stated again by a later file, at a version the first did not state. The revision at that version is held by
// the state too, so it is out of the ladder as soon as that file is taken, as a store built whole has it.
test("a later file stating a new version for a document a judged state is in reaches the record, and the Erroneous passes over that version too (C8)", async () => {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const so: File[] = [];
  const take = async (path: string, turtle: string) => {
    const triples = await parsed(PREFIXES + turtle, path);
    so.push([path, triples]);
    await index.take([{ path, triples }]);
    assert.deepEqual(
      derived(index),
      derived(await whole("", so, false)),
      `after ${path}`,
    );
  };
  const current = () =>
    index.store.db
      .prepare("SELECT revision FROM current WHERE record = 'urn:x:gout'")
      .get()?.["revision"];
  const revision = (name: string, version: string, day: string) =>
    `:${name} a cascade:Revision ; cascade:revisionOf :gout ; cascade:version :${version} ;
  prov:generatedAtTime "2026-01-${day}T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-${day}T00:00:00Z"^^xsd:dateTime .`;
  await take(
    "records.ttl",
    `:subject a cascade:Subject .
:gout a cascade:ProblemOrDiagnosis .
:goutOld prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:goutResolved prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:goutActive prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
${revision("first", "goutOld", "10")}
${revision("second", "goutResolved", "15")}
${revision("third", "goutActive", "20")}
:person a prov:Person .`,
  );
  await take("imports/one.ttl", ":docOne cascade:statesVersion :goutActive .");
  assert.equal(current(), "urn:x:third");
  await take(
    "judgments/wrong.ttl",
    `:wrong a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:hadMember :gout ; cascade:judgedState :wrongState ;
  prov:wasAttributedTo :person ; prov:generatedAtTime "2026-01-26T00:00:00Z"^^xsd:dateTime .
:wrongState cascade:stateOfRecord :gout ; cascade:stateInDocument :docOne .`,
  );
  assert.equal(current(), "urn:x:second");
  await take(
    "imports/two.ttl",
    ":docOne cascade:statesVersion :goutResolved .",
  );
  assert.equal(current(), "urn:x:first");
});
