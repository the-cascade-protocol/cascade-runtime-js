// The model's read tools on the store's calls (#1124): each takes what it wants by its parameters, as the calls do.
// `TOOLS` in `pod-tools.ts` lists them.
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { DeclaredTool, PodReads, ToolInput } from "./pod-tools.js";
import type { InputSchema } from "./check.js";

/** What the store reads of an entry beyond its list fields: its entry and lead, and a column for each value it states. */
export interface EntryFacts {
  readonly entry: string;
  readonly lead: string;
  readonly [column: string]: string | undefined;
}

/**
 * The store's reads of one pod, as `@cascade-runtime/pod-store`'s `Reads` gives them; said here by shape, so this
 * package does not depend on the store. `entries` and `entry` are there once the store lists entries.
 */
/** One value an entry shows, as the store's `entry(id).fields` give them. */
export interface StoreFact {
  readonly entry: string;
  readonly field: string;
  readonly value: string;
  readonly record: string;
  readonly version: string;
  readonly lead: boolean;
  readonly part?: string;
}

export interface StoreReads {
  record(id: string, options?: { history?: boolean }): unknown;
  counts(): unknown;
  review(): unknown;
  leftOut(): unknown;
  imports(options?: {
    since?: string;
    limit?: number;
    cursor?: string;
  }): unknown;
  import(id: string): unknown;
  /** Every act that changed the pod, oldest first, a page at a time. */
  activity(options?: { limit?: number; cursor?: string }): unknown;
  subject(): unknown;
  entries?(options: Readonly<Record<string, unknown>>): unknown;
  entry?(id: string): unknown;
  /** Every value each entry shows, each with the record and version that state it. */
  allFacts?(): readonly StoreFact[];
  /** What the current versions of the profiles counted as the subject's say, the subject as each fact's `entry`. */
  personFacts?(): readonly StoreFact[];
  /** Each lab result entry's test, code, value, unit, time and status, the latest first; given a code, that test's. */
  labResults?(options?: { code?: string }): readonly EntryFacts[];
  /** Each medication entry's name, code, status, lifecycle and dates. */
  medicationHistory?(): readonly EntryFacts[];
  /** Each entry and a reference table version that joined its records. */
  joinedBy?(): readonly { readonly entry: string; readonly used: string }[];
  /** The name each code has in the current version of a names table the store holds, with that version. */
  codeNames?(codes: readonly string[]): readonly {
    readonly code: string;
    readonly label: string;
    readonly origin: string;
  }[];
  /** Each code a current retired codes table retires, with its replacements and that version. */
  retiredCodes?(codes: readonly string[]): readonly {
    readonly code: string;
    readonly replacedBy: readonly string[];
    readonly origin: string;
  }[];
}

const id = (what: string) =>
  ({ type: "string", description: `The ${what}'s IRI.` }) as const;
const LIMIT = {
  type: "integer",
  minimum: 1,
  maximum: 500,
  description: "At most this many; 50 if left out.",
} as const;
const CURSOR = {
  type: "string",
  description: "The `next` the last page gave, to read on from it.",
} as const;

async function storeOf(reads: PodReads, input: ToolInput): Promise<StoreReads> {
  const store = await reads.store?.({ pod: input["pod"] as string });
  if (store === undefined)
    throw new Refusal("this host keeps no store for the pod");
  return store;
}

/** `found` or, for an IRI the pod does not hold, a refusal naming it. */
function found<T>(value: T | undefined, what: string, iri: unknown): T {
  if (value === undefined)
    throw new Refusal(`the pod holds no ${what} ${String(iri)}`);
  return value;
}

const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, InputSchema>>,
  required: readonly string[],
  run: (store: StoreReads, input: ToolInput) => unknown,
): DeclaredTool => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: { ...properties },
    required: [...required],
    additionalProperties: false,
  },
  kind: "ReadingPodsOrTables",
  ofPod: true,
  run: async (reads, input) => run(await storeOf(reads, input), input),
});

/** The read tools on the store's calls, as `TOOLS` declares them. */
export const STORE_DECLARED: readonly DeclaredTool[] = [
  tool(
    "list_entries",
    "A pod's entries: each allergy, condition, medication or other thing the person has once, however many sources hold it. Filter by kind and status, sorted and a page at a time; each names its records.",
    {
      kind: {
        type: "string",
        description:
          "allergy, condition, medication, lab-result, observation, immunization, procedure, report, note, variant, dispense.",
      },
      status: {
        type: "string",
        description: "The kind's own status, such as active.",
      },
      limit: LIMIT,
      cursor: CURSOR,
    },
    [],
    (store, { pod: _, ...input }) => {
      if (store.entries === undefined)
        throw new Refusal("this store does not list entries yet");
      return store.entries(input);
    },
  ),
  tool(
    "get_entry",
    "One entry: its records, each with its current version and the documents it came from.",
    { entry: id("entry") },
    ["entry"],
    (store, { entry }) => {
      if (store.entry === undefined)
        throw new Refusal("this store does not read entries yet");
      return found(store.entry(entry as string), "entry", entry);
    },
  ),
  tool(
    "get_record",
    "One record: its kind, its current revision and version, the entry it is in, the judgments naming it, and with history every revision in the order the pod wrote them.",
    {
      record: id("record"),
      history: { type: "boolean", description: "Every revision too." },
    },
    ["record"],
    (store, { record, history }) =>
      found(
        store.record(record as string, { history: history === true }),
        "record",
        record,
      ),
  ),
  tool(
    "counts",
    "How many records, records with a current version, and entries the pod holds of each kind.",
    {},
    [],
    (store) => store.counts(),
  ),
  tool(
    "review",
    "What waits on the person, one list with a kind on each item: a writer's clock found behind, a source that went back to older states, a person's judgment someone else withdrew or replaced.",
    {},
    [],
    (store) => store.review(),
  ),
  tool(
    "left_out",
    "The records no view holds, each with the reason it is left out and the judgment or patient profile that reason rests on.",
    {},
    [],
    (store) => store.leftOut(),
  ),
  tool(
    "list_imports",
    "The pod's imports and entry sessions, oldest first, a page at a time: when, by which adapter, from which documents, and how many records each began or changed.",
    {
      since: {
        type: "string",
        description: "Only those started at or after this time.",
      },
      limit: LIMIT,
      cursor: CURSOR,
    },
    [],
    (store, { since, limit, cursor }) =>
      store.imports({
        ...(since === undefined ? {} : { since: since as string }),
        ...(limit === undefined ? {} : { limit: limit as number }),
        ...(cursor === undefined ? {} : { cursor: cursor as string }),
      }),
  ),
  tool(
    "list_activity",
    "Every act that changed the pod, oldest first, a page at a time: each import, entry session, connect, sync, matcher run and migration, and each judgment, note, question and retraction; with when, who said it, who wrote it down, whether a model proposed it, how many records it touched and a matcher run's cause.",
    { limit: LIMIT, cursor: CURSOR },
    [],
    (store, { limit, cursor }) =>
      store.activity({
        ...(limit === undefined ? {} : { limit: limit as number }),
        ...(cursor === undefined ? {} : { cursor: cursor as string }),
      }),
  ),
  tool(
    "get_import",
    "One import: each record it wrote, as added or changed; what its documents held that the adapter did not carry; and its findings.",
    { import: id("import") },
    ["import"],
    (store, input) =>
      found(store.import(input["import"] as string), "import", input["import"]),
  ),
  tool(
    "subject",
    "Whom the pod is about, and each patient profile a judgment ties to them or unties, counted as theirs or not.",
    {},
    [],
    (store) => found(store.subject(), "subject", "for the pod"),
  ),
];
