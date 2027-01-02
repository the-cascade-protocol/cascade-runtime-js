import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OxigraphStore,
  readText,
  type Term,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import { KINDS, long, type PodStore } from "../src/index.js";
import { derivationsOf } from "./derive.js";
import { PodMatcher } from "../src/matcher.js";
import { Disagreements } from "../src/disagreements.js";
import { EntryRows } from "../src/node.js";
import { TakingAnswers } from "../src/taking-answers.js";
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

/** The read's rows, each its cells joined, in the order the query gives them. */
async function sparqlRows(union: Union, read: string): Promise<string[]> {
  const { variables, rows } = await union.select(
    await readText(vocabulary.files, `${READS}${read}.rq`),
  );
  return rows.map((row) =>
    variables.map((name) => cell(row.get(name))).join(" | "),
  );
}

/** Each value of the rows' first column, once, in the order the rows first give it. */
function firsts(rows: readonly string[]): string[] {
  return [...new Set(rows.map((row) => row.split(" | ")[0] ?? ""))];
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
  entry: (store) => {
    const entries = each(
      store,
      "SELECT DISTINCT entry FROM entry_member",
      "entry",
    );
    const answers = new TakingAnswers(store.db).of(entries);
    return entries.flatMap((entry) => [
      ...reads(store)
        .membersOf(entry)
        .flatMap((one) =>
          documentsOr(one.documents).map((document) => [
            entry,
            one.record,
            one.revision ?? "",
            one.version ?? "",
            document,
            "",
            "",
            "",
            "",
          ]),
        ),
      ...(answers.get(entry) ?? []).map((one) => [
        entry,
        "",
        "",
        "",
        "",
        one.answer,
        one.saidBy,
        one.at ?? "",
        one.judgment,
      ]),
    ]);
  },
  entries: (store) => {
    const rows = store.db
      .prepare(
        `SELECT iri, lead, name, status, criticality, severity,
                CASE severity_not_ranked WHEN 1 THEN 'true' END AS severity_not_ranked, date, date_basis,
                CASE directions_differ WHEN 1 THEN 'true' END AS directions_differ FROM entry`,
      )
      .all();
    const answers = new TakingAnswers(store.db).of(
      rows.map((row) => String(row["iri"])),
    );
    return rows.map((row) => {
      const newest = answers.get(String(row["iri"]))?.[0];
      return [
        ...[
          "iri",
          "lead",
          "name",
          "status",
          "criticality",
          "severity",
          "severity_not_ranked",
          "date",
          "date_basis",
        ].map((column) =>
          column === "iri" || column === "lead"
            ? long(String(row[column]))
            : String(row[column] ?? ""),
        ),
        newest?.answer ?? "",
        newest?.saidBy ?? "",
        newest?.at ?? "",
        newest?.judgment ?? "",
        String(row["directions_differ"] ?? ""),
      ];
    });
  },
  disagreements: (store) =>
    new Disagreements(store.db)
      .all()
      .map(({ entry, word, record, other }) => [
        long(entry),
        word,
        long(record),
        long(other),
      ]),
  counts: (store) => {
    // The call names a kind by the API's word; the vocabulary by the kind's word in its table of record kinds.
    const word = new Map(
      store.db
        .prepare("SELECT class, kind_word FROM record_kind")
        .all()
        .map((row) => [
          KINDS[String(row["class"])] ?? long(String(row["class"])),
          row["kind_word"],
        ]),
    );
    // The query's kinds are the clinical ones: no other has a word.
    return reads(store)
      .counts()
      .filter((one) => word.get(one.kind) !== null)
      .map((one) => [
        String(word.get(one.kind) ?? one.kind),
        String(one.records),
        String(one.current),
        String(one.entries),
      ]);
  },
  subject: (store) =>
    reads(store)
      .subjects()
      .flatMap((subject) =>
        subject.profiles.flatMap((profile) =>
          (profile.names ?? [undefined]).map((listed) => [
            subject.id,
            profile.id,
            String(profile.counted),
            profile.name ?? "",
            profile.birthDate ?? "",
            listed?.name ?? "",
            listed?.use ?? "",
            listed?.end ?? "",
          ]),
        ),
      ),
  review: (store) =>
    reads(store)
      .review()
      .flatMap((item) =>
        item.names.map(({ iri }) => [
          item.kind,
          item.about,
          iri,
          item.release ?? "",
        ]),
      ),
  "left-out": (store) =>
    reads(store)
      .leftOut()
      .map((one) => [one.record, one.reason, one.because ?? ""]),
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
            one.started ?? "",
            one.label ?? "",
            one.adapter ?? "",
            String(one.proposedByModel),
            one.proposedBy?.id ?? "",
            one.proposedBy?.label ?? "",
            one.proposedBy?.version ?? "",
            said?.id ?? "",
            said?.name ?? "",
            wrote?.id ?? "",
            wrote?.name ?? "",
            String(one.records),
            one.cause ?? "",
          ]),
        ),
      ),
  audit: (store) =>
    reads(store)
      .audit({ limit: Number.MAX_SAFE_INTEGER })
      .items.flatMap((one) =>
        (one.entities.length > 0 ? one.entities : [""]).map((entity) => [
          one.id,
          one.recorded,
          one.action,
          one.outcome,
          one.refusedBecause ?? "",
          one.requestedBy?.id ?? "",
          one.requestedBy?.name ?? "",
          one.app,
          one.observer,
          entity,
          one.callId ?? "",
          one.requestBodyDigest,
        ]),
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
  "adapter-gaps": (store) =>
    imports(store).flatMap((one) =>
      one.adapterGaps.flatMap(({ document, gaps }) => {
        const kinds = new Set((gaps ?? []).map(({ kind }) => kind));
        const count = gaps === null ? "" : String(gaps.length);
        if (kinds.size === 0) return [[one.id, document, count, "", "", ""]];
        return [...kinds].map((each) => {
          const of = (gaps ?? []).filter(({ kind }) => kind === each);
          return [
            one.id,
            document,
            count,
            each,
            String(of.length),
            JSON.stringify(
              of.map(({ at, value, record }) => ({
                at,
                ...(value === null ? {} : { value }),
                ...(record === null ? {} : { record }),
              })),
            ),
          ];
        });
      }),
    ),
  messages: (store) =>
    each(store, "SELECT DISTINCT conversation FROM message", "conversation")
      .flatMap((conversation) => reads(store).messages(long(conversation)))
      .flatMap((one) =>
        (one.cited.length > 0 ? one.cited : [""]).map((cited) => [
          one.conversation,
          String(one.position),
          one.message,
          one.at,
          one.saidBy,
          one.saidByName ?? "",
          one.role ?? "",
          String(one.byAIModel),
          one.version ?? "",
          one.kind ?? "",
          one.words,
          cited,
        ]),
      ),
  conversations: (store) =>
    reads(store)
      .conversations()
      .flatMap((one) =>
        one.tookPart.map((who) => [
          one.conversation,
          String(one.messages),
          one.firstAt,
          one.lastAt,
          who,
        ]),
      ),
  "made-from-messages": (store) =>
    reads(store)
      .madeFromMessages()
      .map((one) => [
        one.thing,
        one.kind,
        one.message,
        one.conversation,
        String(one.position),
        one.words,
      ]),
  "ai-involvement": (store) =>
    reads(store)
      .aiInvolvement()
      .map((one) => [one.thing, one.kind, one.involvement, one.model]),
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

/**
 * The rule list the fixture's pod holds as current, the version of it no other revises, each row with the query hash it
 * names: the runtime's own list is what a running store checks its matcher's Sames against (M7), and a fixture's pod
 * says which one the vocabulary's lens reads. Undefined when the pod holds none.
 */
function ruleListOf(store: PodStore) {
  const [version, ...others] = each(
    store,
    `SELECT DISTINCT row.object AS version FROM other row
     WHERE row.predicate = 'cascade:rowOfRuleListVersion'
       AND NOT EXISTS (SELECT 1 FROM other later
                       WHERE later.predicate = 'prov:wasRevisionOf' AND later.object = row.object)`,
    "version",
  );
  if (version === undefined || others.length > 0) return undefined;
  const rules = store.db
    .prepare(
      `SELECT rule.object AS term, hash.object AS hash FROM other row
       JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule'
       JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
       WHERE row.predicate = 'cascade:rowOfRuleListVersion' AND row.object = ?`,
    )
    .all(version)
    .map((row) => ({
      term: long(String(row["term"])),
      hash: long(String(row["hash"])),
      justification: "",
      appliesTo: new Set<string>(),
      query: "",
    }));
  return { version: long(version), rules };
}

const listed = await fixturesWithReads();

test("the vocabulary lists reads on fixtures", () => {
  assert.ok(listed.size >= 10, `only ${listed.size} fixtures list a read`);
});

for (const [name, named] of listed)
  test(`${name}: the vocabulary's reads give the store's rows`, async () => {
    const store = await fixtureStore(name);
    const rules = ruleListOf(store);
    if (rules !== undefined)
      await new PodMatcher(store, vocabulary.layout, rules).recheck(false);
    new EntryRows(store.db).workOutAll();
    const union = await derivedOver(store);
    for (const read of named) {
      const rows = await sparqlRows(union, read);
      assert.deepEqual(sqlRows(store, read), [...rows].sort(), read);
      // activity.rq orders its acts as GET /activity pages them, oldest first.
      if (read === "activity")
        assert.deepEqual(
          firsts(
            CALLS.activity?.(store).map((cells) => cells.join(" | ")) ?? [],
          ),
          firsts(rows),
          "the order of the acts",
        );
    }
  });
