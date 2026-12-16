import assert from "node:assert/strict";
import { before, test } from "node:test";
import { Reads, type PodStore } from "../src/index.js";
import { EntryCalls, EntryRows } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { ShortReferences } from "../src/short-references.js";
import { labsStore } from "./lab-results.js";
import { medicationsStore } from "./medications-store.js";
import {
  statementsOfCall,
  statementsRead,
  statementsRun,
} from "./statements-run.js";

// The budgets of the reads a screen makes on a pod of 2,197 entries, held on stores of that size: the fastest of five
// runs after two that warm the statements and the compiler. A loaded machine only slows a run, so the fastest is kept.
const fastest = (read: () => unknown): number => {
  read();
  read();
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    read();
    times.push(performance.now() - started);
  }
  return Math.min(...times);
};

let labs: PodStore;
let ranged: PodStore;
let sharing: PodStore;
before(async () => {
  labs = await labsStore(2000);
  new ShortReferences(labs.db).workOut(0);
  ranged = await labsStore(2000, { ranges: true });
  new ShortReferences(ranged.db).workOut(0);
  sharing = await medicationsStore(75, { sharing: true });
});

test("a page of 50 medication entries with every include takes under 20 ms", async () => {
  const store = await medicationsStore(200);
  const calls = new EntryCalls(store.db);
  const took = fastest(
    () =>
      calls.entries({
        kind: "medication",
        limit: 50,
        include: ["lead", "members", "history", "from"],
      }).items,
  );
  assert.ok(took < 20, `${took.toFixed(1)} ms`);
});

test("500 lab result entries with value, unit and flag take under 40 ms", async () => {
  const calls = new EntryCalls(labs.db);
  const took = fastest(
    () =>
      calls.entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag"],
        limit: 500,
      }).items,
  );
  assert.ok(took < 40, `${took.toFixed(1)} ms`);
});

test("review of 2,700 pairs of medications that share a code takes under 60 ms", async () => {
  const reads = new Reads(sharing.db);
  const items = reads.review();
  assert.ok(items.length >= 2700, `${items.length} items`);
  const took = fastest(() => reads.review());
  assert.ok(took < 60, `${took.toFixed(1)} ms for ${items.length} items`);
});

test("review runs as many queries for 300 pairs of medications as for 2,775", async () => {
  const review = (store: PodStore) =>
    statementsRun(store, (db) => new Reads(db).review());
  assert.equal(
    review(await medicationsStore(25, { sharing: true })),
    review(sharing),
  );
});

test("500 lab result entries with value, unit and flag run as many queries as one", () => {
  const queries = (limit: number) =>
    statementsRun(labs, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag"],
        limit,
      }),
    );
  assert.equal(queries(1), queries(500));
});

const RANGE = ["rangeLow", "rangeLowUnit", "rangeHigh", "rangeHighUnit"];

test("500 lab result entries with value, unit, flag and reference range take under 150 ms", () => {
  const calls = new EntryCalls(ranged.db);
  const took = fastest(
    () =>
      calls.entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag", ...RANGE],
        limit: 500,
      }).items,
  );
  assert.ok(took < 150, `${took.toFixed(1)} ms`);
});

test("counts with filters on 2,000 lab results takes under 100 ms, in one query", () => {
  const calls = new EntryCalls(labs.db);
  const asked = { status: "final", q: "test 1" };
  const [lab] = calls.counts(asked).filter(({ kind }) => kind === "lab-result");
  assert.ok((lab?.entries ?? 0) > 100, "a filter that leaves many entries");
  const took = fastest(() => calls.counts(asked));
  assert.ok(took < 100, `${took.toFixed(1)} ms`);
  assert.equal(
    statementsOfCall(labs, (calls) => calls.counts(asked)),
    1,
  );
});

test("the entries of 500 records take under 100 ms, and run two queries, as one record's do", () => {
  const records = Array.from({ length: 500 }, (_, n) => `urn:x:r${n}`);
  const calls = new EntryCalls(ranged.db);
  assert.equal(calls.entriesOf(records).length, 500);
  const took = fastest(() => calls.entriesOf(records));
  assert.ok(took < 100, `${took.toFixed(1)} ms`);
  const queries = (asked: string[]) =>
    statementsOfCall(ranged, (calls) => calls.entriesOf(asked));
  assert.equal(queries(records), 2);
  assert.equal(queries(["urn:x:r1"]), 2);
});

const LABS_WITH_MEMBERS = (limit: number) => ({
  kind: "lab-result",
  fields: ["value", "unit", "flag"],
  include: [
    { name: "members" as const, fields: ["value", "unit", "flag", "date"] },
    "from" as const,
  ],
  limit,
});

// The two budgets below are wide on purpose: a quiet machine takes about 40 ms and 5 ms, and the statement counts under
// them are what guard the read. These catch only a return to the 80 to 200 ms shape, and cannot fail on a loaded runner.
test("500 lab result entries with members and from, their value, unit, flag and date, take under 150 ms", () => {
  const calls = new EntryCalls(labs.db);
  const took = fastest(() => calls.entries(LABS_WITH_MEMBERS(500)).items);
  assert.ok(took < 150, `${took.toFixed(1)} ms`);
});

test("a page of 50 lab result entries with members and from, their value, unit, flag and date, takes under 40 ms", () => {
  const calls = new EntryCalls(labs.db);
  const took = fastest(() => calls.entries(LABS_WITH_MEMBERS(50)).items);
  assert.ok(took < 40, `${took.toFixed(1)} ms`);
});

test("lab result entries with members and a fields list run as many queries for 500 as for one, and read under two thirds of the statements of the members' versions the full include reads", () => {
  const read = (limit: number, fields?: string[]) =>
    statementsRead(labs, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        include: [
          fields === undefined ? "members" : { name: "members", fields },
          "from",
        ],
        limit,
      }),
    );
  const some = ["value", "unit", "flag", "date"];
  assert.equal(read(500, some).runs, read(1, some).runs);
  assert.equal(read(50, some).runs, read(1, some).runs);
  const versionRows = ({ ran }: ReturnType<typeof read>) =>
    ran
      .filter(({ sql }) => sql.includes("SELECT said.subject"))
      .map(({ rows }) => rows)[0] ?? 0;
  assert.ok(versionRows(read(500, some)) * 3 < versionRows(read(500)) * 2);
});

test("a page of lab results sorted by date or by name is read from the index, with no sort of its own", () => {
  for (const sort of ["date", "name"] as const)
    for (const order of ["asc", "desc"] as const) {
      const { ran } = statementsRead(labs, (db) =>
        new EntryCalls(db).entries({
          kind: "lab-result",
          sort,
          order,
          limit: 50,
        }),
      );
      const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
      assert.ok(page, "the page's query");
      const plan = labs.db
        .prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
        .all(...(page.values as never[]))
        .map((row) => String(row["detail"]))
        .join("\n");
      assert.match(plan, /USING INDEX/, `${sort} ${order}`);
      assert.doesNotMatch(plan, /TEMP B-TREE/, `${sort} ${order}: ${plan}`);
    }
});

// A filter on `answered` is a column of the entry row beside the sort's index: the page is the index's range of the kind,
// walked in order with the filter applied to each row and stopped at the page's end. The work is the plan (the index, no
// sort of its own) and the rows the page's statement hands back (the page and one more), not a time.
test("a page of 50 medications, answered or not or either, in either sort and order, is read from the index with no sort of its own, on 2,000 entries", async () => {
  const store = await medicationsStore(2000);
  const medications = new EntryCalls(store.db)
    .entries({ kind: "medication", limit: 40, include: ["members"] })
    .items.map((entry) => String(entry.members?.[0]?.record));
  assert.equal(medications.length, 40);
  await loadTurtle(
    store,
    "judgments/answers.ttl",
    `${medications
      .map(
        (record, at) =>
          `:answer${at} a cascade:Judgment ; cascade:verdict cascade:Taking ; prov:hadMember <${record}> ;
            prov:wasAttributedTo :person ; prov:generatedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .`,
      )
      .join("\n")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const count = (answered: boolean) =>
    new EntryCalls(store.db)
      .counts({ kind: "medication", answered })
      .reduce((all, one) => all + one.entries, 0);
  assert.ok(count(true) > 0 && count(false) > 50, "some are answered");
  for (const sort of ["date", "name"] as const)
    for (const order of ["asc", "desc"] as const)
      for (const answered of [true, false, undefined]) {
        const label = `${sort} ${order} answered ${String(answered)}`;
        const { ran } = statementsRead(store, (db) =>
          new EntryCalls(db).entries({
            kind: "medication",
            sort,
            order,
            limit: 50,
            ...(answered === undefined ? {} : { answered }),
          }),
        );
        const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
        assert.ok(page, `${label}: the page's query`);
        assert.ok(page.rows <= 51, `${label}: ${page.rows} rows read`);
        const plan = store.db
          .prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
          .all(...(page.values as never[]))
          .map((row) => String(row["detail"]))
          .join("\n");
        assert.match(plan, /USING INDEX/, label);
        assert.doesNotMatch(plan, /TEMP B-TREE/, `${label}: ${plan}`);
      }
});

// The filters `entered`, `hasText`, `noneKnown` and `class` are columns of the entry row, and a lab result's `ecg` class one
// lookup by an index for each row the page walks: the page is the index's range of the kind with the filter applied to each
// row and stopped at the page's end, so the work is the plan and the rows the page's statement hands back, not a time.
test("a page of 50 lab results or reports, in any filter by class, text or who entered them, is read from the index with no sort of its own, on 2,197 entries", async () => {
  const store = await labsStore(2000, { reports: 200 });
  await loadTurtle(
    store,
    "classes.ttl",
    `${[...Array(200).keys()]
      .map(
        (k) =>
          `:p${k}V ${k < 20 ? "cascade:reportCode <http://loinc.org/rdf#11524-6> ;" : ""} cascade:narrativeText "${k % 2 === 0 ? `Text ${k}` : "   "}" .`,
      )
      .join("\n")}
     ${[...Array(60).keys()]
       .map(
         (n) => `:s${n} a cascade:LaboratoryTestResult .
       :s${n}V prov:specializationOf :s${n} ; cascade:patient :subject ; cascade:testName "PHQ-9 total score" ;
         cascade:testCode <http://loinc.org/rdf#44261-6> ; cascade:resultQuantity :s${n}Q .
       :s${n}Q cascade:writtenValue "${n % 28}" .
       :s${n}R a cascade:Revision ; cascade:revisionOf :s${n} ; cascade:version :s${n}V ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
       )
       .join("\n")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const filters = [
    { kind: "report", class: "ecg" },
    { kind: "report", class: "other", hasText: true },
    { kind: "report", hasText: false },
    { kind: "report", entered: false },
    { kind: "lab-result", class: "ecg" },
    { kind: "lab-result", class: "questionnaire" },
    { kind: "lab-result", class: ["ecg", "other"] },
    { kind: "lab-result", class: "other", entered: false },
  ] as const;
  const counted = (asked: object) =>
    new EntryCalls(store.db)
      .counts(asked)
      .reduce((all, one) => all + one.entries, 0);
  assert.equal(counted({ kind: "report", class: "ecg" }), 20);
  assert.ok(counted({ kind: "lab-result", class: "ecg" }) >= 100);
  assert.equal(counted({ kind: "lab-result", class: "questionnaire" }), 60);
  assert.equal(counted({ kind: "report", hasText: true }), 100);
  for (const asked of filters)
    for (const sort of ["date", "name"] as const)
      for (const order of ["asc", "desc"] as const) {
        const label = `${JSON.stringify(asked)} ${sort} ${order}`;
        const { ran } = statementsRead(store, (db) =>
          new EntryCalls(db).entries({ ...asked, sort, order, limit: 50 }),
        );
        const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
        assert.ok(page, `${label}: the page's query`);
        assert.ok(page.rows <= 51, `${label}: ${page.rows} rows read`);
        const plan = store.db
          .prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
          .all(...(page.values as never[]))
          .map((row) => String(row["detail"]))
          .join("\n");
        assert.match(plan, /USING INDEX entry_kind_/, label);
        assert.doesNotMatch(plan, /TEMP B-TREE/, `${label}: ${plan}`);
      }
});

// 2,197 entries: 2,000 lab results and 197 reports of ten results each. The bounds are wide on purpose, as the two above
// are: a quiet machine takes a few milliseconds, and the statement counts in report-includes.test.ts guard the reads.
test("a page of 50 lab results with their report, and of 50 reports with their results, each take under 40 ms", async () => {
  const reported = await labsStore(2000, { reports: 197 });
  new ShortReferences(reported.db).workOut(0);
  const calls = new EntryCalls(reported.db);
  const page = (kind: string, include: "report" | "results") =>
    calls.entries({ kind, limit: 50, include: [include] }).items;
  assert.equal(
    page("lab-result", "report").filter((item) => item["report"] !== undefined)
      .length,
    50,
  );
  assert.equal(
    page("report", "results").filter((item) => item["results"] !== undefined)
      .length,
    50,
  );
  for (const [kind, include] of [
    ["lab-result", "report"],
    ["report", "results"],
  ] as const) {
    const took = fastest(() => page(kind, include));
    assert.ok(took < 40, `${include}: ${took.toFixed(1)} ms`);
  }
});
