import assert from "node:assert/strict";
import { test } from "node:test";
import { Reads } from "../src/reads.js";
import { fixtureStore } from "./derived.js";

// GET /review over the vocabulary's fixtures for the kinds its review.rq does not write: each case gives, from the rule
// its fixture shows, the items of that kind the review lists. reads-sparql.test.ts compares every other kind with
// review.rq on each fixture that lists it. A record, profile, judgment or finding is named with `urn:x:` left
// off, an entry by the hash its name ends in.

type ReviewKind = ReturnType<Reads["review"]>[number]["kind"];

const bare = (value: string): string =>
  value.replace(/^urn:cascade:entry:/, "").replace(/^urn:x:/, "");

/** The review's items of the kinds, each as `told` gives it from its kind, what it is about and what it names. */
async function listed(
  fixture: string,
  kinds: readonly ReviewKind[],
  told: (kind: ReviewKind, about: string, names: string[]) => string,
): Promise<string[]> {
  const store = await fixtureStore(fixture);
  return new Reads(store.db)
    .review()
    .filter(({ kind }) => kinds.includes(kind))
    .map(({ kind, about, names }) => told(kind, bare(about), names.map(bare)))
    .sort();
}

// M14: two conditions of one code in two entries whose dates, each read as the days its precision covers, cannot tell
// whether they are one. The vocabulary's review.rq leaves this kind to its rule, so it is told here.
test("two conditions of one code whose dates cannot tell whether they are one are listed, and two episodes are not", async () => {
  assert.deepEqual(
    await listed(
      "conditions-whose-dates-cannot-tell",
      ["dates-cannot-tell"],
      (kind, _, names) => `${kind} ${names.join(" ")}`,
    ),
    [
      "dates-cannot-tell dualA dualB",
      "dates-cannot-tell noEndA noEndB",
      "dates-cannot-tell noOnsetA noOnsetB",
      "dates-cannot-tell snomedA snomedB",
    ],
  );
});

// C4: each Before that the record's other Befores order the other way removes nothing, and waits with the record.
// C5: a pick among states the source's change time left is listed by what decided it, the observation time ("observed
// later") or the least IRI ("no basis"), the state shown first; not a pick between live pulls of one source that
// ancestry orders. C7: a revision whose act's clock a person discounted stands beside the greatest observation time, so
// the least IRI picks and it is listed with no basis.
const pickTold = (kind: ReviewKind, about: string, names: string[]): string =>
  [kind, about, ...names].join(" ");
for (const [name, fixture, expected] of [
  [
    "each Before of a cycle is listed with its record",
    "a-cycle-of-befores-removes-nothing",
    [
      "befores-form-a-cycle xBeforeY record",
      "befores-form-a-cycle yBeforeX record",
    ],
  ],
  [
    "Befores through another record form no cycle",
    "befores-through-another-record-form-no-cycle",
    [],
  ],
  [
    "a pick between two writers is observed later, and one at one instant has no basis",
    "a-pick-between-two-writers-is-listed-as-observed-later",
    [
      "no-basis tie tieA tieB",
      "observed-later twoWriters twoWritersTheirs twoWritersMine",
    ],
  ],
  [
    "a tie is listed with no basis",
    "a-tie-is-listed-with-no-basis",
    ["no-basis tie tieA tieB"],
  ],
  [
    "two pulls ancestry orders are not listed",
    "ancestry-orders-two-live-pulls-of-one-source",
    [],
  ],
  [
    "two paths ancestry never orders are listed as observed later",
    "two-paths-are-not-ordered-by-ancestry",
    [
      "observed-later directThenRelayed directThenRelayedDirect directThenRelayedRelayed",
      "observed-later twoRelays twoRelaysApple twoRelaysOtherApple",
    ],
  ],
  [
    "exports and a file ancestry never orders are listed as observed later",
    "exports-and-files-are-not-ordered-by-ancestry",
    [
      "observed-later exported exportedFromNewer exportedFromOlder",
      "observed-later filed filedFromPull filedFromCcda",
    ],
  ],
  [
    "a discounted clock's picks are listed with no basis",
    "an-act-whose-clock-is-discounted",
    [
      "no-basis eczema eczemaOnTheSkewedClock eczemaPulledByThem",
      "no-basis gout goutPulledByThem goutPulledOnTheSkewedClock",
    ],
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(
      await listed(
        fixture,
        ["befores-form-a-cycle", "observed-later", "no-basis"],
        pickTold,
      ),
      [...expected],
    );
  });
