// Writes the runtime's description of its calls from the vocabulary's api/*.schema.json: the types of each write call's body
// and answer, the verdict table of `judge`, each kind's default fields and the schemas a body is held to at run time; and
// from its ontologies/cascade.ttl, the statuses that say a person has a condition now. The
// output is committed, because the jobs that typecheck do not check the vocabulary out; a test regenerates it from the
// sibling vocabulary and fails when it is stale.
//
//   node scripts/api.mjs [--vocabulary <folder>]
//
// A write call is a schema with `$defs` `request`, `answer` and `written`; one added to api/ is picked up by running this
// again. A construct the generator does not know is an error, never a guess.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as prettier from "prettier";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = "packages/cascade-runtime/src/api.generated.ts";
const DEFAULTS = "packages/pod-store/src/default-fields.generated.ts";
const STATUSES = "packages/cascade-runtime/src/statuses.generated.ts";
const COMMON = "common.schema.json";
const MEMBER = "prov:hadMember";
/** A shared object that a type names, by the name of its def; the others are written where they are used. */
const NAMED = { model: "DraftedByModel" };

const pascal = (word) => word.replace(/^./, (first) => first.toUpperCase());

/** Every `*.schema.json` of the vocabulary's api/ folder by its file name, and the API's version. */
function read(folder) {
  const api = join(folder, "api");
  const docs = {};
  for (const name of readdirSync(api).sort())
    if (name.endsWith(".schema.json"))
      docs[name] = JSON.parse(readFileSync(join(api, name), "utf8"));
  const { version } = JSON.parse(
    readFileSync(join(api, "version.json"), "utf8"),
  );
  return { docs, version };
}

/** The node a `$ref` of a node in `file` points at, and the file it is in. */
function follow(docs, file, ref) {
  const [name, pointer = ""] = ref.split("#");
  const target = name === "" ? file : name;
  let node = docs[target];
  if (node === undefined) throw new Error(`${file}: ${ref} names no schema`);
  for (const part of pointer.split("/").slice(1)) {
    node = node?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
    if (node === undefined) throw new Error(`${file}: ${ref} names nothing`);
  }
  return { node, file: target, pointer };
}

/** The node itself, whatever `$ref` chain it is at the end of. */
function resolved(docs, file, node) {
  while (node.$ref !== undefined)
    ({ node, file } = follow(docs, file, node.$ref));
  return { node, file };
}

/** What `keyword` says of a node, or of the first node its `$ref` chain reaches that says it. */
function along(docs, file, node, keyword) {
  while (node[keyword] === undefined && node.$ref !== undefined)
    ({ node, file } = follow(docs, file, node.$ref));
  return node[keyword];
}

/** Keywords that say what a value must be without changing the TypeScript type it has: ajv holds the body to them. */
const CHECKED = new Set([
  "description",
  "title",
  "$comment",
  "$schema",
  "$id",
  "$defs",
  "default",
  "examples",
  "pattern",
  "format",
  "contentEncoding",
  "contentMediaType",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "unevaluatedProperties",
  "required",
  "not",
]);
/** Keywords the generator reads to make a type. */
const TYPED = new Set([
  "$ref",
  "const",
  "enum",
  "oneOf",
  "anyOf",
  "allOf",
  "properties",
  "additionalProperties",
  "type",
  "items",
]);

/** Throws, naming the file and the keyword, on a keyword of `node` the generator neither reads nor leaves to ajv. */
function known(file, node) {
  for (const keyword of Object.keys(node))
    if (
      !TYPED.has(keyword) &&
      !CHECKED.has(keyword) &&
      !keyword.startsWith("x-")
    )
      throw new Error(
        `${file}: the generator does not handle the keyword ${keyword} (in ${JSON.stringify(node).slice(0, 80)}): say how it types, or add it to the generator`,
      );
}

const comment = (text) =>
  text === undefined ? "" : `/** ${text.replaceAll("*/", "*\\/")} */\n`;

/** The object a node describes, with what its `allOf` adds: each key's schema, its file, which are required, and the schema of its other keys. */
function objectOf(docs, file, node) {
  const keys = new Map();
  const required = new Set();
  let others;
  const add = (at, inFile) => {
    const { node: here, file: home } = resolved(docs, inFile, at);
    known(home, here);
    const { additionalProperties: more } = here;
    if (more !== null && typeof more === "object")
      others = { schema: more, file: home };
    for (const part of here.allOf ?? []) add(part, home);
    for (const [key, schema] of Object.entries(here.properties ?? {})) {
      const before = keys.get(key);
      keys.set(key, {
        schema,
        file: home,
        description:
          schema.description ??
          (before === undefined ? undefined : before.description),
      });
    }
    for (const key of here.required ?? []) required.add(key);
  };
  add(node, file);
  return { keys, required, others };
}

/** The defs outside common.schema.json that a type names by their file and def (EnterNode): `enter` nests nodes in nodes. */
const SHARED = new Set([
  "enter.schema.json#/$defs/scalar",
  "enter.schema.json#/$defs/node",
  "enter.schema.json#/$defs/nodes",
]);

/** The TypeScript type a node describes, with the shared objects it uses added to `named`. */
export function typeOf(docs, file, node, named) {
  known(file, node);
  if (node.$ref !== undefined) {
    const target = follow(docs, file, node.$ref);
    const word = target.pointer.split("/").at(-1);
    if (target.file === COMMON && target.node.type === "object") {
      const name = NAMED[word] ?? pascal(word);
      named.set(name, target);
      return name;
    }
    // A def a type names, because it holds itself or is used by many keys, is declared once, under its file's name.
    const place = `${target.file}#${target.pointer}`;
    if (SHARED.has(place)) {
      const name = `${pascal(target.file.split(".")[0])}${pascal(word)}`;
      named.set(name, target);
      return name;
    }
    return typeOf(docs, target.file, target.node, named);
  }
  if ("const" in node) return JSON.stringify(node.const);
  if (node.enum !== undefined)
    return node.enum.map((value) => JSON.stringify(value)).join(" | ");
  const options = node.oneOf ?? node.anyOf;
  if (options !== undefined)
    return [
      ...new Set(options.map((one) => typeOf(docs, file, one, named))),
    ].join(" | ");
  if (
    node.allOf !== undefined ||
    node.properties !== undefined ||
    (node.additionalProperties !== null &&
      typeof node.additionalProperties === "object")
  )
    return objectType(docs, file, node, named);
  const type = node.type;
  if (Array.isArray(type))
    return type
      .map((one) => typeOf(docs, file, { type: one }, named))
      .join(" | ");
  switch (type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `${wrapped(typeOf(docs, file, node.items ?? {}, named))}[]`;
    case "object":
      return "{ [key: string]: unknown }";
    default:
      throw new Error(`${file}: no type for ${JSON.stringify(node)}`);
  }
}

const wrapped = (type) =>
  /^[\w.]+$|^\{[^|]*\}$/.test(type) && !type.includes("|") ? type : `(${type})`;

function objectType(docs, file, node, named) {
  const { keys, required, others } = objectOf(docs, file, node);
  if (others !== undefined && keys.size === 0)
    return `{ [key: string]: ${typeOf(docs, others.file, others.schema, named)} }`;
  const lines = [...keys].map(
    ([key, { schema, file: home, description }]) =>
      `${comment(description)}${/^[A-Za-z_]\w*$/.test(key) ? key : JSON.stringify(key)}${required.has(key) ? "" : "?"}: ${typeOf(docs, home, schema, named)};`,
  );
  // Named keys beside an additionalProperties schema: the index signature holds what both say, as TypeScript requires.
  const rest =
    others === undefined
      ? []
      : [
          ...new Set([
            typeOf(docs, others.file, others.schema, named),
            ...[...keys].map(([, { schema, file: home }]) =>
              typeOf(docs, home, schema, named),
            ),
          ]),
        ];
  if ([...keys.keys()].some((key) => !required.has(key)) && rest.length > 0)
    rest.push("undefined");
  if (rest.length > 0) lines.push(`[key: string]: ${rest.join(" | ")};`);
  return `{\n${lines.join("\n")}\n}`;
}

/** `export interface name` for an object type, `export type name` for any other. */
function declared(name, type, description) {
  return type.startsWith("{") && type.endsWith("}") && !type.includes("} | ")
    ? `${comment(description)}export interface ${name} ${type}\n`
    : `${comment(description)}export type ${name} = ${type};\n`;
}

/**
 * The arms of a request that is one of several by a `verdict`: each arm's verdict, term and keys, the keys it adds that
 * name things (each a member key, one filling `prov:hadMember`, or another, as About's `subject`), what the runtime
 * fills for its verdict alone, and what it replaces.
 */
export function armsOf(docs, file, request) {
  const arms = [];
  for (const option of request.oneOf ?? []) {
    const { node, file: home } = resolved(docs, file, option);
    const { keys, required } = objectOf(docs, home, node);
    const verdict = keys.get("verdict")?.schema.const;
    if (typeof verdict !== "string")
      throw new Error(`${file}: an arm of the request has no verdict const`);
    // A key whose words are each a term: the term of the word given is the property's value.
    const words = Object.entries(node.properties ?? {}).flatMap(
      ([key, schema]) =>
        schema["x-cascade-values"] === undefined
          ? []
          : [
              {
                key,
                fills: schema["x-cascade-property"],
                terms: schema["x-cascade-values"],
              },
            ],
    );
    const names = Object.entries(node.properties ?? {})
      .filter(([key]) => !words.some((word) => word.key === key))
      .map(([key, schema]) => {
        const fills = [schema["x-cascade-property"] ?? []].flat();
        const { node: list } = resolved(docs, home, schema);
        const named =
          along(docs, home, list.items ?? {}, "x-cascade-named-by") ??
          along(docs, home, schema, "x-cascade-named-by");
        if (named === undefined) {
          if (fills.includes(MEMBER))
            throw new Error(`${file}: the member key ${key} names no kind`);
          if (fills.length > 0)
            throw new Error(
              `${file}: the key ${key} fills ${fills.join(", ")} and names no kind: it needs x-cascade-named-by`,
            );
          return undefined;
        }
        if (fills.length === 0)
          throw new Error(
            `${file}: the key ${key} names a thing it fills no property with`,
          );
        const one = list.type !== "array";
        return {
          key,
          fills,
          named,
          list: !one,
          min: one ? 1 : (list.minItems ?? 0),
          ...(one
            ? { max: 1 }
            : list.maxItems === undefined
              ? {}
              : { max: list.maxItems }),
        };
      })
      .filter((name) => name !== undefined);
    arms.push({
      verdict,
      name: option.$ref.split("/").at(-1),
      description: node.description,
      term: keys.get("verdict").schema["x-cascade-value"],
      keys: [...keys.keys()],
      needed: [...keys.keys()].filter((key) => required.has(key)),
      names,
      words,
      filled: node["x-cascade-filled"] ?? [],
      replaces: node["x-cascade-replaces"] ?? [],
      node,
      file: home,
    });
  }
  return arms;
}

/** Every key a call's request may carry, as `objectOf` finds them through an `allOf` or a `$ref`. */
export function requestKeys(docs, file, request) {
  return [...objectOf(docs, file, request).keys.keys()];
}

/** The write calls: each schema with a request, an answer and a written def, by call name. */
function callsOf(docs) {
  return Object.entries(docs)
    .filter(
      ([, doc]) =>
        doc.$defs?.request && doc.$defs?.answer && doc.$defs?.written,
    )
    .map(([file, doc]) => ({
      call: file.replace(".schema.json", ""),
      file,
      doc,
    }));
}

const STATIC = `
/**
 * A key a verdict's arm adds that names things the pod holds: the properties it fills with them (its members' fill
 * prov:hadMember), the forms it names them by, whether it is a list of names or one name, and how many it takes.
 */
export interface NamedKey {
  readonly key: string;
  readonly fills: readonly string[];
  readonly named: readonly string[];
  readonly list: boolean;
  readonly min: number;
  readonly max?: number;
}

/** A key a verdict's arm adds that takes one of a few words, each a term: the property filled with the term of the word given. */
export interface WordKey {
  readonly key: string;
  readonly fills: string;
  readonly terms: Readonly<Record<string, string>>;
}

/**
 * One arm of a call's request: the keys of its body, those that name things, in the arm's order, those that take a word for a
 * term, what the runtime fills for its verdict alone, and the family of judgments it replaces.
 */
export interface VerdictArm {
  readonly term: string;
  readonly keys: readonly string[];
  readonly needed: readonly string[];
  readonly names: readonly NamedKey[];
  readonly words: readonly WordKey[];
  readonly filled: readonly string[];
  readonly replaces: readonly JudgeVerdict[];
}
`;

function typesFile(docs, version) {
  const named = new Map();
  const out = [];
  const calls = callsOf(docs);
  const keysOf = {};
  const verdicts = [];
  const common = docs[COMMON];
  const notWritten = typeOf(docs, COMMON, common.$defs.notWritten, named);
  out.push(
    declared("NotWritten", notWritten, common.$defs.notWritten.description),
  );
  for (const { call, file, doc } of calls) {
    const request = doc.$defs.request;
    const word = pascal(call);
    const arms = request.oneOf === undefined ? [] : armsOf(docs, file, request);
    if (arms.length > 0) {
      if (call !== "judge")
        throw new Error(`${file}: only judge is a request of verdict arms`);
      for (const arm of arms) {
        const type = objectType(docs, arm.file, arm.node, named);
        out.push(
          declared(`${pascal(arm.verdict)}${word}Body`, type, arm.description),
        );
      }
      out.push(
        declared(
          `${word}Body`,
          arms.map((arm) => `${pascal(arm.verdict)}${word}Body`).join(" | "),
          request.description,
        ),
      );
      verdicts.push(...arms);
      keysOf[call] = [...new Set(arms.flatMap((arm) => arm.keys))];
    } else {
      out.push(
        declared(
          `${word}Body`,
          typeOf(docs, file, request, named),
          request.description,
        ),
      );
      keysOf[call] = requestKeys(docs, file, request);
    }
    out.push(
      declared(
        `${word}Written`,
        typeOf(docs, file, doc.$defs.written, named),
        doc.$defs.written.description,
      ),
    );
    out.push(
      declared(`${word}Answer`, `${word}Written | NotWritten`, undefined),
    );
  }
  for (const [name, { node, file }] of named)
    out.unshift(
      declared(name, typeOf(docs, file, node, named), node.description),
    );
  const schemas = Object.fromEntries(
    [COMMON, ...calls.map(({ file }) => file)].map((file) => [
      file,
      docs[file],
    ]),
  );
  const table = Object.fromEntries(
    verdicts.map(
      ({ verdict, term, keys, needed, names, words, filled, replaces }) => [
        verdict,
        { term, keys, needed, names, words, filled, replaces },
      ],
    ),
  );
  return `// Generated by scripts/api.mjs from cascade-vocabulary's api/ (API version ${version}). Do not edit: run node scripts/api.mjs.

/** The version of the API the schemas describe, as the vocabulary's api/version.json gives it. */
export const API_VERSION = ${JSON.stringify(version)};

/** The calls that write, by the name of the call. */
export const WRITE_CALLS = ${JSON.stringify(calls.map(({ call }) => call))} as const;
export type WriteCallName = (typeof WRITE_CALLS)[number];

${out.join("\n")}${
    verdicts.length === 0
      ? ""
      : `
/** The verdicts \`judge\` takes: the local name of each term, its first letter in lower case. */
export const JUDGE_VERDICTS = ${JSON.stringify(verdicts.map(({ verdict }) => verdict))} as const;
export type JudgeVerdict = (typeof JUDGE_VERDICTS)[number];
${STATIC}
/** Each verdict's arm of \`judge\`'s request. */
export const VERDICTS: Readonly<Record<JudgeVerdict, VerdictArm>> = ${JSON.stringify(table)};
`
  }
/** Every key a call's body may carry, whichever arm. */
export const CALL_KEYS: Readonly<Record<WriteCallName, readonly string[]>> = ${JSON.stringify(keysOf)};

/** The schemas a body or an answer is held to, by file name: the calls' and the forms they share. */
export const SCHEMAS: Readonly<Record<string, object>> = ${JSON.stringify(schemas)};
`;
}

function defaultsFile(docs, version) {
  const { $defs } = docs["entries.schema.json"];
  const fields = Object.entries($defs)
    .filter(([, arm]) => arm["x-cascade-class"] !== undefined)
    .map(([word, arm]) => {
      const list = arm["x-cascade-default-fields"];
      if (!Array.isArray(list))
        throw new Error(
          `entries.schema.json: ${word} has no x-cascade-default-fields`,
        );
      return [arm["x-cascade-class"], list];
    });
  return `// Generated by scripts/api.mjs from cascade-vocabulary's api/entries.schema.json (API version ${version}). Do not edit: run node scripts/api.mjs.

/**
 * The fields a row of each kind has when none are asked for, besides its reference and name: what a list of that kind is
 * for. A kind not listed has none.
 */
export const DEFAULT_FIELDS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(Object.fromEntries(fields))};
`;
}

/** The statuses cascade:CurrentConditions takes: the one it matches, and each under that by skos:broader. */
function statusesFile(folder) {
  const concepts = readFileSync(
    join(folder, "ontologies", "cascade.ttl"),
    "utf8",
  )
    .replaceAll("\r", "")
    .split(/\n\n+/)
    .filter((block) => /^cascade:\w+ a skos:Concept /.test(block))
    .map((block) => ({
      name: /^cascade:(\w+)/.exec(block)[1],
      notation: /skos:notation "([^"]+)"/.exec(block)?.[1],
      broader: /skos:broader cascade:(\w+)/.exec(block)?.[1],
      exact: /skos:exactMatch cascade:(\w+)/.exec(block)?.[1],
    }));
  const current = concepts.find(({ name }) => name === "CurrentConditions");
  if (current?.exact === undefined)
    throw new Error("cascade.ttl: cascade:CurrentConditions takes no status");
  const taken = new Set([current.exact]);
  for (const name of taken)
    for (const each of concepts)
      if (each.broader === name) taken.add(each.name);
  const words = concepts
    .filter(({ name }) => taken.has(name))
    .map(({ notation }) => notation)
    .sort();
  return `// Generated by scripts/api.mjs from cascade-vocabulary's ontologies/cascade.ttl. Do not edit: run node scripts/api.mjs.

/** The clinical statuses that say the person has the thing now: those cascade:CurrentConditions takes. */
export const CURRENT_STATUSES: readonly string[] = ${JSON.stringify(words)};
`;
}

/** The files the generator writes from the vocabulary in `folder`, by their path from the repository's root. */
export async function generated(folder) {
  const { docs, version } = read(folder);
  const files = {
    [TYPES]: typesFile(docs, version),
    [DEFAULTS]: defaultsFile(docs, version),
    [STATUSES]: statusesFile(folder),
  };
  for (const [path, text] of Object.entries(files)) {
    const filepath = join(ROOT, path);
    files[path] = await prettier.format(text, {
      ...(await prettier.resolveConfig(filepath)),
      filepath,
    });
  }
  return files;
}

/** The vocabulary checked out beside this repository, or beside the clone a linked worktree was made from. */
function sibling() {
  const beside = [join(ROOT, "..")];
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: ROOT, encoding: "utf8" },
    ).trim();
    beside.push(join(dirname(common), ".."));
  } catch {
    // Not a git checkout.
  }
  return beside
    .map((folder) => join(folder, "cascade-vocabulary"))
    .find((folder) => existsSync(join(folder, "api", "version.json")));
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const at = process.argv.indexOf("--vocabulary");
  const folder = at === -1 ? sibling() : resolve(process.argv[at + 1] ?? "");
  if (
    folder === undefined ||
    !existsSync(join(folder, "api", "version.json"))
  ) {
    process.stderr.write(
      "no cascade-vocabulary with an api/ folder beside this repository: name one with --vocabulary <folder>\n",
    );
    process.exit(1);
  }
  const files = await generated(folder);
  for (const [path, text] of Object.entries(files))
    writeFileSync(join(ROOT, path), text);
  process.stdout.write(
    `wrote ${Object.keys(files).join(", ")} from ${folder}\n`,
  );
}
