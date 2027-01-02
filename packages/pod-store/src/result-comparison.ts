import { unitOf } from "./ucum.js";

// How two results' values are compared (the vocabulary's runtime/matcher.feature, M21): by the matcher's rules R6, R16 and
// R17, and by an entry's row, which says when its records give different values (runtime/currency.feature, C6i).

/** One value a version states, as the store keeps it. */
export interface Said {
  readonly object: string;
  readonly datatype: string;
}

export const one = (
  said: Map<string, Said[]>,
  property: string,
): Said | undefined => said.get(property)?.[0];

/** A date two records compare as one event: a day, or a time written to the second (not padded). */
export function exactDate(said: Map<string, Said[]>): Said | undefined {
  const date =
    one(said, "cascade:vaccinationOccurrenceTime") ??
    one(said, "cascade:plannedTime");
  if (
    date === undefined ||
    !["xsd:date", "xsd:dateTime"].includes(date.datatype)
  )
    return undefined;
  return said.has("cascade:paddedDateTime") ? undefined : date;
}

/** One place of a result's value: its number, its comparator and its unit as UCUM compares units. */
interface Place {
  readonly number: number;
  readonly comparator: string;
  readonly unit: string;
}

/** A lab result's value as the comparisons read it: its kind, the two places a number may be in, and its codes. */
interface Value {
  readonly kind: string;
  readonly first: Place | undefined;
  readonly second: Place | undefined;
  readonly codes: readonly string[];
}

function place(
  said: (subject: string) => Map<string, Said[]>,
  version: Map<string, Said[]>,
  properties: readonly string[],
): Place | undefined {
  for (const property of properties) {
    const node = one(version, property);
    if (node === undefined) continue;
    const quantity = said(node.object);
    const number = one(quantity, "cascade:decimalValue");
    if (number === undefined) continue;
    return {
      number: Number(number.object),
      comparator: one(quantity, "cascade:quantityComparator")?.object ?? "",
      unit: unitOf(
        one(quantity, "cascade:ucumUnit")?.object ??
          one(quantity, "cascade:unitText")?.object ??
          "",
      ),
    };
  }
  return undefined;
}

export function valueOf(
  said: (subject: string) => Map<string, Said[]>,
  version: string,
): Value | undefined {
  const own = said(version);
  const kind = one(own, "cascade:resultValueKind")?.object;
  if (kind === undefined || kind === "cascade:TextResultValue")
    return undefined;
  return {
    kind,
    first: place(said, own, [
      "cascade:resultQuantity",
      "cascade:resultRatioNumerator",
      "cascade:resultValueRangeLow",
    ]),
    second: place(said, own, [
      "cascade:resultRatioDenominator",
      "cascade:resultValueRangeHigh",
    ]),
    codes: (own.get("cascade:resultValueCode") ?? []).map(
      ({ object }) => object,
    ),
  };
}

const samePlace = (a: Place | undefined, b: Place | undefined): boolean =>
  a === undefined || b === undefined
    ? a === b
    : a.number === b.number &&
      a.unit === b.unit &&
      a.comparator === b.comparator;

/** The value kinds a number, a code or a text is compared by. */
const COMPARED_KINDS = [
  "cascade:QuantityResultValue",
  "cascade:RatioResultValue",
  "cascade:RangeResultValue",
  "cascade:CodedResultValue",
  "cascade:TextResultValue",
];

/** The properties that state the value of each kind two values of it alone are compared by. */
const OWN_VALUES: Readonly<Record<string, readonly string[]>> = {
  "cascade:BooleanResultValue": ["cascade:resultValueBoolean"],
  "cascade:DateTimeResultValue": ["cascade:resultValueDateTime"],
  "cascade:TimeResultValue": ["cascade:resultValueTimeOfDay"],
  "cascade:PeriodResultValue": [
    "cascade:resultValuePeriodStart",
    "cascade:resultValuePeriodEnd",
  ],
};

/** A time to the second as the instant it is, one with no zone apart from any that has one. */
export function instantOf(written: string): string {
  const zoned = /(Z|[+-]\d\d:\d\d)$/.test(written);
  const moment = Date.parse(zoned ? written : `${written}Z`);
  return Number.isNaN(moment)
    ? `written ${written}`
    : `${zoned ? "" : "local "}${moment}`;
}

/** Two stated values that differ: of one precision by the instant or as written; of two, when neither begins the other. */
function statedDiffer(a: Said | undefined, b: Said | undefined): boolean {
  if (a === undefined || b === undefined) return a !== b;
  if (a.datatype !== b.datatype)
    return !a.object.startsWith(b.object) && !b.object.startsWith(a.object);
  return a.datatype === "xsd:dateTime"
    ? instantOf(a.object) !== instantOf(b.object)
    : a.object !== b.object;
}

/** One value of one kind in one unit: a shared code for a coded value, else every place alike and one holding a number. */
export function sameValue(a: Value | undefined, b: Value | undefined): boolean {
  if (a === undefined || b === undefined || a.kind !== b.kind) return false;
  if (a.kind === "cascade:CodedResultValue")
    return a.codes.some((code) => b.codes.includes(code));
  return (
    (a.first !== undefined || a.second !== undefined) &&
    samePlace(a.first, b.first) &&
    samePlace(a.second, b.second)
  );
}

/** The stem of a code's IRI, its code system. */
const stem = (code: string): string =>
  code.slice(0, Math.max(code.lastIndexOf("/"), code.lastIndexOf("#")) + 1);

/** Two values of one kind other than text and coded, a number in one place of both, in units that differ (R17). */
export function unitsDiffer(
  a: Value | undefined,
  b: Value | undefined,
): boolean {
  if (a === undefined || b === undefined || a.kind !== b.kind) return false;
  if (a.kind === "cascade:CodedResultValue") return false;
  return (["first", "second"] as const).some((at) => {
    const [mine, theirs] = [a[at], b[at]];
    return (
      mine !== undefined && theirs !== undefined && mine.unit !== theirs.unit
    );
  });
}

/**
 * Two values that differ (R16): of two kinds, text included; of one kind other than text in one unit, a number, a
 * comparator, a part or a bound apart; or coded, sharing no code, two of their codes of one code system. Two booleans,
 * date-times, times or periods are compared with one another alone, and a series of samples with nothing.
 */
export function valuesDiffer(
  said: (subject: string) => Map<string, Said[]>,
  version: string,
  otherVersion: string,
): boolean {
  const kinds = [version, otherVersion].map(
    (each) => one(said(each), "cascade:resultValueKind")?.object,
  );
  if (kinds[0] === undefined || kinds[1] === undefined) return false;
  const own = OWN_VALUES[kinds[0]];
  if (own !== undefined && kinds[0] === kinds[1])
    return own.some((property) =>
      statedDiffer(
        one(said(version), property),
        one(said(otherVersion), property),
      ),
    );
  if (kinds.some((kind) => !COMPARED_KINDS.includes(kind ?? ""))) return false;
  if (kinds[0] !== kinds[1]) return true;
  if (kinds[0] === "cascade:TextResultValue") return false;
  const [a, b] = [valueOf(said, version), valueOf(said, otherVersion)];
  if (a === undefined || b === undefined) return false;
  if (a.kind === "cascade:CodedResultValue")
    return (
      !a.codes.some((code) => b.codes.includes(code)) &&
      a.codes.some((code) =>
        b.codes.some((other) => stem(other) === stem(code)),
      )
    );
  if (unitsDiffer(a, b)) return false;
  return !(samePlace(a.first, b.first) && samePlace(a.second, b.second));
}

/** Words as two texts, or a flag's words and a code's name, are compared by a row: letter case and spaces aside. */
export const plain = (words: string): string =>
  words
    .replace(/[ \t\n\r]+/g, " ")
    .replace(/^ | $/g, "")
    .toLowerCase();

/** How far two results' values are apart: one value, not compared by any rule, a number in two units, or two values. */
export const ONE_VALUE = 0;
export const NOT_COMPARED = 1;
export const TWO_UNITS = 2;
export const TWO_VALUES = 3;

/** How far apart two versions, or two components, are (results-beside-the-one-shown.rq's ?distance). */
export function distance(
  said: (subject: string) => Map<string, Said[]>,
  mine: string,
  other: string,
): number {
  const [kind, otherKind] = [mine, other].map(
    (each) => one(said(each), "cascade:resultValueKind")?.object,
  );
  if (kind === otherKind && kind === "cascade:TextResultValue") {
    const words = (of: string) =>
      (said(of).get("cascade:resultValueText") ?? []).map(({ object }) =>
        plain(object),
      );
    const theirs = words(other);
    return words(mine).some((each) => theirs.includes(each))
      ? ONE_VALUE
      : NOT_COMPARED;
  }
  const [a, b] = [valueOf(said, mine), valueOf(said, other)];
  const numbers = (value: Value | undefined) =>
    value?.first !== undefined || value?.second !== undefined;
  if (kind === otherKind && OWN_VALUES[kind ?? ""] === undefined) {
    if (sameValue(a, b)) return ONE_VALUE;
    if (kind !== "cascade:CodedResultValue" && !(numbers(a) && numbers(b)))
      return NOT_COMPARED;
    if (unitsDiffer(a, b)) return TWO_UNITS;
  }
  if (valuesDiffer(said, mine, other)) return TWO_VALUES;
  return kind === otherKind && OWN_VALUES[kind ?? ""] !== undefined
    ? ONE_VALUE
    : NOT_COMPARED;
}

/** The parts of a version that state a value: itself, and its components. */
export const valuedParts = (
  said: (subject: string) => Map<string, Said[]>,
  version: string,
): string[] =>
  [
    version,
    ...(said(version).get("cascade:component") ?? []).map(
      ({ object }) => object,
    ),
  ].filter((part) => said(part).has("cascade:resultValueKind"));

/** The codes of a component, each with the system of one that is no IRI. */
export const partCodes = (
  said: (subject: string) => Map<string, Said[]>,
  part: string,
): readonly string[] =>
  ["cascade:testCode", "cascade:testCodeInOtherSystem"].flatMap((property) =>
    (said(part).get(property) ?? []).map(
      ({ object, datatype }) => `${datatype} ${object}`,
    ),
  );

/**
 * How far the values of two versions are apart (results-beside-the-one-shown.rq's ?apart): the most any part of either is
 * from the nearest the other states of it, a component being compared with those of its code, and one the other states none
 * of with nothing.
 */
export function valuesApart(
  said: (subject: string) => Map<string, Said[]>,
  version: string,
  other: string,
): number {
  const codes = (part: string) => partCodes(said, part);
  const farthest = (from: string, to: string): number => {
    const theirs = valuedParts(said, to);
    return Math.max(
      ONE_VALUE,
      ...valuedParts(said, from).map((part) => {
        const like = theirs.filter((each) =>
          part === from
            ? each === to
            : each !== to &&
              codes(each).some((code) => codes(part).includes(code)),
        );
        return like.length === 0
          ? NOT_COMPARED
          : Math.min(...like.map((each) => distance(said, part, each)));
      }),
    );
  };
  return Math.max(farthest(version, other), farthest(other, version));
}
