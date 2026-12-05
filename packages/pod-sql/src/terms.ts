import {
  instantKey,
  type Term,
  type Triple,
  written,
} from "@cascade-runtime/runtime";

/** The starts of IRIs a statement keeps short, the longest first where one starts another. */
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

/** An IRI as a statement keeps it. */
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

/** One statement as the table's columns hold it. */
export interface Kept {
  readonly s: string;
  readonly p: string;
  readonly o: string;
  readonly o_type: string;
  readonly o_lang: string;
  readonly o_instant: string | null;
}

const LITERAL = 3;

function node(term: Term, file: string): string {
  return term.termType === "BlankNode"
    ? `_:${file}${term.value}`
    : short(term.value);
}

/** A file's triple as a row: its blank nodes' labels behind `file`, its IRIs kept short, a time given its instant. */
export function kept([s, p, o]: Triple, file: string): Kept {
  if (o.termType !== "Literal")
    return {
      s: node(s, file),
      p: short(p.value),
      o: node(o, file),
      o_type: "",
      o_lang: "",
      o_instant: null,
    };
  return {
    s: node(s, file),
    p: short(p.value),
    o: o.value,
    o_type: short(o.datatype.value),
    o_lang: o.language,
    o_instant: instantKey({
      kind: LITERAL,
      value: o.value,
      datatype: o.datatype.value,
    }),
  };
}

/** A row's term as N-Triples writes it, a blank node under a label of letters and digits. */
export function writtenTerm(
  value: string,
  type?: string,
  lang?: string,
): string {
  if (type === undefined || type === "") {
    if (!value.startsWith("_:")) return `<${long(value)}>`;
    let label = "";
    for (const unit of new TextEncoder().encode(value.slice(2)))
      label += unit.toString(16).padStart(2, "0");
    return `_:b${label}`;
  }
  return written({
    termType: "Literal",
    value,
    language: lang ?? "",
    datatype: { termType: "NamedNode", value: long(type) },
  });
}
