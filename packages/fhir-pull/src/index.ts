import {
  ccdaDownload,
  EndsPartway,
  isCdaDocument,
} from "@cascade-runtime/ccda-download";

export { EndsPartway, isCdaDocument };
const BRIDGE = "https://ns.cascadeprotocol.org/bridge/v1-draft#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const PAV = "http://purl.org/pav/";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
/** The runtime that retrieves a live pull: the vocabulary's one agent of a runtime, which has no agent of its own for retrieving. */
const RETRIEVER = `${CASCADE}CascadeRuntime`;
const MEDIA_TYPE = "application/fhir+json";
const PULL = "pull.json";
const BUNDLE = "bundle.json";
const CCDA_MEDIA_TYPE = "application/cda+xml";
const DOCUMENT_FILE = /^document-[1-9][0-9]*\.xml$/;
const DOCUMENT_REFERENCE = /^DocumentReference\/[A-Za-z0-9\-.]{1,64}$/;
/** Whether the character is one the IRI grammar refuses: a control character, a space, or one of `<>"{}|^\`\\`. */
const notInAnIri = (character: string): boolean =>
  character.charCodeAt(0) <= 0x20 || '<>"{}|^`\\'.includes(character);
const FHIR_ID = /^[A-Za-z0-9\-.]{1,64}$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
export const RESOURCE_TYPE = /^[A-Z][A-Za-z]+$/;

/** What `pullFiles` throws for a pull whose content the import would refuse: bad input, never a broken runtime. */
export class PullRefused extends Error {
  override readonly name = "PullRefused";
}

/** One search of a pull: a resource type, with the category it was narrowed to, if any. */
export interface SavedSearch {
  readonly type: string;
  readonly category?: string;
}

/**
 * A C-CDA document a DocumentReference of the pull holds: the content that holds it, and the document as read, or why
 * it was not.
 */
export interface SavedDocument {
  /** `DocumentReference/<id>`. */
  readonly documentReference: string;
  /** The content's position in the DocumentReference's `content`, from 0. */
  readonly content: number;
  /** The attachment's `url` as the DocumentReference wrote it; none for one given inline. */
  readonly url?: string;
  /** Where the document was read: the URL fetched, or the DocumentReference's for one given inline. */
  readonly retrievedFrom?: string;
  /** The document as read. */
  readonly bytes?: Uint8Array;
  /** Why it was not read. */
  readonly notRead?: string;
}

/** A pull as `cascade-runtime`'s `pull()` returns it, as far as saving it needs. */
export interface SavedPull {
  readonly fhirBase: string;
  readonly patient: string;
  /** The hospital's name. */
  readonly source: string;
  readonly retrievedAt: string;
  /** The world's date the hospital answered as of, when the host that made the hospital set one. */
  readonly asOf?: string;
  /** Each search the pull made. */
  readonly searches?: readonly SavedSearch[];
  /** The searches the hospital refused. */
  readonly denied?: readonly SavedSearch[];
  /** The C-CDA documents its DocumentReferences hold, each read or said why not. */
  readonly documents?: readonly SavedDocument[];
  readonly bundle: object;
}

/** The files a pull is read from, by path. */
export interface PullFiles {
  read(path: string): Promise<Uint8Array | undefined>;
}

export interface PullDocument {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  facts(importStarted: string): Uint8Array;
}

/**
 * An entry of a pull's look: a record of its Bundle, by its kind and the hospital's base; or an entry of a C-CDA
 * document it read, by the document's custodian and section, as a downloaded C-CDA's look counts it.
 */
export interface PullIndexEntry {
  readonly source?: string;
  readonly server?: string;
  readonly system?: string;
  readonly kind?: string;
  readonly section?: string;
  readonly received?: string;
  /** A Patient of the Bundle, or a patientRole of a C-CDA document, as the adapter writes its profile's version. */
  readonly patient?: {
    readonly given?: string;
    readonly family?: string;
    readonly whole?: string;
    readonly birthDate?: string;
  };
}

/** Text that is more than white space. */
const said = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

/** A FHIR date, a year, a year and month or a day, that names a day there is. */
function fhirDateOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const parts = /^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?$/.exec(value);
  if (parts === null) return undefined;
  const [, year, month, day] = parts as (string | undefined)[];
  if (month === undefined) return value;
  if (Number(month) < 1 || Number(month) > 12) return undefined;
  const days = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return day === undefined || (Number(day) >= 1 && Number(day) <= days)
    ? value
    : undefined;
}

/**
 * A Patient as the FHIR adapter writes its profile's version: of the names that say anything, the first whose use is
 * official, else the first, by its first given name, its family and its text (patient-name); its birthDate (day).
 */
function patientOf(
  resource: Record<string, unknown>,
): NonNullable<PullIndexEntry["patient"]> {
  const names = (Array.isArray(resource.name) ? resource.name : []).filter(
    (name: unknown): name is Record<string, unknown> =>
      typeof name === "object" &&
      name !== null &&
      (said((name as Record<string, unknown>).family) ||
        said((name as Record<string, unknown>).text) ||
        (Array.isArray((name as Record<string, unknown>).given) &&
          ((name as Record<string, unknown>).given as unknown[]).some(said))),
  );
  const name = names.find(({ use }) => use === "official") ?? names[0];
  const given = Array.isArray(name?.given)
    ? (name.given as unknown[]).find(said)
    : undefined;
  const birthDate = fhirDateOf(resource.birthDate);
  return {
    ...(given === undefined ? {} : { given }),
    ...(said(name?.family) ? { family: name.family } : {}),
    ...(said(name?.text) ? { whole: name.text } : {}),
    ...(birthDate === undefined ? {} : { birthDate }),
  };
}

/** What `pull.json` says, once each part of it the import states is checked. */
interface Described {
  readonly fhirBase: string;
  readonly patient: string;
  readonly source: string;
  readonly retrievedAt: string;
  readonly asOf?: string;
  readonly searches: readonly SavedSearch[];
  readonly denied: readonly SavedSearch[];
  /** As saved: each read one names its file, `path`, in place of its bytes. */
  readonly documents: readonly SavedDocumentFile[];
}

type SavedDocumentFile = Omit<SavedDocument, "bytes"> & {
  readonly path?: string;
};

interface RecordOfType {
  /** The word `cascade:recordKind` gives it. */
  readonly kind: string;
  /** Its class's local name in the Cascade namespace. */
  readonly class: string;
}

/** Each type of resource that is a record, but an Observation. */
const KINDS: ReadonlyMap<string, RecordOfType> = new Map([
  ["AllergyIntolerance", { kind: "Allergy", class: "AllergyOrIntolerance" }],
  ["Condition", { kind: "Condition", class: "ProblemOrDiagnosis" }],
  ["Immunization", { kind: "Immunization", class: "Vaccination" }],
  ["Procedure", { kind: "Procedure", class: "MedicalProcedure" }],
  [
    "MedicationRequest",
    { kind: "Medication", class: "PrescribedOrReportedMedication" },
  ],
  [
    "MedicationStatement",
    { kind: "Medication", class: "PrescribedOrReportedMedication" },
  ],
  ["DiagnosticReport", { kind: "Report", class: "DiagnosticReport" }],
  [
    "DocumentReference",
    { kind: "Note or document", class: "ClinicalNoteOrDocument" },
  ],
  [
    "MedicationDispense",
    { kind: "Medication dispense", class: "MedicationDispense" },
  ],
]);
const LAB_RESULT: RecordOfType = {
  kind: "Lab result",
  class: "LaboratoryTestResult",
};

const OBSERVATION: RecordOfType = {
  kind: "Observation",
  class: "Observation",
};

/** The LOINC codes of FHIR R4's vital signs profile (the adapter's vocab/fhir-vital-signs.ttl). */
export const VITAL_SIGNS: ReadonlySet<unknown> = new Set([
  "85353-1",
  "9279-1",
  "8867-4",
  "2708-6",
  "8310-5",
  "8302-2",
  "9843-4",
  "29463-7",
  "39156-5",
  "85354-9",
  "8480-6",
  "8462-4",
]);

const LOINC = "http://loinc.org";
/** HL7's observation categories: a category counts only as a coding of this system. */
const CATEGORIES = "http://terminology.hl7.org/CodeSystem/observation-category";
/** The Genomics Reporting IG's codes. */
const GENOMICS =
  "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";

const VARIANT: RecordOfType = {
  kind: "Variant",
  class: "GeneticVariantFinding",
};
const INTERPRETATION: RecordOfType = {
  kind: "Variant interpretation",
  class: "VariantInterpretation",
};

/** The codes of the codings, of the system, a CodeableConcept states. */
function codesIn(concept: unknown, system: string): unknown[] {
  const { coding } = (record(concept) ?? {}) as { coding?: unknown };
  return (Array.isArray(coding) ? coding : []).flatMap((one) =>
    record(one)?.system === system ? [record(one)?.code] : [],
  );
}

/**
 * What a genomics Observation is a record of, whatever its category, as the adapter says: a Diagnostic Implication by its
 * code, else a Variant by LOINC 69548-6 where its value is Present (LA9633-4) or it has none. A variant that is not
 * present is no record (`null`); `undefined` is any other Observation.
 */
function genomicsOf(
  resource: Record<string, unknown>,
): RecordOfType | null | undefined {
  if (codesIn(resource.code, GENOMICS).includes("diagnostic-implication"))
    return INTERPRETATION;
  if (!codesIn(resource.code, LOINC).includes("69548-6")) return undefined;
  const present =
    codesIn(resource.valueCodeableConcept, LOINC).includes("LA9633-4") ||
    !Object.entries(resource).some(
      ([name, value]) => name.startsWith("value") && value !== null,
    );
  return present ? VARIANT : null;
}

/**
 * What an Observation is a record of, as the adapter's kind rule says: a category of laboratory makes a lab result, one
 * of vital-signs or social-history an observation, and no other category makes a record. With no category (`undefined`),
 * a LOINC code makes an observation where one is a vital sign's, else a lab result. `hasMember` decides nothing: a
 * panel is of the kind its category or code makes.
 */
function observationOf(
  categories: readonly unknown[] | undefined,
  loinc: readonly unknown[],
): RecordOfType | undefined {
  if (categories !== undefined)
    return categories.includes("laboratory")
      ? LAB_RESULT
      : categories.includes("vital-signs") ||
          categories.includes("social-history")
        ? OBSERVATION
        : undefined;
  if (loinc.length === 0) return undefined;
  return loinc.some((code) => VITAL_SIGNS.has(code)) ? OBSERVATION : LAB_RESULT;
}

/** What a resource of the type, in the categories, is a record of, or undefined where the adapter makes none of it. */
function recordOf(
  type: unknown,
  categories: readonly unknown[] | undefined,
  loinc: readonly unknown[] = [],
): RecordOfType | undefined {
  if (type === "Observation") return observationOf(categories, loinc);
  return typeof type === "string" ? KINDS.get(type) : undefined;
}

/**
 * The pull as the folder `name` of two files: `bundle.json`, its Bundle, the import's one document; and `pull.json`,
 * everything else the pull holds. A pull the import would refuse is refused here, before it is saved.
 */
export function pullFiles(
  pull: SavedPull,
  name: string,
): ReadonlyMap<string, Uint8Array> {
  if (name === "" || name === "." || name === ".." || /[/\\]/.test(name))
    throw new TypeError(`a pull is saved under one folder name, not ${name}`);
  const { bundle, documents = [], ...rest } = pull;
  const files: [string, Uint8Array][] = [];
  const same = (a: Uint8Array, b: Uint8Array): boolean =>
    a.length === b.length && a.every((byte, at) => byte === b[at]);
  const saved = documents.map(({ bytes, ...document }) => {
    if (bytes === undefined) return document;
    const at = files.findIndex(([, held]) => same(held, bytes));
    if (at >= 0) return { ...document, path: `document-${at + 1}.xml` };
    files.push([`${name}/document-${files.length + 1}.xml`, bytes]);
    return { ...document, path: `document-${files.length}.xml` };
  });
  const described = { ...rest, ...(saved.length > 0 && { documents: saved }) };
  checked(described);
  const encoder = new TextEncoder();
  return new Map([
    [
      `${name}/${PULL}`,
      encoder.encode(`${JSON.stringify(described, null, 2)}\n`),
    ],
    [`${name}/${BUNDLE}`, encoder.encode(JSON.stringify(bundle))],
    ...files,
  ]);
}

function quoted(text: string): string {
  return `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function described(bytes: Uint8Array): Described {
  return checked(json(bytes));
}

function checked(value: unknown): Described {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new PullRefused(`${PULL} is not a JSON object`);
  const {
    fhirBase,
    patient,
    source,
    retrievedAt,
    asOf,
    searches,
    denied,
    documents,
  } = value as Record<string, unknown>;
  if (!isFhirBase(fhirBase))
    throw new PullRefused(
      `${PULL}'s fhirBase is not an https: URL with no query, fragment or trailing slash`,
    );
  if (typeof patient !== "string" || !FHIR_ID.test(patient))
    throw new PullRefused(`${PULL}'s patient is not a FHIR id`);
  if (typeof source !== "string" || source.trim() === "")
    throw new PullRefused(`${PULL}'s source is not a name`);
  if (!isUtc(retrievedAt))
    throw new PullRefused(`${PULL}'s retrievedAt is not a time in UTC`);
  if (asOf !== undefined && !isUtc(asOf))
    throw new PullRefused(`${PULL}'s asOf is not a time in UTC`);
  return {
    fhirBase,
    patient,
    source,
    retrievedAt,
    ...(asOf !== undefined && { asOf }),
    searches: searchesIn(searches, "searches"),
    denied: searchesIn(denied, "denied"),
    documents: documentsIn(documents, fhirBase),
  };
}

/**
 * Whether the value is where a document of the pull was read: an https: URL on the FHIR base's origin, with no user
 * name, as the URL writes it, holding no character an IRI may not, so it is stated as the IRI it is and nothing else.
 */
function isReadFrom(value: unknown, fhirBase: string): value is string {
  if (typeof value !== "string" || [...value].some(notInAnIri)) return false;
  try {
    const url = new URL(value);
    return (
      url.href === value &&
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.origin === new URL(fhirBase).origin
    );
  } catch {
    return false;
  }
}

/** Each document is a DocumentReference's content, read into one file of the folder or said why not, never both. */
function documentsIn(
  value: unknown,
  fhirBase: string,
): readonly SavedDocumentFile[] {
  if (value === undefined) return [];
  const text = (field: unknown) =>
    field === undefined || (typeof field === "string" && field !== "");
  if (
    !Array.isArray(value) ||
    !value.every((document: unknown) => {
      const { documentReference, content, url, retrievedFrom, path, notRead } =
        (
          typeof document === "object" && document !== null ? document : {}
        ) as Record<string, unknown>;
      return (
        typeof documentReference === "string" &&
        DOCUMENT_REFERENCE.test(documentReference) &&
        Number.isInteger(content) &&
        (content as number) >= 0 &&
        text(url) &&
        text(retrievedFrom) &&
        (typeof path === "string"
          ? DOCUMENT_FILE.test(path) &&
            notRead === undefined &&
            isReadFrom(retrievedFrom, fhirBase)
          : typeof notRead === "string" && notRead !== "")
      );
    })
  )
    throw new PullRefused(
      `${PULL}'s documents is not a list of C-CDA documents, each a DocumentReference's content, read into a file of the folder or said why not`,
    );
  return value as SavedDocumentFile[];
}

function searchesIn(value: unknown, field: string): readonly SavedSearch[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((search: unknown) => {
      const { type, category } = (
        typeof search === "object" && search !== null ? search : {}
      ) as Record<string, unknown>;
      return (
        typeof type === "string" &&
        RESOURCE_TYPE.test(type) &&
        (category === undefined ||
          (typeof category === "string" && category !== ""))
      );
    })
  )
    throw new PullRefused(
      `${PULL}'s ${field} is not a list of searches, each a resource type and an optional category`,
    );
  return value as SavedSearch[];
}

/** The IRI of the class of record each search returns, once each; a search whose resources become no record has none. */
function classesOf(searches: readonly SavedSearch[]): string[] {
  return [
    ...new Set(
      searches.flatMap(({ type, category }) => {
        const record = recordOf(
          type,
          category === undefined ? undefined : [category],
        );
        return record === undefined ? [] : [`${CASCADE}${record.class}`];
      }),
    ),
  ];
}

/** Whether the value is an https: URL with no query, fragment, trailing slash or surrounding space. */
function isFhirBase(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value !== value.trim() ||
    value.endsWith("/") ||
    value.includes("?") ||
    value.includes("#")
  )
    return false;
  try {
    const base = new URL(value);
    return base.protocol === "https:" && base.search === "" && base.hash === "";
  } catch {
    return false;
  }
}

function isUtc(value: unknown): value is string {
  if (typeof value !== "string" || !UTC.test(value)) return false;
  const at = new Date(value);
  return (
    !Number.isNaN(at.getTime()) &&
    at.toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

/** What the pull says of its document and of its import, as Turtle, for the adapter to state. */
function facts(pull: Described, importStarted: string): Uint8Array {
  const document = `<${BRIDGE}thisDocument>`;
  const thisImport = `<${BRIDGE}thisImport>`;
  const dateTime = (value: string): string =>
    `${quoted(value)}^^<${XSD}dateTime>`;
  const refused = (search: SavedSearch): boolean =>
    pull.denied.some(
      ({ type, category }) =>
        type === search.type && category === search.category,
    );
  const scope = (property: string, searches: readonly SavedSearch[]) =>
    classesOf(searches).map(
      (recordClass) => `${document} <${CASCADE}${property}> <${recordClass}> .`,
    );
  const lines = [
    `${thisImport} <${RDFS}label> ${quoted("FHIR pull")} .`,
    `${thisImport} <${PROV}startedAtTime> ${dateTime(importStarted)} .`,
    `${document} <${CASCADE}serverBaseUrl> ${quoted(pull.fhirBase)} .`,
    `${document} <${PAV}retrievedOn> ${dateTime(pull.retrievedAt)} .`,
    `${document} <${PAV}retrievedBy> <${RETRIEVER}> .`,
    ...(pull.asOf === undefined
      ? []
      : [`${document} <${CASCADE}answeredAsOf> ${dateTime(pull.asOf)} .`]),
    ...scope(
      "answersForRecordClass",
      pull.searches.filter((search) => !refused(search)),
    ),
    ...scope("refusedForRecordClass", pull.denied),
    `${document} <${CASCADE}authenticatedPatient> ${quoted(`Patient/${pull.patient}`)} .`,
    ...authored(document, pull.source, true),
  ];
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

/**
 * The source as the document's author: the one act that wrote it, its association, and the document attributed to the
 * same agent, typed as an organization where the source is known to be one, and untyped where it is only a name.
 */
function authored(
  document: string,
  source: string,
  organization: boolean,
): string[] {
  return [
    ...(organization ? [`_:agent a <${PROV}Organization> .`] : []),
    `${document} <${PROV}wasAttributedTo> _:agent .`,
    `${document} <${PROV}wasGeneratedBy> _:writing .`,
    `_:writing <${PROV}qualifiedAssociation> _:association .`,
    `_:association <${PROV}agent> _:agent .`,
    `_:association <${PROV}hadRole> <${CASCADE}AuthorRole> .`,
    `_:agent <${RDFS}label> ${quoted(source)} .`,
  ];
}

/** What the pull says of a C-CDA document it read, and of its import, as Turtle, for the adapter to state. */
function documentFacts(
  pull: Described,
  retrievedFrom: string,
  importStarted: string,
): Uint8Array {
  const document = `<${BRIDGE}thisDocument>`;
  const thisImport = `<${BRIDGE}thisImport>`;
  const dateTime = (value: string): string =>
    `${quoted(value)}^^<${XSD}dateTime>`;
  const lines = [
    `${thisImport} <${RDFS}label> ${quoted("FHIR pull")} .`,
    `${thisImport} <${PROV}startedAtTime> ${dateTime(importStarted)} .`,
    `${document} <${PAV}retrievedFrom> <${retrievedFrom}> .`,
    `${document} <${PAV}retrievedOn> ${dateTime(pull.retrievedAt)} .`,
    `${document} <${PAV}retrievedBy> <${RETRIEVER}> .`,
    `${document} <${CASCADE}authenticatedPatient> ${quoted(`Patient/${pull.patient}`)} .`,
    ...authored(document, pull.source, true),
  ];
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

/** The pull in the folder, or undefined when the folder holds none. */
async function read(
  files: PullFiles,
  folder: string,
): Promise<{ pull: Described; bytes: Uint8Array } | undefined> {
  const saved = await files.read(`${folder}/${PULL}`);
  if (saved === undefined) return undefined;
  const pull = described(saved);
  const bytes = await files.read(`${folder}/${BUNDLE}`);
  if (bytes === undefined) throw new Error(`the pull holds no ${BUNDLE}`);
  return { pull, bytes };
}

/** The systems of the format codes that say a DocumentReference's content is a structured C-CDA document. */
const FORMAT_CODE_SYSTEMS: ReadonlySet<unknown> = new Set([
  "http://terminology.hl7.org/CodeSystem/v3-HL7DocumentFormatCodes",
  "http://ihe.net/fhir/ValueSet/IHE.FormatCode.codesystem",
  "http://ihe.net/fhir/ihe.formatcode.fhir/CodeSystem/formatcode",
]);

/** A content of a DocumentReference that holds a C-CDA document: its position, and its attachment. */
export interface CcdaContent {
  readonly content: number;
  readonly attachment: Record<string, unknown>;
}

/**
 * The contents of a DocumentReference that are structured C-CDA documents, by their format, as the FHIR adapter reads
 * them: `urn:hl7-org:sdwg:ccda-structuredBody:` and a version, in HL7's or IHE's format codes. An unstructured one
 * (`ccda-nonXMLBody:`), a PDF or text in a CDA header, holds no entries a C-CDA adapter reads, so it is a note.
 */
export function ccdaContents(resource: Record<string, unknown>): CcdaContent[] {
  if (resource.resourceType !== "DocumentReference") return [];
  return (Array.isArray(resource.content) ? resource.content : []).flatMap(
    (content: unknown, at: number) => {
      const { format, attachment } = (
        typeof content === "object" && content !== null ? content : {}
      ) as { format?: unknown; attachment?: unknown };
      if (typeof format !== "object" || format === null) return [];
      const { system, code } = format as { system?: unknown; code?: unknown };
      return FORMAT_CODE_SYSTEMS.has(system) &&
        typeof code === "string" &&
        code.startsWith("urn:hl7-org:sdwg:ccda-structuredBody:")
        ? [
            {
              content: at,
              attachment: (typeof attachment === "object" && attachment !== null
                ? attachment
                : {}) as Record<string, unknown>,
            },
          ]
        : [];
    },
  );
}

/**
 * The resource's `cascade:recordKind`, or undefined where the adapter makes no record of it: a DocumentReference whose
 * content is a C-CDA document is a source of its own, whose records are that document's. An Observation is the kind
 * its category or code makes, a panel as any other.
 */
function kindOf(resource: Record<string, unknown>): string | undefined {
  if (ccdaContents(resource).length > 0) return undefined;
  if (resource.resourceType === "Observation") {
    const genomics = genomicsOf(resource);
    if (genomics !== undefined) return genomics?.kind;
  }
  const { category } = resource;
  return recordOf(
    resource.resourceType,
    category === undefined
      ? undefined
      : (Array.isArray(category) ? category : []).flatMap((each) =>
          codesIn(each, CATEGORIES),
        ),
    codesIn(resource.code, LOINC),
  )?.kind;
}

/** The importer of a pull saved by `pullFiles`: its Bundle, with what `pull.json` says of it. */
export const fhirPull = {
  name: "fhir-pull",

  async documents(
    files: PullFiles,
    folder: string,
  ): Promise<PullDocument[] | undefined> {
    const found = await read(files, folder);
    if (found === undefined) return undefined;
    const { pull, bytes } = found;
    const ccda: PullDocument[] = [];
    const handed = new Set<string>();
    for (const { path, retrievedFrom } of pull.documents) {
      if (path === undefined || retrievedFrom === undefined || handed.has(path))
        continue;
      handed.add(path);
      const document = await files.read(`${folder}/${path}`);
      if (document === undefined) throw new Error(`the pull holds no ${path}`);
      ccda.push({
        path: `${folder}/${path}`,
        bytes: document,
        mediaType: CCDA_MEDIA_TYPE,
        facts: (importStarted) =>
          documentFacts(pull, retrievedFrom, importStarted),
      });
    }
    return [
      {
        path: `${folder}/${BUNDLE}`,
        bytes,
        mediaType: MEDIA_TYPE,
        facts: (importStarted) => facts(pull, importStarted),
      },
      ...ccda,
    ];
  },

  /**
   * One entry for each resource of the Bundle the adapter makes a record of, and one for each entry of each C-CDA
   * document the pull read, so the look the person approves holds what the import brings in.
   */
  async index(
    files: PullFiles,
    folder: string,
  ): Promise<PullIndexEntry[] | undefined> {
    const found = await read(files, folder);
    if (found === undefined) return undefined;
    const { pull, bytes } = found;
    const bundle = json(bytes) as { entry?: unknown } | undefined;
    if (
      typeof bundle !== "object" ||
      bundle === null ||
      !Array.isArray(bundle.entry ?? [])
    )
      throw new Error(`${BUNDLE} is not a Bundle`);
    const records = ((bundle.entry ?? []) as unknown[]).flatMap(
      (entry): PullIndexEntry[] => {
        const resource =
          typeof entry === "object" && entry !== null
            ? (entry as { resource?: unknown }).resource
            : undefined;
        if (typeof resource !== "object" || resource === null) return [];
        if ((resource as { resourceType?: unknown }).resourceType === "Patient")
          return [
            {
              source: pull.source,
              server: pull.fhirBase,
              patient: patientOf(resource as Record<string, unknown>),
            },
          ];
        const kind = kindOf(resource as Record<string, unknown>);
        if (kind === undefined) return [];
        return [
          {
            source: pull.source,
            server: pull.fhirBase,
            kind,
            received: pull.retrievedAt,
          },
        ];
      },
    );
    const sections: PullIndexEntry[] = [];
    for (const path of new Set(
      pull.documents.flatMap(({ path }) => path ?? []),
    ))
      sections.push(
        ...((await ccdaDownload.index(files, `${folder}/${path}`)) ?? []),
      );
    return [...records, ...sections];
  },
};

/** What an import is given of a file that does not say it itself. */
export interface FileGiven {
  /** The name the file's source goes by. */
  readonly sourceName?: string;
  /** When the person received it, in UTC. */
  readonly receivedAt?: string;
}

/** The files a saved file is read from, and those of a zip's folder listed. */
export interface SavedFiles extends PullFiles {
  list?(folder: string): Promise<string[]>;
}

/** A FHIR document a file holds: its path, its bytes and the Bundle as read. */
interface FileDocument {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly entries: readonly unknown[];
  readonly server?: string;
}

const FILE_PATH = /\.(json|ndjson)$/i;
const ZIP = /\.zip$/i;
/** A `self` link's path past the base: a type, an id and an operation, or an operation alone. */
const PAST_BASE =
  /\/(?:[A-Z][A-Za-z]+(?:\/[A-Za-z0-9\-.]{1,64}(?:\/\$[A-Za-z-]+)?)?|\$[A-Za-z-]+)$/;

function isResource(value: unknown): value is Record<string, unknown> {
  const held = record(value);
  return (
    typeof held?.resourceType === "string" &&
    RESOURCE_TYPE.test(held.resourceType)
  );
}

/**
 * The server a Bundle's records came from: the one base every `fullUrl` of the form `<base>/<type>/<id>` names, else the
 * one its `self` link names past its type, id or operation; none where they name none, or more than one.
 */
function serverOf(bundle: Record<string, unknown>): string | undefined {
  const bases = new Set<string>();
  for (const entry of list(bundle.entry)) {
    const { fullUrl, resource } = record(entry) ?? {};
    if (typeof fullUrl !== "string" || !isResource(resource)) continue;
    const tail = `/${resource.resourceType as string}/${String(resource.id)}`;
    if (typeof resource.id === "string" && fullUrl.endsWith(tail))
      bases.add(fullUrl.slice(0, -tail.length));
  }
  if (bases.size > 0) {
    const [base] = bases;
    return bases.size === 1 && isFhirBase(base) ? base : undefined;
  }
  const self = list(bundle.link)
    .map(record)
    .find((link) => link?.relation === "self")?.url;
  if (typeof self !== "string") return undefined;
  const base = self.replace(/[?#].*$/s, "").replace(PAST_BASE, "");
  return base !== self && isFhirBase(base) ? base : undefined;
}

/** The most characters a source's name may have, as the vocabulary's import schema bounds it. */
const MOST_NAME = 200;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/**
 * What the import is given, checked: a name with something besides spaces in it, no control character and at most
 * `MOST_NAME` characters, and a time in UTC.
 */
function checkedGiven(given: FileGiven = {}): FileGiven {
  const { sourceName, receivedAt } = given;
  if (sourceName !== undefined) {
    if (typeof sourceName !== "string" || sourceName.trim() === "")
      throw new PullRefused("sourceName is not a name");
    if (CONTROL.test(sourceName))
      throw new PullRefused("sourceName holds a control character");
    if ([...sourceName].length > MOST_NAME)
      throw new PullRefused(
        `sourceName is longer than ${MOST_NAME} characters`,
      );
  }
  if (receivedAt !== undefined && !isUtc(receivedAt))
    throw new PullRefused("receivedAt is not a time in UTC");
  return {
    ...(sourceName !== undefined && { sourceName: sourceName.trim() }),
    ...(receivedAt !== undefined && { receivedAt }),
  };
}

/** What may stand outside a string in JSON: white space, punctuation, a number's characters, and true, false and null's letters. */
const BETWEEN = /[\s:,0-9+\-.eEtrufalsn]/;

/**
 * Whether JSON text stops partway through its value, as a file cut off does: it begins an object or a list, holds only
 * what JSON holds outside its strings, closes nothing it did not open, and stops with a string or a bracket open.
 */
function endsPartway(text: string): boolean {
  if (!/"resourceType"\s*:/.test(text)) return false;
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text.replace(/^\uFEFF?\s*/, "")) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === "{" || char === "[")
      open.push(char === "{" ? "}" : "]");
    else if (open.length === 0) return false;
    else if (char === '"') inString = true;
    else if (char === "}" || char === "]") {
      if (open.pop() !== char || open.length === 0) return false;
    } else if (!BETWEEN.test(char)) return false;
  }
  return open.length > 0;
}

/** The JSON value of a line, or undefined where it is none. */
function parsed(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The FHIR documents of a file, or of each file of a zip's folder: each Bundle as it is, and every other resource, a
 * line of NDJSON, an item of a JSON list of resources or a `.json` of one, in one Bundle made of them in path and line
 * order. A `.json` that is no JSON value is read as NDJSON when its first line is a resource, as an app names NDJSON
 * it saved; a list whose first item is a resource holds no other thing, nor a Bundle. Undefined where it holds none.
 */
async function fileDocuments(
  files: SavedFiles,
  path: string,
): Promise<FileDocument[] | undefined> {
  const paths = ZIP.test(path)
    ? ((await files.list?.(path)) ?? []).filter(
        (inside) => FILE_PATH.test(inside) && !inside.includes("__MACOSX/"),
      )
    : FILE_PATH.test(path)
      ? [path]
      : [];
  const documents: FileDocument[] = [];
  const loose: unknown[] = [];
  for (const each of paths) {
    const bytes = await files.read(each);
    if (bytes === undefined) continue;
    const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
    const ndjson = /\.ndjson$/i.test(each);
    const value = ndjson ? undefined : json(bytes);
    if (value === undefined) {
      if (!ndjson && endsPartway(text)) throw new EndsPartway(each);
      const lines = text.split("\n");
      const first = lines.find((line) => line.trim() !== "");
      const last = lines.findLastIndex((line) => line.trim() !== "");
      if (!ndjson && !isResource(parsed(first ?? ""))) continue;
      lines.forEach((line, at) => {
        if (line.trim() === "") return;
        const resource = parsed(line);
        if (resource === undefined && at === last && endsPartway(line))
          throw new EndsPartway(each);
        if (!isResource(resource))
          throw new PullRefused(
            `${each}: line ${at + 1} is not a FHIR resource`,
          );
        loose.push(resource);
      });
      continue;
    }
    if (Array.isArray(value)) {
      if (!isResource(value[0])) continue;
      value.forEach((item, at) => {
        if (!isResource(item))
          throw new PullRefused(
            `${each}: item ${at + 1} is not a FHIR resource`,
          );
        if (item.resourceType === "Bundle")
          throw new PullRefused(
            `${each}: item ${at + 1} is a Bundle, which a list of resources does not hold`,
          );
        loose.push(item);
      });
      continue;
    }
    if (!isResource(value)) continue;
    if (value.resourceType !== "Bundle") {
      loose.push(value);
      continue;
    }
    const server = serverOf(value);
    documents.push({
      path: each,
      bytes,
      entries: list(value.entry),
      ...(server !== undefined && { server }),
    });
  }
  if (loose.length > 0) {
    const entries = loose.map((resource) => ({ resource }));
    documents.push({
      path,
      bytes: new TextEncoder().encode(
        JSON.stringify({
          resourceType: "Bundle",
          type: "collection",
          entry: entries,
        }),
      ),
      entries,
    });
  }
  return documents.length === 0 ? undefined : documents;
}

/** What the import knows of a FHIR file's document and of its import, as Turtle, for the adapter to state. */
function fileFacts(
  document: FileDocument,
  given: FileGiven,
  importStarted: string,
): Uint8Array {
  const thisDocument = `<${BRIDGE}thisDocument>`;
  const thisImport = `<${BRIDGE}thisImport>`;
  const dateTime = (value: string): string =>
    `${quoted(value)}^^<${XSD}dateTime>`;
  const author = given.sourceName ?? document.server;
  const lines = [
    `${thisImport} <${RDFS}label> ${quoted("FHIR file")} .`,
    `${thisImport} <${PROV}startedAtTime> ${dateTime(importStarted)} .`,
    ...(document.server === undefined
      ? []
      : [
          `${thisDocument} <${CASCADE}serverBaseUrl> ${quoted(document.server)} .`,
        ]),
    ...(given.receivedAt === undefined
      ? []
      : [
          `${thisDocument} <${PAV}retrievedOn> ${dateTime(given.receivedAt)} .`,
        ]),
    ...(author === undefined ? [] : authored(thisDocument, author, false)),
  ];
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

/**
 * The importer of a FHIR file a person saved: a Bundle, NDJSON, or a zip of them, which a pod opens as a folder. The
 * server is the one the Bundle names; the source's name and when it was received are what the import is given.
 */
export const fhirFile = {
  name: "fhir-file",

  async documents(
    files: SavedFiles,
    path: string,
    given?: FileGiven,
  ): Promise<PullDocument[] | undefined> {
    const documents = await fileDocuments(files, path);
    if (documents === undefined) return undefined;
    const checked = checkedGiven(given);
    return documents.map((document) => ({
      path: document.path,
      bytes: document.bytes,
      mediaType: MEDIA_TYPE,
      facts: (importStarted) => fileFacts(document, checked, importStarted),
    }));
  },

  /** One entry for each resource of each document the adapter makes a record of. */
  async index(
    files: SavedFiles,
    path: string,
    given?: FileGiven,
  ): Promise<PullIndexEntry[] | undefined> {
    const documents = await fileDocuments(files, path);
    if (documents === undefined) return undefined;
    const { sourceName, receivedAt } = checkedGiven(given);
    return documents.flatMap(({ entries, server }) =>
      entries.flatMap((entry): PullIndexEntry[] => {
        const resource = record(record(entry)?.resource);
        const source = sourceName ?? server;
        if (resource?.resourceType === "Patient")
          return [
            {
              ...(source !== undefined && { source }),
              ...(server !== undefined && { server }),
              patient: patientOf(resource),
            },
          ];
        const kind = resource === undefined ? undefined : kindOf(resource);
        return kind === undefined
          ? []
          : [
              {
                kind,
                ...(source !== undefined && { source }),
                ...(server !== undefined && { server }),
                ...(receivedAt !== undefined && { received: receivedAt }),
              },
            ];
      }),
    );
  },
};

const CONNECT = "connect.json";
const CAPABILITY = "capability.json";
const SMART_CONFIGURATION = "smart-configuration.json";
const NOTHING: Record<string, unknown> = {};
const OAUTH_URIS =
  "http://fhir-registry.smarthealthit.org/StructureDefinition/oauth-uris";

/** What `connectFiles` and `readConnect` throw for a connect the import would refuse: bad input, never a broken runtime. */
export class ConnectRefused extends Error {
  override readonly name = "ConnectRefused";
}

/**
 * A connect as an app saves it: the base it connected to, the client id it signed in with, and what the server answered
 * of itself.
 */
export interface SavedConnect {
  readonly fhirBase: string;
  readonly clientId: string;
  /** The server's CapabilityStatement, as it answered `GET <fhirBase>/metadata`. */
  readonly capability: object;
  /** The server's SMART configuration, as it answered `GET <fhirBase>/.well-known/smart-configuration`, where it did. */
  readonly smartConfiguration?: object;
}

/**
 * What a connect says of its server (runtime/arrivals.feature, A16): the base and client id the app used, and each fact
 * the server reported, as it wrote it, where it wrote a string that is not empty.
 */
export interface Reported {
  readonly fhirBase: string;
  readonly clientId: string;
  readonly selfAssertedBaseUrl?: string;
  readonly authorizationEndpoint?: string;
  readonly softwareName?: string;
  readonly softwareVersion?: string;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** `smart` is undefined where the connect saved no SMART configuration. */
function reported(
  connect: unknown,
  capability: unknown,
  smart: unknown,
): Reported {
  const saved = record(connect);
  if (saved === undefined)
    throw new ConnectRefused(`${CONNECT} is not a JSON object`);
  const { fhirBase, clientId } = saved;
  if (!isFhirBase(fhirBase))
    throw new ConnectRefused(
      `${CONNECT}'s fhirBase is not an https: URL with no query, fragment or trailing slash`,
    );
  if (text(clientId) === undefined)
    throw new ConnectRefused(`${CONNECT} names no client id`);
  const statement = record(capability);
  if (statement?.resourceType !== "CapabilityStatement")
    throw new ConnectRefused(`${CAPABILITY} is no CapabilityStatement`);
  const configuration = smart === undefined ? NOTHING : record(smart);
  if (configuration === undefined)
    throw new ConnectRefused(`${SMART_CONFIGURATION} is not a JSON object`);
  const server = list(statement.rest)
    .map(record)
    .find((rest) => rest?.mode === "server");
  const authorize = list(record(server?.security)?.extension)
    .map(record)
    .find((extension) => extension?.url === OAUTH_URIS);
  const facts: Record<string, string | undefined> = {
    selfAssertedBaseUrl: text(record(statement.implementation)?.url),
    authorizationEndpoint:
      text(configuration.authorization_endpoint) ??
      text(
        list(authorize?.extension)
          .map(record)
          .find((extension) => extension?.url === "authorize")?.valueUri,
      ),
    softwareName: text(record(statement.software)?.name),
    softwareVersion: text(record(statement.software)?.version),
  };
  return {
    fhirBase,
    clientId: clientId as string,
    ...Object.fromEntries(
      Object.entries(facts).filter(([, value]) => value !== undefined),
    ),
  };
}

/**
 * The connect as the folder `name` of two files, `capability.json`, what the server answered, and `connect.json`, the
 * base and the client id, and a third, `smart-configuration.json`, where the connect holds one. A connect the import
 * would refuse is refused here, before it is saved.
 */
export function connectFiles(
  connect: SavedConnect,
  name: string,
): ReadonlyMap<string, Uint8Array> {
  if (name === "" || name === "." || name === ".." || /[/\\]/.test(name))
    throw new TypeError(
      `a connect is saved under one folder name, not ${name}`,
    );
  const { capability, fhirBase, clientId, smartConfiguration } = connect;
  reported({ fhirBase, clientId }, capability, smartConfiguration);
  const encoder = new TextEncoder();
  return new Map([
    [
      `${name}/${CONNECT}`,
      encoder.encode(`${JSON.stringify({ fhirBase, clientId }, null, 2)}\n`),
    ],
    [`${name}/${CAPABILITY}`, encoder.encode(JSON.stringify(capability))],
    ...(smartConfiguration === undefined
      ? []
      : [
          [
            `${name}/${SMART_CONFIGURATION}`,
            encoder.encode(JSON.stringify(smartConfiguration)),
          ] as const,
        ]),
  ]);
}

/** What the connect saved in the folder reports; one that holds no `connect.json`, or that A14 refuses, is refused. */
export async function readConnect(
  files: PullFiles,
  folder: string,
): Promise<Reported> {
  const saved = await files.read(`${folder}/${CONNECT}`);
  if (saved === undefined)
    throw new ConnectRefused(`${folder} holds no ${CONNECT}`);
  const capability = await files.read(`${folder}/${CAPABILITY}`);
  if (capability === undefined)
    throw new ConnectRefused(`${folder} holds no ${CAPABILITY}`);
  const smart = await files.read(`${folder}/${SMART_CONFIGURATION}`);
  return reported(
    json(saved),
    json(capability),
    smart === undefined ? undefined : (json(smart) ?? null),
  );
}
