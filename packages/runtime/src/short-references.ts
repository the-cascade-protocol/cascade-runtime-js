import { CASCADE } from "./step.js";

// The short references of the vocabulary's runtime/short-references.feature: how a thing in a pod is cited in a few
// characters. Nothing here reads a pod or needs Node, so the store, the package and a browser build all work a reference
// out the one way. (Not `references.ts`, which holds the reference tables.)

export type ReferenceMarker = "r" | "v" | "e";

/** A reference taken apart: its kind word, its marker where its kind takes one, and its id. */
export interface ParsedReference {
  readonly kind: string;
  readonly marker: ReferenceMarker | null;
  readonly id: string;
}

const OA = "http://www.w3.org/ns/oa#";

/**
 * The kind words (R2), each with the classes it is the `cascade:refKind` of and whether it takes a marker: a clinical
 * record's does, and is cited with one. `doc` has no class: a source document is named by its hash, and nothing else is
 * cited as one. The store's own word for a related person, `related-person`, is no kind: a person is `person`.
 */
export const REFERENCE_KINDS: ReadonlyMap<
  string,
  { readonly classes: readonly string[]; readonly marked: boolean }
> = new Map(
  [
    ["allergy", "AllergyOrIntolerance"],
    ["condition", "ProblemOrDiagnosis"],
    ["immunization", "Vaccination"],
    ["procedure", "MedicalProcedure"],
    ["medication", "PrescribedOrReportedMedication"],
    ["lab-result", "LaboratoryTestResult"],
    ["observation", "Observation"],
    ["variant", "GeneticVariantFinding"],
    ["variant-interpretation", "VariantInterpretation"],
    ["report", "DiagnosticReport"],
    ["note", "ClinicalNoteOrDocument"],
    ["dispense", "MedicationDispense"],
    ["specimen", "Specimen"],
    ["family-history", "FamilyMemberHistory"],
    ["encounter", "HealthcareEncounter"],
    ["practitioner", "HealthcarePractitioner"],
  ].map(([word = "", local = ""]) => [
    word,
    { classes: [`${CASCADE}${local}`], marked: true },
  ]),
)
  .set("judgment", { classes: [`${CASCADE}Judgment`], marked: false })
  .set("annotation", { classes: [`${OA}Annotation`], marked: false })
  .set("person", {
    classes: [`${CASCADE}Subject`, `${CASCADE}RelatedPerson`],
    marked: false,
  })
  .set("patient-profile", {
    classes: [`${CASCADE}PatientProfile`],
    marked: false,
  })
  .set("organization", {
    classes: [`${CASCADE}Organization`],
    marked: false,
  })
  .set("revision", { classes: [`${CASCADE}Revision`], marked: false })
  .set("doc", { classes: [], marked: false });

const KIND_OF_CLASS: ReadonlyMap<string, string> = new Map(
  [...REFERENCE_KINDS].flatMap(([word, { classes }]) =>
    classes.map((each) => [each, word] as const),
  ),
);

/** The kind word of a class (its full IRI), or undefined for a class with no kind: a server. */
export function kindOfClass(cls: string): string | undefined {
  return KIND_OF_CLASS.get(cls);
}

const UUID_NAME =
  /^urn:uuid:([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const HASH_NAME = /^ni:\/\/\/sha-256;([A-Za-z0-9_-]{8})[A-Za-z0-9_-]{35}$/;
const ENTRY_NAME = /^urn:cascade:entry:([0-9a-f]{12})[0-9a-f]{52}$/;
const BASE64URL =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * The id of a name (R3): the first 12 lower-case hex characters of what the name holds, or undefined for a name of
 * none of the three forms: `urn:uuid:` and a UUID, `ni:///sha-256;` and 43 unpadded base64url characters (the hash's
 * bytes as hex, not its first characters), `urn:cascade:entry:` and 64 lower-case hex digits.
 */
export function idOf(name: string): string | undefined {
  const uuid = UUID_NAME.exec(name);
  if (uuid !== null) return `${uuid[1]}${uuid[2]}`.toLowerCase();
  const hash = HASH_NAME.exec(name);
  if (hash !== null) {
    // 12 hex characters are 6 bytes, which are the first 8 base64url characters, 6 bits each.
    let bits = 0n;
    for (const character of hash[1] ?? "")
      bits = (bits << 6n) | BigInt(BASE64URL.indexOf(character));
    return bits.toString(16).padStart(12, "0");
  }
  return ENTRY_NAME.exec(name)?.[1];
}

/** A reference written out. */
export function referenceWritten({
  kind,
  marker,
  id,
}: ParsedReference): string {
  return `${kind}${marker === null ? "" : `@${marker}`}:${id}`;
}

const SHAPE = /^([a-z]+(?:-[a-z]+)*)(?:@([rve]))?:([0-9a-f]{12})$/;

/**
 * A reference (R1) as its parts: the whole text, in lower case, a kind word of R2 with the marker it takes and no
 * other, and 12 hex characters. Anything round it, brackets, a space or a line break included, is not part of it.
 */
export function parseReference(text: string): ParsedReference | undefined {
  const found = SHAPE.exec(text);
  if (found === null) return undefined;
  const [, kind = "", marker, id = ""] = found;
  const takes = REFERENCE_KINDS.get(kind)?.marked;
  if (takes === undefined || takes !== (marker !== undefined)) return undefined;
  return { kind, marker: (marker as ReferenceMarker | undefined) ?? null, id };
}

/**
 * The reference of the thing named `name`, of the kind `kind` and, for a clinical record's kind, the marker `marker`:
 * a record's `r`, a version's `v`, an entry's `e`. Undefined for a name with no id, a word that is no kind, a marker the
 * kind does not take and no marker where it needs one.
 */
export function referenceOf(
  name: string,
  kind: string,
  marker?: ReferenceMarker,
): string | undefined {
  const id = idOf(name);
  if (id === undefined) return undefined;
  const reference: ParsedReference = { kind, marker: marker ?? null, id };
  const text = referenceWritten(reference);
  return parseReference(text) === undefined ? undefined : text;
}

/** Where a bracketed reference is in a text: its reference, and the offsets of its opening `[` and the end of its `]`. */
export interface ReferenceFound {
  readonly reference: string;
  readonly start: number;
  readonly end: number;
}

/**
 * Whatever a text cites as `[reference]` (the epic's form for a model's answer and an app's screen), in the order
 * written. A bracket holds a citation when what it holds is shaped as one: a word of letters, digits, spaces and hyphens
 * in any case, optionally `@` and another, then a colon and anything up to the `]`. A badly written citation, a space
 * inside the brackets and one of two words included, is found with its text as written, so that `check` can say it is
 * invalid. A bracket of prose with no colon, or of an address (a colon and `//`), is none.
 */
export function referencesIn(text: string): ReferenceFound[] {
  return [
    ...text.matchAll(
      /\[([A-Za-z0-9 -]+(?:@[A-Za-z0-9 -]*)?:(?!\/\/)[^\]]*)\]/g,
    ),
  ].map((match) => ({
    reference: match[1] ?? "",
    start: match.index,
    end: match.index + match[0].length,
  }));
}
