import { SaxesParser, type SaxesTagNS } from "saxes";

const BRIDGE = "https://ns.cascadeprotocol.org/bridge/v1-draft#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const HL7 = "urn:hl7-org:v3";
const SLICE = 1 << 24;
const US_REALM_HEADER = "2.16.840.1.113883.10.20.22.1.1";
const NPI_ROOT = "2.16.840.1.113883.4.6";
const NPI = "http://hl7.org/fhir/sid/us-npi";
const OID = /^[0-2](\.(0|[1-9][0-9]*))+$/;
const UUID =
  /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const HEADER = ["ClinicalDocument"];
const CUSTODIAN = [
  "ClinicalDocument",
  "custodian",
  "assignedCustodian",
  "representedCustodianOrganization",
];
const PATIENT = ["ClinicalDocument", "recordTarget", "patientRole"];
const SECTION = [
  "ClinicalDocument",
  "component",
  "structuredBody",
  "component",
  "section",
];

/** The files a download is read from, by path. */
export interface DownloadFiles {
  read(path: string): Promise<Uint8Array | undefined>;
  /** The path of every file under a zip's folder. */
  list?(folder: string): Promise<string[]>;
}

export interface CcdaDocument {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  facts(importStarted: string): Uint8Array;
}

export interface CcdaIndexEntry {
  readonly source?: string;
  /** The software the document's header says made it. */
  readonly system?: string;
  readonly kind?: string;
  readonly section?: string;
  readonly received?: string;
  readonly patient?: CcdaPatient;
}

/**
 * A patientRole's patient as the adapter writes its profile's version: each of its names, and its first birthTime that
 * is a time, as the XSD value it stands for.
 */
export interface CcdaPatient {
  names?: CcdaName[];
  birthDate?: string;
}

/**
 * A name of the patient: its first given name and first family name, else the text it is written as; its use as FHIR's
 * name use; and the end of its validTime, which makes it a previous name.
 */
export interface CcdaName {
  given?: string;
  family?: string;
  whole?: string;
  use?: string;
  end?: string;
}

const NAME = [...PATIENT, "patient", "name"];

/**
 * HL7's EntityNameUse as FHIR's name use, as the vocabulary's `cascade:nameUse` says: by C-CDA on FHIR's concept map
 * (https://hl7.org/fhir/us/ccda/ConceptMap-CF-NameUse.json, 2.0.0), which holds L, C, A and P, and for OR, T, ANON, OLD
 * and M, which it does not, by FHIR R4's own (https://hl7.org/fhir/R4/cm-name-use-v3.json). A code of neither is no use.
 * `P` is a nickname only where a part of the name has the qualifier `CL`.
 */
const NAME_USES: ReadonlyMap<string, string> = new Map([
  ["L", "usual"],
  ["C", "official"],
  ["A", "nickname"],
  ["P", "anonymous"],
  ["OR", "official"],
  ["T", "temp"],
  ["ANON", "anonymous"],
  ["OLD", "old"],
  ["M", "maiden"],
]);

/** Of a name of several uses, the one it is: the first of these that one of its codes maps to. */
const USE_ORDER = [
  "old",
  "anonymous",
  "temp",
  "maiden",
  "nickname",
  "official",
  "usual",
];

/** The use of a name of these codes, `called` where one of its parts has the qualifier `CL`. */
function useOf(codes: readonly string[], called: boolean): string | undefined {
  const mapped = codes.map((code) =>
    code === "P" && called ? "nickname" : NAME_USES.get(code),
  );
  return USE_ORDER.find((use) => mapped.includes(use));
}

interface Section {
  title?: string;
  entries: number;
  /** The roots of its `templateId`s. */
  readonly templates: string[];
  /** The kind of each record the C-CDA adapter makes of its entries' statements. */
  readonly kinds: string[];
}

/** An element of an entry, as far as the C-CDA adapter's tables tell a statement by it. */
interface Element {
  readonly name: string;
  readonly templates: string[];
  readonly children: Element[];
  readonly mood?: string;
  readonly negated: boolean;
  /** What its `sdtc:category` elements say of a laboratory: undefined where it states no category. */
  laboratory?: boolean;
}

const AUTHOR_DEVICE = [
  "ClinicalDocument",
  "author",
  "assignedAuthor",
  "assignedAuthoringDevice",
];

const C = "2.16.840.1.113883.10.20.22.";
const MEDICATIONS = [`${C}2.1`, `${C}2.1.1`];
const RESULTS = [`${C}2.3`, `${C}2.3.1`];

const CATEGORY = "{urn:hl7-org:sdtc}category";
/** The categories that say laboratory, as the adapter's category.rs lists them: a code system's OID, then a code. */
const SAYS_LABORATORY = [
  ["2.16.840.1.113883.4.642.1.1125", "laboratory"],
  ["2.16.840.1.113883.18.29", "lab"],
  ["2.16.840.1.113883.12.74", "lab"],
];

/** The kind of a Result Observation, until its category tells which of the two it is. */
const RESULT = "result";

/**
 * The `from` of each table of the C-CDA adapter that makes a record (cascade-bridge-adapter-ccda tables/*.yaml, read as
 * entry.rs `found` reads them), with the word queries/derivations/records.rq gives the class the table's records become.
 * `at` is the path from the entry to the statement and `when` the template the statement states; `holder` a template the
 * element directly in the entry states, `section` the templates one of which the section states, `not` a template the
 * statement does not state, `moods` the moods it is in, and `negated` false leaves out one whose `negationInd` is true.
 * A result is a lab result where its own category, or its organizer's when it states none, says laboratory. A specimen is
 * not counted: many statements name one.
 */
const STATEMENTS: readonly {
  readonly kind: string;
  readonly at: readonly string[];
  readonly when: string;
  readonly holder?: string;
  readonly section?: readonly string[];
  readonly not?: readonly string[];
  readonly moods?: readonly string[];
  readonly negated?: false;
}[] = [
  {
    kind: "Allergy",
    at: ["act", "entryRelationship", "observation"],
    when: `${C}4.7`,
  },
  { kind: "Allergy", at: ["act", "observation"], when: `${C}4.7` },
  {
    kind: "Condition",
    at: ["act", "entryRelationship", "observation"],
    when: `${C}4.4`,
    holder: `${C}4.3`,
  },
  {
    kind: "Condition",
    at: ["act", "observation"],
    when: `${C}4.4`,
    holder: `${C}4.3`,
  },
  { kind: "Immunization", at: ["substanceAdministration"], when: `${C}4.52` },
  {
    kind: "Medication",
    at: ["substanceAdministration"],
    when: `${C}4.16`,
    section: MEDICATIONS,
    not: [`${C}4.52`],
    moods: ["INT", "EVN"],
    negated: false,
  },
  { kind: "Note or document", at: ["act"], when: `${C}4.202` },
  { kind: "Procedure", at: ["procedure"], when: `${C}4.14` },
  { kind: "Report", at: ["organizer"], when: `${C}4.1`, section: RESULTS },
  {
    kind: RESULT,
    at: ["organizer", "component", "observation"],
    when: `${C}4.2`,
    section: RESULTS,
    holder: `${C}4.1`,
  },
  {
    kind: RESULT,
    at: ["act", "entryRelationship", "observation"],
    when: `${C}4.2`,
  },
  { kind: RESULT, at: ["act", "observation"], when: `${C}4.2` },
  { kind: "Observation", at: ["organizer"], when: `${C}4.26` },
  {
    kind: "Observation",
    at: ["organizer", "component", "observation"],
    when: `${C}4.27`,
    holder: `${C}4.26`,
  },
  {
    kind: "Observation",
    at: ["act", "entryRelationship", "observation"],
    when: `${C}4.27`,
  },
  { kind: "Observation", at: ["act", "observation"], when: `${C}4.27` },
  { kind: "Observation", at: ["observation"], when: `${C}4.78` },
  { kind: "Observation", at: ["observation"], when: `${C}4.85` },
  {
    kind: "Observation",
    at: ["observation"],
    when: `${C}4.38`,
    not: [`${C}4.78`, `${C}4.85`],
  },
];

/** The most steps a table's `at` takes from the entry. */
const STEPS = Math.max(...STATEMENTS.map(({ at }) => at.length));

/** The elements the path's steps reach from the element, each step a child by its name. */
function along(element: Element, steps: readonly string[]): Element[] {
  const [step, ...rest] = steps;
  if (step === undefined) return [element];
  return element.children
    .filter(({ name }) => name === step)
    .flatMap((child) => along(child, rest));
}

/**
 * The kind of each record the C-CDA adapter makes of an entry's statements, in the tables' order. The note the adapter
 * makes of a section's text that no statement references is not among them.
 */
function kindsOf(entry: Element, section: readonly string[]): string[] {
  // An observation of two templates one kind is told by (a smoking status that is a tobacco use too) is one record.
  const told = new Map<string, Set<Element>>();
  const untold = (kind: string, statement: Element): boolean => {
    const of = told.get(kind) ?? new Set<Element>();
    told.set(kind, of);
    const met = of.has(statement);
    of.add(statement);
    return !met;
  };
  return STATEMENTS.flatMap((table) => {
    if (table.section?.some((root) => section.includes(root)) === false)
      return [];
    const [first, ...rest] = table.at as [string, ...string[]];
    return entry.children
      .filter(({ name }) => name === first)
      .filter(
        (holder) =>
          table.holder === undefined || holder.templates.includes(table.holder),
      )
      .flatMap((holder) =>
        along(holder, rest).map((statement) => ({ holder, statement })),
      )
      .filter(
        ({ statement }) =>
          statement.templates.includes(table.when) &&
          (table.not === undefined ||
            !table.not.some((root) => statement.templates.includes(root))) &&
          (table.moods === undefined ||
            (statement.mood !== undefined &&
              table.moods.includes(statement.mood))) &&
          (table.negated === undefined || !statement.negated) &&
          untold(table.kind, statement),
      )
      .map(({ holder, statement }) =>
        table.kind !== RESULT
          ? table.kind
          : (statement.laboratory ??
              (holder.name === "organizer" && holder.laboratory))
            ? "Lab result"
            : "Observation",
      );
  });
}

/** What a C-CDA importer throws for a file whose bytes stop before its document ends, as a download cut off does. */
export class EndsPartway extends Error {
  override readonly name = "EndsPartway";

  constructor(
    /** The file, by its path in the files read. */
    readonly file: string,
    cause?: unknown,
  ) {
    super(`${file} ends partway: its bytes stop before its end`, { cause });
  }
}

/** A CDA `id`: its root, and its extension where it has one. */
export interface CdaId {
  readonly root: string;
  readonly extension?: string;
}

/** What the header and the body's sections say. */
interface Header {
  version?: string;
  effectiveTime?: string;
  custodian?: string;
  readonly custodianIds: CdaId[];
  patients: number;
  /** Each patientRole's patient, in the order the header gives them. */
  readonly people: CcdaPatient[];
  patientId?: CdaId;
  readonly sections: Section[];
  /** The software the first authoring device of its authors that names one names. */
  system?: string;
}

const OTHER = Symbol("another document element");

/** An `id` with a root and no `nullFlavor`, its extension only where it is not empty. */
function idOf(tag: SaxesTagNS): CdaId | undefined {
  const root = tag.attributes.root?.value;
  const extension = tag.attributes.extension?.value;
  if (root === undefined || root === "" || tag.attributes.nullFlavor)
    return undefined;
  return extension === undefined || extension === ""
    ? { root }
    : { root, extension };
}

/**
 * An organization's `id` as the identifier the vocabulary maps it to, keyed as the
 * organization's name picks one: the NPI first, then the least type and value. Written back as a root and an extension,
 * a UUID root in lower case. Undefined for an `id` that maps to no identifier.
 */
function organizationIdOf(
  id: CdaId,
): { readonly key: string; readonly id: CdaId } | undefined {
  const root = OID.test(id.root)
    ? id.root
    : UUID.test(id.root)
      ? id.root.toLowerCase()
      : undefined;
  if (root === undefined) return undefined;
  const rootIri = OID.test(root) ? `urn:oid:${root}` : `urn:uuid:${root}`;
  const system = root === NPI_ROOT ? NPI : rootIri;
  if (id.extension === undefined && system !== rootIri) return undefined;
  const [type, value] =
    id.extension === undefined
      ? ["urn:ietf:rfc:3986", rootIri]
      : [system, id.extension];
  return {
    key: `${type === NPI ? "0" : "1"}${type} ${value}`,
    id:
      id.extension === undefined ? { root } : { root, extension: id.extension },
  };
}

/** Compares two strings code point by code point, as SPARQL orders them; JavaScript's `<` compares UTF-16 code units. */
function byCodePoint(a: string, b: string): number {
  const left = Array.from(a, (c) => c.codePointAt(0) as number);
  const right = Array.from(b, (c) => c.codePointAt(0) as number);
  for (let at = 0; at < Math.min(left.length, right.length); at++)
    if (left[at] !== right[at])
      return (left[at] as number) - (right[at] as number);
  return left.length - right.length;
}

/**
 * The ids that scope a C-CDA document's records: its custodian's `id` that names its organization record, as
 * cascade-vocabulary's RecordFromCcdaNamingRule says, and its one patient's first; null where its custodian has no `id`
 * that names an organization, or the document states not exactly one patient with an id, so that its records are named
 * by the document; undefined where the file is no C-CDA document.
 */
export function scopesOf(
  bytes: Uint8Array,
): { readonly custodian: CdaId; readonly patient: CdaId } | null | undefined {
  const header = headerOf(bytes);
  if (header === undefined) return undefined;
  const { custodianIds, patientId: patient, patients } = header;
  const custodian = custodianIds
    .map(organizationIdOf)
    .filter((picked) => picked !== undefined)
    .sort((a, b) => byCodePoint(a.key, b.key))[0]?.id;
  return custodian === undefined || patient === undefined || patients !== 1
    ? null
    : { custodian, patient };
}

/**
 * The header of the file's `ClinicalDocument`, or undefined where its document element is another, read no further
 * than that element; it throws where a CDA is not well-formed XML, EndsPartway, naming it `file`, where it is well-formed
 * until its bytes stop.
 */
function headerOf(
  bytes: Uint8Array,
  file = "the document",
): Header | undefined {
  const header: Header = {
    custodianIds: [],
    patients: 0,
    people: [],
    sections: [],
  };
  let part:
    { depth: number; key: "given" | "family"; text: string } | undefined;
  let name:
    | { read: CcdaName; text: string; codes: string[]; called: boolean }
    | undefined;
  const path: string[] = [];
  let section: Section | undefined;
  let capture:
    { depth: number; text: string; done: (text: string) => void } | undefined;
  let rooted = false;
  const parser = new SaxesParser({ xmlns: true });
  /** Whether the element just opened is the one `last` names in `parent`, or `parent` itself. */
  const at = (parent: readonly string[], last?: string): boolean =>
    path.length === parent.length + (last === undefined ? 0 : 1) &&
    (last === undefined || path[parent.length] === last) &&
    parent.every((name, index) => path[index] === name);
  let entry: Element[] | undefined;
  let device: { software?: string; model?: string } | undefined;
  parser.on("opentag", (tag: SaxesTagNS) => {
    if (
      path.length === 0 &&
      (tag.local !== "ClinicalDocument" || tag.uri !== HL7)
    )
      throw OTHER;
    if (path.length === 0) rooted = true;
    path.push(tag.uri === HL7 ? tag.local : `{${tag.uri}}${tag.local}`);
    if (entry !== undefined && path.length > SECTION.length + 1) {
      const below = path.length - SECTION.length - 1;
      const parent = entry[below - 1];
      if (parent === undefined || below > STEPS + 1) return;
      if (path.at(-1) === "templateId") {
        const root = tag.attributes.root?.value;
        if (root !== undefined) parent.templates.push(root);
        return;
      }
      if (path.at(-1) === CATEGORY) {
        const code = tag.attributes.code?.value;
        const system = tag.attributes.codeSystem?.value;
        if (code !== undefined)
          parent.laboratory =
            parent.laboratory === true ||
            SAYS_LABORATORY.some(
              ([oid, says]) => system === oid && code.toLowerCase() === says,
            );
        return;
      }
      if (below > STEPS) return;
      const element: Element = {
        name: path.at(-1) as string,
        templates: [],
        children: [],
        ...(tag.attributes.moodCode === undefined
          ? {}
          : { mood: tag.attributes.moodCode.value }),
        negated: tag.attributes.negationInd?.value === "true",
      };
      parent.children.push(element);
      entry[below] = element;
      return;
    }
    // A name's end lies deeper than anything else the header is read for.
    if (
      path.length > SECTION.length + 1 &&
      !(name !== undefined && at([...NAME, "validTime"], "high"))
    )
      return;
    if (
      name !== undefined &&
      path.length === NAME.length + 1 &&
      tag.attributes.qualifier?.value.split(/\s+/).includes("CL")
    )
      name.called = true;
    if (at(AUTHOR_DEVICE)) device = {};
    else if (
      device !== undefined &&
      (at(AUTHOR_DEVICE, "softwareName") ||
        at(AUTHOR_DEVICE, "manufacturerModelName"))
    ) {
      const said = device;
      const key = path.at(-1) === "softwareName" ? "software" : "model";
      capture = {
        depth: path.length,
        text: "",
        done: (text) => {
          if (text !== "") said[key] ??= text;
        },
      };
    } else if (at(SECTION, "templateId") && section !== undefined) {
      const root = tag.attributes.root?.value;
      if (root !== undefined) section.templates.push(root);
    } else if (
      at(HEADER, "templateId") &&
      tag.attributes.root?.value === US_REALM_HEADER
    )
      header.version ??= tag.attributes.extension?.value;
    else if (at(HEADER, "effectiveTime"))
      header.effectiveTime = tag.attributes.value?.value;
    else if (at(CUSTODIAN, "id")) {
      const id = idOf(tag);
      if (id !== undefined) header.custodianIds.push(id);
    } else if (at(PATIENT)) {
      header.patients++;
      header.people.push({});
    } else if (at([...PATIENT, "patient"], "birthTime")) {
      const person = header.people.at(-1);
      const value = tag.attributes.value?.value;
      const birthDate = value === undefined ? undefined : xsdTimeOf(value);
      if (person !== undefined && birthDate !== undefined)
        person.birthDate ??= birthDate;
    } else if (at(NAME)) {
      name = {
        read: {},
        text: "",
        codes: tag.attributes.use?.value.split(/\s+/) ?? [],
        called: false,
      };
    } else if (name !== undefined && at([...NAME, "validTime"], "high")) {
      const value = tag.attributes.value?.value;
      const end = value === undefined ? undefined : xsdTimeOf(value);
      if (end !== undefined) name.read.end = end;
    } else if (at(NAME, "given") || at(NAME, "family"))
      part = {
        depth: path.length,
        key: path.at(-1) as "given" | "family",
        text: "",
      };
    else if (at(PATIENT, "id") && header.patients === 1)
      header.patientId ??= idOf(tag);
    else if (at(CUSTODIAN, "name"))
      capture = {
        depth: path.length,
        text: "",
        done: (text) => (header.custodian = text),
      };
    else if (at(SECTION, "title") && section !== undefined) {
      const titled = section;
      capture = {
        depth: path.length,
        text: "",
        done: (text) => (titled.title = text),
      };
    } else if (at(SECTION)) {
      section = { entries: 0, templates: [], kinds: [] };
      header.sections.push(section);
    } else if (section !== undefined && at(SECTION, "entry")) {
      section.entries++;
      entry = [{ name: "entry", templates: [], children: [], negated: false }];
    }
  });
  parser.on("text", (value) => {
    if (capture !== undefined) capture.text += value;
    if (part !== undefined && part.depth === path.length) part.text += value;
    if (name !== undefined && at(NAME)) name.text += value;
  });
  parser.on("closetag", () => {
    if (part !== undefined && part.depth === path.length) {
      const said = part.text.trim();
      if (name !== undefined && said !== "") name.read[part.key] ??= said;
      part = undefined;
    }
    if (name !== undefined && at(NAME)) {
      const { read, codes, called } = name;
      const use = useOf(codes, called);
      if (use !== undefined) read.use = use;
      const person = header.people.at(-1);
      const whole = name.text.replace(/\s+/g, " ").trim();
      if (read.given === undefined && read.family === undefined && whole !== "")
        read.whole = whole;
      if (
        person !== undefined &&
        (read.given ?? read.family ?? read.whole) !== undefined
      )
        (person.names ??= []).push(read);
      name = undefined;
    }
    if (capture !== undefined && capture.depth === path.length) {
      capture.done(capture.text.replace(/\s+/g, " ").trim());
      capture = undefined;
    }
    if (entry !== undefined && path.length === SECTION.length + 1) {
      const [root] = entry;
      if (section !== undefined && root !== undefined)
        section.kinds.push(...kindsOf(root, section.templates));
      entry = undefined;
    }
    if (device !== undefined && at(AUTHOR_DEVICE)) {
      const named = device.software ?? device.model;
      if (named !== undefined) header.system ??= named;
      device = undefined;
    }
    if (path.pop() === "section" && path.length === 4) section = undefined;
  });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (let from = 0; from < bytes.length; from += SLICE)
      parser.write(
        decoder.decode(bytes.subarray(from, from + SLICE), { stream: true }),
      );
  } catch (error) {
    if (error === OTHER) return undefined;
    throw error;
  }
  try {
    parser.write(decoder.decode()).close();
  } catch (error) {
    if (error === OTHER || !rooted) return undefined;
    throw new EndsPartway(file, error);
  }
  return header;
}

/** Whether the bytes are a well-formed CDA ClinicalDocument whose header this importer reads, as the adapter must. */
export function isCdaDocument(bytes: Uint8Array): boolean {
  try {
    return headerOf(bytes) !== undefined;
  } catch {
    return false;
  }
}

/**
 * A CDA time, `YYYYMMDD[hh[mm[ss[.f]]]][±hhmm]`, as an `xsd:dateTime` in UTC where it states an hour and its offset, or
 * else as the `xsd:date` it falls on; undefined where it is no such time or names no such day.
 */
export function dateOrUtcTimeOf(cdaTime: string): string | undefined {
  const parts =
    /^(\d{4})(\d\d)(\d\d)(?:(\d\d)(?:(\d\d)(?:(\d\d)(?:\.\d+)?)?)?)?(?:([+-]\d\d)(\d\d))?$/.exec(
      cdaTime,
    );
  if (parts === null) return undefined;
  const field = (index: number): number => Number(parts[index] ?? 0);
  const [year, month, day, hour, minute, second, offsetMinutes] = [
    1, 2, 3, 4, 5, 6, 8,
  ].map(field) as [number, number, number, number, number, number, number];
  const offsetHours = parts[7];
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(local);
  if (
    date.getUTCDate() !== day ||
    date.getUTCMonth() !== month - 1 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return undefined;
  if (parts[4] === undefined || offsetHours === undefined)
    return date.toISOString().slice(0, 10);
  const offset =
    (offsetHours.startsWith("-") ? -1 : 1) *
    (Math.abs(Number(offsetHours)) * 60 + offsetMinutes);
  return `${new Date(local - offset * 60000).toISOString().slice(0, 19)}Z`;
}

/**
 * A CDA time as the XSD value the adapter writes for it: to the hour or finer an `xsd:dateTime`, its minutes and
 * seconds `00` where it states none; to the day an `xsd:date`, the month an `xsd:gYearMonth`, the year an `xsd:gYear`;
 * an offset kept with a colon, and zero as `Z`. Undefined where it is no time, or names no such day.
 */
export function xsdTimeOf(cdaTime: string): string | undefined {
  const parts =
    /^(\d{4})(?:(\d\d)(?:(\d\d)(?:(\d\d)(?:(\d\d)(\d\d(?:\.\d+)?)?)?)?)?)?([+-]\d{4})?$/.exec(
      cdaTime,
    );
  if (parts === null) return undefined;
  const [, year, month, day, hour, minute, second, offset] = parts as (
    string | undefined
  )[];
  const zone =
    offset === undefined
      ? ""
      : offset.endsWith("0000")
        ? "Z"
        : `${offset.slice(0, 3)}:${offset.slice(3)}`;
  const days = new Date(Date.UTC(Number(year), Number(month ?? 1), 0));
  if (
    (month !== undefined && (Number(month) < 1 || Number(month) > 12)) ||
    (day !== undefined &&
      (Number(day) < 1 || Number(day) > days.getUTCDate())) ||
    (hour !== undefined && Number(hour) > 23) ||
    (minute !== undefined && Number(minute) > 59) ||
    (second !== undefined && Number(second) >= 60) ||
    (offset !== undefined &&
      (Math.abs(Number(offset.slice(0, 3))) > 14 ||
        Number(offset.slice(3)) > 59))
  )
    return undefined;
  if (month === undefined) return `${year}${zone}`;
  if (day === undefined) return `${year}-${month}${zone}`;
  if (hour === undefined) return `${year}-${month}-${day}${zone}`;
  return `${year}-${month}-${day}T${hour}:${minute ?? "00"}:${second ?? "00"}${zone}`;
}

function quoted(text: string): string {
  return `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

/** What the header says of the document and of its import, as Turtle, for the adapter to state. */
function facts(header: Header, importStarted: string): Uint8Array {
  const thisImport = `<${BRIDGE}thisImport>`;
  const lines = [
    `${thisImport} <${RDFS}label> "C-CDA download" .`,
    `${thisImport} <${PROV}startedAtTime> "${importStarted}"^^<${XSD}dateTime> .`,
  ];
  if (header.version !== undefined)
    lines.push(
      `<${BRIDGE}thisDocument> <${CASCADE}sourceFormatVersion> ${quoted(header.version)} .`,
    );
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

const XML = /\.xml$/i;

/**
 * The C-CDA documents at the path: the one file, or each `.xml` of a zip's folder that is a `ClinicalDocument`, in path
 * order, an IHE XDM package's `METADATA.XML`, stylesheets, index and readme passed over. Undefined where there is none.
 */
async function read(
  files: DownloadFiles,
  path: string,
): Promise<{ path: string; bytes: Uint8Array; header: Header }[] | undefined> {
  const paths = /\.zip$/i.test(path)
    ? ((await files.list?.(path)) ?? []).filter(
        (inside) => XML.test(inside) && !inside.includes("__MACOSX/"),
      )
    : XML.test(path)
      ? [path]
      : [];
  const found = [];
  for (const each of paths) {
    const bytes = await files.read(each);
    const header = bytes === undefined ? undefined : headerOf(bytes, each);
    if (bytes !== undefined && header !== undefined)
      found.push({ path: each, bytes, header });
  }
  return found.length === 0 ? undefined : found;
}

/**
 * The importer of a downloaded CDA file, or a zip of them as IHE XDM packs them, which hands on each document whole, with
 * what its header says.
 */
export const ccdaDownload = {
  name: "ccda-download",

  async documents(
    files: DownloadFiles,
    path: string,
  ): Promise<CcdaDocument[] | undefined> {
    return (await read(files, path))?.map(({ path, bytes, header }) => ({
      path,
      bytes,
      mediaType: "application/cda+xml",
      facts: (importStarted) => facts(header, importStarted),
    }));
  },

  /**
   * An entry for each entry of each section of the body, by its section's title, and one for each record the C-CDA
   * adapter makes of its statements, by its kind; each names the custodian and the software the header says made it.
   */
  async index(
    files: DownloadFiles,
    path: string,
  ): Promise<CcdaIndexEntry[] | undefined> {
    return (await read(files, path))?.flatMap(({ header }) => {
      const { custodian, effectiveTime, sections, people, system } = header;
      const when =
        effectiveTime === undefined
          ? undefined
          : dateOrUtcTimeOf(effectiveTime);
      const source = {
        ...(custodian === undefined || custodian === ""
          ? {}
          : { source: custodian }),
        ...(system === undefined ? {} : { system }),
      };
      const received = when === undefined ? {} : { received: when };
      return [
        ...people.map((patient) => ({ ...source, patient })),
        ...sections.flatMap(({ title, entries }) =>
          Array.from({ length: entries }, () => ({
            ...source,
            ...(title === undefined || title === "" ? {} : { section: title }),
            ...received,
          })),
        ),
        ...sections.flatMap(({ kinds }) =>
          kinds.map((kind) => ({ ...source, kind, ...received })),
        ),
      ];
    });
  },
};
