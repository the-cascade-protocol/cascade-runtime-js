/**
 * A medication's status as written, classed by rule L1 (the vocabulary's runtime/lifecycle.feature): `active`,
 * `stopped`, `not-taken`, `paused`, `unknown` or `entered-in-error`, by the first step that holds; and `do-not-take`, or
 * `unknown` for a proposal, by what its version asks (`medicationClass`). The words each step
 * reads are those of queries/derivations/medication-lifecycles.rq. Which FHIR list's codes step 3 reads is decided by
 * what the record is (`resourceOf`), since `completed` means a different thing in each.
 */

import { PROPOSAL } from "./negatives.js";

type StatusClass =
  | "entered-in-error"
  | "stopped"
  | "paused"
  | "not-taken"
  | "unknown"
  | "active";

/** The class of a medication that its source asks not be taken, where its status does not say that the request is over or withdrawn. */
export const DO_NOT_TAKE = "do-not-take";

type Class = StatusClass | typeof DO_NOT_TAKE;

/** The FHIR resource a record came from: the list of status codes step 3 reads. */
export type Resource = "request" | "statement";

/**
 * Whether a version is a MedicationRequest's: it states a request intent (FHIR R4 requires one of every
 * MedicationRequest, a reported one included), or says it was prescribed, as a C-CDA Medication Activity in INT mood
 * does, which states no intent. Every other record is a statement.
 */
export function resourceOf(
  intent: string | null | undefined,
  prescribedOrReported: string | null | undefined,
): Resource {
  return intent != null || prescribedOrReported === "prescribed"
    ? "request"
    : "statement";
}

/** Most conservative first: where step 5 finds several fragments, the first of these wins. */
const PRECEDENCE: readonly StatusClass[] = [
  "entered-in-error",
  "stopped",
  "paused",
  "not-taken",
  "unknown",
  "active",
];

/** Step 3: the codes of FHIR R4's MedicationRequest.status and of MedicationStatement.status, each with its own class. */
const CODES: Readonly<Record<Resource, Readonly<Record<string, StatusClass>>>> =
  {
    // http://hl7.org/fhir/CodeSystem/medicationrequest-status
    request: {
      active: "active",
      cancelled: "not-taken",
      completed: "unknown",
      draft: "unknown",
      "entered in error": "entered-in-error",
      "on hold": "paused",
      stopped: "stopped",
      unknown: "unknown",
    },
    // http://hl7.org/fhir/CodeSystem/medication-statement-status
    statement: {
      active: "active",
      completed: "stopped",
      "entered in error": "entered-in-error",
      intended: "unknown",
      "not taken": "not-taken",
      "on hold": "paused",
      stopped: "stopped",
      unknown: "unknown",
    },
  };

/** Step 4: a code only the other list holds, and synonyms, each the class of the FHIR code it means. */
const SYNONYMS: Readonly<Record<string, StatusClass>> = {
  aborted: "stopped",
  canceled: "not-taken",
  cancelled: "not-taken",
  cont: "active",
  continue: "active",
  continued: "active",
  continuing: "active",
  current: "active",
  dc: "stopped",
  dcd: "stopped",
  discontinued: "stopped",
  draft: "unknown",
  held: "paused",
  hold: "paused",
  inactive: "stopped",
  intended: "unknown",
  "not taken": "not-taken",
  nullified: "entered-in-error",
  off: "stopped",
  on: "active",
  ongoing: "active",
  stop: "stopped",
  suspended: "paused",
  taking: "active",
};

/**
 * Step 5: fragments a status may contain. `completed` and `expired` are read by what the record is (`BY_RESOURCE`): a
 * request's say the prescription is done or past, never that the medicine stopped being taken.
 */
const FRAGMENTS: Readonly<Record<string, StatusClass>> = {
  active: "active",
  cancel: "not-taken",
  "entered in error": "entered-in-error",
  ceased: "stopped",
  continu: "active",
  "continued off": "stopped",
  current: "active",
  "did not start": "not-taken",
  discontinu: "stopped",
  finished: "stopped",
  former: "stopped",
  historical: "stopped",
  "history of": "stopped",
  "hx of": "stopped",
  "in the past": "stopped",
  inactive: "stopped",
  "never started": "not-taken",
  "never taken": "not-taken",
  "non active": "stopped",
  "no longer": "stopped",
  "not active": "stopped",
  "not current": "stopped",
  "not continu": "stopped",
  "not ongoing": "stopped",
  "not started": "not-taken",
  "not taking": "not-taken",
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

const BY_RESOURCE: Readonly<
  Record<Resource, Readonly<Record<string, StatusClass>>>
> = {
  request: { completed: "unknown", expired: "unknown" },
  statement: { completed: "stopped", expired: "stopped" },
};

const compact = (text: string): string => text.replace(/ /g, "");

/** The class of the first step's table holding a text equal to the key, with spaces removed. */
function equal(
  table: Readonly<Record<string, StatusClass>>,
  key: string,
): StatusClass | undefined {
  for (const [text, each] of Object.entries(table))
    if (compact(text) === key) return each;
  return undefined;
}

/**
 * The class rule L1 gives a medication status as written, of the resource the record came from; an absent status is
 * `unknown`.
 */
export function medicationStatus(
  stated: string | null,
  resource: Resource,
): StatusClass {
  const key = compact(
    (stated ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim(),
  );
  if (key === "") return "unknown";
  const found = equal(CODES[resource], key) ?? equal(SYNONYMS, key);
  if (found !== undefined) return found;
  const contained = Object.entries({ ...FRAGMENTS, ...BY_RESOURCE[resource] })
    .filter(([text]) => key.includes(compact(text)))
    .map(([, each]) => each);
  return PRECEDENCE.find((each) => contained.includes(each)) ?? "unknown";
}

/** The properties `medicationClass` reads beside the status. */
export const CLASSED_BY: readonly string[] = [
  "cascade:medicationRequestIntent",
  "cascade:prescribedOrReported",
  "cascade:doNotPerform",
];

/**
 * The classes of a status that says a request that a medicine not be taken does not stand. Stopped or cancelled, its
 * source withdrew it, which says neither that taking the medicine ended nor that it was not taken.
 */
const WITHDRAWN: readonly StatusClass[] = ["paused", "stopped", "not-taken"];

/** The codes of a FHIR request, which states an intent, that say it is not yet ready, or no longer holds. */
const NOT_STANDING: readonly string[] = ["draft", "completed"];

/**
 * The class rule L1 gives a medication's version, of what it states (`of`: the value of a property): that of its status,
 * but for a request that the medication not be taken (`cascade:doNotPerform`) and a proposal, which have the
 * class of no status but `entered-in-error`. The first is `unknown` where its status says that it does not stand: on
 * hold, stopped, cancelled, or a FHIR request's draft or completed. The second is always `unknown`.
 */
export function medicationClass(
  of: (property: string) => string | null | undefined,
): Class {
  const intent = of("cascade:medicationRequestIntent");
  const stated = of("cascade:workflowStatus") ?? null;
  const byStatus = medicationStatus(
    stated,
    resourceOf(intent, of("cascade:prescribedOrReported")),
  );
  if (byStatus === "entered-in-error") return byStatus;
  const not = of("cascade:doNotPerform");
  if (not === "true" || not === "1")
    return WITHDRAWN.includes(byStatus) ||
      (intent != null && NOT_STANDING.includes((stated ?? "").toLowerCase()))
      ? "unknown"
      : DO_NOT_TAKE;
  return intent === PROPOSAL ? "unknown" : byStatus;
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
