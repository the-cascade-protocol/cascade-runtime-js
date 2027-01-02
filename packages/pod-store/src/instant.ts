// The key a date or date-time sorts and compares by in the store: its start in UTC, written so that text order is time
// order (an xsd:date starts at its midnight, a value with no zone is read as if in UTC).
const XSD = "http://www.w3.org/2001/XMLSchema#";
const DATE_TIME =
  /^(-?\d{4,})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)?$/;
const DATE = /^(-?\d{4,})-(\d\d)-(\d\d)(Z|[+-]\d\d:\d\d)?$/;
const GYEAR = /^(-?\d{4,})(Z|[+-]\d\d:\d\d)?$/;
const GYEAR_MONTH = /^(-?\d{4,})-(\d\d)(Z|[+-]\d\d:\d\d)?$/;
const SCALE = 10n ** 18n;
const DATE_TIME_TYPE = `${XSD}dateTime`;
const DATE_TYPE = `${XSD}date`;

/** The floor of a quotient, as Python's `//` gives it. */
function floored(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  return numerator % denominator !== 0n && numerator < 0n !== denominator < 0n
    ? quotient - 1n
    : quotient;
}

function daysFromCivil(year: bigint, month: bigint, day: bigint): bigint {
  const y = year - (month <= 2n ? 1n : 0n);
  const era = floored(y, 400n);
  const ofEra = y - era * 400n;
  const ofYear =
    floored(153n * (month + (month > 2n ? -3n : 9n)) + 2n, 5n) + day - 1n;
  return (
    era * 146097n +
    ofEra * 365n +
    floored(ofEra, 4n) -
    floored(ofEra, 100n) +
    ofYear -
    719468n
  );
}

function civilFromDays(given: bigint): [bigint, bigint, bigint] {
  const days = given + 719468n;
  const era = floored(days, 146097n);
  const ofEra = days - era * 146097n;
  const yearOfEra = floored(
    ofEra -
      floored(ofEra, 1460n) +
      floored(ofEra, 36524n) -
      floored(ofEra, 146096n),
    365n,
  );
  const ofYear =
    ofEra -
    (365n * yearOfEra + floored(yearOfEra, 4n) - floored(yearOfEra, 100n));
  const shifted = floored(5n * ofYear + 2n, 153n);
  const day = ofYear - floored(153n * shifted + 2n, 5n) + 1n;
  const month = shifted + (shifted < 10n ? 3n : -9n);
  return [yearOfEra + era * 400n + (month <= 2n ? 1n : 0n), month, day];
}

function daysIn(year: bigint, month: bigint): bigint {
  const leap = year % 4n === 0n && (year % 100n !== 0n || year % 400n === 0n);
  return (
    [31n, leap ? 29n : 28n, 31n, 30n, 31n, 30n, 31n, 31n, 30n, 31n, 30n, 31n][
      Number(month) - 1
    ] ?? 0n
  );
}

/** A zone's offset in minutes, none for no zone, or undefined for one out of range. */
function zoneMinutes(zone: string | undefined): bigint | null | undefined {
  if (zone === undefined) return null;
  if (zone === "Z") return 0n;
  const hours = BigInt(zone.slice(1, 3));
  const minutes = BigInt(zone.slice(4, 6));
  if (hours > 14n || minutes > 59n || (hours === 14n && minutes !== 0n))
    return undefined;
  return (zone.startsWith("-") ? -1n : 1n) * (hours * 60n + minutes);
}

/** A point on the timeline in 10^-18 s from 1970-01-01T00:00:00Z, a value with no zone read as if in UTC. */
interface Moment {
  readonly at: bigint;
  readonly zoned: boolean;
}

/** The moment an xsd:dateTime, xsd:date, xsd:gYear or xsd:gYearMonth value starts, or none when it is ill-typed. */
function moment(
  datatype: string | undefined,
  lexical: string,
): Moment | undefined {
  let seconds: bigint;
  let fractionScaled: bigint;
  let zone: string | undefined;
  if (datatype === DATE_TIME_TYPE) {
    const m = DATE_TIME.exec(lexical);
    if (m === null) return undefined;
    const [year, month, day, hour, minute, second] = m
      .slice(1, 7)
      .map((part) => BigInt(part ?? "0")) as [
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
      bigint,
    ];
    const fraction = m[7] ?? "";
    if (
      fraction.length > 18 ||
      month < 1n ||
      month > 12n ||
      day < 1n ||
      day > daysIn(year, month) ||
      minute > 59n ||
      second > 59n ||
      hour > 24n ||
      (hour === 24n &&
        (minute !== 0n || second !== 0n || /[1-9]/.test(fraction)))
    )
      return undefined;
    seconds =
      daysFromCivil(year, month, day) * 86400n +
      hour * 3600n +
      minute * 60n +
      second;
    fractionScaled = BigInt(fraction.padEnd(18, "0") || "0");
    zone = m[8];
  } else if (
    datatype === DATE_TYPE ||
    datatype === `${XSD}gYearMonth` ||
    datatype === `${XSD}gYear`
  ) {
    const pattern =
      datatype === DATE_TYPE
        ? DATE
        : datatype === `${XSD}gYear`
          ? GYEAR
          : GYEAR_MONTH;
    const m = pattern.exec(lexical);
    if (m === null) return undefined;
    const parts = m.slice(1, -1).map((part) => BigInt(part ?? "1"));
    zone = m.at(-1);
    const [year = 1n, month = 1n, day = 1n] = parts;
    if (month < 1n || month > 12n || day < 1n || day > daysIn(year, month))
      return undefined;
    seconds = daysFromCivil(year, month, day) * 86400n;
    fractionScaled = 0n;
  } else return undefined;
  const offset = zoneMinutes(zone);
  if (offset === undefined) return undefined;
  return {
    at: (seconds - (offset ?? 0n) * 60n) * SCALE + fractionScaled,
    zoned: offset !== null,
  };
}

const pad = (value: bigint, width: number): string =>
  value.toString().padStart(width, "0");

/**
 * A valid xsd:dateTime's or xsd:date's start in UTC, a value with no zone read as if in UTC, written
 * YYYY-MM-DDThh:mm:ss and eighteen fractional digits; none for any other term, or a year before 1 or of
 * more than twelve digits, which the queries' engine does not read either. A year of more than four digits has a `~`
 * before it for each digit past the fourth, since a text that begins with one sorts after any digit.
 */
export function instantKey(value: string, datatype: string): string | null {
  if (datatype !== DATE_TIME_TYPE && datatype !== DATE_TYPE) return null;
  const found = moment(datatype, value);
  if (found === undefined) return null;
  const whole = floored(found.at, SCALE);
  const fraction = found.at - whole * SCALE;
  const days = floored(whole, 86400n);
  const seconds = whole - days * 86400n;
  const [year, month, day] = civilFromDays(days);
  if (year < 1n || year >= 10n ** 12n) return null;
  const digits = pad(year, 4);
  return `${"~".repeat(digits.length - 4)}${digits}-${pad(month, 2)}-${pad(day, 2)}T${pad(seconds / 3600n, 2)}:${pad((seconds / 60n) % 60n, 2)}:${pad(seconds % 60n, 2)}.${pad(fraction, 18)}`;
}

const YEAR_MONTH = /^(-?\d{4,})-(\d\d)(Z|[+-]\d\d:\d\d)?$/;
const YEAR = /^(-?\d{4,})(Z|[+-]\d\d:\d\d)?$/;

/**
 * A date as written, as a key that orders by time: its start in UTC as `instantKey` writes it, an xsd:gYear or
 * xsd:gYearMonth read as its first day; none for a value that is none of these.
 */
export function dateKey(value: string): string | null {
  const text = value.trim();
  if (text.includes("T")) return instantKey(text, DATE_TIME_TYPE);
  if (DATE.test(text)) return instantKey(text, DATE_TYPE);
  const month = YEAR_MONTH.exec(text);
  if (month !== null)
    return instantKey(`${month[1]}-${month[2]}-01${month[3] ?? ""}`, DATE_TYPE);
  const year = YEAR.exec(text);
  if (year !== null)
    return instantKey(`${year[1]}-01-01${year[2] ?? ""}`, DATE_TYPE);
  return null;
}

/**
 * Whether two times are the same time, written to the same precision, as the blood pressure pairing says (the vocabulary's
 * blood-pressure-pairs.rq): two of one datatype that SPARQL's `=` calls equal. A value with an offset and one with none are
 * never equal (the comparison is an error), and two xsd:date, xsd:gYearMonth or xsd:gYear must also read alike, as one
 * engine's `=` ignores their offset and another's does not. Two datatypes, or a term that is no time, are never the same.
 */
export function sameTime(
  first: { readonly value: string; readonly datatype: string },
  second: { readonly value: string; readonly datatype: string },
): boolean {
  if (first.datatype !== second.datatype) return false;
  const one = moment(first.datatype, first.value);
  const other = moment(second.datatype, second.value);
  return (
    one !== undefined &&
    other !== undefined &&
    one.zoned === other.zoned &&
    one.at === other.at &&
    (first.datatype === DATE_TIME_TYPE || first.value === second.value)
  );
}
