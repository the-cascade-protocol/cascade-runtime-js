// Which prescriptions of a medication entry another of its active ones puts aside (the vocabulary's
// runtime/currency.feature, C6e), as queries/derivations/prescriptions-in-order.rq and prescriptions-put-aside.rq say it:
// the entry takes neither its lead, its status nor its date from one while the other is in the running.

/** A date as its source wrote it, with its type. */
export interface DatedAs {
  readonly date: string;
  readonly datatype: string;
}

/** A prescription of an entry: a member whose current version is a request to take the medication, or not to. */
export interface Prescription {
  readonly record: string;
  /** Whether that was read from a document: one that was not, the person entered. */
  readonly documented: boolean;
  /** Whether it is of the class active, which neither a request that it not be taken nor a proposal is. */
  readonly active: boolean;
  /** When it was written, as its source wrote it, with the date's type. */
  readonly written?: DatedAs;
  /** The prescription it names as the one before it. */
  readonly prior?: string;
}

/** The first and the last day a date can mean, by its type and the characters of it that say so. */
const DAYS: ReadonlyMap<string, readonly [number, string, string]> = new Map([
  ["xsd:gYear", [4, "-01-01", "-12-31"]],
  ["xsd:gYearMonth", [7, "-01", "-31"]],
  ["xsd:date", [10, "", ""]],
  ["xsd:dateTime", [10, "", ""]],
]);

interface Day {
  readonly first: string;
  readonly last: string;
  /** The instant of a time that states a zone. */
  readonly instant?: number;
}

export function dayOf(written: DatedAs | undefined): Day | undefined {
  const days = written && DAYS.get(written.datatype);
  if (written === undefined || days === undefined) return undefined;
  const [length, first, last] = days;
  const day = written.date.slice(0, length);
  const zoned =
    written.datatype === "xsd:dateTime" &&
    /(Z|[+-]\d\d:\d\d)$/.test(written.date);
  return {
    first: day + first,
    last: day + last,
    ...(zoned ? { instant: Date.parse(written.date) } : {}),
  };
}

/** Whether a day is later than another: its first after the other's last, and as instants too where both are zoned times. */
const isLater = (one: Day | undefined, other: Day | undefined): boolean =>
  one !== undefined &&
  other !== undefined &&
  one.first > other.last &&
  (one.instant === undefined ||
    other.instant === undefined ||
    one.instant > other.instant);

/** Whether a prescription names the other as the one before it, and the days they were written put neither later. */
export const namesAsPrior = (
  by: Pick<Prescription, "prior" | "written">,
  other: Pick<Prescription, "record" | "written">,
): boolean => {
  const [its, others] = [dayOf(by.written), dayOf(other.written)];
  return (
    by.prior === other.record && !isLater(its, others) && !isLater(others, its)
  );
};

/** Everything reached from `from` by one step or more. */
export function reached(
  from: string,
  steps: (at: string) => Iterable<string>,
): Set<string> {
  const seen = new Set<string>();
  const next = [from];
  for (let at = next.pop(); at !== undefined; at = next.pop())
    for (const to of steps(at))
      if (!seen.has(to)) {
        seen.add(to);
        next.push(to);
      }
  return seen;
}

/**
 * The prescriptions each prescription of an entry is put aside by, by record; one nothing puts aside is not there.
 * `before` gives the records whose current states a person's Befores place before a record's, in the entry or outside it.
 */
export function putAside(
  prescriptions: readonly Prescription[],
  before: (record: string) => readonly string[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const aside = new Map<string, Set<string>>();
  if (prescriptions.length < 2) return aside;
  const days = new Map(
    prescriptions.map((each) => [each, dayOf(each.written)]),
  );
  const pairs: { by: Prescription; other: Prescription; named: boolean }[] = [];
  for (const by of prescriptions)
    if (by.active)
      for (const other of prescriptions) {
        if (other === by) continue;
        const later = isLater(days.get(by), days.get(other));
        const named = namesAsPrior(by, other);
        if (later || named) pairs.push({ by, other, named });
      }
  if (pairs.length === 0) return aside;
  const byRecord = new Map(prescriptions.map((each) => [each.record, each]));
  /** The prescriptions a Before places this one after, directly or through others, outside a cycle, that state a written day. */
  const passedBy = new Map(
    prescriptions.map((each) => [
      each,
      [...reached(each.record, before)]
        .flatMap((record) => byRecord.get(record) ?? [])
        .filter(
          ({ record, written }) =>
            written !== undefined && !reached(record, before).has(each.record),
        ),
    ]),
  );
  /** What each comes after, by the days and by the names. */
  const after = new Map<string, Set<string>>();
  const comesAfter = (one: string, other: string) =>
    after.set(one, (after.get(one) ?? new Set()).add(other));
  for (const { by, other } of pairs) comesAfter(by.record, other.record);
  for (const { by, other, named } of pairs) {
    // What a person entered is never put aside by what a document gave.
    if (!other.documented && by.documented) continue;
    if (
      named
        ? reached(other.record, (at) => [
            ...(after.get(at) ?? []),
            ...before(at),
          ]).has(by.record)
        : (passedBy.get(other) ?? []).some(
            (passed) => !isLater(days.get(by), days.get(passed)),
          )
    )
      continue;
    aside.set(
      other.record,
      (aside.get(other.record) ?? new Set()).add(by.record),
    );
  }
  return aside;
}
