import type { Database } from "@cascade-runtime/runtime";
import { medicationStatus } from "./medication-status.js";

/** A class of the vocabulary's cascade:MedicationLifecycle, as the store writes it. */
type Lifecycle = `cascade:Medication${string}`;

/** The concept of cascade:MedicationLifecycle rule L1 gives a status (src/medication-status.ts classes it). */
export function lifecycle(status: string | undefined): Lifecycle {
  const words = medicationStatus(status ?? null)
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  return `cascade:Medication${words}`;
}

const ACTIVE = "cascade:MedicationActive";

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
interface Exposure {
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
  const dispenseRequest = one(own, "cascade:dispenseRequest");
  const request =
    dispenseRequest === undefined ? new Map() : said(dispenseRequest.object);
  const from =
    one(own, "cascade:medicationUseStartDate") ??
    one(dosage, "cascade:dosageBoundsPeriodStart") ??
    one(own, "cascade:prescriptionWrittenDate") ??
    one(request, "cascade:dispenseRequestValidityPeriodStart");
  if (from === undefined) return undefined;
  const start = lastDay(from);
  let supplyEnd: string | undefined;
  const supply = one(request, "cascade:expectedSupplyDuration");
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
          one(request, "cascade:numberOfRepeatsAllowed")?.object ?? 0,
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
      `INSERT OR REPLACE INTO medication (record, lifecycle, exposure_start, exposure_end, ongoing)
       VALUES (?, ?, ?, ?, ?)`,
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
        const kind = lifecycle(status);
        const period = exposure(said, String(version), kind);
        this.#keep.run(
          record,
          kind,
          period?.start ?? null,
          period?.end ?? null,
          period?.ongoing === true ? 1 : 0,
        );
      }
    });
  }

  workOutAll(): void {
    // The delete and the refill in one transaction: a refill that throws leaves the rows as they were.
    this.db.transaction(() => {
      this.db.exec("DELETE FROM medication");
      this.workOut(
        this.db
          .prepare(
            "SELECT iri FROM record WHERE kind = 'cascade:PrescribedOrReportedMedication'",
          )
          .all()
          .map((row) => String(row["iri"])),
      );
    });
  }
}
