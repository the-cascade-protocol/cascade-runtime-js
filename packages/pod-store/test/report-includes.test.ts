import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { PodStore } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type IncludeAsked,
  newPodStore,
} from "../src/node.js";
import { Facts } from "../src/index.js";
import { keepNegatives } from "../src/negatives.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";
import { statementsOfCall } from "./statements-run.js";

type Loose = Record<string, unknown>;

const RESULT = "<http://purl.obolibrary.org/obo/RO_0002351>";

/** A lab result with a quantity, a flag and a code, and, with `range`, a reference range. */
const lab = (name: string, n: number, range = false) =>
  `:${name} a cascade:LaboratoryTestResult .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:testCode <http://loinc.org/rdf#${n}-1> ; cascade:resultQuantity :${name}Q ;
     cascade:resultInterpretationCode "H" , "A" ${range ? `; cascade:referenceRange :${name}Range` : ""} .
   :${name}Q cascade:writtenValue "${n}.5" ; cascade:unitText "mg/dl" .
   ${range ? `:${name}Range cascade:referenceRangeLow :${name}L ; cascade:referenceRangeHigh :${name}U . :${name}L cascade:writtenValue "1" ; cascade:unitText "mg/dl" . :${name}U cascade:writtenValue "9" ; cascade:ucumUnit "mg/dL" .` : ""}
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

/** A lab result that states a text and no code, flag or range. */
const text = (name: string) =>
  `:${name} a cascade:LaboratoryTestResult .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:resultValueText "negative" ; cascade:resultUnitText "qual" .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const report = (name: string, links: string, day = "2026-01-05") =>
  `:${name} a cascade:DiagnosticReport .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:reportName "${name}" ;
     cascade:workflowStatus "final" ; cascade:reportEffectiveTime "${day}T00:00:00Z"^^xsd:dateTime ${links} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const WORDS = [
  "value",
  "unit",
  "flag",
  "code",
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
];

let store: PodStore;
let calls: EntryCalls;
let facts: Facts;

// Glucose (with a range) and the text result are in one report; sodium, whose entry holds two records, is in two; one
// result is in no report; one report names a record the pod does not hold, and one names none.
before(async () => {
  store = newPodStore();
  await loadTurtle(
    store,
    "reports.ttl",
    `:subject a cascade:Subject .
     ${lab("glucose", 1000, true)}
     ${lab("sodium", 2000)}
     ${lab("sodiumAgain", 2000, true)}
     ${text("pregnancy")}
     ${lab("alone", 3000)}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :sodium , :sodiumAgain ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
     :person a prov:Person .
     ${report("panel", `; ${RESULT} :glucose , :sodium , :sodiumAgain , :pregnancy`)}
     ${report("repeat", `; ${RESULT} :sodiumAgain , :nowhere`)}
     ${report("empty", "")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  calls = new EntryCalls(store.db);
  facts = new Facts(store.db);
});

const items = (asked: object): Loose[] =>
  calls.entries({ limit: 500, ...asked } as never).items as unknown as Loose[];

describe("include: report gives a result its report, as the report pages' results lists do", () => {
  it("gives each result the newest report that names it, with its id, date, reference and name, and none for a result in no report", () => {
    const reports = items({
      kind: "report",
      fields: ["id", "date", "results"],
    });
    const labs = items({
      kind: "lab-result",
      fields: ["id"],
      include: ["report"],
    });
    assert.equal(labs.length, 4, "sodium and sodiumAgain are one entry");
    let reported = 0;
    for (const lab of labs) {
      const [expected] = reports
        .filter((one) =>
          ((one["results"] ?? []) as string[]).includes(String(lab["id"])),
        )
        .sort(
          (a, b) =>
            String(b["date"]).localeCompare(String(a["date"])) ||
            String(b["id"]).localeCompare(String(a["id"])),
        );
      if (expected === undefined) {
        assert.equal(
          lab["report"],
          undefined,
          `${lab["name"]} is in no report`,
        );
        continue;
      }
      reported++;
      assert.deepEqual(lab["report"], {
        id: expected["id"],
        date: expected["date"],
        ref: expected["ref"],
        name: expected["name"],
      });
    }
    assert.equal(reported, 3);
  });

  it("gives only the fields asked, and entry(id) gives what entries does", () => {
    const some = items({
      kind: "lab-result",
      include: [{ name: "report", fields: ["status", "date"] }],
    });
    const all = items({ kind: "lab-result", include: ["report"] });
    for (const [at, row] of some.entries()) {
      const shown = row["report"] as Loose | undefined;
      const whole = all[at]?.["report"] as Loose | undefined;
      assert.equal(shown === undefined, whole === undefined);
      if (shown === undefined || whole === undefined) continue;
      assert.deepEqual(
        Object.keys(shown).sort(),
        ["date", "name", "ref", "status"].sort(),
      );
      assert.deepEqual(Object.keys(whole).sort(), [
        "date",
        "id",
        "name",
        "ref",
      ]);
    }
    for (const row of items({
      kind: "lab-result",
      fields: ["id"],
      include: ["report"],
    }))
      assert.deepEqual(
        (
          calls.entry(String(row["id"]), {
            include: ["report"],
          }) as unknown as Loose
        )["report"],
        row["report"],
      );
  });

  it("runs two queries, the reports and their references, for a page of any size, and one when none of its results is in a report", () => {
    const extra = (asked: object) =>
      statementsOfCall(store, (each) =>
        each.entries({ kind: "lab-result", include: ["report"], ...asked }),
      ) -
      statementsOfCall(store, (each) =>
        each.entries({ kind: "lab-result", ...asked }),
      );
    assert.equal(extra({ limit: 500 }), 2);
    assert.equal(extra({ q: "glucose", limit: 1 }), 2);
    assert.equal(extra({ q: "alone", limit: 1 }), 1);
  });
});

describe("include: results gives a report its results, as the result pages' columns and labResults do", () => {
  it("gives each report the entries it names, in the order of the results list, each with the value, unit, flag, code and range its row and labResults give, and none for a report with none", () => {
    const reports = items({
      kind: "report",
      fields: ["id"],
      include: ["results"],
    });
    assert.ok(reports.length === 3);
    const lists = new Map(
      items({ kind: "report", fields: ["id", "results"] }).map((row) => [
        row["id"],
        row["results"] as string[] | undefined,
      ]),
    );
    const rows = new Map(
      items({
        kind: "lab-result",
        fields: ["id", ...WORDS.filter((word) => word !== "code")],
      }).map((row) => [row["id"], row]),
    );
    const labs = new Map(
      facts.labResults().map((row) => [row.entry, row as unknown as Loose]),
    );
    let shown = 0;
    for (const report of reports) {
      const listed = lists.get(report["id"]);
      const given = report["results"] as Loose[] | undefined;
      assert.deepEqual(
        given?.map((one) => one["id"]),
        listed,
        String(report["name"]),
      );
      for (const one of given ?? []) {
        shown++;
        const row = rows.get(one["id"]) as Loose;
        const lab = labs.get(String(one["id"])) as Loose;
        assert.equal(one["name"], row["name"]);
        assert.equal(one["ref"], row["ref"]);
        assert.equal(one["kind"], "lab-result");
        for (const word of WORDS.filter((each) => each !== "code")) {
          assert.deepEqual(one[word], row[word], word);
          if (word !== "flag")
            assert.equal(
              one[word],
              lab[word],
              `${word} as labResults gives it`,
            );
        }
        assert.equal(one["code"], lab["code"], "code");
      }
    }
    assert.equal(shown, 4, "three in panel, one in repeat");
    const empty = reports.find((row) => row["name"] === "empty") as Loose;
    assert.equal(empty["results"], undefined);
  });

  it("gives the text result no code, flag or range, and a record the pod does not hold nothing", () => {
    const repeat = items({ kind: "report", include: ["results"] }).find(
      (row) => row["name"] === "repeat",
    ) as Loose;
    const given = repeat["results"] as Loose[];
    assert.equal(given.length, 1, "the record the pod does not hold is absent");
    const panel = items({ kind: "report", include: ["results"] }).find(
      (row) => row["name"] === "panel",
    ) as Loose;
    const text = (panel["results"] as Loose[]).find(
      (one) => one["name"] === "pregnancy",
    ) as Loose;
    assert.equal(text["value"], "negative");
    assert.equal(text["unit"], "qual");
    for (const word of ["code", "flag", "rangeLow", "rangeHigh"])
      assert.equal(text[word], undefined, word);
  });

  it("gives only the fields asked, and a result is the same entry either way", () => {
    const some = items({
      kind: "report",
      include: [{ name: "results", fields: ["value", "code"] }],
    });
    const all = items({ kind: "report", include: ["results"] });
    for (const [at, row] of some.entries())
      for (const [each, one] of ((row["results"] ?? []) as Loose[]).entries()) {
        assert.deepEqual(
          Object.keys(one).sort(),
          ["code", "name", "ref", "value"]
            .filter((key) => one[key] !== undefined)
            .sort(),
        );
        const whole = (all[at]?.["results"] as Loose[])[each] as Loose;
        assert.equal(one["value"], whole["value"]);
        assert.equal(one["code"], whole["code"]);
      }
    const none = items({
      kind: "report",
      include: [{ name: "results", fields: [] }],
    });
    for (const row of none)
      for (const one of (row["results"] ?? []) as Loose[])
        assert.deepEqual(Object.keys(one).sort(), ["name", "ref"]);
  });

  it("is given by entry(id) as entries gives it, and to no entry of another kind", () => {
    const rows = items({
      kind: "report",
      fields: ["id"],
      include: ["results"],
    });
    for (const row of rows)
      assert.deepEqual(
        (
          calls.entry(String(row["id"]), {
            include: ["results"],
          }) as unknown as Loose
        )["results"],
        row["results"],
      );
    for (const row of items({ kind: "lab-result", include: ["results"] }))
      assert.equal(row["results"], undefined);
  });

  it("runs four queries, the results, their references and two for what their records disagree on, for a page of any size, and one when none of its reports names a result", () => {
    const extra = (asked: object) =>
      statementsOfCall(store, (each) =>
        each.entries({ kind: "report", include: ["results"], ...asked }),
      ) -
      statementsOfCall(store, (each) =>
        each.entries({ kind: "report", ...asked }),
      );
    assert.equal(extra({ limit: 500 }), 4);
    assert.equal(extra({ q: "panel", limit: 1 }), 4);
    assert.equal(extra({ q: "empty", limit: 1 }), 1);
  });
});

describe("report and results are includes that take a fields list of the words each gives", () => {
  it("refuses a word an include does not give, a results field beside the results include, each for its own reason", () => {
    const refused = (include: unknown, fields?: string[]) => () =>
      calls.entries({
        include: include as IncludeAsked[],
        ...(fields === undefined ? {} : { fields }),
      });
    const table: [() => unknown, RegExp][] = [
      [
        refused([{ name: "report", fields: ["value"] }]),
        /^value is not a field include report gives: id, status, date/,
      ],
      [
        refused([{ name: "results", fields: ["onsetDate"] }]),
        /^onsetDate is not a field include results gives: id, kind, status, date, value, unit, flag, flagMeaning, code, rangeLow, rangeLowUnit, rangeHigh, rangeHighUnit/,
      ],
      [
        refused([{ name: "results", fields: "value" }]),
        /fields must be a list of field names/,
      ],
      [
        refused([{ name: "report", fields: ["id"] }, "report"]),
        /include report is named twice, and one of them has fields/,
      ],
      [
        refused(["results"], ["results"]),
        /include results gives each result's entry in results: leave results out of fields/,
      ],
    ];
    for (const [read, message] of table)
      assert.throws(read, (error: unknown) => {
        assert.ok(error instanceof Refusal);
        assert.match((error as Error).message, message);
        return true;
      });
  });
});

/** A result that is no lab: an observation, with a quantity and no code. */
const observation = (name: string) =>
  `:${name} a cascade:Observation .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:resultQuantity :${name}Q .
   :${name}Q cascade:writtenValue "61" ; cascade:unitText "bpm" .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

describe("a result in several reports is shown in the newest, and a report gives every kind of result it names", () => {
  let dated: PodStore;
  let datedCalls: EntryCalls;

  // `a` is in `r1` (the newest) and `r2`, `b` in `s1` and `s2` (the newest), so that whichever way the entries' ids
  // sort, one of them is not in the report first by id; `c` is in two reports of one day, which the larger id wins.
  before(async () => {
    dated = newPodStore();
    await loadTurtle(
      dated,
      "dated.ttl",
      `:subject a cascade:Subject .
       ${lab("a", 1000)} ${lab("b", 2000)} ${lab("c", 3000)} ${observation("pulse")}
       ${report("r1", `; ${RESULT} :a`, "2026-03-01")}
       ${report("r2", `; ${RESULT} :a , :c , :pulse`, "2026-02-01")}
       ${report("s1", `; ${RESULT} :b`, "2026-01-01")}
       ${report("s2", `; ${RESULT} :b , :c`, "2026-02-01")}`,
    );
    workOutAll(dated);
    new EntryRows(dated.db).workOutAll();
    datedCalls = new EntryCalls(dated.db);
  });

  const datedItems = (asked: object): Loose[] =>
    datedCalls.entries({ limit: 500, ...asked } as never)
      .items as unknown as Loose[];

  it("gives the report that is newest by its date, and of two of one day the larger id, not the first by id", () => {
    const idOf = (name: string) =>
      String(
        (
          datedItems({ kind: "report", fields: ["id"] }).find(
            (row) => row["name"] === name,
          ) as Loose
        )["id"],
      );
    const reportOf = (name: string) =>
      (
        datedItems({ kind: "lab-result", include: ["report"] }).find(
          (row) => row["name"] === name,
        ) as Loose
      )["report"] as Loose;
    // The entries' ids are digests, so the fixture is checked to be one where the newest report is not first by id for
    // one of the two results.
    assert.ok(
      idOf("r1") > idOf("r2") || idOf("s2") > idOf("s1"),
      "the newest report of `a` or of `b` is not the first by id",
    );
    assert.equal(reportOf("a")["name"], "r1");
    assert.equal(reportOf("a")["date"], "2026-03-01T00:00:00Z");
    assert.equal(reportOf("b")["name"], "s2");
    assert.equal(reportOf("b")["date"], "2026-02-01T00:00:00Z");
    assert.equal(reportOf("c")["id"], [idOf("r2"), idOf("s2")].sort()[1]);
  });

  it("gives each result of a report its kind, an observation as an observation and a lab as a lab-result", () => {
    const r2 = datedItems({ kind: "report", include: ["results"] }).find(
      (row) => row["name"] === "r2",
    ) as Loose;
    const kinds = new Map(
      (r2["results"] as Loose[]).map((one) => [one["name"], one["kind"]]),
    );
    assert.deepEqual([...kinds].sort(), [
      ["a", "lab-result"],
      ["c", "lab-result"],
      ["pulse", "observation"],
    ]);
    const pulse = (r2["results"] as Loose[]).find(
      (one) => one["name"] === "pulse",
    ) as Loose;
    assert.equal(pulse["value"], "61");
    assert.equal(pulse["unit"], "bpm");
    assert.equal(pulse["code"], undefined);
  });
});

describe("a report that got a new version gives its current name and date to its results, as a store made whole does", () => {
  const first = () =>
    `:subject a cascade:Subject .
     ${lab("glucose", 1000)} ${lab("sodium", 2000)}
     :panel a cascade:DiagnosticReport .
     :panelV1 prov:specializationOf :panel ; cascade:patient :subject ; cascade:reportName "Old panel" ;
       cascade:reportEffectiveTime "2026-01-05T00:00:00Z"^^xsd:dateTime ; ${RESULT} :glucose , :sodium .
     :panelR1 a cascade:Revision ; cascade:revisionOf :panel ; cascade:version :panelV1 ;
       cascade:observedAsOf "2026-01-06T00:00:00Z"^^xsd:dateTime .`;
  // The new version drops sodium, renames the report and moves its date.
  const second = `:panelV2 prov:specializationOf :panel ; cascade:patient :subject ; cascade:reportName "New panel" ;
       cascade:reportEffectiveTime "2026-04-09T00:00:00Z"^^xsd:dateTime ; ${RESULT} :glucose .
     :panelR2 a cascade:Revision ; cascade:revisionOf :panel ; cascade:version :panelV2 ;
       cascade:observedAsOf "2026-04-10T00:00:00Z"^^xsd:dateTime ; cascade:follows :panelR1 .`;

  const read = (store: PodStore) => {
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    const each = new EntryCalls(store.db);
    const labs = each.entries({
      kind: "lab-result",
      include: ["report"],
      limit: 50,
    }).items as unknown as Loose[];
    const reports = each.entries({
      kind: "report",
      include: ["results"],
      limit: 50,
    }).items as unknown as Loose[];
    return { labs, reports };
  };

  it("names the current version's name and date on a result, and the results of the current version on the report", async () => {
    const stepwise = newPodStore();
    await loadTurtle(stepwise, "first.ttl", first());
    read(stepwise);
    await loadTurtle(stepwise, "second.ttl", second);
    const whole = newPodStore();
    await loadTurtle(whole, "first.ttl", first());
    await loadTurtle(whole, "second.ttl", second);
    const now = read(stepwise);
    const expected = read(whole);
    const glucose = now.labs.find((row) => row["name"] === "glucose") as Loose;
    assert.equal((glucose["report"] as Loose)["name"], "New panel");
    assert.equal((glucose["report"] as Loose)["date"], "2026-04-09T00:00:00Z");
    assert.equal(
      now.labs.find((row) => row["name"] === "sodium")?.["report"],
      undefined,
      "the current version no longer names sodium",
    );
    assert.deepEqual(
      (now.reports[0]?.["results"] as Loose[]).map((one) => one["name"]),
      ["glucose"],
    );
    assert.deepEqual(now, expected);
  });
});

describe("a report's category says it is pathology's, and its results are its parts whatever their codes", () => {
  const observation = (name: string, says: string) =>
    `:${name} a cascade:Observation .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ; ${says} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  const LOCAL = 'cascade:testCodeInOtherSystem "GROSS"^^<urn:oid:1.2.3>';
  const HL7 = "http://terminology.hl7.org/CodeSystem/v2-0074";
  const CATEGORIES = [
    ["SP", HL7],
    ["PAT", HL7],
    ["CP", HL7],
    ["LP7839-6", "http://loinc.org"],
  ] as const;
  const of = (code: string, system: string) =>
    `; cascade:reportCategory "${code}"^^<${system}>`;
  // An ECG's report code: the category decides over it.
  const ECG = "; cascade:reportCode <http://loinc.org/rdf/11524-6>";
  let pathology: PodStore;
  before(async () => {
    pathology = newPodStore();
    keepNegatives(pathology.db, meanings.negatives);
    await loadTurtle(
      pathology,
      "pathology.ttl",
      `:subject a cascade:Subject .
       ${CATEGORIES.map(
         ([code, system]) => `
         ${observation(`part of ${code}`, LOCAL).replaceAll(`:part of ${code}`, `:part${code}`)}
         ${report(`report${code}`, `${of(code, system)} ${ECG} ; ${RESULT} :part${code}`)}`,
       ).join("\n")}
       ${observation("blood", LOCAL)}
       ${report("panelOfLab", `${of("LAB", HL7)} ; ${RESULT} :blood`)}
       ${observation("withdrawn", LOCAL)}
       ${report("cancelledPathology", `${of("SP", HL7)} ; cascade:statedAbsent true ; ${RESULT} :withdrawn`)}
       :skin a cascade:Specimen .
       :skinV prov:specializationOf :skin ; cascade:patient :subject ; cascade:specimenTypeText "Skin" ;
         cascade:specimenCollectedTime "2026-01-04"^^xsd:date ; cascade:workflowStatus "available" .
       :skinR a cascade:Revision ; cascade:revisionOf :skin ; cascade:version :skinV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
       ${observation(
         "margin",
         `${LOCAL} ; cascade:observationMethodText "Frozen section" ; cascade:bodySiteCode <http://snomed.info/id/368208006> ;
         cascade:resultInterpretationText "Clear" , "Final"`,
       )}
       ${observation("ownSpecimen", `${LOCAL} ; cascade:specimen :elsewhere`)}
       ${report("biopsy", `${of("SP", HL7)} ; ${RESULT} :margin , :ownSpecimen ; cascade:specimen :skin ; cascade:basedOn :order ; cascade:media :biopsyM`)}
       :biopsyM cascade:mediaComment "Slide 1" ; cascade:mediaLink "https://hospital.example/slide-1" .`,
    );
    workOutAll(pathology);
    new EntryRows(pathology.db).workOutAll();
  });

  const inClass = (kind: string, word: string) =>
    new EntryCalls(pathology.db)
      .entries({ kind, class: word, sort: "name", limit: 500 })
      .items.map(({ name }) => name);

  for (const [code] of CATEGORIES)
    it(`${code}, whatever the report's own code`, () => {
      assert.ok(inClass("report", "pathology").includes(`report${code}`));
      assert.ok(!inClass("report", "ecg").includes(`report${code}`));
      assert.ok(
        inClass("lab-result", "pathology-section").includes(`part of ${code}`),
      );
    });

  it("no other category does, nor a report that says no", () => {
    assert.ok(inClass("report", "other").includes("panelOfLab"));
    const parts = inClass("lab-result", "pathology-section");
    assert.ok(!parts.includes("blood"));
    assert.ok(!parts.includes("withdrawn"));
    assert.ok(inClass("lab-result", "other").includes("withdrawn"));
  });

  it("gives a result its method, body site and flag words, and its own specimen, else its report's, naming the report; a report its order and images", () => {
    const memberOf = (kind: string, q: string): Loose =>
      (
        new EntryCalls(pathology.db).entries({
          kind,
          q,
          include: ["members"],
        }).items as unknown as { members: Loose[] }[]
      )[0]?.members[0] ?? {};
    const margin = memberOf("lab-result", "margin");
    assert.deepEqual(margin["method"], { text: "Frozen section" });
    assert.deepEqual(margin["bodySite"], {
      codes: ["http://snomed.info/id/368208006"],
    });
    assert.deepEqual(margin["interpretationTexts"], ["Clear", "Final"]);
    const [skin, ...others] = margin["specimens"] as Loose[];
    assert.equal(others.length, 0);
    assert.deepEqual(
      [skin?.["record"], skin?.["type"], skin?.["collected"], skin?.["report"]],
      ["urn:x:skin", { text: "Skin" }, "2026-01-04", "urn:x:biopsy"],
    );
    // Its own is named though the pod holds no such record, and its report's is not given beside it.
    assert.deepEqual(memberOf("lab-result", "ownSpecimen")["specimens"], [
      { record: "urn:x:elsewhere" },
    ]);
    const biopsy = memberOf("report", "biopsy");
    assert.deepEqual(biopsy["basedOn"], [{ record: "urn:x:order" }]);
    assert.deepEqual(biopsy["media"], [
      {
        node: "urn:x:biopsyM",
        comment: "Slide 1",
        link: "https://hospital.example/slide-1",
      },
    ]);
    const [entry] = new EntryCalls(pathology.db).entries({
      kind: "specimen",
      fields: ["date", "status"],
    }).items as unknown as Loose[];
    assert.deepEqual(
      [entry?.["name"], entry?.["date"], entry?.["status"]],
      ["Skin", "2026-01-04", "available"],
    );
  });

  it("gives an observation the lab results list holds the report that names it", () => {
    const [blood] = new EntryCalls(pathology.db).entries({
      kind: "lab-result",
      q: "blood",
      include: ["report"],
    }).items as unknown as { report?: Loose }[];
    assert.equal(blood?.report?.["name"], "panelOfLab");
  });
});
