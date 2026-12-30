import assert from "node:assert/strict";
import { before, describe, it, test } from "node:test";
import type { Database } from "@cascade-runtime/runtime";
import {
  type EntrySummary,
  Facts,
  type PodStore,
  Reads,
} from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import type { Page } from "../src/paging.js";
import { ShortReferences } from "../src/short-references.js";
import { entryOf, fixtureStore, loadTurtle, workOutAll } from "./derived.js";
import { labsStore } from "./lab-results.js";
import { priyasPod } from "./priyas-pod.js";
import { statementsRead } from "./statements-run.js";

// Kestrel Harbor's C-CDA of Priya's (the vocabulary's conformance/priya-natarajan, E3) imported into a pod with no
// build. What the facts calls give is what the document says of each entry's lead: its potassium result of 4.1 mmol/l
// on 27 March 2025 (LOINC 2823-3), lisinopril 10 MG Oral Tablet from 15 June 2023 (RxNorm 314076, the translation of
// the formulary code the source selected) and amlodipine 5 MG Oral Tablet from 1 April 2025 (RxNorm 197361), both
// active, which rule L1 classes MedicationActive.

const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const ACTIVE = "https://ns.cascadeprotocol.org/cascade#MedicationActive";

describe("what a screen reads of each entry, from the store", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  it("gives the potassium result's value, unit and time", () => {
    const [potassium, ...more] = priya.index.facts.labResults();
    assert.equal(more.length, 0);
    assert.equal(
      potassium?.test,
      "Potassium [Moles/volume] in Serum or Plasma",
    );
    assert.ok(potassium?.code?.endsWith("2823-3"), potassium?.code);
    assert.equal(potassium?.value, "4.1");
    assert.equal(potassium?.unit, "mmol/l");
    assert.ok(potassium?.taken?.startsWith("2025-03-27"));
  });

  it("gives one test's series when asked by its code, and none for a code the pod has no result for", () => {
    const code = "http://loinc.org/rdf/2823-3";
    assert.equal(priya.index.facts.labResults({ code }).length, 1);
    assert.deepEqual(priya.index.facts.labResults({ code: `${code}-not` }), []);
  });

  it("gives each medication its RxNorm code, its L1 lifecycle and the day its use started", () => {
    const shown = priya.index.facts
      .medicationHistory()
      .map(({ medication, code, lifecycle, started }) => ({
        medication,
        code,
        lifecycle,
        started: started?.slice(0, 10),
      }));
    assert.deepEqual(shown, [
      {
        medication: "amlodipine 5 MG Oral Tablet",
        code: `${RXNORM}197361`,
        lifecycle: ACTIVE,
        started: "2025-04-01",
      },
      {
        medication: "lisinopril 10 MG Oral Tablet",
        code: `${RXNORM}314076`,
        lifecycle: ACTIVE,
        started: "2023-06-15",
      },
    ]);
  });

  it("gives a lab result's source as the hospital that wrote it, apart from the import and the document it came in", () => {
    const lead = priya.index.facts.labResults()[0]?.lead ?? "";
    const { from, writers, documents, activities } =
      priya.index.facts.recordFrom(lead);
    // The hospital is no label of an agent, but the name of its organization's record.
    assert.deepEqual(
      [from, writers.map(({ name }) => name), activities],
      [["C-CDA download"], ["Kestrel Harbor Hospital"], ["C-CDA download"]],
    );
    // The file's name and the day it was retrieved are written by no file import: the document is its content's name
    // and the time its source made it.
    assert.equal(documents.length, 1);
    assert.match(documents[0]?.id ?? "", /^ni:\/\/\/sha-256;/);
    // Beside what the document itself states in its header.
    const header = ["title", "language", "identifiers", "type", "custodian"];
    assert.deepEqual(
      Object.keys(documents[0] ?? {}).filter((key) => !header.includes(key)),
      ["id", "created"],
    );
  });

  it("names no table as joining an entry no matcher Same joined", () => {
    assert.deepEqual(priya.index.facts.joinedBy(), []);
  });
});

// The 2,000 results are built once, for the tests that read them.
let large: Promise<PodStore> | undefined;
const twoThousand = () => (large ??= labsStore(2000));

/** The plan of each statement prepared on `db` through `read` whose text holds `marker`, with no value bound. */
function plansOf(
  db: Database,
  marker: string,
  read: (spied: Database) => void,
): string[] {
  const asked: string[] = [];
  read(
    new Proxy(db, {
      get: (target, key) =>
        key === "prepare"
          ? (sql: string) => (asked.push(sql), target.prepare(sql))
          : Reflect.get(target, key).bind?.(target),
    }),
  );
  return asked
    .filter((sql) => sql.includes(marker))
    .map((sql) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...Array<null>(sql.split("?").length - 1).fill(null))
        .map((row) => String(row["detail"]))
        .join("\n"),
    );
}

test("lab results are read each with the value its shape gives", async () => {
  const store = await twoThousand();
  const [plan] = plansOf(
    store.db,
    "cascade:resultQuantity",
    (spied) => new Facts(spied),
  );
  // By the property alone SQLite walks every statement of it the pod holds, for each result.
  assert.ok(plan);
  assert.doesNotMatch(plan, /other_value/);
  const rows = new Facts(store.db).labResults();
  const shown = new Map(
    rows.map(({ lead, value, unit }) => [lead, { value, unit }]),
  );
  assert.equal(rows.length, 2000);
  assert.deepEqual(
    [4, 5, 6, 7].map((n) => shown.get(`urn:x:r${n}`)),
    [
      { value: "<4.5", unit: "mg/dl" },
      { value: "5:80", unit: undefined },
      { value: "6-15", unit: undefined },
      { value: "negative", unit: "qual" },
    ],
  );
  // That four times the results cost about four times as much is timed by the store timing job (test/time-reads.ts).
});

test("an entry list gives a result's value, unit and flag as the lab results do, and a term of it without scanning the pod", async () => {
  const store = await twoThousand();
  // By the property alone SQLite walks every statement of it the pod holds, for each field asked.
  const plans = plansOf(
    store.db,
    "other_subject",
    (spied) => new EntryCalls(spied),
  );
  assert.equal(plans.length, 3);
  for (const plan of plans) assert.doesNotMatch(plan, /other_value/);
  const calls = new EntryCalls(store.db);
  const every = (fields: string[]) => {
    const items: EntrySummary[] = [];
    let cursor: string | undefined;
    do {
      const page = calls.entries({
        kind: "lab-result",
        fields,
        limit: 500,
        cursor,
      });
      items.push(...(page.items as EntrySummary[]));
      cursor = page.next;
    } while (cursor !== undefined);
    return items;
  };
  const stated = every(["id", "value", "unit", "flag", "testName"]);
  const labs = new Map(
    new Facts(calls.db).labResults().map((lab) => [lab.entry, lab]),
  );
  assert.equal(stated.length, 2000);
  for (const item of stated) {
    const lab = labs.get(String(item["id"] ?? ""));
    assert.equal(item["value"], lab?.value);
    assert.equal(item["unit"], lab?.unit);
  }
  const quantity = stated.find(({ testName }) => testName === "Test 4");
  assert.equal(quantity?.["flag"], "H");
  assert.deepEqual(
    stated.find(({ testName }) => testName === "Test 5")?.["flag"],
    ["A", "N"],
  );
});

test("an entry list's codes are found from the page's entries, not from every statement of the code properties", async () => {
  const store = await twoThousand();
  // A page of 500 entries: with no statistics SQLite starts from `other` when it can, and tests the 500 for each
  // statement of the property the pod holds.
  const plans = plansOf(store.db, "other.predicate IN", (spied) =>
    new EntryCalls(spied).entries({
      kind: "lab-result",
      fields: ["codes"],
      limit: 500,
    }),
  );
  assert.equal(plans.length, 1);
  assert.match(plans[0] ?? "", /^SEARCH entry/);
  assert.doesNotMatch(plans[0] ?? "", /other_value/);
  const [first] = new EntryCalls(store.db).entries({
    kind: "lab-result",
    fields: ["codes"],
    limit: 1,
  }).items as EntrySummary[];
  assert.deepEqual(first?.["codes"], ["http://loinc.org/rdf#1000-1"]);
});

test("a record's source and a medication's own values are read by the subject, never by every statement of a property", async () => {
  const store = await twoThousand();
  // The document's author, and a label outside the activity and agent tables.
  const [where] = plansOf(store.db, "revision_activity", (spied) =>
    new Facts(spied).recordFrom("urn:x:r1"),
  );
  assert.ok(where);
  assert.match(where, /other_subject/);
  assert.doesNotMatch(where, /other_value/);
  // The writers of an entry session and the names they have are found by key too, never by a scan of a table.
  assert.match(where, /SEARCH role USING PRIMARY KEY/);
  assert.doesNotMatch(where, /SCAN (?!asked|said|CONSTANT ROW)/);
  const [medications] = plansOf(
    store.db,
    "cascade:medicationUseStartDate",
    (spied) => new Facts(spied),
  );
  assert.ok(medications);
  assert.match(medications, /other_subject/);
  assert.doesNotMatch(medications, /other_value/);
});

test("a record's arrival is the written time of its current revision, the one the ladder picks", async () => {
  // Three revisions of one allergy: the ladder picks the latest observed, which is neither the first nor the last
  // written. A record with no revision of its own has none, and so has a revision with no written time.
  const store = newPodStore();
  await loadTurtle(
    store,
    "allergy.ttl",
    `:subject a cascade:Subject .
     :a a cascade:AllergyOrIntolerance .
     :aV1 prov:specializationOf :a ; cascade:patient :subject ; cascade:substance "Peanut" .
     :aV2 prov:specializationOf :a ; cascade:patient :subject ; cascade:substance "Peanut" .
     :aV3 prov:specializationOf :a ; cascade:patient :subject ; cascade:substance "Peanut" .
     :aR1 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV1 ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-02-01T09:00:00Z"^^xsd:dateTime .
     :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ;
       cascade:observedAsOf "2026-03-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-03-02T09:00:00Z"^^xsd:dateTime .
     :aR3 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV3 ;
       cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-04-03T09:00:00Z"^^xsd:dateTime .
     :b a cascade:AllergyOrIntolerance .
     :bV1 prov:specializationOf :b ; cascade:patient :subject ; cascade:substance "Latex" .
     :bR1 a cascade:Revision ; cascade:revisionOf :b ; cascade:version :bV1 ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :bare a cascade:AllergyOrIntolerance .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const facts = new Facts(store.db);
  assert.deepEqual(
    ["urn:x:a", "urn:x:b", "urn:x:bare"].map(
      (iri) => facts.recordFrom(iri).arrived,
    ),
    ["2026-03-02T09:00:00Z", undefined, undefined],
  );
  // The value the record's history gives for its current revision.
  const read = new Reads(store.db).record("urn:x:a", { history: true });
  assert.equal(
    read?.revisions?.find(({ id }) => id === read.current?.revision)?.written,
    facts.recordFrom("urn:x:a").arrived,
  );
});

test("an entry list gives a report's results as the entries of the records it links, in one query for the page", async () => {
  // Two reports share the sodium result, whose entry holds two records; a third has no results; a link to a record the
  // pod does not hold gives none; a result's own list asks for nothing.
  const store = newPodStore();
  const RESULT = "<http://purl.obolibrary.org/obo/RO_0002351>";
  const lab = (
    name: string,
    test: string,
  ) => `:${name} a cascade:LaboratoryTestResult .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${test}" .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  const report = (
    name: string,
    links: string,
  ) => `:${name} a cascade:DiagnosticReport .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:reportName "${name}" ${links} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  await loadTurtle(
    store,
    "reports.ttl",
    `:subject a cascade:Subject .
     ${lab("glucose", "Glucose")}
     ${lab("sodium", "Sodium")}
     ${lab("sodiumAgain", "Sodium")}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :sodium , :sodiumAgain ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
     :person a prov:Person .
     ${report("panel", `; ${RESULT} :glucose , :sodium , :sodiumAgain`)}
     ${report("repeat", `; ${RESULT} :sodiumAgain , :nowhere`)}
     ${report("empty", "")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db);
  const entryOf = (record: string) =>
    String(
      (store.db
        .prepare("SELECT entry FROM entry_member WHERE record = ?")
        .get(`urn:x:${record}`) ?? {})["entry"],
    );
  const results = (page: Page<EntrySummary>) =>
    new Map(
      (page.items as EntrySummary[]).map((item) => [
        item.name,
        item["results"] as readonly string[] | undefined,
      ]),
    );
  // The statements the call runs, not the ones prepared: `EntryCalls` also prepares what `include: report` and `include: results`
  // run, which the call does not.
  const plans = statementsRead(store, (spied) =>
    results(
      new EntryCalls(spied).entries({ kind: "report", fields: ["results"] }),
    ),
  )
    .ran.filter(({ sql }) => sql.includes("RO_0002351"))
    .map(({ sql, values }) =>
      store.db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...values.map(() => null))
        .map((row) => String(row["detail"]))
        .join("\n"),
    );
  // One query for the page, which starts from its reports and reads each version's statements by the version.
  assert.equal(plans.length, 1);
  assert.match(plans[0] ?? "", /^SEARCH report USING PRIMARY KEY/);
  assert.doesNotMatch(plans[0] ?? "", /other_value|SCAN/);
  const listed = results(
    calls.entries({ kind: "report", fields: ["results"] }),
  );
  assert.deepEqual(
    [...(listed.get("panel") ?? [])].sort(),
    [entryOf("glucose"), entryOf("sodium")].sort(),
  );
  assert.deepEqual(listed.get("repeat"), [entryOf("sodiumAgain")]);
  assert.equal(listed.get("empty"), undefined);
  assert.equal(entryOf("sodium"), entryOf("sodiumAgain"));
  // Not asked, not read; asked of a kind that has none, not given.
  assert.equal(
    [...results(calls.entries({ kind: "report" })).values()].filter(Boolean)
      .length,
    0,
  );
  assert.equal(
    [
      ...results(
        calls.entries({ kind: "lab-result", fields: ["results"] }),
      ).values(),
    ].filter(Boolean).length,
    0,
  );
  // ... and not looked up: the same statements run as when it is not asked.
  const runs = (fields: string[]) => {
    const ran: string[] = [];
    const spied = new Proxy(store.db, {
      get: (target, key) =>
        key === "prepare"
          ? (sql: string) => {
              const statement = target.prepare(sql);
              return new Proxy(statement, {
                get: (each, name) => {
                  const member = Reflect.get(each, name);
                  if (typeof member !== "function") return member;
                  return name === "all" || name === "get"
                    ? (...bound: never[]) => (
                        ran.push(sql),
                        member.apply(each, bound)
                      )
                    : member.bind(each);
                },
              });
            }
          : Reflect.get(target, key).bind?.(target),
    });
    new EntryCalls(spied).entries({ kind: "lab-result", fields });
    return ran.length;
  };
  assert.equal(runs(["date", "results"]), runs(["date"]));
});

test("a lab result gives the bounds of its reference range with their units, one, both or none", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "ranges.ttl",
    `:subject a cascade:Subject .
     ${[
       [
         "both",
         `cascade:referenceRange [ cascade:referenceRangeLow [ cascade:writtenValue "3.50" ; cascade:unitText "mmol/l" ; cascade:ucumUnit "mmol/L" ] ;
          cascade:referenceRangeHigh [ cascade:writtenValue "5.1" ; cascade:ucumUnit "mmol/L" ] ]`,
       ],
       [
         "low",
         `cascade:referenceRange [ cascade:referenceRangeLow [ cascade:writtenValue "60" ; cascade:unitText "mg/dl" ] ]`,
       ],
       ["none", `cascade:resultUnitText "mmol/l"`],
     ]
       .map(
         ([name, range]) => `:${name} a cascade:LaboratoryTestResult .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "Test" ;
       cascade:resultQuantity [ cascade:writtenValue "4.1" ; cascade:unitText "mmol/l" ] ; ${range} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
       )
       .join("\n")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const labs = new Map(
    new Facts(store.db).labResults().map((lab) => [lab.lead, lab]),
  );
  const range = (name: string) => {
    const { value, unit, rangeLow, rangeLowUnit, rangeHigh, rangeHighUnit } =
      labs.get(`urn:x:${name}`) ?? {};
    return { value, unit, rangeLow, rangeLowUnit, rangeHigh, rangeHighUnit };
  };
  // A bound's unit is its unit as written, else its UCUM unit; a bound the source does not state is left out.
  assert.deepEqual(range("both"), {
    value: "4.1",
    unit: "mmol/l",
    rangeLow: "3.50",
    rangeLowUnit: "mmol/l",
    rangeHigh: "5.1",
    rangeHighUnit: "mmol/L",
  });
  assert.deepEqual(range("low"), {
    value: "4.1",
    unit: "mmol/l",
    rangeLow: "60",
    rangeLowUnit: "mg/dl",
    rangeHigh: undefined,
    rangeHighUnit: undefined,
  });
  assert.deepEqual(
    Object.keys(labs.get("urn:x:none") ?? {}).filter((key) =>
      key.startsWith("range"),
    ),
    [],
  );
});

test("a record's source gives its writers, documents and activities apart, beside the flat list of names", async () => {
  // A FHIR pull (the import is labelled "FHIR pull", its document has no label but the day it was pulled, its author is
  // the source's name), a C-CDA download (a labelled document by a hospital, retrieved twice), a family member's entry session, the patient's own, a model's
  // own, a person nothing names, and a record with no revision.
  const store = newPodStore();
  await loadTurtle(
    store,
    "sources.ttl",
    `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix dct: <http://purl.org/dc/terms/> .
     :subject a cascade:Subject .
     :hospital a prov:Organization ; rdfs:label "Riverside Pediatrics" .
     :mom a prov:Person ; rdfs:label "Maria" .
     :nobody a prov:Person .
     :bot a prov:SoftwareAgent ; rdfs:label "Helper model" .
     :pull a cascade:DocumentImport , prov:Activity ; rdfs:label "FHIR pull" .
     :pulled a prov:Entity ; prov:wasAttributedTo [ rdfs:label "Riverside Pediatrics" ] ;
       pav:retrievedOn "2026-12-13T00:00:00Z"^^xsd:dateTime .
     :download a cascade:DocumentImport , prov:Activity ; rdfs:label "C-CDA download" .
     :summary a prov:Entity ; rdfs:label "Discharge summary" ; prov:wasAttributedTo :hospital ;
       pav:retrievedFrom <https://portal.example/summary.xml> ;
       pav:retrievedOn "2025-03-05T10:00:00Z"^^xsd:dateTime , "2025-03-02T10:00:00Z"^^xsd:dateTime .
     :byMom a cascade:HandEntrySession , prov:Activity ; rdfs:label "entered by hand" ;
       prov:qualifiedAssociation [ prov:agent :mom ; prov:hadRole cascade:AuthorRole , cascade:RelatedPersonRole ] ,
         [ prov:agent :nobody ; prov:hadRole cascade:EntererRole ] .
     :byPatient a cascade:HandEntrySession , prov:Activity ; rdfs:label "entered by hand" ;
       prov:qualifiedAssociation [ prov:agent :subject ; prov:hadRole cascade:AuthorRole , cascade:PatientRole ] .
     :byModel a cascade:HandEntrySession , prov:Activity ; rdfs:label "entered by a model in its own name" ;
       prov:qualifiedAssociation [ prov:agent :bot ; prov:hadRole cascade:AuthorRole ] .
     :byNobody a cascade:HandEntrySession , prov:Activity ;
       prov:qualifiedAssociation [ prov:agent :nobody ; prov:hadRole cascade:AuthorRole ] .
     :hie a cascade:Organization ; rdfs:label "Regional HIE" .
     :tracker a prov:SoftwareAgent ; rdfs:label "Fitbit" .
     :tracked a prov:Entity ; prov:wasAttributedTo :tracker .
     :upload a prov:Activity .
     :visit a prov:Entity ; rdfs:label "Visit summary" ; dct:created "2023-05"^^xsd:gYearMonth ; prov:wasAttributedTo :hospital , :hie ; prov:wasGeneratedBy :upload .
     :upload prov:qualifiedAssociation [ prov:agent :hospital ; prov:hadRole cascade:AuthorRole ] ,
       [ prov:agent :hie ; prov:hadRole cascade:CustodianRole ] .
     :summary dct:created "2023-05-31T14:00:00-05:00"^^xsd:dateTime ; cascade:paddedDateTime :summaryPadded .
     :summaryPadded a cascade:PaddedDateTime ; cascade:paddedDateTimeProperty dct:created ; cascade:timeAsWritten "2023053114-0500" .
     :unsaid a prov:Activity .
     :loose a prov:Entity ; prov:wasAttributedTo :hospital , :hie ; prov:wasGeneratedBy :unsaid .
     :unsaid prov:qualifiedAssociation [ prov:agent :hie ; prov:hadRole cascade:TransmitterRole ] .
     ${[
       ["fhir", ":pulled", ":pull"],
       ["ccda", ":summary", ":download"],
       ["mom", undefined, ":byMom"],
       ["patient", undefined, ":byPatient"],
       ["model", undefined, ":byModel"],
       ["nobody", undefined, ":byNobody"],
       ["custodian", ":visit", ":download"],
       ["noAuthor", ":loose", ":download"],
       ["device", ":tracked", ":download"],
     ]
       .map(
         ([name, document, activity]) => `:${name} a cascade:Condition .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:conditionName "Eczema" .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       ${document === undefined ? "" : `prov:wasDerivedFrom ${document} ;`}
       prov:wasGeneratedBy ${activity} .`,
       )
       .join("\n")}
     :bare a cascade:Condition .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const facts = new Facts(store.db);
  const parts = (name: string) => {
    const { from, writers, documents, activities } = facts.recordFrom(
      `urn:x:${name}`,
    );
    return { from, writers, documents, activities };
  };
  // A Full Picture source line built from the writers alone names the hospital only. A pull's source is a blank node,
  // which has no stable name, so its writer is checked by its name.
  const pulled = parts("fhir");
  assert.deepEqual(
    pulled.writers.map(({ name, kind }) => [name, kind]),
    [["Riverside Pediatrics", null]],
  );
  assert.deepEqual(
    { ...pulled, writers: [] },
    {
      from: ["FHIR pull", "Riverside Pediatrics"],
      writers: [],
      documents: [{ id: "urn:x:pulled", retrieved: "2026-12-13T00:00:00Z" }],
      activities: ["FHIR pull"],
    },
  );
  assert.deepEqual(parts("ccda"), {
    from: ["C-CDA download", "Discharge summary", "Riverside Pediatrics"],
    writers: [
      {
        id: "urn:x:hospital",
        name: "Riverside Pediatrics",
        kind: "organization",
      },
    ],
    documents: [
      {
        id: "urn:x:summary",
        label: "Discharge summary",
        created: "2023-05-31T14:00:00-05:00",
        createdAsWritten: "2023053114-0500",
        retrieved: "2025-03-02T10:00:00Z",
        retrievedFrom: "https://portal.example/summary.xml",
      },
    ],
    activities: ["C-CDA download"],
  });
  // The person who said it is the writer, not the one who typed it, nor the session's label.
  assert.deepEqual(parts("mom"), {
    from: ["entered by hand"],
    writers: [{ id: "urn:x:mom", name: "Maria", kind: "person" }],
    documents: [],
    activities: ["entered by hand"],
  });
  assert.deepEqual(parts("patient"), {
    from: ["entered by hand"],
    writers: [{ id: "urn:x:subject", name: "the patient", kind: "person" }],
    documents: [],
    activities: ["entered by hand"],
  });
  assert.deepEqual(parts("model"), {
    from: ["entered by a model in its own name"],
    writers: [{ id: "urn:x:bot", name: "Helper model", kind: "software" }],
    documents: [],
    activities: ["entered by a model in its own name"],
  });
  // A document's custodian, the other organization its generation names, holds the document and did not write it; where
  // the generation names no author the document's attributions are all kept.
  assert.deepEqual(parts("custodian").writers, [
    {
      id: "urn:x:hospital",
      name: "Riverside Pediatrics",
      kind: "organization",
    },
  ]);
  assert.deepEqual(parts("custodian").documents, [
    { id: "urn:x:visit", label: "Visit summary", created: "2023-05" },
  ]);
  assert.deepEqual(parts("custodian").from, [
    "C-CDA download",
    "Visit summary",
    "Regional HIE",
    "Riverside Pediatrics",
  ]);
  assert.deepEqual(parts("noAuthor").writers, [
    { id: "urn:x:hie", name: "Regional HIE", kind: "organization" },
    {
      id: "urn:x:hospital",
      name: "Riverside Pediatrics",
      kind: "organization",
    },
  ]);
  // A device or app is a software writer, whatever its name says.
  assert.deepEqual(parts("device").writers, [
    { id: "urn:x:tracker", name: "Fitbit", kind: "software" },
  ]);
  // An agent nothing names is a writer with an id and no name.
  assert.deepEqual(parts("nobody"), {
    from: [],
    writers: [{ id: "urn:x:nobody", name: null, kind: "person" }],
    documents: [],
    activities: [],
  });
  assert.deepEqual(parts("bare"), {
    from: [],
    writers: [],
    documents: [],
    activities: [],
  });
});

test("a medication's lead gives every RxNorm code it carries, none of them selected, as a table query reads it", async () => {
  // tables/medication-classes-through-precise-ingredients.rq reads each code the lead's current version states.
  const store = newPodStore();
  await loadTurtle(
    store,
    "medication.ttl",
    `:subject a cascade:Subject .
     :lisinopril a cascade:PrescribedOrReportedMedication .
     :lisinoprilVersion prov:specializationOf :lisinopril ; cascade:patient :subject ;
       cascade:drugName "lisinopril 10 MG Oral Tablet" ; cascade:rxNormCode "314076" , "29046" .
     :lisinoprilRevision a cascade:Revision ; cascade:revisionOf :lisinopril ; cascade:version :lisinoprilVersion ;
       prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const codes = new Facts(store.db)
    .leadStatements(`${CASCADE}PrescribedOrReportedMedication`, [
      `${CASCADE}userSelectedCode`,
      `${CASCADE}rxNormCode`,
    ])
    .map(({ lead, value, literal }) => ({ lead, value, literal }));
  assert.deepEqual(codes, [
    { lead: "urn:x:lisinopril", value: "29046", literal: true },
    { lead: "urn:x:lisinopril", value: "314076", literal: true },
  ]);
});

test("a medication's status and start come from the members the entry takes them from, not from its lead alone", async () => {
  // An entered atorvastatin with no status (the lead, as the person entered it) joined with an active prescription
  // that states its start: status-sources.rq and date-sources.rq take both from the prescription, as `entries` does.
  const store = newPodStore();
  await loadTurtle(
    store,
    "medications.ttl",
    `:subject a cascade:Subject .
     :person a prov:Person .
     :entered a cascade:PrescribedOrReportedMedication .
     :enteredVersion prov:specializationOf :entered ; cascade:patient :subject ; cascade:drugName "Atorvastatin" .
     :enteredRevision a cascade:Revision ; cascade:revisionOf :entered ; cascade:version :enteredVersion ;
       prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime .
     :prescribed a cascade:PrescribedOrReportedMedication .
     :prescribedVersion prov:specializationOf :prescribed ; cascade:patient :subject ;
       cascade:drugName "atorvastatin 20 MG Oral Tablet" ; cascade:workflowStatus "active" ;
       cascade:medicationUseStartDate "2025-05-01"^^xsd:date .
     :prescribedRevision a cascade:Revision ; cascade:revisionOf :prescribed ; cascade:version :prescribedVersion ;
       prov:wasDerivedFrom :document ;
       prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :entered , :prescribed ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const shown = new Facts(store.db)
    .medicationHistory()
    .map(({ lead, status, lifecycle, started }) => ({
      lead,
      status,
      lifecycle,
      started,
    }));
  assert.deepEqual(shown, [
    {
      lead: "urn:x:entered",
      status: "active",
      lifecycle: ACTIVE,
      started: "2025-05-01",
    },
  ]);
  const [listed] = new EntryCalls(store.db).entries({
    kind: "medication",
    limit: 10,
  }).items;
  assert.equal(listed?.status, "active");
});

test("an entry's lead gives every test code it states, of any kind, as panel-results.rq reads it", async () => {
  // panel-results.rq reads each cascade:testCode of the lead's current version of any entry.
  const store = newPodStore();
  await loadTurtle(
    store,
    "results.ttl",
    `:subject a cascade:Subject .
     :glucose a cascade:LaboratoryTestResult .
     :glucoseVersion prov:specializationOf :glucose ; cascade:patient :subject ; cascade:testName "Glucose" ;
       cascade:testCode <http://loinc.org/rdf#2345-7> , <http://loinc.org/rdf#2339-0> .
     :glucoseRevision a cascade:Revision ; cascade:revisionOf :glucose ; cascade:version :glucoseVersion ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :weight a cascade:Observation .
     :weightVersion prov:specializationOf :weight ; cascade:patient :subject ; cascade:testName "Body weight" ;
       cascade:testCode <http://loinc.org/rdf#29463-7> .
     :weightRevision a cascade:Revision ; cascade:revisionOf :weight ; cascade:version :weightVersion ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const codes = new Facts(store.db)
    .leadStatements(undefined, [`${CASCADE}testCode`])
    .map(({ lead, value }) => [lead, value])
    .sort((a, b) => String(a).localeCompare(String(b)));
  assert.deepEqual(codes, [
    ["urn:x:glucose", "http://loinc.org/rdf#2339-0"],
    ["urn:x:glucose", "http://loinc.org/rdf#2345-7"],
    ["urn:x:weight", "http://loinc.org/rdf#29463-7"],
  ]);
});

test("a search for a name is case-blind beyond A to Z", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "medication.ttl",
    `:subject a cascade:Subject .
     :folate a cascade:PrescribedOrReportedMedication .
     :folateVersion prov:specializationOf :folate ; cascade:patient :subject ; cascade:drugName "Ácido fólico 5 mg" .
     :folateRevision a cascade:Revision ; cascade:revisionOf :folate ; cascade:version :folateVersion ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const found = (q: string) =>
    new EntryCalls(store.db)
      .entries({ kind: "medication", q, limit: 10 })
      .items.map(({ name }) => name);
  assert.deepEqual(found("ácido FÓLICO"), ["Ácido fólico 5 mg"]);
});

test("an entry's value the pod labels carries its label, as entry/What it shows gives ?valueLabel", async () => {
  // What it shows: OPTIONAL { ?value rdfs:label ?valueLabel }. The pod labels one of the two condition codes.
  const store = newPodStore();
  await loadTurtle(
    store,
    "conditions.ttl",
    `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
     :subject a cascade:Subject .
     :asthma a cascade:ProblemOrDiagnosis .
     :asthmaVersion prov:specializationOf :asthma ; cascade:patient :subject ; cascade:conditionName "Asthma" ;
       cascade:conditionCode <http://snomed.info/id/195967001> , <http://snomed.info/id/389145006> .
     :asthmaRevision a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :asthmaVersion ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     <http://snomed.info/id/389145006> rdfs:label "Allergic asthma" .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db);
  const [entry] = calls.entries({ kind: "condition", fields: ["id"] }).items;
  const labelled = calls
    .facts(entry!.id!)
    .filter(({ value }) => value.startsWith("http://snomed.info/"))
    .map(({ value, valueLabel }) => [value, valueLabel]);
  assert.deepEqual(labelled, [
    ["http://snomed.info/id/195967001", undefined],
    ["http://snomed.info/id/389145006", "Allergic asthma"],
  ]);
});

test("an entry's facts tell two dosages of one prescription apart by their node, in either order the pod holds them", async () => {
  // Two dosages each state one frequency: the facts give each its own node, so a reader can tell whose each is.
  for (const order of [
    [":dayD", ":nightD"],
    [":nightD", ":dayD"],
  ]) {
    const store = newPodStore();
    await loadTurtle(
      store,
      "dosages.ttl",
      `:subject a cascade:Subject .
       :rx a cascade:PrescribedOrReportedMedication .
       :rxV prov:specializationOf :rx ; cascade:patient :subject ; cascade:drugName "lisinopril" ;
         cascade:structuredDosage ${order.join(" , ")} .
       :rxR a cascade:Revision ; cascade:revisionOf :rx ; cascade:version :rxV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
       :dayD cascade:dosageRepeatFrequency 1 ; cascade:dosageDoseQuantity :dayD-q ;
         cascade:paddedDateTime :dayD-padded-dosageBoundsPeriodStart .
       :dayD-q cascade:writtenValue "10" ; cascade:unitText "mg" .
       :dayD-padded-dosageBoundsPeriodStart cascade:paddedDateTimeProperty cascade:dosageBoundsPeriodStart ;
         cascade:timeAsWritten "9:15 am" .
       :nightD cascade:dosageRepeatFrequency 2 .`,
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    const calls = new EntryCalls(store.db);
    const [entry] = calls.entries({ kind: "medication", fields: ["id"] }).items;
    const facts = calls.facts(entry!.id!);
    assert.deepEqual(
      facts
        .filter(({ field }) => field === `${CASCADE}dosageRepeatFrequency`)
        .map(({ value, node, part }) => [value, node, part])
        .sort(),
      [
        ["1", "urn:x:dayD", "structuredDosage"],
        ["2", "urn:x:nightD", "structuredDosage"],
      ],
    );
    assert.equal(
      facts.find(({ field }) => field === `${CASCADE}drugName`)?.node,
      undefined,
      "a value of the version itself is on no node",
    );
    // A node nested under a dosage gives its own values, under the slash path of the links' names and on its own node;
    // the link to it is no value.
    const nested = (
      all: { field: string; value: string; part?: string; node?: string }[],
    ) =>
      all
        .filter(({ part }) => part?.includes("/"))
        .map(({ field, value, part, node }) => [
          field.slice(CASCADE.length),
          value,
          part,
          node,
        ])
        .sort();
    const expected = [
      [
        "paddedDateTimeProperty",
        `${CASCADE}dosageBoundsPeriodStart`,
        "structuredDosage/paddedDateTime",
        "urn:x:dayD-padded-dosageBoundsPeriodStart",
      ],
      [
        "timeAsWritten",
        "9:15 am",
        "structuredDosage/paddedDateTime",
        "urn:x:dayD-padded-dosageBoundsPeriodStart",
      ],
      ["unitText", "mg", "structuredDosage/dosageDoseQuantity", "urn:x:dayD-q"],
      [
        "writtenValue",
        "10",
        "structuredDosage/dosageDoseQuantity",
        "urn:x:dayD-q",
      ],
    ];
    assert.deepEqual(nested(facts), expected);
    assert.equal(
      facts.some(({ field }) =>
        [`${CASCADE}dosageDoseQuantity`, `${CASCADE}paddedDateTime`].includes(
          field,
        ),
      ),
      false,
      "a link to a nested node is no value",
    );
    assert.deepEqual(
      new EntryCalls(store.db)
        .entries({ kind: "medication", fields: ["id"], include: ["members"] })
        .items.flatMap(
          (item) =>
            (
              item as unknown as {
                members: { fields: { node?: string }[] }[];
              }
            ).members,
        )
        .flatMap(({ fields }) => fields.flatMap(({ node }) => node ?? []))
        .sort(),
      [
        "urn:x:dayD",
        "urn:x:dayD-padded-dosageBoundsPeriodStart",
        "urn:x:dayD-padded-dosageBoundsPeriodStart",
        "urn:x:dayD-q",
        "urn:x:dayD-q",
        "urn:x:nightD",
      ],
      "include: members' fields carry the node too",
    );
  }
});

test("a matcher's assertion is held as the judgment it asserts, so that a retraction of it can be proposed", async () => {
  // The fixture's :twoMembersUnderRules1 asserts :twoMembers, a Same of :b1 and :b2; nothing retracts it.
  const store = await fixtureStore(
    "a-matcher-judgment-joins-its-members-to-the-least",
  );
  assert.deepEqual(
    new Facts(store.db).judgment("urn:x:twoMembersUnderRules1"),
    {
      verdict: `${CASCADE}Same`,
      members: ["urn:x:b1", "urn:x:b2"],
      retracted: false,
    },
  );
});

test("a record is held for a model's judgment when it has a current version, and a revision is held as itself", async () => {
  // A record the pod types but holds no revision of has no current version (C2): a model's judgment of it is refused.
  const store = newPodStore();
  await loadTurtle(
    store,
    "conditions.ttl",
    `:subject a cascade:Subject .
     :asthma a cascade:ProblemOrDiagnosis .
     :asthmaVersion prov:specializationOf :asthma ; cascade:patient :subject ; cascade:conditionName "Asthma" .
     :asthmaRevision a cascade:Revision ; cascade:revisionOf :asthma ; cascade:version :asthmaVersion ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :bare a cascade:ProblemOrDiagnosis .`,
  );
  workOutAll(store);
  const facts = new Facts(store.db);
  assert.deepEqual(
    ["urn:x:asthma", "urn:x:asthmaRevision", "urn:x:bare", "urn:x:none"].map(
      (iri) => facts.holds(iri),
    ),
    [true, true, false, false],
  );
});

test("a variant interpretation gives when it was issued and when it took effect as two facts, neither filled from the other", async () => {
  const store = newPodStore();
  const interpretation = (name: string, says: string) =>
    `:${name} a cascade:VariantInterpretation .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:subjectVariant :variant ;
       cascade:acmgClassification "Pathogenic" ; ${says} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  await loadTurtle(
    store,
    "variants.ttl",
    `:subject a cascade:Subject .
     :variant a cascade:GeneticVariantFinding .
     :variantV prov:specializationOf :variant ; cascade:patient :subject ; cascade:geneSymbol "BRCA2" .
     :variantR a cascade:Revision ; cascade:revisionOf :variant ; cascade:version :variantV ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     ${interpretation("issued", 'dct:issued "2025-05-05T00:00:00Z"^^xsd:dateTime')}
     ${interpretation("effective", 'cascade:variantInterpretationDate "2024-04-04"^^xsd:date')}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  assert.deepEqual(
    new Facts(store.db)
      .variantReports()
      .map(({ report, issued, effective }) => ({ report, issued, effective })),
    [
      {
        report: entryOf(store, "urn:x:issued"),
        issued: "2025-05-05T00:00:00Z",
        effective: undefined,
      },
      {
        report: entryOf(store, "urn:x:effective"),
        issued: undefined,
        effective: "2024-04-04",
      },
    ],
  );
  const members = new EntryCalls(store.db)
    .entries({
      kind: "variant-interpretation",
      sort: "name",
      limit: 5,
      include: ["members"],
    })
    .items.flatMap(
      (row) =>
        (row as unknown as { members: Record<string, unknown>[] }).members,
    )
    .map(({ record, issued, effective }) => ({ record, issued, effective }))
    .sort((a, b) => String(a.record).localeCompare(String(b.record)));
  assert.deepEqual(members, [
    { record: "urn:x:effective", issued: undefined, effective: "2024-04-04" },
    {
      record: "urn:x:issued",
      issued: "2025-05-05T00:00:00Z",
      effective: undefined,
    },
  ]);
});

test("a medication's, a note's and a planned act's row says what its date is, and no other row does", async () => {
  const store = newPodStore();
  const record = (name: string, cls: string, says: string) =>
    `:${name} a cascade:${cls} .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  await loadTurtle(
    store,
    "dates.ttl",
    `:subject a cascade:Subject .
     ${record("m", "PrescribedOrReportedMedication", 'cascade:drugName "Ibuprofen" ; cascade:medicationUseTime "2026-01-05"^^xsd:date')}
     ${record("c", "ProblemOrDiagnosis", 'cascade:conditionName "Gout" ; cascade:onsetDate "2026-01-05"^^xsd:date')}
     ${record("p", "MedicalProcedure", 'cascade:procedureName "Colonoscopy" ; cascade:planned true ; cascade:plannedTime "2027-01-05"^^xsd:date')}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db);
  // Asked for `date`: a medication's row has none by default.
  const shown = (kind: string) => {
    const [row] = calls.entries({ kind, fields: ["date"], limit: 5 })
      .items as unknown as { date?: string; dateBasis?: string }[];
    return [row?.date, row?.dateBasis];
  };
  assert.deepEqual(shown("medication"), ["2026-01-05", "use-time"]);
  assert.deepEqual(shown("procedure"), ["2027-01-05", "planned-time"]);
  assert.deepEqual(shown("condition"), ["2026-01-05", undefined]);
});
