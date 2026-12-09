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
import { KINDS, long, type PodStore } from "../src/index.js";
import { EntryRows } from "../src/node.js";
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

/** Each row of one read, its cells joined, as the store's calls give it. */
const CALLS: Record<string, (store: PodStore) => string[][]> = {
  record: (store) =>
    each(store, "SELECT DISTINCT record FROM revision", "record").flatMap(
      (record) =>
        reads(store)
          .revisionsOf(record)
          .flatMap((one) =>
            documentsOr(one.documents).map((document) => [
              record,
              one.revision,
              one.version ?? "",
              document,
              String(one.current),
            ]),
          ),
    ),
  entry: (store) =>
    each(store, "SELECT DISTINCT entry FROM entry_member", "entry").flatMap(
      (entry) =>
        reads(store)
          .membersOf(entry)
          .flatMap((one) =>
            documentsOr(one.documents).map((document) => [
              entry,
              one.record,
              one.revision ?? "",
              one.version ?? "",
              document,
            ]),
          ),
    ),
  entries: (store) =>
    store.db
      .prepare("SELECT iri, lead, name, status, criticality FROM entry")
      .all()
      .map((row) =>
        ["iri", "lead", "name", "status", "criticality"].map((column) =>
          column === "iri" || column === "lead"
            ? long(String(row[column]))
            : String(row[column] ?? ""),
        ),
      ),
  counts: (store) => {
    // The call names a kind by the API's word; the vocabulary by the kind's word in its table of record kinds.
    const word = new Map(
      store.db
        .prepare("SELECT class, kind_word FROM record_kind")
        .all()
        .map((row) => [
          KINDS[String(row["class"])] ?? long(String(row["class"])),
          String(row["kind_word"]),
        ]),
    );
    return reads(store)
      .counts()
      .map((one) => [
        word.get(one.kind) ?? one.kind,
        String(one.records),
        String(one.current),
        String(one.entries),
      ]);
  },
  subject: (store) => {
    const subject = reads(store).subject();
    return (subject?.profiles ?? []).map((profile) => [
      subject?.id ?? "",
      profile.id,
      String(profile.counted),
    ]);
  },
  review: (store) =>
    reads(store)
      .review()
      .flatMap((item) =>
        item.names.map((name) => [item.kind, item.about, name]),
      ),
  import: (store) =>
    imports(store).flatMap((one) =>
      one.records.map((record) => [
        one.id,
        record.record,
        record.revision,
        record.arrived,
      ]),
    ),
  activity: (store) =>
    reads(store)
      .activity({ limit: Number.MAX_SAFE_INTEGER })
      .items.flatMap((one) =>
        orNone(one.saidBy).flatMap((said) =>
          orNone(one.writtenDownBy).map((wrote) => [
            one.id,
            one.kind,
            one.started,
            one.label ?? "",
            one.adapter ?? "",
            String(one.proposedByModel),
            said?.id ?? "",
            said?.name ?? "",
            wrote?.id ?? "",
            wrote?.name ?? "",
            String(one.records),
            one.cause ?? "",
          ]),
        ),
      ),
  "not-carried": (store) =>
    imports(store).flatMap((one) =>
      one.notCarried.map((place) => [
        one.id,
        place.document,
        place.place,
        String(place.count),
        place.first ?? "",
      ]),
    ),
};

function each(store: PodStore, sql: string, column: string): string[] {
  return store.db
    .prepare(sql)
    .all()
    .map((row) => String(row[column]));
}

/** The agents, or one empty cell where there are none, as the read's unbound column gives it. */
function orNone<T>(agents: readonly T[]): readonly (T | undefined)[] {
  return agents.length > 0 ? agents : [undefined];
}

function documentsOr(documents: readonly string[]): readonly string[] {
  return documents.length > 0 ? documents : [""];
}

/** Every import and entry session, as `GET /imports/{id}` gives it. */
function imports(store: PodStore) {
  return each(
    store,
    `SELECT DISTINCT subject FROM is_a
     WHERE class IN ('cascade:DocumentImport', 'cascade:HandEntrySession')`,
    "subject",
  ).flatMap((act) => reads(store).import(long(act)) ?? []);
}

function sqlRows(store: PodStore, read: string): string[] {
  const call = CALLS[read];
  assert.ok(call, `no call answers ${read}`);
  return call(store)
    .map((cells) => cells.join(" | "))
    .sort();
}

const listed = await fixturesWithReads();

test("the vocabulary lists reads on fixtures", () => {
  assert.ok(listed.size >= 10, `only ${listed.size} fixtures list a read`);
});

for (const [name, named] of listed)
  test(`${name}: the vocabulary's reads give the store's rows`, async () => {
    const store = await fixtureStore(name);
    new EntryRows(store.db).workOutAll();
    const union = await derivedOver(store);
    for (const read of named)
      assert.deepEqual(
        sqlRows(store, read),
        await sparqlRows(union, read),
        read,
      );
  });
