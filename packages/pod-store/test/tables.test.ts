import assert from "node:assert/strict";
import { test } from "node:test";
import type { PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import {
  dumpTables,
  loadReferences,
  restoreTables,
  TABLES_INDEX,
  TableRows,
  takeTables,
} from "../src/tables.js";
import { short } from "../src/terms.js";
import { inserter } from "../src/batch.js";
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

test("a store that asks for what codes find takes in the names of the ingredients its products' codes find, each once (#1366)", async () => {
  const store = newPodStore();
  const owl = "http://www.w3.org/2002/07/owl#";
  const [ingredients, names] = ["ProductIngredients", "CodeNames"].map(
    (kind, n) => ({
      series: `urn:uuid:5c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6${n}0`,
      version: `urn:uuid:5c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6${n}1`,
      kind,
    }),
  ) as [
    { series: string; version: string; kind: string },
    { series: string; version: string; kind: string },
  ];
  const index = await parsed(
    PREFIXES +
      [ingredients, names]
        .map(
          ({ series, version, kind }) =>
            `<${series}> a cascade:ReferenceSeries ; cascade:tableKind cascade:${kind} ; cascade:defaultTableVersion <${version}> .
             <${version}> a prov:Entity ; prov:specializationOf <${series}> .`,
        )
        .join("\n"),
    "references.ttl",
  );
  await loadTurtle(
    store,
    "clinical/m.ttl",
    `<urn:uuid:00000000-0000-4000-8000-000000000001> cascade:rxNormCode <urn:code:product> .`,
  );
  store.db
    .prepare("INSERT INTO current (record, revision, version) VALUES (?, ?, ?)")
    .run(
      "urn:uuid:00000000-0000-4000-8000-0000000000a1",
      "urn:uuid:00000000-0000-4000-8000-0000000000b1",
      "urn:uuid:00000000-0000-4000-8000-000000000001",
    );
  const asked: string[] = [];
  const tables = {
    index,
    rows: () => Promise.reject(new Error("no version is read whole")),
    rowsAbout: async (
      version: string,
      values: { readonly iris: ReadonlySet<string> },
    ) => {
      const codes = [...values.iris].filter((iri) =>
        iri.startsWith("urn:code:"),
      );
      asked.push(
        `${version === names.version ? "names" : "ingredients"}: ${codes.join(" ")}`,
      );
      const rows = codes.flatMap((code) =>
        version === ingredients.version
          ? code === "urn:code:product"
            ? [
                `:axiom <${owl}annotatedSource> <${code}> ; <${owl}annotatedProperty> <http://purl.obolibrary.org/obo/RO_0002248> ; <${owl}annotatedTarget> <urn:code:ingredient> .`,
              ]
            : []
          : [
              `<${code}> <http://www.w3.org/2004/02/skos/core#prefLabel> "${code.slice(9)}" .`,
            ],
      );
      return parsed(PREFIXES + rows.join("\n"), "rows.ttl");
    },
  };
  await takeTables(store, tables);
  await takeTables(store, tables);
  assert.deepEqual(
    new TableRows(store.db)
      .codeNames(["urn:code:product", "urn:code:ingredient"])
      .map(({ code, label }) => `${code} ${label}`),
    ["urn:code:product product", "urn:code:ingredient ingredient"],
  );
  assert.deepEqual(asked.sort(), [
    "ingredients: urn:code:product",
    "names: urn:code:ingredient",
    "names: urn:code:product",
  ]);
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

/**
 * A store whose `count` current versions each state twenty string values, each in a file of its own:
 * values drawn from fifty, and from `arrive`, new ones.
 */
function versionsStating(store: PodStore, count: number) {
  const { db } = store;
  const put = {
    file: db.prepare("INSERT INTO file (path) VALUES (?) RETURNING id"),
    current: db.prepare(
      "INSERT INTO current (record, revision, version) VALUES (?, ?, ?)",
    ),
    other: inserter(
      db,
      "INSERT INTO other (subject, predicate, object, datatype, lang, file) VALUES",
      6,
    ),
  };
  const state = (n: number, value: (at: number) => string) => {
    const version = `urn:x:v${n}`;
    db.transaction(() => {
      const file = Number(put.file.get(`clinical/${n}.ttl`)?.["id"]);
      put.current.run(`urn:x:r${n}`, `urn:x:rev${n}`, version);
      put.other(
        Array.from({ length: 20 }, (_, at) => [
          version,
          `cascade:p${at}`,
          value(at),
          "xsd:string",
          "",
          file,
        ]),
      );
    });
  };
  for (let n = 0; n < count; n++)
    state(n, (at) => `value ${(n * 7 + at) % 50}`);
  return {
    /** One more file, a version of its own stating values no other does. */
    arrive: (n: number) => state(n, (at) => `new ${n} ${at}`),
    /** One more file, stating more values of a version that is in the pod. */
    state: (n: number, values: readonly string[]) =>
      db.transaction(() => {
        const file = Number(put.file.get(`clinical/more-${n}.ttl`)?.["id"]);
        put.other(
          values.map((value, at) => [
            `urn:x:v${n}`,
            `cascade:more${at}`,
            value,
            "xsd:string",
            "",
            file,
          ]),
        );
      }),
    /** Makes the version of record `record` that of `version`. */
    point: (record: number, version: number) =>
      db
        .prepare("UPDATE current SET version = ? WHERE record = ?")
        .run(`urn:x:v${version}`, `urn:x:r${record}`),
  };
}

const owl = (value: string) =>
  `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .
   <urn:row:${value.replaceAll(" ", "-")}> a owl:Axiom ; owl:annotatedSource <urn:code:${value.replaceAll(" ", "-")}> .`;

test("taking the tables again after a record arrives scans the values of the files taken since, not those of every current version (M10)", async () => {
  const store = newPodStore();
  const index = await parsed(PREFIXES + series(true), "references.ttl");
  const asked: string[][] = [];
  const tables = {
    index,
    rows: () => Promise.reject(new Error("no version is read whole")),
    rowsAbout: (
      _version: string,
      found: { readonly literals: ReadonlySet<string> },
    ) => {
      asked.push([...found.literals].sort());
      return Promise.resolve([]);
    },
  };
  const { arrive } = versionsStating(store, 3000);
  await takeTables(store, tables);
  // The fastest of several takes is kept, as a loaded machine only slows one; the first two warm the statements.
  const times: number[] = [];
  for (let n = 3000; n < 3008; n++) {
    arrive(n);
    const started = performance.now();
    await takeTables(store, tables);
    times.push(performance.now() - started);
  }
  const took = Math.min(...times.slice(2));
  assert.ok(took < 8, `${took.toFixed(1)} ms`);
  // What each arrival's values find is asked for once.
  assert.equal(asked.length, 1 + 8);
  assert.deepEqual(
    asked.at(-1),
    Array.from({ length: 20 }, (_, at) => `new 3007 ${at}`).sort(),
  );
});

/** What a store took in of the tables: the values each version was asked for, and the rows found. */
const found = (store: PodStore, origin = "%") => ({
  taken: store.db
    .prepare(
      "SELECT origin, value, literal FROM reference_value_taken WHERE origin LIKE ? ORDER BY origin, value, literal",
    )
    .all(origin),
  rows: store.db
    .prepare(
      "SELECT origin, subject, predicate, object FROM reference_row WHERE origin LIKE ? ORDER BY origin, subject, predicate, object",
    )
    .all(origin),
});

/** Tables that find, for each value a record states, the one row it names. */
async function owlTables() {
  const index = await parsed(PREFIXES + series(true), "references.ttl");
  const asked: string[][] = [];
  return {
    asked,
    tables: {
      index,
      rows: () => Promise.reject(new Error("no version is read whole")),
      rowsAbout: async (
        _version: string,
        values: { readonly literals: ReadonlySet<string> },
      ) => {
        asked.push([...values.literals].sort());
        return (
          await Promise.all(
            [...values.literals].map((value) => parsed(owl(value), "rows.ttl")),
          )
        ).flat();
      },
    },
  };
}

type Pod = ReturnType<typeof versionsStating>;

/**
 * A store that took the tables in after each change to the pod and one that took them in once, after all of them: of
 * five current versions, each changed by `changes`.
 */
async function stepwiseAndWhole(
  changes: readonly ((pod: Pod, store: PodStore) => void | Promise<void>)[],
) {
  const { tables } = await owlTables();
  const stepwise = newPodStore();
  const pod = versionsStating(stepwise, 5);
  await takeTables(stepwise, tables);
  for (const change of changes) {
    await change(pod, stepwise);
    await takeTables(stepwise, tables);
  }
  const whole = newPodStore();
  const all = versionsStating(whole, 5);
  for (const change of changes) await change(all, whole);
  await takeTables(whole, tables);
  return { stepwise, whole };
}

test("a store that took the tables in as records arrived holds the rows and the values a store that took them once holds, whichever version is current (M10)", async () => {
  // A record's current version goes back to an earlier one, whose values were taken in when it was current.
  const { stepwise, whole } = await stepwiseAndWhole([
    (pod) => pod.arrive(5),
    (pod) => pod.arrive(6),
    (pod) => pod.arrive(7),
    (pod) => pod.point(2, 1),
  ]);
  assert.ok(found(whole).taken.length > 50);
  assert.deepEqual(found(stepwise), found(whole));
});

test("a version that left current, was stated more of by a file, and came back is read whole again, as a store that took the tables once reads it (M10)", async () => {
  // Record 2's version 2 is made that of version 1, so version 2 is no record's; a file states more of it; it comes back.
  const { stepwise, whole } = await stepwiseAndWhole([
    (pod) => pod.point(2, 1),
    (pod) => pod.state(2, ["late value 1", "late value 2"]),
    (pod) => pod.point(2, 2),
  ]);
  const late = found(stepwise).taken.filter(({ value }) =>
    String(value).startsWith("late value"),
  );
  assert.ok(late.length > 0);
  assert.deepEqual(found(stepwise), found(whole));
});

test("a store that took the tables in again after the versions current changed holds what a store that took them once holds (M10)", async () => {
  // The pod names version 2 of the tables' series mid-session: the set of table versions current, and so the signature, changes.
  const { stepwise, whole } = await stepwiseAndWhole([
    (pod) => pod.arrive(5),
    (_, store) => loadTurtle(store, "references/versions.ttl", v1 + v2),
    (pod) => pod.arrive(6),
  ]);
  const second = found(whole, V2);
  assert.ok(second.taken.length > 50);
  assert.deepEqual(found(stepwise, V2), second);
});

test("a take rolled back with its step leaves a store that takes the tables again holding what a store that took them once holds (M10)", async () => {
  const { tables } = await owlTables();
  const stepwise = newPodStore();
  const pod = versionsStating(stepwise, 5);
  await takeTables(stepwise, tables);
  pod.arrive(5);
  await assert.rejects(
    stepwise.step(async () => {
      await takeTables(stepwise, tables);
      throw new Error("the step is refused");
    }),
    /refused/,
  );
  pod.arrive(6);
  await takeTables(stepwise, tables);
  const whole = newPodStore();
  const all = versionsStating(whole, 5);
  all.arrive(5);
  all.arrive(6);
  await takeTables(whole, tables);
  assert.deepEqual(found(stepwise), found(whole));
  assert.ok(found(whole).taken.some(({ value }) => value === "new 5 0"));
});

test("a store made again from the pod's files, the tables taken in at open, takes in only the values the kept ones did not find, and holds what a store that took them once holds (M10)", async () => {
  const { tables, asked } = await owlTables();
  const before = newPodStore();
  const pod = versionsStating(before, 5);
  await takeTables(before, tables);
  pod.arrive(5);
  await takeTables(before, tables);
  const kept = dumpTables(before.db, "build");
  // The pod's files, one more than the kept tables found values of.
  const again = newPodStore();
  const files = versionsStating(again, 5);
  files.arrive(5);
  files.arrive(6);
  assert.ok(restoreTables(again.db, kept, "build"));
  asked.length = 0;
  await takeTables(again, tables);
  assert.deepEqual(
    asked.flat().sort(),
    Array.from({ length: 20 }, (_, at) => `new 6 ${at}`).sort(),
  );
  const whole = newPodStore();
  const all = versionsStating(whole, 5);
  all.arrive(5);
  all.arrive(6);
  await takeTables(whole, tables);
  assert.deepEqual(found(again), found(whole));
});
