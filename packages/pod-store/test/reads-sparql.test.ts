import assert from "node:assert/strict";
import { test } from "node:test";
import {
  derivationsOf,
  OxigraphStore,
  readText,
  type Term,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import type { PodStore } from "../src/index.js";
import { fixtureStore, reads } from "./derived.js";
import { ADDRESS, fixtureNames, vocabulary } from "./fixtures.js";

// The vocabulary's readable queries under queries/reads/, run after its derivations over what the store writes back
// out, give the rows the store's own SQL gives: on every fixture whose manifest lists a read.

const READS = "queries/reads/";

/** Each fixture whose manifest lists a read, with the reads it lists. */
async function fixturesWithReads(): Promise<Map<string, Set<string>>> {
  const found = new Map<string, Set<string>>();
  for (const name of await fixtureNames(vocabulary.files)) {
    const manifest = await readText(
      vocabulary.files,
      `tests/fixtures/${name}/manifest.ttl`,
    );
    const named = [...manifest.matchAll(/queries\/reads\/([a-z-]+)\.rq/g)].map(
      (m) => m[1] ?? "",
    );
    if (named.length > 0) found.set(name, new Set(named));
  }
  return found;
}

function cell(term: Term | undefined): string {
  return term === undefined ? "" : term.value;
}

/** The store's statements, back out, in a union the vocabulary's derivations have run over. */
async function derivedOver(store: PodStore): Promise<Union> {
  const files = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements())
    files.set(path, [...(files.get(path) ?? []), triple]);
  const union = new Union(new OxigraphStore());
  for (const [path, triples] of files)
    await union.add(triples, ADDRESS + encodeURI(path));
  await (await derivationsOf(vocabulary.files)).derive(union, "everyday");
  return union;
}

async function sparqlRows(union: Union, read: string): Promise<string[]> {
  const { variables, rows } = await union.select(
    await readText(vocabulary.files, `${READS}${read}.rq`),
  );
  return rows
    .map((row) => variables.map((name) => cell(row.get(name))).join(" | "))
    .sort();
}

function sqlRows(store: PodStore, read: string): string[] {
  const asked = reads(store);
  const rows: string[] = [];
  if (read === "record")
    for (const { record } of store.db
      .prepare("SELECT DISTINCT record FROM revision")
      .all())
      for (const each of asked.revisionsOf(String(record)))
        for (const document of each.documents.length > 0
          ? each.documents
          : [""])
          rows.push(
            [
              record,
              each.revision,
              each.version ?? "",
              document,
              String(each.current),
            ].join(" | "),
          );
  else
    for (const { entry } of store.db
      .prepare("SELECT DISTINCT entry FROM entry_member")
      .all())
      for (const each of asked.membersOf(String(entry)))
        for (const document of each.documents.length > 0
          ? each.documents
          : [""])
          rows.push(
            [
              entry,
              each.record,
              each.revision ?? "",
              each.version ?? "",
              document,
            ].join(" | "),
          );
  return rows.sort();
}

const listed = await fixturesWithReads();

test("the vocabulary lists reads on fixtures", () => {
  assert.ok(listed.size >= 10, `only ${listed.size} fixtures list a read`);
});

for (const [name, named] of listed)
  test(`${name}: the vocabulary's reads give the store's rows`, async () => {
    const store = await fixtureStore(name);
    const union = await derivedOver(store);
    for (const read of named)
      assert.deepEqual(
        sqlRows(store, read),
        await sparqlRows(union, read),
        read,
      );
  });
