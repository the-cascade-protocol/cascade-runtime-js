import assert from "node:assert/strict";
import { test } from "node:test";
import type { PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import {
  loadReferences,
  TABLES_INDEX,
  TableRows,
  takeTables,
} from "../src/tables.js";
import { short } from "../src/terms.js";
import { loadTurtle, PREFIXES } from "./derived.js";
import { parsed } from "./fixtures.js";

// M10: a table's current version is the one the pod names, and otherwise its series' default; an app's default is the
// newest version, the end of its line of prov:wasRevisionOf.

const V1 = "ni:///sha-256;mfQf1uccDdLJ_urp_klfVjRogedk-P026HuAJ7vftqA";
const V2 = "ni:///sha-256;6O9grpBOtn1JytQ2CHoXRVqyKF0EOFfIzImVVybCZw0";

const series = (shipped: boolean) => `
:ingredients a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients
  ${shipped ? `; cascade:defaultTableVersion <${V1}>` : ""} .
<${V1}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "1" .
<${V2}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "2" ; prov:wasRevisionOf <${V1}> .
`;

/** The versions current when the tables' index is `index` and the pod's own files describe what `pod` says. */
async function current(index: string, pod = ""): Promise<string[]> {
  const store = newPodStore();
  await loadTurtle(store, TABLES_INDEX, index);
  if (pod !== "") await loadTurtle(store, "references/versions.ttl", pod);
  const rows = new TableRows(store.db);
  return [V1, V2].filter((version) => rows.current(version));
}

const v2 = `<${V2}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`;
const v1 = `<${V1}> a prov:Entity ; prov:specializationOf :ingredients ; pav:version "1" .`;

test("a series' current version is its default, the one its tables ship with, though a later one is listed (M10)", async () => {
  assert.deepEqual(await current(series(true)), [V1]);
});

test("a series' current version is the one the pod names, over its default (M10)", async () => {
  assert.deepEqual(await current(series(true), v1 + v2), [V2]);
});

test("a series' default is the one the newest tables' index gives, when an index with another default was taken before (M10)", async () => {
  const store = newPodStore();
  const index = async (shipped: string) =>
    parsed(
      `${PREFIXES}:ingredients a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ;
         cascade:defaultTableVersion <${shipped}> .
       ${v1} ${v2}`,
      "references.ttl",
    );
  const rows = async () => [];
  await takeTables(store, { index: await index(V1), rows });
  await takeTables(store, { index: await index(V2), rows });
  const table = new TableRows(store.db);
  assert.deepEqual(
    [V1, V2].filter((version) => table.current(version)),
    [V2],
  );
});

test("the version the pod names is the one no version its files describe revises, though the tables list a later one (M10)", async () => {
  assert.deepEqual(await current(series(false), v1), [V1]);
});

test("a series with no default, as an app's, has its newest version current: the one no version revises (M10)", async () => {
  assert.deepEqual(await current(series(false)), [V2]);
});

test("a tables folder's index is loaded with the rows of each version it lists, kept by the version (M4b, M13)", async () => {
  const store = newPodStore();
  const index = await parsed(PREFIXES + series(true), "references.ttl");
  const row = (code: string) =>
    parsed(
      `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
       :row a owl:Axiom ; owl:annotatedSource <urn:code:${code}> .`,
      "rows.ttl",
    );
  const stems: Record<string, string> = {
    "99f41fd6e71c0dd2c9feeae9fe495f56346881e764f8fd36e87b8027bbdfb6a0": "1",
    e8ef60ae904eb67d49cad436087a17455ab2285d043857c8cc89955726c2670d: "2",
  };
  const asked: string[] = [];
  await loadReferences(store, index, async (stem) => {
    asked.push(stem);
    return stems[stem] === undefined ? undefined : row(stems[stem]);
  });
  assert.equal(asked.length, 2);
  const rows = new TableRows(store.db);
  assert.deepEqual(
    rows.origins("cascade:ProductIngredients").sort(),
    [V2, V1].sort(),
  );
  for (const [version, code] of [
    [V1, "1"],
    [V2, "2"],
  ] as const)
    assert.deepEqual(
      rows.subjects(
        version,
        short("http://www.w3.org/2002/07/owl#annotatedSource"),
        `urn:code:${code}`,
      ),
      ["urn:x:row"],
    );
});

test("a store takes a version's rows in once, and an index it holds already not again", async () => {
  const store = newPodStore();
  const series = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f7";
  const one = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f1";
  const index = await parsed(
    `${PREFIXES}<${series}> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${one}> .
<${one}> a prov:Entity ; prov:specializationOf <${series}> .`,
    "references.ttl",
  );
  const asked: string[] = [];
  const tables = {
    index,
    rows: async (version: string) => {
      asked.push(version);
      return parsed(
        `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
         :row a owl:Axiom ; owl:annotatedSource <urn:code:1> .`,
        "rows.ttl",
      );
    },
  };
  await takeTables(store, tables);
  await takeTables(store, tables);
  assert.deepEqual(asked, [one]);
  assert.deepEqual(
    new TableRows(store.db).origins("cascade:ProductIngredients"),
    [one],
  );
});

test("a store that can ask for what codes find takes in only the current version's rows its records' codes find, each code once (M10)", async () => {
  const store = newPodStore();
  const index = await parsed(PREFIXES + series(true), "references.ttl");
  /** A record whose current version states `code`, a code IRI, and `literal`, a code as a string. */
  const holds = async (n: number, code: string, literal: string) => {
    await loadTurtle(
      store,
      `clinical/v${n}.ttl`,
      `<urn:uuid:00000000-0000-4000-8000-00000000000${n}> cascade:code <${code}> ; cascade:rxnormCode "${literal}" .`,
    );
    store.db
      .prepare(
        "INSERT INTO current (record, revision, version) VALUES (?, ?, ?)",
      )
      .run(
        `urn:uuid:00000000-0000-4000-8000-0000000000a${n}`,
        `urn:uuid:00000000-0000-4000-8000-0000000000b${n}`,
        `urn:uuid:00000000-0000-4000-8000-00000000000${n}`,
      );
  };
  const asked: { version: string; iris: string[]; literals: string[] }[] = [];
  const tables = {
    index,
    rows: () => Promise.reject(new Error("no version is read whole")),
    rowsAbout: async (
      version: string,
      values: {
        readonly iris: ReadonlySet<string>;
        readonly literals: ReadonlySet<string>;
      },
    ) => {
      asked.push({
        version,
        iris: [...values.iris].filter((iri) => iri.startsWith("urn:code:")),
        literals: [...values.literals],
      });
      return parsed(
        `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
         :row${asked.length} a owl:Axiom ; owl:annotatedSource <urn:code:${asked.length}> .`,
        "rows.ttl",
      );
    },
  };
  await holds(1, "urn:code:1", "111");
  await takeTables(store, tables);
  await takeTables(store, tables);
  await holds(2, "urn:code:2", "222");
  await takeTables(store, tables);
  // V1 is current, its series' default; V2, listed later, is read for nothing.
  assert.deepEqual(asked, [
    { version: V1, iris: ["urn:code:1"], literals: ["111"] },
    { version: V1, iris: ["urn:code:2"], literals: ["222"] },
  ]);
  const rows = new TableRows(store.db);
  for (const code of ["1", "2"])
    assert.equal(
      rows.subjects(
        V1,
        short("http://www.w3.org/2002/07/owl#annotatedSource"),
        `urn:code:${code}`,
      ).length,
      1,
    );
});

test("a code's name is its skos:prefLabel in the current version of a names table, with that version (M10)", async () => {
  const store = newPodStore();
  const names = `
:names a cascade:ReferenceSeries ; cascade:tableKind cascade:CodeNames ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf :names ; pav:version "1" .
<${V2}> a prov:Entity ; prov:specializationOf :names ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`;
  const named = (version: string, label: string) =>
    parsed(
      `${PREFIXES}@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
       <urn:code:83367> skos:prefLabel "${label}" .`,
      "rows.ttl",
    );
  const rows: Record<string, string> = {
    [V1]: "atorvastatin 20 MG Oral Tablet",
    [V2]: "atorvastatin 20 MG Oral Tablet [renamed]",
  };
  await takeTables(store, {
    index: await parsed(PREFIXES + names, "references.ttl"),
    rows: (version) => named(version, rows[version]!),
  });
  assert.deepEqual(
    new TableRows(store.db).codeNames(["urn:code:83367", "urn:code:none"]),
    [
      {
        code: "urn:code:83367",
        label: "atorvastatin 20 MG Oral Tablet",
        origin: V1,
      },
    ],
  );
});

test("a code is retired when the current version of a retired codes table says owl:deprecated true, with its replacements (M10)", async () => {
  const store = newPodStore();
  const retired = `
:retired a cascade:ReferenceSeries ; cascade:tableKind cascade:RetiredCodes ; cascade:defaultTableVersion <${V2}> .
<${V1}> a prov:Entity ; prov:specializationOf :retired ; pav:version "1" .
<${V2}> a prov:Entity ; prov:specializationOf :retired ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`;
  // Version 1 retires 1 alone; version 2, the current one, retires 2, replaced by 3.
  const rows: Record<string, string> = {
    [V1]: `<urn:code:1> owl:deprecated true .`,
    [V2]: `<urn:code:2> owl:deprecated true ; dct:isReplacedBy <urn:code:3> .`,
  };
  await takeTables(store, {
    index: await parsed(PREFIXES + retired, "references.ttl"),
    rows: (version) =>
      parsed(
        `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
         @prefix dct: <http://purl.org/dc/terms/> .
         ${rows[version]!}`,
        "rows.ttl",
      ),
  });
  assert.deepEqual(
    new TableRows(store.db).retiredCodes([
      "urn:code:1",
      "urn:code:2",
      "urn:code:3",
    ]),
    [{ code: "urn:code:2", replacedBy: ["urn:code:3"], origin: V2 }],
  );
});

test("taking the tables again, for a pod of 500 codes of which one is new, runs a few statements, not one for each code (M10)", async () => {
  const store = newPodStore();
  const index = await parsed(PREFIXES + series(true), "references.ttl");
  const record = (n: number) =>
    `<urn:uuid:00000000-0000-4000-8000-${String(n).padStart(12, "0")}>`;
  const holds = async (from: number, to: number) => {
    const lines: string[] = [];
    for (let n = from; n < to; n++) {
      lines.push(`${record(n)} cascade:code <urn:code:${n}> .`);
      store.db
        .prepare(
          "INSERT INTO current (record, revision, version) VALUES (?, ?, ?)",
        )
        .run(`${record(n)}r`, `${record(n)}v`, record(n).slice(1, -1));
    }
    await loadTurtle(store, `clinical/${from}.ttl`, lines.join("\n"));
  };
  const tables = {
    index,
    rows: () => Promise.reject(new Error("no version is read whole")),
    rowsAbout: () => Promise.resolve([]),
  };
  let statements = 0;
  const counted = (db: PodStore["db"]): PodStore["db"] =>
    new Proxy(db, {
      get: (target, key) =>
        key === "prepare"
          ? (sql: string) =>
              new Proxy(target.prepare(sql), {
                get: (each, name) => {
                  const member = Reflect.get(each, name);
                  return typeof member === "function" &&
                    ["all", "get", "run", "iterate"].includes(String(name))
                    ? (...given: never[]) => (
                        statements++,
                        member.apply(each, given)
                      )
                    : typeof member === "function"
                      ? member.bind(each)
                      : member;
                },
              })
          : Reflect.get(target, key).bind?.(target),
    });
  const spied = new Proxy(store, {
    get: (target, key) =>
      key === "db"
        ? counted(target.db)
        : ((
            Reflect.get(target, key) as { bind?: (to: unknown) => unknown }
          ).bind?.(target) ?? Reflect.get(target, key)),
  });
  await holds(1, 501);
  await takeTables(store, tables);
  await holds(501, 502);
  statements = 0;
  await takeTables(spied, tables);
  assert.ok(statements < 60, `${statements} statements`);
});
