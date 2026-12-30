import { long } from "./terms.js";

// What an entry's row says of what it is, for the filters `entries` and `counts` take (`class`) and the `class`
// of a row. The vocabulary names each kind's classes (its api/entries.schema.json) but holds none of their codes: these
// are the rules Full Picture applied to rows it had read, now applied once, to the row, so that a count asks for them. A
// class is read from codes, and a result's from its value, never from a name (#1447). A vocabulary term for each would replace the lists below (cascade-vocabulary#753).

const ECG_REPORT_CODES: ReadonlySet<string> = new Set(["11524-6", "34534-8"]);
/** Imaging studies' LOINC codes, as Full Picture lists them (its reportKinds.ts, each checked against LOINC). */
const IMAGING_CODES: ReadonlySet<string> = new Set([
  "18726-0",
  "18748-4",
  "18782-3",
  "18747-6",
  "18755-9",
  "18760-9",
  "25045-6",
  "25056-3",
  "25061-3",
  "24725-4",
  "24558-9",
  "24627-2",
  "24606-6",
  "36643-5",
  "30745-4",
  "30746-2",
]);
/** A pathology report's own LOINC codes: a pathology panel or study, a surgical pathology study, bone marrow, a genetic analysis. */
const PATHOLOGY_CODES: ReadonlySet<string> = new Set([
  "60567-5",
  "11526-1",
  "11529-5",
  "33721-2",
  "51969-4",
]);
/**
 * The LOINC codes of a pathology report's sections, which a result can state as its own: a surgical report's final
 * diagnosis, comments, site of origin, relevant history, gross and microscopic observations, addendum and supplemental
 * reports, and a cervical cytology (Bethesda) report's result, adequacy, comment and general category.
 */
const PATHOLOGY_SECTION_CODES: ReadonlySet<string> = new Set([
  "22637-3",
  "22638-1",
  "22633-2",
  "22636-5",
  "22634-0",
  "22635-7",
  "35265-8",
  "22639-9",
  "19765-7",
  "19766-5",
  "19764-0",
  "19774-9",
  "19762-4",
]);
/** The LOINC codes of the questionnaires a note can be a form of: PHQ-9, PHQ-9 modified for teens, PHQ-2, GAD-7. */
const QUESTIONNAIRE_CODES: ReadonlySet<string> = new Set([
  "44249-1",
  "89206-7",
  "55757-9",
  "69737-5",
]);
/** The LOINC codes of an ECG's measurements and impression, which a result can state as its own. */
const ECG_RESULT_CODES: ReadonlySet<string> = new Set([
  "8601-7",
  "8625-6",
  "8626-4",
  "8632-2",
  "8633-0",
  "8634-8",
  "8636-3",
  "8638-9",
  "11524-6",
  "18844-1",
  "76282-3",
]);
/** The LOINC code of a question asked with an order (as "Patient fasting?"). */
const QUESTION_CODE = "49541-6";
/** The LOINC codes of the totals of the screens one is scored on (PHQ-A, PHQ-9, PHQ-2, GAD-7). */
const SCREEN_TOTALS: ReadonlySet<string> = new Set([
  "89204-2",
  "44261-6",
  "55758-7",
  "70274-6",
]);

/** The LOINC code a code's IRI names, or undefined for any other code. */
function loincOf(code: string): string | undefined {
  return /^https?:\/\/loinc\.org\/(?:rdf[#/])?([0-9]+-[0-9])$/.exec(
    long(code),
  )?.[1];
}

/** Whether any LOINC code among `codes` is in `set`. The order of the codes is no rule. */
function states(codes: readonly string[], set: ReadonlySet<string>): boolean {
  return codes.some((code) => {
    const found = loincOf(code);
    return found !== undefined && set.has(found);
  });
}

/** The categories that say a report is pathology's, by code system: surgical pathology, pathology and cytopathology, and LOINC's. */
const PATHOLOGY_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  "http://terminology.hl7.org/CodeSystem/v2-0074": ["SP", "PAT", "CP"],
  "http://loinc.org": ["LP7839-6"],
};

/** Whether a report's own category says it is pathology's, whatever its code. */
export const pathologyCategory = (
  categories: readonly { readonly code: string; readonly datatype: string }[],
): boolean =>
  categories.some(({ code, datatype }) =>
    PATHOLOGY_CATEGORIES[long(datatype)]?.includes(code),
  );

/**
 * A report's class: pathology by its category, else from the codes of its records an ECG, then imaging, then pathology, else
 * none. That a result it names is a pathology report's section by its own code makes it pathology too, after the others; that
 * is no column but a join (`calls.ts`).
 */
export function reportClass(
  codes: readonly string[],
  byCategory: boolean,
): "ecg" | "imaging" | "pathology" | null {
  if (byCategory) return "pathology";
  if (states(codes, ECG_REPORT_CODES)) return "ecg";
  if (states(codes, IMAGING_CODES)) return "imaging";
  return states(codes, PATHOLOGY_CODES) ? "pathology" : null;
}

/** A note's class from the codes of its records: an ECG, then imaging, by a report's codes, then a questionnaire's form, else none. */
export function noteClass(
  codes: readonly string[],
): "ecg" | "imaging" | "questionnaire" | null {
  if (states(codes, ECG_REPORT_CODES)) return "ecg";
  if (states(codes, IMAGING_CODES)) return "imaging";
  return states(codes, QUESTIONNAIRE_CODES) ? "questionnaire" : null;
}

/**
 * A lab result's own class, from the codes its records state and its value, in this order: `ecg` for an ECG measurement's
 * code, `pathology-section` for a pathology report's section's code, whatever its value, `questionnaire` for a screen's total (its code, with a whole number for its value), `question` for a question's
 * code, `text` for a value that is no number and runs over a line or 40 characters, else none. That an ECG or a pathology
 * report names the result is no column but a join (`calls.ts`), since the report is another entry.
 */
export function labClass(
  codes: readonly string[],
  value: string | null,
): "ecg" | "pathology-section" | "questionnaire" | "question" | "text" | null {
  if (states(codes, ECG_RESULT_CODES)) return "ecg";
  if (states(codes, PATHOLOGY_SECTION_CODES)) return "pathology-section";
  const written = value?.trim() ?? "";
  if (/^\d+$/.test(written) && states(codes, SCREEN_TOTALS))
    return "questionnaire";
  if (states(codes, new Set([QUESTION_CODE]))) return "question";
  return written !== "" &&
    !/^-?\d+(\.\d+)?/.test(written) &&
    (/[\r\n]/.test(written) || written.length > 40)
    ? "text"
    : null;
}
