import assert from "node:assert/strict";
import { before, test } from "node:test";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore, Reads } from "../src/index.js";
import { EntryCalls, EntryRows, storeSql } from "../src/node.js";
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

/** A pod of 2,300 lab result entries, 1,100 of them noted once, the last 100 of those notes taken back: 1,000 notes stand. */
async function notedStore(): Promise<PodStore> {
  const store = await labsStore(2300);
  const name = (n: number) =>
    `urn:uuid:00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const at = (n: number) =>
    new Date(Date.UTC(2026, 0, 1) + n * 7 * 3_600_000).toISOString();
  const notes = Array.from(
    { length: 1100 },
    (
      _,
      n,
    ) => `<${name(n)}> a oa:Annotation ; oa:motivatedBy oa:${n % 7 === 0 ? "questioning" : "commenting"} ;
      oa:hasTarget :r${n} ; oa:hasBody [ a oa:TextualBody ; rdf:value "Note ${n}" ] ;
      prov:wasAttributedTo :sally ; prov:generatedAtTime "${at(n).replace(".000Z", "Z")}"^^xsd:dateTime .`,
  );
  const taken = Array.from(
    { length: 100 },
    (
      _,
      n,
    ) => `:taking${n} a prov:Activity ; prov:invalidated <${name(1000 + n)}> ; prov:wasAssociatedWith :sally ;
      prov:startedAtTime "2026-12-01T00:00:00Z"^^xsd:dateTime .`,
  );
  await loadTurtle(
    store,
    "notes.ttl",
    `@prefix oa: <http://www.w3.org/ns/oa#> . @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
     :sally a prov:Person .\n${notes.join("\n")}\n${taken.join("\n")}`,
  );
  new ShortReferences(store.db).workOut(0);
  return store;
}

test("a page of notes on a pod of 2,300 entries with 1,000 noted takes under 50 ms, first page or deep, in as many queries as a page of one", async () => {
  const store = await notedStore();
  const calls = new EntryCalls(store.db);
  const first = calls.notes({ limit: 50 });
  assert.equal(first.items.length, 50);
  assert.ok(first.next !== undefined);
  let cursor = first.next;
  for (let page = 0; page < 8; page++)
    cursor = calls.notes({ limit: 50, cursor }).next ?? cursor;
  const deep = calls.notes({ limit: 50, cursor });
  assert.ok(deep.items.length > 0);
  for (const [name, asked] of [
    ["first", { limit: 50 }],
    ["deep", { limit: 50, cursor }],
  ] as const) {
    const took = fastest(() => calls.notes(asked));
    assert.ok(took < 50, `${name} page: ${took.toFixed(1)} ms`);
  }
  const queries = (limit: number) =>
    statementsOfCall(store, (each) => void each.notes({ limit }));
  assert.equal(queries(1), queries(50));
  let all = 0;
  let page = calls.notes({ limit: 500 });
  all += page.items.length;
  while (page.next !== undefined) {
    page = calls.notes({ limit: 500, cursor: page.next });
    all += page.items.length;
  }
  assert.equal(all, 1000, "the notes taken back are not listed");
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

test("2,000 lab result entries with a term take about as long as with an own field, and with value, unit and flag a few times it", () => {
  const calls = new EntryCalls(labs.db);
  const every = (fields: string[]) => () => {
    let cursor: string | undefined;
    do {
      const page = calls.entries({
        kind: "lab-result",
        fields,
        limit: 500,
        cursor,
      });
      cursor = page.next;
    } while (cursor !== undefined);
  };
  // Measured in the same run, so a loaded runner slows the own field as much as the rest. Scanning the pod for each
  // field cost ninety times an own field.
  const own = fastest(every(["date"]));
  assert.ok(fastest(every(["testName"])) < own * 5, `${own} ms own`);
  assert.ok(
    fastest(every(["value", "unit", "flag"])) < own * 30,
    `${own} ms own`,
  );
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
// lookup by an index for each row the page walks: the page is the index's range of the kind, in the sort's order, with the
// filter applied to each row and stopped at the page's end. Its work is the plan, the rows it hands back and the rows it
// steps over (the test after this one), not a time.

/** A hundred allergies, a tenth saying none were known and a third stating a status, and a hundred conditions of three statuses. */
const listsTurtle = () =>
  [...Array(100).keys()]
    .map(
      (k) => `:al${k} a cascade:AllergyOrIntolerance .
       :al${k}V prov:specializationOf :al${k} ; cascade:patient :subject ;
         cascade:allergenName "${k % 10 === 0 ? "No known allergies" : `Allergen ${k}`}"${k % 3 === 0 ? ' ; cascade:clinicalStatus "active"' : ""} .
       :al${k}R a cascade:Revision ; cascade:revisionOf :al${k} ; cascade:version :al${k}V ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
       :co${k} a cascade:ProblemOrDiagnosis .
       :co${k}V prov:specializationOf :co${k} ; cascade:patient :subject ; cascade:conditionName "Condition ${k}" ;
         cascade:clinicalStatus "${["active", "resolved", "ruled out"][k % 3]}" .
       :co${k}R a cascade:Revision ; cascade:revisionOf :co${k} ; cascade:version :co${k}V ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
    )
    .join("\n");

/**
 * What the classes' stores add to `labsStore(2000, { reports: 200 })`: of the 200 reports twenty are ECGs and a hundred
 * state a text, and sixty more lab results are the total of a screen.
 */
const classesTurtle = () => `${[...Array(200).keys()]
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
  .join("\n")}
${listsTurtle()}`;

/** The filters whose plans and work are held: every one `entries` and `counts` take beside `kind`, `q` and `answered`. */
const FILTERS = [
  { kind: "report", class: "ecg" },
  { kind: "report", class: "other", hasText: true },
  { kind: "report", hasText: false },
  { kind: "report", entered: false },
  { kind: "lab-result", class: "ecg" },
  { kind: "lab-result", class: "questionnaire" },
  { kind: "lab-result", class: ["ecg", "other"] },
  { kind: "lab-result", class: "other", entered: false },
  { kind: "allergy", status: ["active", null] },
  { kind: "allergy", status: "active", noneKnown: false },
  { kind: "allergy", noneKnown: true },
  { kind: "allergy", notStatus: ["resolved", "inactive"], noneKnown: false },
  {
    kind: "condition",
    notStatus: ["ruled out", "refuted", "entered-in-error"],
  },
  { kind: "condition", status: ["active", "resolved"], entered: false },
] as const;

/** The plan of `sql` as SQLite explains it, one line for each step. */
const planOf = (store: PodStore, sql: string, values: unknown[]): string =>
  store.db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...(values as never[]))
    .map((row) => String(row["detail"]))
    .join("\n");

test("a page of 50 lab results, reports, allergies or conditions, in any filter by class, text, status or who entered them, is read from the index with no sort of its own, and so is the count, on 2,197 entries", async () => {
  const store = await labsStore(2000, { reports: 200 });
  await loadTurtle(store, "classes.ttl", classesTurtle());
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const counted = (asked: object) =>
    new EntryCalls(store.db)
      .counts(asked)
      .reduce((all, one) => all + one.entries, 0);
  assert.equal(counted({ kind: "report", class: "ecg" }), 20);
  assert.ok(counted({ kind: "lab-result", class: "ecg" }) >= 100);
  assert.equal(counted({ kind: "lab-result", class: "questionnaire" }), 60);
  assert.equal(counted({ kind: "report", hasText: true }), 100);
  assert.equal(counted({ kind: "allergy", noneKnown: true }), 10);
  for (const asked of FILTERS) {
    const counts = statementsRead(store, (db) =>
      new EntryCalls(db).counts(asked),
    ).ran.find(({ sql }) => /LEFT JOIN entry ON/.test(sql));
    assert.ok(counts, `${JSON.stringify(asked)}: the count's query`);
    const counting = planOf(store, counts.sql, counts.values);
    assert.match(
      counting,
      /SEARCH entry USING (COVERING )?INDEX entry_kind_/,
      `count ${JSON.stringify(asked)}: ${counting}`,
    );
    // The kinds are listed from the records (`SCAN record`), as they are without a filter; each kind's entries are searched.
    assert.doesNotMatch(
      counting,
      /SCAN (entry|other|entry_member|current)\b|AUTOMATIC/,
      `count ${JSON.stringify(asked)}: ${counting}`,
    );
    for (const sort of ["date", "name"] as const)
      for (const order of ["asc", "desc"] as const) {
        const label = `${JSON.stringify(asked)} ${sort} ${order}`;
        const { ran } = statementsRead(store, (db) =>
          new EntryCalls(db).entries({ ...asked, sort, order, limit: 50 }),
        );
        const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
        assert.ok(page, `${label}: the page's query`);
        assert.ok(page.rows <= 51, `${label}: ${page.rows} rows read`);
        const plan = planOf(store, page.sql, page.values);
        assert.match(plan, /USING INDEX entry_kind_/, label);
        assert.doesNotMatch(plan, /TEMP B-TREE/, `${label}: ${plan}`);
        assert.doesNotMatch(
          plan,
          /SCAN (entry|other|entry_member|current|record)\b|AUTOMATIC/,
          `${label}: ${plan}`,
        );
      }
  }
});

// What a page of 50 costs is the rows its statement hands back (at most 51) and the rows it steps over to find them. The
// second is not the page's: the index orders by the sort's key, not by a filter, so a filter that few entries meet is
// looked for in the whole range of the kind, and for a lab result's `ecg` class each row stepped over costs a lookup of
// the reports that name it. The rows stepped over are counted by a function the page's statement calls once for each
// row of the kind's range, `probe`, so that the bound is the work and not a time.
test("a page of 50 steps over no more entries than the kind has, those it must to find 50, and all of them when fewer than 50 meet the filter", async () => {
  let stepped = 0;
  const { layout, derived } = storeSql();
  const store = PodStore.made(
    openDatabase(":memory:", {
      functions: [
        {
          name: "probe",
          apply: () => {
            stepped++;
            return 1;
          },
        },
      ],
    }),
    layout,
  );
  store.db.exec(derived);
  await labsStore(2000, { reports: 200, store });
  await loadTurtle(store, "classes.ttl", classesTurtle());
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const kinds = new Map(
    new EntryCalls(store.db).counts().map((each) => [each.kind, each.entries]),
  );
  const calls = new EntryCalls(store.db);
  const matching = (asked: object) =>
    calls.counts(asked).reduce((all, one) => all + one.entries, 0);
  for (const asked of FILTERS)
    for (const order of ["asc", "desc"] as const) {
      const label = `${JSON.stringify(asked)} ${order}`;
      const { ran } = statementsRead(store, (db) =>
        new EntryCalls(db).entries({
          ...asked,
          sort: "name",
          order,
          limit: 50,
        }),
      );
      const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
      assert.ok(page, `${label}: the page's query`);
      const probed = store.db.prepare(
        page.sql.replace(/(FROM entry\s+WHERE )kind/, "$1probe(kind) AND kind"),
      );
      stepped = 0;
      const found = probed.all(...(page.values as never[]));
      assert.equal(found.length, page.rows, `${label}: the same rows`);
      const range = kinds.get(asked.kind) as number;
      assert.ok(stepped <= range, `${label}: ${stepped} of ${range} stepped`);
      if (matching(asked) <= 50)
        assert.equal(
          stepped,
          range,
          `${label}: fewer than a page meet it, so the whole kind is read`,
        );
      else
        assert.ok(
          stepped >= found.length,
          `${label}: ${stepped} stepped for ${found.length} found`,
        );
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
