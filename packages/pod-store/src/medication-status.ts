/**
 * A medication's status as written, classed by rule L1 (the vocabulary's runtime/lifecycle.feature): `active`,
 * `stopped`, `paused`, `unknown` or `entered-in-error`, by the first step that holds. The words each step reads are
 * those of queries/derivations/medication-lifecycles.rq.
 */

type Class = "entered-in-error" | "stopped" | "paused" | "unknown" | "active";

/** Most conservative first: where step 5 finds several fragments, the first of these wins. */
const PRECEDENCE: readonly Class[] = [
  "entered-in-error",
  "stopped",
  "paused",
  "unknown",
  "active",
];

/** Step 3: FHIR R4's MedicationRequest.status and MedicationStatement.status codes. */
const CODES: Readonly<Record<string, Class>> = {
  active: "active",
  cancelled: "stopped",
  completed: "stopped",
  draft: "unknown",
  "entered in error": "entered-in-error",
  intended: "unknown",
  "not taken": "stopped",
  "on hold": "paused",
  stopped: "stopped",
  unknown: "unknown",
};

/** Step 4: synonyms, each the class of the FHIR code it means. */
const SYNONYMS: Readonly<Record<string, Class>> = {
  aborted: "stopped",
  canceled: "stopped",
  cont: "active",
  continue: "active",
  continued: "active",
  continuing: "active",
  current: "active",
  dc: "stopped",
  dcd: "stopped",
  discontinued: "stopped",
  held: "paused",
  hold: "paused",
  inactive: "stopped",
  nullified: "entered-in-error",
  off: "stopped",
  on: "active",
  ongoing: "active",
  stop: "stopped",
  suspended: "paused",
  taking: "active",
};

/** Step 5: fragments a status may contain. */
const FRAGMENTS: Readonly<Record<string, Class>> = {
  active: "active",
  cancel: "stopped",
  "entered in error": "entered-in-error",
  ceased: "stopped",
  completed: "stopped",
  continu: "active",
  "continued off": "stopped",
  current: "active",
  "did not start": "stopped",
  discontinu: "stopped",
  expired: "stopped",
  finished: "stopped",
  former: "stopped",
  historical: "stopped",
  "history of": "stopped",
  "hx of": "stopped",
  "in the past": "stopped",
  inactive: "stopped",
  "never started": "stopped",
  "never taken": "stopped",
  "non active": "stopped",
  "no longer": "stopped",
  "not active": "stopped",
  "not current": "stopped",
  "not continu": "stopped",
  "not ongoing": "stopped",
  "not started": "stopped",
  "not taking": "stopped",
  "on hold": "paused",
  ongoing: "active",
  "past med": "stopped",
  presently: "active",
  previously: "stopped",
  "prior med": "stopped",
  started: "active",
  stopped: "stopped",
  "stop taking": "stopped",
  suspended: "paused",
  taking: "active",
};

const compact = (text: string): string => text.replace(/ /g, "");

/** The class of the first step's table holding a text equal to the key, with spaces removed. */
function equal(
  table: Readonly<Record<string, Class>>,
  key: string,
): Class | undefined {
  for (const [text, each] of Object.entries(table))
    if (compact(text) === key) return each;
  return undefined;
}

/** The class rule L1 gives a medication status as written; an absent one is `unknown`. */
export function medicationStatus(stated: string | null): Class {
  const key = compact(
    (stated ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
  );
  if (key === "") return "unknown";
  const found = equal(CODES, key) ?? equal(SYNONYMS, key);
  if (found !== undefined) return found;
  const contained = Object.entries(FRAGMENTS)
    .filter(([text]) => key.includes(compact(text)))
    .map(([, each]) => each);
  return PRECEDENCE.find((each) => contained.includes(each)) ?? "unknown";
}

/** L2's classes of FHIR R4's MedicationDispense.status codes, by the code with every character but a-z and 0-9 removed. */
const DISPENSE: Readonly<Record<string, string>> = {
  completed: "completed",
  preparation: "in-progress",
  inprogress: "in-progress",
  onhold: "in-progress",
  cancelled: "not-completed",
  declined: "not-completed",
  stopped: "not-completed",
  enteredinerror: "entered-in-error",
  unknown: "unknown",
};

/** The class rule L2 gives a dispense's status as written; an absent one, and any other, is `unknown`. */
export function dispenseStatus(stated: string | null): string {
  return (
    DISPENSE[(stated ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")] ??
    "unknown"
  );
}
