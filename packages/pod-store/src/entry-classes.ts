import { long } from "./terms.js";

// What an entry's row says of what it is, for the filters `entries` and `counts` take (`noneKnown`, `class`). The vocabulary
// defines none of these: they are the rules Full Picture applied to rows it had read, now applied once, to the row, so that a
// count asks for them. A vocabulary term for each would replace the lists below.

const NONE_KNOWN =
  /^(no known (drug |medication )?allerg(y|ies)( to medication)?|nka|nkda)\.?(\s*\((situation|finding)\))?\.?$/i;

/** Whether an allergy's name says none were known: "No known allergies", "NKDA", with a SNOMED-style tag after it. */
export function saysNoneKnown(name: string | null): boolean {
  return name !== null && NONE_KNOWN.test(name.trim().replace(/\s+/g, " "));
}

const ECG_REPORT_CODES: ReadonlySet<string> = new Set(["11524-6", "34534-8"]);
const ECG_NAME = /\b(?:ecg|ekg|electrocardiogra\w*)\b/i;
const IMAGING_CODES: ReadonlySet<string> = new Set([
  "18726-0",
  "18748-4",
  "18782-3",
  "18747-6",
  "18755-9",
  "18760-9",
  "24725-4",
  "36643-5",
  "30746-2",
]);
const IMAGING_NAME =
  /\b(?:x-?rays?|radiograph\w*|ultrasound|sonogra\w*|mri|magnetic resonance|computed tomography|ct scan|cat scan|imaging|radiology|fluorosco\w*|mammogra\w*|dexa|echocardiogra\w*)\b|^(?:xr|ct|mr|mri|us|nm|pet)\b/i;

/** The LOINC code a code's IRI names, or undefined for any other code. */
function loincOf(code: string): string | undefined {
  return /^https?:\/\/loinc\.org\/(?:rdf[#/])?([0-9]+-[0-9])$/.exec(
    long(code),
  )?.[1];
}

/** A report's class from the codes of its records and its name: an ECG, an imaging report, or neither. */
export function reportClass(
  codes: readonly string[],
  name: string | null,
): "ecg" | "imaging" | null {
  const loinc = codes.flatMap((code) => loincOf(code) ?? []);
  if (loinc.some((code) => ECG_REPORT_CODES.has(code))) return "ecg";
  if (name !== null && ECG_NAME.test(name)) return "ecg";
  if (loinc.some((code) => IMAGING_CODES.has(code))) return "imaging";
  return name !== null && IMAGING_NAME.test(name) ? "imaging" : null;
}

/** The LOINC codes of the totals of the screens one is scored on (PHQ-A, PHQ-9, PHQ-2, GAD-7), and the words that name each. */
const SCREEN_TOTALS: ReadonlySet<string> = new Set([
  "89204-2",
  "44261-6",
  "55758-7",
  "70274-6",
]);
const SCREEN_NAMED: readonly RegExp[] = [
  /\bphq-?a\b|\bphq-?9[^a-z]*modified for teens\b/i,
  /\bphq-?9\b/i,
  /\bphq-?2\b/i,
  /\bgad-?7\b/i,
];

/**
 * A lab result's class: `questionnaire` for a screen's total, a whole number that any LOINC code among the codes the
 * result states says is one, or that its name says is when it states no LOINC code at all; none for any other. The order
 * of the codes is no rule: a result with a local code beside its LOINC code is classed by the LOINC code.
 */
export function labClass(
  codes: readonly string[],
  name: string | null,
  value: string | null,
): "questionnaire" | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  const loinc = codes.flatMap((code) => loincOf(code) ?? []);
  if (loinc.length > 0)
    return loinc.some((code) => SCREEN_TOTALS.has(code))
      ? "questionnaire"
      : null;
  return name !== null &&
    /\b(total|score)\b/i.test(name) &&
    SCREEN_NAMED.some((words) => words.test(name))
    ? "questionnaire"
    : null;
}
