// `enter` (the vocabulary's runtime/writes.feature, D3): the entry a JSON body of records is, as the Turtle the core files, and what
// the call answers. The keys of a record's fields are the vocabulary's own term names and their values are typed by the
// ranges the vocabulary declares, which are read from the terms the pod's vocabulary gives (`Shapes.terms`), never kept here.
import type { Referred, StoreCalls } from "@cascade-runtime/pod-store";
import {
  blank,
  enteredRecordName,
  iri,
  kindOfClass,
  literal as rdfLiteral,
  type Literal,
  nodeNames,
  parseReference,
  REFERENCE_KINDS,
  referenceOf,
  Refusal,
  type Shapes,
  THIS_VERSION,
  type Term,
  type Triple,
  type WriteCall,
} from "@cascade-runtime/runtime";
import { whenSaid } from "./judging.js";
import { type Model, modelFiled, proposerOf } from "./proposals.js";
import type { NotWritten, WriteContext } from "./writes.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const FOAF = "http://xmlns.com/foaf/0.1/";
const VCARD = "http://www.w3.org/2006/vcard/ns#";
const PROV = "http://www.w3.org/ns/prov#";
const OWL = "http://www.w3.org/2002/07/owl#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const SH = "http://www.w3.org/ns/shacl#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const VOID = "http://rdfs.org/ns/void#";
const XSD = "http://www.w3.org/2001/XMLSchema#";

/**
 * The classes whose nodes `enter` takes (the vocabulary's runtime/writes.feature, D3): the nodes the vocabulary names by
 * cascade:NestedNodeNamingRule that a person states. A node of any other class (an attachment, a padded time, a value absent
 * for a reason) is not entered.
 *
 * The list is kept here because the vocabulary marks no node class a person states (cascade-vocabulary#846): the only
 * marker is prose, NestedNodeNamingRule in a class's comment. A test reads the ontology's classes and the schema's keys
 * and fails when a class that carries record-level keys is missing from this list.
 */
export const NODE_CLASSES = [
  "StructuredDosage",
  "DispenseRequest",
  "AllergyReaction",
  "ReferenceRange",
  "ObservationComponent",
  "Quantity",
  "SampledData",
  "ReportMedia",
  "ConditionStage",
  "ConditionEvidence",
  "VaccinationProtocol",
  "VaccinationReaction",
  "FocalDevice",
  "Ingredient",
  "Batch",
  "RequestedSubstitution",
  "DispensedSubstitution",
  "InitialFill",
  "FamilyMemberCondition",
  "PersonName",
  "Address",
  "ContactPoint",
  "Communication",
  "Race",
  "Ethnicity",
  "TribalAffiliation",
  "ContactParty",
  "HealthcareParticipant",
].map((name) => `${CASCADE}${name}`);
const STRUCTURED_DOSAGE = `${CASCADE}StructuredDosage`;

const IRI = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s<>"{}|\\^`]+$/;
const INTEGERS = [
  "integer",
  "int",
  "long",
  "short",
  "nonNegativeInteger",
  "positiveInteger",
].map((name) => `${XSD}${name}`);
const REAL = ["decimal", "double", "float"].map((name) => `${XSD}${name}`);

interface Property {
  /** The property's full name, in the namespace the vocabulary defines it in. */
  readonly iri: string;
  readonly object: boolean;
  /** The datatypes a literal property's values are of, as its range gives them: none when it gives none. */
  readonly ranges: readonly string[];
  /** The classes the property is declared of, as its domain gives them: none when it gives none. */
  readonly domains: readonly string[];
  /** The node class the property's range is, when it is one of those `enter` takes: its values are nodes. */
  readonly node: string | undefined;
}

/** What the pod's vocabulary says that an entry's fields need: its properties and its code systems' IRI stems. */
export interface Vocabulary {
  readonly properties: ReadonlyMap<string, Property>;
  /** `foaf:name`, a string: what a related person's `name` is, where a patient profile's is `cascade:name`, a node. */
  readonly wholeName: Property | undefined;
  readonly stems: ReadonlyMap<string, string>;
  /** For each class, the full names of the properties its shape names: by `sh:targetSubjectsOf` and by a top-level `sh:path`. */
  readonly shaped: ReadonlyMap<string, ReadonlySet<string>>;
  /** The properties each class's shape forbids a record to state (`sh:maxCount 0`): no key of that class. */
  readonly forbidden: ReadonlyMap<string, ReadonlySet<string>>;
  /** The full names of the properties the vocabulary's derivations give, which are not entered. */
  readonly derived: ReadonlySet<string>;
}

const READ = new WeakMap<Shapes, Vocabulary>();

/**
 * The properties the vocabulary defines in its namespace, in FOAF's (a person's `foaf:name`) and in vCard's (the parts
 * of an address), by local name, and each code system's `void:uriSpace` by its `cascade:codingSystemUri`. A name two
 * define is the vocabulary's, but `foaf:name` is kept apart.
 */
export function vocabularyOf(shapes: Shapes): Vocabulary {
  const held = READ.get(shapes);
  if (held !== undefined) return held;
  const by = new Map<string, Triple[]>();
  for (const triple of shapes.terms) {
    const key = `${triple[0].termType}:${triple[0].value}`;
    const found = by.get(key);
    if (found === undefined) by.set(key, [triple]);
    else found.push(triple);
  }
  const of = (term: { termType: string; value: string }, predicate: string) =>
    (by.get(`${term.termType}:${term.value}`) ?? [])
      .filter(([, p]) => p.value === predicate)
      .map(([, , o]) => o);
  const list = (head: Triple[2]): Triple[2][] => {
    const items: Triple[2][] = [];
    for (
      let node = head;
      node.value !== `${RDF}nil` && items.length < 100;
      node = of(node, `${RDF}rest`)[0] ?? iriOf(`${RDF}nil`)
    ) {
      const [first] = of(node, `${RDF}first`);
      if (first !== undefined) items.push(first);
    }
    return items;
  };
  const properties = new Map<string, Property>();
  let wholeName: Property | undefined;
  const stems = new Map<string, string>();
  for (const [s, p, o] of shapes.terms) {
    if (p.value !== `${RDF}type` || s.termType !== "NamedNode") continue;
    const namespace = [CASCADE, FOAF, VCARD].find((each) =>
      s.value.startsWith(each),
    );
    if (
      namespace !== undefined &&
      (o.value === `${OWL}DatatypeProperty` ||
        o.value === `${OWL}ObjectProperty`)
    ) {
      const classesOf = (predicate: string) =>
        of(s, predicate).flatMap((each) =>
          each.termType === "NamedNode"
            ? [each.value]
            : of(each, `${OWL}unionOf`)
                .flatMap(list)
                .map(({ value }) => value),
        );
      const ranges = classesOf(`${RDFS}range`);
      const domains = classesOf(`${RDFS}domain`);
      const property = {
        iri: s.value,
        object: o.value === `${OWL}ObjectProperty`,
        ranges,
        domains,
        node:
          o.value === `${OWL}ObjectProperty`
            ? ranges.find((each) => NODE_CLASSES.includes(each))
            : undefined,
      };
      if (s.value === `${FOAF}name`) wholeName = property;
      const local = s.value.slice(namespace.length);
      if (namespace === CASCADE || !properties.has(local))
        properties.set(local, property);
    }
    if (o.value === `${CASCADE}CodeSystem`) {
      const [uri] = of(s, `${CASCADE}codingSystemUri`);
      const [space] = of(s, `${VOID}uriSpace`);
      if (uri !== undefined && space !== undefined)
        stems.set(uri.value, space.value);
    }
  }
  const shaped = new Map<string, Set<string>>();
  const forbidden = new Map<string, Set<string>>();
  const shapeBy = new Map<string, Triple[]>();
  for (const triple of shapes.shapeTriples) {
    const key = `${triple[0].termType}:${triple[0].value}`;
    shapeBy.set(key, [...(shapeBy.get(key) ?? []), triple]);
  }
  const shapeOf = (term: { termType: string; value: string }, p: string) =>
    (shapeBy.get(`${term.termType}:${term.value}`) ?? [])
      .filter(([, predicate]) => predicate.value === p)
      .map(([, , o]) => o);
  for (const [shape, p, cls] of shapes.shapeTriples) {
    if (p.value !== `${SH}targetClass`) continue;
    const named = shaped.get(cls.value) ?? new Set<string>();
    shaped.set(cls.value, named);
    for (const each of shapeOf(shape, `${SH}targetSubjectsOf`))
      named.add(each.value);
    const none = forbidden.get(cls.value) ?? new Set<string>();
    forbidden.set(cls.value, none);
    const add = (property: { termType: string; value: string }) => {
      const closed = shapeOf(property, `${SH}maxCount`).some(
        (count) => count.value === "0",
      );
      for (const path of shapeOf(property, `${SH}path`))
        if (path.termType === "NamedNode")
          (closed ? none : named).add(path.value);
    };
    for (const property of shapeOf(shape, `${SH}property`)) {
      add(property);
      // A shape that reaches a record's versions (sh:inversePath prov:specializationOf) and holds a node shape to them
      // names the properties of that shape too: they are the version's, and a version is what a record's fields enter.
      const viaVersions = shapeOf(property, `${SH}path`).some((path) =>
        shapeOf(path, `${SH}inversePath`).some(
          (inverse) => inverse.value === `${PROV}specializationOf`,
        ),
      );
      if (viaVersions)
        for (const version of shapeOf(property, `${SH}node`))
          for (const inner of shapeOf(version, `${SH}property`)) add(inner);
    }
  }
  const read = {
    properties,
    wholeName,
    stems,
    shaped,
    forbidden,
    derived: shapes.derived,
  };
  READ.set(shapes, read);
  return read;
}

/** The classes whose `name` is `foaf:name`, a string as written, where a patient profile's is `cascade:name`, a node. */
const WHOLE_NAMED: ReadonlySet<string> = new Set(
  [
    "RelatedPerson",
    "FamilyMemberHistory",
    "HealthcarePractitioner",
    "HealthcareParticipant",
  ].map((name) => `${CASCADE}${name}`),
);

/** The property the key `key` is of a record or a node of class `cls`. */
function propertyOf(
  vocabulary: Vocabulary,
  cls: string,
  key: string,
): Property | undefined {
  return key === "name" && WHOLE_NAMED.has(cls)
    ? (vocabulary.wholeName ?? vocabulary.properties.get(key))
    : vocabulary.properties.get(key);
}

/**
 * The keys a record of class `cls` takes: the properties declared of it, those its shape names (a few fields declare no
 * class), for a class of `WHOLE_NAMED` the one FOAF key, `name`, and for an address its vCard parts, which declare no
 * class; never one a derivation gives.
 */
function keysTaken(vocabulary: Vocabulary, cls: string): string[] {
  const shaped = vocabulary.shaped.get(cls);
  return [...vocabulary.properties.keys()]
    .filter((key) => {
      const { iri, domains } = propertyOf(vocabulary, cls, key)!;
      return (
        (domains.includes(cls) ||
          shaped?.has(iri) === true ||
          (WHOLE_NAMED.has(cls) && key === "name") ||
          (cls === ADDRESS && iri.startsWith(VCARD))) &&
        !vocabulary.derived.has(iri) &&
        vocabulary.forbidden.get(cls)?.has(iri) !== true
      );
    })
    .sort();
}

const iriOf = (value: string) =>
  ({ termType: "NamedNode", value }) as unknown as Triple[2];

/** The body's records, each kind's class and fields, as `shapeRefusal` has found them well formed. */
export interface EnterRecord {
  kind: string;
  fields: { [key: string]: unknown };
}

const RELATED_PERSON = `${CASCADE}RelatedPerson`;
const ADDRESS = `${CASCADE}Address`;
const PRACTITIONER = `${CASCADE}HealthcarePractitioner`;

/** The class a record's `kind` names: a kind word of a clinical record, `related-person`, or the full name of such a class. */
function classOf(kind: string): string {
  if (kind === "related-person" || kind === RELATED_PERSON)
    return RELATED_PERSON;
  const word = REFERENCE_KINDS.get(kind);
  if (word !== undefined && word.marked) return word.classes[0]!;
  const found = IRI.test(kind) ? kindOfClass(kind) : undefined;
  if (found !== undefined && REFERENCE_KINDS.get(found)?.marked === true)
    return kind;
  const words = [
    ...[...REFERENCE_KINDS]
      .filter(([, { marked }]) => marked)
      .map(([each]) => each),
    "related-person",
  ];
  throw new Refusal(
    `${JSON.stringify(kind)} is no kind of record this pod files: a kind word (${words.join(", ")}) or the full name of its class`,
  );
}

/** The values of a field, one or a list of them. */
const valuesOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [value];

/**
 * What the fields of `records` name that is neither a full name nor a code: strings an IRI property takes as a reference,
 * that the call checks are valid before its rules refuse anything (D1), each with the field it is in.
 */
export function namesIn(
  vocabulary: Vocabulary,
  records: readonly EnterRecord[],
): NameIn[] {
  const inFields = (fields: { [key: string]: unknown }): NameIn[] =>
    Object.entries(fields).flatMap(([key, value]) => {
      const property = vocabulary.properties.get(key);
      if (property?.node !== undefined)
        // A node's own fields are named as a record's are: a bad reference inside one is the unknown-name outcome too.
        return valuesOf(value).flatMap((each) =>
          typeof each === "object" && each !== null && !Array.isArray(each)
            ? inFields(each as { [key: string]: unknown })
            : [],
        );
      return property?.object === true
        ? valuesOf(value)
            .filter(
              (each): each is string =>
                typeof each === "string" &&
                (parseReference(each) !== undefined || !IRI.test(each)),
            )
            .map((item) => ({ key, item }))
        : [];
    });
  return records.flatMap(({ fields }) => inFields(fields));
}

type NameIn = { key: string; item: string };

/** A text as SPARQL's ENCODE_FOR_URI writes it. */
function encoded(code: string): string {
  return [...new TextEncoder().encode(code)]
    .map((byte) => {
      const character = String.fromCharCode(byte);
      return /[A-Za-z0-9\-_.~]/.test(character)
        ? character
        : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");
}

/** The Turtle string literal of `text`. */
function quoted(text: string): string {
  return `"${[...text]
    .map((character) => {
      const code = character.codePointAt(0)!;
      if (character === "\\") return "\\\\";
      if (character === '"') return '\\"';
      return code < 0x20 || code === 0x7f
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : character;
    })
    .join("")}"`;
}

const real = (year: number, month: number, day: number): boolean => {
  const at = new Date(Date.UTC(2000, month - 1, day));
  at.setUTCFullYear(year);
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
};

/** The date type a text's form shows, when it reads as a real one. */
function dateTypeOf(text: string): string | undefined {
  let found = /^(\d{4})$/.exec(text);
  if (found !== null) return Number(found[1]) >= 1 ? `${XSD}gYear` : undefined;
  found = /^(\d{4})-(\d{2})$/.exec(text);
  if (found !== null)
    return Number(found[1]) >= 1 &&
      Number(found[2]) >= 1 &&
      Number(found[2]) <= 12
      ? `${XSD}gYearMonth`
      : undefined;
  found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (found !== null)
    return real(Number(found[1]), Number(found[2]), Number(found[3]))
      ? `${XSD}date`
      : undefined;
  found =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      text,
    );
  if (found === null) return undefined;
  const [y, mo, d, h, mi, s, oh, om] = found
    .slice(1)
    .map((part) => Number(part ?? 0));
  return real(y!, mo!, d!) &&
    h! <= 23 &&
    mi! <= 59 &&
    s! <= 59 &&
    oh! * 60 + om! <= 14 * 60 &&
    om! <= 59
    ? `${XSD}dateTime`
    : undefined;
}

const DATES = ["gYear", "gYearMonth", "date", "dateTime"].map(
  (name) => `${XSD}${name}`,
);
/** A time of day as xsd:time writes it, with no offset, as FHIR's `time` has none. */
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?$/;
const TEXTS = [`${XSD}string`, `${RDFS}Literal`, `${XSD}anyURI`];

const named = (ranges: readonly string[]) =>
  ranges.map((range) => range.replace(XSD, "xsd:")).join(" or ");

/** A finite number as the decimal digits it is, with no exponent and nothing lost. */
function plain(value: number): string {
  const [, sign = "", whole = "0", fraction = "", power = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(value))!;
  const digits = whole + fraction;
  const point = whole.length + Number(power);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length)
    return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Whether `value` is written as a code in a system, `{ system, code }` and no more. */
const isCode = (value: unknown): value is { system: unknown; code: unknown } =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 2 &&
  "system" in value &&
  "code" in value;

/**
 * The literal of a value of a literal property, typed by the property's range. A property that holds any literal
 * (`rdfs:Literal`) takes a code in a system, as the literal of the code typed by the system's URI.
 */
function literal(
  key: string,
  ranges: readonly string[],
  value: unknown,
): Literal {
  const refused = (shown: string) =>
    new Refusal(
      `${key} takes ${ranges.length === 0 ? "a string" : named(ranges)}, not ${shown}`,
    );
  const typed = (text: string, type: string) => rdfLiteral(text, type);
  if (isCode(value) && ranges.includes(`${RDFS}Literal`)) {
    const { system, code } = value;
    if (
      typeof system !== "string" ||
      !IRI.test(system) ||
      typeof code !== "string" ||
      code === ""
    )
      throw new Refusal(
        `${key}: a code is { system, code }, the system its URI and the code at least a character`,
      );
    return rdfLiteral(code, system);
  }
  if (typeof value === "string") {
    const date = dateTypeOf(value);
    if (date !== undefined && ranges.includes(date)) return typed(value, date);
    if (ranges.includes(`${XSD}time`)) {
      if (TIME_OF_DAY.test(value)) return typed(value, `${XSD}time`);
      throw refused(
        `${JSON.stringify(value)}: a time of day is written as 07:30:00`,
      );
    }
    if (ranges.length === 0 || ranges.some((range) => TEXTS.includes(range))) {
      return ranges.includes(`${XSD}anyURI`) &&
        !ranges.includes(`${XSD}string`) &&
        !ranges.includes(`${RDFS}Literal`)
        ? typed(value, `${XSD}anyURI`)
        : rdfLiteral(value);
    }
    if (ranges.some((range) => DATES.includes(range)))
      throw refused(
        `${JSON.stringify(value)}: a date is written as 2019, 2019-04, 2019-04-12 or 2019-04-12T10:00:00Z, as its range holds`,
      );
    throw refused(JSON.stringify(value));
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const whole = INTEGERS.find((range) => ranges.includes(range));
    const decimal = REAL.find((range) => ranges.includes(range));
    if (Number.isInteger(value) && whole !== undefined) {
      if (Number.isSafeInteger(value)) return typed(String(value), whole);
      if (decimal === undefined)
        throw refused(
          `${plain(value)}: a whole number beyond ${Number.MAX_SAFE_INTEGER} is not one the call can write exactly`,
        );
    }
    if (decimal !== undefined) return typed(plain(value), decimal);
    throw refused(String(value));
  }
  if (typeof value === "boolean" && ranges.includes(`${XSD}boolean`))
    return typed(String(value), `${XSD}boolean`);
  throw refused(JSON.stringify(value) ?? String(value));
}

/** What a value of an IRI property is: a code's IRI, a full name, the full name a reference points at, or a code in a system. */
function name(
  key: string,
  vocabulary: Vocabulary,
  resolve: (reference: string) => Referred | undefined,
  held: (iri: string) => boolean,
  value: unknown,
): string {
  if (typeof value === "string") {
    const referred = parseReference(value) !== undefined;
    if (!referred && !IRI.test(value))
      throw new Refusal(
        `${key} takes an IRI, a reference or a code in a system, not ${JSON.stringify(value)}`,
      );
    const found = resolve(value);
    if (found === undefined) {
      if (referred) throw new Refusal(`${value} is no valid reference`);
      if (held(value))
        throw new Refusal(
          `${value} is held by the pod and has no reference: ${key} takes a record or a code, named by a reference or a full name that has one`,
        );
      return value;
    }
    if (["version", "entry", "profile", "revision"].includes(found.is))
      throw new Refusal(
        `${key} names ${found.is === "entry" ? "an" : "a"} ${found.is}, ${value}: it takes a record or a code, named by a reference or a full name`,
      );
    return found.iri;
  }
  if (isCode(value)) {
    const { system, code } = value;
    if (typeof system !== "string" || typeof code !== "string" || code === "")
      throw new Refusal(
        `${key}: a code is { system, code }, each a string, the code at least a character`,
      );
    const stem = vocabulary.stems.get(system);
    if (stem === undefined)
      throw new Refusal(
        `${key}: no code system of the vocabulary has the system ${system}, so a code in it has no IRI`,
      );
    return `${stem}${encoded(code)}`;
  }
  throw new Refusal(
    `${key} takes an IRI, a reference or { system, code }, not a nested value`,
  );
}

/** What the entry's Turtle is made from: the fields collected as the triples of a version, its nodes still blank. */
interface Collected {
  readonly vocabulary: Vocabulary;
  readonly resolve: (reference: string) => Referred | undefined;
  readonly held: (iri: string) => boolean;
  readonly subject: string;
  readonly out: Triple[];
  nodes: number;
}

/**
 * Adds the triples of one field of `owner`, a version of class `cls` or a node of it, `within` being the key of the link a
 * node is reached by. A nested value is a blank node of its property's node class, its own fields added as these are.
 */
function addField(
  collected: Collected,
  owner: Triple[0],
  cls: string,
  within: string | undefined,
  kind: string,
  key: string,
  value: unknown,
): void {
  const { vocabulary, resolve, held, subject, out } = collected;
  const property = propertyOf(vocabulary, cls, key);
  if (within !== undefined) {
    if (
      property === undefined ||
      (property.iri.startsWith(FOAF) &&
        !(key === "name" && WHOLE_NAMED.has(cls))) ||
      !keysTaken(vocabulary, cls).includes(key)
    )
      throw new Refusal(
        `${key} is no property of the ${cls.slice(CASCADE.length)} that ${within} holds: the keys it takes are ${keysTaken(vocabulary, cls).join(", ")}`,
      );
  } else {
    if (property === undefined)
      throw new Refusal(
        `${key} is no property the vocabulary defines: a field is named by the local name of a property of ${CASCADE} or, for a person's name, of ${FOAF}; the keys ${kind} takes are ${keysTaken(vocabulary, cls).join(", ")}`,
      );
    const taken = keysTaken(vocabulary, cls);
    // A key whose domain is only a node class (a reaction's severity, a quantity's unit) is the node's, not the record's.
    const ofANode =
      property.domains.length > 0 &&
      property.domains.every((each) => NODE_CLASSES.includes(each));
    if (key === "name" && !taken.includes(key))
      throw new Refusal(
        `name is a field of a related person, a family history or a practitioner only: a ${kind} has no name field`,
      );
    if ((ofANode && !taken.includes(key)) || property.iri.startsWith(VCARD))
      throw new Refusal(
        `${key} is a key of a nested value, not of ${kind}: it goes inside the node it belongs to; the keys of ${kind} are ${taken.join(", ")}`,
      );
    if (property.node !== undefined && !taken.includes(key))
      throw new Refusal(
        `${key} is not a key of ${kind}: the keys of ${kind} that take a nested value are ${
          taken
            .filter(
              (each) => propertyOf(vocabulary, cls, each)?.node !== undefined,
            )
            .join(", ") || "none"
        }`,
      );
    if (property.iri.startsWith(FOAF) && key !== "name")
      throw new Refusal(
        `${key} is a FOAF property and no field of a ${kind}: the only FOAF key taken is name`,
      );
  }
  const values = valuesOf(value);
  if (values.length === 0)
    throw new Refusal(
      `${key} holds an empty list: it holds a value or a list of them`,
    );
  const predicate = iri(property!.iri);
  for (const each of values) {
    if (property!.node !== undefined) {
      if (typeof each !== "object" || each === null || Array.isArray(each))
        throw new Refusal(
          `${key} takes a nested value, an object or a list of them, not ${JSON.stringify(each) ?? String(each)}`,
        );
      if (isCode(each)) throw new Refusal(`${key}: a code is no node`);
      const fields = Object.entries(each);
      if (fields.length === 0)
        throw new Refusal(`${key}: a node holds at least one field`);
      const node = blank(`n${collected.nodes++}`);
      out.push([owner, predicate, node]);
      for (const [inner, innerValue] of fields)
        addField(collected, node, property!.node, key, kind, inner, innerValue);
    } else if (!property!.object) {
      out.push([owner, predicate, literal(key, property!.ranges, each)]);
    } else {
      const named = name(key, vocabulary, resolve, held, each);
      if (key === "patient" && named !== subject)
        throw new Refusal(
          `patient is the pod's subject, ${subject}: a record of another person is not entered here, not ${JSON.stringify(each)}`,
        );
      out.push([owner, predicate, iri(named)]);
    }
  }
}

/** The Turtle of a term. */
function turtle(term: Term): string {
  if (term.termType === "Literal")
    return term.datatype.value === `${XSD}string`
      ? quoted(term.value)
      : `${quoted(term.value)}^^<${term.datatype.value}>`;
  return `<${term.value}>`;
}

/** The dosage nodes of one record that more than one of its values named: the node's name from its version, and how many. */
export interface DosageMerged {
  readonly name: string;
  readonly count: number;
}

interface Drafted {
  readonly triples: readonly Triple[];
  readonly dosages: readonly DosageMerged[];
}

/**
 * Each record's draft: the triples of its version, `prov:specializationOf` its record, every node named by N3 under the draft
 * version (`<urn:cascade:output-N-version>#...`), and the dosages that merged.
 *
 * @throws Refusal for a kind no record's class is, a key the vocabulary defines no property of, and a value its range cannot hold.
 */
async function draftsOf(args: {
  vocabulary: Vocabulary;
  resolve: (reference: string) => Referred | undefined;
  held: (iri: string) => boolean;
  records: readonly EnterRecord[];
  subject: string;
}): Promise<Drafted[]> {
  const { vocabulary, resolve, held, records, subject } = args;
  const dosageLinks = new Set(
    [...vocabulary.properties.values()]
      .filter(({ node }) => node === STRUCTURED_DOSAGE)
      .map(({ iri: link }) => link),
  );
  const drafted: Drafted[] = [];
  for (const [position, { kind, fields }] of records.entries()) {
    const cls = classOf(kind);
    const collected: Collected = {
      vocabulary,
      resolve,
      held,
      subject,
      out: [],
      nodes: 0,
    };
    const version = iri(THIS_VERSION);
    for (const [key, value] of Object.entries(fields))
      addField(collected, version, cls, undefined, kind, key, value);
    // A practitioner's record is no one's health record: it names no patient.
    if (
      cls !== RELATED_PERSON &&
      cls !== PRACTITIONER &&
      !("patient" in fields)
    )
      collected.out.push([version, iri(`${CASCADE}patient`), iri(subject)]);
    const { triples, merged } = await nodeNames(collected.out);
    const draft = `urn:cascade:output-${position}-version`;
    const moved = <T extends Term>(term: T): T | Term =>
      term.termType === "NamedNode" && term.value.startsWith(THIS_VERSION)
        ? iri(draft + term.value.slice(THIS_VERSION.length))
        : term;
    const counts = new Map<string, number>();
    // A dosage's count starts at the one that was kept: three identical dosages are two merges and a count of three.
    for (const { link, name: node } of merged)
      if (dosageLinks.has(link)) counts.set(node, (counts.get(node) ?? 1) + 1);
    drafted.push({
      triples: [
        [
          iri(draft),
          iri(`${PROV}specializationOf`),
          iri(`urn:cascade:output-${position}`),
        ],
        ...triples.map(
          ([s, p, o]) => [moved(s), p, moved(o)] as unknown as Triple,
        ),
      ],
      dosages: [...counts].map(([node, count]) => ({ name: node, count })),
    });
  }
  return drafted;
}

/** The dosages of each record of `records` that merged, in order: what the answer says (D3), from the body alone. */
export async function dosagesMerged(args: {
  vocabulary: Vocabulary;
  resolve: (reference: string) => Referred | undefined;
  held: (iri: string) => boolean;
  records: readonly EnterRecord[];
  subject: string;
}): Promise<(readonly DosageMerged[])[]> {
  return (await draftsOf(args)).map(({ dosages }) => dosages);
}

/**
 * The entry's Turtle (A12): a session named `id`, authored by `author` in `role`, and for each record a draft of its kind's
 * class and its version, whose properties are the fields typed by their ranges, a nested value a node named by N3 under the
 * version. A clinical record's version names `subject` as its patient unless its fields name one; a related person's
 * names none. With it, the dosages of each record that merged.
 *
 * @throws Refusal for a kind no record's class is, a key the vocabulary defines no property of, and a value its range cannot hold.
 */
export async function entryTurtle(args: {
  vocabulary: Vocabulary;
  resolve: (reference: string) => Referred | undefined;
  held: (iri: string) => boolean;
  id: string;
  records: readonly EnterRecord[];
  author: string;
  role: string;
  subject: string;
  model?: Model | undefined;
  /** When it was said, where that is not now (D1a). */
  saidAt?: string | undefined;
}): Promise<{ turtle: string; dosagesMerged: (readonly DosageMerged[])[] }> {
  const { id, records, author, role, model } = args;
  const when = whenSaid(id, "startedAtTime", args.saidAt);
  const drafted = await draftsOf(args);
  await refuseUnnamedPractitioners(id, records, drafted);
  const drafts = records.map(({ kind }, position) => {
    const lines = drafted[position]!.triples.map(
      ([s, p, o]) => `${turtle(s)} ${turtle(p)} ${turtle(o)} .`,
    );
    return `<urn:cascade:output-${position}> a <${classOf(kind)}> .
${lines.join("\n")}
`;
  });
  return {
    turtle: `<${id}> a <${PROV}Activity> ;
${when.statement}  <${PROV}qualifiedAssociation> [ <${PROV}agent> <${author}> ; <${PROV}hadRole> <${CASCADE}AuthorRole> , <${CASCADE}${role}> ]${model === undefined ? "" : ` , ${proposerOf(model)}`} .
${when.node}<${author}> a <${PROV}Person> .
${model === undefined ? "" : modelFiled(model)}${drafts.join("")}`,
    dosagesMerged: drafted.map(({ dosages }) => dosages),
  };
}

/**
 * A practitioner's record has an entry only where a record names it (cascade:NamedByNoKeptRecord), so one that no
 * record of the call names would be in no entry, and `enter` answers each record with its entry: refused before
 * anything is written.
 */
async function refuseUnnamedPractitioners(
  id: string,
  records: readonly EnterRecord[],
  drafted: readonly Drafted[],
): Promise<void> {
  for (const [position, { kind }] of records.entries()) {
    if (classOf(kind) !== PRACTITIONER) continue;
    const name = await enteredRecordName(id, position);
    const named = drafted.some(({ triples }) =>
      triples.some(([, , object]) => object.value === name),
    );
    if (!named)
      throw new Refusal(
        "a practitioner is not entered on its own: a practitioner has an entry only where a record names it. Give who did it as a participant of that record, with their name",
      );
  }
}

/**
 * What `enter` answers: for each record of the body, in order, its reference, its first version's and the entry that holds it
 * now, and the dosage nodes of its version that more than one value named; for a related person its `person:` reference
 * alone, which has no version or entry reference.
 */
export async function enteredAnswer(
  store: Pick<StoreCalls, "record" | "people">,
  id: string,
  records: readonly EnterRecord[],
  merged: readonly (readonly DosageMerged[])[],
): Promise<{
  records: (
    | { ref: string }
    | {
        ref: string;
        version: string;
        entry: string;
        dosagesMerged?: { node: string; count: number }[];
      }
  )[];
}> {
  const answered = [];
  for (const [position, { kind }] of records.entries()) {
    const cls = classOf(kind);
    const word = kindOfClass(cls)!;
    const name = await enteredRecordName(id, position);
    if (cls === RELATED_PERSON) {
      if (!store.people().includes(name))
        throw new Error(
          `the person ${name} of ${id} is not in the pod after it was entered`,
        );
      answered.push({ ref: referenceOf(name, word)! });
      continue;
    }
    const found = store.record(name, { history: true });
    const first = found?.revisions?.[0]?.version;
    if (
      found === undefined ||
      first === undefined ||
      first === null ||
      found.entry === null
    )
      throw new Error(
        `the record ${name} of ${id} is not in the pod after it was entered`,
      );
    const dosages = merged[position] ?? [];
    answered.push({
      ref: referenceOf(name, word, "r")!,
      version: referenceOf(first, word, "v")!,
      entry: found.entryRef ?? referenceOf(found.entry, word, "e")!,
      ...(dosages.length === 0
        ? {}
        : {
            dosagesMerged: dosages.map((each) => ({
              node: `${first}#${each.name}`,
              count: each.count,
            })),
          }),
    });
  }
  return { records: answered };
}

/**
 * The call `enter` once its envelope is passed (D1, D2): the entry filed by the core on the session's person as its recorder
 * and matched, as a pod's app has its runs, and what it answers.
 */
export async function enterCall(args: {
  context: WriteContext;
  made: WriteCall;
  vocabulary: Vocabulary;
  resolve: (reference: string) => Referred | undefined;
  sent: { id: string; records: EnterRecord[] };
  author: string;
  role: string;
  model: Model | undefined;
  saidAt: string | undefined;
  refuse: (why: string) => Promise<NotWritten>;
}): Promise<Record<string, unknown>> {
  const {
    context,
    made,
    vocabulary,
    resolve,
    sent,
    author,
    role,
    model,
    saidAt,
    refuse,
  } = args;
  const { core, judging, store, subject } = context;
  const recorder = made.requestingPerson;
  if (recorder === null)
    return refuse(
      "a session for no one has no recorder, so nothing is entered on it, whoever the body says said it",
    );
  let drafted: Awaited<ReturnType<typeof entryTurtle>>;
  try {
    drafted = await entryTurtle({
      vocabulary,
      resolve,
      held: (iri) => store.classesOf(iri).length > 0,
      id: sent.id,
      records: sent.records,
      author,
      role,
      subject,
      model,
      saidAt,
    });
  } catch (error) {
    if (error instanceof Refusal) return refuse(error.message);
    throw error;
  }
  const entered = await core.enter(
    {
      bytes: new TextEncoder().encode(drafted.turtle),
      base: judging.address,
      name: "the entry",
      isStartGiven: saidAt !== undefined,
    },
    recorder,
    made,
  );
  if (entered.refused !== undefined) {
    context.seen?.(entered);
    return { written: false, refused: entered.refused };
  }
  const matched =
    entered.activity === undefined
      ? undefined
      : await core.matchWithTheOwed(entered.activity);
  context.seen?.({
    ...entered,
    wrote: [...entered.wrote, ...(matched?.wrote ?? [])],
  });
  return enteredAnswer(
    (await context.stored?.()) ?? store,
    sent.id,
    sent.records,
    drafted.dosagesMerged,
  );
}
