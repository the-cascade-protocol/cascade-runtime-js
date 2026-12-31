// Whether two members of a medication entry give directions that differ (the vocabulary's runtime/currency.feature, C6f),
// as queries/derivations/directions-that-differ.rq and the queries it reads say it. What is compared is how much to take
// and when: by the dosages' elements or codes where both members state them so, else by their words.

import { unitOf } from "./ucum.js";

/** One statement of a dosage or of a quantity, as the store keeps it. */
export interface Statement {
  readonly predicate: string;
  readonly object: string;
  readonly datatype: string;
}

/** The quantities of a dosage that say how much to take. */
const AMOUNTS = [
  "cascade:dosageDoseQuantity",
  "cascade:dosageDoseRangeLow",
  "cascade:dosageDoseRangeHigh",
  "cascade:dosageRateQuantity",
  "cascade:dosageRateRatioNumerator",
  "cascade:dosageRateRatioDenominator",
  "cascade:dosageRateRangeLow",
  "cascade:dosageRateRangeHigh",
];
/** The upper limits on a dose, compared only where both dosages state one. */
const LIMITS = [
  "cascade:dosageMaxDosePerPeriodNumerator",
  "cascade:dosageMaxDosePerPeriodDenominator",
  "cascade:dosageMaxDosePerAdministration",
  "cascade:dosageMaxDosePerLifetime",
];
/** The links from a dosage to the quantities compared. */
export const QUANTITIES: readonly string[] = [...AMOUNTS, ...LIMITS];

/** The elements that say when, beside which a timing code only says them again. */
const TIMINGS = [
  "cascade:dosageRepeatFrequency",
  "cascade:dosageRepeatPeriod",
  "cascade:dosageWhen",
  "cascade:dosageTimeOfDay",
  "cascade:dosageDayOfWeek",
];
const CODES = [
  "cascade:dosageTimingCode",
  "cascade:dosageTimingCodeInOtherSystem",
];
const REASONS = [
  "cascade:dosageAsNeededReasonCode",
  "cascade:dosageAsNeededReasonCodeInOtherSystem",
  "cascade:dosageAsNeededReasonText",
];
/** The elements of a timing compared as stated, each a set. */
const AS_STATED = [
  "cascade:dosageRepeatFrequencyMax",
  "cascade:dosageWhen",
  "cascade:dosageOffset",
  "cascade:dosageTimeOfDay",
  "cascade:dosageDayOfWeek",
  "cascade:dosageDuration",
  "cascade:dosageDurationMax",
  "cascade:dosageDurationUnit",
];

/** The seconds in each of FHIR's units of time, a month and a year as UCUM's. */
const SECONDS: ReadonlyMap<string, bigint> = new Map([
  ["s", 1n],
  ["min", 60n],
  ["h", 3600n],
  ["d", 86400n],
  ["wk", 604800n],
  ["mo", 2629800n],
  ["a", 31557600n],
]);

interface Quantity {
  readonly number: string | undefined;
  readonly comparators: string;
  /** Its UCUM code as units are compared (M21), or undefined when it states none. */
  readonly ucum: string | undefined;
  /** Every way it writes its unit, in lower case. */
  readonly units: readonly string[];
}

interface Dosage {
  readonly words: readonly string[];
  /** Whether it states a dose or a rate. */
  readonly amounts: boolean;
  /** Which quantities it states of `AMOUNTS`, as one text. */
  readonly stated: string;
  readonly quantities: ReadonlyMap<string, Quantity>;
  /** Whether it states an element of its timing. */
  readonly timed: boolean;
  /** Its elements, its period as a length of time and whether it is as needed, as one text; none where a period's end has no length. */
  readonly timing: string | undefined;
  readonly codes: readonly string[];
  readonly asNeeded: boolean;
  readonly sequence: number | undefined;
}

type StatedIn = "elements" | "codes" | "words";

/** The directions of one member's current version. */
export interface Directions {
  /** The same text for two members whose directions are the same however they are compared. */
  readonly key: string;
  readonly dosages: readonly (Dosage & { readonly step: number | undefined })[];
  /** Every dosage's words, each once, in order. */
  readonly words: readonly string[];
  readonly amountIn: StatedIn | undefined;
  readonly timingIn: StatedIn | undefined;
  /** Whether its dosages are steps, of more than one place in an order. */
  readonly steps: boolean;
}

/** A decimal number times a whole one, as one text for one number. */
function decimal(written: string, times = 1n): string {
  const [, sign = "", whole = "", fraction = ""] =
    /^([+-]?)(\d*)\.?(\d*)$/.exec(written.trim()) ?? [];
  if (whole === "" && fraction === "") return written;
  const digits = (BigInt(whole + fraction) * times)
    .toString()
    .padStart(fraction.length + 1, "0");
  const at = digits.length - fraction.length;
  const rest = digits.slice(at).replace(/0+$/, "");
  const number = digits.slice(0, at) + (rest === "" ? "" : `.${rest}`);
  return sign === "-" && number !== "0" ? `-${number}` : number;
}

const NUMBERS = new Set([
  "cascade:dosageRepeatFrequencyMax",
  "cascade:dosageOffset",
  "cascade:dosageDuration",
  "cascade:dosageDurationMax",
]);

function quantityOf(statements: readonly Statement[]): Quantity {
  const all = (...predicates: readonly string[]) =>
    statements
      .filter(({ predicate }) => predicates.includes(predicate))
      .map(({ object }) => object);
  const [number] = all("cascade:decimalValue");
  const [code] = all("cascade:ucumUnit");
  return {
    number: number === undefined ? undefined : decimal(number),
    comparators: JSON.stringify(all("cascade:quantityComparator").sort()),
    ucum: code === undefined ? undefined : unitOf(code),
    units: all("cascade:unitText", "cascade:ucumUnit")
      .map((unit) => unit.toLowerCase())
      .sort(),
  };
}

function dosageOf(
  statements: readonly Statement[],
  quantity: (node: string) => readonly Statement[],
): Dosage {
  const said = new Map<string, string[]>();
  for (const { predicate, object } of statements) {
    const of = said.get(predicate);
    if (of === undefined) said.set(predicate, [object]);
    else of.push(object);
  }
  const all = (predicate: string): readonly string[] =>
    said.get(predicate) ?? [];
  const some = (predicates: readonly string[]) =>
    predicates.some((each) => said.has(each));
  const text = all("cascade:dosageText");
  const words = [
    ...(text.length > 0 ? text : all("cascade:dosageTimingCodeText")),
    ...all("cascade:dosagePatientInstructionText"),
  ]
    .map((each) =>
      each
        .toLowerCase()
        .replaceAll(/\s+/g, " ")
        .replaceAll(/^ |[ .]+$/g, ""),
    )
    .filter((each) => each !== "");
  const [unit = ""] = all("cascade:dosageRepeatPeriodUnit");
  const seconds = SECONDS.get(unit);
  const [period] = all("cascade:dosageRepeatPeriod");
  const [periodMax] = all("cascade:dosageRepeatPeriodMax");
  // A period in no unit of time is no length of time, and its upper end is then the same as no other's.
  const length =
    period === undefined || seconds === undefined
      ? undefined
      : decimal(period, seconds);
  const [frequency] = all("cascade:dosageRepeatFrequency");
  const asNeeded =
    all("cascade:dosageAsNeeded").some((each) => /^(true|1)$/.test(each)) ||
    some(REASONS);
  return {
    words,
    amounts: some(AMOUNTS),
    stated: AMOUNTS.filter((each) => said.has(each)).join(" "),
    quantities: new Map(
      QUANTITIES.flatMap((link) =>
        all(link)
          .slice(0, 1)
          .map((node) => [link, quantityOf(quantity(node))] as const),
      ),
    ),
    timed: some(TIMINGS),
    timing:
      periodMax !== undefined && length === undefined
        ? undefined
        : JSON.stringify([
            AS_STATED.map((each) =>
              all(each)
                .map((one) => (NUMBERS.has(each) ? decimal(one) : one))
                .sort(),
            ),
            length ?? null,
            periodMax === undefined || seconds === undefined
              ? null
              : decimal(periodMax, seconds),
            // A period with no frequency is once in it.
            frequency === undefined
              ? length === undefined
                ? "0"
                : "1"
              : decimal(frequency),
            asNeeded,
          ]),
    // A code in a system with no IRI form is typed by the system.
    codes: statements
      .filter(({ predicate }) => CODES.includes(predicate))
      .map(({ object, datatype }) => `${object} ${datatype}`)
      .sort(),
    asNeeded,
    sequence: all("cascade:dosageSequence").map(Number)[0],
  };
}

/** What one member's dosages direct, or undefined where none states an amount, a timing or any words. */
export function directionsOf(
  /** The statements of each dosage of the member's current version. */
  nodes: readonly (readonly Statement[])[],
  /** The statements of a quantity's node. */
  quantity: (node: string) => readonly Statement[],
): Directions | undefined {
  const found = nodes
    .map((each) => dosageOf(each, quantity))
    .filter(
      ({ words, amounts, timed, codes, asNeeded }) =>
        words.length > 0 || amounts || timed || codes.length > 0 || asNeeded,
    );
  if (found.length === 0) return undefined;
  const order = [
    ...new Set(
      found.flatMap(({ sequence }) => (sequence === undefined ? [] : sequence)),
    ),
  ].sort((a, b) => a - b);
  const dosages = found.map((each) => ({
    ...each,
    step:
      each.sequence === undefined
        ? undefined
        : order.indexOf(each.sequence) + 1,
  }));
  const worded = found.some(({ words }) => words.length > 0);
  const timed = found.some((each) => each.timed);
  const words = [...new Set(found.flatMap((each) => each.words))].sort();
  return {
    key: JSON.stringify(
      dosages
        .map(({ sequence: _, quantities, ...each }) =>
          JSON.stringify([each, [...quantities]]),
        )
        .sort(),
    ),
    dosages,
    words,
    amountIn: found.every(({ amounts }) => amounts)
      ? "elements"
      : worded || found.some(({ amounts }) => amounts)
        ? "words"
        : undefined,
    timingIn: found.every((each) => each.timed)
      ? "elements"
      : !timed && found.every(({ codes }) => codes.length > 0)
        ? "codes"
        : worded ||
            timed ||
            found.some(({ asNeeded, codes }) => asNeeded || codes.length > 0)
          ? "words"
          : undefined,
    steps: order.length > 1,
  };
}

/** Whether two quantities are the same as their sources stated them (dosages-of-the-same-amount.rq). */
function sameQuantity(one: Quantity, other: Quantity): boolean {
  if (
    one.number !== undefined &&
    other.number !== undefined &&
    one.number !== other.number
  )
    return false;
  if (one.comparators !== other.comparators) return false;
  if (one.ucum !== undefined && other.ucum !== undefined)
    return one.ucum === other.ucum;
  return (
    one.units.length === 0 ||
    other.units.length === 0 ||
    one.units.some((unit) => other.units.includes(unit))
  );
}

function sameAmount(one: Dosage, other: Dosage): boolean {
  if (one.stated !== other.stated) return false;
  for (const [link, quantity] of one.quantities) {
    const its = other.quantities.get(link);
    if (its !== undefined && !sameQuantity(quantity, its)) return false;
  }
  return true;
}

/** Whether two dosages state the same timing, their steps aside (dosages-of-the-same-timing.rq). */
const sameTiming = (one: Dosage, other: Dosage): boolean =>
  one.timing !== undefined &&
  one.timing === other.timing &&
  (one.timed ||
    (one.codes.length === 0 && other.codes.length === 0) ||
    one.codes.some((code) => other.codes.includes(code)));

/** Whether two members' directions differ, by the amount or the timing, as each states them (directions-that-differ.rq). */
export function directionsDiffer(one: Directions, other: Directions): boolean {
  if (one.key === other.key) return false;
  const worded = one.words.length > 0 || other.words.length > 0;
  /** What a part that both say something of is compared by; undefined where either says nothing of it. */
  const comparedBy = (
    a: StatedIn | undefined,
    b: StatedIn | undefined,
  ): "elements" | "words" | undefined =>
    a === undefined || b === undefined
      ? undefined
      : !worded || (a === b && a !== "words")
        ? "elements"
        : "words";
  const amount = comparedBy(one.amountIn, other.amountIn);
  const timing = comparedBy(one.timingIn, other.timingIn);
  if (
    (amount === "words" || timing === "words") &&
    (one.words.length !== other.words.length ||
      one.words.some((each, at) => each !== other.words[at]))
  )
    return true;
  if (amount !== "elements" && timing !== "elements") return false;
  const steps = one.steps && other.steps;
  const unmatched = (a: Directions, b: Directions): boolean =>
    a.dosages.some(
      (dosage) =>
        !b.dosages.some(
          (like) =>
            (amount !== "elements" || sameAmount(dosage, like)) &&
            (timing !== "elements" ||
              (sameTiming(dosage, like) &&
                (!steps || dosage.step === like.step))),
        ),
    );
  return unmatched(one, other) || unmatched(other, one);
}

/** Those of the members whose directions differ from another's, by the name each is given under. */
export function thoseThatDiffer(
  members: ReadonlyMap<string, Directions>,
): ReadonlySet<string> {
  // Members that say the same are one: an entry of many refills has few directions to compare.
  const alike = new Map<string, { of: Directions; names: string[] }>();
  for (const [name, of] of members) {
    const found = alike.get(of.key);
    if (found === undefined) alike.set(of.key, { of, names: [name] });
    else found.names.push(name);
  }
  const each = [...alike.values()];
  const differing = new Set<string>();
  for (const [at, one] of each.entries())
    for (const other of each.slice(at + 1))
      if (directionsDiffer(one.of, other.of))
        for (const name of [...one.names, ...other.names]) differing.add(name);
  return differing;
}
