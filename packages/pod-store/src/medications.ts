import type { Database } from "@cascade-runtime/runtime";

/** A class of the vocabulary's cascade:MedicationLifecycle, as the store writes it. */
export type Lifecycle =
  | "cascade:MedicationEnteredInError"
  | "cascade:MedicationStopped"
  | "cascade:MedicationPaused"
  | "cascade:MedicationUnknown"
  | "cascade:MedicationActive";

/** Most conservative first: step 5 takes the first of these a status holds (L1). */
const PRECEDENCE: readonly Lifecycle[] = [
  "cascade:MedicationEnteredInError",
  "cascade:MedicationStopped",
  "cascade:MedicationPaused",
  "cascade:MedicationUnknown",
  "cascade:MedicationActive",
];

const ACTIVE = "cascade:MedicationActive";
const STOPPED = "cascade:MedicationStopped";
const PAUSED = "cascade:MedicationPaused";
const UNKNOWN = "cascade:MedicationUnknown";
const ERROR = "cascade:MedicationEnteredInError";

/** Step 3: the codes of FHIR R4's MedicationRequest.status and MedicationStatement.status. */
const FHIR: Readonly<Record<string, Lifecycle>> = {
  active: ACTIVE,
  cancelled: STOPPED,
  completed: STOPPED,
  draft: UNKNOWN,
  "entered in error": ERROR,
  intended: UNKNOWN,
  "not taken": STOPPED,
  "on hold": PAUSED,
  stopped: STOPPED,
  unknown: UNKNOWN,
};

/** Step 4: synonyms, with HL7 v3 ActStatus codes as C-CDA on FHIR's CF-MedicationStatus maps them. */
const SYNONYMS: Readonly<Record<string, Lifecycle>> = {
  aborted: STOPPED,
  canceled: STOPPED,
  cont: ACTIVE,
  continue: ACTIVE,
  continued: ACTIVE,
  continuing: ACTIVE,
  current: ACTIVE,
  dc: STOPPED,
  dcd: STOPPED,
  discontinued: STOPPED,
  held: PAUSED,
  hold: PAUSED,
  inactive: STOPPED,
  nullified: ERROR,
  off: STOPPED,
  on: ACTIVE,
  ongoing: ACTIVE,
  stop: STOPPED,
  suspended: PAUSED,
  taking: ACTIVE,
};

/** Step 5: fragments a status may contain. */
const FRAGMENTS: Readonly<Record<string, Lifecycle>> = {
  active: ACTIVE,
  cancel: STOPPED,
  "entered in error": ERROR,
  ceased: STOPPED,
  completed: STOPPED,
  continu: ACTIVE,
  "continued off": STOPPED,
  current: ACTIVE,
  "did not start": STOPPED,
  discontinu: STOPPED,
  expired: STOPPED,
  finished: STOPPED,
  former: STOPPED,
  historical: STOPPED,
  "history of": STOPPED,
  "hx of": STOPPED,
  "in the past": STOPPED,
  inactive: STOPPED,
  "never started": STOPPED,
  "never taken": STOPPED,
  "non active": STOPPED,
  "no longer": STOPPED,
  "not active": STOPPED,
  "not current": STOPPED,
  "not continu": STOPPED,
  "not ongoing": STOPPED,
  "not started": STOPPED,
  "not taking": STOPPED,
  "on hold": PAUSED,
  ongoing: ACTIVE,
  "past med": STOPPED,
  presently: ACTIVE,
  previously: STOPPED,
  "prior med": STOPPED,
  started: ACTIVE,
  stopped: STOPPED,
  "stop taking": STOPPED,
  suspended: PAUSED,
  taking: ACTIVE,
};

const compact = (text: string) => text.replaceAll(" ", "");

/** Looks a key up in a table of rows, a row holding when the two agree with their spaces removed. */
function equal(
  key: string,
  rows: Readonly<Record<string, Lifecycle>>,
): Lifecycle | undefined {
  const found = Object.entries(rows)
    .filter(([text]) => compact(text) === compact(key))
    .map(([, kind]) => kind);
  return PRECEDENCE.find((kind) => found.includes(kind));
}

/** A status's class and the step of rule L1 that gave it (the vocabulary's runtime/lifecycle.feature). */
export function lifecycle(status: string | undefined): {
  kind: Lifecycle;
  step: number;
} {
  const key = (status ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, " ")
    .trim();
  if (key === "") return { kind: UNKNOWN, step: 2 };
  const fhir = equal(key, FHIR);
  if (fhir !== undefined) return { kind: fhir, step: 3 };
  const synonym = equal(key, SYNONYMS);
  if (synonym !== undefined) return { kind: synonym, step: 4 };
  const held = Object.entries(FRAGMENTS)
    .filter(([text]) => compact(key).includes(compact(text)))
    .map(([, kind]) => kind);
  const fragment = PRECEDENCE.find((kind) => held.includes(kind));
  if (fragment !== undefined) return { kind: fragment, step: 5 };
  return { kind: UNKNOWN, step: 6 };
}

/** A value a node states, as the store keeps it. */
interface Said {
  readonly object: string;
  readonly datatype: string;
}

const DAY = 86_400_000;

function lastDayOfMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split("-").map(Number) as [number, number];
  return `${yearMonth}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
}

/** A start read as the last day it may mean, so exposure is never overstated. */
function lastDay({ object, datatype }: Said): string {
  if (datatype === "xsd:gYear") return `${object.slice(0, 4)}-12-31`;
  if (datatype === "xsd:gYearMonth") return lastDayOfMonth(object.slice(0, 7));
  return object.slice(0, 10);
}

/** An end, or the day a supply is counted from, read as the first day it may mean. */
function firstDay({ object, datatype }: Said): string {
  if (datatype === "xsd:gYear") return `${object.slice(0, 4)}-01-01`;
  if (datatype === "xsd:gYearMonth") return `${object.slice(0, 7)}-01`;
  return object.slice(0, 10);
}

const plusDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY)
    .toISOString()
    .slice(0, 10);

/** Days in one supply, by its UCUM unit of time; none in another unit. */
function supplyDays(value: number, unit: string): number | undefined {
  switch (unit) {
    case "d":
      return value;
    case "wk":
      return value * 7;
    case "mo":
      return value * 30.4375;
    case "a":
      return value * 365.25;
    case "h":
      return value / 24;
    case "min":
      return value / 1440;
    case "s":
      return value / 86400;
    default:
      return undefined;
  }
}

/** A medication record's exposure: its first and last day, or ongoing with no last day. */
export interface Exposure {
  readonly start: string;
  readonly end: string | undefined;
  readonly ongoing: boolean;
}

/**
 * A medication record's exposure from what its current version states, as the eCQM library
 * CumulativeMedicationDuration gives a medication's period (the vocabulary's queries/derivations/
 * medication-exposure-periods.rq says how each date is read). `said` gives what a node of the version states.
 */
export function exposure(
  said: (subject: string) => Map<string, Said[]>,
  version: string,
  kind: Lifecycle,
): Exposure | undefined {
  const own = said(version);
  const one = (node: Map<string, Said[]>, property: string) =>
    node.get(property)?.[0];
  const dosages = own.get("cascade:structuredDosage") ?? [];
  const dosage =
    dosages.length === 1 ? said((dosages[0] as Said).object) : new Map();
  const from =
    one(own, "cascade:medicationUseStartDate") ??
    one(dosage, "cascade:dosageBoundsPeriodStart") ??
    one(own, "cascade:prescriptionWrittenDate") ??
    one(own, "cascade:dispenseRequestValidityPeriodStart");
  if (from === undefined) return undefined;
  const start = lastDay(from);
  let supplyEnd: string | undefined;
  const supply = one(own, "cascade:expectedSupplyDuration");
  if (supply !== undefined) {
    const node = said(supply.object);
    const value = one(node, "cascade:decimalValue");
    const unit = one(node, "cascade:ucumUnit");
    if (
      value !== undefined &&
      unit !== undefined &&
      !node.has("cascade:quantityComparator")
    ) {
      const days = supplyDays(Number(value.object), unit.object);
      if (days !== undefined) {
        const repeats = Number(
          one(own, "cascade:numberOfRepeatsAllowed")?.object ?? 0,
        );
        const supplied = Math.floor(days * (1 + repeats));
        supplyEnd = plusDays(firstDay(from), Math.max(supplied - 1, 0));
      }
    }
  }
  const useEnd = one(own, "cascade:medicationUseEndDate");
  const boundsEnd = one(dosage, "cascade:dosageBoundsPeriodEnd");
  const stated = useEnd ?? (supplyEnd === undefined ? boundsEnd : undefined);
  const end = stated === undefined ? supplyEnd : firstDay(stated);
  if (end !== undefined && end < start) return undefined;
  return { start, end, ongoing: end === undefined && kind === ACTIVE };
}

/**
 * Each medication record's lifecycle (L1) and exposure, from its own current version, kept in `medication` and worked
 * out only for the records a write touched. A record in no entry, or with no current version, has no row.
 */
export class Medications {
  readonly #record;
  readonly #said;
  readonly #keep;
  readonly #drop;

  constructor(readonly db: Database) {
    this.#record = db.prepare(
      `SELECT current.version FROM record JOIN current ON current.record = record.iri
       WHERE record.iri = ? AND record.kind = 'cascade:PrescribedOrReportedMedication'
         AND EXISTS (SELECT 1 FROM entry_member WHERE entry_member.record = record.iri)`,
    );
    this.#said = db.prepare(
      "SELECT predicate, object, datatype FROM other WHERE subject = ?",
    );
    this.#keep = db.prepare(
      `INSERT OR REPLACE INTO medication (record, lifecycle, lifecycle_step, exposure_start, exposure_end, ongoing)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    this.#drop = db.prepare("DELETE FROM medication WHERE record = ?");
  }

  /** What a node states, by property. */
  said(subject: string): Map<string, Said[]> {
    const found = new Map<string, Said[]>();
    for (const row of this.#said.all(subject) as unknown as {
      predicate: string;
      object: string;
      datatype: string;
    }[]) {
      const list = found.get(row.predicate) ?? [];
      list.push({ object: row.object, datatype: row.datatype });
      found.set(row.predicate, list);
    }
    return found;
  }

  workOut(records: Iterable<string>): void {
    this.db.transaction(() => {
      for (const record of records) {
        this.#drop.run(record);
        const version = this.#record.get(record)?.["version"];
        if (version === undefined) continue;
        const said = (subject: string) => this.said(subject);
        const status = said(String(version)).get("cascade:workflowStatus")?.[0]
          ?.object;
        const { kind, step } = lifecycle(status);
        const period = exposure(said, String(version), kind);
        this.#keep.run(
          record,
          kind,
          step,
          period?.start ?? null,
          period?.end ?? null,
          period?.ongoing === true ? 1 : 0,
        );
      }
    });
  }

  workOutAll(): void {
    this.db.exec("DELETE FROM medication");
    this.workOut(
      this.db
        .prepare(
          "SELECT iri FROM record WHERE kind = 'cascade:PrescribedOrReportedMedication'",
        )
        .all()
        .map((row) => String(row["iri"])),
    );
  }
}
