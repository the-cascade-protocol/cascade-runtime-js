import type {
  Include,
  SortWord,
  StoreCalls,
} from "@cascade-runtime/pod-store/node";
import { parseReference, Refusal } from "@cascade-runtime/runtime";

/** What a pod holds for the reads that ask about something: two entries of each kind, and records of them. */
interface Held {
  readonly kinds: readonly string[];
  readonly entries: readonly string[];
  readonly medications: readonly string[];
  readonly records: readonly string[];
  readonly person: string;
}

/** Every include and every sort word, by a map its type keeps whole. */
const INCLUDES = Object.keys({
  lead: true,
  members: true,
  history: true,
  from: true,
  judgments: true,
  report: true,
  results: true,
  notes: true,
} satisfies Record<Include, true>) as Include[];
const SORTS = Object.keys({
  name: true,
  date: true,
  unanswered: true,
  records: true,
} satisfies Record<SortWord, true>) as SortWord[];

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const CODES = ["100001", "100002"].map(
  (code) => `https://ns.cascadeprotocol.org/codes/rxnorm/${code}`,
);

/** Runs `read`, unless the store refuses it, as it refuses a sort a kind has no key for. */
const unlessRefused = (read: () => unknown): void => {
  try {
    read();
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
};

/**
 * Every read the store offers, asked as an app asks it. `StoreCalls` is the type of the map, so a read added to the store
 * and not here is a type error that names it, and `readsOf` refuses to go on without it.
 */
const READS: {
  readonly [K in keyof StoreCalls]: (calls: StoreCalls, held: Held) => unknown;
} = {
  record: (calls, { records }) => records.forEach((each) => calls.record(each)),
  counts: (calls) => {
    calls.counts();
    calls.counts({ by: ["class", "conditionStatus", "entered", "noneKnown"] });
    calls.counts({ q: "made", status: "active" });
  },
  entriesOf: (calls, { records }) => calls.entriesOf(records),
  candidates: (calls, { medications }) =>
    medications.length > 0 && calls.candidates({ entry: medications }),
  notes: (calls) => calls.notes(),
  review: (calls) => calls.review(),
  leftOut: (calls) => calls.leftOut(),
  imports: (calls) => calls.imports(),
  activity: (calls) => calls.activity(),
  audit: (calls) => calls.audit(),
  people: (calls) => calls.people(),
  classesOf: (calls, { records }) => calls.classesOf(records[0]!),
  modelOf: (calls, { person }) => calls.modelOf(person),
  standingJudgments: (calls, { person, records }) =>
    calls.standingJudgments(
      [`${CASCADE}Same`, `${CASCADE}Different`],
      person,
      records.slice(0, 2),
    ),
  import: (calls) =>
    calls.imports().items.forEach(({ id }) => calls.import(id)),
  subjects: (calls) => calls.subjects(),
  entries: (calls, { kinds }) => {
    calls.entries();
    for (const kind of kinds) {
      for (const sort of SORTS)
        unlessRefused(() => calls.entries({ kind, sort, order: "desc" }));
      for (const include of INCLUDES)
        unlessRefused(() => calls.entries({ kind, include: [include] }));
    }
  },
  entry: (calls, { entries }) =>
    entries.forEach((each) => {
      calls.entry(each);
      for (const include of INCLUDES)
        unlessRefused(() => calls.entry(each, { include: [include] }));
    }),
  allFacts: (calls) => calls.allFacts(),
  personFacts: (calls) => calls.personFacts(),
  labResults: (calls) => calls.labResults(),
  medicationHistory: (calls) => calls.medicationHistory(),
  leadStatements: (calls) =>
    calls.leadStatements(undefined, [
      `${CASCADE}rxNormCode`,
      `${CASCADE}testCode`,
    ]),
  variants: (calls) => calls.variants(),
  variantReports: (calls) => calls.variantReports(),
  holds: (calls, { records }) => calls.holds(records[0]!),
  judgment: (calls, { records }) => calls.judgment(records[0]!),
  recordFrom: (calls, { records }) =>
    records.forEach((each) => calls.recordFrom(each)),
  joinedBy: (calls) => calls.joinedBy(),
  exportLens: (calls) => calls.exportLens(),
  codeNames: (calls) => calls.codeNames(CODES),
  retiredCodes: (calls) => calls.retiredCodes(CODES),
  variantRows: (calls) =>
    calls.variantRows({ variations: ["12345"], hgvs: [] }),
  matchOwed: (calls) => calls.matchOwed(),
  referenceOf: (calls, { records }) => calls.referenceOf(records[0]!),
  referenceTo: (calls, { records }) => {
    const reference = parseReference(calls.referenceOf(records[0]!) ?? "");
    if (reference !== undefined) calls.referenceTo(reference);
  },
};

/** The reads of `calls` that `READS` does not ask. */
export const readsMissing = (calls: object): string[] =>
  Object.keys(calls).filter((name) => !(name in READS));

/** Each read the store offers, by its name, ready to run on what the pod holds. */
export function readsOf(
  calls: StoreCalls,
  person: string,
): (readonly [name: string, read: () => unknown])[] {
  const missing = readsMissing(calls);
  if (missing.length > 0)
    throw new Error(
      `the store offers ${missing.join(", ")}, which no work is counted for: add it to READS in test/store-reads.ts`,
    );
  const kinds = [
    ...new Set(
      calls
        .counts()
        .filter(({ entries }) => entries > 0)
        .map(({ kind }) => kind),
    ),
  ];
  const listed = (kind: string, limit: number) =>
    calls.entries({ kind, limit, fields: ["id"] }).items.map(({ id }) => id!);
  const entries = kinds.flatMap((kind) => listed(kind, 2));
  const held: Held = {
    kinds,
    entries,
    medications: kinds.includes("medication") ? listed("medication", 50) : [],
    records: entries.flatMap((each) =>
      (calls.entry(each)?.members ?? [])
        .slice(0, 2)
        .map(({ record }) => record),
    ),
    person,
  };
  if (held.records.length < 2)
    throw new Error("the pod has too few entries to read");
  return Object.entries(READS).map(([name, read]) => [
    name,
    () => read(calls, held),
  ]);
}
