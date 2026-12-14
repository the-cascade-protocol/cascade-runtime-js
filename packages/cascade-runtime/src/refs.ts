// `pod.refs`: the short references of the vocabulary's runtime/short-references.feature, over the pod's store. No Node. (Not
// `citations.ts`, which checks the values a cited record is said to hold.)
import type { Referred, StoreCalls } from "@cascade-runtime/pod-store";
import {
  parseReference,
  type ReferenceFound,
  referencesIn,
  Refusal,
} from "@cascade-runtime/runtime";

/** What a pod answers of references to its things. */
export interface PodRefs {
  /**
   * The short reference of the thing named `iri`: a record's `@r`, a version's `@v`, an entry's `@e`, or a document's,
   * judgment's, annotation's or person's. Undefined for a name the pod holds nothing under, and for a thing whose
   * reference two things of its kind share, which points at neither (R6).
   */
  of(iri: string): string | undefined;
  /**
   * What each reference points at: its full name, its kind word and what it is, a version with its record; undefined for
   * a reference that is badly written, of which the pod holds nothing, or that two things of its kind share. A full name is
   * no reference. A retracted thing, or a record judged entered in error, is still there to point at.
   */
  resolve(reference: string): Referred | undefined;
  resolve(references: readonly string[]): (Referred | undefined)[];
  /**
   * Every `[reference]` the text cites, in the order written, with where its brackets are: `start` is the index of the
   * `[` and `end` the index after the `]`. A bracket shaped as a citation is found whether it is valid or not, so that
   * `check` can say which are not.
   */
  find(text: string): ReferenceFound[];
  /**
   * Which of the references are not valid, in the order given and each once: badly written, of which the pod holds
   * nothing, of the wrong kind (`@v` for a record, a lab result's kind for a condition), shared by two things, or a full
   * name. Empty when every one is valid.
   */
  check(references: readonly string[]): { invalid: string[] };
}

/** The references of the pod whose store is `store`. */
export function podRefs(
  store: Pick<StoreCalls, "referenceOf" | "referenceTo">,
): PodRefs {
  const resolved = (reference: string): Referred | undefined => {
    const parsed = parseReference(reference);
    return parsed === undefined ? undefined : store.referenceTo(parsed);
  };
  return {
    of: (iri) => store.referenceOf(iri),
    resolve: ((given: string | readonly string[]) =>
      typeof given === "string"
        ? resolved(given)
        : given.map(resolved)) as PodRefs["resolve"],
    find: (text) => referencesIn(text),
    check(references) {
      if (
        !Array.isArray(references) ||
        references.some((each) => typeof each !== "string")
      )
        throw new Refusal("references must be a list of strings");
      return {
        invalid: [...new Set(references)].filter(
          (reference) => resolved(reference) === undefined,
        ),
      };
    },
  };
}
