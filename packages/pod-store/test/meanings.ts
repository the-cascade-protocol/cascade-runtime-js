import { readText } from "@cascade-runtime/runtime";
import { Meanings } from "../src/index.js";
import { parsed, vocabulary } from "./fixtures.js";

/** What the vocabulary the runtime is built against says of flags and statuses. */
const terms = await parsed(
  await readText(vocabulary.files, "ontologies/cascade.ttl"),
  "ontologies/cascade.ttl",
);
export const meanings = new Meanings(terms);

/** Every code of HL7's ObservationInterpretation the vocabulary has, as its IRI. */
export const flagCodes = terms.flatMap(([subject, predicate, object]) =>
  predicate.value === "http://www.w3.org/2004/02/skos/core#inScheme" &&
  object.value ===
    "https://ns.cascadeprotocol.org/cascade#ObservationInterpretation"
    ? [subject.value]
    : [],
);
