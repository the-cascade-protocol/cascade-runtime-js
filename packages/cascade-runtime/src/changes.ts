import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { StoreCalls } from "@cascade-runtime/pod-store";
import { checkInput, type InputSchema } from "./check.js";
import { acceptOptions } from "./options.js";
import type { FlaggedComponent } from "./reads.js";
import { type Row, text } from "./row-text.js";

/** Fewer results than this on either side of a medication's day is never a change. */
const MINIMUM_RESULTS = 3;
/** The least score at which a pair with enough results is a change. */
const MINIMUM_SCORE = 1;
/** How many lab changes `findChanges` gives unless asked for more. */
const DEFAULT_LIMIT = 5;
/** How many critical results a finding's compact form names, the latest of them. */
const CRITICAL_NAMED = 10;
/** HL7's "Critical abnormal" and the codes under it, "Critical high" and "Critical low". */
const CRITICAL_FLAGS = ["AA", "HH", "LL"].map(
  (code) =>
    `https://ns.cascadeprotocol.org/codes/observationinterpretation/${code}`,
);

/**
 * What the rows of some results say beside their values (the vocabulary's C6i), each once: the flags, the words their
 * sources gave for one, and what the records of a result disagree on. Each is left out when no row says any.
 */
interface ResultMarks {
  flags?: readonly string[];
  flagWords?: readonly string[];
  disagreements?: readonly string[];
}

/** What the results on one side of a medication's day came to; the first and last are days. */
interface LabChangeSide extends ResultMarks {
  count: number;
  mean: number;
  min: number;
  max: number;
  first: string;
  last: string;
}

/** A result that its source flagged critical (HL7's `AA`, `HH` or `LL`), or a part of it, or another record of it. */
export interface CriticalResult {
  /** Its day, or the month or year where its source gives no more; left out when it gives none. */
  date?: string;
  entry?: string;
  /** Its value, unit and flag, when the flag is of the whole. */
  value?: string;
  unit?: string;
  flag?: string | readonly string[];
  /** Its parts that are flagged critical, each with its own value. */
  flaggedComponents?: readonly FlaggedComponent[];
  /** `critical-value-not-shown`: the critical value is another record's, and not the one the entry shows. */
  disagreements?: readonly string[];
}

export interface CriticalResults {
  /** How many there are; the compact form names the latest ten. */
  count: number;
  /** Those with no full day first, then by day. */
  results: readonly CriticalResult[];
  /** How many more findings of this test have critical results, each among these, that `limit` left out. */
  findingsLeftOut?: number;
}

export interface LabChange {
  /** Short and stable for the same pod: `start:<RxNorm>:<LOINC>` or `stop:<RxNorm>:<LOINC>`. */
  key: string;
  kind: "after start" | "after stop";
  medication: {
    name: string;
    code?: string;
    notation?: string;
    date: string;
    /** Which of the medication's dates `date` is: a prescription with no start of use is placed on the day it was written. */
    dateIs: DateIs;
    entry: string;
  };
  /** `code` is empty for a critical result whose source gave no LOINC or SNOMED CT code. */
  test: { code: string; notation?: string; name?: string };
  unit: string;
  /** `no clear change`: the averages moved less than the results vary (a `score` under 1), and one is `critical`. */
  direction: "up" | "down" | "no clear change" | "not enough results";
  before: LabChangeSide;
  after: LabChangeSide;
  /**
   * What was left out of both sides: a value that is not a number, a number in another unit, a result with no full
   * day (a missing or partial date), and, of a test with no code, its critical results, which no series holds.
   */
  left: {
    unparsed: number;
    otherUnit: number;
    undated: number;
    noTestCode?: number;
  } & ResultMarks;
  /**
   * The results flagged critical after the medication's day, wherever they are counted, and those whose source gives no
   * day that says whether they are after it; left out when there is none.
   */
  critical?: CriticalResults;
  /** 0 when there are not enough results. */
  score: number;
  /** The pod's lab result rows, as the store gave them. */
  rows: { before: Row[]; after: Row[]; left: Row[] };
}

/** The medication date a lab change is placed on. */
export type DateIs = "start of use" | "prescription written" | "end of use";

export type CompactLabChange = Omit<LabChange, "rows" | "medication"> & {
  medication: Omit<LabChange["medication"], "entry">;
};

function acceptChangeOptions(call: string, options: ChangeOptions): void {
  acceptOptions(call, options, {
    medication: true,
    test: true,
    limit: true,
  });
}

interface ChangeOptions {
  /** One medication, by RxNorm code (bare or IRI) or name. */
  medication?: string;
  /** One test, by LOINC code (bare or IRI). */
  test?: string;
  limit?: number;
}

/** What the changes need of a pod: its store's medication and lab result entries. */
export interface ChangesPod {
  readonly store: Pick<StoreCalls, "labResults" | "medicationHistory">;
}

/** The pod's lab result rows, from its store. */
function labsOf(pod: ChangesPod): Row[] {
  return [...pod.store.labResults()] as unknown as Row[];
}

/** The pod's medication rows, from its store. */
function medicationsOf(pod: ChangesPod): Row[] {
  return [...pod.store.medicationHistory()] as unknown as Row[];
}

const DAY = /^\d{4}-\d{2}-\d{2}/;
/** A date with no day: a year, or a year and a month. */
const PARTIAL = /^\d{4}(-\d{2})?$/;
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

function dayOf(time: string | undefined): string | undefined {
  return time !== undefined && DAY.test(time) ? time.slice(0, 10) : undefined;
}

/** The bare code of an IRI an adapter built from it: its last `/` or `#` segment, URI-decoded. */
function notationOf(iri: string | undefined): string | undefined {
  if (iri === undefined || iri === "") return undefined;
  const last = iri.split(/[/#]/).pop() ?? "";
  if (last === "") return undefined;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function byDay(a: { day: string }, b: { day: string }) {
  return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
}

interface Result {
  day: string;
  row: Row;
  value: number | undefined;
  unit: string;
}

/** A critical result, its row, and when it was taken, as far as its source says. */
interface Critical {
  taken: string | undefined;
  row: Row;
  said: CriticalResult;
}

/** What the rows hold of one test. */
interface Tested {
  /** Empty for a test that no source gave a code for, of which only the critical results are kept. */
  code: string;
  name?: string;
  /** Its dated results, oldest first. */
  series: Result[];
  /** The rows with no full day, which no series can place. */
  undated: Row[];
  critical: Critical[];
}

interface Event {
  kind: LabChange["kind"];
  day: string;
  dateIs: DateIs;
  row: Row;
}

function marksOf(rows: readonly Row[]): ResultMarks {
  const each = (column: string): string[] =>
    [...new Set(rows.flatMap((row) => row[column] ?? []))].sort();
  const [flags, flagWords, disagreements] = [
    each("flag"),
    each("flagWords"),
    each("disagreements"),
  ];
  return {
    ...(flags.length === 0 ? {} : { flags }),
    ...(flagWords.length === 0 ? {} : { flagWords }),
    ...(disagreements.length === 0 ? {} : { disagreements }),
  };
}

function sideOf(results: readonly Result[]): LabChangeSide {
  if (results.length === 0)
    return { count: 0, mean: 0, min: 0, max: 0, first: "", last: "" };
  const values = results.map(({ value }) => value!);
  return {
    count: values.length,
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    first: results[0]!.day,
    last: results[results.length - 1]!.day,
    ...marksOf(results.map(({ row }) => row)),
  };
}

function squares(results: readonly Result[], mean: number) {
  return results.reduce((sum, { value }) => sum + (value! - mean) ** 2, 0);
}

/**
 * The difference of the means over the pooled sample standard deviation, floored at 1% of the before mean's
 * magnitude so constant values do not divide by zero.
 */
function scoreOf(before: readonly Result[], after: readonly Result[]) {
  const a = sideOf(before);
  const b = sideOf(after);
  const pooled = Math.sqrt(
    (squares(before, a.mean) + squares(after, b.mean)) /
      (a.count + b.count - 2),
  );
  const spread = Math.max(pooled, Math.abs(a.mean) * 0.01, Number.EPSILON);
  return Math.abs(b.mean - a.mean) / spread;
}

function named(row: Row, wanted: string): boolean {
  const code = text(row.code);
  return (
    code === wanted ||
    notationOf(code) === wanted ||
    (text(row.medication) ?? "").toLowerCase() === wanted.toLowerCase()
  );
}

/** A row's flagged parts (`LabResult` of the store), which `Row` has no type for. */
const partsOf = (row: Row): readonly FlaggedComponent[] =>
  (row as { readonly flaggedComponents?: readonly FlaggedComponent[] })
    .flaggedComponents ?? [];

const isCritical = (flag: string | readonly string[] | undefined): boolean =>
  flag !== undefined &&
  [flag].flat().some((code) => CRITICAL_FLAGS.includes(code));

/** What of `row` its source flagged critical; nothing of a row with no such flag, nor of a result withdrawn as an error. */
function criticalOf(row: Row): Critical | undefined {
  const whole = isCritical(row.flag);
  const parts = partsOf(row).filter(({ flag }) => isCritical(flag));
  const notShown = row.disagreements?.includes("critical-value-not-shown");
  if (!whole && parts.length === 0 && !notShown) return undefined;
  if (row.status === "entered-in-error") return undefined;
  const given = text(row.taken);
  const taken = dayOf(given) ?? (PARTIAL.test(given ?? "") ? given : undefined);
  const entry = text(row.entry);
  const value = text(row.value);
  const unit = text(row.unit);
  return {
    taken,
    row,
    said: {
      ...(taken === undefined ? {} : { date: taken }),
      ...(entry === undefined ? {} : { entry }),
      ...(whole && {
        ...(value === undefined ? {} : { value }),
        ...(unit === undefined ? {} : { unit }),
        flag: row.flag!,
      }),
      ...(parts.length === 0 ? {} : { flaggedComponents: parts }),
      ...(notShown && { disagreements: ["critical-value-not-shown"] }),
    },
  };
}

/** Whether a result is after `day`, or its source gives too little of its date to say that it is not. */
const mayBeAfter = (taken: string | undefined, day: string): boolean =>
  taken === undefined ||
  (taken.length < day.length
    ? taken >= day.slice(0, taken.length)
    : taken > day);

/** Each test the rows hold, by its code; and by its name each with no code that has a critical result. */
function testsOf(rows: readonly Row[]): Map<string, Tested> {
  const tests = new Map<string, Tested>();
  for (const row of rows) {
    const code = text(row.code);
    const critical = criticalOf(row);
    if (code === undefined && critical === undefined) continue;
    const name = text(row.test);
    const key = code ?? ` ${name ?? ""}`;
    let test = tests.get(key);
    if (test === undefined)
      tests.set(
        key,
        (test = { code: code ?? "", series: [], undated: [], critical: [] }),
      );
    if (critical !== undefined) test.critical.push(critical);
    if (code === undefined) {
      if (name) test.name = name;
      continue;
    }
    const day = dayOf(text(row.taken));
    if (day === undefined) {
      test.undated.push(row);
      continue;
    }
    const written = text(row.value);
    const value =
      written !== undefined && DECIMAL.test(written.trim())
        ? Number(written)
        : undefined;
    test.series.push({ day, row, value, unit: text(row.unit) ?? "" });
  }
  for (const test of tests.values()) {
    test.series.sort(byDay);
    test.critical.sort((a, b) =>
      byDay({ day: a.taken ?? "" }, { day: b.taken ?? "" }),
    );
    const name =
      text(test.series.find(({ row }) => text(row.test))?.row.test) ??
      text(test.undated.find((row) => text(row.test))?.test);
    if (name) test.name = name;
  }
  return tests;
}

function unitOf(numeric: readonly Result[]): string {
  const counts = new Map<string, number>();
  for (const { unit } of numeric) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  let chosen = "";
  let most = 0;
  for (const [unit, count] of counts)
    if (count > most) {
      chosen = unit;
      most = count;
    }
  return chosen;
}

function pair(event: Event, test: Tested): LabChange | undefined {
  const { series, undated } = test;
  const critical = test.critical.filter(({ taken }) =>
    mayBeAfter(taken, event.day),
  );
  const before = series.filter(({ day }) => day <= event.day);
  const after = series.filter(({ day }) => day > event.day);
  if (critical.length === 0 && (before.length === 0 || after.length === 0))
    return undefined;
  const numeric = [...before, ...after].filter(
    ({ value }) => value !== undefined,
  );
  if (critical.length === 0 && numeric.length === 0) return undefined;
  const unit = unitOf(numeric);
  const same = (result: Result) =>
    result.value !== undefined && result.unit === unit;
  const kept = { before: before.filter(same), after: after.filter(same) };
  const unparsed = [...before, ...after].filter(
    ({ value }) => value === undefined,
  );
  const otherUnit = numeric.filter(({ unit: other }) => other !== unit);
  const first = kept.before;
  const second = kept.after;
  const enough =
    first.length >= MINIMUM_RESULTS && second.length >= MINIMUM_RESULTS;
  const score = enough ? scoreOf(first, second) : 0;
  const sideBefore = sideOf(first);
  const sideAfter = sideOf(second);
  const direction: LabChange["direction"] = !enough
    ? "not enough results"
    : score < MINIMUM_SCORE
      ? "no clear change"
      : sideAfter.mean > sideBefore.mean
        ? "up"
        : "down";
  const notation = notationOf(text(event.row.code));
  const testNotation = notationOf(test.code);
  const name = text(event.row.medication) ?? "";
  const label = notation ?? name;
  const noTestCode = test.code === "" ? critical.map(({ row }) => row) : [];
  const leftOut = [
    ...[...unparsed, ...otherUnit].sort(byDay).map(({ row }) => row),
    ...undated,
    ...noTestCode,
  ];
  return {
    key: `${event.kind === "after start" ? "start" : "stop"}:${label}:${testNotation ?? (test.code || (test.name ?? ""))}`,
    kind: event.kind,
    medication: {
      name,
      ...(text(event.row.code) ? { code: text(event.row.code) } : {}),
      ...(notation ? { notation } : {}),
      date: event.day,
      dateIs: event.dateIs,
      entry: text(event.row.entry) ?? "",
    },
    test: {
      code: test.code,
      ...(testNotation ? { notation: testNotation } : {}),
      ...(test.name ? { name: test.name } : {}),
    },
    unit,
    direction,
    before: sideBefore,
    after: sideAfter,
    left: {
      unparsed: unparsed.length,
      otherUnit: otherUnit.length,
      undated: undated.length,
      ...(noTestCode.length === 0 ? {} : { noTestCode: noTestCode.length }),
      ...marksOf(leftOut),
    },
    ...(critical.length === 0
      ? {}
      : {
          critical: {
            count: critical.length,
            results: critical.map(({ said }) => said),
          },
        }),
    score,
    rows: {
      before: first.map(({ row }) => row),
      after: second.map(({ row }) => row),
      left: leftOut,
    },
  };
}

/** A medication's place in time: its start of use, else the day its prescription was written, and which it is. */
function placeOf(row: Row): { day: string; dateIs: DateIs } | undefined {
  const started = dayOf(text(row.started));
  if (started) return { day: started, dateIs: "start of use" };
  const written = dayOf(text(row.written));
  return written ? { day: written, dateIs: "prescription written" } : undefined;
}

/**
 * A drug's entries as one therapy, keyed as a lab change's key is: the earliest start and the latest end, so yearly
 * renewals of one drug are one start, not as many as there are renewals. The first entry with the earliest start
 * stands for it.
 */
function therapies(medications: readonly Row[]) {
  const byDrug = new Map<
    string,
    { row: Row; started?: { day: string; dateIs: DateIs }; ended?: string }
  >();
  for (const row of medications) {
    const label = notationOf(text(row.code)) ?? text(row.medication) ?? "";
    const started = placeOf(row);
    const ended = dayOf(text(row.ended));
    const kept = byDrug.get(label);
    if (kept === undefined) {
      byDrug.set(label, {
        row,
        ...(started ? { started } : {}),
        ...(ended ? { ended } : {}),
      });
      continue;
    }
    if (
      started &&
      (kept.started === undefined || started.day < kept.started.day)
    ) {
      kept.started = started;
      kept.row = row;
    }
    if (ended && (kept.ended === undefined || ended > kept.ended))
      kept.ended = ended;
  }
  return [...byDrug.values()];
}

/**
 * The first `limit` of `found`, and of each test whose critical results they do not all name the one that names the most:
 * of two days the later one's are among the earlier one's, so none goes unsaid. What is left out is counted on it.
 */
function cutAt(limit: number, found: readonly LabChange[]): LabChange[] {
  if (found.length <= limit) return [...found];
  const kept = new Set(found.slice(0, limit));
  const byTest = new Map<string, LabChange[]>();
  for (const change of found) {
    if (change.critical === undefined) continue;
    const key = `${change.test.code} ${change.test.code === "" ? (change.test.name ?? "") : ""}`;
    const group = byTest.get(key);
    if (group === undefined) byTest.set(key, [change]);
    else group.push(change);
  }
  const counted = new Map<LabChange, LabChange>();
  for (const group of byTest.values()) {
    const most = Math.max(...group.map(({ critical }) => critical!.count));
    const widest = (each: LabChange) => each.critical!.count === most;
    const teller =
      group.find((each) => kept.has(each) && widest(each)) ??
      group.find(widest)!;
    kept.add(teller);
    const findingsLeftOut = group.filter((each) => !kept.has(each)).length;
    if (findingsLeftOut > 0)
      counted.set(teller, {
        ...teller,
        critical: { ...teller.critical!, findingsLeftOut },
      });
  }
  return found
    .filter((each) => kept.has(each))
    .map((each) => counted.get(each) ?? each);
}

/**
 * What changed in the results after each medication started or stopped, from the store's `medicationHistory`
 * and `labResults` rows: every medication's day against every test with results on both sides of it. A result on
 * the day is before it. Changes come first, by score; then pairs with too few results; at most `options.limit`.
 *
 * A result its source flagged critical after the day is always among them (`critical`), whatever the averages are and
 * whether or not there is anything to compare it with. `limit` never cuts it: a pair past the limit is given too when
 * none before it names the critical results of its test.
 *
 * @throws Refusal when `options` names a medication or a test the rows do not hold.
 */
export function changesIn(
  medications: readonly Row[],
  labs: readonly Row[],
  options: ChangeOptions = {},
): LabChange[] {
  acceptChangeOptions("changesIn", options);
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (!(limit >= 1))
    throw new Refusal(`limit must be at least 1, not ${String(limit)}`);
  let chosen = medications;
  if (options.medication !== undefined) {
    const wanted = options.medication;
    chosen = medications.filter((row) => named(row, wanted));
    if (chosen.length === 0)
      throw new Refusal(`no medication ${wanted} in the pod`);
  }
  let tests = [...testsOf(labs).values()].filter(
    ({ series, critical }) => series.length > 0 || critical.length > 0,
  );
  if (options.test !== undefined) {
    const wanted = options.test;
    tests = tests.filter(({ code, name }) =>
      code === ""
        ? name?.toLowerCase() === wanted.toLowerCase()
        : code === wanted || notationOf(code) === wanted,
    );
    if (tests.length === 0) throw new Refusal(`no test ${wanted} in the pod`);
  }
  const found = new Map<string, LabChange>();
  for (const { row, started, ended } of therapies(chosen)) {
    const events: Event[] = [];
    if (started) events.push({ kind: "after start", ...started, row });
    if (ended)
      events.push({
        kind: "after stop",
        day: ended,
        dateIs: "end of use",
        row,
      });
    for (const event of events)
      for (const test of tests) {
        const change = pair(event, test);
        if (change !== undefined) found.set(change.key, change);
      }
  }
  const all = [...found.values()];
  const changes = all
    .filter(
      ({ direction, critical }) =>
        direction !== "not enough results" &&
        (direction !== "no clear change" || critical !== undefined),
    )
    .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
  const thin = all
    .filter(({ direction }) => direction === "not enough results")
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return cutAt(limit, [...changes, ...thin]);
}

/** The lab changes of a pod: `changesIn` over its store's medication and lab result entries. */
export async function findChanges(
  pod: ChangesPod,
  options: ChangeOptions = {},
): Promise<LabChange[]> {
  acceptChangeOptions("findChanges", options);
  return changesIn(medicationsOf(pod), labsOf(pod), options);
}

/**
 * A lab change without its rows and its medication's entry, its critical results the latest ten: tens of tokens, reached
 * again by its `key`.
 */
export function compact(change: LabChange): CompactLabChange {
  const {
    key,
    kind,
    medication,
    test,
    unit,
    direction,
    before,
    after,
    left,
    critical,
    score,
  } = change;
  const { name, code, notation, date, dateIs } = medication;
  return {
    key,
    kind,
    medication: {
      name,
      ...(code ? { code } : {}),
      ...(notation ? { notation } : {}),
      date,
      dateIs,
    },
    test,
    unit,
    direction,
    before,
    after,
    left,
    ...(critical === undefined
      ? {}
      : {
          critical: {
            ...critical,
            results: critical.results.slice(-CRITICAL_NAMED),
          },
        }),
    score,
  };
}

export interface LabSeries {
  test: { code: string; notation?: string; name?: string };
  /**
   * Each result, with the entry it is the pod's result in, and what that entry's row says beside the value: its flag, the
   * words its source gave for one, its flagged parts, and what its records disagree on.
   */
  results: {
    date: string;
    value: number;
    unit: string;
    entry?: string;
    flag?: string | readonly string[];
    flagWords?: readonly string[];
    flaggedComponents?: readonly FlaggedComponent[];
    disagreements?: readonly string[];
  }[];
  /** What no point is drawn for: each flagged part of it, as a blood pressure's systolic, with its result's day and entry. */
  left: {
    unparsed: number;
    undated: number;
    flaggedComponents?: readonly (FlaggedComponent & {
      readonly date?: string;
      readonly entry?: string;
    })[];
  } & ResultMarks;
}

/**
 * One test's results as day, number and unit, oldest first.
 *
 * @throws Refusal when the rows hold no such test.
 */
export function labSeriesIn(labs: readonly Row[], test: string): LabSeries {
  const found = [...testsOf(labs).values()].find(
    ({ code }) => code !== "" && (code === test || notationOf(code) === test),
  );
  if (found === undefined) throw new Refusal(`no test ${test} in the pod`);
  const { code, name, series: all, undated } = found;
  const unparsed = all.filter(({ value }) => value === undefined);
  const leftOut = [...unparsed.map(({ row }) => row), ...undated];
  const parts = leftOut.flatMap((row) => {
    const date = dayOf(text(row.taken)) ?? text(row.taken);
    const entry = text(row.entry);
    return partsOf(row).map((part) => ({
      ...(date === undefined ? {} : { date }),
      ...(entry === undefined ? {} : { entry }),
      ...part,
    }));
  });
  const notation = notationOf(code);
  return {
    test: {
      code,
      ...(notation ? { notation } : {}),
      ...(name ? { name } : {}),
    },
    results: all
      .filter(({ value }) => value !== undefined)
      .map(({ day, value, unit, row }) => ({
        date: day,
        value: value!,
        unit,
        ...(text(row.entry) ? { entry: text(row.entry) } : {}),
        ...(row.flag === undefined ? {} : { flag: row.flag }),
        ...(Array.isArray(row.flagWords) ? { flagWords: row.flagWords } : {}),
        ...(partsOf(row).length === 0
          ? {}
          : { flaggedComponents: partsOf(row) }),
        ...(Array.isArray(row.disagreements)
          ? { disagreements: row.disagreements }
          : {}),
      })),
    left: {
      unparsed: unparsed.length,
      undated: undated.length,
      ...marksOf(leftOut),
      ...(parts.length === 0 ? {} : { flaggedComponents: parts }),
    },
  };
}

async function labSeries(pod: ChangesPod, test: string): Promise<LabSeries> {
  return labSeriesIn(labsOf(pod), test);
}

export interface TimelineEntry {
  name: string;
  code?: string;
  notation?: string;
  status?: string;
  /** What its records disagree on or leave open, to show beside `status` (the vocabulary's C6h); left out when there is nothing. */
  disagreements?: readonly string[];
  /** The day its use started, as a source stated it. */
  started?: string;
  /** The day its prescription was written. */
  written?: string;
  ended?: string;
  /** The entry the pod shows it in. */
  entry?: string;
}

/** Each medication with its start, the day its prescription was written and its end, by start, else by that day. */
export function timelineIn(medications: readonly Row[]): TimelineEntry[] {
  const timed = medications.map((row): TimelineEntry => {
    const notation = notationOf(text(row.code));
    return {
      name: text(row.medication) ?? "",
      ...(text(row.code) ? { code: text(row.code) } : {}),
      ...(notation ? { notation } : {}),
      ...(text(row.status) ? { status: text(row.status) } : {}),
      ...(Array.isArray(row.disagreements) && row.disagreements.length > 0
        ? { disagreements: row.disagreements.map(String) }
        : {}),
      ...(dayOf(text(row.started))
        ? { started: dayOf(text(row.started)) }
        : {}),
      ...(dayOf(text(row.written))
        ? { written: dayOf(text(row.written)) }
        : {}),
      ...(dayOf(text(row.ended)) ? { ended: dayOf(text(row.ended)) } : {}),
      ...(text(row.entry) ? { entry: text(row.entry) } : {}),
    };
  });
  const place = (entry: TimelineEntry): string =>
    entry.started ?? entry.written ?? "9999";
  return timed.sort((a, b) =>
    place(a) < place(b)
      ? -1
      : place(a) > place(b)
        ? 1
        : a.name < b.name
          ? -1
          : 1,
  );
}

export async function timeline(pod: ChangesPod): Promise<TimelineEntry[]> {
  return timelineIn(medicationsOf(pod));
}

export { checkInput, type InputSchema };

/** The shape MCP, WebMCP and CopilotKit share. */
export interface ChangeTool {
  name: string;
  description: string;
  inputSchema: InputSchema;
  /** @throws Refusal when the input is bad, or names a medication or a test the pod does not hold. */
  execute(input: unknown): Promise<unknown>;
}

const MEDICATION = "An RxNorm code (bare or an IRI) or the medication's name.";
const TEST = "A LOINC code, bare or an IRI.";

/** The tools over one pod. */
export function changeTools(pod: ChangesPod): ChangeTool[] {
  const tool = (
    name: string,
    description: string,
    inputSchema: InputSchema,
    run: (input: Record<string, unknown>) => Promise<unknown>,
  ): ChangeTool => ({
    name,
    description,
    inputSchema,
    async execute(input) {
      checkInput(inputSchema, input);
      return run(input as Record<string, unknown>);
    },
  });
  return [
    tool(
      "find_changes",
      "What changed in a person's lab results after a medication started or stopped, strongest first: a medication with no start of use is placed on the day its prescription was written, and each finding says which date it used. States what changed, never why. `before`, `after` and `left` (what neither side counts) have `flags`, `flagWords` and `disagreements` when a result of theirs has one, as list_entries words them: say each beside the numbers, `flagWords` as the laboratory's own words. finding_rows gives the result it is of. `critical` names each result that its source flagged critical (HL7's `AA`, `HH` or `LL`) after that day, whatever the averages are, and says how many there are: say every one, with its value and day, before anything else. Its `flaggedComponents` are the parts that are flagged, as a systolic; with `critical-value-not-shown` the critical value is another record's, which get_entry gives; one whose `date` is missing or has no day may be from before. A critical result is never left out for `limit`, so there may be more findings than it says, and `findingsLeftOut` counts the findings of the same test that were.",
      {
        type: "object",
        properties: {
          medication: { type: "string", description: MEDICATION },
          test: { type: "string", description: TEST },
          limit: {
            type: "integer",
            description:
              "At most this many findings, and those that critical results need; 5 if left out.",
            minimum: 1,
            maximum: 20,
          },
        },
        additionalProperties: false,
      },
      async (input) =>
        (await findChanges(pod, input as ChangeOptions)).map(compact),
    ),
    tool(
      "finding_rows",
      "The lab rows behind a finding, by the key find_changes gave it, each with its `flag`, `flagWords`, `flaggedComponents` and `disagreements` when it has them.",
      {
        type: "object",
        properties: {
          key: { type: "string", description: "A finding's key." },
        },
        required: ["key"],
        additionalProperties: false,
      },
      async ({ key }) => {
        const found = (
          await findChanges(pod, { limit: Number.MAX_SAFE_INTEGER })
        ).find((each) => each.key === key);
        if (found === undefined) throw new Refusal(`no finding ${String(key)}`);
        return found.rows;
      },
    ),
    tool(
      "lab_series",
      "One test's results over time: day, number and unit, with what was left out counted. A result has its `flag`, its `flagWords` (the laboratory's own words for one) and its `disagreements` (as `different-result-values`, another record gives another value) when its entry has them, and `left` has those of what was left out: say them beside the number. A result of several parts, as a blood pressure, has in `flaggedComponents` each part its source flagged, with the part's own value; it is in `left`, with its `date`, when the whole has no number.",
      {
        type: "object",
        properties: { test: { type: "string", description: TEST } },
        required: ["test"],
        additionalProperties: false,
      },
      ({ test }) => labSeries(pod, test as string),
    ),
    tool(
      "timeline",
      "Each medication with the day its use started, the day its prescription was written and the day it ended, each where the pod states it, placed by its start, else by the day it was written. `status` is its entry's, and `disagreements`, when there, what its records disagree on or leave open (such as `one-stopped`, `one-not-taken`, `no-stop-date` or `do-not-take`): say it beside the status.",
      { type: "object", properties: {}, additionalProperties: false },
      () => timeline(pod),
    ),
  ];
}
