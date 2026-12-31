// What each PodApi operation may be sent over `/api`: its fields' types, checked at the route before PodApi runs. The
// route checks shape only; PodApi still checks meaning, and `typed` in `pod-api.ts` for the browser, which has no
// route. A refusal reads as PodApi's own: `<field> must be <what>`.
import { z } from "zod";
import {
  CALL_KEYS,
  type AnnotateBody,
  type EnterBody,
  type JudgeBody,
  type RetractBody,
  type WriteCallName,
} from "../api.generated.js";

const string = z.string({ error: "a string" });
const boolean = z.boolean({ error: "true or false" });
const positiveInteger = z
  .int({ error: "a whole number from 1" })
  .positive({ error: "a whole number from 1" });
const object = z.custom<Record<string, unknown>>(
  (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value),
  { error: "an object" },
);
const statuses = z.union(
  [string, z.array(z.union([string, z.null()]), { error: "a list" })],
  { error: "a status, or a list of them with null for none stated" },
);
const sortWord = z.enum(["name", "date", "unanswered", "records"], {
  error: "name, date, unanswered or records",
});
const sortBy = z.union([sortWord, z.array(sortWord, { error: "a list" })], {
  error: "name, date, unanswered or records, or a list of them",
});
const order = z.enum(["asc", "desc"], { error: "asc or desc" });
const waitFor = z.union([z.literal(true), z.literal("change")], {
  error: 'true or "change"',
});

const input = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.looseObject(shape, { error: "the input must be an object" }).partial();

type KeysOf<B> = B extends unknown ? keyof B : never;
type ValueOf<B, K extends PropertyKey> = B extends unknown
  ? K extends keyof B
    ? B[K]
    : never
  : never;

/** Each key a call's body may carry, whichever arm, of the type its schema gives it, and checked for nothing. */
function body<B extends object>(call: WriteCallName) {
  return Object.fromEntries(
    CALL_KEYS[call].map((key) => [key, z.unknown()]),
  ) as unknown as {
    [K in KeysOf<B> & string]: z.ZodType<ValueOf<B, K>, ValueOf<B, K>>;
  };
}

export const INPUT_SCHEMAS = {
  pods: input({}),
  held: input({}),
  pod: input({ pod: string }),
  trend: input({
    pod: string,
    test: string,
    medication: string,
    named: boolean,
  }),
  classes: input({ pod: string }),
  panel: input({ pod: string, panel: string }),
  table: input({ id: string, q: string, page: positiveInteger, code: string }),
  tool: input({ pod: string, tool: string, input: object }),
  makePod: input({ person: string, encrypt: boolean }),
  waiting: input({ pod: string }),
  waitingWords: input({ pod: string }),
  confirmWords: input({
    pod: string,
    word2: string,
    word5: string,
    password: string,
    username: string,
  }),
  unlock: input({ pod: string, secret: string }),
  lock: input({}),
  deleteAll: input({}),
  resetAll: input({}),
  checkTables: input({}),
  setWorldDate: input({ date: string }),
  hospitals: input({ q: string }),
  connect: input({ pod: string, fhirBase: string }),
  connection: input({
    pod: string,
    connection: positiveInteger,
    wait: waitFor,
  }),
  bring: input({ pod: string, connection: positiveInteger }),
  entries: input({
    pod: string,
    kind: z.union([string, z.array(string, { error: "a list of strings" })], {
      error: "a word or a list of them",
    }),
    status: statuses,
    notStatus: statuses,
    q: string,
    answered: boolean,
    entered: boolean,
    hasText: boolean,
    noneKnown: boolean,
    notSupplement: boolean,
    class: z.union([string, z.array(string, { error: "a list of strings" })], {
      error: "a word or a list of them",
    }),
    conditionStatus: z.union(
      [string, z.array(string, { error: "a list of strings" })],
      { error: "a word or a list of them" },
    ),
    test: string,
    sort: sortBy,
    order,
    limit: positiveInteger,
    cursor: string,
    fields: z.array(string, { error: "a list of strings" }),
  }),
  entry: input({ pod: string, entry: string }),
  record: input({
    pod: string,
    record: string,
    history: boolean,
    include: z.array(string, { error: "a list of strings" }),
  }),
  counts: input({
    pod: string,
    kind: string,
    status: statuses,
    notStatus: statuses,
    q: string,
    answered: boolean,
    entered: boolean,
    hasText: boolean,
    noneKnown: boolean,
    notSupplement: boolean,
    class: z.union([string, z.array(string, { error: "a list of strings" })], {
      error: "a word or a list of them",
    }),
    conditionStatus: z.union(
      [string, z.array(string, { error: "a list of strings" })],
      { error: "a word or a list of them" },
    ),
    by: z.array(string, { error: "a list of strings" }),
  }),
  review: input({ pod: string }),
  leftOut: input({ pod: string }),
  imports: input({
    pod: string,
    since: string,
    order,
    limit: positiveInteger,
    cursor: string,
  }),
  activity: input({ pod: string, limit: positiveInteger, cursor: string }),
  audit: input({ pod: string, limit: positiveInteger, cursor: string }),
  import: input({ pod: string, import: string }),
  subjects: input({ pod: string }),
  codes: input({
    pod: string,
    codes: z.array(string, { error: "a list of strings" }),
  }),
  agreement: input({ pod: string }),
  unheldTables: input({ pod: string }),
  refOf: input({ pod: string, iri: string }),
  refResolve: input({
    pod: string,
    refs: z.union([string, z.array(string, { error: "a list of strings" })], {
      error: "a reference or a list of them",
    }),
  }),
  refFind: input({ text: string }),
  refCheck: input({
    pod: string,
    refs: z.array(string, { error: "a list of strings" }),
  }),
  // A write's body is typed here from its call's schema and refused by the call, never before it: a body refused at the
  // route would leave no audit record (U1), and the call's refusal names the key and what it takes (D1).
  enter: input({ pod: string, ...body<EnterBody>("enter") }),
  judge: input({ pod: string, ...body<JudgeBody>("judge") }),
  annotate: input({ pod: string, ...body<AnnotateBody>("annotate") }),
  retract: input({ pod: string, ...body<RetractBody>("retract") }),
};

/** The operations that write: the body they take is a write's, and a refusal of it is `{ written: false, refused }`. */
export const WRITE_OPERATIONS: readonly Operation[] = [
  "enter",
  "judge",
  "annotate",
  "retract",
];

export type Operation = keyof typeof INPUT_SCHEMAS;

/** Only the fields a schema names: its `looseObject` lets the server take others, but a caller may not send them. */
type Named<T> = { [P in keyof T as string extends P ? never : P]: T[P] };

/** What `operation` may be sent, as its route's schema says. */
export type Input<K extends Operation> = Named<
  z.input<(typeof INPUT_SCHEMAS)[K]>
>;

/** The sentence an input the schema refused is refused with, PodApi's own for the same input. */
export function refusalOf(error: {
  readonly issues: readonly {
    readonly path: readonly PropertyKey[];
    readonly message: string;
  }[];
}): string {
  const [issue] = error.issues;
  if (issue === undefined) return "the input must be an object";
  const [field] = issue.path;
  return field === undefined
    ? issue.message
    : `${String(field)} must be ${issue.message}`;
}
