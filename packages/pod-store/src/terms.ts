import type { Term } from "@cascade-runtime/runtime";

/** The starts of IRIs a cell keeps short, the longest first where one starts another. */
export const PREFIXES: readonly (readonly [string, string])[] = [
  ["cascade:", "https://ns.cascadeprotocol.org/cascade#"],
  ["prov:", "http://www.w3.org/ns/prov#"],
  ["pav:", "http://purl.org/pav/"],
  ["oa:", "http://www.w3.org/ns/oa#"],
  ["dct:", "http://purl.org/dc/terms/"],
  ["rdf:", "http://www.w3.org/1999/02/22-rdf-syntax-ns#"],
  ["rdfs:", "http://www.w3.org/2000/01/rdf-schema#"],
  ["xsd:", "http://www.w3.org/2001/XMLSchema#"],
  ["foaf:", "http://xmlns.com/foaf/0.1/"],
  ["skos:", "http://www.w3.org/2004/02/skos/core#"],
  ["solid:", "http://www.w3.org/ns/solid/terms#"],
];

/** An IRI as a cell keeps it. */
export function short(iri: string): string {
  for (const [prefix, start] of PREFIXES)
    if (iri.startsWith(start)) return prefix + iri.slice(start.length);
  return iri;
}

/** The IRI a kept name stands for. */
export function long(name: string): string {
  for (const [prefix, start] of PREFIXES)
    if (name.startsWith(prefix)) return start + name.slice(prefix.length);
  return name;
}

/**
 * An IRI or a blank node as a cell keeps it: a blank node behind the path of the file it is in, written as a URI
 * component so no space is in it. A path is loaded once, so two files' blank nodes never meet, and the id is the same
 * in a store filled file by file and in one made whole, whatever order the files came in.
 */
export function kept(
  term: { readonly termType: string; readonly value: string },
  path: string,
): string {
  return term.termType === "BlankNode"
    ? `_:${encodeURIComponent(path)}#${term.value}`
    : short(term.value);
}

/** The IRI or blank node a cell keeps, a blank node under a label of letters and digits. */
export function thing(cell: string): Term {
  if (!cell.startsWith("_:"))
    return { termType: "NamedNode", value: long(cell) };
  let label = "b";
  for (const unit of new TextEncoder().encode(cell.slice(2)))
    label += unit.toString(16).padStart(2, "0");
  return { termType: "BlankNode", value: label };
}

/** Whether a statement's object is an IRI or a blank node, which has neither datatype nor language. */
export const isNode = (said: Record<string, unknown>): boolean =>
  String(said["datatype"] ?? "") === "" && String(said["lang"] ?? "") === "";

/** A statement's object: an IRI written out in full, a literal as it is. */
export const objectOf = (said: Record<string, unknown>): string =>
  isNode(said) ? long(String(said["object"])) : String(said["object"]);
