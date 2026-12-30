import type { Triple } from "@cascade-runtime/runtime";
import {
  CurrentRevisions,
  Medications,
  type PodStore,
  Reads,
} from "../src/index.js";
import { keepNegatives } from "../src/negatives.js";
import { Entries, newPodStore } from "../src/node.js";
import { fixtureFiles, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";

/** A store holding one fixture of the vocabulary, but the files named, with everything it works out worked out. */
export async function fixtureStore(
  name: string,
  without: readonly string[] = [],
): Promise<PodStore> {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  for (const [path, triples] of await fixtureFiles(vocabulary.files, name))
    if (!without.includes(path)) store.load(path, triples);
  workOutAll(store);
  return store;
}

export function workOutAll(store: PodStore): void {
  new CurrentRevisions(store.db).workOutAll();
  new Entries(store.db).workOutAll();
  new Medications(store.db).workOutAll();
}

/** Loads a file of Turtle into the store, the prefixes the fixtures use declared. */
export async function loadTurtle(
  store: PodStore,
  path: string,
  turtle: string,
): Promise<void> {
  const triples: Triple[] = await parsed(PREFIXES + turtle, path);
  store.load(path, triples);
}

export const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix pav: <http://purl.org/pav/> . @prefix dct: <http://purl.org/dc/terms/> .
@prefix : <urn:x:> .
`;

/** Each record's current revision, as `record revision`, `urn:x:` left off. */
export function currentRevisions(store: PodStore): string[] {
  return store.db
    .prepare("SELECT record, revision FROM current ORDER BY record")
    .all()
    .map((row) => `${x(row["record"])} ${x(row["revision"])}`);
}

/** Each entry's members, `urn:x:` left off, as one line of them, the lines in order. */
export function entries(store: PodStore): string[] {
  return store.db
    .prepare(
      `SELECT group_concat(record, ' ' ORDER BY record) AS members FROM entry_member GROUP BY entry ORDER BY members`,
    )
    .all()
    .map((row) => String(row["members"]).replaceAll("urn:x:", ""));
}

/** The entry a record is in. */
export function entryOf(store: PodStore, record: string): string | undefined {
  const row = store.db
    .prepare("SELECT entry FROM entry_member WHERE record = ?")
    .get(record);
  return row === undefined ? undefined : String(row["entry"]);
}

export function reads(store: PodStore): Reads {
  return new Reads(store.db);
}

function x(cell: unknown): string {
  return String(cell).replace(/^urn:x:/, "");
}
