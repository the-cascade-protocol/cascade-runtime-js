import assert from "node:assert/strict";
import { before, describe, it, mock } from "node:test";
import type { StoreRuleList, StoreTables } from "@cascade-runtime/runtime";
import { StoreHeld } from "../src/held.js";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore } from "../src/node.js";
import { fixtureStore, loadTurtle, PREFIXES, workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";

// A pod of one allergy with two revisions, the later from a document and the earlier from another, one condition entered
// by hand, and a table series of which the pod's own files describe two versions, the second revising the first.
// What the store holds gives each record's current revision (C2), the documents a judgment names its members by
// (naming.feature: a Same names the document each member was shown from), and the version the pod names (M10).

const POD = `
:allergy a cascade:AllergyRecord .
:allergyV1 prov:specializationOf :allergy .
:allergyV2 prov:specializationOf :allergy .
:allergyR1 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV1 ;
  prov:wasDerivedFrom :first ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:allergyR2 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV2 ; prov:wasRevisionOf :allergyR1 ;
  prov:wasDerivedFrom :second ; cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime .
:condition a cascade:ConditionRecord .
:conditionV prov:specializationOf :condition .
:conditionR a cascade:Revision ; cascade:revisionOf :condition ; cascade:version :conditionV .
:series a cascade:ReferenceSeries .
:table1 prov:specializationOf :series .
:table2 prov:specializationOf :series ; prov:wasRevisionOf :table1 .
`;

describe("what the store kept beside a pod gives a step", () => {
  let held: StoreHeld;
  before(async () => {
    const store = newPodStore();
    await loadTurtle(store, "records.ttl", POD);
    workOutAll(store);
    held = new StoreHeld(store);
  });

  it("gives a record the documents of its current revision, a revision its own, and one entered by hand none", () => {
    assert.deepEqual(
      held.shownFrom(["urn:x:allergy", "urn:x:allergyR1", "urn:x:condition"]),
      new Map([
        ["urn:x:allergy", new Set(["urn:x:second"])],
        ["urn:x:allergyR1", new Set(["urn:x:first"])],
        ["urn:x:condition", new Set()],
      ]),
    );
  });

  it("leaves out a name that is neither a record nor a revision", () => {
    assert.deepEqual(held.shownFrom(["urn:x:allergyV1"]), new Map());
  });

  it("names of each series the version the pod's files describe that none of them revises", () => {
    assert.deepEqual(
      held.namedVersions(),
      new Map([["urn:x:series", ["urn:x:table2"]]]),
    );
  });
});

// M1: the matcher takes an arrival once a matcher run is informed by it that names each judgment of whose the records it
// brought are: none, for a record that names the subject. An import, a session of hand entry, a connect to a server and a sync are arrivals; a sync brought what the acts it names generated. One whose records are neither the
// subject's (a version naming the subject as its patient) nor a server's brought nothing the matcher takes (M2).
const ARRIVALS = `
:me a cascade:Subject .
:labs a cascade:LaboratoryTestResult .
:labsV prov:specializationOf :labs ; cascade:patient :me .
:server a cascade:Server .
:serverV prov:specializationOf :server .
:other a cascade:ProblemOrDiagnosis .
:otherV prov:specializationOf :other .
:labsR a cascade:Revision ; cascade:revisionOf :labs ; cascade:version :labsV ; prov:wasRevisionOf :taken ;
  prov:wasGeneratedBy :late .
:taken a cascade:Revision ; cascade:revisionOf :labs ; cascade:version :labsV ; prov:wasGeneratedBy :done .
:serverR a cascade:Revision ; cascade:revisionOf :server ; cascade:version :serverV ; prov:wasGeneratedBy :elsewhere .
:otherR a cascade:Revision ; cascade:revisionOf :other ; cascade:version :otherV ; prov:wasGeneratedBy :typed .
:late a cascade:DocumentImport ; prov:startedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .
:done a cascade:DocumentImport ; prov:startedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
:sync a cascade:SyncFromAnotherWriter ; prov:wasInformedBy :elsewhere ;
  prov:startedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
:elsewhere a prov:Activity .
:typed a cascade:HandEntrySession ; prov:startedAtTime "2026-01-15T00:00:00Z"^^xsd:dateTime .
:run a cascade:MatcherRun ; prov:wasInformedBy :done .
`;

describe("the arrivals the matcher has not taken", () => {
  it("lists, oldest first, each arrival no matcher run is informed by that brought the subject's or a server's records", async () => {
    const store = newPodStore();
    await loadTurtle(store, "acts.ttl", ARRIVALS);
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).notTaken(), [
      "urn:x:sync",
      "urn:x:late",
    ]);
  });

  it("lists an entry said on a day no one knows, which has no start, until its run", async () => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "entry.ttl",
      `:me a cascade:Subject , prov:Person .
:rash a cascade:ProblemOrDiagnosis .
:rashV prov:specializationOf :rash ; cascade:patient :me .
:rashR a cascade:Revision ; cascade:revisionOf :rash ; cascade:version :rashV ; prov:wasGeneratedBy :typed .
:typed a cascade:HandEntrySession ; cascade:valueAbsentForReason :noDay .
:noDay cascade:absentValueProperty prov:startedAtTime ; cascade:absentReason "unknown" .`,
    );
    workOutAll(store);
    const held = new StoreHeld(store);
    assert.deepEqual(held.notTaken(), ["urn:x:typed"]);
    await loadTurtle(
      store,
      "run.ttl",
      ":run a cascade:MatcherRun ; prov:wasInformedBy :typed .",
    );
    workOutAll(store);
    assert.deepEqual(held.notTaken(), []);
  });

  it("is owed a match while one waits, asked again after each file taken in and after one undone", async () => {
    const store = newPodStore();
    const held = new StoreHeld(store);
    assert.equal(held.matchOwed(), false);
    await loadTurtle(store, "acts.ttl", ARRIVALS);
    workOutAll(store);
    assert.equal(held.matchOwed(), true);
    const runs = await parsed(
      `${PREFIXES} :run2 a cascade:MatcherRun ; prov:wasInformedBy :late , :sync .`,
      "run.ttl",
    );
    store.undone(() => {
      store.load("run.ttl", runs);
      assert.equal(held.matchOwed(), false);
    });
    // As many files as the undone one left, and no run among them.
    await loadTurtle(store, "more.ttl", ":more a prov:Activity .");
    assert.equal(held.matchOwed(), true);
    store.load("run.ttl", runs);
    assert.equal(held.matchOwed(), false);
  });
});

// M1, #976: a matcher run names the judgments of whose the records it took are: prov:used each About, NotAbout and
// ImportedFor that stands, and prov:wasInfluencedBy each retraction of a NotAbout, since nothing uses an entity once it is
// invalidated (PROV-O). What makes a record the subject's may be said after the run, one patient of an import at a time,
// and taken back and said again. One import, :export, brought a record of each of two hospitals' profiles and one that
// names no patient, and its run took the first hospital's.
const PERSON = `:me a cascade:Subject , prov:Person .`;
const judged = (verdict: string) => (name: string, member: string) =>
  `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; cascade:subject :me ; prov:hadMember :${member} ;
     prov:wasAttributedTo :me ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`;
const about = judged("About");
const notAbout = judged("NotAbout");
const retracted = (name: string, judgment: string) =>
  `:${name} a prov:Activity ; prov:wasAssociatedWith :me ; prov:invalidated :${judgment} .`;
const ran = (name: string, by: string, ...used: string[]) =>
  `:${name} a cascade:MatcherRun ; prov:wasInformedBy :${by} ${used.map((each) => `; prov:used :${each}`).join(" ")} .`;
const influenced = (name: string, ...by: string[]) =>
  `:${name} ${by.map((each) => `prov:wasInfluencedBy :${each}`).join(" ; ")} .`;
const record = (name: string, patient: string, first: string) =>
  `:${name} a cascade:ProblemOrDiagnosis . :${name}V prov:specializationOf :${name} ${patient} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ; prov:wasGeneratedBy :${first} ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
const EXPORT = `${PERSON}
:export a cascade:DocumentImport ; prov:startedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
${record("first", "; cascade:patient :north", "export")}
${record("second", "; cascade:patient :south", "export")}
${record("nameless", "", "export")}
${about("aboutNorth", "north")}`;

describe("an import whose records become the subject's after its matcher run", () => {
  /** What is owed after each file is taken in, in turn. */
  const owedAfter = async (...files: string[]): Promise<string[][]> => {
    const store = newPodStore();
    const held = new StoreHeld(store);
    const owed: string[][] = [];
    for (const [at, file] of files.entries()) {
      await loadTurtle(store, `${at}.ttl`, file);
      workOutAll(store);
      assert.equal(held.matchOwed(), held.notTaken().length > 0);
      owed.push(held.notTaken().map((iri) => iri.slice("urn:x:".length)));
    }
    return owed;
  };

  it("is owed for each patient claimed since, until a run names that claim", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT,
        ran("run1", "export", "aboutNorth"),
        about("aboutSouth", "south"),
        ran("run2", "export", "aboutSouth"),
      ),
      [["export"], [], ["export"], []],
    );
  });

  it("is owed when a run named nothing and a profile is claimed since, and not while none is", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT.replace(about("aboutNorth", "north"), ""),
        ran("run1", "export"),
        about("aboutNorth", "north"),
      ),
      [[], [], ["export"]],
    );
  });

  it("is owed when a person names the import for the subject, until a run names that naming", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT,
        ran("run1", "export", "aboutNorth"),
        judged("ImportedFor")("named", "export"),
        ran("run2", "export", "named"),
      ),
      [["export"], [], ["export"], []],
    );
  });

  it("is not owed while a claim is taken back, and is once it is made again, since other records may have come between", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT,
        ran("run1", "export", "aboutNorth"),
        retracted("undo", "aboutNorth"),
        about("aboutNorthAgain", "north"),
        ran("run2", "export", "aboutNorthAgain"),
      ),
      [["export"], [], [], ["export"], []],
    );
  });

  it("is owed once a person's NotAbout is taken back, which the claim before it then outlives, until a run names the retraction", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT,
        ran("run1", "export", "aboutNorth"),
        notAbout("notNorth", "north"),
        retracted("undo", "notNorth"),
        ran("run2", "export", "aboutNorth"),
        influenced("run2", "undo"),
      ),
      [["export"], [], [], ["export"], ["export"], []],
    );
  });

  it("is settled by the run the store gives for it, however often two patients were claimed and taken back", async () => {
    const store = newPodStore();
    const held = new StoreHeld(store);
    let files = 0;
    const take = async (turtle: string) => {
      await loadTurtle(store, `${files++}.ttl`, turtle);
      workOutAll(store);
    };
    /** Files the act of the run the store gives, and answers what it named. */
    const run = async () => {
      const { used, influencedBy, informed } = await held.match(
        "urn:x:export",
        () => Promise.resolve(undefined),
        vocabulary.layout,
      );
      const [names, by] = [used, influencedBy].map((all) =>
        all.map((iri) => iri.slice("urn:x:".length)),
      ) as [string[], string[]];
      const name = `run${files}`;
      await take(
        `${ran(name, "export", ...names)} ${by.length === 0 ? "" : influenced(name, ...by)}`,
      );
      assert.equal(held.matchOwed(), false, name);
      return { names, by, informed };
    };
    await take(EXPORT);
    assert.deepEqual(await run(), {
      names: ["aboutNorth"],
      by: [],
      informed: false,
    });
    await take(
      `${retracted("undo1", "aboutNorth")} ${notAbout("notNorth", "north")} ${about("aboutSouth", "south")}`,
    );
    assert.deepEqual(await run(), {
      names: ["aboutSouth"],
      by: [],
      informed: false,
    });
    await take(`${retracted("undo2", "aboutSouth")}`);
    assert.equal(held.matchOwed(), false);
    await take(
      `${retracted("undo3", "notNorth")} ${about("north2", "north")} ${about("south2", "south")}`,
    );
    assert.equal(held.matchOwed(), true);
    assert.deepEqual(await run(), {
      names: ["north2", "south2"],
      by: ["undo3"],
      informed: false,
    });
    assert.equal((await run()).informed, true);
  });

  it("is owed when a later import's version of a record names a claimed patient no run took", async () => {
    assert.deepEqual(
      await owedAfter(
        EXPORT,
        ran("run1", "export", "aboutNorth"),
        about("aboutEast", "east"),
        `:later a cascade:DocumentImport ; prov:startedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .
         :moved prov:specializationOf :second ; cascade:patient :east .
         :movedR a cascade:Revision ; cascade:revisionOf :second ; cascade:version :moved ; prov:wasRevisionOf :secondR ;
           prov:wasGeneratedBy :later ; cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime .
         ${ran("run2", "later")}`,
        ran("run3", "export", "aboutEast"),
      ),
      [["export"], [], [], ["export"], []],
    );
  });

  it("has only the records claimed since taken by a run made because it is owed, and all of them by one that names it", async () => {
    const store = newPodStore();
    const took = async (owedOnly: boolean) => {
      workOutAll(store);
      const run = await new StoreHeld(store).match(
        "urn:x:export",
        () => Promise.resolve(undefined),
        vocabulary.layout,
        undefined,
        owedOnly,
      );
      return [run.used, run.informed];
    };
    await loadTurtle(store, "0.ttl", EXPORT);
    assert.deepEqual(await took(true), [["urn:x:aboutNorth"], false]);
    await loadTurtle(store, "1.ttl", ran("run1", "export", "aboutNorth"));
    assert.deepEqual(await took(true), [["urn:x:aboutNorth"], true]);
    await loadTurtle(store, "2.ttl", about("aboutSouth", "south"));
    assert.deepEqual(await took(true), [["urn:x:aboutSouth"], false]);
    assert.deepEqual(await took(false), [
      ["urn:x:aboutNorth", "urn:x:aboutSouth"],
      false,
    ]);
    await loadTurtle(store, "3.ttl", ran("run2", "export", "aboutSouth"));
    assert.deepEqual(await took(true), [
      ["urn:x:aboutNorth", "urn:x:aboutSouth"],
      true,
    ]);
  });

  it("is taken by the run of a sync that brought it, which is never owed in its place", async () => {
    const sync = `:sync a cascade:SyncFromAnotherWriter ; prov:wasInformedBy :export ;
      prov:startedAtTime "2026-01-02T00:00:00Z"^^xsd:dateTime . ${ran("run2", "sync", "aboutNorth")}`;
    assert.deepEqual(
      await owedAfter(
        `${EXPORT} ${ran("run1", "export")}`,
        sync,
        about("aboutSouth", "south"),
        ran("run3", "sync", "aboutSouth"),
      ),
      [["export"], [], ["export"], []],
    );
  });
});

describe("a record's current version with files the store does not hold yet", () => {
  it("is the ladder's pick over them too, and leaves what the store holds, and what it knows of it, as it was (C2)", async () => {
    const store = newPodStore();
    await loadTurtle(store, "records.ttl", POD);
    workOutAll(store);
    const held = new StoreHeld(store);
    const later = {
      path: "later.ttl",
      triples: await parsed(
        `${PREFIXES}
        :allergyV3 prov:specializationOf :allergy .
        :allergyR3 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV3 ;
          prov:wasRevisionOf :allergyR2 ; prov:wasDerivedFrom :third ;
          cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
        "later.ttl",
      ),
    };
    const loads = store.loads;
    assert.deepEqual(
      held.currentWith(["urn:x:allergy"], [later]),
      new Map([["urn:x:allergy", "urn:x:allergyV3"]]),
    );
    assert.deepEqual(
      held.currentOf(["urn:x:allergy"]),
      new Map([["urn:x:allergy", "urn:x:allergyV2"]]),
    );
    assert.equal(store.loads, loads);
    // No revision the store holds is derived from :third, so a file describing it gives it no document row.
    await loadTurtle(store, "third.ttl", `:third :says "third" .`);
    assert.deepEqual(
      store.db
        .prepare("SELECT iri FROM document WHERE iri = 'urn:x:third'")
        .all(),
      [],
    );
  });
});

// M7: a matcher Same applied one version of a series; once the pod names another, that Same counts on what the version
// it names finds. A Same whose every assertion a release retracted counts on nothing. The Same also cites the version
// of a record it joined, which has another version since: a record is no reference series, so that one is never named.
const USED = `
:series a cascade:ReferenceSeries .
:table1 prov:specializationOf :series .
:table2 prov:specializationOf :series ; prov:wasRevisionOf :table1 .
:allergy a cascade:AllergyOrIntolerance .
:allergyV1 prov:specializationOf :allergy .
:allergyV2 prov:specializationOf :allergy .
:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  prov:wasDerivedFrom :table1 , :allergyV1 .
:asserted a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :same .
:other a cascade:ReferenceSeries .
:otherTable prov:specializationOf :other .
:retracted a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  prov:wasDerivedFrom :otherOld .
:otherOld prov:specializationOf :other .
:otherTable prov:wasRevisionOf :otherOld .
:gone a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :retracted .
:release a prov:Activity ; prov:invalidated :gone .
`;

describe("the versions a pod names over those its matcher's Sames used", () => {
  it("names the series' named version for a Same an assertion still keeps, and none for one retracted (M7)", async () => {
    const store = newPodStore();
    await loadTurtle(store, "used.ttl", USED);
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).namedOverUsed(), ["urn:x:table2"]);
  });
});

// N15: the matcher's judgments under a rule, each assertion of one that no act invalidates, with its rule list version.
const ASSERTED = `
:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  cascade:matcherRule :r1 .
:standing a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :same ; cascade:assertedUnderRuleListVersion :list2 .
:retracted a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :same ; cascade:assertedUnderRuleListVersion :list1 .
:release a prov:Activity ; prov:invalidated :retracted .
:other a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ;
  cascade:matcherRule :r2 .
:otherAsserted a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :other ; cascade:assertedUnderRuleListVersion :list2 .
`;

describe("the standing assertions of the matcher's judgments under some rules", () => {
  it("gives each assertion no act invalidates of a judgment under a rule asked, with its rule and rule list version (N15)", async () => {
    const store = newPodStore();
    await loadTurtle(store, "judgments.ttl", ASSERTED);
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).standingAssertions(["urn:x:r1"]), [
      { assertion: "urn:x:standing", rule: "urn:x:r1", version: "urn:x:list2" },
    ]);
  });
});

describe("whether an act in a snapshot's ancestry filed findings no person answered", () => {
  it("is true of the findings of a pull whose clock was behind, and false of those the person acknowledged", async () => {
    const held = new StoreHeld(await fixtureStore("a-clock-found-behind"));
    assert.deepEqual(
      [
        "provenance/imports/sk/skewed-pull.ttl",
        "provenance/imports/ea/earlier-skewed-pull.ttl",
      ].map((path) => held.filedUnanswered("urn:x:skewedPullSnapshot", [path])),
      [true, false],
    );
  });
});

describe("the profiles held back", () => {
  it("are those a person's About stands against a counting NotAbout of no later NotAbout of that person (M2a)", async () => {
    const held = new StoreHeld(
      await fixtureStore(
        "a-profile-judged-both-about-and-not-about-is-held-back",
      ),
    );
    assert.deepEqual(held.heldBackProfiles(), [
      "urn:x:claimedAgain",
      "urn:x:threePeople",
      "urn:x:twoParents",
    ]);
  });
});

describe("the patient profiles an act named", () => {
  it("are the patients the versions of the revisions it generated name, and not another act's", async () => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "records.ttl",
      `:a a cascade:AllergyRecord . :aV prov:specializationOf :a ; cascade:patient :p1 .
:aR a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV ; prov:wasGeneratedBy :import .
:b a cascade:AllergyRecord . :bV prov:specializationOf :b ; cascade:patient :p2 .
:bR a cascade:Revision ; cascade:revisionOf :b ; cascade:version :bV ; prov:wasGeneratedBy :import .
:c a cascade:AllergyRecord . :cV prov:specializationOf :c ; cascade:patient :p3 .
:cR a cascade:Revision ; cascade:revisionOf :c ; cascade:version :cV ; prov:wasGeneratedBy :later .`,
    );
    workOutAll(store);
    assert.deepEqual(new StoreHeld(store).patientsNamedBy("urn:x:import"), [
      "urn:x:p1",
      "urn:x:p2",
    ]);
  });
});

describe("the sources of the subject's records", () => {
  it("names the server a document names, else who it is attributed to by label or by the name its record states (M2)", async () => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "records.ttl",
      `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix foaf: <http://xmlns.com/foaf/0.1/> .
:me a cascade:Subject .
:a a cascade:AllergyRecord . :aV prov:specializationOf :a ; cascade:patient :me .
:aR a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV ; prov:wasDerivedFrom :pulled .
:b a cascade:AllergyRecord . :bV prov:specializationOf :b ; cascade:patient :me .
:bR a cascade:Revision ; cascade:revisionOf :b ; cascade:version :bV ; prov:wasDerivedFrom :report .
:c a cascade:AllergyRecord . :cV prov:specializationOf :c ; cascade:patient :me .
:cR a cascade:Revision ; cascade:revisionOf :c ; cascade:version :cV ; prov:wasDerivedFrom :letter .
:d a cascade:AllergyRecord . :dV prov:specializationOf :d ; cascade:patient :stranger .
:dR a cascade:Revision ; cascade:revisionOf :d ; cascade:version :dV ; prov:wasDerivedFrom :elsewhere .
:pulled a prov:Entity ; cascade:serverBaseUrl "https://fhir.example/r4" .
:report a prov:Entity ; prov:wasAttributedTo :lab .
:lab a prov:Organization ; rdfs:label "Northwind Genetics" .
:letter a prov:Entity ; prov:wasAttributedTo :clinic .
:clinicV prov:specializationOf :clinic ; foaf:name "Harbor Clinic" .
:elsewhere a prov:Entity ; cascade:serverBaseUrl "https://other.example/r4" .`,
    );
    workOutAll(store);
    const { servers, authors } = new StoreHeld(store).sourcesOf();
    assert.deepEqual(
      { servers, authors: [...authors].sort() },
      {
        servers: ["https://fhir.example/r4"],
        authors: ["Harbor Clinic", "Northwind Genetics"],
      },
    );
  });
});

describe("a record's revisions as the ladder reads them", () => {
  it("leaves out a revision that names no version, which current-revisions.rq can never make current (C1)", async () => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "revisions.ttl",
      `:allergy a cascade:AllergyOrIntolerance .
       :allergyV1 prov:specializationOf :allergy .
       :allergyR1 a cascade:Revision ; cascade:revisionOf :allergy ; cascade:version :allergyV1 .
       :allergyR2 a cascade:Revision ; cascade:revisionOf :allergy .`,
    );
    workOutAll(store);
    assert.deepEqual(
      new StoreHeld(store)
        .revisionsOf(["urn:x:allergy"])
        .revisions.map(({ revision, version }) => [revision, version]),
      [["urn:x:allergyR1", "urn:x:allergyV1"]],
    );
  });
});

describe("whether the store holds a version seen at the source's change time, which a document that gives it again adds nothing to", () => {
  let held: StoreHeld;
  before(async () => {
    const store = newPodStore();
    const at = (day: string) => `"${day}T09:00:00Z"^^xsd:dateTime`;
    const revision = (name: string, day: string, basis: string) =>
      `:${name} a cascade:Condition . :${name}V prov:specializationOf :${name} .
       :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ; pav:lastUpdateOn ${at(day)} ;
         cascade:observedAsOf ${at(day)} ; cascade:observedAsOfBasis cascade:${basis} .`;
    const state = (day: string) =>
      `[ a cascade:RepeatedState ; cascade:version :undatedV ; pav:lastUpdateOn ${at(day)} ]`;
    await loadTurtle(
      store,
      "records.ttl",
      `${revision("undated", "2026-04-01", "ObservedFromSourceChanged")}
       ${revision("dated", "2026-04-01", "ObservedFromDocumentCreated")}
       ${revision("both", "2026-04-01", "ObservedFromDocumentCreated")}
       :pull a prov:Entity ; cascade:repeatsState :bothR , ${state("2026-04-20")} .
       :summary a prov:Entity ; dct:created ${at("2026-05-01")} ; cascade:repeatsState :datedR , ${state("2026-04-25")} .`,
    );
    held = new StoreHeld(store);
  });

  for (const [what, version, day, seen] of [
    ["a revision ranked by it", "undated", "2026-04-01", true],
    ["a state an undated document repeated", "undated", "2026-04-20", true],
    ["no state at that time", "undated", "2026-04-21", false],
    ["a state only a dated document repeated", "undated", "2026-04-25", false],
    ["a revision ranked by its document", "dated", "2026-04-01", false],
    [
      "a revision ranked by its document that an undated one repeated",
      "both",
      "2026-04-01",
      true,
    ],
  ] as const)
    it(`${seen ? "holds" : "does not hold"} it by ${what} (A10)`, () => {
      assert.equal(
        held.seenChanged(`urn:x:${version}V`, `${day}T09:00:00Z`),
        seen,
      );
    });
});

describe("the matcher a store's held state runs for a step", () => {
  const tables: StoreTables = {
    index: [],
    rows: () => Promise.resolve(undefined),
  };
  /** The rule list as a run reads it: one list for a version, whoever asks. */
  const listed = (version: string) => {
    const list: StoreRuleList = { version, rules: [] };
    return () => Promise.resolve(list);
  };
  const stored = async () => {
    const store = newPodStore();
    await loadTurtle(store, "acts.ttl", ARRIVALS);
    workOutAll(store);
    return store;
  };

  it("works the everyday lens's check out at the first match of each session, and not again in it under the rule list version and tables it was worked out under (M7)", async () => {
    const store = await stored();
    const worked = mock.method(PodMatcher.prototype, "recheck");
    try {
      const held = new StoreHeld(store);
      const match = (session: StoreHeld, version: string) =>
        session.match("urn:x:done", listed(version), vocabulary.layout, tables);
      await match(held, "urn:x:rules1");
      assert.equal(worked.mock.callCount(), 1, "a session's first match");
      await match(held, "urn:x:rules1");
      assert.equal(worked.mock.callCount(), 1, "the same session, as it was");
      await match(held, "urn:x:rules2");
      assert.equal(worked.mock.callCount(), 2, "another rule list version");
      await match(new StoreHeld(store), "urn:x:rules2");
      assert.equal(worked.mock.callCount(), 3, "a later session's first match");
    } finally {
      worked.mock.restore();
    }
  });

  it("is prepared once for the rule list and tables it runs, not for each step", async () => {
    const store = await stored();
    let prepared = 0;
    const counting = new Proxy(store, {
      get: (target, key) =>
        key === "db"
          ? new Proxy(target.db, {
              get: (db, name) =>
                name === "prepare"
                  ? (sql: string) => (prepared++, db.prepare(sql))
                  : (
                      Reflect.get(db, name) as { bind(to: unknown): unknown }
                    ).bind(db),
            })
          : ((
              Reflect.get(target, key) as { bind?(to: unknown): unknown }
            ).bind?.(target) ?? Reflect.get(target, key)),
    });
    const held = new StoreHeld(counting);
    const rules = listed("urn:x:rules1");
    const match = () =>
      held.match("urn:x:done", rules, vocabulary.layout, tables);
    await match();
    const first = prepared;
    prepared = 0;
    await match();
    assert.ok(prepared < first / 2, `${prepared} statements, after ${first}`);
  });

  it("runs again after a step that made its temporary tables was undone", async () => {
    const store = await stored();
    const held = new StoreHeld(store);
    const rules = listed("urn:x:rules1");
    const match = () =>
      held.match("urn:x:done", rules, vocabulary.layout, tables);
    await assert.rejects(
      store.step(async () => {
        await match();
        throw new Error("the step is refused");
      }),
      /refused/,
    );
    await match();
  });
});
