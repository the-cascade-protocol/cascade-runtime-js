import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { lifecycle } from "../src/medications.js";
import { fixtureStore } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// Each medication's exposure on the fixture the vocabulary made for it: the store's row for each record, against the
// fixture's expected `?medication ?start ?end ?ongoing` columns.

const DRUG = "cascade:drugName";

/** A cell of a result file as plain text: a literal's lexical form, an IRI's local name, blank as "". */
const cell = (text = ""): string =>
  text.startsWith("<")
    ? text.slice(text.lastIndexOf("#") + 1, -1)
    : text.replace(/^"(.*)"(\^\^<.*>)?$/, "$1");

async function expected(fixture: string, columns: readonly string[]) {
  const folder = `tests/fixtures/${fixture}/`;
  const result = (await vocabulary.files.list(folder)).find((name) =>
    name.endsWith(".tsv"),
  );
  const [head = "", ...rows] = (
    await readText(vocabulary.files, result ?? `${folder}missing.tsv`)
  )
    .trimEnd()
    .split("\n");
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

const EXPOSURE = ["medication", "start", "end", "ongoing"];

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
    "exposure starts from a dosage's bounds, else the day written, else the dispensing window",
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
  test(`${about} (${fixture})`, async () =>
    assert.deepEqual(
      await found(fixture, EXPOSURE),
      await expected(fixture, EXPOSURE),
    ));

test("a stopped copy in an active entry is stopped and not ongoing; the active one is ongoing (L1)", async () => {
  const columns = ["medication", "recordLifecycle", "start", "end", "ongoing"];
  const fixture = "exposure-of-a-stopped-copy-in-an-active-entry";
  assert.deepEqual(
    await found(fixture, columns),
    await expected(fixture, columns),
  );
});

test("a status is classed by the first step of L1 that holds", () => {
  const classed = (status: string | undefined) => {
    const { kind, step } = lifecycle(status);
    return `${kind.replace("cascade:Medication", "")} ${step}`;
  };
  assert.deepEqual(
    [
      undefined,
      "  ",
      "Active",
      "entered-in-error",
      "D/C",
      "held",
      "NotActive",
      "active, on hold",
      "something else",
    ].map(classed),
    [
      "Unknown 2",
      "Unknown 2",
      "Active 3",
      "EnteredInError 3",
      "Stopped 4",
      "Paused 4",
      "Stopped 5",
      "Paused 5",
      "Unknown 6",
    ],
  );
});
