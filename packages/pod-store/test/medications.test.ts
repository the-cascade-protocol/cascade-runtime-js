import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { newPodStore } from "../src/node.js";
import { fixtureStore, loadTurtle, workOutAll } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// Each medication's exposure on the fixture the vocabulary made for it: the store's row for each record, against the
// fixture's expected `?medication ?start ?end ?ongoing` columns.

const DRUG = "cascade:drugName";

/** A cell of a result file as plain text: a literal's lexical form, an IRI's local name, blank as "". */
const cell = (text = ""): string =>
  text.startsWith("<")
    ? text.slice(text.lastIndexOf("#") + 1, -1)
    : text.replace(/^"(.*)"(\^\^<.*>)?$/, "$1");

/** The fixture's result file, split into its lines. */
async function result(fixture: string): Promise<string[]> {
  const folder = `tests/fixtures/${fixture}/`;
  const file = (await vocabulary.files.list(folder)).find((name) =>
    name.endsWith(".tsv"),
  );
  return (await readText(vocabulary.files, file ?? `${folder}missing.tsv`))
    .trimEnd()
    .split("\n");
}

/** The columns of `columns` the fixture's result file holds. */
async function asked(
  fixture: string,
  columns: readonly string[],
): Promise<string[]> {
  const [head = ""] = await result(fixture);
  return columns.filter((column) => head.split("\t").includes(`?${column}`));
}

async function expected(fixture: string, columns: readonly string[]) {
  const [head = "", ...rows] = await result(fixture);
  const names = head.split("\t");
  return rows
    .map((row) => {
      const cells = row.split("\t");
      return columns
        .map((column) => cell(cells[names.indexOf(`?${column}`)]))
        .join(" | ");
    })
    .sort();
}

async function found(fixture: string, columns: readonly string[]) {
  const store = await fixtureStore(fixture);
  return store.db
    .prepare(
      `SELECT drug.object AS medication, medication.lifecycle AS recordLifecycle,
              medication.exposure_start AS start, medication.exposure_end AS "end",
              CASE exposure_start_basis WHEN 'use-start' THEN 'ExposureFromUseStart'
                  WHEN 'use-time' THEN 'ExposureFromUseTime'
                  WHEN 'planned-start' THEN 'ExposureFromPlannedStart'
                  WHEN 'written-date' THEN 'ExposureFromWrittenDate' END AS startBasis,
              CASE exposure_end_basis WHEN 'use-end' THEN 'ExposureToUseEnd'
                  WHEN 'supply-end' THEN 'ExposureToSupplyEnd'
                  WHEN 'planned-end' THEN 'ExposureToPlannedEnd' END AS endBasis,
              CASE medication.ongoing WHEN 1 THEN 'true' ELSE '' END AS ongoing
       FROM medication JOIN current ON current.record = medication.record
       JOIN other drug ON drug.subject = current.version AND drug.predicate = ?`,
    )
    .all(DRUG)
    .map((row) =>
      columns
        .map((column) => String(row[column] ?? "").replace("cascade:", ""))
        .join(" | "),
    )
    .sort();
}

const EXPOSURE = [
  "medication",
  "start",
  "startBasis",
  "end",
  "endBasis",
  "ongoing",
];

for (const [fixture, about] of [
  [
    "exposure-from-supply-and-repeats",
    "a supply times one plus its repeats ends exposure, a day less, counted from a start's first day",
  ],
  [
    "exposure-from-a-supply-of-zero",
    "a supply of zero ends exposure on its start",
  ],
  [
    "exposure-read-from-the-dates-a-copy-states",
    "exposure runs between the dates a copy states, a year or month read so it is never overstated",
  ],
  [
    "exposure-started-from-a-dosage-bounds-or-validity-period",
    "exposure starts from a dosage's bounds, else the day written, never a dispensing window",
  ],
  [
    "exposure-of-a-negative-or-a-proposal",
    "the table keeps the span of a negative and of a proposal, which the matcher compares",
  ],
  [
    "exposure-of-two-courses-joined",
    "two courses joined in one entry each keep their own exposure",
  ],
  [
    "exposure-of-a-copy-first-recorded-later",
    "a copy recorded later keeps the exposure its own version states",
  ],
] as const)
  test(`${about} (${fixture})`, async () => {
    // A fixture whose query asks no basis states none to compare; rules-sparql compares them on every fixture.
    const columns = await asked(fixture, EXPOSURE);
    assert.deepEqual(
      await found(fixture, columns),
      await expected(fixture, columns),
    );
  });

test("a stopped copy in an active entry is stopped and not ongoing; the active one is ongoing (L1)", async () => {
  const columns = ["medication", "recordLifecycle", "start", "end", "ongoing"];
  const fixture = "exposure-of-a-stopped-copy-in-an-active-entry";
  assert.deepEqual(
    await found(fixture, columns),
    await expected(fixture, columns),
  );
});

test("a time the medicine was being taken is where exposure starts when no start of use is stated, and is named as what it is", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "use-time.ttl",
    `:subject a cascade:Subject .
     :m a cascade:PrescribedOrReportedMedication .
     :mV prov:specializationOf :m ; cascade:patient :subject ; cascade:drugName "Ibuprofen" ;
       cascade:workflowStatus "active" ; cascade:medicationUseTime "2026-01-05"^^xsd:date ;
       cascade:prescriptionWrittenDate "2026-01-01"^^xsd:date .
     :mR a cascade:Revision ; cascade:revisionOf :m ; cascade:version :mV ;
       cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT exposure_start, exposure_start_basis, exposure_end, ongoing FROM medication",
      )
      .all()
      .map((row) => Object.values(row)),
    [["2026-01-05", "use-time", null, 1]],
  );
});
