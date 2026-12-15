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

/**
 * The value with its blank nodes named apart from the number of the file they are in, which a store made whole and one
 * that took files in give alike only by chance, and a list of them in an order that does not depend on it.
 */
function unnumbered(value: unknown): unknown {
  if (typeof value === "string") return value.replaceAll(/_:\d+\./g, "_:");
  if (Array.isArray(value)) {
    const items = value.map(unnumbered);
    return items.some(
      (each) =>
        typeof each === "object" &&
        each !== null &&
        String((each as { id?: unknown }).id).startsWith("_:"),
    )
      ? items.sort((one, other) =>
          JSON.stringify(one).localeCompare(JSON.stringify(other)),
        )
      : items;
  }
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [key, unnumbered(each)]),
    );
  return value;
}

/** Every read the store gives, each as a plain value, or the words it refused in. */
export function everyRead(kept: Kept): Record<string, unknown> {
  const { reads } = kept;
  const include = ["lead", "members", "history", "from"] as const;
  const asked: Record<string, () => unknown> = {
    entries: () => reads.entries({ limit: 500, include }),
    rows: () => reads.entries({ limit: 500 }, "whole"),
    counts: () => reads.counts(),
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
      read[name] = unnumbered(JSON.parse(JSON.stringify(run() ?? null)));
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
