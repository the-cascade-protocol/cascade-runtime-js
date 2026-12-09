import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Reads } from "../src/reads.js";
import { fixtureStore } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// The review lists each patient profile the vocabulary's review question lists for it (M2a): each fixture made for one
// gives the profiles and what each needs.

/** What each `?needs` the vocabulary's profile question gives is, as the review names it. */
const NEEDS: Readonly<Record<string, string>> = {
  "judged both about and not about the subject": "profile-held-back",
  "no one has said whether it is the subject's": "profile-unanswered",
};

/** A fixture's expected profiles, each as `kind profile`, `urn:x:` left off. */
async function expected(fixture: string): Promise<string[]> {
  const [header = "", ...rows] = (
    await readText(
      vocabulary.files,
      `tests/fixtures/${fixture}/what-needs-review.tsv`,
    )
  )
    .replace(/\r/g, "")
    .split("\n")
    .filter((row) => row !== "");
  const columns = header.split("\t");
  const profile = columns.indexOf("?profile");
  const needs = columns.indexOf("?needs");
  const each = rows
    .map((row) => row.split("\t"))
    .map(
      (cells) =>
        `${NEEDS[(cells[needs] ?? "").replace(/^"|"$/g, "")] ?? cells[needs]} ${(cells[profile] ?? "").replace(/^<urn:x:|>$/g, "")}`,
    );
  // The question lists a profile once for each hospital whose records name it; the review lists it once.
  return [...new Set(each)].sort();
}

/** The profiles the store's review lists, each as `kind profile`, `urn:x:` left off. */
async function listed(fixture: string): Promise<string[]> {
  const store = await fixtureStore(fixture);
  return new Reads(store.db)
    .review()
    .filter(({ kind }) => kind.startsWith("profile-"))
    .map(({ kind, about }) => `${kind} ${about.replace(/^urn:x:/, "")}`)
    .sort();
}

for (const [name, fixture] of [
  [
    "a profile judged both about and not about the subject is held back for review",
    "a-profile-judged-both-about-and-not-about-is-held-back",
  ],
  [
    "a profile no one has answered for, and one held back, are each listed",
    "profiles-no-one-has-answered",
  ],
  [
    "a profile whose About and NotAbout are for two subjects is held back",
    "a-not-about-for-another-subject-outranks-no-about",
  ],
  [
    "a NotAbout that outranks its maker's earlier About and a machine's lists no profile",
    "a-not-about-outranks-its-makers-earlier-about-and-a-machines",
  ],
  [
    "an About for another subject that stands against no NotAbout lists no profile",
    "an-about-for-another-subject-stands-against-no-not-about",
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(await listed(fixture), await expected(fixture));
  });

// The review lists each finding of two results at one instant that the vocabulary's review question lists (R16, R17,
// M22): each fixture made for one gives the findings it lists.

/** A fixture's listed findings, `urn:x:` left off. */
async function findingsExpected(fixture: string): Promise<string[]> {
  const [header = "", ...rows] = (
    await readText(
      vocabulary.files,
      `tests/fixtures/${fixture}/listed-for-review.tsv`,
    )
  )
    .replace(/\r/g, "")
    .split("\n")
    .filter((row) => row !== "");
  const finding = header.split("\t").indexOf("?finding");
  return [
    ...new Set(
      rows
        .map((row) => row.split("\t")[finding] ?? "")
        .filter((cell) => cell !== "")
        .map((cell) => cell.replace(/^<urn:x:|>$/g, "")),
    ),
  ].sort();
}

/** The findings of results the store's review lists, `urn:x:` left off. */
async function findingsListed(fixture: string): Promise<string[]> {
  const store = await fixtureStore(fixture);
  return new Reads(store.db)
    .review()
    .filter(({ kind }) => kind.startsWith("different-result-"))
    .map(({ about }) => about.replace(/^urn:x:/, ""))
    .sort();
}

for (const [name, fixture] of [
  [
    "each finding of different values or units is listed, but one acknowledged, judged, or about a result since changed",
    "lab-results-to-review",
  ],
  [
    "a finding of two results a business identifier joins is listed when only a third result is corrected",
    "a-finding-is-listed-when-only-a-third-result-of-a-business-identifier-join-is-corrected",
  ],
  [
    "a finding of two results a business identifier joins is not listed when one of them is amended",
    "a-finding-of-two-results-joined-by-a-shared-business-identifier-is-not-listed-when-one-is-amended",
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(
      await findingsListed(fixture),
      await findingsExpected(fixture),
    );
  });
