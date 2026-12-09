import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { fixtureStore } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// A record the vocabulary's excluded-* derivations leave out of every view is in no entry: each fixture made for one
// of them lists the records it leaves out, and those are the subject's records with a current version that no entry
// holds.

/** The records a fixture's expected rows list, `urn:x:` left off. */
async function listed(expected: string): Promise<string[]> {
  const rows = (await readText(vocabulary.files, `tests/fixtures/${expected}`))
    .trim()
    .split("\n")
    .slice(1);
  return [
    ...new Set(rows.map((row) => row.split("\t")[0]?.slice(7, -1) ?? "")),
  ].sort();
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

const CASES: readonly [string, string][] = [
  [
    "a record its source marks entered in error, or an allergy refuted, is in no entry",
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
    "a-profile-judged-both-about-and-not-about-is-held-back/why-it-is-in-no-view.tsv",
  ],
  [
    "a record whose profile a counting NotAbout names is in no entry",
    "a-not-about-outranks-its-makers-earlier-about-and-a-machines/why-it-is-in-no-view.tsv",
  ],
];

for (const [name, expected] of CASES)
  test(name, async () => {
    assert.deepEqual(
      await inNoEntry(expected.split("/")[0] ?? ""),
      await listed(expected),
    );
  });
