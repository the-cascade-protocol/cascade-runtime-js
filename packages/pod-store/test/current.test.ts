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

/** A record with an `ended` and an `active` revision, each read from a document of its own, brought in on 20 February. */
const TWO_STATES = `
  :asthma a cascade:ProblemOrDiagnosis .
  :first a cascade:Import ; prov:startedAtTime "2026-02-20T09:00:00Z"^^xsd:dateTime ; prov:used :january , :february .
  :active prov:wasGeneratedBy :first . :ended prov:wasGeneratedBy :first .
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
      prov:wasAttributedTo :person ; prov:generatedAtTime "2026-03-01T09:00:00Z"^^xsd:dateTime .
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

/** What the review lists of the record, how it was picked and then each revision named. */
async function reviewOf(turtle: string): Promise<string[]> {
  const store = newPodStore();
  await loadTurtle(store, "records.ttl", turtle);
  workOutAll(store);
  return new CurrentRevisions(store.db)
    .reviewed(["urn:x:asthma"])
    .flatMap(({ how, revisions }) => [
      how ?? "",
      ...revisions.map((each) => each.replace("urn:x:", "")),
    ]);
}

/** Each case's Turtle, read by `read`, against what it should give. */
async function readsEach(
  read: (turtle: string) => Promise<string[]>,
  cases: Readonly<Record<string, readonly [string, readonly string[]]>>,
): Promise<void> {
  const found: Record<string, readonly string[]> = {};
  for (const [name, [turtle]] of Object.entries(cases))
    found[name] = await read(turtle);
  assert.deepEqual(
    found,
    Object.fromEntries(
      Object.entries(cases).map(([name, [, expected]]) => [name, expected]),
    ),
  );
}

const time = (at: string) => `"${at}"^^xsd:dateTime`;
/** A Before that places `active` before `ended`, judged on the day. */
const placedOn = (day: string) =>
  `:before a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :active , :ended ; cascade:earlierMember :active ;
     prov:wasAttributedTo :person ; prov:generatedAtTime ${time(`${day}T09:00:00Z`)} .\n`;
/** An import on the day of a document, which says `more` of when it was made and what it gives. */
const broughtIn = (name: string, day: string, more: string) =>
  `:${name}Import a cascade:Import ; prov:startedAtTime ${time(`${day}T09:00:00Z`)} ; prov:used :${name} .
   :${name} a prov:Entity ; ${more} .\n`;
const made = (day: string) => `dct:created ${time(`${day}T09:00:00Z`)}`;
/** That the document gives `active` again, with a change time. */
const activeChanged = (day: string) =>
  `cascade:repeatsState [ a cascade:RepeatedState ; cascade:version :activeVersion ; pav:lastUpdateOn ${time(`${day}T09:00:00Z`)} ]`;

test("a Before stays until a document says something of the state that the pod did not hold when it was made (C2)", async () => {
  const restarted = (written: string) =>
    `:restarted prov:wasGeneratedBy :aprilImport ; pav:lastUpdateOn ${time("2026-02-15T09:00:00Z")} ; prov:generatedAtTime ${time(`${written}T09:00:00Z`)} .
     ${revisionOf("restarted", "active", "prov:wasDerivedFrom :april ;", "2026-04-01T09:00:00Z", "DocumentCreated")}
     ${broughtIn("april", written, made("2026-04-01"))}`;
  const active = "cascade:repeatsState :active";
  await readsEach(currentOf, {
    "a change time the pod held when it was made": [
      TWO_STATES +
        broughtIn(
          "moved",
          "2026-02-25",
          `${made("2026-02-25")} ; ${activeChanged("2026-02-24")}`,
        ) +
        placedOn("2026-03-01") +
        broughtIn(
          "april",
          "2026-04-02",
          `${made("2026-04-01")} ; ${activeChanged("2026-02-24")}`,
        ),
      ["asthma ended"],
    ],
    "a change time after every one it held": [
      TWO_STATES +
        broughtIn(
          "moved",
          "2026-02-25",
          `${made("2026-02-25")} ; ${activeChanged("2026-02-24")}`,
        ) +
        placedOn("2026-03-01") +
        broughtIn("sameRevision", "2026-04-02", made("2026-04-01")) +
        `:sameRevision cascade:repeatsState :again . :again a cascade:RepeatedState ; cascade:version :activeVersion ;
           pav:lastUpdateOn ${time("2026-03-30T09:00:00Z")} .
         ${revisionOf("older", "active", "prov:wasDerivedFrom :january ;", "2026-01-10T09:00:00Z", "DocumentCreated")}`,
      ["asthma older"],
    ],
    "a restart the pod held that the person did not name": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-02-25")}`,
      ["asthma ended"],
    ],
    "a change before the person's own entry of the state, made before they judged":
      [
        `${TWO_STATES} ${restarted("2026-04-02")} :active pav:lastUpdateOn ${time("2026-01-10T09:00:00Z")} .
         :session a cascade:HandEntrySession ; prov:startedAtTime ${time("2026-02-25T09:00:00Z")} .
         ${revisionOf("entered", "active", "prov:wasGeneratedBy :session ;", "2026-02-25T09:00:00Z", "EntrySessionStarted")}
         :also a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :entered , :ended ; cascade:earlierMember :entered ;
           prov:wasAttributedTo :person ; prov:generatedAtTime ${time("2026-03-01T09:00:00Z")} .`,
        ["asthma ended"],
      ],
    "a revision the person placed as the later of two": [
      `${TWO_STATES} ${placedOn("2026-03-01")}
       ${revisionOf("again", "active", "prov:wasDerivedFrom :january ;", "2026-01-10T09:00:00Z", "DocumentCreated")}
       :other a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :ended , :again ; cascade:earlierMember :ended ;
         prov:wasAttributedTo :person ; prov:generatedAtTime ${time("2026-03-02T09:00:00Z")} .`,
      ["asthma again"],
    ],
    "a change after the state named, before the one it was placed before": [
      TWO_STATES +
        placedOn("2026-03-01") +
        broughtIn("april", "2026-04-02", `${made("2026-04-01")} ; ${active}`) +
        broughtIn(
          "late",
          "2026-04-03",
          `${made("2026-01-21")} ; ${activeChanged("2026-01-20")}`,
        ),
      ["asthma ended"],
    ],
    "a change after the state it was placed before did, which a newer document gives with none":
      [
        `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}
         :ended pav:lastUpdateOn ${time("2026-02-09T09:00:00Z")} .
         ${broughtIn("again", "2026-02-25", `${made("2026-02-20")} ; cascade:repeatsState :ended`)}`,
        ["asthma restarted"],
      ],
    "a change before a document held then says the other state": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}
         ${broughtIn("again", "2026-02-25", `${made("2026-02-20")} ; cascade:repeatsState :ended`)}`,
      ["asthma ended"],
    ],
    "a change before a document brought in since says the other state": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}
         ${broughtIn("again", "2026-04-03", `${made("2026-02-20")} ; cascade:repeatsState :ended`)}`,
      ["asthma restarted"],
    ],
    "a change before the person entered the state it was placed before": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}
         :ended pav:lastUpdateOn ${time("2026-02-09T09:00:00Z")} .
         :session a cascade:HandEntrySession ; prov:startedAtTime ${time("2026-02-25T09:00:00Z")} .
         ${revisionOf("entered", "ended", "prov:wasGeneratedBy :session ;", "2026-02-25T09:00:00Z", "EntrySessionStarted")}`,
      ["asthma entered"],
    ],
    "a change the pod held, not named, before the state it was placed before": [
      `${TWO_STATES} ${placedOn("2026-03-01")}
         :early prov:wasGeneratedBy :januaryImport ; pav:lastUpdateOn ${time("2026-01-20T09:00:00Z")} ; prov:generatedAtTime ${time("2026-02-20T09:00:00Z")} .
         ${revisionOf("early", "active", "prov:wasDerivedFrom :end ;", "2026-01-21T09:00:00Z", "DocumentCreated")}
         ${broughtIn("end", "2026-02-20", made("2026-01-21"))}
         ${broughtIn("april", "2026-04-02", `${made("2026-04-01")} ; ${active}`)}`,
      ["asthma ended"],
    ],
    // Its change time is later than when the state named was observed, whichever is written first.
    "a restart written since": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}`,
      ["asthma restarted"],
    ],
    "a restart no later than a change time the pod held for the state named": [
      `${TWO_STATES} ${placedOn("2026-03-01")} ${restarted("2026-04-02")}
         ${broughtIn("moved", "2026-02-25", `${made("2026-02-25")} ; cascade:repeatsState :heldThen`)}
         :heldThen a cascade:RepeatedState ; cascade:version :activeVersion ; pav:lastUpdateOn ${time("2026-02-24T09:00:00Z")} .`,
      ["asthma ended"],
    ],
  });
});

test("the review names a pick over a date that can mean the same time, and no other the sources' dates settled (C5)", async () => {
  const dates = (
    active: readonly [created: string, ranked: string],
    ended: readonly [created: string, ranked: string],
  ) => `:asthma a cascade:ProblemOrDiagnosis .
    :a a prov:Entity ; dct:created ${active[0]} . :e a prov:Entity ; dct:created ${ended[0]} .
    ${revisionOf("active", "active", "prov:wasDerivedFrom :a ;", active[1], "DocumentCreated")}
    ${revisionOf("ended", "ended", "prov:wasDerivedFrom :e ;", ended[1], "DocumentCreated")}`;
  const day = (of: string) =>
    [`"${of}"^^xsd:date`, `${of}T00:00:00-12:00`] as const;
  const instant = (at: string) => [time(at), at] as const;
  const unzoned = (at: string) => [time(at), `${at}Z`] as const;
  const tenth = day("2026-03-10");
  await readsEach(reviewOf, {
    "a day and a time in it": [
      dates(tenth, instant("2026-03-10T14:00:00Z")),
      ["no-basis", "ended", "active"],
    ],
    "a day and a time in it with no zone": [
      dates(tenth, unzoned("2026-03-10T14:00:00")),
      ["no-basis", "ended", "active"],
    ],
    "a day and just after its midnight far to the east": [
      dates(tenth, instant("2026-03-11T01:00:00+14:00")),
      ["no-basis", "active", "ended"],
    ],
    "a day and a time while it had begun far to the east": [
      dates(tenth, instant("2026-03-09T12:00:00Z")),
      ["no-basis", "active", "ended"],
    ],
    "two days that follow each other": [dates(tenth, day("2026-03-11")), []],
    "a day, and the time a day later": [
      dates(tenth, instant("2026-03-12T14:00:00Z")),
      [],
    ],
    "a month and a day at its end": [
      dates(
        ['"2026-02"^^xsd:gYearMonth', "2026-02-01T00:00:00-12:00"],
        day("2026-02-28"),
      ),
      ["no-basis", "ended", "active"],
    ],
    "a month and the day after it": [
      dates(
        ['"2026-02"^^xsd:gYearMonth', "2026-02-01T00:00:00-12:00"],
        day("2026-03-01"),
      ),
      [],
    ],
    "a year and a day in it": [
      dates(['"2026"^^xsd:gYear', "2026-01-01T00:00:00-12:00"], tenth),
      ["no-basis", "ended", "active"],
    ],
    "two times with no zone": [
      dates(unzoned("2026-03-10T12:00:00"), unzoned("2026-03-10T14:00:00")),
      [],
    ],
    "a time with no zone and one with a zone hours later": [
      dates(unzoned("2026-03-10T12:00:00"), instant("2026-03-10T14:00:00Z")),
      ["no-basis", "ended", "active"],
    ],
    "two times of one day": [
      dates(instant("2026-03-10T12:00:00Z"), instant("2026-03-10T14:00:00Z")),
      [],
    ],
    "two dates of the sources": [TWO_STATES, []],
  });
});

test("the review names a state a judgment took out that a document the person had not seen gives, where it is the newest and says something (C5)", async () => {
  const pulled = (more: string) => `${TWO_STATES}
    ${revisionOf("unknown", "unknown", "prov:wasDerivedFrom :p ; prov:wasGeneratedBy :pull ;", "2026-06-01T09:00:00Z", "Retrieved")}
    :pull a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :p .
    :p a prov:Entity ; pav:retrievedBy :app ; pav:retrievedOn "2026-06-01T09:00:00Z"^^xsd:dateTime . ${more}`;
  const placed = `${TWO_STATES} ${placedOn("2026-03-01")}`;
  const active = "cascade:repeatsState :active";
  const asked = ["no-basis", "ended", "active"];
  // A server that gives no date, pulled day after day, each pull after the last.
  const pulls = (states: readonly ("active" | "ended")[], held = 2) =>
    `:asthma a cascade:ProblemOrDiagnosis . :person a prov:Person .
     ${revisionOf("active", "active", "prov:wasDerivedFrom :p0 ; prov:wasGeneratedBy :p0Import ;", "2026-02-01T09:00:00Z", "Retrieved")}
     ${revisionOf("ended", "ended", "prov:wasDerivedFrom :p1 ; prov:wasGeneratedBy :p1Import ;", "2026-02-02T09:00:00Z", "Retrieved")}
     ${placedOn("2026-03-01")}
     ${(["active", "ended", ...states] as const)
       .map((state, n) => {
         const day = n < held ? `2026-02-0${n + 1}` : `2026-04-0${n}`;
         return `${broughtIn(
           `p${n}`,
           day,
           `pav:retrievedBy :app ; pav:retrievedOn ${time(`${day}T09:00:00Z`)} ; cascade:serverBaseUrl "https://a.example/fhir"
            ${n < 2 ? "" : `; cascade:repeatsState :${state}`}`,
         )} :s${n} a cascade:Snapshot ; prov:wasGeneratedBy :p${n}Import ${n === 0 ? "" : `; cascade:firstParentSnapshot :s${n - 1}`} .`;
       })
       .join("\n")}`;
  await readsEach(reviewOf, {
    "a wrong state changed since": [
      `${TWO_STATES} ${WRONG} ${changedOn("2026-12-09")}`,
      ["no-basis", "active", "ended"],
    ],
    "a wrong state given as it was": [
      `${TWO_STATES} ${WRONG} ${changedOn("2026-02-09")}`,
      [],
    ],
    "a state placed earlier that a document brought in since gives": [
      placed +
        broughtIn("april", "2026-04-01", `${made("2026-04-01")} ; ${active}`),
      asked,
    ],
    "one made before the judgment, and brought in since": [
      placed +
        broughtIn("april", "2026-04-01", `${made("2026-02-25")} ; ${active}`),
      asked,
    ],
    "one brought in before the judgment, though made after it": [
      placed +
        broughtIn("april", "2026-02-25", `${made("2026-04-01")} ; ${active}`),
      [],
    ],
    "one older than the state shown": [
      placed +
        broughtIn("april", "2026-04-01", `${made("2026-02-01")} ; ${active}`),
      [],
    ],
    "one that carries an old change time": [
      placed +
        broughtIn(
          "april",
          "2026-04-01",
          `${made("2026-04-01")} ; ${activeChanged("2026-01-05")}`,
        ),
      [],
    ],
    "one changed since, before the state it was placed before did, that is the newest":
      [
        placed +
          broughtIn(
            "april",
            "2026-04-01",
            `${made("2026-04-01")} ; ${activeChanged("2026-01-20")}`,
          ),
        asked,
      ],
    "two revisions of a state placed earlier, named once": [
      `${placed} ${broughtIn("april", "2026-04-01", `${made("2026-04-01")} ; ${active}`)}
       ${revisionOf("active2", "active", "prov:wasDerivedFrom :april ;", "2026-01-11T09:00:00Z", "DocumentCreated")}
       :also a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :active2 , :ended ; cascade:earlierMember :active2 ;
         prov:wasAttributedTo :person ; prov:generatedAtTime ${time("2026-03-01T09:00:00Z")} .`,
      asked,
    ],
    "one the person answered by entering the state shown": [
      `${placed} ${broughtIn("april", "2026-04-01", `${made("2026-04-03")} ; ${active}`)}
       ${revisionOf("entered", "ended", "", "2026-04-02T09:00:00Z", "EntrySessionStarted")}`,
      [],
    ],
    "a server that gives no date and repeats its answer": [
      pulls(["ended"]),
      [],
    ],
    "one whose answer changed back": [
      pulls(["ended", "active"]),
      ["no-basis", "ended", "active"],
    ],
    "one whose answer had changed back when the person judged": [
      pulls(["active", "active"], 3),
      [],
    ],
    "one whose answer changed back, and again": [
      pulls(["active", "ended"]),
      [],
    ],
    "a pull whose clock is discounted": [
      pulled(
        ":slow a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :pull ; prov:wasAttributedTo :person .",
      ),
      ["no-basis", "ended", "unknown"],
    ],
  });
});

test("the review compares a state by the last time it was seen, whichever document wrote a revision of its own (C5)", async () => {
  const states = `:asthma a cascade:ProblemOrDiagnosis . :person a prov:Person .
    ${revisionOf("active", "active", "", "2026-06-10T09:00:00Z", "Gathered")}
    ${revisionOf("ended", "ended", "prov:wasDerivedFrom :october ;", "2026-10-12T09:00:00Z", "DocumentCreated")}
    :october a prov:Entity ; ${made("2026-10-12")} .`;
  const september = `:activeAgain pav:lastUpdateOn ${time("2026-07-03T09:00:00Z")} .
    ${revisionOf("activeAgain", "active", "prov:wasDerivedFrom :september ;", "2026-09-20T09:00:00Z", "DocumentCreated")}
    :september a prov:Entity ; ${made("2026-09-20")} .`;
  await readsEach(reviewOf, {
    "seen once": [states, ["observed-later", "ended", "active"]],
    "seen again by a date its source gave": [states + september, []],
    "and entered by the person on a discounted clock": [
      `${states} ${september}
       :slow a cascade:HandEntrySession ; prov:startedAtTime ${time("2026-05-01T09:00:00Z")} .
       ${revisionOf("entered", "active", "prov:wasGeneratedBy :slow ;", "2026-05-01T09:00:00Z", "EntrySessionStarted")}
       :behind a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :slow ; prov:wasAttributedTo :person .`,
      ["no-basis", "entered", "ended"],
    ],
  });
});

test("a Before the person's own later entry of the state ended gives the entry no document's date (C2, C7)", async () => {
  const entered = `${TWO_STATES} ${placedOn("2026-03-01")}
    :session a cascade:HandEntrySession ; prov:startedAtTime ${time("2026-04-01T09:00:00Z")} .
    ${revisionOf("mine", "active", "prov:wasGeneratedBy :session ;", "2026-04-01T09:00:00Z", "EntrySessionStarted")}`;
  const discounted = `${entered}
    :slow a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :session ; prov:wasAttributedTo :person .`;
  assert.deepEqual(
    [
      await currentOf(entered),
      await currentOf(discounted),
      await reviewOf(discounted),
    ],
    [["asthma mine"], ["asthma mine"], ["no-basis", "mine", "ended"]],
  );
});
