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

// The review lists what the vocabulary's entry review question lists of the entries themselves: each fixture made for
// one of its reasons gives the entries, judgments and records it lists for it.

/** What each `?needs` of the entry question is, as the review names it. */
const ENTRY_NEEDS: Readonly<Record<string, ReviewKind>> = {
  "members disagree on criticality": "criticality-disagrees",
  "joined through two kinds of machine sameness": "two-kinds-of-sameness",
  "judged different, still joined": "judged-different-still-joined",
  "same code, dates cannot tell": "dates-cannot-tell",
  "joined on one day, with no time to tell two draws apart":
    "joined-on-one-day",
};

type ReviewKind = ReturnType<Reads["review"]>[number]["kind"];

/** A cell without its brackets or quotes, an entry by its name's hash, a record or judgment with `urn:x:` left off. */
const cell = (value: string): string =>
  value
    .replace(/^"|"$/g, "")
    .replace(/^<.*#([0-9a-f]{64})>$/, "$1")
    .replace(/^<urn:x:(.*)>$/, "$1");

/** What a row of a kind is told by: an entry by its hash, else the judgment, the record and the other record. */
const told = (kind: ReviewKind, entry: string, rest: string[]): string =>
  kind === "criticality-disagrees" || kind === "two-kinds-of-sameness"
    ? `${kind} ${entry}`
    : `${kind} ${rest.filter((each) => each !== "").join(" ")}`;

/** A fixture's expected rows of the reason, each as `told` gives it. */
async function entryRowsExpected(
  fixture: string,
  file: string,
  kind: ReviewKind,
): Promise<string[]> {
  const [header = "", ...rows] = (
    await readText(vocabulary.files, `tests/fixtures/${fixture}/${file}`)
  )
    .replace(/\r/g, "")
    .split("\n")
    .filter((row) => row !== "");
  const columns = header.split("\t");
  const at = (name: string) => columns.indexOf(name);
  return rows
    .map((row) => row.split("\t").map((each) => cell(each.trim())))
    .filter((cells) => ENTRY_NEEDS[cells[at("?needs")] ?? ""] === kind)
    .map((cells) =>
      told(
        kind,
        cells[at("?entry")] ?? "",
        ["?judgment", "?record", "?otherRecord"].map(
          (name) => cells[at(name)] ?? "",
        ),
      ),
    )
    .sort();
}

/** The store's review items of the kind, each as `told` gives it. */
async function entryRowsListed(
  fixture: string,
  kind: ReviewKind,
): Promise<string[]> {
  const store = await fixtureStore(fixture);
  const bare = (value: string) =>
    value.replace(/^urn:cascade:entry:/, "").replace(/^urn:x:/, "");
  return new Reads(store.db)
    .review()
    .filter((item) => item.kind === kind)
    .map((item) =>
      told(
        kind,
        bare(item.about),
        kind === "dates-cannot-tell"
          ? item.names.map(bare)
          : kind === "joined-on-one-day"
            ? [bare(item.about)]
            : [bare(item.about), ...item.names.map(bare)],
      ),
    )
    .sort();
}

for (const [name, fixture, file, kind] of [
  [
    "an entry whose allergies disagree on criticality is listed",
    "highest-criticality",
    "members-disagree-on-criticality.tsv",
    "criticality-disagrees",
  ],
  [
    "an entry the matcher joined through two kinds of sameness is listed, and one joined as one note is not",
    "two-kinds-of-machine-sameness",
    "two-kinds-under-everyday.tsv",
    "two-kinds-of-sameness",
  ],
  [
    "an entry of medications joined by a product code and another kind of sameness is listed",
    "medications-possibly-the-same",
    "listed-for-review.tsv",
    "two-kinds-of-sameness",
  ],
  [
    "two records judged different and still joined through a third are listed, with the Different",
    "joined-through-a-third-record",
    "judged-different-still-joined.tsv",
    "judged-different-still-joined",
  ],
  [
    "two conditions of one code whose dates cannot tell whether they are one are listed, and two episodes are not",
    "conditions-whose-dates-cannot-tell",
    "listed-for-review.tsv",
    "dates-cannot-tell",
  ],
  [
    "a Same of a result on one day is listed",
    "lab-results-to-review",
    "listed-for-review.tsv",
    "joined-on-one-day",
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(
      await entryRowsListed(fixture, kind),
      await entryRowsExpected(fixture, file, kind),
    );
  });
