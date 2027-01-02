// The model's read tools on the store's calls (#1124): each takes what it wants by its parameters, as the calls do.
// `TOOLS` in `pod-tools.ts` lists them.
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { DeclaredTool, PodReads, ToolInput } from "./pod-tools.js";
import type { InputSchema } from "./check.js";
import type {
  AdapterGap,
  CountSplit,
  DocumentGaps,
  RecordInclude,
  RecordRead,
} from "./reads.js";

import type { StoreCalls } from "@cascade-runtime/pod-store";

/**
 * The store's reads as the app API gives them (#1124), with references and short rows. A read by id or reference refuses
 * one the pod does not hold; `null` is only where "none" is an answer. The model's tools read through `TOOL_READS`.
 */
export const STORE_READS = {
  entries: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    store.entries({
      ...entriesAsked(asked),
      ...(asked["fields"] === undefined
        ? {}
        : { fields: asked["fields"] as string[] }),
    }),
  entry: (store: StoreCalls, id: unknown) =>
    found(store.entry(String(id ?? "")), "entry", id),
  record: (
    store: StoreCalls,
    id: unknown,
    history = false,
    include?: readonly RecordInclude[],
  ) =>
    found(
      store.record(String(id ?? ""), {
        history,
        ...(include === undefined ? {} : { include }),
      }),
      "record",
      id,
    ),
  counts: (
    store: StoreCalls,
    asked: Readonly<Record<string, unknown>> = {},
  ) => ({
    kinds: store.counts({
      ...filtersAsked(asked),
      ...(asked["by"] === undefined ? {} : { by: asked["by"] as CountSplit[] }),
    }),
  }),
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

/** The filters a read of entries or of counts asks for: which entries, whatever the sort and the page. */
function filtersAsked(asked: Readonly<Record<string, unknown>>) {
  return {
    ...pick(asked, "kind", "q"),
    ...Object.fromEntries(
      FILTERS.flatMap((name) =>
        asked[name] === undefined ? [] : [[name, asked[name]]],
      ),
    ),
  };
}

/** The filters that take their value as it is: a true or false, a status or a list of them, a class or a list of them. */
const FILTERS = [
  "status",
  "notStatus",
  "answered",
  "entered",
  "hasText",
  "noneKnown",
  "notSupplement",
  "class",
  "conditionStatus",
] as const;

/** What a read of entries asks for but its fields: the filters, the sort and the page. */
function entriesAsked(asked: Readonly<Record<string, unknown>>) {
  return {
    ...filtersAsked(asked),
    ...pick(asked, "cursor", "test"),
    ...(asked["sort"] === undefined ? {} : { sort: asked["sort"] as "name" }),
    ...(asked["order"] === undefined ? {} : { order: asked["order"] as "asc" }),
    ...(asked["limit"] === undefined
      ? {}
      : { limit: asked["limit"] as number }),
  };
}

/**
 * A read's answer without the references the reads give beside full names (`ref`, and `entryRef`, `versionRef` and
 * the like): the model's tools give what they gave before the reads did, until the conversation work moves them to
 * references.
 */
function unreferenced<T>(value: T): T {
  if (Array.isArray(value)) return value.map(unreferenced) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/^(ref|[a-z][A-Za-z]*Refs?)$/.test(key))
      .map(([key, each]) => [key, unreferenced(each)]),
  ) as T;
}

/**
 * An entry without the taking answers, which name their person and judgment by reference: the model's tools give what
 * they gave before the reads did.
 */
function unanswered<T extends object>(entry: T): T {
  return Object.fromEntries(
    Object.entries(entry).filter(
      ([key]) => key !== "takingAnswer" && key !== "takingAnswers",
    ),
  ) as T;
}

/** How many visits not sent the model's tool gives at most. */
const NOT_SENT = 20;

/**
 * A page of entries with its first `NOT_SENT` visits not sent, each with the number of its records in place of them, and
 * how many more there are: a pod may name hundreds, and the model is given no more than it can read.
 */
function fewNotSent<
  T extends {
    readonly visitsNotSent?: readonly {
      readonly records: readonly unknown[];
    }[];
  },
>(page: T) {
  const all = page.visitsNotSent;
  if (all === undefined) return page;
  return {
    ...page,
    visitsNotSent: all
      .slice(0, NOT_SENT)
      .map((visit) => ({ ...visit, records: visit.records.length })),
    ...(all.length > NOT_SENT
      ? { moreVisitsNotSent: all.length - NOT_SENT }
      : {}),
  };
}

/** How many gaps the model's tool gives with their places at most. */
const PLACES = 50;

/** A gap's kind as the model is told it: the last part of its name. */
const kindWord = (kind: string): string =>
  kind.slice(Math.max(kind.lastIndexOf("#"), kind.lastIndexOf("/")) + 1);

/** A gap as the model is told it, each step of an XPath by its element's name alone. */
const gapTold = ({ kind, at, value }: AdapterGap) => ({
  kind: kindWord(kind),
  at: at.replace(
    /\*\[local-name\(\)='([^']*)' and namespace-uri\(\)='[^']*'\]/g,
    "$1",
  ),
  value,
});

/** How many gaps there are of each kind. */
function gapCounts(gaps: readonly AdapterGap[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { kind } of gaps)
    counts[kindWord(kind)] = (counts[kindWord(kind)] ?? 0) + 1;
  return counts;
}

/**
 * What the adapter reported of a record in the documents its current revision was read from, as the model is told it:
 * how many of each kind, or with `places` each gap; `not known` where the pod does not say. Nothing where the adapter
 * reported nothing, and of a record no import read.
 */
function gapsOfRecord(
  all: readonly DocumentGaps[],
  documents: readonly string[],
  places: boolean,
): { adapterGaps?: unknown } {
  const of = all.filter(({ document }) => documents.includes(document));
  if (of.length === 0) return {};
  if (of.every(({ gaps }) => gaps === null))
    return { adapterGaps: "not known" };
  const gaps = of.flatMap((each) => each.gaps ?? []);
  if (gaps.length === 0) return {};
  return { adapterGaps: places ? gaps.map(gapTold) : gapCounts(gaps) };
}

/** An entry with the gaps of each of its records beside it. */
function gapsOfMembers<
  E extends {
    readonly members?: readonly {
      readonly record: string;
      readonly documents: readonly string[];
    }[];
  },
>(store: StoreCalls, entry: E): E {
  // An app's stand-in for the store, in its tests of these tools, may leave the list out.
  if (entry.members === undefined) return entry;
  return {
    ...entry,
    members: entry.members.map((member) => ({
      ...member,
      ...gapsOfRecord(
        store.record(member.record, { include: ["adapterGaps"] })
          ?.adapterGaps ?? [],
        member.documents,
        false,
      ),
    })),
  };
}

/** A record as the model is told it: its gaps are those of the documents its current revision was read from. */
function recordTold(
  store: StoreCalls,
  id: unknown,
  history = false,
  places = false,
): Omit<RecordRead, "adapterGaps"> & { readonly adapterGaps?: unknown } {
  const {
    adapterGaps = [],
    revisions = [],
    ...record
  } = STORE_READS.record(store, id, true, ["adapterGaps"]);
  const current = revisions.find(({ id }) => id === record.current?.revision);
  return {
    ...unreferenced({ ...record, ...(history ? { revisions } : {}) }),
    ...gapsOfRecord(adapterGaps, current?.documents ?? [], places),
  };
}

/** An import's gaps as the model is told them: how many of each kind, or the places of one kind, at most `PLACES`. */
function gapsOfImport(all: readonly DocumentGaps[], kind: unknown) {
  const unknown = all.filter(({ gaps }) => gaps === null).length;
  const gaps = all.flatMap((each) => each.gaps ?? []);
  const asked = gaps.filter((gap) => kindWord(gap.kind) === kind);
  return {
    adapterGaps:
      unknown > 0 && unknown === all.length
        ? "not known"
        : kind === undefined
          ? gapCounts(gaps)
          : asked
              .slice(0, PLACES)
              .map((gap) => ({ ...gapTold(gap), record: gap.record })),
    ...(unknown > 0 && unknown < all.length
      ? { documentsWithGapsNotKnown: unknown }
      : {}),
    ...(kind !== undefined && asked.length > PLACES
      ? { moreAdapterGaps: asked.length - PLACES }
      : {}),
  };
}

/** The reads as the model's tools give them: the same answers, whole rows for entries, and no reference. */
export const TOOL_READS = {
  ...STORE_READS,
  entries: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    fewNotSent(unreferenced(store.entries(entriesAsked(asked), "whole"))),
  entry: (store: StoreCalls, id: unknown) =>
    gapsOfMembers(
      store,
      unanswered(unreferenced(STORE_READS.entry(store, id))),
    ),
  record: recordTold,
  review: (store: StoreCalls) => unreferenced(STORE_READS.review(store)),
  leftOut: (store: StoreCalls) => unreferenced(STORE_READS.leftOut(store)),
  imports: (store: StoreCalls, asked: Readonly<Record<string, unknown>>) =>
    unreferenced(STORE_READS.imports(store, asked)),
  import: (store: StoreCalls, id: unknown, kind?: unknown) => {
    const { adapterGaps = [], ...read } = STORE_READS.import(store, id);
    return { ...unreferenced(read), ...gapsOfImport(adapterGaps, kind) };
  },
  subjects: (store: StoreCalls) => unreferenced(STORE_READS.subjects(store)),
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

/** What `negative` on an entry means, as `list_entries` and `get_entry` tell a model. */
const NEGATIVE =
  "An entry with `negative: true` is one its source says no of, whatever its kind and its status (not to take, not taken, not given, not done, not there, disproven, none known, only planned or proposed, called off, entered in error), so never state it as something the person has, takes or had done.";

/** What `disagreements` on an entry means, as `list_entries` and `get_entry` tell a model. */
const DISAGREES =
  "An entry with `disagreements` has records that do not agree: `do-not-take`, one says do not take it, or its ingredient; `says-no`, one says it was ruled out, not found or not done, or that none is known, and another does not; `one-stopped`, a medication one record says is taken or prescribed now and another, at times in an entry of its own, says was stopped or put on hold; `one-not-taken`, a medication one record says is taken or prescribed now and a list says is not taken; `no-stop-date`, a medication whose source gave a start and no stop and no status, so it may still be taken and no source says that it is; `status-not-known`, a medication whose source gave the day its use ends, which is still to come, and no status that says whether it is taken; `still-active`, an allergy or a condition one record says is active and another says is over, so never say that the person no longer has it; and of a result, `different-result-values`, another record gives a value other than the one here; `different-result-units`, another gives it in another unit; `critical-value-not-shown`, a record gives a value that is not the one here and its source flags it critical, which get_entry shows with its members; `flag-not-shown`, another gives a value that cannot be compared with the one here and flags it; `flag-words-not-shown`, another has words for its flag, which get_entry gives in its `fields`, as `resultInterpretationText`, and nothing says what they mean; `same-number-plan`, a vaccine, a procedure or a visit that was done or begun, whose source gave the same number to a plan too (planned, or not to be done), so say that its source may plan another, and say that it was done only where its `status` is `completed`, or a visit's `finished`: one that is `stopped`, `on-hold` or `in-progress` was begun and not completed. Say that beside its status, and never say which record is right.";

/** What `value`, `unit` and `flag` on a result mean, as `list_entries` tells a model. */
const VALUE =
  "A result has its `value`, its `unit` and its `flag`, the code its source gave, or a list of them: `HH` is critical high, `LL` critical low and `AA` critical abnormal, so say of such a result that its source flagged it critical. One with no `flag` was given none by a code, which does not say that it is normal.";

/** What `flagWords` on a result means, as `list_entries` and `get_entry` tell a model. */
const FLAG_WORDS =
  "A result with `flagWords` has words its laboratory gave for a flag, as `Critical high` with no code: give them as the laboratory's own words (`the laboratory wrote: Critical high`), and never turn them into a code or a rank.";

/** What `flaggedComponents` on an entry means, as `list_entries` and `get_entry` tell a model. */
const FLAGGED =
  "A result with `flaggedComponents` has parts that its source flagged, each with its own value and its own flag, as the systolic of a blood pressure of 210 over 80 flagged critical high: say which part is flagged and its value (`systolic 210: critical high`), never that the whole result is.";

/** What `notKnown` on a result means, as `list_entries` and `get_entry` tell a model. */
const NO_VALUE =
  "A result with `notKnown` has its laboratory's own reason in place of a value: give the `words` as the laboratory wrote them (`Sample spoiled, please repeat`), or the `labels` where there are none, and say that the reason is the laboratory's. A reason with no `component` is of the whole alone, and its parts may still have numbers, as of a blood pressure of 120 over 80 whose whole is `Not Applicable`: read them with get_entry, in the `fields` whose `part` starts with `component`, and give them too. A trace and positive or negative infinity are what the laboratory found: say them as the result, never as a missing one.";

/** What `adapterGaps` means, as `get_entry`, `get_record` and `get_import` tell a model. */
const GAPS =
  "`adapterGaps` counts, by kind, what the adapter reported as it read the source and did not write, or wrote with a loss, as `doseAndRateNotCarried`: where it has a dose, a range, a date or a status, say that something the source says of it did not come in, and never that the source does not say it. `not known` is of a source read before the pod kept these, never that there were none.";

/** The read tools on the store's calls, as `TOOLS` declares them. */
export const STORE_DECLARED: readonly DeclaredTool[] = [
  tool(
    "list_entries",
    `A pod's entries: each allergy, condition, medication or other thing the person has once, however many sources hold it, and each relative's family history, which is what a source says of that relative and never something the person has. ${NEGATIVE} ${DISAGREES} ${VALUE} ${FLAG_WORDS} ${FLAGGED} ${NO_VALUE} Filter by kind, status and name, sorted and a page at a time; each names its records. A page with \`next\` is not the whole list: read on with it as \`cursor\` before saying something is not there. A read of kind encounter that nothing narrows also gives \`visitsNotSent\`, visits the records name that no source sent, at most twenty, and \`moreVisitsNotSent\` counts the rest.`,
    {
      kind: {
        type: "string",
        description:
          "allergy, condition, medication, lab-result, observation, immunization, procedure, report, note, variant, dispense, specimen, family-history, encounter, practitioner. A family-history entry is a relative's: its name is the relationship, and get_entry gives the relative's conditions. A result nobody has said is a laboratory's, or is not, is under lab-result and observation both, its `laboratory` answer unknown.",
      },
      status: {
        type: "string",
        description:
          "The kind's own status, such as active. Active also lists a medication of status unknown whose source gave no stop date, or a last day that is still to come: its `disagreements` has `no-stop-date` or `status-not-known`, and the second comes on the list on the day the use starts and leaves it by itself once its last day is past. It leaves out one with `no-stop-date`, `one-stopped`, `one-not-taken` or `status-not-known` that the person says they stopped taking, until a source says something new or lists another course, which the list has while that runs. Active also lists an allergy that reads resolved or inactive while another record says it is active: its `disagreements` has `still-active`, and it leaves the list once the person says that it is no longer there. So it does a condition that reads resolved, inactive or in remission, for as long as its records disagree.",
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
    (store, { pod: _, ...input }) => TOOL_READS.entries(store, input),
  ),
  tool(
    "get_entry",
    `One entry: its records, each with its current version and the documents it came from. ${NEGATIVE} ${DISAGREES} ${FLAG_WORDS} ${FLAGGED} ${NO_VALUE} Of a record, ${GAPS} get_record gives the places.`,
    { entry: id("entry") },
    ["entry"],
    (store, { entry }) => TOOL_READS.entry(store, entry),
  ),
  tool(
    "get_record",
    `One record: its kind, its current revision and version, the entry it is in, the judgments naming it or one of its revisions, and with history every revision in the order the pod wrote them, which is the order of the imports and not newest first: the newest is the current one, whatever its place. ${GAPS}`,
    {
      record: id("record"),
      history: { type: "boolean", description: "Every revision too." },
      gaps: {
        type: "boolean",
        description:
          "Each of adapterGaps with its place in the source and the value there, in place of the counts.",
      },
    },
    ["record"],
    (store, { record, history, gaps }) =>
      TOOL_READS.record(store, record, history === true, gaps === true),
  ),
  tool(
    "counts",
    "How many records, records with a current version, and entries the pod holds of each kind.",
    {},
    [],
    (store) => TOOL_READS.counts(store),
  ),
  tool(
    "review",
    "What waits on the person, one list with a kind on each item: a writer's clock found behind, a source that went back to older states, a person's judgment someone else withdrew or replaced, two answers of one person to whether they take a medicine that differ, one of a day no one knows (`taking-answers-differ`: ask which holds now), records of one thing that disagree (`do-not-take`, one says do not take it, or `says-no`, one says no and another does not), which names the records of both sides and never says which is right, and a medication whose records do not settle whether it is taken (`one-stopped`, one, at times in an entry of its own, says it was stopped or put on hold; `one-not-taken`, a list says it is not taken; `no-stop-date`, its source gave no stop date, one item for all the medications one source lists so), which asks whether the person takes it, each medication answered on its own, and an allergy one record says is over and another says is active (`still-active`), which asks whether it is still there, each allergy on its own.",
    {},
    [],
    (store) => TOOL_READS.review(store),
  ),
  tool(
    "left_out",
    "The records no entry holds, each with the reason it is left out and the judgment or patient profile that reason rests on.",
    {},
    [],
    (store) => TOOL_READS.leftOut(store),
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
    (store, input) => TOOL_READS.imports(store, input),
  ),
  tool(
    "list_activity",
    "Every act that changed the pod, oldest first, a page at a time: each import, entry session, connect, sync, matcher run and migration, and each judgment, note, question and retraction; with when, who said it, who wrote it down, whether a model proposed it and which (proposedBy: its id, label and version), how many records it touched and a matcher run's cause.",
    { limit: LIMIT, cursor: CURSOR },
    [],
    (store, input) => TOOL_READS.activity(store, input),
  ),
  tool(
    "get_import",
    `One import: each record it wrote, as added or changed; \`notCarried\`, the places of its documents that no rule of the adapter reads, counted; what the adapter reported; and its findings. ${GAPS}`,
    {
      import: id("import"),
      gaps: {
        type: "string",
        description:
          "A kind of adapterGaps, such as doseAndRateNotCarried: gives those of that kind with their places, values and records, at most fifty, in place of the counts; `moreAdapterGaps` counts the rest.",
      },
    },
    ["import"],
    (store, input) => TOOL_READS.import(store, input["import"], input["gaps"]),
  ),
  tool(
    "list_subjects",
    "Whom the pod is about: each subject, with each patient profile a judgment ties to them or unties, counted as theirs or not; none when no one is known.",
    {},
    [],
    (store) => TOOL_READS.subjects(store),
  ),
];
