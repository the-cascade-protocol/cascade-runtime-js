// Which prescriptions of a medication entry another of its active ones puts aside (the vocabulary's
// runtime/currency.feature, C6e), as queries/derivations/prescriptions-in-order.rq and prescriptions-put-aside.rq say it:
// the entry takes neither its lead, its status nor its date from one while the other is in the running.

/** A prescription of an entry: a member whose current version is a request to take the medication, or not to. */
export interface Prescription {
  readonly record: string;
  /** Its current revision. */
  readonly revision: string;
  /** Whether that was read from a document: one that was not, the person entered. */
  readonly documented: boolean;
  /** Whether it is of the class active, and neither a request that it not be taken nor a proposal. */
  readonly active: boolean;
  /** When it was written, as its source wrote it, with the date's type. */
  readonly written?: { readonly date: string; readonly datatype: string };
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

function dayOf({ written }: Prescription): Day | undefined {
  const days = written && DAYS.get(written.datatype);
  if (days === undefined) return undefined;
  const [length, first, last] = days;
  const day = written!.date.slice(0, length);
  const zoned =
    written!.datatype === "xsd:dateTime" &&
    /(Z|[+-]\d\d:\d\d)$/.test(written!.date);
  return {
    first: day + first,
    last: day + last,
    ...(zoned ? { instant: Date.parse(written!.date) } : {}),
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

/** A person's Before that stands, by the revisions it names. */
export interface Placed {
  readonly earlier: string;
  readonly later: string;
}

/** Everything reached from `from` by one step or more. */
function reached(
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
 * `recordOf` gives the record of each member's current revision, one that is no prescription among them. `befores` gives
 * the Befores that reach those revisions, directly or through others, and is asked only where it matters.
 */
export function putAside(
  prescriptions: readonly Prescription[],
  recordOf: ReadonlyMap<string, string>,
  befores: () => readonly Placed[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const aside = new Map<string, Set<string>>();
  if (prescriptions.length < 2) return aside;
  const days = new Map(prescriptions.map((each) => [each, dayOf(each)]));
  const pairs: { by: Prescription; other: Prescription; named: boolean }[] = [];
  for (const by of prescriptions)
    if (by.active)
      for (const other of prescriptions) {
        if (other === by) continue;
        const later = isLater(days.get(by), days.get(other));
        const named =
          !later &&
          by.prior === other.record &&
          !isLater(days.get(other), days.get(by));
        if (later || named) pairs.push({ by, other, named });
      }
  if (pairs.length === 0) return aside;
  const placed = befores();
  const earlierThan = new Map<string, string[]>();
  for (const { earlier, later } of placed)
    earlierThan.set(later, [...(earlierThan.get(later) ?? []), earlier]);
  const before = (revision: string) => earlierThan.get(revision) ?? [];
  const byRevision = new Map(
    prescriptions.map((each) => [each.revision, each]),
  );
  /** The prescriptions a Before places this one after, directly or through others, outside a cycle, that state a written day. */
  const passedBy = new Map(
    placed.length === 0
      ? []
      : prescriptions.map((each) => [
          each,
          [...reached(each.revision, before)]
            .flatMap((revision) => byRevision.get(revision) ?? [])
            .filter(
              ({ revision, written }) =>
                written !== undefined &&
                !reached(revision, before).has(each.revision),
            ),
        ]),
  );
  /** What each comes after, by the days, by the names and by the Befores between two of them. */
  const after = new Map<string, Set<string>>();
  const comesAfter = (one: string, other: string) =>
    after.set(one, (after.get(one) ?? new Set()).add(other));
  for (const { by, other } of pairs) comesAfter(by.record, other.record);
  for (const { earlier, later } of placed) {
    const [first, last] = [recordOf.get(earlier), recordOf.get(later)];
    if (first !== undefined && last !== undefined) comesAfter(last, first);
  }
  for (const { by, other, named } of pairs) {
    // What a person entered is never put aside by what a document gave.
    if (!other.documented && by.documented) continue;
    if (
      named
        ? reached(other.record, (at) => after.get(at) ?? []).has(by.record)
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
