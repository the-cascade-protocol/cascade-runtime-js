import assert from "node:assert/strict";
import { before, test } from "node:test";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore, Reads } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type IncludeAsked,
  storeSql,
} from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { keepNegatives } from "../src/negatives.js";
import { ShortReferences } from "../src/short-references.js";
import { labsStore } from "./lab-results.js";
import { meanings } from "./meanings.js";
import { medicationsStore } from "./medications-store.js";
import { notedStore } from "./noted-store.js";
import {
  statementsOfCall,
  statementsRead,
  statementsRun,
} from "./statements-run.js";

// The statement counts of the reads a screen makes on a pod of 2,197 entries, held on stores of that size. Their timing is
// not asserted here: a runner's load moves it too much for a unit test, and the store timing job in
// .github/workflows/perf.yml reports it (test/time-reads.ts).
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

test("a page of notes on a pod of 2,300 entries with 1,000 noted runs, first page or deep, in as many queries as a page of one", async () => {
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

test("review of 2,700 pairs of medications that share a code lists them all", async () => {
  const reads = new Reads(sharing.db);
  const items = reads.review();
  assert.ok(items.length >= 2700, `${items.length} items`);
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

test("counts with filters on 2,000 lab results run in one query", () => {
  const calls = new EntryCalls(labs.db);
  const asked = { status: "final", q: "test 1" };
  const [lab] = calls.counts(asked).filter(({ kind }) => kind === "lab-result");
  assert.ok((lab?.entries ?? 0) > 100, "a filter that leaves many entries");
  assert.equal(
    statementsOfCall(labs, (calls) => calls.counts(asked)),
    1,
  );
});

test("the entries of 500 records run two queries, as one record's do", () => {
  const records = Array.from({ length: 500 }, (_, n) => `urn:x:r${n}`);
  const calls = new EntryCalls(ranged.db);
  assert.equal(calls.entriesOf(records).length, 500);
  const queries = (asked: string[]) =>
    statementsOfCall(ranged, (calls) => calls.entriesOf(asked));
  assert.equal(queries(records), 2);
  assert.equal(queries(["urn:x:r1"]), 2);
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

test("500 lab result entries with members and from of four fields run fewer queries and give its members under three quarters of the full from's bytes", () => {
  const read = (from: IncludeAsked) => {
    let bytes = 0;
    const runs = statementsRun(labs, (db) => {
      const { items } = new EntryCalls(db).entries({
        kind: "lab-result",
        include: ["members", from],
        limit: 500,
      });
      bytes = JSON.stringify(
        items.flatMap(
          (item) =>
            (item as { members?: { from?: unknown }[] }).members?.map(
              (member) => member.from,
            ) ?? [],
        ),
      ).length;
    });
    return { runs, bytes };
  };
  const full = read("from");
  const some = read({
    name: "from",
    fields: ["writers", "arrived", "documents", "sessions"],
  });
  assert.ok(some.runs < full.runs, `${some.runs} of ${full.runs} queries`);
  assert.ok(
    some.bytes * 4 < full.bytes * 3,
    `${some.bytes} of ${full.bytes} bytes`,
  );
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
      const page = ran.find(({ sql }) =>
        /FROM entry\s+WHERE (kind|laboratory)/.test(sql),
      );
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

test("a lab result's history, its test's results, is read from the test's index: the series alone, by date with no sort of its own, by name with a sort of the series", () => {
  const calls = new EntryCalls(labs.db);
  const [first] = calls.entries({
    kind: "lab-result",
    fields: ["test"],
    limit: 1,
  }).items;
  const test = first?.["test"];
  assert.equal(typeof test, "string");
  for (const sort of ["date", "name"] as const)
    for (const order of ["asc", "desc"] as const) {
      const { ran } = statementsRead(labs, (db) =>
        new EntryCalls(db).entries({
          kind: "lab-result",
          test: test as string,
          sort,
          order,
          limit: 500,
        }),
      );
      const page = ran.find(({ sql }) =>
        /FROM entry INDEXED BY entry_lab_test\s+WHERE laboratory/.test(sql),
      );
      assert.ok(page, "the page's query");
      assert.equal(
        page.rows,
        50,
        "the 50 results of one test of 2,000, and no other row",
      );
      const plan = labs.db
        .prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
        .all(...(page.values as never[]))
        .map((row) => String(row["detail"]))
        .join("\n");
      assert.match(
        plan,
        /USING INDEX entry_lab_test \(test=\?\)/,
        `${sort} ${order}: ${plan}`,
      );
      if (sort === "date")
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
        const page = ran.find(({ sql }) =>
          /FROM entry\s+WHERE (kind|laboratory)/.test(sql),
        );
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
         cascade:allergenName "${k % 10 === 0 ? "No known allergies" : `Allergen ${k}`}"${k % 3 === 0 ? ' ; cascade:clinicalStatus "active"' : ""}${k % 10 === 0 ? " ; cascade:noneKnownCode <http://snomed.info/id/716186003>" : ""} .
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
  keepNegatives(store.db, meanings.negatives);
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
  // Split by class and flags, every kind's rows come from one query, and each row counts what its filter counts.
  const by = ["class", "noneKnown", "entered"] as const;
  assert.equal(
    statementsOfCall(store, (calls) => calls.counts({ by })),
    1,
  );
  const rows = new EntryCalls(store.db).counts({ by });
  const at = (kind: string, value: object) =>
    rows
      .filter(
        (row) =>
          row.kind === kind &&
          Object.entries(value).every(
            ([key, want]) =>
              (row as unknown as Record<string, unknown>)[key] === want,
          ),
      )
      .reduce((all, row) => all + row.entries, 0);
  assert.equal(at("report", { class: "ecg" }), 20);
  assert.equal(
    at("lab-result", { class: "ecg" }),
    counted({ kind: "lab-result", class: "ecg" }),
  );
  assert.equal(at("lab-result", { class: "questionnaire" }), 60);
  assert.equal(at("allergy", { noneKnown: true }), 10);
  for (const asked of FILTERS) {
    const counts = statementsRead(store, (db) =>
      new EntryCalls(db).counts(asked),
    ).ran.find(({ sql }) => /FROM entry CROSS JOIN entry_member/.test(sql));
    assert.ok(counts, `${JSON.stringify(asked)}: the count's query`);
    const counting = planOf(store, counts.sql, counts.values);
    assert.match(
      counting,
      /SEARCH entry USING (COVERING )?INDEX entry_kind_|SCAN entry USING (COVERING )?INDEX entry_lab_/,
      `count ${JSON.stringify(asked)}: ${counting}`,
    );
    // The kinds are listed from the records (`SCAN record`), as they are without a filter; each kind's entries are searched.
    assert.doesNotMatch(
      counting,
      /SCAN (entry|other|entry_member|current)\b(?! USING (COVERING )?INDEX entry_lab_)|AUTOMATIC/,
      `count ${JSON.stringify(asked)}: ${counting}`,
    );
    for (const sort of ["date", "name"] as const)
      for (const order of ["asc", "desc"] as const) {
        const label = `${JSON.stringify(asked)} ${sort} ${order}`;
        const { ran } = statementsRead(store, (db) =>
          new EntryCalls(db).entries({ ...asked, sort, order, limit: 50 }),
        );
        const page = ran.find(({ sql }) =>
          /FROM entry\s+WHERE (kind|laboratory)/.test(sql),
        );
        assert.ok(page, `${label}: the page's query`);
        assert.ok(page.rows <= 51, `${label}: ${page.rows} rows read`);
        const plan = planOf(store, page.sql, page.values);
        assert.match(plan, /USING INDEX entry_(kind|lab)_/, label);
        assert.doesNotMatch(plan, /TEMP B-TREE/, `${label}: ${plan}`);
        assert.doesNotMatch(
          plan,
          /SCAN (entry|other|entry_member|current|record)\b(?! USING INDEX entry_lab_)|AUTOMATIC/,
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
  keepNegatives(store.db, meanings.negatives);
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
      const page = ran.find(({ sql }) =>
        /FROM entry\s+WHERE (kind|laboratory)/.test(sql),
      );
      assert.ok(page, `${label}: the page's query`);
      const probed = store.db.prepare(
        page.sql.replace(
          /(FROM entry\s+WHERE )(kind|laboratory)/,
          "$1probe($2) AND $2",
        ),
      );
      stepped = 0;
      const found = probed.all(...(page.values as never[]));
      assert.equal(found.length, page.rows, `${label}: the same rows`);
      // The range holds the kind's negative entries, which `counts` leaves out: here the allergies that say none were known.
      const range =
        (kinds.get(asked.kind) as number) +
        (asked.kind === "allergy"
          ? matching({ kind: "allergy", noneKnown: true })
          : 0);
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

// 2,197 entries: 2,000 lab results and 197 reports of ten results each. The statement counts in report-includes.test.ts
// guard the reads.
test("a page of 50 lab results with their report, and of 50 reports with their results, each carry them", async () => {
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
});
