import type { CucumberExpression } from "@cucumber/cucumber-expressions";
import { compared, differences } from "./compare.js";

import type { StatedStep } from "./features.js";
import type { Files } from "./files.js";
import { Graph } from "./graph.js";
import type { Layout } from "./layout.js";
import { MATCHER } from "./matcher.js";
import {
  byCodePoint,
  containedRecordName,
  documentName,
  enteredRecordName,
  findingName,
  recordFromCcdaName,
  recordFromCcdaWithoutIdName,
  recordFromDocumentName,
  recordFromServerName,
} from "./names.js";
import {
  iri,
  literal,
  RDF,
  type Term,
  type Triple,
  written,
  XSD,
} from "./rdf.js";
import { versionsNumbered } from "./references.js";
import type { Replayed } from "./replay.js";
import { idOf } from "./short-references.js";
import { type Row, selected, type Dataset } from "./store.js";
import { CASCADE } from "./step.js";
import type { Happened, ProposalAnswer, Step, ToolsDoor } from "./story.js";
import {
  JUSTIFICATIONS,
  KINDS,
  listed,
  PAV,
  type Person,
  PROV,
  type Words,
} from "./words.js";

const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const FINDING = `${CASCADE}FindingForReview`;
const OA = "http://www.w3.org/ns/oa#";
const NO_LONGER_REACHED_UNDER = `${CASCADE}noLongerReachedUnderRuleListVersion`;
/** Each kind of finding, by its words: its skos:prefLabel. */
const FINDING_KINDS: Readonly<Record<string, string>> = {
  "matcher judgments no longer reached": `${CASCADE}MatcherJudgmentsNoLongerReached`,
  "different result values at one instant": `${CASCADE}DifferentResultValuesAtOneInstant`,
  "different result units at one instant": `${CASCADE}DifferentResultUnitsAtOneInstant`,
};
/** The kinds of finding whose body applies to their targets together, records, read as one row of members. */
const FINDINGS_OF_RECORDS: ReadonlySet<string> = new Set([
  `${CASCADE}DifferentResultValuesAtOneInstant`,
  `${CASCADE}DifferentResultUnitsAtOneInstant`,
]);
const UUID_V4 =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const PREFIXES: Readonly<Record<string, string>> = {
  dct: "http://purl.org/dc/terms/",
  foaf: "http://xmlns.com/foaf/0.1/",
  rdf: RDF,
  rdfs: RDFS,
  xsd: XSD,
  prov: PROV,
  pav: PAV,
  bridge: "https://ns.cascadeprotocol.org/bridge/v1-draft#",
  oa: "http://www.w3.org/ns/oa#",
  cascade: CASCADE,
};

type ReplayedStep = Replayed["steps"][number];

/** What an example's `Then` steps read: the pod as it stood at a step, under a lens. */
export interface Reading {
  readonly store: Dataset;
  readonly replayed: Replayed;
  readonly words: Words;
  readonly person: Person;
  readonly vocabulary: Files;
  /** The feature file's folder. */
  readonly folder: string;
  readonly layout: Layout;
  /** The pod's entries as its store answers them, when the run reads entries from the store (#1124); views otherwise. */
  readonly entries?: EntriesRead;
}

/** The pod's store, which every reading of derived state reads (#1124). */
function entriesOf(reading: Reading): EntriesRead {
  if (reading.entries === undefined)
    throw new Error("this run reads no store, so nothing derived can be read");
  return reading.entries;
}

/** What a run reads of a replayed pod's entries from the pod's store (#1124), in place of the view files. */
export interface EntriesRead {
  /** Each entry of the kind, named as the API names kinds (`allergy`), as its members' IRIs. */
  of(kind: string): Promise<readonly (readonly string[])[]>;
  /** The entry holding the record, or undefined when none does. */
  holding(record: string): Promise<string | undefined>;
  /** What the entry holding the record shows, or undefined when none holds it. */
  shows(record: string): Promise<EntryShows | undefined>;
  /**
   * The exposure the record's member carries in a read that shows it (`include: members`), null when it has none (L5),
   * undefined when no entry holds the record.
   */
  exposureOf(record: string): Promise<
    | {
        readonly start: string;
        readonly startBasis: string;
        readonly end?: string;
        readonly endBasis?: string;
        readonly ongoing?: true;
      }
    | null
    | undefined
  >;
  /** The record's current version, the ladder's pick (C2), or undefined when it has none. */
  current(record: string): Promise<string | undefined>;
  /** Whether the judgment counts under the lens read. */
  counts(judgment: string): Promise<boolean>;
  /** Every judgment that counts under the lens read. */
  counting(): Promise<readonly string[]>;
  /** Each record an entry holds under the lens read, with that entry (cascade:inEntry). */
  memberships(): Promise<readonly (readonly [string, string])[]>;
  /** Whom the record is about, as its current version's patient makes it known (P8): none when no one is known. */
  subjects(record: string): Promise<readonly string[]>;
  /** Whether the matcher judgment has lapsed (M7). */
  lapsed(judgment: string): Promise<boolean>;
  /** The short reference of the thing named, or undefined for a thing with none, or whose reference is a clash's. */
  referenceOf(name: string): Promise<string | undefined>;
  /** What the store's `review` lists: each item's kind and the records or profiles it names. */
  review(): Promise<readonly ReviewLine[]>;
  /** Why the record is in no entry, each reason with what it is left out because of: none when it is in one. */
  leftOut(record: string): Promise<readonly LeftOut[]>;
  /** The arrivals the matcher has not taken (M1), oldest first. */
  notTaken(): Promise<readonly string[]>;
}

/** A reason a record is in no entry, in the vocabulary's terms, and what it is left out because of. */
export interface LeftOut {
  readonly reason: string;
  readonly because: string | null;
}

/** What an entry shows, as the store's entry row holds it: IRIs in full, values as written. */
export interface EntryShows {
  readonly type: string;
  readonly status: string | null;
  readonly criticality: string | null;
  /** An allergy's most severe severity (C6b), as its word; none when no positive member states one. */
  readonly severity: string | null;
  /** Whether a positive member's severity could not be ranked (C6b). */
  readonly severityNotRanked: boolean;
  readonly abatement: string | null;
  /** A medication's start (L4), as written; none for any other kind, or one no member states. */
  readonly started: string | null;
  /** A medication's written day (L4), as written; none for any other kind, or one no member states. */
  readonly written: string | null;
  readonly statusFrom: string | null;
  readonly lead: string;
  /** The entry's own answer to "are you taking this?" (L3), by full names; none when no answer stands. */
  readonly takingAnswer: {
    readonly answer: string;
    readonly saidBy: string;
    readonly at?: string;
    readonly judgment: string;
  } | null;
}

/** One line of the store's review. */
interface ReviewLine {
  readonly kind: string;
  readonly names: readonly string[];
  /** The two bodies of `judge` an unanswered patient profile's item carries. */
  readonly answers?: Readonly<Record<"isMe" | "notMe", ReviewAnswer>>;
}

/** A body of `judge` an item of the review carries, without its `id`. */
interface ReviewAnswer {
  readonly verdict: string;
  readonly subject: string;
  readonly members: readonly string[];
}

/** Each entry of the kind, named as the store's API names kinds, as its members. */
async function entriesOfKind(
  reading: Reading,
  kind: unknown,
): Promise<(readonly string[])[]> {
  return [...(await entriesOf(reading).of(String(kind)))];
}

/** Whether an entry holds the record, as the store answers it. */
async function inAnEntry(reading: Reading, record: string): Promise<boolean> {
  return (await entriesOf(reading).holding(record)) !== undefined;
}

/** Why the pod does not read as the step says, or undefined when it does. */
export type Check = (reading: Reading) => Promise<string | undefined>;

/** An example as its steps compile: whose pod it is, what happens to it, where it is read, and what must hold. */
export interface Compiled {
  person?: Person;
  readonly steps: Step[];
  /** The step the pod is read as it stood after, by its name, and the lens; the last step under everyday otherwise. */
  at?: { readonly index: number; readonly lens: string };
  readonly checks: { readonly text: string; readonly check: Check }[];
  /** How many writers the pod has, 1 until a second starts. */
  writers?: number;
  /** The writer that takes the steps that follow, numbered from 0, the pod's first. */
  writer?: number;
  /** The write step the `it answers` steps after it read, by its name: the last step, if a write, that none of the query steps came after. */
  written?: string;
  /** The query the last `When the query is:` or `When the query {name} is asked` gave, which the `it answers` steps after it read. */
  query?: string;
  /** Whether `When the tools offered a model are listed` came before, and for what door: the pod is then read beside the tools' graphs. */
  toolsListed?: ToolsDoor;
}

export interface Compiling {
  readonly vocabulary: Files;
  readonly people: ReadonlyMap<string, Person>;
  /** Reads a person's reference index, to name a version that arrives. */
  readonly references: (person: Person) => Promise<Graph>;
}

/** What a step does to the example as it compiles; a `Then` step gives what must hold. */
type Act = (
  compiled: Compiled,
  args: readonly unknown[],
  stated: StatedStep,
  compiling: Compiling,
  label: string | undefined,
) => Promise<Check | void> | Check | void;

type Definition = readonly [string, Act];

/** A `Then` phrase: what must hold, made from the step as it compiles. */
const then = (
  expression: string,
  check: (
    args: readonly unknown[],
    stated: StatedStep,
    compiled: Compiled,
  ) => Check,
): Definition => [
  expression,
  (compiled, args, stated) => check(args, stated, compiled),
];

const PARAMETERS: [string, RegExp, (text: string) => unknown][] = [];
const parameter = (
  name: string,
  regexp: RegExp,
  transform: (text: string) => unknown = (text) => text,
): void => {
  PARAMETERS.push([name, regexp, transform]);
};
const unquoted = (text: string): string => text.slice(1, -1);

/** A time as the steps write it, `2026-01-02 at 10:00`, as an xsd:dateTime in UTC. */
function timeOf(text: string): string {
  const found =
    /^(\d{4}-\d{2}-\d{2})(?: at | )(\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?$/.exec(
      text.trim(),
    );
  if (found === null) throw new Error(`"${text}" is no time`);
  return `${found[1]}T${found[2]}${found[3] ?? ":00"}Z`;
}

parameter("person", /[A-Z][a-z]+/);
parameter("someone", /[A-Z][a-z]+/);
parameter(
  "time",
  /\d{4}-\d{2}-\d{2} at \d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?/,
  timeOf,
);
parameter("name", /"[^"]*"/, unquoted);
parameter("step", /that step|that import|that entry|"[^"]*"/);
parameter(
  "steps",
  /that step|"[^"]*"(?:(?:, |, and | and |, or | or )"[^"]*")*/,
);
parameter("count", /no file|1 file|\d+ files/, (text) =>
  text === "no file" ? 0 : Number.parseInt(text, 10),
);
parameter(
  "kind",
  /allergy|condition|immunization|procedure|medication|lab-result|observation|specimen|family-history|encounter|practitioner|patient-profile|variant|variant-interpretation/,
);
parameter("lens", /[a-z]+/);
parameter("writer", /the first writer|the second writer/, (text) =>
  text === "the first writer" ? 0 : 1,
);
/** Words, in which a colon is part of an HGVS expression when a non-space follows it, and the colon ending a step is not. */
const WORDS = /(?:[^:]|:(?=\S))+/;
parameter("record", WORDS);
parameter("records", WORDS);
parameter("judgment", WORDS);

/**
 * The steps a `{step}` or `{steps}` names among those taken: `that step` the last of them, `that import` or
 * `that entry` the last of its kind, and each quoted name the one step so named.
 */
function stepsNamed<T>(
  taken: readonly T[],
  said: string,
  stepOf: (taken: T) => Step,
): T[] {
  const kind = /^that (step|import|entry)$/.exec(said)?.[1];
  if (kind !== undefined) {
    const last = taken.findLast(
      (one) => kind === "step" || stepOf(one).happened.kind === kind,
    );
    if (last === undefined) throw new Error(`no step before this is ${said}`);
    return [last];
  }
  return [...said.matchAll(/"([^"]*)"/g)].map(([, name = ""]) => {
    const found = taken.filter((one) => stepOf(one).name === name);
    if (found.length !== 1)
      throw new Error(
        `the example has ${found.length === 0 ? "no" : String(found.length)} step${found.length === 1 ? "" : "s"} named "${name}"`,
      );
    return found[0] as T;
  });
}

/** The step a `{step}` names, among the steps an example has taken so far. */
const named = (steps: readonly Step[], said: string): Step =>
  stepsNamed(steps, said, (step) => step)[0] as Step;

/** The steps a `{step}` or `{steps}` names, among those the pod is read after. */
const stepsOf = (reading: Reading, said: string): ReplayedStep[] =>
  stepsNamed(reading.replayed.steps, said, ({ step }) => step);

function happen(
  compiled: Compiled,
  label: string | undefined,
  quoted: string | undefined,
  when: string,
  happened: Happened,
  writer = compiled.writer ?? 0,
): void {
  if (compiled.person === undefined)
    throw new Error("the example has no pod: its first step creates one");
  const before = compiled.steps.at(-1)?.when;
  if (before !== undefined && Date.parse(when) < Date.parse(before))
    throw new Error(`${when} is before the step before it, ${before}`);
  const name = label ?? quoted ?? happened.kind.replace("creation", "pod");
  if (!/^[A-Za-z0-9][\w.-]*$/.test(name))
    throw new Error(
      `"${name}" cannot name a step: a step's name is letters, digits, "-", "_" and "."`,
    );
  if (compiled.steps.some((step) => step.name === name))
    throw new Error(`two steps of the example are named "${name}": label one`);
  compiled.steps.push({
    name,
    when,
    happened,
    ...(writer === 0 ? {} : { writer }),
  });
}

/** The writer so numbered, which the pod must have. */
function writerOf(compiled: Compiled, writer: number): number {
  if (writer >= (compiled.writers ?? 1))
    throw new Error("the pod has no second writer: a step starts one first");
  return writer;
}

function table(
  stated: StatedStep,
  columns: readonly string[],
): Record<string, string>[] {
  const [header, ...rows] = stated.table ?? [];
  if (header === undefined) throw new Error("the step has no table");
  const unknown = header.filter((column) => !columns.includes(column));
  if (unknown.length > 0)
    throw new Error(
      `the table has columns this step does not: ${unknown.join(", ")}`,
    );
  return rows.map((row) =>
    Object.fromEntries(
      header.map((column, i) => [column, (row[i] ?? "").trim()]),
    ),
  );
}

const shownTime = (value: string): string =>
  value === ""
    ? ""
    : new Date(Date.parse(value)).toISOString().replace(".000Z", "Z");

const cellTime = (cell: string): string =>
  cell === "" ? "" : shownTime(timeOf(cell));

async function records(reading: Reading, words: string): Promise<string[]> {
  return Promise.all(
    listed(words).map((record) => reading.words.record(record)),
  );
}

/** The rows of a query over the RDF files the steps wrote, `?file` bound to each: none when they wrote none. */
async function inWritten(
  reading: Reading,
  steps: readonly ReplayedStep[],
  projection: string,
  where: string,
): Promise<readonly Row[]> {
  const address = reading.replayed.story.address;
  const files = steps.flatMap(({ wrote }) =>
    wrote
      .filter((path) => reading.layout.isRdf(path))
      .map((path) => `<${address}${path}>`),
  );
  if (files.length === 0) return [];
  return (
    await reading.store.select(
      `SELECT ${projection} WHERE { VALUES ?file { ${files.join(" ")} } ${where} }`,
    )
  ).rows;
}

/** The triples of the RDF files the steps wrote. */
async function wroteGraph(
  reading: Reading,
  steps: readonly ReplayedStep[],
): Promise<Graph> {
  return new Graph(
    (
      await inWritten(reading, steps, "?s ?p ?o", "GRAPH ?file { ?s ?p ?o }")
    ).map(
      (row) => [row.get("s"), row.get("p"), row.get("o")] as unknown as Triple,
    ),
  );
}

/** The vocabulary folder a query step names its query under. */
const QUERIES = "queries/";

const valuesOf = (rows: readonly Row[], variable: string): string[] =>
  rows.map((row) => row.get(variable)?.value ?? "");

const localName = (name: string): string =>
  name.slice(Math.max(name.lastIndexOf("#"), name.lastIndexOf("/")) + 1);

/**
 * A field a table names in words, and the predicates that give it. An entry's field (`entry`) is read from the entry
 * in its view; a record's (`of`) from the record itself or from its current version.
 */
interface Field {
  readonly predicates: readonly string[];
  readonly entry?: true;
  readonly of?: "record" | "version";
  /** The link to the nodes the predicates are read on, when not on the record or version itself. */
  readonly through?: string;
  /** Its values are things, which a cell names in words. */
  readonly thing?: true;
  /** Its values are times, which a cell writes as a step's `{time}`. */
  readonly time?: true;
  /** A value as a cell shows it, when not as itself; undefined leaves it out. */
  readonly shows?: (
    term: Term,
    reading: Reading,
    record: string,
  ) => Promise<string | undefined> | string | undefined;
}

const KIND_OF: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(KINDS).map(([kind, type]) => [type, kind]),
);

const FIELDS: Readonly<Record<string, Field>> = {
  type: {
    predicates: [`${RDF}type`],
    entry: true,
    shows: ({ value }) => localName(value),
  },
  status: {
    predicates: [`${CASCADE}clinicalStatus`, `${CASCADE}workflowStatus`],
    entry: true,
  },
  criticality: {
    predicates: [`${CASCADE}allergyCriticality`],
    entry: true,
    of: "version",
  },
  severity: { predicates: [`${CASCADE}topSeverity`], entry: true },
  "severity not ranked": {
    predicates: [`${CASCADE}topSeverityNotRanked`],
    entry: true,
  },
  "abatement date": { predicates: [`${CASCADE}abatementDate`], entry: true },
  "start date": {
    predicates: [`${CASCADE}medicationUseStartDate`],
    entry: true,
  },
  "written date": {
    predicates: [`${CASCADE}prescriptionWrittenDate`],
    entry: true,
  },
  "status from": {
    predicates: [`${CASCADE}statusFrom`],
    entry: true,
    thing: true,
  },
  "lead member": {
    predicates: [`${CASCADE}leadMember`],
    entry: true,
    thing: true,
  },
  "taking answer": { predicates: [], entry: true },
  "taking answer said by": { predicates: [], entry: true, thing: true },
  "taking answer at": { predicates: [], entry: true, time: true },
  "taking answer judgment": { predicates: [], entry: true, thing: true },
  kind: {
    predicates: [`${RDF}type`],
    of: "record",
    shows: ({ value }) => KIND_OF[value],
  },
  version: {
    predicates: [`${PAV}hasCurrentVersion`],
    of: "record",
    shows: async ({ value }, reading, record) =>
      String((await reading.words.versions(record)).indexOf(value) + 1),
  },
  subject: { predicates: [`${CASCADE}subject`], of: "record", thing: true },
  patient: { predicates: [`${CASCADE}patient`], of: "version", thing: true },
  "subject variant": {
    predicates: [`${CASCADE}subjectVariant`],
    of: "version",
    thing: true,
  },
  "influenced by": {
    predicates: [`${PROV}wasInfluencedBy`],
    of: "version",
    thing: true,
  },
  interpretation: {
    predicates: [`${CASCADE}resultInterpretationCode`],
    of: "version",
    shows: ({ value }) => localName(value),
  },
  "dose text": {
    predicates: [`${CASCADE}dosageText`],
    through: `${CASCADE}structuredDosage`,
    of: "version",
  },
};

const recordField = (words: string): Field | undefined =>
  FIELDS[words]?.of === undefined ? undefined : FIELDS[words];

/** A value as a table's cell shows it: a thing in the words that named it, an IRI or a typed literal written. */
async function shown(
  reading: Reading,
  term: Term,
  field?: Field,
  record = "",
): Promise<string | undefined> {
  if (field?.shows !== undefined) return field.shows(term, reading, record);
  if (term.termType !== "Literal")
    return field?.thing ? reading.words.shown(term.value) : `<${term.value}>`;
  return term.datatype.value === `${XSD}date` ||
    term.datatype.value === `${XSD}string` ||
    term.datatype.value === `${RDF}langString`
    ? term.value
    : `${term.value}^^<${term.datatype.value}>`;
}

/** A cell of a field, as `shown` would show the value it names. */
const cellShown = async (
  reading: Reading,
  cell: string,
  field: Field | undefined,
): Promise<string> =>
  field?.thing
    ? reading.words.shown(await reading.words.thing(cell))
    : field?.time
      ? cellTime(cell)
      : cell;

/** A property of a version named in words: `verification status` names any property whose local name is `verificationStatus`. */
const propertyOf = (words: string): string =>
  words.replace(/ ([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** Every statement `subject` makes in the story's pod, each as the property and its value. */
function statementsOf(
  reading: Reading,
  subject: string,
): Promise<(readonly [string, string])[]> {
  return selected(
    reading.store,
    `SELECT DISTINCT ?p ?o WHERE { GRAPH ?file { <${subject}> ?p ?o }
      FILTER (STRSTARTS(STR(?file), "${reading.replayed.story.address}")) }`,
  ).then((rows) => rows.map(([p, o]) => [p ?? "", o ?? ""] as const));
}

/**
 * The values of a version's field, as a revision table's cell shows them: sorted, comma-joined. A field that names a path,
 * `reaction / reaction manifestation text`, is read from the version through each link to the nodes it reaches, and the
 * last name is the value read on them: the version, then the link, then the value.
 */
async function fieldOf(
  reading: Reading,
  version: string,
  field: string,
): Promise<string> {
  const path = field.split("/").map((name) => propertyOf(name.trim()));
  const wanted = path.pop() ?? "";
  let subjects = [version];
  for (const link of path) {
    const reached = new Set<string>();
    for (const subject of subjects)
      for (const [p, o] of await statementsOf(reading, subject))
        if (localName(p) === link) reached.add(o);
    subjects = [...reached];
  }
  const values: string[] = [];
  for (const subject of subjects)
    for (const [p, o] of await statementsOf(reading, subject))
      if (localName(p) === wanted) values.push(o);
  return values.sort().join(", ");
}

/** The columns of a revision table that name a version's fields. */
const fieldsOf = (stated: StatedStep, fixed: readonly string[]): string[] =>
  (stated.table?.[0] ?? [])
    .map((cell) => cell.trim())
    .filter((column) => !fixed.includes(column));

const expectedFields = (
  row: Record<string, string>,
  fields: readonly string[],
): string =>
  fields
    .map((field) =>
      (row[field] ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value !== "")
        .sort()
        .join(", "),
    )
    .map((cell) => ` | ${cell}`)
    .join("");

/** Each revision of the record: when it arrived, the number of the version it sets, the version's fields, and when the one it follows arrived. */
async function revisionsOf(
  reading: Reading,
  record: string,
  fields: readonly string[],
): Promise<string[]> {
  const versions = await reading.words.versions(record);
  const rows: string[] = [];
  for (const [, version, at, after] of await selected(
    reading.store,
    `SELECT ?revision ?version ?at ?after WHERE {
        ?revision <${CASCADE}revisionOf> <${record}> ; <${CASCADE}version> ?version ; <${PROV}generatedAtTime> ?at .
        OPTIONAL { ?revision <${PROV}wasRevisionOf> ?previous . ?previous <${PROV}generatedAtTime> ?after }
      }`,
  )) {
    let shown = "";
    for (const field of fields)
      shown += ` | ${await fieldOf(reading, version ?? "", field)}`;
    rows.push(
      `${shownTime(at ?? "")} | ${versions.indexOf(version ?? "") + 1}${shown} | ${shownTime(after ?? "")}`,
    );
  }
  return rows;
}

/** The revisions of the record named, or of each record the table's `record` column names, are the table's. */
function revisionsAre(stated: StatedStep, named?: string): Check {
  const fixed = [
    ...(named === undefined ? ["record"] : []),
    "arrived",
    "version",
    "after",
  ];
  const fields = fieldsOf(stated, fixed);
  const rows = table(stated, [...fixed, ...fields]);
  const of = (words: string, row: string): string =>
    named === undefined ? `${words} | ${row}` : row;
  return async (reading) => {
    const found: string[] = [];
    for (const words of named === undefined
      ? new Set(rows.map((row) => row.record ?? ""))
      : [named]) {
      const record = await reading.words.record(words);
      found.push(
        ...(await revisionsOf(reading, record, fields)).map((row) =>
          of(words, row),
        ),
      );
    }
    return compared(
      rows.map((row) =>
        of(
          row.record ?? "",
          `${cellTime(row.arrived ?? "")} | ${row.version ?? ""}${expectedFields(row, fields)} | ${cellTime(row.after ?? "")}`,
        ),
      ),
      found,
    );
  };
}

const MATCHER_JUDGMENTS = `SELECT ?judgment ?justification ?member ?under ?used ?rule WHERE {
  ?judgment <${PROV}wasAttributedTo> <${MATCHER}> ; <${CASCADE}verdict> <${CASCADE}Same> ;
    <${CASCADE}justification> ?justification ; <${PROV}hadMember> ?member .
  OPTIONAL { ?judgment <${CASCADE}matcherRule> ?rule }
  OPTIONAL { ?assertion <${CASCADE}assertedJudgment> ?judgment ; <${CASCADE}assertedUnderRuleListVersion> ?under }
  OPTIONAL { ?judgment <${PROV}wasDerivedFrom> ?used }
}`;

interface Judged {
  readonly name: string;
  readonly justification: string;
  /** The matcher rule terms the matcher judgment cites. */
  readonly rules: Set<string>;
  readonly members: Set<string>;
  /** The rule list versions the matcher judgment is asserted under. */
  readonly assertedUnder: Set<string>;
  readonly used: Set<string>;
}

async function matcherJudgments(store: Dataset): Promise<Judged[]> {
  const found = new Map<string, Judged>();
  for (const [name, justification, member, under, used, rule] of await selected(
    store,
    MATCHER_JUDGMENTS,
  )) {
    const judged =
      found.get(name ?? "") ??
      ({
        name: name ?? "",
        justification: justification ?? "",
        rules: new Set(),
        members: new Set(),
        assertedUnder: new Set(),
        used: new Set(),
      } satisfies Judged);
    judged.members.add(member ?? "");
    if (under) judged.assertedUnder.add(under);
    if (used) judged.used.add(used);
    if (rule) judged.rules.add(rule);
    found.set(judged.name, judged);
  }
  return [...found.values()];
}

const JUSTIFIED = Object.fromEntries(
  Object.entries(JUSTIFICATIONS).map(([words, name]) => [name, words]),
);

/** A judgment as a row of the judgments table, in the columns the table gives. */
function judgmentRow(
  reading: Reading,
  judged: Judged,
  columns: readonly string[],
): string {
  const sorted = (names: Iterable<string>): string =>
    [...names]
      .map((name) => reading.words.shown(name))
      .sort()
      .join(", ");
  return columns
    .map((column) => {
      switch (column) {
        case "justification":
          return JUSTIFIED[judged.justification] ?? `<${judged.justification}>`;
        case "members":
          return sorted(judged.members);
        case "asserted under":
          return sorted(judged.assertedUnder);
        case "used":
          return sorted(judged.used);
        case "inputs":
          return [
            "cascade:MatcherJudgmentNamingRule",
            ...[MATCHER, ...judged.rules, judged.justification].map(termShown),
            `(${[...judged.members].sort(byCodePoint).join(", ")})`,
            `(${[...judged.used].sort(byCodePoint).join(", ")})`,
          ].join(", ");
        case "name":
          return judged.name;
        default:
          return "";
      }
    })
    .join(" | ");
}

async function expectedJudgmentRow(
  reading: Reading,
  row: Record<string, string>,
  columns: readonly string[],
): Promise<string> {
  const things = async (
    cell: string,
    as: (words: string) => Promise<string>,
  ): Promise<string> =>
    (
      await Promise.all(
        listed(cell).map(async (words) => reading.words.shown(await as(words))),
      )
    )
      .sort()
      .join(", ");
  const cells: string[] = [];
  for (const column of columns) {
    const cell = row[column] ?? "";
    if (column === "justification") {
      if (JUSTIFICATIONS[cell] === undefined)
        throw new Error(`"${cell}" is no justification`);
      cells.push(cell);
    } else if (column === "members")
      cells.push(await things(cell, (words) => reading.words.record(words)));
    else if (column === "used" || column === "asserted under")
      cells.push(await things(cell, (words) => reading.words.thing(words)));
    else cells.push(cell);
  }
  return cells.join(" | ");
}

const RETRACTION_COLUMNS = ["justification", "members", "inputs", "name"];

const FINDING_COLUMNS = ["kind", "under", "justification", "members", "name"];

const JUDGMENT_COLUMNS = [
  "justification",
  "members",
  "asserted under",
  "used",
  "inputs",
  "name",
];

/**
 * How the judgments found differ from the table's: first everything but the names, the inputs among it, then the names,
 * so a wrong input and a wrong hash each fail with their own message.
 */
async function comparedJudgments(
  reading: Reading,
  rows: readonly Record<string, string>[],
  found: readonly Judged[],
  columns: readonly string[],
): Promise<string | undefined> {
  const unnamed = columns.filter((column) => column !== "name");
  const before = compared(
    await Promise.all(
      rows.map((row) => expectedJudgmentRow(reading, row, unnamed)),
    ),
    found.map((judged) => judgmentRow(reading, judged, unnamed)),
  );
  if (before !== undefined || unnamed.length === columns.length) return before;
  const names = compared(
    await Promise.all(
      rows.map((row) => expectedJudgmentRow(reading, row, columns)),
    ),
    found.map((judged) => judgmentRow(reading, judged, columns)),
  );
  return names === undefined
    ? undefined
    : `each judgment is as the table says but its name:
${names}`;
}

/** The matcher's judgments holding any of the records named are the table's rows, in its columns. */
const judgmentsHolding =
  (
    words: string,
    rows: readonly Record<string, string>[],
    columns: readonly string[],
  ): Check =>
  async (reading) => {
    const held = new Set(await records(reading, words));
    const found = (await matcherJudgments(reading.store)).filter((judged) =>
      [...judged.members].some((member) => held.has(member)),
    );
    return comparedJudgments(reading, rows, found, columns);
  };

function cellTerm(
  cell: string,
  prefixes: Readonly<Record<string, string>>,
): Term | undefined {
  const iriCell = /^<([^>]*)>$/.exec(cell);
  if (iriCell) return iri(iriCell[1] ?? "");
  const literalCell =
    /^"((?:[^"\\]|\\.)*)"(?:\^\^(?:<([^>]+)>|([A-Za-z][\w-]*):(\S*))|@([a-zA-Z-]+))?$/.exec(
      cell,
    );
  if (literalCell) {
    const [, text = "", full, prefix, local, language] = literalCell;
    const value = text.replace(/\\(.)/g, "$1");
    if (language !== undefined) return literal(value, { language });
    if (full !== undefined) return literal(value, full);
    if (prefix !== undefined) {
      const base = prefixes[prefix];
      if (base === undefined)
        throw new Error(`${prefix}: is no prefix the query declares`);
      return literal(value, base + (local ?? ""));
    }
    return literal(value);
  }
  if (/^(true|false)$/.test(cell)) return literal(cell, `${XSD}boolean`);
  if (/^-?\d+$/.test(cell)) return literal(cell, `${XSD}integer`);
  if (/^-?\d+\.\d+$/.test(cell)) return literal(cell, `${XSD}decimal`);
  const prefixed = /^([A-Za-z][\w-]*):(\S*)$/.exec(cell);
  if (prefixed) {
    const base = prefixes[prefixed[1] ?? ""];
    if (base !== undefined) return iri(base + (prefixed[2] ?? ""));
  }
  return undefined;
}

/** The query, refused unless it is a SELECT: an answer is rows. */
function selectOnly(query: string): string {
  const prologue =
    /^(?:\s+|#[^\n]*|BASE\s*<[^>]*>|PREFIX\s+[\w-]*:\s*<[^>]*>)*/i;
  if (!/^SELECT\b/i.test(query.replace(prologue, "")))
    throw new Error("the query is no SELECT: an answer is rows");
  return query;
}

async function queryAnswers(
  reading: Reading,
  query: string,
  stated: StatedStep,
  none: boolean,
): Promise<string | undefined> {
  const declared = new Map(
    [...query.matchAll(/PREFIX\s+([\w-]*):\s*<([^>]*)>/gi)].map(
      ([, prefix = "", base = ""]) => [prefix, base],
    ),
  );
  const prefixes = { ...PREFIXES, ...Object.fromEntries(declared) };
  const found = await reading.store.select(
    Object.entries(PREFIXES)
      .filter(([prefix]) => !declared.has(prefix))
      .map(
        ([prefix, base]) => `PREFIX ${prefix}: <${base}>
`,
      )
      .join("") + query,
  );
  const [header = [], ...rows] = none
    ? [found.variables]
    : (stated.table ?? []);
  const expected = await expectedRows(reading, header, rows, prefixes);
  const why = differences({ variables: header, rows: expected }, found);
  if (why === undefined) return undefined;
  return shownIn(reading, why);
}

/** The rows a table gives, each cell a Turtle term or a thing in words, an empty cell leaving its variable unbound. */
async function expectedRows(
  reading: Reading,
  header: readonly string[],
  rows: readonly (readonly string[])[],
  prefixes: Readonly<Record<string, string>>,
): Promise<Row[]> {
  const expected: Row[] = [];
  for (const row of rows) {
    const terms = new Map<string, Term>();
    for (const [i, variable] of header.entries()) {
      const cell = (row[i] ?? "").trim();
      if (cell === "") continue;
      terms.set(
        variable,
        cellTerm(cell, prefixes) ?? iri(await reading.words.thing(cell)),
      );
    }
    expected.push(terms);
  }
  return expected;
}

/** What a write answered as rows, one for each item of the list it holds, and compared with the table. */
async function writeAnswers(
  reading: Reading,
  name: string,
  stated: StatedStep,
  none: boolean,
): Promise<string | undefined> {
  const done = reading.replayed.steps.find(({ step }) => step.name === name);
  if (done?.answered === undefined) return `${name} answered nothing`;
  const { answer, named } = done.answered;
  if (done.step.happened.kind === "look")
    return compareRows(
      reading,
      stated,
      none,
      ((answer.sources ?? []) as { patients?: Record<string, unknown>[] }[])
        .flatMap(({ patients = [] }) => patients)
        .map(
          (patient) =>
            new Map(
              Object.entries(patient).map(([k, v]) => [k, literal(String(v))]),
            ),
        ),
    );
  const listed = ["records", "invalid"].find((key) =>
    Array.isArray(answer[key]),
  );
  const term = (key: string, value: unknown): Term =>
    typeof value === "boolean" || key === "refused"
      ? literal(String(key === "refused" ? true : value), `${XSD}boolean`)
      : typeof value === "number"
        ? literal(String(value), `${XSD}integer`)
        : typeof value === "string" && named[value] !== undefined
          ? iri(named[value])
          : literal(String(value));
  const own = Object.entries(answer).filter(([key]) => key !== listed);
  const found: Row[] = (
    listed === undefined ? [undefined] : (answer[listed] as unknown[])
  ).map((item) => {
    const row = new Map<string, Term>(own.map(([k, v]) => [k, term(k, v)]));
    if (listed === "invalid" || listed === "records")
      for (const [k, v] of Object.entries(item as object))
        row.set(k, term(k, v));
    return row;
  });
  return compareRows(reading, stated, none, found);
}

/** The rows an answer gives, against the step's table, or against none. */
async function compareRows(
  reading: Reading,
  stated: StatedStep,
  none: boolean,
  found: Row[],
): Promise<string | undefined> {
  const variables = [...new Set(found.flatMap((row) => [...row.keys()]))];
  const [header = variables, ...rows] = none
    ? [variables]
    : (stated.table ?? []);
  const unnamed = variables.filter((key) => !header.includes(key));
  if (unnamed.length > 0)
    return `the answer holds ${unnamed.join(", ")}, which the table has no column for`;
  const why = differences(
    {
      variables: header,
      rows: await expectedRows(reading, header, rows, PREFIXES),
    },
    { variables: header, rows: found },
  );
  return why === undefined ? undefined : shownIn(reading, why);
}

/** The IRIs of a message, each with the thing it names in words where the pod knows it by them. */
function shownIn(reading: Reading, why: string): string {
  return why.replace(/<([^>]+)>/g, (whole, name: string) => {
    const shown = reading.words.shown(name);
    return shown === whole ? whole : `${shown} ${whole}`;
  });
}

/** A vocabulary term as a feature's cells write it, `cascade:` and its local name. */
const termShown = (iri: string): string =>
  iri.startsWith(CASCADE) ? `cascade:${iri.slice(CASCADE.length)}` : iri;

/** The record name rules a `these are named:` table gives inputs to, by the rule term's local name. */
const RECORD_RULES: Readonly<
  Record<string, (inputs: readonly string[]) => Promise<string>>
> = {
  RecordFromServerNamingRule: ([base = "", type = "", id = ""]) =>
    recordFromServerName(base, type, id),
  RecordFromDocumentNamingRule: ([document = "", selector = ""]) =>
    recordFromDocumentName(document, selector),
  RecordFromCcdaNamingRule: ([
    cr = "",
    ce = "",
    pr = "",
    pe = "",
    er = "",
    ee = "",
  ]) =>
    recordFromCcdaName({
      custodian: { root: cr, extension: ce },
      patient: { root: pr, extension: pe },
      entry: { root: er, extension: ee },
    }),
  RecordFromCcdaWithoutIdNamingRule: ([
    cr = "",
    ce = "",
    pr = "",
    pe = "",
    entryClass = "",
    key = "",
    members = "",
  ]) =>
    recordFromCcdaWithoutIdName({
      custodian: { root: cr, extension: ce },
      patient: { root: pr, extension: pe },
      entryClass: entryClass.replace(/^cascade:/, CASCADE),
      keyFingerprint: key,
      membersFingerprint: members,
    }),
  ContainedRecordNamingRule: ([container = "", versionId = "", id = ""]) =>
    containedRecordName(container, { versionId }, id),
  EnteredRecordNamingRule: ([session = "", position = ""]) =>
    enteredRecordName(session, Number(position)),
};

/**
 * Whether the inputs a record is named from, its rule first, give the name; an entered record's session must also be
 * the session its first revision came from, which the pod holds where the position reaches it only through the name.
 */
async function recordInputs(
  reading: Reading,
  words: string,
  inputs: string,
  name: string,
): Promise<string | undefined> {
  const [rule = "", ...given] = inputs.split(", ");
  const named = RECORD_RULES[rule.replace(/^cascade:/, "")];
  if (named === undefined) return `"${rule}" is no record naming rule`;
  if (rule.endsWith("EnteredRecordNamingRule")) {
    const record = await reading.words.record(words);
    const [first] = await selected(
      reading.store,
      `SELECT ?session WHERE { ?revision <${CASCADE}revisionOf> <${record}> ; <${PROV}wasGeneratedBy> ?session .
        FILTER NOT EXISTS { ?revision <${PROV}wasRevisionOf> ?earlier } }`,
    );
    if (first?.[0] !== given[0])
      return `its entry's session is ${first?.[0] ?? "none"}, not ${given[0] ?? ""}`;
  }
  const computed = await named(given);
  return computed === name
    ? undefined
    : `its inputs give ${computed}, not ${name}`;
}

/** The entry holding the record shows the table's fields; with `only`, nothing else but its members. */
const entryShows =
  (only: boolean) =>
  ([words]: readonly unknown[], stated: StatedStep): Check => {
    const rows = table(stated, ["field", "value"]);
    for (const row of rows)
      if (FIELDS[row.field ?? ""]?.entry === undefined)
        throw new Error(`"${row.field ?? ""}" is no field of an entry`);
    return async (reading) => {
      const record = await reading.words.record(words as string);
      return storeEntryShows(reading, entriesOf(reading), record, rows, only);
    };
  };

/** An entry's fields, as the store's entry row holds them, compared with a table of fields and values. */
async function storeEntryShows(
  reading: Reading,
  entries: EntriesRead,
  record: string,
  rows: readonly Readonly<Record<string, string | undefined>>[],
  only: boolean,
): Promise<string | undefined> {
  const shows = await entries.shows(record);
  if (shows === undefined) return `0 entries hold ${record}`;
  // A cell names a thing in words before the thing is read back as those words.
  const named = new Set(rows.map((row) => row.field ?? ""));
  const expected: string[] = [];
  for (const row of rows)
    if (
      (row.value ?? "") !== "" &&
      !(row.field === "taking answer" && row.value === "none")
    )
      expected.push(
        `${row.field ?? ""} | ${await cellShown(reading, row.value ?? "", FIELDS[row.field ?? ""])}`,
      );
  const values: Readonly<Record<string, string | null>> = {
    type: localName(shows.type),
    status: shows.status,
    criticality: shows.criticality,
    severity: shows.severity,
    "severity not ranked": shows.severityNotRanked ? "true" : null,
    "abatement date": shows.abatement,
    "start date": shows.started,
    "written date": shows.written,
    "status from":
      shows.statusFrom === null ? null : reading.words.shown(shows.statusFrom),
    "lead member": reading.words.shown(shows.lead),
    "taking answer": shows.takingAnswer?.answer ?? null,
    "taking answer said by":
      shows.takingAnswer === null
        ? null
        : reading.words.shown(shows.takingAnswer.saidBy),
    "taking answer at":
      shows.takingAnswer?.at === undefined
        ? null
        : shownTime(shows.takingAnswer.at),
    "taking answer judgment":
      shows.takingAnswer === null
        ? null
        : reading.words.shown(shows.takingAnswer.judgment),
  };
  const found = Object.entries(values)
    .filter(([, value]) => value !== null && value !== "")
    .filter(([field]) =>
      only ? field !== "type" || named.has(field) : named.has(field),
    )
    .map(([field, value]) => `${field} | ${String(value)}`);
  return compared(expected, found);
}

/** A body of `judge`, by what it says apart from its `id`. */
const bodyShown = ({ verdict, subject, members }: ReviewAnswer): string =>
  JSON.stringify([verdict, subject, members]);

/**
 * The store's review lines, as `needs | records` with the records in words, sorted: those of the kinds the table names,
 * of the one kind named, or all of them when the step names none.
 */
const reviewLists =
  (said: "table" | "kind" | "nothing") =>
  ([kind]: readonly unknown[], stated: StatedStep): Check => {
    const rows = said === "table" ? table(stated, ["needs", "records"]) : [];
    const kinds =
      said === "table"
        ? new Set(rows.map((row) => row.needs ?? ""))
        : said === "kind"
          ? new Set([String(kind)])
          : undefined;
    return async (reading) => {
      if (reading.entries === undefined)
        return "the review is read from the pod's store, which this run does not keep";
      const expected: string[] = [];
      for (const row of rows) {
        const names = await Promise.all(
          listed(row.records ?? "").map(async (words) =>
            reading.words.shown(await reading.words.thing(words)),
          ),
        );
        expected.push(`${row.needs ?? ""} | ${names.sort().join(", ")}`);
      }
      const found = (await reading.entries.review())
        .filter((line) => kinds === undefined || kinds.has(line.kind))
        .map(
          ({ kind, names }) =>
            `${kind} | ${names
              .map((name) => reading.words.shown(name))
              .sort()
              .join(", ")}`,
        );
      return compared(expected, found);
    };
  };

/** The arrivals the matcher has not taken are those of the steps named, each by the act it performed. */
const stillToTake =
  (said?: string): Check =>
  async (reading) => {
    const expected =
      said === undefined
        ? []
        : stepsOf(reading, said).map(({ step }) => step.name);
    const byAct = new Map(
      reading.replayed.steps.map(({ step, activity }) => [activity, step.name]),
    );
    const found = (await entriesOf(reading).notTaken()).map(
      (arrival) => byAct.get(arrival) ?? arrival,
    );
    return compared(expected, found);
  };

/** A random import's or entry session's name: the one activity that step wrote matching the pattern is a v4 UUID. */
const newRandomUuid = (pattern: string) => (): Check => async (reading) => {
  const activities = valuesOf(
    await inWritten(
      reading,
      stepsOf(reading, "that step"),
      "DISTINCT ?activity",
      `GRAPH ?file { ${pattern} }`,
    ),
    "activity",
  );
  if (activities.length !== 1)
    return `the step wrote ${activities.length} of them`;
  const [name] = activities as [string];
  return UUID_V4.test(name) ? undefined : `${name} is no version 4 urn:uuid:`;
};

const readAfter: Act = (compiled, [said, lens]) => {
  compiled.at = {
    index: compiled.steps.lastIndexOf(named(compiled.steps, said as string)),
    lens: (lens as string | undefined) ?? "everyday",
  };
};

/** An import of what the person holds at `downloads/<name>`: a downloaded file, or a saved pull's folder. */
const importDownloaded: Act = (
  compiled,
  [name, when],
  _stated,
  _compiling,
  label,
) => {
  const step = label ?? (name as string);
  happen(compiled, label, name as string, when as string, {
    kind: "import",
    export: `downloads/${String(name)}`,
    converted: `bridge/${step}`,
  });
};

/** A model's proposal `proposals/<name>.ttl` makes, which the person answers so. */
const proposes =
  (answer: ProposalAnswer): Act =>
  (compiled, [name, someone, when], _stated, _compiling, label) => {
    happen(compiled, label, name as string, when as string, {
      kind: "proposal",
      file: `proposals/${String(name)}.ttl`,
      answer,
      ...byUnlessSubject(compiled, someone),
    });
  };

/** `{by}` for a step a related person takes, nothing for the subject. */
const byUnlessSubject = (
  compiled: Compiled,
  someone: unknown,
): { by?: string } =>
  someone === compiled.person?.name ? {} : { by: someone as string };

/** The calls a write's body is made to, by the first word of its file's name. */
const WRITE_CALLS = ["enter", "judge", "annotate", "retract"];

const DEFINITIONS: Definition[] = [
  // Given and When: what happened.
  [
    "a new pod for {person} on {time}",
    (compiled, [name, when], _stated, { people }, label) => {
      const person = people.get(name as string);
      if (person === undefined)
        throw new Error(`people.ttl names no ${String(name)}`);
      if (compiled.person !== undefined)
        throw new Error("the example has a pod already");
      compiled.person = person;
      happen(compiled, label, undefined, when as string, { kind: "creation" });
    },
  ],
  [
    "the export {name} is imported on {time}",
    (compiled, [name, when], _stated, _compiling, label) => {
      const step = label ?? (name as string);
      happen(compiled, label, name as string, when as string, {
        kind: "import",
        export: `downloads/${String(name)}/apple_health_export`,
        converted: `bridge/${step}`,
      });
    },
  ],
  ["the download {name} is imported on {time}", importDownloaded],
  ["the pull {name} is imported on {time}", importDownloaded],
  ...[
    "the download {name} is looked at for its patients",
    "the pull {name} is looked at for its patients",
  ].map((expression): Definition => [
    expression,
    (compiled, [name], _stated, _compiling, label) => {
      happen(
        compiled,
        label,
        name as string,
        compiled.steps.at(-1)?.when ?? "",
        { kind: "look", export: `downloads/${String(name)}` },
      );
      compiled.written = label ?? (name as string);
      compiled.query = undefined;
    },
  ]),
  [
    "the connect {name} is made on {time}",
    (compiled, [name, when], _stated, _compiling, label) => {
      happen(compiled, label, name as string, when as string, {
        kind: "connect",
        folder: `connects/${String(name)}`,
      });
    },
  ],
  [
    "{someone} enters {name} on {time}",
    (compiled, [someone, name, when], _stated, _compiling, label) => {
      happen(compiled, label, name as string, when as string, {
        kind: "entry",
        file: `entries/${String(name)}.ttl`,
        ...byUnlessSubject(compiled, someone),
      });
    },
  ],
  [
    "{someone} runs {person}'s pod",
    (compiled, [someone, owner], _stated, _compiling, label) => {
      if (owner !== compiled.person?.name)
        throw new Error(`the example's pod is not ${String(owner)}'s`);
      happen(compiled, label, undefined, compiled.steps.at(-1)?.when ?? "", {
        kind: "runs",
        ...(someone === owner ? {} : { person: someone as string }),
      });
    },
  ],
  ...[
    [`{someone} writes {name} on {time}`, false],
    [`an app writes {name} with no requesting person on {time}`, true],
  ].map(([expression, nobody]): Definition => [
    expression as string,
    (compiled, args, _stated, _compiling, label) => {
      const [someone, name, when] = nobody ? [undefined, ...args] : args;
      const call = /^[a-z]+/.exec(String(name))?.[0] ?? "";
      if (!WRITE_CALLS.includes(call))
        throw new Error(
          `"${String(name)}" is no call: a write's name begins with ${WRITE_CALLS.join(", ")} or ${"retract"}`,
        );
      happen(compiled, label, name as string, when as string, {
        kind: "write",
        file: `writes/${String(name)}.json`,
        call,
        ...(nobody
          ? { nobody: true as const }
          : byUnlessSubject(compiled, someone)),
      });
      compiled.written = label ?? (name as string);
      compiled.query = undefined;
    },
  ]),
  ...[
    ["judgment", "judgments"],
    ["note", "annotations"],
  ].map(([thing, folder]): Definition => [
    `{someone} files the ${thing} {name} on {time}`,
    (compiled, [someone, name, when], _stated, _compiling, label) => {
      happen(compiled, label, name as string, when as string, {
        kind: "judgment",
        file: `${folder}/${String(name)}.ttl`,
        ...byUnlessSubject(compiled, someone),
      });
    },
  ]),
  [
    `{someone} keeps the message {name} on {time}`,
    (compiled, [someone, name, when], _stated, _compiling, label) => {
      happen(compiled, label, name as string, when as string, {
        kind: "message",
        file: `messages/${String(name)}.ttl`,
        ...byUnlessSubject(compiled, someone),
      });
    },
  ],
  [
    "version {name} of {name} arrives on {time}",
    async (
      compiled,
      [version, series, when],
      _stated,
      { references },
      label,
    ) => {
      if (compiled.person === undefined)
        throw new Error("the example has no pod");
      const found = versionsNumbered(
        await references(compiled.person),
        series as string,
        version as string,
      );
      if (found.length !== 1)
        throw new Error(
          `references.ttl lists no version "${String(version)}" of "${String(series)}"`,
        );
      happen(compiled, label, undefined, when as string, {
        kind: "reference",
        name: found[0] ?? "",
      });
    },
  ],
  [
    "the matcher runs on the records of {step} on {time}",
    (compiled, [said, when], _stated, _compiling, label) => {
      happen(compiled, label, undefined, when as string, {
        kind: "matcher",
        takes: named(compiled.steps, said as string).name,
      });
    },
  ],
  [
    "the pod is opened with the tables {name} on {time}",
    (compiled, [name, when], _stated, _compiling, label) => {
      happen(compiled, label, name as string, when as string, {
        kind: "open",
        tables: `tables/${String(name)}/`,
      });
    },
  ],
  [
    "the matcher rechecks on {time}",
    (compiled, [when], _stated, _compiling, label) => {
      happen(compiled, label ?? "recheck", undefined, when as string, {
        kind: "matcher",
      });
    },
  ],
  [
    "a second writer of the pod",
    (compiled, _args, _stated, _compiling, label) => {
      if ((compiled.writers ?? 1) > 1)
        throw new Error("the pod has a second writer already");
      const when = compiled.steps.at(-1)?.when;
      if (when === undefined)
        throw new Error("the example has no pod: its first step creates one");
      compiled.writers = 2;
      happen(compiled, label, undefined, when, { kind: "writer" }, 1);
    },
  ],
  [
    "the steps that follow are {writer}'s",
    (compiled, [writer]) => {
      compiled.writer = writerOf(compiled, writer as number);
    },
  ],
  [
    "{writer} receives the files of {writer} on {time}",
    (compiled, [to, from, when], _stated, _compiling, label) => {
      const receiver = writerOf(compiled, to as number);
      const sender = writerOf(compiled, from as number);
      if (receiver === sender)
        throw new Error("a writer receives the files of another writer");
      happen(
        compiled,
        label,
        undefined,
        when as string,
        { kind: "sync", from: sender },
        receiver,
      );
      compiled.writer = receiver;
    },
  ],
  [
    "{writer} receives the files of {writer} and the file {name} put in them on {time}",
    (compiled, [to, from, name, when], _stated, _compiling, label) => {
      const receiver = writerOf(compiled, to as number);
      const sender = writerOf(compiled, from as number);
      if (receiver === sender)
        throw new Error("a writer receives the files of another writer");
      happen(
        compiled,
        label,
        undefined,
        when as string,
        { kind: "sync", from: sender, file: `judgments/${String(name)}.ttl` },
        receiver,
      );
      compiled.writer = receiver;
    },
  ],
  [
    "the tools offered a model are listed",
    (compiled) => {
      compiled.toolsListed = { canAsk: true };
    },
  ],
  [
    "the tools offered a model through a door that cannot ask are listed",
    (compiled) => {
      compiled.toolsListed = { canAsk: false };
    },
  ],
  ["a model proposes {name} and {someone} says yes on {time}", proposes("yes")],
  ["a model proposes {name} and {someone} says no on {time}", proposes("no")],
  [
    "a model proposes {name} and {someone} dismisses the question on {time}",
    proposes("dismissed"),
  ],
  [
    "a model proposes {name} and {someone} leaves the question unanswered on {time}",
    proposes("unanswered"),
  ],
  ["the pod is read as it stood after {step}", readAfter],
  [
    "the pod is read as it stood after {step}, under the {lens} lens",
    readAfter,
  ],
  [
    "the query is:",
    (compiled, _args, stated) => {
      if (stated.docString === undefined)
        throw new Error("the step gives no query beneath it");
      compiled.query = selectOnly(stated.docString);
      compiled.written = undefined;
    },
  ],
  [
    "the query {name} is asked",
    async (compiled, [name], _stated, { vocabulary }) => {
      const path = `${QUERIES}${String(name)}`;
      const bytes = await vocabulary.read(path);
      if (bytes === undefined)
        throw new Error(`the vocabulary has no query ${path}`);
      compiled.query = selectOnly(new TextDecoder().decode(bytes));
      compiled.written = undefined;
    },
  ],

  // Then: what the pod holds.
  then("{steps} wrote {count}", ([said, count]) => async (reading) => {
    const wrong = stepsOf(reading, said as string)
      .filter(({ wrote }) => wrote.length !== count)
      .map(
        ({ step, wrote }) =>
          `${step.name} wrote ${wrote.length} files: ${wrote.join(", ")}`,
      );
    return wrong.length === 0 ? undefined : wrong.join("\n");
  }),
  then("that step is refused", () => async (reading) => {
    const [last] = stepsOf(reading, "that step");
    return last?.refused === undefined
      ? `${last?.step.name ?? "the step"} was not refused`
      : undefined;
  }),
  then(
    "the pod holds no revision",
    () =>
      async ({ store }) =>
        (await store.ask(`ASK { ?revision a <${CASCADE}Revision> }`))
          ? "the pod holds a revision"
          : undefined,
  ),
  then(
    "no file that {steps} wrote names {record}",
    ([said, words]) =>
      async (reading) => {
        const record = await reading.words.record(words as string);
        const naming = valuesOf(
          await inWritten(
            reading,
            stepsOf(reading, said as string),
            "DISTINCT ?file",
            `GRAPH ?file { { <${record}> ?p ?o } UNION { ?s ?p <${record}> } }`,
          ),
          "file",
        );
        return naming.length === 0
          ? undefined
          : `named in ${naming.join(", ")}`;
      },
  ),
  then(
    "the pod neither names nor stores the document {name}",
    ([path]) =>
      async (reading) => {
        const file = `${reading.person.folder}/downloads/${String(path)}`;
        const bytes = await reading.vocabulary.read(file);
        if (bytes === undefined) return `${file} does not exist`;
        const name = await documentName(bytes);
        const failures: string[] = [];
        if (
          await reading.store.ask(
            `ASK { { GRAPH ?g { { <${name}> ?p ?o } UNION { ?s ?p <${name}> } } } UNION { { <${name}> ?p ?o } UNION { ?s ?p <${name}> } } }`,
          )
        )
          failures.push(`the pod names ${name}`);
        const stored = new Set(
          reading.layout.placements
            .filter(({ storesBytes }) => storesBytes)
            .map((placement) => placement.path(name)),
        );
        for (const { step, wrote } of reading.replayed.steps)
          for (const written of wrote)
            if (stored.has(written))
              failures.push(`${step.name} stored it at ${written}`);
        return failures.length === 0 ? undefined : failures.join("\n");
      },
  ),
  then("{record} has these revisions:", ([words], stated) =>
    revisionsAre(stated, words as string),
  ),
  then("the records have these revisions:", (_args, stated) =>
    revisionsAre(stated),
  ),
  then("these records have:", (_args, stated) => {
    const rows = table(stated, ["record", "field", "value"]);
    return async (reading) => {
      const expected: string[] = [];
      const found: string[] = [];
      for (const row of rows) {
        const cell = row.value ?? "";
        if (cell === "") continue;
        expected.push(
          `${row.record ?? ""} | ${row.field ?? ""} | ${await cellShown(reading, cell, recordField(row.field ?? ""))}`,
        );
      }
      const asked = new Set(
        rows.map((row) => JSON.stringify([row.record, row.field])),
      );
      for (const key of asked) {
        const [words = "", name = ""] = JSON.parse(key) as string[];
        const record = await reading.words.record(words);
        const field = recordField(name);
        if (field === undefined)
          throw new Error(`"${name}" is no field of a record`);
        if (name === "version") {
          const version = await entriesOf(reading).current(record);
          if (version !== undefined)
            found.push(
              `${words} | ${name} | ${String((await reading.words.versions(record)).indexOf(version) + 1)}`,
            );
          continue;
        }
        if (name === "subject") {
          for (const subject of await entriesOf(reading).subjects(record))
            found.push(`${words} | ${name} | ${reading.words.shown(subject)}`);
          continue;
        }
        let subject = `<${record}>`;
        if (field.of !== "record") {
          const version = await entriesOf(reading).current(record);
          if (version === undefined) continue;
          subject = `<${version}>`;
        }
        const { rows: values } = await reading.store.select(
          `SELECT ?value WHERE { ${subject} ${field.through === undefined ? "" : `<${field.through}> ?node . ?node `}?p ?value VALUES ?p { ${field.predicates.map((p) => `<${p}>`).join(" ")} } }`,
        );
        for (const row of values) {
          const value = await shown(
            reading,
            row.get("value") as Term,
            field,
            record,
          );
          if (value !== undefined) found.push(`${words} | ${name} | ${value}`);
        }
      }
      return compared(expected, found);
    };
  }),
  then("the matcher's judgments holding {records} are:", ([words], stated) =>
    judgmentsHolding(
      words as string,
      table(stated, JUDGMENT_COLUMNS),
      JUDGMENT_COLUMNS.filter((column) => stated.table?.[0]?.includes(column)),
    ),
  ),
  then("the matcher still has to run on the records of {steps}", ([said]) =>
    stillToTake(said as string),
  ),
  then("the matcher has no run left to make", () => stillToTake()),
  then("the matcher has no judgment holding {records}", ([words]) =>
    judgmentsHolding(words as string, [], ["justification", "members"]),
  ),
  then("{step} wrote these matcher judgments:", ([said], stated) => {
    const rows = table(stated, JUDGMENT_COLUMNS);
    const columns = JUDGMENT_COLUMNS.filter((column) =>
      stated.table?.[0]?.includes(column),
    );
    return async (reading) => {
      const [step] = stepsOf(reading, said as string);
      if (step === undefined) return "no such step";
      const failures: string[] = [];
      const heldGraph = await wroteGraph(reading, [step]);
      const judgedNames = new Set(
        heldGraph
          .subjects(`${RDF}type`, iri(`${CASCADE}Judgment`))
          .map(({ value }) => value),
      );
      const assertions = new Set(
        heldGraph
          .subjects(`${RDF}type`, iri(`${CASCADE}MatcherJudgmentAssertion`))
          .map(({ value }) => value),
      );
      const asserted = new Set(
        [...assertions].flatMap((assertion) =>
          heldGraph
            .objects(iri(assertion), `${CASCADE}assertedJudgment`)
            .map(({ value }) => value),
        ),
      );
      const actOf = new Set(
        [
          ...heldGraph.subjects(`${RDF}type`, iri(`${CASCADE}MatcherRun`)),
          ...heldGraph.subjects(
            `${RDF}type`,
            iri(`${CASCADE}RuleListVersionMigration`),
          ),
          ...heldGraph.subjects(`${PROV}invalidated`),
          ...heldGraph.subjects(`${RDF}type`, iri(FINDING)),
          ...heldGraph.subjects(`${RDF}type`, iri(`${CASCADE}Snapshot`)),
          ...heldGraph.triples
            .filter(([, p]) => p.value === `${PROV}wasAssociatedWith`)
            .map(([, , o]) => o),
        ].map(({ value }) => value),
      );
      const found = (await matcherJudgments(reading.store)).filter(({ name }) =>
        asserted.has(name),
      );
      const allowed = {
        [`${CASCADE}Judgment`]: new Set([
          `${RDF}type`,
          `${CASCADE}verdict`,
          `${CASCADE}justification`,
          `${CASCADE}matcherRule`,
          `${PROV}wasAttributedTo`,
          `${PROV}hadMember`,
          `${PROV}wasDerivedFrom`,
        ]),
        [`${CASCADE}MatcherJudgmentAssertion`]: new Set([
          `${RDF}type`,
          `${CASCADE}assertedJudgment`,
          `${CASCADE}assertedUnderRuleListVersion`,
        ]),
      };
      for (const [kind, names] of [
        [`${CASCADE}Judgment`, judgedNames],
        [`${CASCADE}MatcherJudgmentAssertion`, assertions],
      ] as const)
        for (const name of names)
          for (const [, p, o] of heldGraph.match(iri(name)))
            if (
              !(allowed[kind]?.has(p.value) ?? false) ||
              (p.value === `${RDF}type` && o.value !== kind)
            )
              failures.push(`${name} also states ${p.value} ${written(o)}`);
      for (const name of judgedNames)
        if (!asserted.has(name))
          failures.push(`${name} is written and not asserted`);
      for (const name of asserted)
        if (!found.some((judged) => judged.name === name))
          failures.push(`${name} is no Same the matcher made`);
      for (const subject of heldGraph
        .subjects(`${RDF}type`)
        .concat(heldGraph.triples.map(([s]) => s))) {
        const value = subject.value;
        if (judgedNames.has(value) || assertions.has(value)) continue;
        if (actOf.has(value)) continue;
        if (value === MATCHER) {
          const described = heldGraph
            .match(iri(MATCHER))
            .map(([, p, o]) => `${p.value} ${written(o)}`)
            .sort();
          const wanted = [
            `${RDF}type <${PROV}SoftwareAgent>`,
            `${RDFS}label "Cascade matcher"`,
          ].sort();
          if (described.join("\n") !== wanted.join("\n"))
            failures.push(
              `the matcher is described as ${described.join("; ")}`,
            );
          continue;
        }
        const isReference =
          heldGraph.match(
            iri(value),
            `${RDF}type`,
            iri(`${CASCADE}ReferenceSeries`),
          ).length > 0 ||
          heldGraph.match(iri(value), `${PROV}specializationOf`).length > 0 ||
          heldGraph.match(iri(value), `${CASCADE}rowOfRuleListVersion`).length >
            0;
        if (!isReference) failures.push(`the step also wrote of ${value}`);
      }
      const problem = await comparedJudgments(reading, rows, found, columns);
      if (problem !== undefined) failures.push(problem);
      return failures.length === 0
        ? undefined
        : [...new Set(failures)].join("\n");
    };
  }),
  then("{step} wrote these retractions:", ([said], stated) => {
    const rows = table(stated, RETRACTION_COLUMNS);
    const columns = RETRACTION_COLUMNS.filter((column) =>
      stated.table?.[0]?.includes(column),
    );
    return async (reading) => {
      const [step] = stepsOf(reading, said as string);
      if (step === undefined) return "no such step";
      const held = await wroteGraph(reading, [step]);
      const judgedNames = new Map(
        (await matcherJudgments(reading.store)).map((judged) => [
          judged.name,
          judged,
        ]),
      );
      const matcherJudgmentOf = new Map(
        (
          await selected(
            reading.store,
            `SELECT ?assertion ?matcherJudgment WHERE { ?assertion <${CASCADE}assertedJudgment> ?matcherJudgment }`,
          )
        ).map(([assertion = "", matcherJudgment = ""]) => [
          assertion,
          matcherJudgment,
        ]),
      );
      const failures: string[] = [];
      /** Each row found, shown once the table's words are read, which names its records. */
      const found: (() => string)[] = [];
      const migrations = held
        .subjects(`${RDF}type`, iri(`${CASCADE}RuleListVersionMigration`))
        .map(({ value }) => value);
      for (const retraction of held.subjects(`${PROV}invalidated`)) {
        const [assertion = ""] = held
          .objects(retraction, `${PROV}invalidated`)
          .map(({ value }) => value);
        const matcherJudgment = matcherJudgmentOf.get(assertion) ?? "";
        const [release = ""] = held
          .objects(retraction, `${PROV}used`)
          .map(({ value }) => value);
        const described = held
          .match(retraction)
          .map(([, p, o]) => `${p.value} ${written(o)}`)
          .sort();
        const wanted = [
          `${RDF}type <${PROV}Activity>`,
          `${PROV}invalidated <${assertion}>`,
          `${PROV}used <${release}>`,
          ...migrations.map(
            (migration) => `${PROV}wasInformedBy <${migration}>`,
          ),
        ].sort();
        if (described.join("\n") !== wanted.join("\n"))
          failures.push(`${retraction.value} states ${described.join("; ")}`);
        const judged = judgedNames.get(matcherJudgment);
        if (judged === undefined) {
          failures.push(
            `${retraction.value} invalidates ${assertion}, no assertion of a judgment of the matcher's`,
          );
          continue;
        }
        found.push(() =>
          columns
            .map((column) =>
              column === "inputs"
                ? [
                    "cascade:ReleaseRetractionNamingRule",
                    release,
                    assertion,
                    ...[...judged.rules].map(termShown),
                  ].join(", ")
                : column === "name"
                  ? retraction.value
                  : judgmentRow(reading, judged, [column]),
            )
            .join(" | "),
        );
      }
      const expected = await Promise.all(
        rows.map((row) => expectedJudgmentRow(reading, row, columns)),
      );
      const problem = compared(
        expected,
        found.map((row) => row()),
      );
      if (problem !== undefined) failures.push(problem);
      return failures.length === 0 ? undefined : failures.join("\n");
    };
  }),
  then("{step} wrote these findings:", ([said], stated) => {
    const rows = table(stated, FINDING_COLUMNS);
    const columns = FINDING_COLUMNS.filter((column) =>
      stated.table?.[0]?.includes(column),
    );
    return async (reading) => {
      const [step] = stepsOf(reading, said as string);
      if (step === undefined) return "no such step";
      const held = await wroteGraph(reading, [step]);
      const judgedNames = new Map(
        (await matcherJudgments(reading.store)).map((judged) => [
          judged.name,
          judged,
        ]),
      );
      const kinds = Object.fromEntries(
        Object.entries(FINDING_KINDS).map(([words, kind]) => [kind, words]),
      );
      const failures: string[] = [];
      const found: (() => string)[] = [];
      for (const finding of held.subjects(`${RDF}type`, iri(FINDING))) {
        const [body = ""] = held
          .objects(finding, `${OA}hasBody`)
          .map(({ value }) => value);
        const [under = ""] = held
          .objects(finding, NO_LONGER_REACHED_UNDER)
          .map(({ value }) => value);
        const stated = held.match(finding);
        const allowed = new Set([
          `${RDF}type`,
          `${OA}hasBody`,
          `${OA}motivatedBy`,
          `${OA}hasTarget`,
          NO_LONGER_REACHED_UNDER,
          ...(FINDINGS_OF_RECORDS.has(body) ? [`${PROV}wasDerivedFrom`] : []),
        ]);
        const motivations = held
          .objects(finding, `${OA}motivatedBy`)
          .map(({ value }) => value);
        if (motivations.join(" ") !== `${OA}classifying`)
          failures.push(
            `${finding.value} is motivated by ${motivations.join(", ") || "nothing"}, not oa:classifying`,
          );
        for (const [, p, o] of stated)
          if (!allowed.has(p.value))
            failures.push(
              `${finding.value} also states ${p.value} ${written(o)}`,
            );
        const named = await findingName(
          stated.map(([, p, o]): Triple => [
            iri("urn:cascade:this-finding"),
            p,
            o,
          ]),
        );
        if (named !== finding.value)
          failures.push(`${finding.value} is named ${named} by its triples`);
        if (FINDINGS_OF_RECORDS.has(body)) {
          const targets = held
            .objects(finding, `${OA}hasTarget`)
            .map(({ value }) => value);
          const members = (): string =>
            targets
              .map((target) => reading.words.shown(target))
              .sort()
              .join(", ");
          found.push(() =>
            columns
              .map((column) =>
                column === "kind"
                  ? (kinds[body] ?? `<${body}>`)
                  : column === "members"
                    ? members()
                    : column === "name"
                      ? finding.value
                      : "",
              )
              .join(" | "),
          );
          continue;
        }
        for (const { value: target } of held.objects(
          finding,
          `${OA}hasTarget`,
        )) {
          const judged = judgedNames.get(target);
          if (judged === undefined) {
            failures.push(
              `${finding.value} names ${target}, no judgment of the matcher's`,
            );
            continue;
          }
          found.push(() =>
            columns
              .map((column) =>
                column === "kind"
                  ? (kinds[body] ?? `<${body}>`)
                  : column === "under"
                    ? reading.words.shown(under)
                    : column === "name"
                      ? finding.value
                      : judgmentRow(reading, judged, [column]),
              )
              .join(" | "),
          );
        }
      }
      const expected = await Promise.all(
        rows.map(async (row) =>
          (
            await Promise.all(
              columns.map((column) =>
                column === "kind" ||
                column === "name" ||
                (FINDINGS_OF_RECORDS.has(FINDING_KINDS[row.kind ?? ""] ?? "") &&
                  column !== "members")
                  ? (row[column] ?? "")
                  : column === "under"
                    ? expectedJudgmentRow(
                        reading,
                        { "asserted under": row.under ?? "" },
                        ["asserted under"],
                      )
                    : expectedJudgmentRow(reading, row, [column]),
              ),
            )
          ).join(" | "),
        ),
      );
      const problem = compared(
        expected,
        found.map((row) => row()),
      );
      if (problem !== undefined) failures.push(problem);
      return failures.length === 0 ? undefined : failures.join("\n");
    };
  }),
  then("{step} wrote these reference descriptions:", ([said], stated) => {
    const rows = table(stated, ["reference"]);
    return async (reading) => {
      const [step] = stepsOf(reading, said as string);
      if (step === undefined) return "no such step";
      const described = new Map<string, string[]>();
      for (const thing of valuesOf(
        await inWritten(
          reading,
          [step],
          "DISTINCT ?thing",
          `GRAPH ?file {
              { ?thing a <${CASCADE}ReferenceSeries> } UNION { ?thing <${PROV}specializationOf> ?series }
            } FILTER NOT EXISTS { ?thing <${CASCADE}revisionOf> ?any }`,
        ),
        "thing",
      )) {
        const said = await reading.words.described(thing);
        if (said.length > 0) described.set(thing, said);
      }
      const expected: string[] = [];
      for (const row of rows) {
        const name = await reading.words.reference(row.reference ?? "");
        if (name === undefined)
          return `references.ttl names no "${row.reference ?? ""}"`;
        expected.push(reading.words.shown(name));
      }
      const problem = compared(
        expected,
        [...described.keys()].map((thing) => reading.words.shown(thing)),
      );
      if (problem !== undefined) return problem;
      const heldTriples = (await wroteGraph(reading, [step])).triples.map(
        (triple) => triple.map(written).join(" "),
      );
      const wrong: string[] = [];
      const rowOf = `<${CASCADE}rowOfRuleListVersion>`;
      for (const [thing, said] of described) {
        const rows = heldTriples.filter((triple) =>
          triple.endsWith(` ${rowOf} <${thing}>`),
        );
        if (rows.length > 0 !== (await reading.words.isRuleListVersion(thing)))
          wrong.push(
            `${reading.words.shown(thing)} has ${rows.length} rows, and is ${rows.length > 0 ? "no" : "a"} rule list version`,
          );
        const why = compared(
          said,
          heldTriples.filter((triple) => triple.startsWith(`<${thing}> `)),
        );
        if (why !== undefined)
          wrong.push(
            `${reading.words.shown(thing)} is not described as references.ttl does:\n${why}`,
          );
      }
      return wrong.length === 0 ? undefined : wrong.join("\n");
    };
  }),
  ...[true, false].map((counts) =>
    then(
      `{judgment} ${counts ? "counts" : "does not count"}`,
      ([words]) =>
        async (reading) => {
          const judgment = await reading.words.judgment(words as string);
          const does = await entriesOf(reading).counts(judgment);
          if (does === counts) return undefined;
          return does ? "it counts" : "it does not count";
        },
    ),
  ),
  ...[true, false].map((lapsed) =>
    then(
      `{judgment} has ${lapsed ? "lapsed" : "not lapsed"}`,
      ([words]) =>
        async (reading) => {
          const judgment = await reading.words.judgment(words as string);
          const has = await entriesOf(reading).lapsed(judgment);
          if (has === lapsed) return undefined;
          return has ? "it has lapsed" : "it has not lapsed";
        },
    ),
  ),
  then("the {kind} entries include these:", ([kind], stated) => {
    const rows = table(stated, ["members"]);
    return async (reading) => {
      const expected: string[] = [];
      const held = new Set<string>();
      for (const row of rows) {
        const members = await records(reading, row.members ?? "");
        members.forEach((member) => held.add(member));
        expected.push(
          members
            .map((member) => reading.words.shown(member))
            .sort()
            .join(", "),
        );
      }
      return compared(
        expected,
        (await entriesOfKind(reading, kind))
          .filter((members) => members.some((member) => held.has(member)))
          .map((members) =>
            members
              .map((member) => reading.words.shown(member))
              .sort()
              .join(", "),
          ),
      );
    };
  }),
  then(
    "there is no {kind} entry",
    ([kind]) =>
      async (reading) =>
        (await entriesOfKind(reading, kind)).length > 0
          ? "it has an entry"
          : undefined,
  ),
  then("the entry of {record} shows:", entryShows(false)),
  then("the entry of {record} shows only:", entryShows(true)),
  then("these entries have these statuses:", (_args, stated) => {
    const rows = table(stated, ["record", "status"]);
    return async (reading) => {
      const expected: string[] = [];
      const found: string[] = [];
      for (const row of rows) {
        const words = row.record ?? "";
        expected.push(`${words} | ${row.status ?? ""}`);
        const shows = await entriesOf(reading).shows(
          await reading.words.record(words),
        );
        found.push(`${words} | ${shows?.status ?? "(in no entry)"}`);
      }
      return compared(expected, found);
    };
  }),
  then("these records have these exposures:", (_args, stated) => {
    const rows = table(stated, ["record", "exposure"]);
    return async (reading) => {
      const expected: string[] = [];
      const found: string[] = [];
      for (const row of rows) {
        const words = row.record ?? "";
        expected.push(`${words} | ${row.exposure ?? ""}`);
        const shown = await entriesOf(reading).exposureOf(
          await reading.words.record(words),
        );
        const said =
          shown === undefined
            ? "(in no entry)"
            : shown === null
              ? "none"
              : `from ${shown.start} (${shown.startBasis})${shown.end === undefined ? "" : ` to ${shown.end} (${shown.endBasis})`}${shown.ongoing === true ? ", ongoing" : ""}`;
        found.push(`${words} | ${said}`);
      }
      return compared(expected, found);
    };
  }),
  then("the review lists:", reviewLists("table")),
  then("the review lists nothing", reviewLists("nothing")),
  then("the review lists no {name}", reviewLists("kind")),
  then(
    "the review's one profile-unanswered item answers with the bodies of {name} and {name}, each but for its id",
    ([isMe, notMe]) =>
      async (reading) => {
        const items = (await entriesOf(reading).review()).filter(
          ({ kind }) => kind === "profile-unanswered",
        );
        if (items.length !== 1)
          return `the review lists ${items.length} unanswered profiles`;
        const body = async (name: unknown): Promise<string> => {
          const file = `${reading.person.folder}/writes/${String(name)}.json`;
          const bytes = await reading.vocabulary.read(file);
          if (bytes === undefined)
            throw new Error(`the vocabulary has no ${file}`);
          return bodyShown(
            JSON.parse(new TextDecoder().decode(bytes)) as ReviewAnswer,
          );
        };
        const { answers } = items[0]!;
        const extra = Object.entries(answers ?? {}).flatMap(([which, each]) =>
          Object.keys(each)
            .filter((key) => !["verdict", "subject", "members"].includes(key))
            .map((key) => `${which} carries \`${key}\``),
        );
        if (extra.length > 0) return extra.join(", ");
        return compared(
          [`isMe ${await body(isMe)}`, `notMe ${await body(notMe)}`],
          answers === undefined
            ? []
            : [
                `isMe ${bodyShown(answers.isMe)}`,
                `notMe ${bodyShown(answers.notMe)}`,
              ],
        );
      },
  ),
  then(
    "the review's profile-unanswered items leave out {name}",
    ([words]) =>
      async (reading) => {
        const profile = await reading.words.thing(String(words));
        const items = (await entriesOf(reading).review()).filter(
          ({ kind, names }) =>
            kind === "profile-unanswered" && names.includes(profile),
        );
        return items.length === 0
          ? undefined
          : `the review lists ${items.length} unanswered items of ${String(words)}`;
      },
  ),
  then("{records} is/are in no entry", ([words]) => async (reading) => {
    const shown: string[] = [];
    for (const thing of listed(words as string)) {
      const name = await reading.words.thing(thing);
      if (await inAnEntry(reading, name)) shown.push(thing);
    }
    return shown.length === 0 ? undefined : `in a view: ${shown.join(", ")}`;
  }),
  then("these records are in no entry, for these reasons:", (_args, stated) => {
    const rows = table(stated, ["record", "reason", "because"]);
    return async (reading) => {
      const expected: string[] = [];
      const found: string[] = [];
      for (const row of rows)
        expected.push(
          `${row.record ?? ""} | ${row.reason ?? ""} | ${row.because ? reading.words.shown(await reading.words.thing(row.because)) : ""}`,
        );
      for (const words of new Set(rows.map((row) => row.record ?? ""))) {
        const record = await reading.words.record(words);
        if (await inAnEntry(reading, record))
          found.push(`${words} is in a view`);
        for (const [why, because] of reading.entries === undefined
          ? await selected(
              reading.store,
              `SELECT ?why ?because WHERE { <${record}> <${CASCADE}leftOutFor> ?left . ?left <${CASCADE}leftOutReason> ?why . OPTIONAL { ?left <${CASCADE}leftOutBecauseOf> ?because } }`,
            )
          : (await reading.entries.leftOut(record)).map(
              ({ reason, because }) => [reason, because ?? undefined],
            ))
          found.push(
            `${words} | ${await reading.words.reasonShown(why ?? "")} | ${because ? reading.words.shown(because) : ""}`,
          );
      }
      return compared(expected, found);
    };
  }),
  then("these are named:", (_args, stated) => {
    const rows = table(stated, ["thing", "inputs", "name"]);
    return async (reading) => {
      const failures: string[] = [];
      for (const row of rows) {
        if (row.inputs !== undefined && row.inputs !== "") {
          const why = await recordInputs(
            reading,
            row.thing ?? "",
            row.inputs,
            row.name ?? "",
          );
          if (why !== undefined) {
            failures.push(`${row.thing ?? ""}: ${why}`);
            continue;
          }
        }
        const name = await reading.words.thing(row.thing ?? "");
        if (name !== row.name)
          failures.push(
            `${row.thing ?? ""} is named ${name}, not ${row.name ?? ""}`,
          );
      }
      return failures.length === 0 ? undefined : failures.join("\n");
    };
  }),
  then("these are referred to:", (_args, stated) => {
    const rows = table(stated, ["thing", "name", "reference"]);
    return async (reading) => {
      const failures: string[] = [];
      for (const row of rows) {
        const name = await reading.words.thing(row.thing ?? "");
        if (row.name !== undefined && row.name !== "" && name !== row.name) {
          failures.push(`${row.thing ?? ""} is named ${name}, not ${row.name}`);
          continue;
        }
        const reference = (await entriesOf(reading).referenceOf(name)) ?? "";
        if (reference !== (row.reference ?? ""))
          failures.push(
            `${row.thing ?? ""} is referred to as ${reference === "" ? "nothing" : reference}, not ${row.reference ?? ""}`,
          );
      }
      return failures.length === 0 ? undefined : failures.join("\n");
    };
  }),
  then("these are referred to by the id of their names:", (_args, stated) => {
    const rows = table(stated, ["thing", "kind"]);
    return async (reading) => {
      const failures: string[] = [];
      for (const row of rows) {
        const name = await reading.words.thing(row.thing ?? "");
        const reference = (await entriesOf(reading).referenceOf(name)) ?? "";
        const expected = `${row.kind ?? ""}:${idOf(name) ?? ""}`;
        if (reference !== expected)
          failures.push(
            `${row.thing ?? ""} is referred to as ${reference === "" ? "nothing" : reference}, not ${expected}`,
          );
      }
      return failures.length === 0 ? undefined : failures.join("\n");
    };
  }),
  then(
    "that step's import is named by a new random UUID",
    newRandomUuid(`?activity a <${PROV}Activity> ; <${PROV}used> ?document`),
  ),
  then(
    "that step's entry session is named by a new random UUID",
    newRandomUuid(
      `?activity a <${PROV}Activity> FILTER NOT EXISTS { ?activity <${PROV}used> ?document }`,
    ),
  ),
  ...[false, true].map((none) =>
    then(
      none ? "it answers nothing" : "it answers:",
      (_args, stated, { query, written }) => {
        if (written !== undefined)
          return (reading) => writeAnswers(reading, written, stated, none);
        if (query === undefined)
          throw new Error("no query or write comes before this step");
        return (reading) => queryAnswers(reading, query, stated, none);
      },
    ),
  ),
];

type Expressions = readonly (readonly [
  CucumberExpression,
  Definition[1],
  string,
])[];
let expressions: Promise<Expressions> | undefined;

/**
 * The steps' expressions, made on the first step compiled, with Cucumber loaded then rather than with the runtime; a
 * load that fails is tried again at the next step.
 */
function expressionsMade(): Promise<Expressions> {
  if (expressions === undefined) {
    const load = import("@cucumber/cucumber-expressions").then(
      ({ CucumberExpression, ParameterType, ParameterTypeRegistry }) => {
        const registry = new ParameterTypeRegistry();
        for (const [name, regexp, transform] of PARAMETERS)
          registry.defineParameterType(
            new ParameterType(name, regexp, null, transform, false, false),
          );
        return DEFINITIONS.map(
          ([expression, act]) =>
            [
              new CucumberExpression(expression, registry),
              act,
              expression,
            ] as const,
        );
      },
    );
    expressions = load;
    load.catch(() => {
      if (expressions === load) expressions = undefined;
    });
  }
  return expressions;
}

const LABEL = / \(([A-Za-z0-9][\w-]*)\)$/;

/** Compiles one stated step into the example: what it says happened, where the pod is read, or what must hold. */
async function compileStep(
  compiled: Compiled,
  stated: StatedStep,
  compiling: Compiling,
): Promise<void> {
  const label = LABEL.exec(stated.text)?.[1];
  const text =
    label === undefined ? stated.text : stated.text.replace(LABEL, "");
  const matches = (await expressionsMade()).flatMap(
    ([expression, act, source]) => {
      const args = expression.match(text);
      return args === null ? [] : [{ act, source, args }];
    },
  );
  if (matches.length !== 1)
    throw new Error(
      matches.length === 0
        ? `no step of runtime/steps.md reads "${stated.text}"`
        : `"${stated.text}" reads as ${matches.map(({ source }) => source).join(" and as ")}`,
    );
  const [{ act, args }] = matches as [(typeof matches)[number]];
  const check = await act(
    compiled,
    await Promise.all(args.map((arg) => arg.getValue(null))),
    { ...stated, text },
    compiling,
    label,
  );
  if (check) compiled.checks.push({ text, check });
}

/** Compiles an example's steps, or a background's: whose pod it is, what happens to it, where it is read and what must hold. */
export async function compile(
  steps: readonly StatedStep[],
  compiling: Compiling,
): Promise<Compiled & { readonly person: Person }> {
  const compiled: Compiled = { steps: [], checks: [] };
  for (const step of steps) await compileStep(compiled, step, compiling);
  const { person } = compiled;
  if (person === undefined)
    throw new Error("no step creates the example's pod");
  return Object.assign(compiled, { person });
}
