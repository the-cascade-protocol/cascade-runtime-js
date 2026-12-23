import assert from "node:assert/strict";
import { test } from "node:test";
import { CurrentRevisions } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import {
  currentRevisions,
  fixtureStore,
  loadTurtle,
  workOutAll,
} from "./derived.js";

// Each fact of the vocabulary's runtime/currency.feature on the fixture made for it; the rows are those its manifest
// expects.

test("the source's latest change time wins over a copy observed later (C2)", async () => {
  const store = await fixtureStore("a-stale-copy-never-un-corrects");
  assert.deepEqual(currentRevisions(store), ["record correction"]);
});

test("between revisions with no change time, the latest observation wins, whatever offset its time is written in (C2)", async () => {
  const store = await fixtureStore(
    "current-revision-is-the-latest-observation",
  );
  assert.deepEqual(currentRevisions(store), [
    "eczema eczemaRevision",
    "record later",
  ]);
});

test("a revision holding a state an Erroneous names is never current, and a record with nothing left has none (C2)", async () => {
  const store = await fixtureStore("a-state-judged-erroneous-is-never-current");
  assert.deepEqual(currentRevisions(store), ["revised revisedFirst"]);
});

test("a person's Before removes the earlier revision before the clocks rank (C3)", async () => {
  const store = await fixtureStore("a-before-outranks-the-clocks");
  assert.deepEqual(currentRevisions(store), ["record c"]);
});

test("Befores that form a cycle remove nothing (C4)", async () => {
  const store = await fixtureStore("a-cycle-of-befores-removes-nothing");
  assert.deepEqual(currentRevisions(store), ["record y"]);
});

test("Befores through another record's revision form no cycle (C4)", async () => {
  const store = await fixtureStore(
    "befores-through-another-record-form-no-cycle",
  );
  assert.deepEqual(currentRevisions(store), [
    "other otherRevision",
    "record january",
  ]);
});

test("of two live pulls of one source, the later in ancestry wins whatever its clock says (C2)", async () => {
  const store = await fixtureStore(
    "ancestry-orders-two-live-pulls-of-one-source",
  );
  assert.deepEqual(currentRevisions(store), [
    "direct directLater",
    "relayed relayedLater",
  ]);
});

test("two paths, and exports and files, are not ordered by ancestry (C2, C5)", async () => {
  const paths = await fixtureStore("two-paths-are-not-ordered-by-ancestry");
  assert.deepEqual(currentRevisions(paths), [
    "directThenRelayed directThenRelayedDirect",
    "twoRelays twoRelaysApple",
  ]);
  const exports = await fixtureStore(
    "exports-and-files-are-not-ordered-by-ancestry",
  );
  assert.deepEqual(currentRevisions(exports), [
    "exported exportedFromNewer",
    "filed filedFromPull",
  ]);
});

test("a tie falls to the least IRI (C2)", async () => {
  const store = await fixtureStore("a-tie-is-listed-with-no-basis");
  assert.deepEqual(currentRevisions(store), ["tie tieA"]);
});

test("a ClockDiscounted ranks every revision from the documents it names as carrying no observation time (C7)", async () => {
  const store = await fixtureStore("a-document-whose-clock-is-discounted");
  assert.deepEqual(currentRevisions(store), [
    "asthma asthmaOnTheSkewedClock",
    "eczema eczemaOnTheSkewedClock",
    "gout goutPulledByThem",
    "migraineNotedOnTheSkewedClock migraineNotedOnTheSkewedClockRevision",
    "migrainePulledByThemLater migrainePulledByThemLaterRevision",
  ]);
});

test("a Before filed later is worked out for its record alone, and a retraction of it gives the clocks' pick back", async () => {
  const store = await fixtureStore("a-before-outranks-the-clocks", [
    "judgments.ttl",
  ]);
  assert.deepEqual(currentRevisions(store), ["record b"]);
  await loadTurtle(
    store,
    "judgments.ttl",
    `:person a prov:Person .
     :bBeforeA a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :record ;
       cascade:earlierState <urn:x:bBeforeA#earlier-state> ; cascade:laterState <urn:x:bBeforeA#later-state> ;
       prov:wasAttributedTo :person .
     <urn:x:bBeforeA#earlier-state> cascade:stateOfRecord :record ; cascade:stateInDocument :february .
     <urn:x:bBeforeA#later-state> cascade:stateOfRecord :record ; cascade:stateInDocument :january .`,
  );
  const current = new CurrentRevisions(store.db);
  current.workOut(["urn:x:record"]);
  assert.deepEqual(currentRevisions(store), ["record c"]);
  await loadTurtle(
    store,
    "retraction.ttl",
    `:retraction a prov:Activity ; prov:invalidated :bBeforeA .`,
  );
  current.workOut(["urn:x:record"]);
  assert.deepEqual(currentRevisions(store), ["record b"]);
});

test("a revision carrying no observation time is kept, ranked below every one that carries one, so a record whose revisions carry none still has a current one (C2)", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `:unclocked a cascade:AllergyOrIntolerance .
     :unclockedB a cascade:Revision ; cascade:revisionOf :unclocked ; cascade:version :unclockedBVersion .
     :unclockedA a cascade:Revision ; cascade:revisionOf :unclocked ; cascade:version :unclockedAVersion .
     :mixed a cascade:AllergyOrIntolerance .
     :mixedUnclocked a cascade:Revision ; cascade:revisionOf :mixed ; cascade:version :mixedUnclockedVersion .
     :mixedClocked a cascade:Revision ; cascade:revisionOf :mixed ; cascade:version :mixedClockedVersion ;
       cascade:observedAsOf "2026-01-02T10:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  assert.deepEqual(currentRevisions(store), [
    "mixed mixedClocked",
    "unclocked unclockedA",
  ]);
});
