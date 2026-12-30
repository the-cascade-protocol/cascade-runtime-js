import { Graph } from "./graph.js";
import { type Files, readText } from "./files.js";
import { iri, type Triple } from "./rdf.js";
import { CASCADE } from "./step.js";
import type { StoreFactory } from "./store.js";

const SKOS = "http://www.w3.org/2004/02/skos/core#";
const ONTOLOGY = "ontologies/cascade.ttl";

/**
 * One statement by which a version says no, as a concept of the vocabulary's `cascade:NegativeStatements` gives it: the
 * property a version states, and the value it holds. A statement with no value is stated by any value of its property.
 */
export interface NegativeStatement {
  /** The full IRI of the property: `cascade:verificationStatus`. */
  readonly property: string;
  /** The value as written (`refuted`, `true`); none for a statement any value of the property states. */
  readonly value?: string;
  /** The full IRIs of the classes it says no for (`cascade:appliesToClass`); none for a statement that does for any. */
  readonly classes?: readonly string[];
}

/**
 * The concepts of `cascade:NegativeStatements` the triples give, each with its `negativeProperty`, its `negativeValue`
 * and the classes it applies to.
 */
export function negativeStatementsOf(
  triples: Iterable<Triple>,
): readonly NegativeStatement[] {
  const graph = new Graph(triples);
  const found: NegativeStatement[] = [];
  for (const concept of graph.subjects(
    `${SKOS}inScheme`,
    iri(`${CASCADE}NegativeStatements`),
  )) {
    const property = graph.objects(concept, `${CASCADE}negativeProperty`)[0];
    if (property === undefined) continue;
    const value = graph.objects(concept, `${CASCADE}negativeValue`)[0];
    const classes = graph
      .objects(concept, `${CASCADE}appliesToClass`)
      .map((each) => each.value)
      .sort();
    found.push({
      property: property.value,
      ...(value === undefined ? {} : { value: value.value }),
      ...(classes.length === 0 ? {} : { classes }),
    });
  }
  return found.sort(
    (a, b) =>
      (a.property < b.property ? -1 : a.property > b.property ? 1 : 0) ||
      (a.value ?? "").localeCompare(b.value ?? ""),
  );
}

const read = new Map<string, Promise<readonly NegativeStatement[]>>();

/**
 * The statements of `cascade:NegativeStatements` the vocabulary gives (the matcher's M26 and the reads that count what the
 * person has, takes or was given read them, and name no status code); parsed once for each ontology file's contents at an
 * address, however many `Files` open it.
 */
export async function negativeStatements(
  vocabulary: Files,
  newStore: StoreFactory,
): Promise<readonly NegativeStatement[]> {
  const text = await readText(vocabulary, ONTOLOGY);
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    ),
  );
  const key = `${vocabulary.iri} ${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  let held = read.get(key);
  if (held === undefined) {
    held = newStore()
      .parse(text, vocabulary.iri + ONTOLOGY)
      .then(negativeStatementsOf);
    held.catch(() => read.delete(key));
    read.set(key, held);
  }
  return held;
}
