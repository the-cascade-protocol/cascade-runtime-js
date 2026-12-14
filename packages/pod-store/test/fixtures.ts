import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Files,
  OxigraphStore,
  readText,
  type Triple,
} from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";

export const ADDRESS = "https://pod.example/";
const FIXTURES = "tests/fixtures/";

/** The vocabulary the runtime is built against, read once. */
export const vocabulary = await localVocabulary(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);

/** The name of every fixture folder of the vocabulary. */
export async function fixtureNames(files: Files): Promise<string[]> {
  const names = new Set<string>();
  for (const path of await files.list(FIXTURES))
    names.add(path.slice(FIXTURES.length).split("/")[0] ?? "");
  return [...names].sort();
}

/** A fixture's files as triples, by path: every Turtle file but its manifest. */
export async function fixtureFiles(
  files: Files,
  name: string,
): Promise<Map<string, Triple[]>> {
  const folder = `${FIXTURES}${name}/`;
  const found = new Map<string, Triple[]>();
  for (const path of (await files.list(folder)).sort()) {
    const relative = path.slice(folder.length);
    if (!relative.endsWith(".ttl") || relative === "manifest.ttl") continue;
    found.set(relative, await parsed(await readText(files, path), relative));
  }
  return found;
}

/** Turtle as the triples of the file at `path`. */
export function parsed(turtle: string, path: string): Promise<Triple[]> {
  return new OxigraphStore().parse(turtle, ADDRESS + encodeURI(path));
}
