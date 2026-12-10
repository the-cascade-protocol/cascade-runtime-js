// The types a write is described by: the verdicts a person gives, and the file a write made.
import type { Triple } from "@cascade-runtime/runtime";

/** What a person says of things in the pod: the vocabulary's verdicts a person gives. */
export type Verdict =
  | "Same"
  | "Different"
  | "Before"
  | "ClockDiscounted"
  | "Erroneous"
  | "NotAbout"
  | "About";

/** A file a write made: its path in the pod, its bytes, and the records whose derived state it may change. */
export interface Written {
  readonly iri: string;
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly triples: readonly Triple[];
  /** Records, by IRI, whose current revision and entry the write worked out again. */
  readonly touched: readonly string[];
}
