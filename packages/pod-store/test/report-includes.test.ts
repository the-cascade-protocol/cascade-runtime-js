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
import { loadTurtle, workOutAll } from "./derived.js";
import { statementsOfCall } from "./statements-run.js";

type Loose = Record<string, unknown>;

const RESULT = "<http://purl.obolibrary.org/obo/RO_0002351>";

/** A lab result with a quantity, a flag and a code, and, with `range`, a reference range. */
const lab = (name: string, n: number, range = false) =>
  `:${name} a cascade:LaboratoryTestResult .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:testCode <http://loinc.org/rdf#${n}-1> ; cascade:resultQuantity :${name}Q ;
     cascade:resultInterpretationCode "H" , "A" ${range ? `; cascade:referenceRangeLow :${name}L ; cascade:referenceRangeHigh :${name}U` : ""} .
   :${name}Q cascade:writtenValue "${n}.5" ; cascade:unitText "mg/dl" .
   ${range ? `:${name}L cascade:writtenValue "1" ; cascade:unitText "mg/dl" . :${name}U cascade:writtenValue "9" ; cascade:ucumUnit "mg/dL" .` : ""}
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

/** A lab result that states a text and no code, flag or range. */
const text = (name: string) =>
  `:${name} a cascade:LaboratoryTestResult .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
     cascade:resultValueText "negative" ; cascade:resultUnitText "qual" .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;

const report = (name: string, links: string) =>
  `:${name} a cascade:DiagnosticReport .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:reportName "${name}" ;
     cascade:workflowStatus "final" ; cascade:reportEffectiveTime "2026-01-05T00:00:00Z"^^xsd:dateTime ${links} .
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
  it("gives each result the first report that names it, with its id, reference and name, and none for a result in no report", () => {
    const reports = items({ kind: "report", fields: ["id", "results"] });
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
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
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
        ref: expected["ref"],
        name: expected["name"],
      });
    }
    assert.equal(reported, 3);
  });

  it("names a result in two reports by the first of them by id", () => {
    const sodium = items({
      kind: "lab-result",
      fields: ["id"],
      include: ["report"],
    }).find((row) => row["name"] === "sodium") as Loose;
    const both = items({ kind: "report", fields: ["id", "results"] })
      .filter((one) =>
        ((one["results"] ?? []) as string[]).includes(String(sodium["id"])),
      )
      .map((one) => String(one["id"]))
      .sort();
    assert.equal(both.length, 2);
    assert.equal((sodium["report"] as Loose)["id"], both[0]);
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
      assert.deepEqual(Object.keys(whole).sort(), ["id", "name", "ref"]);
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

  it("runs two queries, the results and their references, for a page of any size, and one when none of its reports names a result", () => {
    const extra = (asked: object) =>
      statementsOfCall(store, (each) =>
        each.entries({ kind: "report", include: ["results"], ...asked }),
      ) -
      statementsOfCall(store, (each) =>
        each.entries({ kind: "report", ...asked }),
      );
    assert.equal(extra({ limit: 500 }), 2);
    assert.equal(extra({ q: "panel", limit: 1 }), 2);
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
        /^onsetDate is not a field include results gives: id, status, date, value, unit, flag, code, rangeLow, rangeLowUnit, rangeHigh, rangeHighUnit/,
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
