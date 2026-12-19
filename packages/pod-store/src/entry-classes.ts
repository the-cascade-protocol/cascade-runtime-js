import { long } from "./terms.js";

// What an entry's row says of what it is, for the filters `entries` and `counts` take (`noneKnown`, `class`) and the `class`
// of a row. The vocabulary defines none of these: they are the rules Full Picture applied to rows it had read, now applied
// once, to the row, so that a count asks for them. A class is read from codes, and a result's from its value, never from a
// name (#1447). A vocabulary term for each would replace the lists below (cascade-vocabulary#753).

const NONE_KNOWN =
  /^(no known (drug |medication )?allerg(y|ies)( to medication)?|nka|nkda)\.?(\s*\((situation|finding)\))?\.?$/i;

/** Whether an allergy's name says none were known: "No known allergies", "NKDA", with a SNOMED-style tag after it. */
export function saysNoneKnown(name: string | null): boolean {
  return name !== null && NONE_KNOWN.test(name.trim().replace(/\s+/g, " "));
}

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

/** A report's class from the codes of its records: an ECG, then imaging, then pathology, else none. */
export function reportClass(
  codes: readonly string[],
): "ecg" | "imaging" | "pathology" | null {
  if (states(codes, ECG_REPORT_CODES)) return "ecg";
  if (states(codes, IMAGING_CODES)) return "imaging";
  return states(codes, PATHOLOGY_CODES) ? "pathology" : null;
}

/** A note's class from the codes of its records: a questionnaire's form, else none. */
export function noteClass(codes: readonly string[]): "questionnaire" | null {
  return states(codes, QUESTIONNAIRE_CODES) ? "questionnaire" : null;
}

/**
 * A lab result's own class, from the codes its records state and its value, in this order: `ecg` for an ECG measurement's
 * code, `questionnaire` for a screen's total (its code, with a whole number for its value), `question` for a question's
 * code, `text` for a value that is no number and runs over a line or 40 characters, else none. That an ECG report names the
 * result is no column but a join (`calls.ts`), since the report is another entry.
 */
export function labClass(
  codes: readonly string[],
  value: string | null,
): "ecg" | "questionnaire" | "question" | "text" | null {
  if (states(codes, ECG_RESULT_CODES)) return "ecg";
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
