// What any app showing a pod says the same way: the names, dates and other sentences made from the store's rows, the
// tables' answers, a hospital's record and the runtime's outcomes. Plain functions, in Node and in a browser alike.

import type { CriticalResults, DateIs } from "../changes.js";
import { terms } from "../terms.js";

/** A row as the store gives it: each column, as text, or as its values for a list column. */
type AnsweredRow = Readonly<Record<string, string | readonly string[]>>;
/** The text columns of a row, which is every column of a row with no list column. */
export type Row = Readonly<Record<string, string>>;
/** A row a section shows: a store's row, or one a section builds, with its tags and, for a variant, its reports. */
type SectionRow = Row & {
  readonly tags?: readonly string[];
  readonly reports?: number;
};
/**
 * A row's text columns: a list column is left out, which nothing that reads a row as text reads. A section's own `tags`
 * and `reports`, which a store's row has no column for, stay.
 */
export const textOf = (row: AnsweredRow | SectionRow): SectionRow =>
  Object.fromEntries(
    Object.entries(row).filter(
      ([column, value]) =>
        typeof value === "string" || column === "tags" || column === "reports",
    ),
  ) as SectionRow;
/** A name the tables give a code, and the table version that gave it. */
interface Naming {
  readonly label: string;
  readonly altLabels: readonly string[];
  readonly origin: string;
}
/** What the tables' `about` says of a code. */
export interface About {
  readonly notation?: string;
  readonly name?: Naming;
  readonly status?: {
    readonly deprecated: boolean;
    readonly replacedBy: readonly string[];
    readonly origin: string;
  };
  readonly ingredients?: {
    readonly codes: readonly string[];
    readonly origin: string;
  };
}
/** What the tables' `about` answers, by code. */
export type Abouts = ReadonlyMap<string, About>;

/** A version of a reference series. */
interface Version {
  readonly iri: string;
  readonly label?: string;
  readonly issued?: string;
}
/** A held reference series, as the tables' `held()` gives it. */
export interface Series {
  readonly iri: string;
  readonly label: string;
  readonly source?: string;
  readonly credit?: string;
  readonly publisher?: string;
  readonly publisherName?: string;
  readonly licence?: string;
  readonly current: Version;
  readonly versions: readonly Version[];
  readonly watched?: { readonly at: string; readonly found: string };
  readonly checked?: string;
  readonly modified?: string;
}
/** A held series and the version of it that something came from. */
interface HeldAt {
  readonly series: Series;
  readonly version: Version;
}
/** A source of the held series, as `sourcesOf` gives it. */
export interface Source {
  readonly iri: string;
  readonly label: string;
  readonly series: readonly Series[];
}
/** A row of a variant classifications table, as the tables' `variantClassification` gives it. */
export interface ClassificationRow {
  readonly variation: string;
  readonly classification: readonly {
    readonly iri: string;
    readonly label: string;
  }[];
  readonly reviewStatus?: { readonly label: string };
  readonly contributingSubmitters?: number;
  readonly submitters?: number;
  readonly series?: string;
  readonly version?: string;
}
/** What the tables' `variantClassification` says of one variant. */
type Classification =
  | {
      readonly found: "rows";
      readonly rows: readonly ClassificationRow[];
      readonly version: string;
      readonly series?: string;
    }
  | {
      readonly found: "not found";
      readonly version?: string;
      readonly series?: string;
    }
  | {
      readonly found: "not covered";
      readonly genes: readonly string[];
      readonly version?: string;
      readonly series?: string;
    }
  | {
      readonly found: "no series";
      readonly version?: undefined;
      readonly series?: undefined;
    };
/** A variant as the tables' `variantClassification` is asked of it. */
interface VariantAsked {
  hgvs: string[];
  variations: string[];
  gene?: string;
}
/** What the tables are asked by these functions. */
export interface Tables {
  about(codes: readonly string[]): Promise<Map<string, About>>;
  variantClassification(asked: VariantAsked): Promise<Classification>;
  labels(iris: readonly string[]): Promise<Map<string, string>>;
  held(): Promise<readonly Series[]>;
  inPanels(code: string): Promise<readonly InPanels[]>;
  classedElsewhere(
    codes: readonly string[],
  ): Promise<Map<string, readonly string[]>>;
}
/** The panels one held version lists a test in, as the tables' `inPanels` gives them. */
interface InPanels {
  readonly version: string;
  readonly total: number;
  readonly panels: readonly {
    readonly code: string;
    readonly notation?: string;
    readonly required?: string;
    readonly about?: About;
  }[];
}

/** A test or a medication of a finding. */
export interface Coded {
  readonly code?: string;
  readonly name?: string;
  readonly notation?: string;
}
/** What was left out of a finding's means or a test's results. */
export interface Left {
  readonly unparsed?: number;
  readonly otherUnit?: number;
  readonly undated?: number;
  readonly noTestCode?: number;
  readonly noMedicationDay?: number;
}
/** A change after a medication was prescribed, started or stopped, as `changesIn` gives it. */
interface Finding {
  readonly key: string;
  readonly kind: string;
  readonly direction: string;
  readonly unit: string;
  readonly before: { readonly mean: number; readonly count: number };
  readonly after: { readonly mean: number; readonly count: number };
  readonly left: Left;
  readonly critical?: CriticalResults;
  readonly rows: {
    readonly before: readonly AnsweredRow[];
    readonly after: readonly AnsweredRow[];
    readonly left: readonly AnsweredRow[];
  };
  readonly test: Coded & { readonly code: string };
  readonly medication: Coded & {
    readonly entry?: string;
    readonly date: string;
    /** Which of the medication's days `date` is. */
    readonly dateIs: DateIs;
  };
}
/** A trend's test and medication, as an address names them. */
interface TrendAsked {
  readonly test: string;
  readonly medication?: string;
}
/** A medication of `timelineIn`'s answer. */
export interface Timed extends Coded {
  readonly started?: string;
  readonly written?: string;
  readonly ended?: string;
}
/** A medication as the trend draws it, from `therapiesOf`. */
export interface Therapy {
  key: string;
  name: string;
  code?: string;
  started?: string;
  written?: string;
  ended?: string;
}

/** A hospital as the demo people's lists hold it. */
interface Hospital {
  readonly name: string;
  readonly fhirBase: string;
}
/** A demo person, as `demoPeople` gives them. */
export interface Person {
  readonly name: string;
  readonly family: string;
  readonly given: string;
  readonly at: Hospital[];
}
/** A FHIR HumanName. */
interface HumanName {
  readonly use?: string;
  readonly family?: string;
  readonly given?: readonly string[];
}
/** A FHIR Bundle, as far as these functions read it. */
interface Bundle {
  readonly entry?: readonly {
    readonly resource?: {
      readonly resourceType?: string;
      readonly name?: readonly HumanName[];
      readonly birthDate?: string;
    };
    readonly response?: { readonly lastModified?: string };
  }[];
}

/** The paths of an operation's output that hold a `Map` as `[key, value]` pairs. */
const MAPPED = ["about", "joined", "elsewhere", "classes", "panelAbout"];
const MAPPED_SAID = ["says", "labels", "names"];

type Pairs = Iterable<readonly [unknown, unknown]>;

/** An operation's `output` with each of its pairs a `Map` again, as the view takes them. */
export function maps(
  output: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = { ...output };
  for (const key of MAPPED)
    if (output[key] !== undefined) mapped[key] = new Map(output[key] as Pairs);
  if (output.said !== undefined) {
    const said = output.said as Readonly<Record<string, unknown>>;
    mapped.said = { ...said };
    for (const key of MAPPED_SAID)
      if (said[key] !== undefined)
        (mapped.said as Record<string, unknown>)[key] = new Map(
          said[key] as Pairs,
        );
  }
  return mapped;
}
export const DIFFERS = "Differs";
export const NEEDS_REVIEW = "Needs review";
const isCode = (code: string | undefined): code is string =>
  /^[a-z][a-z\d+.-]*:/i.test(code ?? "");

/**
 * What the tables say of `codes` (each a code, once; anything that is no code is passed over), as the tables' `about`
 * answers, and of the ingredients those codes map to, which the sentences that name an ingredient need. An ingredient
 * the tables cannot say is left unnamed; the codes' own answer failing throws.
 */
export async function codesSaid(
  codes: readonly (string | undefined)[],
  { tables }: { tables: Pick<Tables, "about"> },
): Promise<Map<string, About>> {
  const about = await tables.about([...new Set(codes.filter(isCode))]);
  const ingredients = new Set(
    [...about.values()].flatMap((each) => each.ingredients?.codes ?? []),
  );
  for (const [code, said] of await tables.about(
    [...ingredients].filter((code) => !about.has(code)),
  ))
    about.set(code, said);
  return about;
}

/** A measurement to three significant figures, as a lab report gives it: `60.967166` is `61`, `4.7055` is `4.71`. */
export function rounded(value: string | number | undefined): string {
  if (value === undefined) return "";
  const n = Number(value);
  return String(value).trim() !== "" && Number.isFinite(n)
    ? String(Number(n.toPrecision(3)))
    : String(value);
}

/** A date or a time, as the day it fell on where it was written: `Apr 22, 2025`. */
export function day(text: string | undefined): string {
  if (text === undefined) return "";
  const date = new Date(`${String(text).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime())
    ? String(text)
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
}

/**
 * How two cells compare, by what they sort by: numbers and dates by value, and text as text. A cell with nothing to
 * sort by, or what is no number or date, comes after every other. The page's script runs this same function.
 */
export function compare(type: string, a: string, b: string): number {
  if (type === "text")
    return a === "" || b === ""
      ? Number(a === "") - Number(b === "")
      : a.localeCompare(b);
  const value = (key: string) => {
    const n =
      key === "" ? NaN : type === "date" ? Date.parse(key) : Number(key);
    return Number.isNaN(n) ? Infinity : n;
  };
  const [x, y] = [value(a), value(b)];
  return x === y ? 0 : x < y ? -1 : 1;
}

/** `a`, `a and b`, `a, b and c`. */
export function listed(items: readonly string[]): string {
  return items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * A pod's name made from a person's: `Rowan Ellery Marsh` is `rowan-ellery-marsh`, `Zoë` is `zoe`. Empty when it has
 * no letter from a to z and no digit.
 */
export function slug(person: string): string {
  return String(person)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
}

/** The titles pods were made under, by pod name. */
type Titles = ReadonlyMap<string, string | undefined>;

const tidy = (title: string | undefined) => title?.trim().replace(/\s+/g, " ");

/**
 * The title `titles` holds for a pod, its words spaced once: none when it is the pod's own name, which is what a pod
 * with no title, or one whose title cannot be read, is held under.
 */
export function keptTitle(pod: string, titles?: Titles): string | undefined {
  const title = tidy(titles?.get(pod));
  return !title || title === pod ? undefined : title;
}

/**
 * The title `titles` holds for a pod, as typed, when it is a name the pod was given: not the pod's own name, which is
 * what a pod made without a title is held under, and, where another pod holds the same title (in any case) or is
 * named for it, whatever title it holds, only for the pod `slug` of it names; a title `slug` empties (`李明`) is compared tidied and in any case, as no pod is named for it. A kit loaded again at another point under another name (`alex-rivera-j24`) holds the kit's title, and
 * showing it for both would hide what tells the copies apart.
 */
function typedName(pod: string, titles?: Titles): string | undefined {
  const typed = keptTitle(pod, titles);
  if (typed === undefined) return undefined;
  if (slug(typed) === pod) return typed;
  const own = slug(typed);
  const same = (title: string | undefined) =>
    own === ""
      ? tidy(title)?.toLowerCase() === typed.toLowerCase()
      : slug(tidy(title) ?? "") === own;
  const shared = [...(titles ?? [])].some(
    ([other, title]) =>
      other !== pod && ((own !== "" && other === own) || same(title)),
  );
  return shared ? undefined : typed;
}

/**
 * A pod's name as a person's: the title it keeps (`typedName`), which may name another person than the pod's name, as
 * a pod made without a title is titled for the person of the record brought into it; else the pod's name capitalised:
 * `rowan-ellery-marsh` is `Rowan Ellery Marsh`.
 */
export function personName(pod: string, titles?: Titles): string {
  return (
    typedName(pod, titles) ??
    pod
      .split(/[-_.]+/)
      .filter(Boolean)
      .map((word) => word[0]!.toUpperCase() + word.slice(1))
      .join(" ")
  );
}

/** How many of each kind, in words, from `look`'s counts: `1 allergy, 2 conditions, 3 lab results`. */
export function counted(records: Readonly<Record<string, number>>): string {
  return Object.entries(records)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => {
      const word = kind.toLowerCase();
      if (count === 1) return `1 ${word}`;
      return `${count} ${word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
    })
    .join(", ");
}
export const capitalised = (sentence: string) =>
  sentence.slice(0, 1).toUpperCase() + sentence.slice(1);
/** The five ACMG values, in the order a classification names them. */
const ACMG: string[] = [
  terms.Pathogenic,
  terms.LikelyPathogenic,
  terms.UncertainSignificance,
  terms.LikelyBenign,
  terms.Benign,
];
const LABS_DISAGREE: string[] = [
  terms.ClinVarConflicting,
  terms.ClinVarConflictingData,
];
const COMBINATION_ONLY = terms.ClinVarCombinationOnly;
const DIGITS = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
];
/** A concept's label as a sentence holds it: its first letter lower-case unless the second is upper-case. */
function lowered(label: string): string {
  return /^.[A-Z]/.test(label)
    ? label
    : label.slice(0, 1).toLowerCase() + label.slice(1);
}
/** How many submitters a row counts, in words. */
function counting({
  contributingSubmitters: contributing,
  submitters,
}: ClassificationRow): string | undefined {
  const number = (n: number) => (n < 10 ? DIGITS[n] : String(n));
  if (contributing !== undefined)
    return `${number(contributing)} contributing ${contributing === 1 ? "submitter" : "submitters"}`;
  if (submitters === undefined) return undefined;
  return submitters === 1
    ? "one submitter"
    : `${submitters === 0 ? "no" : number(submitters)} submitters`;
}

/** What a variant classifications row says, as the sentence ClinVar's page and a code's page give it. */
export function rowSaid(row: ClassificationRow): string {
  const iris = new Set(row.classification.map(({ iri }) => iri));
  const said = [
    ACMG.filter((acmg) => iris.has(acmg))
      .map((acmg) =>
        lowered(row.classification.find(({ iri }) => iri === acmg)!.label),
      )
      .join("/"),
    ...row.classification
      .filter(({ iri }) => !ACMG.includes(iri))
      .map(({ iri, label }) =>
        LABS_DISAGREE.includes(iri)
          ? "labs that submit to ClinVar disagree"
          : iri === COMBINATION_ONLY
            ? "classified only as part of a combination"
            : lowered(label),
      ),
  ].filter((each) => each !== "");
  const status =
    row.reviewStatus === undefined
      ? ""
      : `: ${lowered(row.reviewStatus.label)}`;
  const count = counting(row);
  const lead =
    said.length === 0
      ? "ClinVar today gives no classification"
      : `ClinVar today says ${said.join("; ")}`;
  return `${lead}${status}${count === undefined ? "" : `, ${count}`}.`;
}
/** What happened to a medication on the day a finding is placed on, by the finding's `dateIs`. */
const MEDICATION_DAY: Readonly<
  Record<DateIs, { readonly said: string; readonly mark: string }>
> = {
  "start of use": { said: "started", mark: "start" },
  "prescription written": { said: "was prescribed", mark: "written" },
  "end of use": { said: "stopped", mark: "stop" },
};

export const medicationDay = ({ medication }: Pick<Finding, "medication">) =>
  MEDICATION_DAY[medication.dateIs];

/**
 * What a finding says, by its direction: that a test's results were lower or higher after what happened to a medication
 * on its day (`medicationDay`), as a comparison of means in an order, or that the means say neither. It never says why.
 */
export const CHANGED: Readonly<
  Record<string, (test: string, medication: string, day: string) => string>
> = {
  down: (test, medication, day) =>
    `${test} was lower after ${medication} ${day}.`,
  up: (test, medication, day) =>
    `${test} was higher after ${medication} ${day}.`,
  "no clear change": (test, medication, day) =>
    `${test} showed no clear change on average after ${medication} ${day}.`,
  "not enough results": (test, medication, day) =>
    `${test} has too few results to compare from before and after ${medication} ${day}.`,
};

/** How many critical results a finding's sentence names, the latest of them. */
const CRITICAL_SAID = 3;

/** Which results of a finding their source flagged critical, each with its value and day, and how many more there are. */
function criticalSaid({ count, results }: CriticalResults): string {
  const named = results.slice(-CRITICAL_SAID).map((result) => {
    const { date, value, unit, flag, flaggedComponents = [] } = result;
    const valued = (own?: string, of?: string) =>
      own === undefined
        ? "a result with no value"
        : [own, of].filter(Boolean).join(" ");
    const said = [
      ...(value !== undefined || flag !== undefined
        ? [valued(value, unit)]
        : []),
      ...flaggedComponents.map(
        (part) => `${part.name ?? "a part,"} ${valued(part.value, part.unit)}`,
      ),
      ...(result.disagreements === undefined ? [] : ["a value not shown"]),
    ];
    return `${listed(said)} on ${date ?? "a day not stated"}${result.mayBeBefore ? " (may be from before)" : ""}`;
  });
  const more = count - named.length;
  return `Flagged critical by its source: ${listed(named)}${more > 0 ? `, and ${more} more` : ""}.`;
}

export const resultsSaid = (n: number) =>
  `${n} ${n === 1 ? "result" : "results"}`;

/** The bare code of an IRI: its last `/` or `#` part. */
export function notationOf(code: string | undefined): string | undefined {
  const last = String(code ?? "")
    .split(/[/#]/)
    .pop();
  if (!last) return undefined;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** What was left out of a finding's means or a test's results, in words. */
export function leftSaid({
  unparsed = 0,
  otherUnit = 0,
  undated = 0,
  noTestCode = 0,
  noMedicationDay = 0,
}: Left): string | undefined {
  const parts = [
    unparsed > 0 &&
      (unparsed === 1
        ? "1 value that is not a number"
        : `${unparsed} values that are not numbers`),
    otherUnit > 0 && `${resultsSaid(otherUnit)} in another unit`,
    undated > 0 && `${resultsSaid(undated)} with no full date`,
    noTestCode > 0 && `${resultsSaid(noTestCode)} with no code for the test`,
    noMedicationDay > 0 &&
      `${resultsSaid(noMedicationDay)}, since the medication has no full date`,
  ].filter(Boolean) as string[];
  return parts.length === 0 ? undefined : `Left out: ${listed(parts)}.`;
}

/** A test a pod's lab rows hold, as `testsIn` gives it. */
interface Test {
  code: string;
  notation: string | undefined;
  name: string | undefined;
}

/** The tests a pod's lab rows hold, by name: their code, bare code and name. */
export function testsIn(labs: readonly Row[]): Test[] {
  const tests = new Map<string, Test>();
  for (const row of labs) {
    if (!row.code) continue;
    const kept = tests.get(row.code);
    if (kept === undefined)
      tests.set(row.code, {
        code: row.code,
        notation: notationOf(row.code),
        name: row.test || undefined,
      });
    else if (kept.name === undefined && row.test) kept.name = row.test;
  }
  return [...tests.values()].sort((a, b) =>
    (a.name ?? a.notation ?? "").localeCompare(b.name ?? b.notation ?? ""),
  );
}

/** The trend a finding is about, as `trendHref` takes it: bare codes, the medication's name where it has no code. */
export function trendOfFinding({
  test,
  medication,
}: Pick<Finding, "test" | "medication">): TrendAsked {
  const drug = medication.notation ?? medication.name;
  return {
    test: test.notation ?? test.code,
    ...(drug ? { medication: drug } : {}),
  };
}

/**
 * The test and medication a trend shows, from what an address asked for: both as asked; with no test, the strongest
 * change's, else the pod's first test; none when the pod holds no lab row. `changes` is `changesIn`'s answer and `labs`
 * the store's `labResults` rows.
 */
export function trendInput(
  {
    changes = [],
    labs = [],
  }: { changes?: readonly Finding[]; labs?: readonly Row[] },
  { test, medication }: { test?: string; medication?: string },
): TrendAsked | undefined {
  if (test) return { test, ...(medication ? { medication } : {}) };
  const strongest = changes.find(
    ({ direction }) => direction !== "not enough results",
  );
  if (strongest !== undefined) return trendOfFinding(strongest);
  const [first] = testsIn(labs);
  return first === undefined
    ? undefined
    : { test: first.notation ?? first.code };
}

/**
 * The medications of `timeline` (`timelineIn`'s answer) as the therapies `changesIn` takes them for: a drug once, from
 * its earliest start of use and the earliest day a prescription for it was written to its latest end.
 */
export function therapiesOf(
  timeline: readonly Timed[],
  about: Abouts = new Map(),
): Therapy[] {
  const drugs = new Map<string | undefined, Therapy>();
  for (const entry of timeline) {
    const key = entry.notation ?? entry.name;
    const kept = drugs.get(key);
    if (kept === undefined) {
      drugs.set(key, {
        key: key!,
        name: labelled(
          about,
          entry.code,
          entry.name || entry.notation || "Unnamed medication",
        ),
        code: entry.code,
        started: entry.started,
        written: entry.written,
        ended: entry.ended,
      });
      continue;
    }
    if (entry.started && (!kept.started || entry.started < kept.started))
      kept.started = entry.started;
    if (entry.written && (!kept.written || entry.written < kept.written))
      kept.written = entry.written;
    if (entry.ended && (!kept.ended || entry.ended > kept.ended))
      kept.ended = entry.ended;
  }
  return [...drugs.values()];
}

/** Each day a therapy has, oldest kind first: the day it was prescribed, its start of use and its stop. */
export function therapyDays({
  written,
  started,
  ended,
}: Therapy): { kind: string; day: string; said: string }[] {
  return [
    ...(written ? [{ kind: "written", day: written, said: "prescribed" }] : []),
    ...(started ? [{ kind: "start", day: started, said: "started" }] : []),
    ...(ended ? [{ kind: "stop", day: ended, said: "stopped" }] : []),
  ];
}

/** When a therapy ran, its days said by `dayOf`: `prescribed Jan 1, 2024, from Mar 4, 2024, not stopped`. */
export function therapySpan(
  { written, started, ended }: Therapy,
  dayOf: (text: string) => string,
): string {
  const begun = [
    ...(written ? [`prescribed ${dayOf(written)}`] : []),
    started
      ? `from ${dayOf(started)}`
      : written
        ? "start of use not known"
        : "start not known",
  ].join(", ");
  return `${begun}${ended ? ` to ${dayOf(ended)}` : ", not stopped"}`;
}

/** The unit most of `results` carry, the earliest on a tie. */
export function unitOf(results: readonly { readonly unit: string }[]): string {
  const counts = new Map<string, number>();
  for (const { unit } of results) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  let chosen = "";
  let most = 0;
  for (const [unit, count] of counts)
    if (count > most) {
      chosen = unit;
      most = count;
    }
  return chosen;
}

/** The name a trend page and its tab give the test: the tables' where they name its code, else the record's own text. */
export function trendTitle(
  series: { readonly test: Coded & { readonly code: string } },
  about: Abouts = new Map(),
): string {
  const { code, name, notation } = series.test;
  return labelled(about, code, name ?? notation ?? code);
}

/** The tables' name for `code` where it names it, else `own`. */
const labelled = (
  about: Abouts,
  code: string | undefined,
  own: string,
): string =>
  (code === undefined ? undefined : about.get(code)?.name?.label) ?? own;

/** A finding's test and medication as the page names them: by the tables' `about` where it names the code, else by the record's own text. */
export function changeNames(
  finding: Pick<Finding, "test" | "medication">,
  about: Abouts,
): { test: string; medication: string } {
  const { test, medication } = finding;
  return {
    test: labelled(
      about,
      test.code,
      test.name ?? test.notation ?? (test.code || "An unnamed test"),
    ),
    medication: labelled(
      about,
      medication.code,
      medication.name || medication.notation || "an unnamed medication",
    ),
  };
}

/** What a finding says, in the words the page uses for it: its card, its "Ask about this" label and the chat's finding card. */
export function changeSaid(
  finding: Finding,
  about: Abouts = new Map(),
): string {
  return sentenceOf(finding, changeNames(finding, about));
}

export function sentenceOf(
  finding: Pick<Finding, "direction" | "medication" | "critical">,
  { test, medication }: { test: string; medication: string },
): string {
  const { said } = medicationDay(finding);
  const { date } = finding.medication;
  const moved = capitalised(
    /^\d{4}(-\d{2})?$/.test(date)
      ? `${test} cannot be compared from before and after ${medication} ${said} (${date}, with no day).`
      : CHANGED[finding.direction]!(test, medication, said),
  );
  return finding.critical === undefined
    ? moved
    : `${moved} ${criticalSaid(finding.critical)}`;
}

/**
 * An entry's part in an address: the end of its IRI after its last `:` or `#`, which a host never turns back into one.
 * An entry is named under its pod's base, and this part is not, so one entry has one address in every pod.
 */
export function entryId(entry: string): string {
  return entry.split(/[:#]/).at(-1)!;
}

/** The held series that holds the version `origin`, with that version; none when no series does. */
export function heldAt(
  origin: string | undefined,
  held: readonly Series[],
): HeldAt | undefined {
  const series = held.find(({ versions }) =>
    versions.some(({ iri }) => iri === origin),
  );
  return series === undefined
    ? undefined
    : { series, version: series.versions.find(({ iri }) => iri === origin)! };
}

/** What an import is doing, as `session.import`'s `onProgress` says it: `converting, 3 of 10 documents done`. */
export function importPart({
  part,
  done,
  of,
}: {
  part: string;
  done?: number;
  of?: number;
}): string {
  const counted =
    of === undefined
      ? ""
      : `, ${done} of ${of} ${part === "converting" ? "documents" : "steps"} done`;
  return `${part}${counted}`;
}

/** The demo hospitals, as far as `demoPeople` reads them. */
interface Demo {
  readonly hospital: Hospital;
  readonly patients: Readonly<Record<string, Bundle>>;
}

/**
 * Every person the demo hospitals hold, by name, the same person at two hospitals once, by name and birth date; each
 * with the hospitals that hold them, and their `family` and `given` names as the hospital holds them separately.
 * `demo` is the demo hospitals as `loadHospitals` gives them.
 */
export function demoPeople(demo: readonly Demo[]): Person[] {
  const people = new Map<string, Person>();
  for (const { hospital, patients } of demo)
    for (const bundle of Object.values(patients)) {
      const name = patientName(bundle);
      if (name === undefined) continue;
      const key = `${name}|${patientOf(bundle)!.birthDate}`;
      if (!people.has(key)) {
        const { family = "", given = [] } = patientOf(bundle)!.name![0]!;
        people.set(key, { name, family, given: given.join(" "), at: [] });
      }
      people.get(key)!.at.push(hospital);
    }
  return byFamily([...people.values()]);
}

/** A person as a list of people reads them, family name first: `Marsh, Rowan Ellery`; their name as it is when no family name is held. */
export function familyFirst({
  name,
  family,
  given,
}: Pick<Person, "name" | "family" | "given">): string {
  return family ? [family, given].filter(Boolean).join(", ") : name;
}

/** `people` sorted by family name, then given name; a person with no family name sorts by their name. */
export function byFamily<P extends Pick<Person, "name" | "family" | "given">>(
  people: readonly P[],
): P[] {
  return [...people].sort(
    (a, b) =>
      (a.family || a.name).localeCompare(b.family || b.name) ||
      (a.given ?? "").localeCompare(b.given ?? ""),
  );
}

type Entries = NonNullable<Bundle["entry"]>;

/** A patient file's Patient: its latest version, by record time, in a file that keeps versions. */
function patientOf(bundle: Bundle) {
  const recorded = (entry: Entries[number]) =>
    Date.parse(entry.response?.lastModified ?? "") || -Infinity;
  return (bundle.entry ?? [])
    .filter(({ resource }) => resource?.resourceType === "Patient")
    .reduce<Entries[number] | undefined>(
      (latest, entry) =>
        latest === undefined || recorded(entry) >= recorded(latest)
          ? entry
          : latest,
      undefined,
    )?.resource;
}

/** The person a FHIR Bundle is about, as the hospital names them: `Rowan Ellery Marsh`; undefined when it names none. */
export function patientName(bundle: Bundle): string | undefined {
  const name = officialName(bundle);
  return (
    (name === undefined
      ? ""
      : [...(name.given ?? []), name.family].filter(Boolean).join(" ")
    ).trim() || undefined
  );
}

/** Every name the Patient of a FHIR Bundle holds (official, usual, maiden), as `{ name, family }`. */
export function patientNames(
  bundle: Bundle,
): { name: string; family: string | undefined }[] {
  return (patientOf(bundle)?.name ?? []).map((each) => ({
    name: [...(each.given ?? []), each.family].filter(Boolean).join(" "),
    family: each.family,
  }));
}

function officialName(bundle: Bundle): HumanName | undefined {
  const names = patientOf(bundle)?.name ?? [];
  return names.find(({ use }) => use === "official") ?? names[0];
}

const nameWords = (name: string) =>
  String(name)
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

const GRADES = ["certainly-not", "possible", "certain"];

/**
 * How sure it is that a record whose Patient holds `names` (`{ name, family }`, see `patientNames`) is about the person
 * `subject`, by the best of the names: `certain` when a name is the same, `possible` when a family name is among the
 * subject's words, else `certainly-not`; undefined when the subject or every name is blank. Case, the spaces at either
 * end and the Unicode form of a letter do not count.
 */
export function gradePerson(
  subject: string | undefined,
  names: readonly { name?: string; family?: string }[],
): string | undefined {
  const mine = nameWords(subject ?? "");
  const grades = names.flatMap(({ name, family }) => {
    const theirs = nameWords(name ?? "");
    if (mine.length === 0 || theirs.length === 0) return [];
    if (mine.join(" ") === theirs.join(" ")) return ["certain"];
    const surname = nameWords(family ?? "");
    return surname.length > 0 && surname.every((word) => mine.includes(word))
      ? ["possible"]
      : ["certainly-not"];
  });
  return grades.sort((a, b) => GRADES.indexOf(b) - GRADES.indexOf(a))[0];
}

/** What the person is told of each way a pod can fail to open, by `Unopened`'s outcome. */
export const UNOPENED: Readonly<Record<string, string>> = {
  "incorrect secret":
    "Those words don't open this pod. Check each word and try again.",
  malformed:
    "This pod's encryption header is damaged or was changed, so no words were tried.",
  "unsupported version":
    "This version of Cascade can't open this pod. If an older version made it, import its records into a new pod. If a newer version of Cascade made it, update the app.",
  "cannot open": "This pod can only be opened another way, not with six words.",
  "changed outside the runtime":
    "This pod was changed outside the app: a file in it is missing, damaged or swapped for another. If its folder is synced, a file may not have arrived yet: let it finish syncing, then open the pod again. Restore the pod from a copy you made before the change if it still can't open.",
};

/** A reference table's name in an address: its `urn:uuid:` without the prefix. */
export function tableId(series: string): string {
  return series.replace(/^urn:uuid:/, "");
}

/** How long before `now` the time `at` was: `just now`, `5 minutes ago`, `2 hours ago`, `3 days ago`. */
function ago(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (Number.isNaN(minutes)) return "at an unknown time";
  const said = (count: number, unit: string) =>
    `${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return said(minutes, "minute");
  if (minutes < 60 * 24) return said(Math.floor(minutes / 60), "hour");
  return said(Math.floor(minutes / (60 * 24)), "day");
}

/**
 * How fresh a series is, at `now`, in sentences: when the publisher's watcher last checked its source and whether it
 * found a new release, when this app last read the feed, and when the feed last changed.
 */
export function freshness(
  series: Pick<Series, "watched" | "checked" | "modified">,
  now = Date.now(),
): string {
  const { watched, checked, modified } = series;
  return [
    watched === undefined
      ? "The feed does not say when its watcher last checked the publisher."
      : `The watcher checked the publisher ${ago(watched.at, now)}: ${watched.found === "new" ? "a new release" : "nothing new"}.`,
    checked === undefined
      ? "This app has not read the feed yet."
      : `This app last read the feed ${ago(checked, now)}.`,
    modified !== undefined &&
      `The feed last changed on ${dayOrAsWritten(modified)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** A version as a person reads it: `version 2, Oct 8, 2026`. */
export function versionName({ label, issued }: Version): string {
  return [
    label === undefined ? "an unlabelled version" : `version ${label}`,
    issued !== undefined && day(issued),
  ]
    .filter(Boolean)
    .join(", ");
}

/** A code, as written: the end of its IRI. */
function codeShown(code: string): string {
  return code.replace(/^.*[/#]/, "");
}

/** What a code's `about` says of its status, in words starting `said`: `Retired`, `Retired, replaced by 141`, or nothing. */
export function statusOf(about: About | undefined, said = "Retired"): string {
  const status = about?.status;
  if (status?.deprecated !== true) return "";
  return status.replacedBy.length === 0
    ? said
    : `${said}, replaced by ${listed(status.replacedBy.map(codeShown))}`;
}

/** The licences tables are published under, by their IRI, as a person names them. */
export const LICENCES: Readonly<Record<string, string>> = {
  "http://creativecommons.org/publicdomain/zero/1.0/": "CC0 1.0",
  "http://creativecommons.org/publicdomain/mark/1.0/": "Public domain",
};

/** What a panel's `ObservationRequiredInPanel` says, as LOINC writes it; a value not listed (R-a, Rflx) is shown as written. */
export const REQUIRED: Readonly<Record<string, string>> = {
  R: "required",
  O: "optional",
  C: "conditional",
};

/** The relations of a drug class row, in the order a page lists them, and what a person calls each. */
export const RELATIONS = [
  [terms.establishedPharmacologicClass, "Established pharmacologic class"],
  [terms.mechanismOfActionClass, "Mechanism of action"],
  [terms.physiologicEffectClass, "Physiologic effect"],
  [terms.chemicalStructureClass, "Chemical structure"],
];

export const relationName = (relation: string) =>
  RELATIONS.find(([each]) => each === relation)?.[1] ?? notationOf(relation);

/** The page a query's `page` asks for: a whole number from 1, else 1. */
export function pageNumber(asked: unknown): number {
  const page = Number(asked);
  return Number.isSafeInteger(page) && page > 1 ? page : 1;
}

/** The words every label starts with, or, when they share none or there is one, the first label. */
function shared(labels: readonly string[]): string {
  const [first = "", ...others] = labels;
  const words = first.split(" ");
  let length = words.length;
  for (const other of others) {
    const theirs = other.split(" ");
    let same = 0;
    while (same < length && words[same] === theirs[same]) same += 1;
    length = same;
  }
  return length === 0 || others.length === 0
    ? first
    : words.slice(0, length).join(" ");
}

/**
 * The sources of the series `held` gives, in its order: each the feed's `source` of its series, or a series with none
 * its own; named by the words its series' labels share.
 */
export function sourcesOf(held: readonly Series[]): Source[] {
  const sources = new Map<string, Series[]>();
  for (const series of held) {
    const iri = series.source ?? series.iri;
    sources.set(iri, [...(sources.get(iri) ?? []), series]);
  }
  return [...sources].map(([iri, series]) => ({
    iri,
    label: shared(series.map(({ label }) => label)),
    series,
  }));
}

/**
 * What the tables say of the classes `rows` (`pod.medicationClasses()`'s answer) hold and of the codes they were
 * reached through, as `about` answers: their names. Names nothing when the tables cannot say.
 */
export async function classesSaid(
  rows: readonly Row[],
  { tables }: { tables: Pick<Tables, "about"> },
): Promise<Map<string, About>> {
  return tables.about([
    ...new Set(rows.flatMap((row) => [row.class, row.through]).filter(Boolean)),
  ] as string[]);
}

/**
 * Of the `medications` (the store's `medicationHistory` rows listed as taken) in no class of `rows`, those whose code is in no class
 * though FDA classes a different form of its ingredient, by the code: the names of those ingredients. Says nothing
 * when the tables cannot say.
 */
export async function classedElsewhere(
  rows: readonly Row[],
  medications: readonly Row[],
  { tables }: { tables: Pick<Tables, "about" | "classedElsewhere"> },
): Promise<Map<string, (string | undefined)[]>> {
  const classed = new Set(rows.map(({ entry }) => entry));
  const codes = [
    ...new Set(
      medications
        .filter(({ entry, code }) => !classed.has(entry) && code !== undefined)
        .map(({ code }) => code!),
    ),
  ];
  if (codes.length === 0) return new Map();
  const found = await tables.classedElsewhere(codes);
  const about = await tables.about([...new Set([...found.values()].flat())]);
  const nameOf = (code: string) =>
    about.get(code)?.name?.label ??
    about.get(code)?.notation ??
    notationOf(code);
  return new Map(
    [...found].map(([code, ingredients]) => [code, ingredients.map(nameOf)]),
  );
}

/**
 * What the tables say of the panel and of the codes `rows` (`pod.panelResults(panel)`'s answer) hold: their names. Names
 * nothing when the tables cannot say.
 */
export async function panelSaid(
  panel: string,
  rows: readonly Row[],
  { tables }: { tables: Pick<Tables, "about"> },
): Promise<Map<string, About>> {
  return tables.about([
    ...new Set([panel, ...rows.flatMap((row) => [row.member, row.via])]),
  ] as string[]);
}

/** What a check of the feeds did, by feed, as `checkTables` gives it. */
export interface Checked {
  readonly kept: readonly string[];
  readonly later?: string;
  readonly refused: readonly { readonly reason: string }[];
}

/**
 * What a check did, as one note: `checked` its answer, `held` what the app holds after it, as `held()` gives it, to
 * name each version kept.
 */
export function checkedNote(
  checked: readonly Checked[],
  held: readonly Series[],
): string {
  const kept = checked.flatMap((each) => each.kept);
  const named = (version: string) => {
    const series = held.find((each) =>
      each.versions.some((one) => one.iri === version),
    );
    const found = series?.versions.find((one) => one.iri === version);
    return series === undefined
      ? "a version"
      : `${series.label}, ${versionName(found!)}`;
  };
  const said = [
    kept.length > 0 && `Kept ${listed(kept.map(named))}.`,
    ...checked.flatMap(({ later }) =>
      later === undefined ? [] : [`Not read now, tried again later: ${later}.`],
    ),
    ...checked.flatMap(({ refused }) =>
      refused.map(({ reason }) => `Refused a version: ${reason}.`),
    ),
  ].filter(Boolean);
  return said.length === 0 ? "Checked the feeds: nothing new." : said.join(" ");
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** An instant as a program gives it: to the second, with a timezone, every part one the demo hospitals accept. */
const WORLD_INSTANT =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]((0\d|1[0-3]):[0-5]\d))$/;

/** Whether `text`, as `YYYY-MM-DD`, names a day of the calendar. */
function isDay(text: string): boolean {
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

/**
 * The world's date a person or a program gave, as the instant a hospital answers as of: a calendar day `D`
 * (`YYYY-MM-DD`) is the end of that day in UTC, `D` and `T23:59:59Z`; an instant with a timezone is kept as it is.
 * Undefined for anything else, empty text and a year below 1000 included.
 */
export function worldInstant(text: unknown): string | undefined {
  const given = String(text ?? "").trim();
  if (Number(given.slice(0, 4)) < 1000) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(given))
    return isDay(given) ? `${given}T23:59:59Z` : undefined;
  return WORLD_INSTANT.test(given) &&
    isDay(given.slice(0, 10)) &&
    !Number.isNaN(Date.parse(given))
    ? given
    : undefined;
}

/** An instant in UTC, as a pull.json states it: `2024-02-01T07:00:00Z` for `2024-02-01T09:00:00+02:00`; undefined stays undefined. */
export function utcInstant(asOf: string | undefined): string | undefined {
  if (asOf === undefined) return undefined;
  const time = Date.parse(asOf);
  return Number.isNaN(time)
    ? undefined
    : new Date(time).toISOString().replace(".000Z", "Z");
}

/**
 * A date or a time said as a sentence says a day, in words: `1 February 2024`; the text as written when it does not
 * begin with a real day, as `2024-13-45` does not.
 */
export function dayOrAsWritten(text: string | undefined): string {
  if (text === undefined) return "";
  const given = String(text);
  return /^\d{4}-\d\d-\d\d/.test(given) && isDay(given.slice(0, 10))
    ? dayInWords(given.slice(0, 10))
    : given;
}

/** A time of the app's clock, as `dayOrAsWritten` says its UTC day, for a sentence. */
export const dayAtInWords = (time: number) =>
  dayOrAsWritten(new Date(time).toISOString());

/** The UTC day of an instant, in words: `1 February 2024`. */
function dayInWords(asOf: string): string {
  const day = new Date(Date.parse(asOf));
  return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

/** What the hospitals answer as of, said in words: `Hospitals answer as of 1 February 2024.`, or with no date, with everything. */
export function worldDateSaid(asOf: string | undefined): string {
  if (asOf === undefined) return "Hospitals answer with everything they hold.";
  return `Hospitals answer as of ${dayInWords(asOf)}.`;
}

/** What a pull answered as of, in words: `Pulled as of 1 February 2024.`; undefined when no date was set. */
export function pulledAsOfSaid(asOf: string | undefined): string | undefined {
  return asOf === undefined ? undefined : `Pulled as of ${dayInWords(asOf)}.`;
}

/** What to tell a person of a connection that ended early, and whether signing in again can help. */
export interface Failure {
  said(name: string): string;
  readonly again: boolean;
}

/**
 * What to tell a person of a connection that ended early, by the `kind` of its `ConnectionFailure`: what happened at
 * the hospital called `name`, and what to do. Never a host, a status or a code. `again` is whether signing in again
 * can help: false for a failure that every try meets the same way.
 */
const FAILURES: Readonly<Record<string, Failure>> = {
  cancelled: {
    said: (name) =>
      `The sign-in at ${name} was cancelled, so nothing was brought in. Sign in again when you are ready.`,
    again: true,
  },
  "state-mismatch": {
    said: (name) =>
      `The sign-in at ${name} did not come back the way it was started, so it was dropped. Sign in again.`,
    again: true,
  },
  "host-not-allowed": {
    said: (name) =>
      `${name}'s address is not one the app will talk to, so nothing was fetched.`,
    again: false,
  },
  "cap-exceeded": {
    said: (name) =>
      `${name}'s record is larger than the app brings in at once, so it stopped. Nothing was brought in.`,
    again: false,
  },
  unauthorized: {
    said: (name) =>
      `${name} did not accept the access token, so the record stopped coming in. Sign in again to carry on.`,
    again: true,
  },
  "retries-exhausted": {
    said: (name) =>
      `${name} did not answer after several tries. Wait a little, then sign in again.`,
    again: true,
  },
  "sign-in-unavailable": {
    said: (name) =>
      `The sign-in at ${name} could not be started, so nothing was brought in. If it keeps happening, the app's sign-in setup needs a look.`,
    again: false,
  },
  "hospital-error": {
    said: (name) =>
      `${name} refused the sign-in or sent something the app cannot read. Sign in again; if it keeps happening, the hospital's side needs a look.`,
    again: true,
  },
};

/**
 * What to say of a failed connection of `kind` at the hospital `name`, as `{ said, again }`; undefined for a kind not
 * known. A surface whose cause differs gives `overrides`, a map of kind to the same `{ said, again }` shape.
 */
export function failureSaid(
  kind: string,
  name: string,
  overrides: Readonly<Record<string, Failure>> = {},
): { said: string; again: boolean } | undefined {
  const row = overrides[kind] ?? FAILURES[kind];
  return row === undefined
    ? undefined
    : { said: row.said(name), again: row.again };
}
