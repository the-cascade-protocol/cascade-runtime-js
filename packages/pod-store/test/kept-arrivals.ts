import assert from "node:assert/strict";
import {
  type Files,
  OxigraphStore,
  References,
  storeMatcherInputs,
} from "@cascade-runtime/runtime";
import type { StoreInputs } from "../src/kept.js";
import type { Kept } from "../src/node.js";
import { vocabulary } from "./fixtures.js";

// What the tests of a store kept between sessions share: the inputs of a store with a matcher, every read it gives, and the pods' files.

/** The inputs of a store a pod keeps: the layout, and the matcher, which reads the rule list the vocabulary ships. */
export async function matching(): Promise<StoreInputs> {
  const references = await References.of(
    vocabulary.files,
    "runtime/rule-list/",
    () => new OxigraphStore(),
    vocabulary.files,
  );
  return {
    layout: vocabulary.layout,
    matcher: async () =>
      storeMatcherInputs(
        references,
        vocabulary.files,
        false,
        () => new OxigraphStore(),
      ),
  };
}

/** Every read the store gives, each as a plain value, or the words it refused in. */
export function everyRead(kept: Kept): Record<string, unknown> {
  const { reads } = kept;
  const include = ["lead", "members", "history", "from", "notes"] as const;
  const asked: Record<string, () => unknown> = {
    entries: () => reads.entries({ limit: 500, include }),
    rows: () => reads.entries({ limit: 500 }, "whole"),
    counts: () => reads.counts(),
    // The order of a page is the same in every store, whatever order its files arrived in, and so is who is answered.
    byName: () => reads.entries({ limit: 500, sort: "name" }),
    byNameDescending: () =>
      reads.entries({ limit: 500, sort: "name", order: "desc" }),
    byDate: () => reads.entries({ limit: 500, sort: "date" }),
    byDateDescending: () =>
      reads.entries({ limit: 500, sort: "date", order: "desc" }),
    answered: () =>
      reads.entries({ kind: "medication", answered: true, limit: 500 }),
    unanswered: () =>
      reads.entries({ kind: "medication", answered: false, limit: 500 }),
    // The notes that stand, newest first: read from the annotations' own rows, so the same in every store.
    notes: () => reads.notes({ limit: 500 }),
    notesFirstTwo: () => reads.notes({ limit: 2 }),
    countsAnswered: () => reads.counts({ kind: "medication", answered: true }),
    // The filters read columns of the entry, so they too are the same in every store.
    byEntered: () => reads.entries({ entered: true, limit: 500 }),
    byNotEntered: () => reads.entries({ entered: false, limit: 500 }),
    countsEntered: () => reads.counts({ entered: true }),
    listedAllergies: () =>
      reads.entries({
        kind: "allergy",
        status: ["active", null],
        noneKnown: false,
        limit: 500,
      }),
    leftOutConditions: () =>
      reads.entries({
        kind: "condition",
        notStatus: ["ruled out", "refuted", "entered-in-error"],
        limit: 500,
      }),
    reportsWithText: () =>
      reads.entries({
        kind: "report",
        hasText: true,
        class: "other",
        limit: 500,
      }),
    ecgsAndImaging: () =>
      reads.counts({ kind: "report", class: ["ecg", "imaging"] }),
    labClasses: () =>
      reads.counts({ kind: "lab-result", class: ["ecg", "questionnaire"] }),
    notesWithText: () => reads.counts({ kind: "note", hasText: true }),
    review: () => reads.review(),
    leftOut: () => reads.leftOut(),
    imports: () => reads.imports({}),
    activity: () => reads.activity({}),
    audit: () => reads.audit({}),
    people: () => reads.people(),
    subjects: () => reads.subjects(),
    allFacts: () => reads.allFacts(),
    personFacts: () => reads.personFacts(),
    labResults: () => reads.labResults(),
    medicationHistory: () => reads.medicationHistory(),
    variants: () => reads.variants(),
    variantReports: () => reads.variantReports(),
    joinedBy: () => reads.joinedBy(),
    exportLens: () => reads.exportLens(),
  };
  const read: Record<string, unknown> = {};
  const answer = (name: string, run: () => unknown) => {
    try {
      read[name] = JSON.parse(JSON.stringify(run() ?? null));
    } catch (error) {
      read[name] = `refused: ${String(error)}`;
    }
  };
  for (const [name, run] of Object.entries(asked)) answer(name, run);
  const listed = reads.entries({ limit: 500, include });
  assert.equal(listed.next, undefined);
  for (const item of listed.items) {
    const ref = item.ref;
    if (ref === undefined) continue;
    answer(`entry ${ref}`, () => reads.entry(ref, { include }));
    answer(`lead ${ref}`, () =>
      reads.leadStatements(
        "lead",
        (item.lead?.statements ?? []).map((each) => each.predicate),
      ),
    );
    for (const member of item.members ?? []) {
      answer(`from ${member.record}`, () => reads.recordFrom(member.record));
      answer(`record ${member.record}`, () =>
        reads.record(member.record, { history: true }),
      );
      answer(`judgment ${member.record}`, () => reads.judgment(member.record));
      answer(`holds ${member.record}`, () => reads.holds(member.record));
    }
  }
  return read;
}

/** Copies each file of `from` that `to` lacks, or holds other bytes of, to `to`; the paths it copied. */
export async function copied(
  from: Pick<Files, "list" | "read">,
  to: Pick<Files, "list" | "read" | "write">,
  only: (path: string) => boolean = () => true,
): Promise<string[]> {
  const copiedPaths: string[] = [];
  for (const path of await from.list("")) {
    if (!only(path)) continue;
    const bytes = await from.read(path);
    const there = await to.read(path);
    if (bytes === undefined) continue;
    if (
      there !== undefined &&
      there.length === bytes.length &&
      there.every((byte, at) => byte === bytes[at])
    )
      continue;
    await to.write(path, bytes);
    copiedPaths.push(path);
  }
  return copiedPaths;
}

/** The paths of `from` that `to` lacks or holds other bytes of, without copying them. */
export async function arrivedFrom(
  from: Pick<Files, "list" | "read">,
  to: Pick<Files, "read">,
): Promise<string[]> {
  const found: string[] = [];
  for (const path of await from.list("")) {
    const bytes = await from.read(path);
    const there = await to.read(path);
    if (
      bytes !== undefined &&
      (there === undefined ||
        there.length !== bytes.length ||
        !there.every((byte, at) => byte === bytes[at]))
    )
      found.push(path);
  }
  return found;
}
