import assert from "node:assert/strict";
import { test } from "node:test";
import { Reads } from "../src/reads.js";
import { fixtureStore } from "./derived.js";

// GET /review over the vocabulary's fixtures made for one kind of item: each case gives, from the rule its fixture
// shows, the items of that kind the review lists. A record, profile, judgment or finding is named with `urn:x:` left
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

const aboutOnly = (kind: ReviewKind, about: string): string =>
  `${kind} ${about}`;

// M2a: a profile judged both about and not about the subject by people neither of whom outranks the other is held
// back; one no one has answered for is listed as unanswered; a NotAbout that outranks the About lists nothing.
for (const [name, fixture, expected] of [
  [
    "a profile judged both about and not about the subject is held back for review",
    "a-profile-judged-both-about-and-not-about-is-held-back",
    [
      "profile-held-back claimedAgain",
      "profile-held-back threePeople",
      "profile-held-back twoParents",
    ],
  ],
  [
    "a profile no one has answered for, and one held back, are each listed",
    "profiles-no-one-has-answered",
    [
      "profile-held-back heldBack",
      "profile-unanswered unanswered",
      "profile-unanswered unclaimedAgain",
    ],
  ],
  [
    "a profile whose About and NotAbout are for two subjects is held back",
    "a-not-about-for-another-subject-outranks-no-about",
    ["profile-held-back claimed"],
  ],
  [
    "a NotAbout that outranks its maker's earlier About and a machine's lists no profile",
    "a-not-about-outranks-its-makers-earlier-about-and-a-machines",
    [],
  ],
  [
    "an About for another subject that stands against no NotAbout lists no profile",
    "an-about-for-another-subject-stands-against-no-not-about",
    [],
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(
      await listed(
        fixture,
        ["profile-held-back", "profile-unanswered"],
        aboutOnly,
      ),
      [...expected],
    );
  });

// R16, R17, M22: a finding of two results of one test at one instant with different values or units is listed, unless
// acknowledged, judged, or about a result since changed.
for (const [name, fixture, expected] of [
  [
    "each finding of different values or units is listed, but one acknowledged, judged, or about a result since changed",
    "lab-results-to-review",
    ["differentUnits", "differentValues", "unmarkedValue"],
  ],
  [
    "a finding of two results a business identifier joins is listed when only a third result is corrected",
    "a-finding-is-listed-when-only-a-third-result-of-a-business-identifier-join-is-corrected",
    ["differentValues"],
  ],
  [
    "a finding of two results a business identifier joins is not listed when one of them is amended",
    "a-finding-of-two-results-joined-by-a-shared-business-identifier-is-not-listed-when-one-is-amended",
    [],
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(
      await listed(
        fixture,
        ["different-result-values", "different-result-units"],
        (_, about) => about,
      ),
      [...expected],
    );
  });

/** An entry's own kinds by the entry; two dates by the records; a day's Same by the judgment; else all it names. */
const entryTold = (kind: ReviewKind, about: string, names: string[]) =>
  kind === "criticality-disagrees" ||
  kind === "two-kinds-of-sameness" ||
  kind === "joined-on-one-day"
    ? aboutOnly(kind, about)
    : kind === "dates-cannot-tell"
      ? `${kind} ${names.join(" ")}`
      : `${kind} ${[about, ...names].join(" ")}`;

// The entries themselves: members that disagree on criticality, two kinds of machine sameness (R5, R11, R19-R21), two
// records judged different still joined, two conditions whose dates cannot tell (R8), and a Same of results on one day
// (R15).
for (const [name, fixture, kind, expected] of [
  [
    "an entry whose allergies disagree on criticality is listed",
    "highest-criticality",
    "criticality-disagrees",
    [
      "criticality-disagrees e5452c492d178903fbccc690f9c5cc145b1a06f8403530fb13c3a2d165b7a0bc",
    ],
  ],
  [
    "an entry the matcher joined through two kinds of sameness is listed, and one joined as one note is not",
    "two-kinds-of-machine-sameness",
    "two-kinds-of-sameness",
    [
      "two-kinds-of-sameness 7af9049e119d8e993f4a643d8c4131f4509e9aafefa8ecdd02d0314ad3f62825",
    ],
  ],
  [
    "an entry of medications joined by a product code and another kind of sameness is listed",
    "medications-possibly-the-same",
    "two-kinds-of-sameness",
    [
      "two-kinds-of-sameness 8f2f6ff54835958f20336ccca2c761387cf2c2fcb8fcbe1d36cb19c38d882793",
    ],
  ],
  [
    "two records judged different and still joined through a third are listed, with the Different",
    "joined-through-a-third-record",
    "judged-different-still-joined",
    ["judged-different-still-joined differentAC a c"],
  ],
  [
    "two conditions of one code whose dates cannot tell whether they are one are listed, and two episodes are not",
    "conditions-whose-dates-cannot-tell",
    "dates-cannot-tell",
    [
      "dates-cannot-tell dualA dualB",
      "dates-cannot-tell noEndA noEndB",
      "dates-cannot-tell noOnsetA noOnsetB",
      "dates-cannot-tell snomedA snomedB",
    ],
  ],
  [
    "a Same of a result on one day is listed",
    "lab-results-to-review",
    "joined-on-one-day",
    ["joined-on-one-day onOneDay"],
  ],
] as const)
  test(name, async () => {
    assert.deepEqual(await listed(fixture, [kind], entryTold), [...expected]);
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
