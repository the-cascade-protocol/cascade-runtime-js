import { type DatedAs, dayOf, namesAsPrior } from "./prescriptions.js";
import type { Resource } from "./medication-status.js";

// Which records of a medication entry say that it is taken or to be taken, and what one of them does to a record that says it
// was halted or cancelled (the vocabulary's runtime/currency.feature, C6e and C6h), as the queries
// queries/derivations/reports-with-no-stop-date.rq, medications-over-before-another-in-use.rq, reports-not-known-to-follow.rq,
// medications-put-aside-by-one-in-use.rq, reports-stopped-by-another-source.rq, reports-with-a-stated-end.rq, reports-that-may-still-run.rq,
// medications-that-may-run.rq and stopped-beside-in-use.rq say it. Which lists that say a medicine is not taken
// stand beside one is src/beside-in-use.ts's.

/** A member of a medication entry, by its current version. */
export interface Medicine {
  readonly record: string;
  /** Whether that was read from a document: one that was not, the person entered. */
  readonly documented: boolean;
  /** Its class (L1). */
  readonly class: string | null;
  readonly resource: Resource;
  /** Whether it is a prescription (`cascade:prescribedOrReported "prescribed"`), which C6e orders by the day written. */
  readonly prescribed: boolean;
  /** Whether it is a report of use that gives a start and no stop, and says in no other way whether it goes on. */
  readonly noStopDate: boolean;
  /** Of a report of use that gives an end and no status that says whether it is taken, when the use may run (`cascade:mayRunDuring`). */
  readonly runs?: string | undefined;
  /** Whether it makes a negative statement (M26). */
  readonly negative: boolean;
  readonly written?: DatedAs;
  readonly start?: DatedAs;
  readonly stop?: DatedAs;
  /** Of a request halted with no stop, the ends its dosages were planned to run to. */
  readonly planned?: readonly DatedAs[];
  /** When its source last gave this (`givenWhen`), which a file made since may have said long before. */
  readonly givenOn?: DatedAs | undefined;
  /** Of a report, the first day it can have been said (`cascade:saidOnDay`, src/report-days.ts), where its source says. */
  readonly saidOn?: DatedAs | undefined;
  /** Of a report, the last day it can have been said, where known. */
  readonly heldBy?: string;
  /** Of a report, whether its source says "completed": a course that ran out, and no stop. */
  readonly completed?: boolean;
  /** Of a report, whose list gives it, two organizations judged the same being one; only where one in use is beside a stop. */
  readonly source?: string | undefined;
  readonly prior?: string;
}

/** The statuses by which a source says more of a report than that it does not know: meant for later, or replaced. */
const SAYS_MORE = new Set(["intended", "draft", "new", "obsolete"]);

/** The end a dosage is planned to run to. */
export const PLANNED_END = "cascade:dosageBoundsPeriodEnd";

/** The bases of a time that say when a file came, and nothing of when its source said what it holds. */
const SAYS_WHEN_BROUGHT: ReadonlySet<string> = new Set([
  "cascade:ObservedFromReceived",
  "cascade:ObservedFromImportStarted",
]);

/** When a source asserted a report (FHIR R4's MedicationStatement.dateAsserted). */
export const ASSERTED = "cascade:assertedDate";

/**
 * When a source gave what a record says: when it was asserted, where it states that, else the time the record is ranked by;
 * none where only when a file was brought in says it.
 */
export const givenWhen = (
  asserted: DatedAs | undefined,
  observed: unknown,
  basis: unknown,
): Pick<Medicine, "givenOn"> =>
  asserted !== undefined
    ? { givenOn: asserted }
    : observed == null || SAYS_WHEN_BROUGHT.has(String(basis))
      ? {}
      : { givenOn: { date: String(observed), datatype: "xsd:dateTime" } };

/** What a dosage states when its source says how long the course is. */
export const COURSE_LENGTH: ReadonlySet<string> = new Set([
  PLANNED_END,
  "cascade:dosageBoundsDuration",
  "cascade:dosageBoundsRangeLow",
  "cascade:dosageBoundsRangeHigh",
  "cascade:dosageCount",
]);

/** Whether a medicine is a report with a start and no stop, but for the length of its course, which its dosages state. */
export const givesNoStop = (
  medicine: Omit<Medicine, "noStopDate">,
  stated: string | null,
): boolean =>
  medicine.class === "unknown" &&
  medicine.resource === "statement" &&
  medicine.start !== undefined &&
  medicine.stop === undefined &&
  !medicine.negative &&
  !SAYS_MORE.has((stated ?? "").toLowerCase());

/**
 * Of a report that says when its use ends or ended, and not whether it is taken, when the use may run: from the first day its start can
 * mean, or any where it gives none or one after its end, to the last its end can.
 */
export function runsDuring(
  medicine: Omit<Medicine, "noStopDate">,
  stated: string | null,
): string | undefined {
  const last = dayOf(medicine.stop)?.last;
  if (
    last === undefined ||
    medicine.class !== "unknown" ||
    medicine.resource !== "statement" ||
    medicine.negative ||
    SAYS_MORE.has((stated ?? "").toLowerCase())
  )
    return undefined;
  const first = dayOf(medicine.start)?.first ?? EVER;
  return `${first <= last ? first : EVER}/${last}`;
}

/** What a period has for its first day where it has none: before every day, as texts are compared. */
const EVER = "..";

/** Every day. */
export const ALWAYS = `${EVER}/9999-12-31`;

const daysOf = (period: string) =>
  period.split("/") as [first: string, last: string];

/** Whether a period has the day. */
export const runsOn =
  (day: string) =>
  (period: string): boolean => {
    const [first, last] = daysOf(period);
    return first <= day && day <= last;
  };

/** The same in SQL, of a column, with the day given twice. */
export const RUNS_ON = (period: string): string =>
  `(substr(${period}, 1, instr(${period}, '/') - 1) <= ? AND substr(${period}, instr(${period}, '/') + 1) >= ?)`;

/** The times that are in a period of each. */
export const inBoth = (
  ones: readonly string[],
  others: readonly string[],
): string[] =>
  ones.flatMap((one) =>
    others.flatMap((other) => {
      const [[first, last], [from, until]] = [daysOf(one), daysOf(other)];
      const start = first > from ? first : from;
      const end = last < until ? last : until;
      return start <= end ? [`${start}/${end}`] : [];
    }),
  );

export const isInUse = (medicine: Medicine): boolean =>
  medicine.class === "active" || medicine.noStopDate;

export const isHalted = (medicine: Medicine): boolean =>
  medicine.class === "stopped" || medicine.class === "paused";

/** Whether a person's Befores place the first record before the second, in no cycle. */
type PlacedBefore = (record: string, other: string) => boolean;

const isNotTaken = (medicine: Medicine): boolean =>
  medicine.class === "not-taken" && medicine.resource !== "request";

/**
 * The last day a halted record can have run to: its stop, else of a request its latest planned end, else the day written.
 * Of a report that it is not taken, its stop, else the day its source gave it, as it was said no later.
 */
function lastDayOf(over: Medicine): string | undefined {
  if (isNotTaken(over)) return dayOf(over.stop ?? over.givenOn)?.last;
  if (over.stop !== undefined || over.resource !== "request")
    return dayOf(over.stop)?.last;
  if (over.planned === undefined) return dayOf(over.written)?.last;
  return over.planned
    .flatMap((end) => dayOf(end)?.last ?? [])
    .sort()
    .at(-1);
}

/**
 * Whether a report in use is of a later day than the stop another record states: by the day its source gave it
 * (`cascade:stopBeforeReport`), or by the day it was said.
 */
function stopsBeforeReport(
  over: Medicine,
  inUse: Medicine,
  day: DatedAs | undefined,
): boolean {
  const last = lastDayOf(over);
  const said = dayOf(day);
  return (
    last !== undefined &&
    (over.stop !== undefined || isNotTaken(over)) &&
    inUse.resource !== "request" &&
    said !== undefined &&
    said.first > last
  );
}

/**
 * Whether the sources leave open that a report that it ended, is on hold or is not taken was said after one in use: one of the two
 * gives no day it was said, and nothing else shows it (`cascade:notKnownToFollow`).
 */
function isNotKnownToFollow(over: Medicine, inUse: Medicine): boolean {
  if (
    !over.documented ||
    over.resource === "request" ||
    inUse.resource === "request" ||
    (over.saidOn !== undefined && inUse.saidOn !== undefined)
  )
    return false;
  const first = dayOf(over.saidOn ?? over.stop)?.first;
  return !(
    first !== undefined &&
    inUse.heldBy !== undefined &&
    first > inUse.heldBy
  );
}

/**
 * Whether a halted record, or a report that it is not taken, was over before one in use began: by the days, by a stop before
 * a report was said that the use goes on, which is not read of a stop the person entered, as its prior prescription, or by
 * a Before, which is not read of a report that it is not taken.
 */
export function isOverBefore(
  over: Medicine,
  inUse: Medicine,
  placedBefore: PlacedBefore,
): boolean {
  const last = lastDayOf(over);
  const first = dayOf(
    inUse.resource === "request" ? inUse.written : inUse.start,
  );
  return (
    (last !== undefined && first !== undefined && first.first > last) ||
    (inUse.class === "active" &&
      over.documented &&
      stopsBeforeReport(over, inUse, inUse.saidOn)) ||
    (inUse.class === "active" &&
      inUse.prescribed &&
      over.prescribed &&
      namesAsPrior(inUse, over)) ||
    (!isNotTaken(over) && placedBefore(over.record, inUse.record))
  );
}

/**
 * For a record in use, when its source said each state of it that the person knew when they answered that they stopped taking it,
 * if that is their newest answer and the source has only said the same again since (src/repeated-uses.ts).
 */
export type KnownWhenStopped = (
  record: string,
) => readonly (DatedAs | undefined)[];

const NOT_ANSWERED: KnownWhenStopped = () => [];

/**
 * Whether one in use leaves no word between the two, the other being over before it. Not so where it is over only as the
 * source of the one in use has since said again what the person had answered of (`cascade:stillAgainst`).
 */
export function leavesBehind(
  over: Medicine,
  inUse: Medicine,
  placedBefore: PlacedBefore,
  known: KnownWhenStopped = NOT_ANSWERED,
): boolean {
  if (!isOverBefore(over, inUse, placedBefore)) return false;
  return known(inUse.record).every((saidOn) =>
    isOverBefore(over, { ...inUse, saidOn }, placedBefore),
  );
}

/** Whether a halted record says when that was: by its last day, or, of a report, when its source said so. */
export const givesDay = (over: Medicine): boolean =>
  lastDayOf(over) !== undefined ||
  (over.resource !== "request" && dayOf(over.givenOn) !== undefined);

/**
 * What tells besides that a halted record was over before one in use of another entry began: a report that gives no stop was said
 * before (`cascade:saidOverBefore`), or the one in use names it as its prior prescription.
 */
export function isOverBeforeElsewhere(
  over: Medicine,
  inUse: Medicine,
): boolean {
  const said = dayOf(over.givenOn)?.last;
  const began = dayOf(
    inUse.resource === "request" ? inUse.written : inUse.start,
  )?.first;
  return (
    inUse.prior === over.record ||
    (over.resource !== "request" &&
      over.stop === undefined &&
      said !== undefined &&
      began !== undefined &&
      began > said)
  );
}

/** Whether it is a report that the medicine was stopped or is on hold: a prescription says nothing of use. */
export const saysUseHalted = (medicine: Medicine): boolean =>
  isHalted(medicine) && medicine.resource !== "request";

/**
 * Whether a source has said since a report of its own in use that the use ended or is on hold: nothing puts that before it, and it was
 * not said on that day or before.
 */
const isEndedSince = (
  own: Medicine,
  inUse: Medicine,
  placedBefore: PlacedBefore,
): boolean =>
  saysUseHalted(own) &&
  own.source === inUse.source &&
  !stopsBeforeReport(own, inUse, inUse.givenOn) &&
  !isNotKnownToFollow(own, inUse) &&
  !isOverBefore(own, inUse, placedBefore) &&
  !(
    own.saidOn !== undefined &&
    inUse.saidOn !== undefined &&
    own.saidOn.date <= inUse.saidOn.date
  );

/**
 * Whether a report that the medicine was stopped or is on hold is another source's than the one in use, which has not said so itself since
 * (`cascade:stoppedByAnotherSource`): the two disagree, whichever is newer. One completed is a course that ran out.
 */
const isStoppedByAnother = (
  over: Medicine,
  inUse: Medicine,
  medicines: readonly Medicine[],
  placedBefore: PlacedBefore,
): boolean =>
  saysUseHalted(over) &&
  over.documented &&
  over.completed !== true &&
  inUse.resource !== "request" &&
  over.source !== undefined &&
  inUse.source !== undefined &&
  over.source !== inUse.source &&
  !medicines.some((own) => isEndedSince(own, inUse, placedBefore));

/** Whether one in use, or a report of a use that may still run, puts aside one that is not, but for where a person placed the two. */
const isPutAside = (
  aside: Medicine,
  one: Medicine,
  medicines: readonly Medicine[],
  placedBefore: PlacedBefore,
): boolean =>
  (aside.resource === "request" ||
    (one.class === "active" && one.prescribed) ||
    stopsBeforeReport(aside, one, one.givenOn) ||
    isNotKnownToFollow(aside, one) ||
    isOverBefore(aside, one, placedBefore) ||
    isStoppedByAnother(aside, one, medicines, placedBefore)) &&
  // So does what they entered.
  (aside.documented || !one.documented);

/**
 * The reports of an entry with none in use by which the medicine may still be taken while any of them runs, as
 * reports-that-may-still-run.rq and medications-that-may-run.rq say it; `from` is the member the status is from.
 */
export function mayStillRun(
  medicines: readonly Medicine[],
  from: Medicine | undefined,
  placedBefore: PlacedBefore,
): readonly Medicine[] | null {
  if (medicines.some(isInUse)) return null;
  const reports = medicines.filter(({ runs }) => runs !== undefined);
  const isOver =
    from !== undefined && (isHalted(from) || from.class === "not-taken");
  return reports.length > 0 &&
    (!isOver ||
      reports.some(
        (one) =>
          isPutAside(from, one, medicines, placedBefore) &&
          !placedBefore(one.record, from.record),
      ))
    ? reports
    : null;
}

/** The members not in use that each of those in use puts aside, by record, each with those that do. */
export function putAsideByInUse(
  medicines: readonly Medicine[],
  placedBefore: PlacedBefore,
): ReadonlyMap<string, ReadonlySet<string>> {
  const inUse = medicines.filter(isInUse);
  return new Map(
    medicines.flatMap((aside) => {
      if (!isHalted(aside) && aside.class !== "not-taken") return [];
      // What a person said comes first: one they placed after any in use is put aside by none, which also leaves no ring of
      // records each putting the next aside.
      if (inUse.some((one) => placedBefore(one.record, aside.record)))
        return [];
      const by = inUse.filter((one) =>
        isPutAside(aside, one, medicines, placedBefore),
      );
      return by.length === 0
        ? []
        : [[aside.record, new Set(by.map(({ record }) => record))] as const];
    }),
  );
}

/**
 * The members that say the medicine was stopped or is on hold, and were not over before any in use began, `inUse`, where the
 * status is from the member `from`. One the person entered only where that came from a document, which then says so since.
 */
export function stoppedBeside(
  medicines: readonly Medicine[],
  inUse: readonly Medicine[],
  from: Medicine,
  placedBefore: PlacedBefore,
  known?: KnownWhenStopped,
): ReadonlySet<string> {
  return new Set(
    medicines
      .filter(
        (each) =>
          isHalted(each) &&
          (each.documented || from.documented) &&
          !each.negative &&
          !inUse.some((one) => leavesBehind(each, one, placedBefore, known)),
      )
      .map(({ record }) => record),
  );
}

/**
 * Where nothing else orders two members shown at one time, before their names do: an active prescription, then another in
 * use, then the rest, and of those the one written last, one that states no written day, or none that can be read, coming last.
 */
export function shownBefore(medicine: Medicine | undefined): number {
  if (medicine === undefined) return 0;
  const place =
    medicine.class === "active" && medicine.prescribed
      ? 1
      : isInUse(medicine)
        ? 2
        : 3;
  return place * 1e10 + (9_999_999_999 - dayWritten(medicine.written));
}

/**
 * The first day a date can mean as a number, its year's four to six digits and then the month's and the day's, as
 * entry-picks.rq has it; 0 for one that is none, as "unknown".
 */
function dayWritten({ date, datatype }: DatedAs = NO_DATE): number {
  const [, year, rest = ""] = /^(\d{4,6})(?!\d)(.*)$/s.exec(date) ?? [];
  if (year === undefined || !DATES.includes(datatype)) return 0;
  const month = datatype === "xsd:gYear" ? "01" : rest.slice(1, 3);
  const day = /^xsd:gYear/.test(datatype) ? "01" : rest.slice(4, 6);
  return Number(year + month + day) || 0;
}

const NO_DATE: DatedAs = { date: "", datatype: "" };
const DATES = ["xsd:gYear", "xsd:gYearMonth", "xsd:date", "xsd:dateTime"];
