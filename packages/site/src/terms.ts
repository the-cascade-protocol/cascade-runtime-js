import {
  type CodeSystem,
  inUtc,
  type Literal,
  RDF,
  type Term,
  type Triple,
  written,
  XSD,
} from "@cascade-runtime/runtime";

export const COPY = "pod/";
export const STATED = "pod/Which file states each thing";
export const CALLED = "pod/What everything is called";
export const HISTORY = "pod/What happened, in order";
export const PEOPLE = "pod/Who said what, by maker";
export const IMPORTED = "pod/What each import brought in";
export const FILED = "pod/What each matcher run filed";
export const PULLED = "pod/What each pull answered and refused";
const TYPE = `${RDF}type`;

export const PREFIXES: Readonly<Record<string, string>> = {
  bridge: "https://ns.cascadeprotocol.org/bridge/v1-draft#",
  cascade: "https://ns.cascadeprotocol.org/cascade#",
  dcat: "http://www.w3.org/ns/dcat#",
  dct: "http://purl.org/dc/terms/",
  foaf: "http://xmlns.com/foaf/0.1/",
  ldp: "http://www.w3.org/ns/ldp#",
  oa: "http://www.w3.org/ns/oa#",
  obo: "http://purl.obolibrary.org/obo/",
  org: "http://www.w3.org/ns/org#",
  owl: "http://www.w3.org/2002/07/owl#",
  pav: "http://purl.org/pav/",
  pim: "http://www.w3.org/ns/pim/space#",
  prov: "http://www.w3.org/ns/prov#",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  semapv: "https://w3id.org/semapv/vocab/",
  skos: "http://www.w3.org/2004/02/skos/core#",
  solid: "http://www.w3.org/ns/solid/terms#",
  sssom: "https://w3id.org/sssom/",
  void: "http://rdfs.org/ns/void#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
};
/** The types that make a term a property: its page is in `properties/` of its prefix's folder. */
export const PROPERTY_TYPES: ReadonlySet<string> = new Set([
  "http://www.w3.org/2002/07/owl#ObjectProperty",
  "http://www.w3.org/2002/07/owl#DatatypeProperty",
  "http://www.w3.org/2002/07/owl#AnnotationProperty",
  `${RDF}Property`,
]);
export const LOCAL_NAME = /^[A-Za-z](?:[A-Za-z0-9_.-]*[A-Za-z0-9_-])?$/;

/** The IRI as prefix:name, or undefined. */
export function prefixed(iri: string): string | undefined {
  for (const [prefix, namespace] of Object.entries(PREFIXES)) {
    const local = iri.slice(namespace.length);
    if (iri.startsWith(namespace) && LOCAL_NAME.test(local))
      return `${prefix}:${local}`;
  }
  return undefined;
}

/** The IRI a prefix:name stands for, or undefined when this site knows no such prefix. */
export function expanded(prefix: string, local: string): string | undefined {
  const namespace = Object.hasOwn(PREFIXES, prefix)
    ? PREFIXES[prefix]
    : undefined;
  return namespace === undefined || !LOCAL_NAME.test(local)
    ? undefined
    : `${namespace}${local}`;
}

/** The label of the first registered code system whose URI space the IRI starts with, and the code after it, or undefined. */
export function code(
  iri: string,
  codeSystems: readonly CodeSystem[],
): [system: string, code: string] | undefined {
  const found = codeSystems.find(({ uriSpace }) => iri.startsWith(uriSpace));
  return found && [found.label, iri.slice(found.uriSpace.length)];
}

/**
 * The page of the code at its publisher, from the template its code system registers, or undefined: a code IRI is no
 * page, and most do not resolve.
 */
export function codePage(
  iri: string,
  codeSystems: readonly CodeSystem[],
): string | undefined {
  const found = codeSystems.find(({ uriSpace }) => iri.startsWith(uriSpace));
  return found?.pageTemplate?.replace("{code}", () =>
    encodeURIComponent(iri.slice(found.uriSpace.length)),
  );
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** The day of an ISO date as `2 Nov 2022`, or undefined where the date does not exist. */
function dayOf(date: string): string | undefined {
  const [year, month, day] = date.split("-").map(Number);
  const at = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0));
  return at.getUTCFullYear() === year &&
    at.getUTCMonth() === (month ?? 0) - 1 &&
    at.getUTCDate() === day
    ? `${day} ${MONTHS[(month ?? 0) - 1]} ${year}`
    : undefined;
}

/**
 * The one way every page writes a time: `2 Mar 2026 19:00` in UTC, a time with no zone read as UTC, a date alone as
 * `2 Nov 2022`. Anything else is as it was written.
 */
export function when(value: string | undefined): string {
  if (value === undefined) return "";
  if (/^\d{4}-\d\d-\d\d(?:Z|[+-]\d\d:\d\d)?$/.test(value))
    return dayOf(value.slice(0, 10)) ?? value;
  const form = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(Z|[+-]\d\d:\d\d)?$/;
  const zone = form.exec(value);
  if (zone === null) return value;
  const zoned = zone[1] === undefined ? `${value}Z` : value;
  try {
    const utc = inUtc(zoned);
    const day = dayOf(utc.slice(0, 10));
    return day === undefined ? value : `${day} ${utc.slice(11, 16)}`;
  } catch {
    return value;
  }
}

/** A literal as the site shows it: a time or a date as {@link when} writes it, anything else as written. */
export function shown(literal: Literal): string {
  return literal.datatype.value === `${XSD}dateTime` ||
    literal.datatype.value === `${XSD}date`
    ? when(literal.value)
    : literal.value;
}

/** Each term the statements write, a type's class or else the predicate, with how many write it. */
export function terms(added: readonly Triple[]): [Term, number][] {
  const counted = new Map<string, [Term, number]>();
  for (const [, predicate, value] of added) {
    const term = predicate.value === TYPE ? value : predicate;
    const key = written(term);
    counted.set(key, [term, (counted.get(key)?.[1] ?? 0) + 1]);
  }
  return [...counted.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, found]) => found);
}
