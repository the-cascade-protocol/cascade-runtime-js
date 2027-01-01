// A body, and an answer, held to the vocabulary's schemas for the calls (api/*.schema.json, written into api.generated.ts).
// A refusal names the key and what the schema says it takes, in the schema's own `description`.
import type { Ajv2020, ErrorObject } from "ajv/dist/2020.js";
import { ajvClass } from "./ajv-class.js";
import {
  JUDGE_VERDICTS,
  SCHEMAS,
  VERDICTS,
  WRITE_CALLS,
  CALL_KEYS,
  type JudgeVerdict,
  type WriteCallName,
} from "./api.generated.js";

/** The keywords the schemas add to JSON Schema, declared so that ajv's strict mode takes them. */
const KEYWORDS = [
  "x-cascade-property",
  "x-cascade-properties",
  "x-cascade-path",
  "x-cascade-filled",
  "x-cascade-values",
  "x-cascade-value",
  "x-cascade-replaces",
  "x-cascade-named-by",
  "x-cascade-reads",
  "x-cascade-runtime-adds",
  "x-cascade-class",
  "x-cascade-default-fields",
];

type Problem = ErrorObject<string, Record<string, unknown>, Schema>;
type Schema = Record<string, unknown> & { description?: string };

/** Ajv with the schemas of `schemas` added, loaded when first needed rather than with the runtime. */
export async function ajvOf(schemas: Iterable<object>): Promise<Ajv2020> {
  const Ajv2020 = await ajvClass();
  const ajv = new Ajv2020({
    allErrors: true,
    verbose: true,
    strict: true,
    strictTypes: true,
    allowUnionTypes: true,
  });
  for (const keyword of KEYWORDS) ajv.addKeyword(keyword);
  for (const schema of schemas) ajv.addSchema(schema);
  return ajv;
}

let own: Promise<Ajv2020> | undefined;
/** The ajv holding the schemas of the calls that write, made once; a load that fails is tried again at the next call. */
function ownAjv(): Promise<Ajv2020> {
  const made = (own ??= ajvOf(Object.values(SCHEMAS)));
  made.catch(() => {
    if (own === made) own = undefined;
  });
  return made;
}

const idOf = (file: string): string => {
  const { $id } = SCHEMAS[file] as { $id: string };
  return $id;
};

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `a, b and c`. */
const listed = (words: readonly string[]): string =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;

/** `records[0].kind` for the JSON pointer `/records/0/kind`. */
const pathOf = (pointer: string): string =>
  pointer
    .split("/")
    .slice(1)
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce(
      (path, part) =>
        /^\d+$/.test(part)
          ? `${path}[${part}]`
          : path === ""
            ? part
            : `${path}.${part}`,
      "",
    );

/** The node `ref` points at: in the file it names, else in `file`, else in any file that holds the pointer. */
function followed(ref: string, file: string): Schema | undefined {
  const [name = "", pointer = ""] = ref.split("#");
  const parts = pointer.split("/").slice(1);
  for (const home of name === "" ? [file, ...Object.keys(SCHEMAS)] : [name]) {
    let node: unknown = SCHEMAS[home];
    for (const part of parts)
      node = object(node) ? node[part.replaceAll("~1", "/")] : undefined;
    if (object(node)) return node as Schema;
  }
  return undefined;
}

/** What a schema says it is, or what the schema it refers to or its `items` says it is, without the closing full stop. */
function described(
  schema: Schema | undefined,
  file: string,
): string | undefined {
  if (schema === undefined) return undefined;
  const text = schema.description;
  if (typeof text === "string") return text.replace(/\.$/, "");
  const { $ref: ref, items } = schema;
  if (typeof ref === "string") return described(followed(ref, file), file);
  return object(items) ? described(items as Schema, file) : undefined;
}

/** The sentences of a description, each with its full stop. */
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+/);

const article = (type: string): string =>
  type === "array"
    ? "a list"
    : type === "integer"
      ? "a whole number"
      : /^[aeiou]/.test(type)
        ? `an ${type}`
        : `a ${type}`;

/** What the schema takes of a value that failed `problem`'s keyword. */
function takes(problem: Problem): string {
  const { params } = problem;
  switch (problem.keyword) {
    case "type":
      return `is ${[params["type"]]
        .flat()
        .map((type) => article(String(type)))
        .join(" or ")}`;
    case "minItems":
      return `is a list of at least ${String(params["limit"])}`;
    case "maxItems":
      return `is a list of at most ${String(params["limit"])}`;
    case "minLength":
      return `is at least ${String(params["limit"])} character${params["limit"] === 1 ? "" : "s"}`;
    case "maxLength":
      return `is at most ${String(params["limit"])} character${params["limit"] === 1 ? "" : "s"}`;
    case "enum":
      return `is one of ${(params["allowedValues"] as unknown[]).map(String).join(", ")}`;
    case "const":
      return `is ${JSON.stringify(params["allowedValue"])}`;
    case "pattern":
      return "is malformed";
    default:
      return problem.message ?? "is not what the call takes";
  }
}

const shown = (value: unknown): string => {
  const text = JSON.stringify(value);
  return text === undefined
    ? "none"
    : text.length > 100
      ? `${text.slice(0, 97)}...`
      : text;
};

/**
 * The refusal for the problems ajv found in a body: unknown keys first, then a key the body lacks, then the first value
 * the schema does not take. `file` is the call's schema, where a `$ref` of the same file is read; `subject` is what the body is of at its top (the call, or a judgment's verdict), `keys` the
 * keys it takes there.
 */
function refusalOf(
  problems: readonly Problem[],
  file: string,
  subject: string,
  keys: readonly string[],
): string {
  const unknown = problems.filter(
    ({ keyword }) =>
      keyword === "unevaluatedProperties" || keyword === "additionalProperties",
  );
  const first = unknown[0];
  if (first !== undefined) {
    const others = unknown
      .filter(({ instancePath }) => instancePath === first.instancePath)
      .map(
        ({ params }) =>
          params["unevaluatedProperty"] ?? params["additionalProperty"],
      );
    const top = first.instancePath === "";
    const takenBy = top
      ? keys
      : Object.keys((first.parentSchema?.["properties"] as object) ?? {});
    return `${top ? subject : pathOf(first.instancePath)} takes no ${others.map(String).join(" or ")}: its keys are ${listed(takenBy)}.`;
  }
  const lacking = problems.find(({ keyword }) => keyword === "required");
  if (lacking !== undefined) {
    const key = String(lacking.params["missingProperty"]);
    const property = (
      lacking.parentSchema?.["properties"] as object | undefined
    )?.[key as never] as Schema | undefined;
    const what =
      sentencesOf(described(property, file) ?? "")[0]?.replace(/\.$/, "") ||
      undefined;
    const top = lacking.instancePath === "";
    return `${top ? subject : pathOf(lacking.instancePath)} takes ${key}${what === undefined ? "" : `: ${what}`}. It got none.`;
  }
  const [problem] = problems;
  if (problem === undefined) return `${subject} is refused by its schema`;
  const what = described(problem.parentSchema, file);
  const at = pathOf(problem.instancePath);
  return `${at === "" ? subject : at} ${takes(problem)}${what === undefined ? "" : `: ${what}`}. It got ${shown(problem.data)}.`;
}

/**
 * Loads ajv and compiles the check of each body a write call takes, one at a time with the event loop given back between,
 * so that the first `bodyRefusal` of a session costs what a later one does. Never rejects: a check that cannot be made is
 * made, and refused, by the call that needs it.
 */
export async function warmBodyChecks(): Promise<void> {
  try {
    const ajv = await ownAjv();
    for (const call of WRITE_CALLS) {
      const file = `${call}.schema.json`;
      const defs =
        call === "judge" ? ["judgment", ...Object.keys(VERDICTS)] : ["request"];
      for (const def of defs) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        ajv.getSchema(`${idOf(file)}#/$defs/${def}`);
      }
    }
  } catch {
    // The call that needs a check makes it again.
  }
}

/**
 * Why `body` is no body of `call`'s shape, or nothing when it is: its keys and the form of each value, never what a name
 * names. A `judge` body is held to the arm of its verdict.
 */
export async function bodyRefusal(
  call: WriteCallName,
  body: unknown,
): Promise<string | undefined> {
  if (!object(body)) return "the body is no JSON object";
  const ajv = await ownAjv();
  const file = `${call}.schema.json`;
  let def = "request";
  let subject: string = call;
  let keys: readonly string[] = CALL_KEYS[call];
  if (call === "judge") {
    const { verdict } = body;
    if (typeof verdict === "string" && Object.hasOwn(VERDICTS, verdict)) {
      def = verdict;
      subject = verdict;
      keys = VERDICTS[verdict as JudgeVerdict].keys;
    } else if (typeof verdict === "string") {
      const request = (SCHEMAS[file] as { $defs: { request: Schema } }).$defs
        .request;
      const rule = sentencesOf(request.description ?? "").at(-1);
      return `verdict is one of ${JUDGE_VERDICTS.join(", ")}, not ${JSON.stringify(verdict)}.${rule ? ` ${rule}` : ""}`;
    } else def = "judgment";
  }
  const validate = ajv.getSchema(`${idOf(file)}#/$defs/${def}`);
  if (validate === undefined)
    throw new Error(`${file} has no ${def}: the runtime's schemas are stale`);
  if (validate(body)) return undefined;
  return refusalOf(
    (validate.errors ?? []) as unknown as Problem[],
    file,
    subject,
    keys,
  );
}

/**
 * A check of a value against a def of one of `schemas`, which says what is wrong with it or nothing when it holds, made
 * once for all the checks that follow: for an answer to a call, in a test or in a conformance run.
 */
export async function schemaChecker(
  schemas: Readonly<Record<string, object>>,
): Promise<(file: string, def: string, value: unknown) => string | undefined> {
  const ajv = await ajvOf(Object.values(schemas));
  return (file, def, value) => {
    const { $id } = schemas[file] as { $id: string };
    const validate = ajv.getSchema(`${$id}#/$defs/${def}`);
    if (validate === undefined) return `${file} has no ${def}`;
    if (validate(value)) return undefined;
    return (validate.errors ?? [])
      .map(
        ({ instancePath, message, params }) =>
          `${instancePath === "" ? "the value" : instancePath} ${message ?? "fails"} ${JSON.stringify(params)}`,
      )
      .slice(0, 8)
      .join("; ");
  };
}

/** The checker of the answers of the calls that write, over the schemas the runtime carries. */
export async function answerChecker(): Promise<
  (call: WriteCallName, answer: unknown) => string | undefined
> {
  const check = await schemaChecker(SCHEMAS);
  return (call, answer) => check(`${call}.schema.json`, "answer", answer);
}
