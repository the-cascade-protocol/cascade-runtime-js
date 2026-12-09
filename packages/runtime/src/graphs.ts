import * as oxigraph from "oxigraph";
import { blank, iri, literal, type Term, type Triple } from "./rdf.js";

function term(value: oxigraph.Term): Term {
  if (value.termType === "NamedNode") return iri(value.value);
  if (value.termType === "BlankNode") return blank(value.value);
  if (value.termType === "Literal")
    return value.language
      ? literal(value.value, { language: value.language })
      : literal(value.value, value.datatype.value);
  throw new Error(`no triple holds a ${value.termType}`);
}

/** The triples of a Turtle file, its relative IRIs resolved against `base`. */
export function triples(turtle: Uint8Array, base?: string): Triple[] {
  const store = new oxigraph.Store();
  store.load(turtle, {
    format: "text/turtle",
    ...(base !== undefined && { base_iri: base }),
  });
  return store
    .match()
    .map(
      (quad): Triple =>
        [term(quad.subject), term(quad.predicate), term(quad.object)] as Triple,
    );
}
