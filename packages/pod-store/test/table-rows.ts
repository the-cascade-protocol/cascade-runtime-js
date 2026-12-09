import { readText } from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";
import { loadTableRows } from "../src/tables.js";
import { fixtureStore as storeOf } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";

/** A fixture's store, the rows of its tables' versions (its rows.trig) kept by the version each is in. */
export async function fixtureStore(fixture: string): Promise<PodStore> {
  const store = await storeOf(fixture);
  const folder = `tests/fixtures/${fixture}/`;
  const path = `${folder}rows.trig`;
  if (!(await vocabulary.files.list(folder)).includes(path)) return store;
  const trig = await readText(vocabulary.files, path);
  const prefixes = trig
    .split("\n")
    .filter((line) => line.startsWith("@prefix"))
    .join("\n");
  for (const [, graph = "", body = ""] of trig.matchAll(
    /^(\S+)\s*\{([\s\S]*?)^\}/gm,
  )) {
    const [named] = await parsed(
      `${prefixes}\n${graph} ${graph} ${graph} .`,
      path,
    );
    loadTableRows(
      store.db,
      named?.[0].value ?? "",
      await parsed(`${prefixes}\n${body}`, path),
    );
  }
  return store;
}
