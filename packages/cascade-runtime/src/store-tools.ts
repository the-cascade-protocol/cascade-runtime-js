// The model's read tools on the store's calls (#1124): each takes what it wants by its parameters, as the calls do.
// `TOOLS` in `pod-tools.ts` lists them.
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { DeclaredTool, PodReads, ToolInput } from "./pod-tools.js";
import type { InputSchema } from "./check.js";

import type { StoreCalls } from "@cascade-runtime/pod-store";

/**
 * The store's reads as the app API and the model's tools both give them (#1124): one adapter, so a call answers alike
 * wherever it is made. A read by id refuses an id the pod does not hold; `null` is only where "none" is an answer.
 */
export const STORE_READS = {
  entries: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    store.entries({
      ...pick(asked, "kind", "status", "q", "cursor"),
      ...(asked["sort"] === undefined ? {} : { sort: asked["sort"] as "name" }),
      ...(asked["order"] === undefined
        ? {}
        : { order: asked["order"] as "asc" }),
      ...(asked["limit"] === undefined
        ? {}
        : { limit: asked["limit"] as number }),
    }),
  entry: (store: StoreCalls, id: unknown) =>
    found(store.entry(String(id ?? "")), "entry", id),
  record: (store: StoreCalls, id: unknown, history = false) =>
    found(store.record(String(id ?? ""), { history }), "record", id),
  counts: (store: StoreCalls) => ({ kinds: store.counts() }),
  review: (store: StoreCalls) => ({ items: store.review() }),
  leftOut: (store: StoreCalls) => ({ items: store.leftOut() }),
  imports: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    store.imports({
      ...pick(asked, "since", "cursor"),
      ...(asked["order"] === undefined
        ? {}
        : { order: asked["order"] as "asc" }),
      ...(asked["limit"] === undefined
        ? {}
        : { limit: asked["limit"] as number }),
    }),
  activity: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    store.activity({
      ...pick(asked, "cursor"),
      ...(asked["limit"] === undefined
        ? {}
        : { limit: asked["limit"] as number }),
    }),
  audit: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    store.audit({
      ...pick(asked, "cursor"),
      ...(asked["limit"] === undefined
        ? {}
        : { limit: asked["limit"] as number }),
    }),
  import: (store: StoreCalls, id: unknown) =>
    found(store.import(String(id ?? "")), "import", id),
  subjects: (store: StoreCalls) => ({ subjects: store.subjects() }),
};

/** The string fields of `asked` that are named, each once it is given. */
function pick(
  asked: Readonly<Record<string, unknown>>,
  ...names: readonly string[]
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) =>
      asked[name] === undefined ? [] : [[name, String(asked[name])]],
    ),
  );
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

async function storeOf(reads: PodReads, input: ToolInput): Promise<StoreCalls> {
  return reads.store({ pod: input["pod"] as string });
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
  run: (store: StoreCalls, input: ToolInput) => unknown,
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
    "A pod's entries: each allergy, condition, medication or other thing the person has once, however many sources hold it. Filter by kind, status and name, sorted and a page at a time; each names its records. A page with `next` is not the whole list: read on with it as `cursor` before saying something is not there.",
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
      q: { type: "string", description: "Only entries whose name holds this." },
      sort: {
        type: "string",
        enum: ["name", "date"],
        description: "name if left out.",
      },
      order: {
        type: "string",
        enum: ["asc", "desc"],
        description: "asc if left out.",
      },
      limit: LIMIT,
      cursor: CURSOR,
    },
    [],
    (store, { pod: _, ...input }) => STORE_READS.entries(store, input),
  ),
  tool(
    "get_entry",
    "One entry: its records, each with its current version and the documents it came from.",
    { entry: id("entry") },
    ["entry"],
    (store, { entry }) => STORE_READS.entry(store, entry),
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
      STORE_READS.record(store, record, history === true),
  ),
  tool(
    "counts",
    "How many records, records with a current version, and entries the pod holds of each kind.",
    {},
    [],
    (store) => STORE_READS.counts(store),
  ),
  tool(
    "review",
    "What waits on the person, one list with a kind on each item: a writer's clock found behind, a source that went back to older states, a person's judgment someone else withdrew or replaced.",
    {},
    [],
    (store) => STORE_READS.review(store),
  ),
  tool(
    "left_out",
    "The records no entry holds, each with the reason it is left out and the judgment or patient profile that reason rests on.",
    {},
    [],
    (store) => STORE_READS.leftOut(store),
  ),
  tool(
    "list_imports",
    "The pod's imports and entry sessions, oldest first or newest first, a page at a time: when, by which adapter, from which documents, and how many records each began or changed.",
    {
      since: {
        type: "string",
        description: "Only those started at or after this time.",
      },
      order: {
        type: "string",
        enum: ["asc", "desc"],
        description: "asc, oldest first, if left out.",
      },
      limit: LIMIT,
      cursor: CURSOR,
    },
    [],
    (store, input) => STORE_READS.imports(store, input),
  ),
  tool(
    "list_activity",
    "Every act that changed the pod, oldest first, a page at a time: each import, entry session, connect, sync, matcher run and migration, and each judgment, note, question and retraction; with when, who said it, who wrote it down, whether a model proposed it, how many records it touched and a matcher run's cause.",
    { limit: LIMIT, cursor: CURSOR },
    [],
    (store, input) => STORE_READS.activity(store, input),
  ),
  tool(
    "get_import",
    "One import: each record it wrote, as added or changed; what its documents held that the adapter did not carry; and its findings.",
    { import: id("import") },
    ["import"],
    (store, input) => STORE_READS.import(store, input["import"]),
  ),
  tool(
    "list_subjects",
    "Whom the pod is about: each subject, with each patient profile a judgment ties to them or unties, counted as theirs or not; none when no one is known.",
    {},
    [],
    (store) => STORE_READS.subjects(store),
  ),
];
