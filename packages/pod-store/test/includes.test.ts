import assert from "node:assert/strict";
import { before, describe, it, test } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { Facts, long, Reads, type PodStore } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type Include,
  newPodStore,
} from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { labsStore } from "./lab-results.js";
import { medicationsStore } from "./medications-store.js";
import { statementsRun } from "./statements-run.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const ALL: Include[] = ["lead", "members", "history", "from"];

type Loose = Record<string, unknown>;

/** `row` but for the keys named. */
const without = (row: object, ...keys: string[]): Loose =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => !keys.includes(key)),
  );

describe("entries and entry include the lead, members, history and source of each entry in one query each", () => {
  let store: PodStore;
  let calls: EntryCalls;
  let facts: Facts;
  before(async () => {
    store = await medicationsStore(9);
    calls = new EntryCalls(store.db);
    facts = new Facts(store.db);
  });

  const listed = (include: Include[], fields: string[] = ["id"]): Loose[] =>
    calls.entries({ kind: "medication", fields, include })
      .items as unknown as Loose[];

  it("gives the lead record and the statements of its current version, as leadStatements does", () => {
    const items = listed(["lead"]);
    assert.equal(items.length, 9);
    const predicates = store.db
      .prepare(
        "SELECT DISTINCT predicate FROM other WHERE subject IN (SELECT version FROM current)",
      )
      .all()
      .map((row) => long(String(row["predicate"])));
    const said = facts.leadStatements(
      `${CASCADE}PrescribedOrReportedMedication`,
      predicates,
    );
    for (const item of items) {
      const lead = item["lead"] as {
        record: string;
        statements: Loose[];
      };
      const own = said.filter(({ entry }) => entry === item["id"]);
      assert.ok(own.length > 0);
      assert.equal(lead.record, own[0]?.lead);
      assert.deepEqual(
        lead.statements,
        own.map(({ predicate, value, literal }) => ({
          predicate,
          value,
          literal,
        })),
      );
    }
  });

  it("gives each member as entry(id) does, with its own fields and its source", () => {
    const items = listed(["members", "from"]);
    assert.ok(items.some((item) => (item["members"] as Loose[]).length > 1));
    for (const item of items) {
      const shown = calls.entry(String(item["id"]));
      assert.ok(shown);
      const members = item["members"] as Loose[];
      assert.equal(item["from"], undefined);
      assert.deepEqual(
        members.map((member) => without(member, "fields", "from")),
        shown.members,
      );
      for (const member of members) {
        assert.deepEqual(
          member["fields"],
          shown.fields
            .filter(({ record }) => record === member["record"])
            .map((fact) => without(fact, "entry", "record", "version", "lead")),
        );
        assert.deepEqual(
          member["from"],
          facts.recordFrom(String(member["record"])),
        );
      }
    }
    const fields = (item: Loose) =>
      (item["members"] as { fields: Loose[] }[]).flatMap((m) => m.fields);
    assert.ok(
      fields(items[0] as Loose).some((field) => "part" in field),
      "a dosage node's own statements",
    );
    assert.ok(
      items
        .flatMap(fields)
        .some((field) => field["valueLabel"] === "Lisinopril"),
    );
  });

  it("gives the lead's source when members are not included, and a medication's composed status and dates", () => {
    const history = new Map(
      facts.medicationHistory().map((row) => [row.entry, row]),
    );
    const items = listed(["history", "from"]);
    for (const item of items) {
      const { entry, ...row } = history.get(String(item["id"])) ?? {
        entry: "",
        lead: "",
      };
      assert.ok(entry);
      assert.deepEqual(item["history"], row);
      assert.deepEqual(item["from"], facts.recordFrom(String(row["lead"])));
      assert.equal(item["members"], undefined);
    }
  });

  it("gives what entry(id) gives, and the same joins when asked", () => {
    const [first] = listed(ALL);
    const id = String(first?.["id"]);
    const shown = calls.entry(id, { include: ALL }) as unknown as Loose;
    for (const join of ["lead", "history", "members"])
      assert.deepEqual(shown[join], first?.[join]);
    assert.deepEqual(
      without(shown, "lead", "history", "members"),
      without(calls.entry(id) ?? {}, "lead", "history", "members"),
    );
    assert.equal(
      (calls.entry(id) as unknown as Loose)["lead"],
      undefined,
      "no include, no join",
    );
  });

  it("refuses an include it does not know, naming the ones it does", () => {
    for (const read of [
      () => calls.entries({ include: ["leads"] as unknown as Include[] }),
      () => calls.entry("urn:x", { include: ["all"] as unknown as Include[] }),
    ])
      assert.throws(read, (error: unknown) => {
        assert.ok(error instanceof Refusal);
        assert.match(error.message, /lead, members, history, from/);
        return true;
      });
  });

  it("runs as many queries for a page of nine entries as for a page of one", () => {
    const query = (limit: number) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "medication",
          fields: ["id", "takingAnswer"],
          include: ALL,
          limit,
        }),
      );
    assert.equal(query(9), query(1));
    const plain = (limit: number) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "medication",
          fields: ["id"],
          limit,
        }),
      );
    assert.equal(plain(9), plain(1));
  });
});

/** A name of the forms a short reference is made from: a UUID, and a hash. */
const uuid = (id: string, last: number) =>
  `urn:uuid:${id.slice(0, 8)}-${id.slice(8)}-4a1d-93e7-6c0b2f8d5e${String(last).padStart(2, "0")}`;
const hash = (n: number) =>
  `ni:///sha-256;${String(n).padStart(8, "A")}${"A".repeat(35)}`;

/**
 * Two medications that share a short reference (the first twelve digits of their names), the first of which states two
 * names and two statuses and is in one entry with a record that has no current version; and a lab result. All of them
 * named by what a short reference is made from.
 */
async function mixedStore(): Promise<PodStore> {
  const store = newPodStore();
  const medication = (record: string, version: string, says: string) =>
    `<${record}> a cascade:PrescribedOrReportedMedication .
     <${version}> prov:specializationOf <${record}> ; cascade:patient :subject ; ${says} .
     <${version}R> a cascade:Revision ; cascade:revisionOf <${record}> ; cascade:version <${version}> ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy :pull .`;
  await loadTurtle(
    store,
    "mixed.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     :pull a cascade:DocumentImport , prov:Activity ; <http://www.w3.org/2000/01/rdf-schema#label> "FHIR pull" .
     ${medication(uuid("aaaaaaaa1111", 1), hash(1), 'cascade:drugName "Zeta" , "Alpha" ; cascade:workflowStatus "completed" , "active"')}
     ${medication(uuid("aaaaaaaa1111", 2), hash(2), 'cascade:drugName "Twin" ; cascade:workflowStatus "active"')}
     <${uuid("bbbbbbbb2222", 3)}> a cascade:PrescribedOrReportedMedication .
     ${medication(uuid("bbbbbbbb2222", 3), hash(3), 'cascade:drugName "Unrevised"')}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember <${uuid("aaaaaaaa1111", 1)}> , <${uuid("bbbbbbbb2222", 3)}> ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .
     <${uuid("cccccccc3333", 4)}> a cascade:LaboratoryTestResult .
     <${hash(4)}> prov:specializationOf <${uuid("cccccccc3333", 4)}> ; cascade:patient :subject ; cascade:testName "Potassium" ;
       cascade:resultValueText "4.1" ; cascade:resultUnitText "mmol/l" .
     <${hash(4)}R> a cascade:Revision ; cascade:revisionOf <${uuid("cccccccc3333", 4)}> ; cascade:version <${hash(4)}> ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy :pull .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  // The one member a store may hold without a current version: one whose current row is not there (yet).
  store.db
    .prepare("DELETE FROM current WHERE record = ?")
    .run(uuid("bbbbbbbb2222", 3));
  return store;
}

describe("entries and entry include the same on a mix of kinds, clashing references, repeated statements and a member without a version", () => {
  let store: PodStore;
  let calls: EntryCalls;
  let facts: Facts;
  before(async () => {
    store = await mixedStore();
    calls = new EntryCalls(store.db);
    facts = new Facts(store.db);
  });

  const page = (): Loose[] =>
    calls.entries({ fields: ["id"], include: ALL }).items as unknown as Loose[];

  it("gives a history to a medication only, on a page of several kinds, and what entry(id) gives of each", () => {
    const items = page();
    assert.equal(items.length, 3);
    const lab = items.find((item) => item["name"] === "Potassium");
    assert.ok(lab);
    assert.equal(lab["history"], undefined);
    assert.equal(
      items.filter((item) => item["history"] !== undefined).length,
      2,
    );
    for (const item of items) {
      const shown = calls.entry(String(item["id"]), { include: ALL });
      assert.deepEqual(item["history"], (shown as unknown as Loose)["history"]);
      assert.deepEqual(item["lead"], (shown as unknown as Loose)["lead"]);
    }
  });

  it("gives a member the first of the names and statuses it states twice that entry(id) gives, and the label recordFrom gives", () => {
    const items = page();
    for (const item of items) {
      const members = item["members"] as Loose[];
      assert.deepEqual(
        members.map((member) => without(member, "fields", "from")),
        calls.entry(String(item["id"]))?.members,
      );
      for (const member of members)
        assert.deepEqual(
          member["from"],
          facts.recordFrom(String(member["record"])),
        );
    }
    const [twice] = items.find((item) => item["name"] === "Alpha")?.[
      "members"
    ] as Loose[];
    assert.equal(twice?.["name"], "Alpha");
    assert.equal(twice?.["status"], "active");
    assert.equal((twice?.["from"] as Loose)["label"], "Medication · Alpha");
  });

  it("gives a record that has no version no name, status or fields, and the entry its other member's", () => {
    const joined = page().find(
      (item) => (item["members"] as Loose[]).length === 2,
    );
    assert.ok(joined, "the Same of a record with a revision and one with none");
    const [lead, bare] = joined["members"] as Loose[];
    assert.equal(lead?.["lead"], true);
    assert.equal(bare?.["version"], null);
    assert.equal(bare?.["name"], null);
    assert.equal(bare?.["status"], null);
    assert.deepEqual(bare?.["fields"], []);
  });

  it("gives each entry and member the short reference of() gives, none for two things that share one", () => {
    const items = page();
    const refs = items.flatMap((item) =>
      (item["members"] as Loose[]).map((member) => member["ref"]),
    );
    assert.ok(refs.some((ref) => ref !== undefined));
    assert.ok(
      refs.some((ref) => ref === undefined),
      "a clash has none",
    );
    const references = new ShortReferences(store.db);
    const iris = (
      store.db.prepare("SELECT DISTINCT iri FROM short_reference").all() as {
        iri: string;
      }[]
    ).map((row) => String(row.iri));
    const many = references.ofMany([...iris, "urn:x:none"]);
    for (const iri of iris)
      assert.equal(many.get(iri), references.of(iri), iri);
    assert.equal(many.get("urn:x:none"), undefined);
    assert.ok(
      iris.some((iri) => references.of(iri) === undefined),
      "the store holds a clash",
    );
    for (const item of items)
      assert.equal(item["ref"], calls.entry(String(item["id"]))?.["ref"]);
  });
});

/**
 * Five lab results by the reference range they state: both bounds with a unit as written beside a UCUM one, a low bound
 * with a UCUM unit alone, a high bound with a unit as written alone, a bound with no unit, and no range.
 */
async function rangesStore(): Promise<PodStore> {
  const store = newPodStore();
  const lab = (n: number, bounds: string, nodes: string) =>
    `:r${n} a cascade:LaboratoryTestResult .
     :r${n}V prov:specializationOf :r${n} ; cascade:patient :subject ; cascade:testName "Test ${n}" ;
       cascade:resultValueText "1" ; ${bounds} cascade:resultClinicallyRelevantTime "2025-01-0${n}T00:00:00Z"^^xsd:dateTime .
     ${nodes}
     :r${n}R a cascade:Revision ; cascade:revisionOf :r${n} ; cascade:version :r${n}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`;
  await loadTurtle(
    store,
    "ranges.ttl",
    `:subject a cascade:Subject .
     ${lab(1, "cascade:referenceRangeLow :lo1 ; cascade:referenceRangeHigh :hi1 ;", ':lo1 cascade:writtenValue "3.5" ; cascade:unitText "mmol/L" ; cascade:ucumUnit "mmol/L" . :hi1 cascade:writtenValue "5.1" ; cascade:unitText "mM" ; cascade:ucumUnit "mmol/L" .')}
     ${lab(2, "cascade:referenceRangeLow :lo2 ;", ':lo2 cascade:writtenValue "10" ; cascade:ucumUnit "mg/dL" .')}
     ${lab(3, "cascade:referenceRangeHigh :hi3 ;", ':hi3 cascade:writtenValue "200" ; cascade:unitText "mg/dl" .')}
     ${lab(4, "cascade:referenceRangeLow :lo4 ; cascade:referenceRangeHigh :hi4 ;", ':lo4 cascade:writtenValue "1" . :hi4 cascade:writtenValue "2" ; cascade:ucumUnit "g" .')}
     ${lab(5, "", "")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

const RANGE = ["rangeLow", "rangeLowUnit", "rangeHigh", "rangeHighUnit"];

describe("a lab result's row gives its reference range, as labResults does", () => {
  it("gives each bound and its unit (as written, else UCUM) as labResults gives them, for one result, several and none", async () => {
    const store = await rangesStore();
    const calls = new EntryCalls(store.db);
    const labs = new Facts(store.db).labResults();
    assert.equal(labs.length, 5);
    const rows = calls.entries({
      kind: "lab-result",
      fields: ["id", ...RANGE],
    }).items as unknown as Loose[];
    assert.equal(rows.length, 5);
    for (const lab of labs) {
      const row = rows.find((each) => each["id"] === lab.entry);
      assert.ok(row);
      for (const field of RANGE)
        assert.equal(
          row[field],
          (lab as unknown as Loose)[field],
          `${lab.test} ${field}`,
        );
    }
    const named = (test: string) =>
      rows.find((each) => each["name"] === test) as Loose;
    assert.equal(named("Test 1")["rangeLowUnit"], "mmol/L");
    assert.equal(named("Test 1")["rangeHighUnit"], "mM");
    assert.equal(named("Test 2")["rangeLowUnit"], "mg/dL");
    assert.equal(named("Test 3")["rangeLow"], undefined);
    assert.equal(named("Test 3")["rangeHighUnit"], "mg/dl");
    assert.equal(named("Test 4")["rangeLowUnit"], undefined);
    for (const field of RANGE)
      assert.equal(named("Test 5")[field], undefined, "no range, no fields");
    const [asked] = calls.entries({ kind: "lab-result", limit: 1 })
      .items as unknown as Loose[];
    for (const field of RANGE)
      assert.equal(asked?.[field], undefined, "left out unless asked for");
  });

  it("gives none for an entry that is no lab result", async () => {
    const store = await medicationsStore(3);
    const [first] = new EntryCalls(store.db).entries({
      fields: RANGE,
    }).items as unknown as Loose[];
    for (const field of RANGE) assert.equal(first?.[field], undefined);
  });
});

/** The entries the filters leave, by kind word, read by paging through `entries`. */
function listedPerKind(
  calls: EntryCalls,
  filters: { kind?: string; status?: string; q?: string },
): Map<string, number> {
  const found = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const page = calls.entries({
      ...filters,
      limit: 7,
      ...(cursor === undefined ? {} : { cursor }),
      fields: ["kind"],
    });
    for (const item of page.items)
      found.set(String(item.kind), (found.get(String(item.kind)) ?? 0) + 1);
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

describe("counts takes the filters entries takes, and counts the entries those filters list", () => {
  let store: PodStore;
  let calls: EntryCalls;
  before(async () => {
    store = await mixedStore();
    calls = new EntryCalls(store.db);
  });

  const FILTERS = [
    {},
    { status: "all" },
    { status: "active" },
    { status: "Completed" },
    { status: "refuted" },
    { q: "alpha" },
    { q: "potassium" },
    { q: "nothing of the sort" },
    { kind: "medication" },
    { kind: "medication", status: "active" },
    { kind: "lab-result", q: "potas" },
  ];

  it("gives, for each kind, as many entries as entries lists with the same filters: one entry, several, none", () => {
    let several = false;
    for (const filters of FILTERS) {
      const listed = listedPerKind(calls, filters);
      const counted = new Map(
        calls
          .counts(filters)
          .map(({ kind, entries }) => [kind, entries] as const),
      );
      for (const [kind, entries] of counted)
        assert.equal(
          entries,
          listed.get(kind) ?? 0,
          `${kind} ${JSON.stringify(filters)}`,
        );
      for (const kind of listed.keys())
        assert.ok(counted.has(kind), `${kind} counted`);
      several ||= [...counted.values()].some((entries) => entries > 1);
    }
    assert.ok(several, "a filter that leaves several entries of a kind");
    assert.ok(
      calls.counts({ status: "refuted" }).every(({ entries }) => entries === 0),
      "none",
    );
  });

  it("counts every kind and every record as it did when no filter narrows the entries, and the records of the entries left when one does", () => {
    const all = new Reads(store.db).counts();
    assert.deepEqual(calls.counts(), all);
    assert.deepEqual(calls.counts({ status: "all" }), all);
    assert.deepEqual(
      calls.counts({ kind: "medication" }),
      all.filter(({ kind }) => kind === "medication"),
    );
    const narrowed = calls.counts({ status: "active" });
    assert.deepEqual(
      narrowed.map(({ kind }) => kind),
      all.map(({ kind }) => kind),
    );
    const medication = narrowed.find(({ kind }) => kind === "medication");
    const members = store.db
      .prepare(
        `SELECT count(*) AS records, count(current.record) AS current
         FROM entry JOIN entry_member member ON member.entry = entry.iri
         LEFT JOIN current ON current.record = member.record
         WHERE entry.kind = 'cascade:PrescribedOrReportedMedication' AND lower(entry.status) = 'active'`,
      )
      .get() as { records: number; current: number };
    assert.equal(medication?.records, members.records);
    assert.equal(medication?.current, members.current);
  });

  it("refuses a kind it does not know, as entries does", () => {
    assert.throws(
      () => calls.counts({ kind: "gadget" }),
      (error: unknown) =>
        error instanceof Refusal && /no kind gadget/.test(error.message),
    );
  });

  it("runs as many queries for a pod of many entries as for one of few", async () => {
    const run = (store: PodStore, status?: string) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).counts(status === undefined ? {} : { status }),
      );
    const [small, large] = [
      await medicationsStore(3),
      await medicationsStore(30),
    ];
    assert.equal(run(small, "active"), run(large, "active"));
    assert.ok(run(large, "active") <= 3);
  });
});

describe("entriesOf gives the entry of each record, as record(id) does", () => {
  let store: PodStore;
  let calls: EntryCalls;
  let reads: Reads;
  before(async () => {
    store = await medicationsStore(9);
    calls = new EntryCalls(store.db);
    reads = new Reads(store.db);
  });

  const ids = (...numbers: string[]) => numbers.map((n) => `urn:x:m${n}`);

  it("gives the entry and its reference of one record, of several (two of one entry among them) and of none", () => {
    for (const asked of [
      ids("1"),
      ids("0", "0b", "1", "6", "6b", "8"),
      ids("4", "nowhere"),
      ["urn:x:nowhere"],
      [],
    ]) {
      const found = calls.entriesOf(asked);
      const expected = asked.flatMap((record) => {
        const read = reads.record(record);
        return read?.entry == null
          ? []
          : [
              {
                record,
                entry: read.entry,
                ...(read.entryRef === undefined
                  ? {}
                  : { entryRef: read.entryRef }),
              },
            ];
      });
      assert.deepEqual(found, expected, asked.join(" "));
    }
    const [one, joined] = calls.entriesOf(ids("0", "0b"));
    assert.equal(one?.entry, joined?.entry, "records of one entry");
    assert.ok(one?.entryRef);
  });

  it("runs as many queries for 12 records as for one", () => {
    const run = (records: string[]) =>
      statementsRun(store, (db) => new EntryCalls(db).entriesOf(records));
    assert.equal(
      run(ids("0", "0b", "1", "2", "3", "3b", "4", "5", "6", "6b", "7", "8")),
      run(ids("1")),
    );
  });
});

describe("a record's source names the imports and entry sessions that wrote it, as imports and import(id) do", () => {
  it("gives each record's current revision's sessions, by id, kind and label", async () => {
    const store = await medicationsStore(9);
    const facts = new Facts(store.db);
    const reads = new Reads(store.db);
    const imports = reads.imports({ limit: 500 }).items;
    assert.deepEqual(
      new Set(imports.map(({ kind }) => kind)),
      new Set(["import", "entry"]),
    );
    const wrote = new Map<string, Set<string>>();
    for (const row of imports)
      for (const { revision } of reads.import(row.id)?.records ?? [])
        wrote.set(revision, (wrote.get(revision) ?? new Set()).add(row.id));
    const byId = new Map(imports.map((row) => [row.id, row]));
    const seen = new Set<string>();
    for (const n of [0, 1, 2, 3, 4, 5]) {
      const record = `urn:x:m${n}`;
      const current = reads.record(record)?.current?.revision;
      assert.ok(current);
      const expected = [...(wrote.get(current) ?? [])]
        .map((id) => ({
          id,
          kind: byId.get(id)?.kind,
          label: byId.get(id)?.label,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
      assert.ok(expected.length > 0);
      for (const { kind } of expected) seen.add(String(kind));
      const { sessions, activities } = facts.recordFrom(record);
      assert.deepEqual(
        [...sessions].sort((a, b) => a.id.localeCompare(b.id)),
        expected,
        record,
      );
      assert.deepEqual(
        new Set(activities),
        new Set(expected.map(({ label }) => label)),
      );
      assert.deepEqual(
        calls(store)
          .entries({
            kind: "medication",
            include: ["members", "from"],
            limit: 50,
          })
          .items.flatMap((item) => item.members ?? [])
          .find((member) => member.record === record)?.from?.sessions,
        sessions,
        "as an include gives it",
      );
    }
    assert.deepEqual(seen, new Set(["import", "entry"]));
    assert.deepEqual(facts.recordFrom("urn:x:nowhere").sessions, []);
  });
});

const calls = (store: PodStore) => new EntryCalls(store.db);

test("500 lab results with their ranges run as many queries as one", async () => {
  const store = await labsStore(500, { ranges: true });
  new ShortReferences(store.db).workOut(0);
  const run = (limit: number) =>
    statementsRun(store, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        fields: ["value", "unit", "flag", ...RANGE],
        limit,
      }),
    );
  assert.equal(run(500), run(1));
  const items = calls(store).entries({
    kind: "lab-result",
    fields: RANGE,
    limit: 500,
  }).items as unknown as Loose[];
  assert.ok(items.some((item) => item["rangeLow"] !== undefined));
});
