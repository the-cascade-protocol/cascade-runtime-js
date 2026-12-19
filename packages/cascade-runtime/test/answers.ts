import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig, resolveVocabulary } from "@cascade-runtime/runtime/node";
import { schemaChecker } from "../src/api-check.js";
import { sameTurtleWrites } from "../src/turtle-writes.js";

// Every answer a test reads is held to its call's answer schema in the vocabulary's api/ folder, the one the runtime's
// types are generated from: an answer with a property the schema lacks, or without one it requires, fails the test that
// read it.

export interface VocabularyApi {
  readonly folder: string;
  readonly schemas: Readonly<Record<string, object>>;
}

let found: Promise<VocabularyApi | undefined> | undefined;

/** The vocabulary's api/ schemas as the runtime finds the vocabulary, or nothing when the one it finds has no api/ folder. */
export function vocabularyApi(): Promise<VocabularyApi | undefined> {
  found ??= (async () => {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const { folder } = await resolveVocabulary(root, await readConfig(root));
    const api = join(folder, "api");
    if (!existsSync(join(api, "version.json"))) return undefined;
    const schemas: Record<string, object> = {};
    for (const name of (await readdir(api)).sort())
      if (name.endsWith(".schema.json"))
        schemas[name] = JSON.parse(await readFile(join(api, name), "utf8"));
    return { folder, schemas };
  })();
  return found;
}

type Check = (file: string, def: string, value: unknown) => string | undefined;

let checker: Promise<Check> | undefined;

function prepared(): Promise<Check> {
  return (checker ??= vocabularyApi().then((api) => {
    if (api === undefined)
      throw new Error(
        "the vocabulary found has no api/ folder: check out cascade-vocabulary's epic branch beside this repository",
      );
    return schemaChecker(api.schemas);
  }));
}

/** The answer as the wire carries it: a JavaScript `undefined` is `null`, and a key set to `undefined` is no key. */
const wire = (answer: unknown): unknown =>
  answer === undefined ? null : JSON.parse(JSON.stringify(answer));

/**
 * What is wrong with `answer` as the answer of `call` (a write's or a read's name), or nothing when it holds to the
 * schema.
 */
export async function answerProblems(
  call: string,
  answer: unknown,
): Promise<string | undefined> {
  return (await prepared())(`${call}.schema.json`, "answer", wire(answer));
}

/** Fails the test unless `answer` holds to the answer schema of `call`. */
export async function assertAnswer(
  call: string,
  answer: unknown,
): Promise<void> {
  assert.equal(
    await answerProblems(call, answer),
    undefined,
    `the answer of ${call} breaks its schema: ${JSON.stringify(answer)?.slice(0, 300)}`,
  );
}

/** The call of the schema that each of the sixteen methods of the store and of the references answers. */
const STORE: Readonly<Record<string, string>> = {
  entries: "entries",
  candidates: "candidates",
  entry: "entry",
  record: "record",
  subjects: "subjects",
  import: "importRead",
  counts: "counts",
  review: "review",
  leftOut: "leftOut",
  imports: "imports",
  activity: "activity",
  audit: "audit",
  people: "people",
};
const REFS: Readonly<Record<string, string>> = {
  of: "refOf",
  find: "refFind",
  check: "refCheck",
  resolve: "refResolve",
};
const WRITES: Readonly<Record<string, string>> = {
  enter: "enter",
  judge: "judge",
  annotate: "annotate",
  retract: "retract",
};

const test = (check: Check, call: string, answer: unknown): void => {
  const problem = check(`${call}.schema.json`, "answer", wire(answer));
  if (problem !== undefined)
    throw new assert.AssertionError({
      message: `the answer of ${call} breaks its schema: ${problem}; it was ${JSON.stringify(answer)?.slice(0, 300)}`,
    });
};

/** What `answer` is once `check` has held it to the answer schema of `call`; a promise is held when it is kept. */
function tested(check: Check, call: string, answer: unknown): unknown {
  if (!(answer instanceof Promise)) {
    test(check, call, answer);
    return answer;
  }
  return answer.then((done: unknown) => {
    test(check, call, done);
    return done;
  });
}

/** `target`, each method of which that answers one of `calls` throws when its answer breaks the call's answer schema. */
function held<T extends object>(
  target: T,
  calls: Readonly<Record<string, string>>,
  check: Check,
): T {
  return new Proxy(target, {
    get(_, name) {
      const value: unknown = Reflect.get(target, name, target);
      const call = typeof name === "string" ? calls[name] : undefined;
      if (typeof value !== "function" || call === undefined) return value;
      return (...given: unknown[]): unknown =>
        tested(check, call, value.apply(target, given));
    },
  });
}

const patched = new WeakSet<object>();

/**
 * A session's writes, each held in place to its call's answer schema: the session is the pod's own, which a write is
 * only made on, so its `write` is changed where it stands.
 */
function writing(write: { [call: string]: unknown }, check: Check): void {
  if (patched.has(write)) return;
  patched.add(write);
  for (const [name, call] of Object.entries(WRITES)) {
    const made = write[name] as (...given: unknown[]) => unknown;
    write[name] = (...given: unknown[]) =>
      tested(check, call, made.apply(write, given));
  }
}

/** The calls a session brings files in with, each the name of its schema. */
const BRINGING = ["import", "connect"] as const;

/**
 * `session`, its import and connect held to their calls' answer schemas: a frozen copy, for the session is frozen, that
 * makes the same Turtle writes.
 */
function bringing<T extends object>(session: T, check: Check): T {
  const calls = session as Record<string, unknown>;
  if (BRINGING.some((call) => typeof calls[call] !== "function"))
    return session;
  const held = Object.fromEntries(
    BRINGING.map((call) => {
      const made = calls[call] as (...given: unknown[]) => unknown;
      return [
        call,
        (...given: unknown[]) =>
          tested(check, call, made.apply(session, given)),
      ];
    }),
  );
  return sameTurtleWrites(
    Object.freeze({ ...session, ...held }) as never,
    session as never,
  ) as T;
}

/**
 * `pod`, each answer of whose reads (`store`, `refs`) and of whose sessions' writes is held to its call's answer schema in
 * the vocabulary's api/ folder, so that an answer that drifts from its schema fails the test that read it.
 */
export async function checkedPod<
  T extends {
    readonly store: object;
    readonly refs: object;
    session: (...given: never[]) => Promise<{ readonly write: object }>;
  },
>(pod: T): Promise<T> {
  const check = await prepared();
  return new Proxy(pod, {
    get(_, name) {
      const value: unknown = Reflect.get(pod, name, pod);
      if (name === "store") return held(pod.store, STORE, check);
      if (name === "refs") return held(pod.refs, REFS, check);
      if (name === "session")
        return async (...given: never[]) => {
          const session = await pod.session(...given);
          writing(session.write as { [call: string]: unknown }, check);
          return bringing(session, check);
        };
      return typeof value === "function" ? value.bind(pod) : value;
    },
  });
}
