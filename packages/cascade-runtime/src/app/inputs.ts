// What each PodApi operation may be sent over `/api`: its fields' types, checked at the route before PodApi runs. The
// route checks shape only; PodApi still checks meaning, and `typed` in `pod-api.ts` for the browser, which has no
// route. A refusal reads as PodApi's own: `<field> must be <what>`.
import { z } from "zod";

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
const sortBy = z.enum(["name", "date"], { error: "name or date" });
const order = z.enum(["asc", "desc"], { error: "asc or desc" });
const waitFor = z.union([z.literal(true), z.literal("change")], {
  error: 'true or "change"',
});

const input = <Shape extends z.ZodRawShape>(shape: Shape) =>
  z.looseObject(shape, { error: "the input must be an object" }).partial();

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
    kind: string,
    status: string,
    q: string,
    sort: sortBy,
    order,
    limit: positiveInteger,
    cursor: string,
    fields: z.array(string, { error: "a list of strings" }),
  }),
  entry: input({ pod: string, entry: string }),
  record: input({ pod: string, record: string, history: boolean }),
  counts: input({ pod: string }),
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
  // A write's body is checked by the write itself, which answers what is wrong with it as the feature says (D1).
  enter: input({
    pod: string,
    id: z.unknown(),
    records: z.unknown(),
    saidBy: z.unknown(),
    draftedByModel: z.unknown(),
  }),
  judge: input({
    pod: string,
    id: z.unknown(),
    verdict: z.unknown(),
    members: z.unknown(),
    saidBy: z.unknown(),
    draftedByModel: z.unknown(),
  }),
  annotate: input({
    pod: string,
    id: z.unknown(),
    text: z.unknown(),
    about: z.unknown(),
    purpose: z.unknown(),
    saidBy: z.unknown(),
    draftedByModel: z.unknown(),
  }),
  retract: input({
    pod: string,
    id: z.unknown(),
    what: z.unknown(),
    saidBy: z.unknown(),
    draftedByModel: z.unknown(),
  }),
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
