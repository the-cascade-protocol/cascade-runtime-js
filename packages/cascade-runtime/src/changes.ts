import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { StoreCalls } from "@cascade-runtime/pod-store";
import { checkInput, type InputSchema } from "./check.js";
import { acceptOptions } from "./options.js";
import { type Row, text } from "./row-text.js";

/** Fewer results than this on either side of a medication's day is never a change. */
const MINIMUM_RESULTS = 3;
/** The least score at which a pair with enough results is a change. */
const MINIMUM_SCORE = 1;
/** How many lab changes `findChanges` gives unless asked for more. */
const DEFAULT_LIMIT = 5;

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
  test: { code: string; notation?: string; name?: string };
  unit: string;
  direction: "up" | "down" | "not enough results";
  before: LabChangeSide;
  after: LabChangeSide;
  /**
   * What was left out of both sides: a value that is not a number, a number in another unit, a result with no full
   * day (a missing or partial date).
   */
  left: { unparsed: number; otherUnit: number; undated: number } & ResultMarks;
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

/** A test's dated results, oldest first; and, per test, the rows with no full day, which no series can place. */
function results(rows: readonly Row[]): {
  byTest: Map<string, Result[]>;
  undated: Map<string, Row[]>;
} {
  const byTest = new Map<string, Result[]>();
  const undated = new Map<string, Row[]>();
  for (const row of rows) {
    const code = text(row.code);
    if (code === undefined) continue;
    const day = dayOf(text(row.taken));
    if (day === undefined) {
      undated.set(code, [...(undated.get(code) ?? []), row]);
      continue;
    }
    const written = text(row.value);
    const value =
      written !== undefined && DECIMAL.test(written.trim())
        ? Number(written)
        : undefined;
    const group = byTest.get(code) ?? [];
    group.push({ day, row, value, unit: text(row.unit) ?? "" });
    byTest.set(code, group);
  }
  for (const group of byTest.values()) group.sort(byDay);
  return { byTest, undated };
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

function pair(
  event: Event,
  test: string,
  series: readonly Result[],
  undated: readonly Row[],
) {
  const before = series.filter(({ day }) => day <= event.day);
  const after = series.filter(({ day }) => day > event.day);
  if (before.length === 0 || after.length === 0) return undefined;
  const numeric = [...before, ...after].filter(
    ({ value }) => value !== undefined,
  );
  if (numeric.length === 0) return undefined;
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
    : sideAfter.mean > sideBefore.mean
      ? "up"
      : "down";
  const notation = notationOf(text(event.row.code));
  const testNotation = notationOf(test);
  const name = text(event.row.medication) ?? "";
  const label = notation ?? name;
  const testName = text(series.find(({ row }) => text(row.test))?.row.test);
  const leftOut = [
    ...[...unparsed, ...otherUnit].sort(byDay).map(({ row }) => row),
    ...undated,
  ];
  const change: LabChange = {
    key: `${event.kind === "after start" ? "start" : "stop"}:${label}:${testNotation ?? test}`,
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
      code: test,
      ...(testNotation ? { notation: testNotation } : {}),
      ...(testName ? { name: testName } : {}),
    },
    unit,
    direction,
    before: sideBefore,
    after: sideAfter,
    left: {
      unparsed: unparsed.length,
      otherUnit: otherUnit.length,
      undated: undated.length,
      ...marksOf(leftOut),
    },
    score,
    rows: {
      before: first.map(({ row }) => row),
      after: second.map(({ row }) => row),
      left: leftOut,
    },
  };
  return change;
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
 * What changed in the results after each medication started or stopped, from the store's `medicationHistory`
 * and `labResults` rows: every medication's day against every test with results on both sides of it. A result on
 * the day is before it. Changes come first, by score; then pairs with too few results; at most `options.limit`.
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
  const { byTest: series, undated } = results(labs);
  let chosen = medications;
  if (options.medication !== undefined) {
    const wanted = options.medication;
    chosen = medications.filter((row) => named(row, wanted));
    if (chosen.length === 0)
      throw new Refusal(`no medication ${wanted} in the pod`);
  }
  let tests = [...series.keys()];
  if (options.test !== undefined) {
    const wanted = options.test;
    tests = tests.filter(
      (code) => code === wanted || notationOf(code) === wanted,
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
        const change = pair(
          event,
          test,
          series.get(test)!,
          undated.get(test) ?? [],
        );
        if (change !== undefined) found.set(change.key, change);
      }
  }
  const all = [...found.values()];
  const changes = all
    .filter(
      ({ direction, score }) =>
        direction !== "not enough results" && score >= MINIMUM_SCORE,
    )
    .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1));
  const thin = all
    .filter(({ direction }) => direction === "not enough results")
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return [...changes, ...thin].slice(0, limit);
}

/** The lab changes of a pod: `changesIn` over its store's medication and lab result entries. */
export async function findChanges(
  pod: ChangesPod,
  options: ChangeOptions = {},
): Promise<LabChange[]> {
  acceptChangeOptions("findChanges", options);
  return changesIn(medicationsOf(pod), labsOf(pod), options);
}

/** A lab change without its rows and entry IRIs: tens of tokens, reached again by its `key`. */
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
    score,
  };
}

export interface LabSeries {
  test: { code: string; notation?: string; name?: string };
  /**
   * Each result, with the entry it is the pod's result in, and what that entry's row says beside the value: its flag, the
   * words its source gave for one, and what its records disagree on.
   */
  results: {
    date: string;
    value: number;
    unit: string;
    entry?: string;
    flag?: string | readonly string[];
    flagWords?: readonly string[];
    disagreements?: readonly string[];
  }[];
  left: { unparsed: number; undated: number } & ResultMarks;
}

/**
 * One test's results as day, number and unit, oldest first.
 *
 * @throws Refusal when the rows hold no such test.
 */
export function labSeriesIn(labs: readonly Row[], test: string): LabSeries {
  const { byTest: series, undated } = results(labs);
  const code = [...series.keys()].find(
    (each) => each === test || notationOf(each) === test,
  );
  if (code === undefined) throw new Refusal(`no test ${test} in the pod`);
  const all = series.get(code)!;
  const unparsed = all.filter(({ value }) => value === undefined);
  const undatedRows = undated.get(code) ?? [];
  const notation = notationOf(code);
  const name = text(all.find(({ row }) => text(row.test))?.row.test);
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
        ...(Array.isArray(row.disagreements)
          ? { disagreements: row.disagreements }
          : {}),
      })),
    left: {
      unparsed: unparsed.length,
      undated: undatedRows.length,
      ...marksOf([...unparsed.map(({ row }) => row), ...undatedRows]),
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
      "What changed in a person's lab results after a medication started or stopped, strongest first: a medication with no start of use is placed on the day its prescription was written, and each finding says which date it used. States what changed, never why. `before`, `after` and `left` (what neither side counts) have `flags`, `flagWords` and `disagreements` when a result of theirs has one, as list_entries words them: say each beside the numbers, `flagWords` as the laboratory's own words. finding_rows gives the result it is of.",
      {
        type: "object",
        properties: {
          medication: { type: "string", description: MEDICATION },
          test: { type: "string", description: TEST },
          limit: {
            type: "integer",
            description: "At most this many findings; 5 if left out.",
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
      "The lab rows behind a finding, by the key find_changes gave it, each with its `flag`, `flagWords` and `disagreements` when it has them.",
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
      "One test's results over time: day, number and unit, with what was left out counted. A result has its `flag`, its `flagWords` (the laboratory's own words for one) and its `disagreements` (as `different-result-values`, another record gives another value) when its entry has them, and `left` has those of what was left out: say them beside the number.",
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
      "Each medication with the day its use started, the day its prescription was written and the day it ended, each where the pod states it, placed by its start, else by the day it was written. `status` is its entry's, and `disagreements`, when there, what its records disagree on or leave open (such as `one-stopped`, `one-not-taken`, `no-stop-date`, `status-not-known` or `do-not-take`): say it beside the status.",
      { type: "object", properties: {}, additionalProperties: false },
      () => timeline(pod),
    ),
  ];
}
