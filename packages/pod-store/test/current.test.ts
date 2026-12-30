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

test("a revision an Erroneous names is never current, and a record with nothing left has none (C2)", async () => {
  const store = await fixtureStore(
    "a-revision-judged-erroneous-is-never-current",
  );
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

test("a tie falls to the least version IRI (C2)", async () => {
  const store = await fixtureStore("a-tie-is-listed-with-no-basis");
  assert.deepEqual(currentRevisions(store), ["tie tieB"]);
});

test("a ClockDiscounted ranks every revision its act generated as carrying no observation time, and one gives way to a date a source gave (C7)", async () => {
  const store = await fixtureStore("an-act-whose-clock-is-discounted");
  assert.deepEqual(currentRevisions(store), [
    "asthma asthmaOnTheSkewedClock",
    "eczema eczemaPulledByThem",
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
     :bBeforeA a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :b , :a ; cascade:earlierMember :b ;
       prov:wasAttributedTo :person .`,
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

/** A record with an `ended` and an `active` revision, each read from a document of its own. */
const TWO_STATES = `
  :asthma a cascade:ProblemOrDiagnosis .
  :active a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :activeVersion ; prov:wasDerivedFrom :january ;
    cascade:observedAsOf "2026-01-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .
  :january a prov:Entity ; dct:created "2026-01-10T09:00:00Z"^^xsd:dateTime .
  :ended a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :endedVersion ; prov:wasDerivedFrom :february ;
    cascade:observedAsOf "2026-02-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .
  :february a prov:Entity ; dct:created "2026-02-10T09:00:00Z"^^xsd:dateTime .
  :person a prov:Person .`;

async function currentOf(turtle: string): Promise<string[]> {
  const store = newPodStore();
  await loadTurtle(store, "records.ttl", turtle);
  workOutAll(store);
  return currentRevisions(store);
}

test("a state a person called an error stays out when a later document gives it again, with a new change time too, and counts once the person enters it (C2)", async () => {
  const again = `${TWO_STATES}
    :import a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :march .
    :wrong a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:hadMember :ended ; prov:wasAttributedTo :person .
    :march a prov:Entity ; dct:created "2026-03-10T09:00:00Z"^^xsd:dateTime ; cascade:repeatsState :endedAgain .
    :givenAgain a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :endedVersion ; prov:wasDerivedFrom :march ;
      cascade:observedAsOf "2026-03-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .
    :endedAgain a cascade:RepeatedState ; cascade:version :endedVersion ; pav:lastUpdateOn "2026-03-09T09:00:00Z"^^xsd:dateTime .`;
  assert.deepEqual(await currentOf(again), ["asthma active"]);
  assert.deepEqual(
    await currentOf(`${again}
      :entered a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :endedVersion ;
        cascade:observedAsOf "2026-04-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted .`),
    ["asthma entered"],
  );
});

test("a document made on a day ranks after every time of the day before, wherever that was written (C1)", async () => {
  assert.deepEqual(
    await currentOf(`${TWO_STATES}
      :import a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :onTheDay , :theDayBefore .
      :onTheDay a prov:Entity ; dct:created "2026-02-11"^^xsd:date ; cascade:repeatsState :active .
      :theDayBefore a prov:Entity ; dct:created "2026-02-10T23:00:00-11:00"^^xsd:dateTime ; cascade:repeatsState :ended .`),
    ["asthma active"],
  );
});

test("an old document that gives a state again never undoes the Before that placed it earlier, through a document that repeated it (C3)", async () => {
  const placed = `${TWO_STATES}
    :before a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :active , :ended ; cascade:earlierMember :active ;
      prov:wasAttributedTo :person .
    :import a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :june .
    :june a prov:Entity ; dct:created "2026-06-01T09:00:00Z"^^xsd:dateTime ; cascade:repeatsState :activeAgain .
    :activeAgain a cascade:RepeatedState ; cascade:version :activeVersion .`;
  const changed = (day: string) =>
    ` :activeAgain pav:lastUpdateOn "${day}T09:00:00Z"^^xsd:dateTime .`;
  const old = `
    :older a prov:Entity ; dct:created "2026-01-05T09:00:00Z"^^xsd:dateTime .
    :activeOlder a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :activeVersion ; prov:wasDerivedFrom :older ;
      cascade:observedAsOf "2026-01-05T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`;
  assert.deepEqual(
    [
      await currentOf(placed),
      await currentOf(placed + old),
      // Changed no later than the state placed earlier was observed, then since.
      await currentOf(placed + old + changed("2026-01-10")),
      await currentOf(placed + old + changed("2026-05-30")),
      // The person entered it since, so the Before takes out nothing: of the revisions at that state, the least IRI.
      await currentOf(
        placed +
          old +
          revisionOf(
            "entered",
            "active",
            "",
            "2026-05-01T09:00:00Z",
            "EntrySessionStarted",
          ),
      ),
    ],
    [
      ["asthma ended"],
      ["asthma ended"],
      ["asthma ended"],
      ["asthma activeOlder"],
      ["asthma active"],
    ],
  );
});

const revisionOf = (
  name: string,
  version: string,
  from: string,
  at: string,
  basis: string,
) =>
  `:${name} a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :${version}Version ; ${from}
    cascade:observedAsOf "${at}"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFrom${basis} .`;

const WRONG = `:wrong a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:hadMember :ended ; prov:wasAttributedTo :person ;
    prov:generatedAtTime "2026-03-01T09:00:00Z"^^xsd:dateTime .
  :import a cascade:Import ; prov:startedAtTime "2026-12-10T09:00:00Z"^^xsd:dateTime ; prov:used :again .
  :again a prov:Entity ; dct:created "2026-12-10T09:00:00Z"^^xsd:dateTime ; cascade:repeatsState :ended , :endedAgain .`;
const changedOn = (day: string) =>
  `:endedAgain a cascade:RepeatedState ; cascade:version :endedVersion ; pav:lastUpdateOn "${day}T09:00:00Z"^^xsd:dateTime .`;

test("the documents of a state a person called an error count again once the person enters it themselves after that, and not by an entry from before (C2)", async () => {
  const entered = (at: string) =>
    `${TWO_STATES} ${WRONG}
     :lasting a prov:Entity ; dct:created "2026-11-01T09:00:00Z"^^xsd:dateTime ; cascade:repeatsState :active .
     :november a cascade:Import ; prov:startedAtTime "2026-11-01T09:00:00Z"^^xsd:dateTime ; prov:used :lasting .
     ${revisionOf("entered", "ended", "", at, "EntrySessionStarted")}`;
  assert.deepEqual(
    [
      await currentOf(entered("2026-10-01T09:00:00Z")),
      await currentOf(entered("2026-02-20T09:00:00Z")),
    ],
    // The judged revision and the entry hold one version, seen last at one time: the least IRI of the two.
    [["asthma ended"], ["asthma active"]],
  );
});

test("the review names a pick the sources' dates did not settle, and one a judgment settled against a source (C5)", async () => {
  const twoOn = (active: string, ended: string) => `
    :asthma a cascade:ProblemOrDiagnosis .
    :a a prov:Entity ; dct:created ${active} . :e a prov:Entity ; dct:created ${ended} .
    ${revisionOf("active", "active", "prov:wasDerivedFrom :a ;", "2026-03-10T00:00:00-12:00", "DocumentCreated")}
    ${revisionOf("ended", "ended", "prov:wasDerivedFrom :e ;", "2026-03-10T14:00:00Z", "DocumentCreated")}`;
  const placedOn = (day: string) => `
    :before a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :active , :ended ; cascade:earlierMember :active ;
      prov:wasAttributedTo :person ; prov:generatedAtTime "${day}T09:00:00Z"^^xsd:dateTime .
    :import a cascade:Import ; prov:startedAtTime "2026-04-01T09:00:00Z"^^xsd:dateTime ; prov:used :april .
    :april a prov:Entity ; dct:created "2026-04-01T09:00:00Z"^^xsd:dateTime ; cascade:repeatsState :active .`;
  const time = (at: string) => `"${at}"^^xsd:dateTime`;
  const pulled = (more: string) => `${TWO_STATES}
    ${revisionOf("unknown", "unknown", "prov:wasDerivedFrom :p ; prov:wasGeneratedBy :pull ;", "2026-06-01T09:00:00Z", "Retrieved")}
    :pull a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :p .
    :p a prov:Entity ; pav:retrievedBy :app ; pav:retrievedOn "2026-06-01T09:00:00Z"^^xsd:dateTime . ${more}`;
  const cases: Readonly<Record<string, readonly [string, readonly string[]]>> =
    {
      "a day against a time that day": [
        twoOn('"2026-03-10"^^xsd:date', time("2026-03-10T14:00:00Z")),
        ["no-basis", "ended", "active"],
      ],
      "two times of one day": [
        twoOn(time("2026-03-10T12:00:00Z"), time("2026-03-10T14:00:00Z")),
        [],
      ],
      "two dates of the sources": [TWO_STATES, []],
      "a wrong state changed since": [
        `${TWO_STATES} ${WRONG} ${changedOn("2026-12-09")}`,
        ["no-basis", "active", "ended"],
      ],
      "a wrong state given as it was": [
        `${TWO_STATES} ${WRONG} ${changedOn("2026-02-09")}`,
        [],
      ],
      "a state placed earlier that a document gives since": [
        `${TWO_STATES} ${placedOn("2026-03-01")}`,
        ["no-basis", "ended", "active"],
      ],
      "a state placed earlier again after the document": [
        `${TWO_STATES} ${placedOn("2026-05-01")}`,
        [],
      ],
      "a pull whose clock is discounted": [
        pulled(
          ":slow a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :pull ; prov:wasAttributedTo :person .",
        ),
        ["no-basis", "ended", "unknown"],
      ],
    };
  const found: Record<string, readonly string[]> = {};
  for (const [name, [turtle]] of Object.entries(cases)) {
    const store = newPodStore();
    await loadTurtle(store, "records.ttl", turtle);
    workOutAll(store);
    found[name] = new CurrentRevisions(store.db)
      .reviewed(["urn:x:asthma"])
      .flatMap(({ how, revisions }) => [
        how ?? "",
        ...revisions.map((each) => each.replace("urn:x:", "")),
      ]);
  }
  assert.deepEqual(
    found,
    Object.fromEntries(
      Object.entries(cases).map(([name, [, listed]]) => [name, listed]),
    ),
  );
});
