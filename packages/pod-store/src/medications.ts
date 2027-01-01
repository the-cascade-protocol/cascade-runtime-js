import type { Database } from "@cascade-runtime/runtime";
import { DO_NOT_TAKE, medicationClass } from "./medication-status.js";
import { INTENT, PROPOSAL } from "./negatives.js";

/** A class of the vocabulary's cascade:MedicationLifecycle, as the store writes it. */
type Lifecycle = `cascade:Medication${string}`;

/** The concept of cascade:MedicationLifecycle a class word (`not-taken`) names. */
export function lifecycleConcept(word: string): Lifecycle {
  const words = word
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return `cascade:Medication${words}`;
}

/**
 * The classes of a record whose exposure goes on while it states no end: an active one, and a request that the
 * medication not be taken, until its status says otherwise, so that two sources' copies of one still meet.
 */
const GOING_ON: readonly Lifecycle[] = ["active", DO_NOT_TAKE].map(
  lifecycleConcept,
);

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

/**
 * The days a dispense request's first fill and repeats cover: the first fill its own stated duration, else one supply,
 * and one supply for each repeat; none where the first fill is stated and cannot be read so, or where a repeat has no
 * supply to read.
 */
function suppliedDays(
  said: (subject: string) => Map<string, Said[]>,
  request: Map<string, Said[]>,
): number | undefined {
  const node = (property: string) => {
    const link = request.get(property)?.[0];
    return link === undefined ? undefined : said(link.object);
  };
  const supply = node("cascade:expectedSupplyDuration");
  const supplyInDays = supply === undefined ? undefined : durationDays(supply);
  // The first fill is a node of its own, which may state its quantity alone.
  const stated = request.get("cascade:initialFill")?.[0];
  const link =
    stated === undefined
      ? undefined
      : said(stated.object).get("cascade:initialFillDuration")?.[0];
  const initial = link === undefined ? undefined : said(link.object);
  const first = initial === undefined ? supplyInDays : durationDays(initial);
  if (first === undefined) return undefined;
  const repeats = Number(
    request.get("cascade:numberOfRepeatsAllowed")?.[0]?.object ?? 0,
  );
  if (repeats === 0) return Math.floor(first);
  if (supplyInDays === undefined) return undefined;
  return Math.floor(first + repeats * supplyInDays);
}

/** What an exposure's first day was read from, the vocabulary's cascade:MedicationExposureStartBases by notation. */
export type ExposureStartBasis =
  "use-start" | "use-time" | "planned-start" | "written-date";

/** What its last day was read from, the vocabulary's cascade:MedicationExposureEndBases by notation. */
export type ExposureEndBasis = "use-end" | "supply-end" | "planned-end";

/** A medication record's exposure: its first and last day, or ongoing with no last day, and what each was read from. */
interface Exposure {
  readonly start: string;
  readonly startBasis: ExposureStartBasis;
  readonly end: string | undefined;
  readonly endBasis: ExposureEndBasis | undefined;
  readonly ongoing: boolean;
}

/** The days a duration node says, by its UCUM unit of time; none for a bound, or a unit that is not of time. */
function durationDays(node: Map<string, Said[]>): number | undefined {
  const value = node.get("cascade:decimalValue")?.[0];
  const unit = node.get("cascade:ucumUnit")?.[0];
  if (
    value === undefined ||
    unit === undefined ||
    node.has("cascade:quantityComparator")
  )
    return undefined;
  return supplyDays(Number(value.object), unit.object);
}

/**
 * The span a medication record's current version's dates and supply cover, never a claim that it was taken: its
 * exposure, worked out as the vocabulary's queries/derivations/medication-exposure-periods.rq says (for a request the
 * eCQM library CumulativeMedicationDuration's period, but for the start of the dispensing window, which is never the
 * start of use, and for a stated first fill). `said` gives what a node of the version states.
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
  const useStart = one(own, "cascade:medicationUseStartDate");
  // A time the statement is about, which is no start of use.
  const useTime = one(own, "cascade:medicationUseTime");
  const boundsStart = one(dosage, "cascade:dosageBoundsPeriodStart");
  const from =
    useStart ??
    useTime ??
    boundsStart ??
    one(own, "cascade:prescriptionWrittenDate");
  if (from === undefined) return undefined;
  const startBasis =
    useStart !== undefined
      ? "use-start"
      : useTime !== undefined
        ? "use-time"
        : boundsStart !== undefined
          ? "planned-start"
          : "written-date";
  const start = lastDay(from);
  let supplyEnd: string | undefined;
  const supplied = suppliedDays(said, request);
  if (supplied !== undefined)
    supplyEnd = plusDays(firstDay(from), Math.max(supplied - 1, 0));
  const useEnd = one(own, "cascade:medicationUseEndDate");
  const boundsEnd = one(dosage, "cascade:dosageBoundsPeriodEnd");
  const stated = useEnd ?? (supplyEnd === undefined ? boundsEnd : undefined);
  const end = stated === undefined ? supplyEnd : firstDay(stated);
  // A proposal's class is unknown, and one of status active is open as long as a request is.
  const openProposal =
    one(own, INTENT)?.object === PROPOSAL &&
    one(own, "cascade:workflowStatus")?.object.toLowerCase() === "active";
  if (end !== undefined && end < start) return undefined;
  const endBasis =
    end === undefined
      ? undefined
      : useEnd !== undefined
        ? "use-end"
        : supplyEnd !== undefined
          ? "supply-end"
          : "planned-end";
  return {
    start,
    startBasis,
    end,
    endBasis,
    ongoing: end === undefined && (GOING_ON.includes(kind) || openProposal),
  };
}

/**
 * Each medication record's lifecycle (L1) and exposure, from its own current version, kept in `medication` and worked
 * out only for the records a write touched. A record in no entry, or with no current version, has no row.
 */
export class Medications {
  readonly #versions;
  readonly #said;
  readonly #keep;
  readonly #drop;

  constructor(readonly db: Database) {
    // Of the records given, the medications: most of what a write touches is none, so they are found in one query.
    this.#versions = db.prepare(
      `SELECT record.iri AS record, current.version FROM json_each(?) wanted
       CROSS JOIN record ON record.iri = wanted.value AND record.kind = 'cascade:PrescribedOrReportedMedication'
       CROSS JOIN entry_member member ON member.record = record.iri
       CROSS JOIN current ON current.record = record.iri`,
    );
    this.#said = db.prepare(
      "SELECT predicate, object, datatype FROM other WHERE subject = ?",
    );
    this.#keep = db.prepare(
      `INSERT OR REPLACE INTO medication (record, lifecycle, exposure_start, exposure_start_basis, exposure_end,
                                          exposure_end_basis, ongoing)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#drop = db.prepare(
      "DELETE FROM medication WHERE record IN (SELECT value FROM json_each(?))",
    );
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
      const named = JSON.stringify([...new Set(records)]);
      this.#drop.run(named);
      for (const row of this.#versions.all(named)) {
        const [record, version] = [
          String(row["record"]),
          String(row["version"]),
        ];
        const said = (subject: string) => this.said(subject);
        const own = said(version);
        const kind = lifecycleConcept(
          medicationClass((property) => own.get(property)?.[0]?.object),
        );
        const period = exposure(said, version, kind);
        this.#keep.run(
          record,
          kind,
          period?.start ?? null,
          period?.startBasis ?? null,
          period?.end ?? null,
          period?.endBasis ?? null,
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
