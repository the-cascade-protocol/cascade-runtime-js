import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { fixtureStore } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// A record the vocabulary's excluded-* derivations leave out of every view is in no entry: each fixture made for one
// of them lists the records it leaves out, and those are the subject's records with a current version that no entry
// holds.

/** The records a fixture's expected rows list, `urn:x:` left off. */
async function listed(expected: Expected): Promise<string[]> {
  return [
    ...new Set((await rowsOf(expected)).map(([record]) => record ?? "")),
  ].sort();
}

/** A fixture's expected rows: the path of a result file of the vocabulary's, or, where the vocabulary has no query for
 * them, the fixture's name and its rows written here from the rule (M2a), each as record, reason and because. */
type Expected = string | readonly [string, readonly (readonly string[])[]];

const fixtureOf = (expected: Expected): string =>
  typeof expected === "string" ? (expected.split("/")[0] ?? "") : expected[0];

/** A cell or a store's value without its angle brackets, `urn:x:`, or the vocabulary's namespace or prefix. */
const bare = (value: string): string =>
  value
    .replace(/^<(.*)>$/, "$1")
    .replace(/^urn:x:/, "")
    .replace(/^(https:\/\/ns\.cascadeprotocol\.org\/cascade#|cascade:)/, "");

/** A fixture's expected rows, each as its record, reason and because columns. */
async function rowsOf(expected: Expected): Promise<string[][]> {
  if (typeof expected !== "string")
    return expected[1].map((row) => [...row]).sort();
  const [header = "", ...rows] = (
    await readText(vocabulary.files, `tests/fixtures/${expected}`)
  )
    .replace(/\r/g, "")
    .split("\n")
    .filter((row) => row !== "");
  const columns = header.split("\t");
  const at = ["?record", "?reason", "?because"].map((name) =>
    columns.indexOf(name),
  );
  return rows
    .map((row) => {
      const cells = row.split("\t");
      return at.map((index) => bare((cells[index] ?? "").trim()));
    })
    .sort();
}

/** The `left_out` view's rows, each as record, reason and because. */
async function leftOut(fixture: string): Promise<string[][]> {
  const store = await fixtureStore(fixture);
  return store.db
    .prepare(
      "SELECT DISTINCT record, reason, COALESCE(because, '') AS because FROM left_out",
    )
    .all()
    .map((row) =>
      [row["record"], row["reason"], row["because"]].map((each) =>
        bare(String(each)),
      ),
    )
    .sort();
}

/** The clinical records with a current version that no entry holds, `urn:x:` left off. */
async function inNoEntry(fixture: string): Promise<string[]> {
  const store = await fixtureStore(fixture);
  return store.db
    .prepare(
      `SELECT current.record FROM current
       JOIN record ON record.iri = current.record
       JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
       WHERE NOT EXISTS (SELECT 1 FROM entry_member WHERE entry_member.record = current.record)
       ORDER BY current.record`,
    )
    .all()
    .map((row) => String(row["record"]).replace("urn:x:", ""));
}

const CASES: readonly [string, Expected][] = [
  [
    "a record its source marks entered in error is in no entry",
    "left-out-at-source/left-out-for-the-status-of-its-current-version.tsv",
  ],
  [
    "a record a counting Erroneous names is in no entry",
    "judged-erroneous/left-out-because-of-the-judgment.tsv",
  ],
  [
    "a record whose current revision an import judged erroneous brought is in no entry",
    "an-import-judged-erroneous/left-out-with-the-import.tsv",
  ],
  [
    "a record whose profile is judged both about and not about the subject is in no entry",
    [
      "a-profile-judged-both-about-and-not-about-is-held-back",
      [
        ["egg", "PatientProfileJudgedBothAboutAndNotAbout", "twoParents"],
        ["fish", "PatientProfileJudgedBothAboutAndNotAbout", "claimedAgain"],
        ["soy", "PatientProfileJudgedBothAboutAndNotAbout", "threePeople"],
      ],
    ],
  ],
  [
    "a record whose profile a counting NotAbout names is in no entry",
    [
      "a-not-about-outranks-its-makers-earlier-about-and-a-machines",
      [
        ["latex", "PatientProfileJudgedNotAbout", "machineClaimed"],
        ["peanut", "PatientProfileJudgedNotAbout", "changedMind"],
      ],
    ],
  ],
];

for (const [name, expected] of CASES)
  test(name, async () => {
    assert.deepEqual(
      await inNoEntry(fixtureOf(expected)),
      await listed(expected),
    );
  });

for (const [name, expected] of CASES)
  test(`${name}, for the reason and because of what its fixture gives`, async () => {
    assert.deepEqual(
      await leftOut(fixtureOf(expected)),
      await rowsOf(expected),
    );
  });

// This fixture also leaves a patient profile out, which is in no entry whatever it is left out for, so its rows alone
// are compared.
test("a clinician no kept record, profile or header names is left out for that", async () => {
  const fixture =
    "a-clinician-has-an-entry-where-a-record-or-the-profile-names-them";
  assert.deepEqual(
    await leftOut(fixture),
    await rowsOf(`${fixture}/the-records-left-out.tsv`),
  );
});
