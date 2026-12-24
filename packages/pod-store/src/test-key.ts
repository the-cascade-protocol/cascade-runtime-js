import { long } from "./terms.js";

// A lab result's test key, the vocabulary's runtime/currency.feature, rule C10, which api/entries.schema.json gives as
// the `test` of a lab result's row: which results are one test.

/**
 * The code systems a cascade:testCode IRI is in, by the stem its codes start with, and the URI FHIR's Coding.system names
 * each by: the vocabulary's ontologies/cascade.ttl, cascade:LOINC and cascade:SNOMEDCT (`void:uriSpace`,
 * `cascade:codingSystemUri`). The vocabulary says a cascade:testCode is in one of these two and no other. The stems
 * are copies of `codeStems` in the cascade-runtime package's terms.ts, which this package cannot import: cascade-runtime
 * depends on it. The SNOMED CT system URI is a copy of `cascade:codingSystemUri`, which the runtime does not keep.
 */
const LOINC = "http://loinc.org/rdf/";
const SYSTEMS: readonly (readonly [string, string])[] = [
  ["http://snomed.info/id/", "http://snomed.info/sct"],
];

/** The datatypes of a literal that names no code system: one without a datatype of its own. */
const NO_SYSTEM = new Set([
  "",
  "http://www.w3.org/2001/XMLSchema#string",
  "http://www.w3.org/1999/02/22-rdf-syntax-ns#langString",
]);

/** A code IRI's tail after its stem, percent-decoded as the stem's rule encodes it; as it is when it does not decode. */
function tail(iri: string, stem: string): string {
  const encoded = iri.slice(stem.length);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

/** The least of some texts by string order, or undefined for none. */
function least(texts: readonly string[]): string | undefined {
  return texts.reduce<string | undefined>(
    (low, each) => (low === undefined || each < low ? each : low),
    undefined,
  );
}

/**
 * A name made plain: NFC, lower-cased in any script, trimmed, each run of spaces made one, then every trailing space and
 * every trailing one of `.` `,` `:` `;` `!` `?` taken off, once, from the end; no other character is (quotes, `%`, `#`,
 * `*`, `/`, dashes and closing brackets stay).
 */
export function plainName(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[\s.,:;!?]+$/u, "");
}

/**
 * The test key of a lab result whose lead's current version states `codes` (its cascade:testCode IRIs), `inOtherSystems`
 * (its cascade:testCodeInOtherSystem literals, each its code and its datatype) and `name`: its LOINC code, bare, the least
 * if several; else `<system>|<code>` of the least of its other codes; else `name:` and its name made plain; else none.
 */
export function testKey(
  codes: readonly string[],
  inOtherSystems: readonly {
    readonly code: string;
    readonly datatype: string;
  }[],
  name: string | null,
): string | null {
  const iris = codes.map(long);
  const loinc = least(
    iris
      .filter((iri) => iri.startsWith(LOINC))
      .map((iri) => tail(iri, LOINC))
      .filter((code) => code !== ""),
  );
  if (loinc !== undefined) return loinc;
  const other = least([
    ...iris.flatMap((iri) => {
      const system = SYSTEMS.find(([stem]) => iri.startsWith(stem));
      return system === undefined || iri.length === system[0].length
        ? []
        : [`${system[1]}|${tail(iri, system[0])}`];
    }),
    ...inOtherSystems.flatMap(({ code, datatype }) => {
      const system = long(datatype);
      return NO_SYSTEM.has(system) || code === "" ? [] : [`${system}|${code}`];
    }),
  ]);
  if (other !== undefined) return other;
  const plain = name === null ? "" : plainName(name);
  return plain === "" ? null : `name:${plain}`;
}
