import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readConfig, resolveVocabulary } from "@cascade-runtime/runtime/node";
import { schemaChecker } from "../src/api-check.js";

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

let checker:
  | Promise<(file: string, def: string, value: unknown) => string | undefined>
  | undefined;

/**
 * What is wrong with `answer` as the answer of `call` (a write's or a read's name), or nothing when it holds to the
 * schema. The answer is read as the wire carries it: a JavaScript `undefined` is `null`.
 */
export async function answerProblems(
  call: string,
  answer: unknown,
): Promise<string | undefined> {
  checker ??= vocabularyApi().then((api) => {
    if (api === undefined)
      throw new Error(
        "the vocabulary found has no api/ folder: check out cascade-vocabulary's epic branch beside this repository",
      );
    return schemaChecker(api.schemas);
  });
  const wire: unknown =
    answer === undefined ? null : JSON.parse(JSON.stringify(answer));
  return (await checker)(`${call}.schema.json`, "answer", wire);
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
