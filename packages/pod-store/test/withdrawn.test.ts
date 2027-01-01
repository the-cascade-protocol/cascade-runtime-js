import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import { derived } from "./befores.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { asHeld, asRuled, type Kind, madeUp } from "./made-up-states.js";

// Records some of whose files say that their source took them back (runtime/currency.feature C2, step 2b, and C5), made up
// at random. The state the store picks for each, and what it lists for review, are what the vocabulary's queries give.

/** A class, and what a version of it states when its source took it back, or words that are not that. */
const KINDS: readonly (readonly [kind: string, withdrawn: string])[] = [
  ["ProblemOrDiagnosis", 'cascade:verificationStatus "entered-in-error"'],
  ["AllergyOrIntolerance", 'cascade:verificationStatus "entered-in-error"'],
  ["LaboratoryTestResult", 'cascade:workflowStatus "entered-in-error"'],
  ["LaboratoryTestResult", 'cascade:workflowStatus "nullified"'],
  ["PrescribedOrReportedMedication", 'cascade:workflowStatus "nullified"'],
  ["MedicationDispense", 'cascade:workflowStatus "Entered In Error"'],
  ["MedicationDispense", 'cascade:workflowStatus "nullified"'],
  [
    "ClinicalNoteOrDocument",
    'cascade:noteOrDocumentContentStatus "entered-in-error"',
  ],
  ["FamilyMemberHistory", 'cascade:familyHistoryStatus "entered-in-error"'],
];

const STATES = KINDS.map(([kind, withdrawn]): Kind => [
  kind,
  { active: "", ended: "", gone: withdrawn, "gone-again": withdrawn },
]);

// WITHDRAWN_SEEDS runs more of them than a change to the rule needs kept.
const seeds = Number(process.env["WITHDRAWN_SEEDS"] ?? 3);

test("C2, C5: records withdrawn by files with no date, among made-up states of every kind, read and are listed as the vocabulary's queries say", async () => {
  let withdrawn = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { turtle, records } = madeUp(seed, STATES);
    const index = new PodIndex(
      newPodStore(),
      { read: () => Promise.resolve(undefined) },
      ADDRESS,
    );
    index.store.load(
      "files/all.ttl",
      await parsed(PREFIXES + turtle, "files/all.ttl"),
    );
    index.workOutAll();
    const held = asHeld(index.store, records.keys());
    assert.deepEqual(
      [...held].sort(),
      [...(await asRuled(await derived(index.store)))].sort(),
      `seed ${String(seed)}`,
    );
    withdrawn += [...held.values()].filter((each) =>
      each.includes("no-basis"),
    ).length;
  }
  assert.ok(withdrawn > 10 * seeds, String(withdrawn));
});
