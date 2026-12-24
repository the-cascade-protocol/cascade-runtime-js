import { SaxesParser } from "saxes";

const BRIDGE = "https://ns.cascadeprotocol.org/bridge/v1-draft#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const PAV = "http://purl.org/pav/";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const RECORDS = "clinical-records";
const MEDIA_TYPE = "application/fhir+json";
const SLICE = 1 << 24;

/** The files an export is read from, by path. */
export interface ExportFiles {
  read(path: string): Promise<Uint8Array | undefined>;
  /** The path of every file under the folder, sorted. */
  list(folder: string): Promise<string[]>;
}

export interface AppleHealthDocument {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  facts(importStarted: string): Uint8Array;
}

export interface AppleHealthIndexEntry {
  readonly source?: string;
  readonly server?: string;
  readonly kind?: string;
  readonly received?: string;
}

type Entry = Readonly<Record<string, string>>;

/** The word `cascade:recordKind` gives each type of clinical record that is a record. */
const KINDS: ReadonlyMap<string, string> = new Map([
  ["HKClinicalTypeIdentifierAllergyRecord", "Allergy"],
  ["HKClinicalTypeIdentifierConditionRecord", "Condition"],
  ["HKClinicalTypeIdentifierImmunizationRecord", "Immunization"],
  ["HKClinicalTypeIdentifierProcedureRecord", "Procedure"],
  ["HKClinicalTypeIdentifierMedicationRecord", "Medication"],
  ["HKClinicalTypeIdentifierLabResultRecord", "Lab result"],
]);

function quoted(text: string): string {
  return `"${text
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")}"`;
}

/** An attribute of a record, which the facts state as given or not at all. */
function attribute(entry: Entry, name: string): string {
  const value = entry[name];
  if (value === undefined)
    throw new Error(
      `${entry.resourceFilePath ?? "a ClinicalRecord"} has no ${name}`,
    );
  return value;
}

/** An absolute IRI as Turtle writes one. */
function iriRef(value: string): string {
  if (
    !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) ||
    [...value].some((char) => char <= " " || '<>"{}|^`\\'.includes(char))
  )
    throw new Error(`${value} is not an IRI`);
  return `<${value}>`;
}

/** An Apple Health date, `YYYY-MM-DD hh:mm:ss ±hhmm`, as an `xsd:dateTime` in UTC. */
function utc(appleDate: string): string {
  const parts = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(
    appleDate,
  );
  const moment =
    parts === null
      ? undefined
      : new Date(`${parts[1]}T${parts[2]}${parts[3]}:${parts[4]}`);
  if (moment === undefined || Number.isNaN(moment.getTime()))
    throw new Error(`${appleDate} is not a date Apple Health writes`);
  return `${moment.toISOString().slice(0, 19)}Z`;
}

/** What export.xml says of each clinical record file, by its `resourceFilePath`. */
function clinicalRecords(exportXml: Uint8Array): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const parser = new SaxesParser();
  parser.on("opentag", (tag) => {
    const path = tag.attributes.resourceFilePath;
    if (tag.name === "ClinicalRecord" && path !== undefined)
      entries.set(path, { ...tag.attributes });
  });
  const decoder = new TextDecoder();
  for (let at = 0; at < exportXml.length; at += SLICE)
    parser.write(
      decoder.decode(exportXml.subarray(at, at + SLICE), { stream: true }),
    );
  parser.write(decoder.decode()).close();
  return entries;
}

/** The server base URL of a record's source, cut from its `sourceURL`. */
function server(sourceUrl: string): string {
  return sourceUrl.split("/").slice(0, -2).join("/");
}

/** What the export says of one document and of its import, as Turtle, for the adapter to state. */
function facts(entry: Entry | undefined, importStarted: string): Uint8Array {
  const document = `<${BRIDGE}thisDocument>`;
  const thisImport = `<${BRIDGE}thisImport>`;
  const dateTime = (value: string): string =>
    `${quoted(value)}^^<${XSD}dateTime>`;
  const lines = [
    `${thisImport} <${RDFS}label> ${quoted("Apple Health export")} .`,
    `${thisImport} <${PROV}startedAtTime> ${dateTime(importStarted)} .`,
    `${document} <${PROV}wasGeneratedBy> _:writing .`,
  ];
  const association = (
    label: string,
    role: string,
    n: number,
    kind: "Organization" | "SoftwareAgent",
  ): void => {
    lines.push(
      `_:writing <${PROV}qualifiedAssociation> _:association${n} .`,
      `_:association${n} <${PROV}agent> _:agent${n} .`,
      `_:agent${n} a <${PROV}${kind}> .`,
      `_:agent${n} <${RDFS}label> ${quoted(label)} .`,
      `_:association${n} <${PROV}hadRole> <${CASCADE}${role}> .`,
    );
  };
  association("Apple Health", "TransmitterRole", 0, "SoftwareAgent");
  if (entry !== undefined) {
    const sourceUrl = attribute(entry, "sourceURL");
    association(
      attribute(entry, "sourceName"),
      "AuthorRole",
      1,
      "Organization",
    );
    lines.push(
      `${document} <${PROV}wasAttributedTo> _:agent1 .`,
      `${document} <${CASCADE}serverBaseUrl> ${quoted(server(sourceUrl))} .`,
      `${document} <${PAV}retrievedFrom> ${iriRef(sourceUrl)} .`,
      `${document} <${PAV}retrievedOn> ${dateTime(utc(attribute(entry, "receivedDate")))} .`,
      `${document} <${CASCADE}sourceFormatVersion> ${quoted(attribute(entry, "fhirVersion"))} .`,
    );
  }
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

/** An `export.xml` at a zip's top or in its one folder, past the zip's own path. */
const EXPORT_IN_ZIP = /^(?:[^/]+\/)?export\.xml$/;
/** How far into an `export.xml` Apple names its `HealthData`, past the XML declaration and the DTD's start. */
const HEAD = 4096;

/**
 * Refuses a zip of an Apple Health export, saying so: its records are read from the folder it unzips to, and read as a
 * zip its `export_cda.xml` would pass for a downloaded C-CDA document and its clinical records for FHIR files.
 */
async function refuseZipped(files: ExportFiles, folder: string): Promise<void> {
  if (!/\.zip$/i.test(folder)) return;
  for (const path of await files.list(folder)) {
    if (!EXPORT_IN_ZIP.test(path.slice(folder.length + 1))) continue;
    const bytes = await files.read(path);
    if (
      bytes !== undefined &&
      /<(?:!DOCTYPE\s+)?HealthData\b/.test(
        new TextDecoder().decode(bytes.subarray(0, HEAD)),
      )
    )
      throw new Error(
        "it is an Apple Health export, which is read from the folder it unzips to, never from the zip",
      );
  }
}

/**
 * The importer of an Apple Health export: each clinical record file, with what export.xml says of it. A zip of one is
 * refused.
 */
export const appleHealthExport = {
  name: "apple-health-export",

  async documents(
    files: ExportFiles,
    folder: string,
  ): Promise<AppleHealthDocument[] | undefined> {
    await refuseZipped(files, folder);
    const exportXml = await files.read(`${folder}/export.xml`);
    if (exportXml === undefined) return undefined;
    const entries = clinicalRecords(exportXml);
    const prefix = `${folder}/${RECORDS}/`;
    const documents: AppleHealthDocument[] = [];
    for (const path of await files.list(`${folder}/${RECORDS}`)) {
      const name = path.slice(prefix.length);
      if (name.includes("/") || !name.endsWith(".json")) continue;
      const bytes = await files.read(path);
      if (bytes === undefined) continue;
      const entry = entries.get(`/${RECORDS}/${name}`);
      documents.push({
        path,
        bytes,
        mediaType: MEDIA_TYPE,
        facts: (importStarted) => facts(entry, importStarted),
      });
    }
    return documents;
  },

  async index(
    files: ExportFiles,
    folder: string,
  ): Promise<AppleHealthIndexEntry[] | undefined> {
    await refuseZipped(files, folder);
    const exportXml = await files.read(`${folder}/export.xml`);
    if (exportXml === undefined) return undefined;
    return [...clinicalRecords(exportXml).values()].map((entry) => {
      const { sourceName, sourceURL, type, receivedDate } = entry;
      return {
        ...(sourceName === undefined ? {} : { source: sourceName }),
        ...(sourceURL === undefined ? {} : { server: server(sourceURL) }),
        ...(type === undefined ? {} : { kind: KINDS.get(type) ?? type }),
        ...(receivedDate === undefined ? {} : { received: utc(receivedDate) }),
      };
    });
  },
};
