import assert from "node:assert/strict";
import { before, describe, it, test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { Facts, long, Reads, type PodStore } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type Include,
  type IncludeAsked,
  newPodStore,
} from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { toCursor } from "../src/paging.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { labsStore } from "./lab-results.js";
import { vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { medicationsStore } from "./medications-store.js";
import {
  statementsOfCall,
  statementsRead,
  statementsRun,
} from "./statements-run.js";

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

  const listed = (
    include: IncludeAsked[],
    fields: string[] = ["id"],
  ): Loose[] =>
    calls.entries({ kind: "medication", fields, include })
      .items as unknown as Loose[];

  it("gives a medication's members the date terms of its kind for date, and no result terms for value", () => {
    const full = listed(["members"]);
    const dates = ["medicationUseStartDate", "prescriptionWrittenDate"];
    const some = listed([{ name: "members", fields: ["date"] }]);
    let kept = 0;
    for (const [at, item] of some.entries())
      (item["members"] as Loose[]).forEach((member, each) => {
        const all = (full[at]?.["members"] as Loose[])[each] as Loose;
        const expected = (all["fields"] as Loose[]).filter(({ field }) =>
          dates.some((name) => field === `${CASCADE}${name}`),
        );
        assert.deepEqual(member["fields"], expected);
        kept += expected.length;
      });
    assert.ok(kept > 0, "a medication states a date");
    for (const item of listed([{ name: "members", fields: ["value"] }]))
      for (const member of item["members"] as Loose[])
        assert.deepEqual(member["fields"], []);
  });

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
        members.map((member) =>
          without(member, "fields", "from", "exposure", "laboratory"),
        ),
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
      const { entry, disagreements, ...row } = history.get(
        String(item["id"]),
      ) ?? {
        entry: "",
        lead: "",
      };
      assert.ok(entry);
      assert.deepEqual(item["history"], row);
      // What its records disagree on is the row's own, beside its status.
      assert.deepEqual(item["disagreements"], disagreements);
      assert.deepEqual(item["from"], facts.recordFrom(String(row["lead"])));
      assert.equal(item["members"], undefined);
    }
  });

  it("gives from's named fields alone, on the row and on each member, as the full from has them, reading only what they need", () => {
    const named = ["writers", "arrived", "documents", "sessions"];
    const pick = (from: unknown) =>
      Object.fromEntries(
        Object.entries(from as Loose).filter(([key]) => named.includes(key)),
      );
    const full = listed(["history", "from"]);
    const some = listed(["history", { name: "from", fields: named }]);
    assert.ok(full.length > 0);
    for (const [at, item] of some.entries()) {
      assert.deepEqual(item["from"], pick(full[at]?.["from"]));
      assert.ok(!("label" in (item["from"] as Loose)));
    }
    const members = (items: Loose[]) =>
      items.flatMap((item) => item["members"] as Loose[]);
    const fullMembers = members(listed(["members", "from"]));
    const someMembers = members(
      listed(["members", { name: "from", fields: named }]),
    );
    assert.deepEqual(
      someMembers.map((member) => member["from"]),
      fullMembers.map((member) => pick(member["from"])),
    );
    // Writers and arrival alone skip the label's queries; arrival alone also skips the sources'.
    const runs = (fields?: string[]) =>
      statementsRun(store, (db) =>
        new EntryCalls(db).entries({
          kind: "medication",
          include: [fields === undefined ? "from" : { name: "from", fields }],
        }),
      );
    assert.ok(runs(["writers", "arrived"]) < runs());
    assert.ok(runs(["arrived"]) < runs(["writers", "arrived"]));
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
        members.map((member) =>
          without(member, "fields", "from", "exposure", "laboratory"),
        ),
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
 * Five lab results by the reference range they state, one normal range for everyone, a node of the version: both bounds with a unit as written beside a UCUM one, a low bound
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
     ${lab(1, "cascade:referenceRange :rr1 ;", ':rr1 cascade:referenceRangeLow :lo1 ; cascade:referenceRangeHigh :hi1 . :lo1 cascade:writtenValue "3.5" ; cascade:unitText "mmol/L" ; cascade:ucumUnit "mmol/L" . :hi1 cascade:writtenValue "5.1" ; cascade:unitText "mM" ; cascade:ucumUnit "mmol/L" .')}
     ${lab(2, "cascade:referenceRange :rr2 ;", ':rr2 cascade:referenceRangeLow :lo2 . :lo2 cascade:writtenValue "10" ; cascade:ucumUnit "mg/dL" .')}
     ${lab(3, "cascade:referenceRange :rr3 ;", ':rr3 cascade:referenceRangeHigh :hi3 . :hi3 cascade:writtenValue "200" ; cascade:unitText "mg/dl" .')}
     ${lab(4, "cascade:referenceRange :rr4 ;", ':rr4 cascade:referenceRangeLow :lo4 ; cascade:referenceRangeHigh :hi4 . :lo4 cascade:writtenValue "1" . :hi4 cascade:writtenValue "2" ; cascade:ucumUnit "g" .')}
     ${lab(5, "", "")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  return store;
}

const RANGE = [
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
  "rangeText",
  "rangeCount",
];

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
      statementsOfCall(store, (calls) =>
        calls.counts(status === undefined ? {} : { status }),
      );
    const [small, large] = [
      await medicationsStore(3),
      await medicationsStore(30),
    ];
    for (const status of [undefined, "active"]) {
      assert.equal(run(small, status), run(large, status), String(status));
      assert.equal(run(large, status), 1, `one query, status ${status}`);
    }
  });

  it("gives as many entries as entries lists when an entry has no row, whichever way the filters narrow", async () => {
    const lonely = await mixedStore();
    // An entry whose members have no current version has a member row and no row of its own (the lab result's, here).
    const dropped = lonely.db
      .prepare(
        `DELETE FROM entry WHERE iri = (SELECT entry FROM entry_member WHERE record = ?)`,
      )
      .run(uuid("cccccccc3333", 4));
    assert.equal(dropped.changes, 1);
    const own = new EntryCalls(lonely.db);
    const members = lonely.db
      .prepare(
        "SELECT count(DISTINCT entry) AS n FROM entry_member WHERE record IN (SELECT iri FROM record WHERE kind = 'cascade:LaboratoryTestResult')",
      )
      .get() as { n: number };
    assert.equal(members.n, 1, "a member row says one entry of labs");
    for (const filters of [
      {},
      { status: "all" },
      { kind: "lab-result" },
      { kind: "lab-result", status: "all" },
      { q: "potassium" },
      { status: "active" },
      { kind: "lab-result", q: "potas" },
    ]) {
      const listed = listedPerKind(own, filters);
      assert.equal(listed.get("lab-result"), undefined, "none listed");
      for (const { kind, entries } of own.counts(filters))
        assert.equal(
          entries,
          listed.get(kind) ?? 0,
          `${kind} ${JSON.stringify(filters)}`,
        );
    }
    assert.equal(
      own.counts({ kind: "lab-result" })[0]?.entries,
      0,
      "the kind alone",
    );
  });
});

/** What `record(id)` says of the entry of each of `asked`: a row for each that has one, in the order asked. */
function entriesAsRecordSays(reads: Reads, asked: readonly string[]) {
  return [...new Set(asked)].flatMap((record) => {
    const read = reads.record(record);
    return read?.entry == null
      ? []
      : [
          {
            record,
            entry: read.entry,
            ...(read.entryRef === undefined ? {} : { entryRef: read.entryRef }),
          },
        ];
  });
}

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
    ])
      assert.deepEqual(
        calls.entriesOf(asked),
        entriesAsRecordSays(reads, asked),
        asked.join(" "),
      );
    const [one, joined] = calls.entriesOf(ids("0", "0b"));
    assert.equal(one?.entry, joined?.entry, "records of one entry");
    assert.ok(one?.entryRef);
  });

  it("runs two queries, whatever the number of records: the entries and their references", () => {
    const run = (records: string[]) =>
      statementsOfCall(store, (calls) => calls.entriesOf(records));
    const twelve = ids(
      "0",
      "0b",
      "1",
      "2",
      "3",
      "3b",
      "4",
      "5",
      "6",
      "6b",
      "7",
      "8",
    );
    assert.equal(run(twelve), 2);
    assert.equal(run(ids("1")), 2);
    assert.equal(run(["urn:x:nowhere"]), 1, "no entry, no references to read");
    assert.equal(run([]), 0);
  });
});

describe("entriesOf over records of several kinds, one in no entry, one with no version, and references that clash", () => {
  let store: PodStore;
  let reads: Reads;
  const [first, twin, joined, lab] = [
    uuid("aaaaaaaa1111", 1),
    uuid("aaaaaaaa1111", 2),
    uuid("bbbbbbbb2222", 3),
    uuid("cccccccc3333", 4),
  ] as const;
  const bare = "urn:x:in-no-entry";
  before(async () => {
    store = await mixedStore();
    reads = new Reads(store.db);
    // A record the pod holds, of a kind that has no entries: it has no member row.
    await loadTurtle(
      store,
      "relative.ttl",
      `<${bare}> a cascade:RelatedPerson .`,
    );
  });

  it("gives each record's entry as record(id) does, for each kind, the record with no version, and none for the one in no entry or unknown", () => {
    const asked = [lab, bare, first, "urn:x:nowhere", joined, twin];
    const found = new EntryCalls(store.db).entriesOf(asked);
    assert.deepEqual(found, entriesAsRecordSays(reads, asked));
    assert.deepEqual(
      found.map(({ record }) => record),
      [lab, first, joined, twin],
      "the order asked, with no row for two",
    );
    assert.notEqual(found[0]?.entry, found[1]?.entry, "two kinds, two entries");
    assert.equal(found[1]?.entry, found[2]?.entry, "joined by a Same");
    assert.ok(
      reads.record(bare) !== undefined && reads.record(bare)?.entry == null,
      "the pod holds it, in no entry",
    );
    assert.ok(found.every(({ entryRef }) => entryRef !== undefined));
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

describe("an include's fields list gives only the fields asked for, the same as those of the full include", () => {
  let store: PodStore;
  let calls: EntryCalls;
  before(async () => {
    store = await labsStore(8);
    calls = new EntryCalls(store.db);
  });

  const listed = (include: IncludeAsked[]): Loose[] =>
    calls.entries({ kind: "lab-result", fields: ["id"], include })
      .items as unknown as Loose[];

  /** The facts of the full include that a name selects: a term's own, and the statements of the node it links to. */
  const taken = (facts: Loose[], names: string[]): Loose[] =>
    facts.filter((fact) =>
      names.some((name) =>
        fact["part"] === undefined
          ? fact["field"] === `${CASCADE}${name}`
          : fact["part"] === name,
      ),
    );
  const membersOf = (item: Loose) => item["members"] as Loose[];
  const factsOf = (member: Loose) => member["fields"] as Loose[];

  const WORDS: Record<string, string[]> = {
    value: [
      "resultQuantity",
      "resultRatioNumerator",
      "resultRatioDenominator",
      "resultValueRangeLow",
      "resultValueRangeHigh",
      "resultValueText",
      "value",
    ],
    unit: ["resultQuantity", "resultUnitText", "unit"],
    flag: ["resultInterpretationCode", "flag"],
    date: ["resultClinicallyRelevantTime", "date"],
  };

  it("gives a member the facts of the terms named and of the nodes they link to, and all else of the member as the full include does", () => {
    const names = ["resultInterpretationCode", "resultQuantity"];
    const full = listed(["members", "from"]);
    const some = listed([{ name: "members", fields: names }, "from"]);
    assert.equal(some.length, 8);
    let linked = 0;
    for (const [at, item] of some.entries()) {
      const all = membersOf(full[at] as Loose);
      assert.deepEqual(
        membersOf(item).map((member) => without(member, "fields")),
        all.map((member) => without(member, "fields")),
      );
      membersOf(item).forEach((member, each) => {
        const expected = taken(factsOf(all[each] as Loose), names);
        assert.ok(expected.length > 0 && expected.length < 10);
        assert.deepEqual(factsOf(member), expected);
        linked += expected.filter((fact) => fact["part"] !== undefined).length;
      });
    }
    assert.ok(linked > 0, "a quantity's own statements");
  });

  it("gives a member no facts for a name its version does not state, and every fact for no fields list", () => {
    const none = listed([{ name: "members", fields: ["onsetDate"] }]);
    for (const item of none)
      for (const member of membersOf(item))
        assert.deepEqual(factsOf(member), []);
    const plain = listed(["members"]);
    assert.deepEqual(
      listed([{ name: "members" }]),
      plain,
      "an include with no list is the include",
    );
  });

  it("gives a field named twice, or by a word and by a term the word reads, as it gives it named once, and no facts for an empty list", () => {
    const once = listed([{ name: "members", fields: ["value"] }]);
    assert.ok(
      once.some((item) => membersOf(item).some((m) => factsOf(m).length > 0)),
    );
    assert.deepEqual(
      listed([{ name: "members", fields: ["value", "value"] }]),
      once,
    );
    assert.deepEqual(
      listed([{ name: "members", fields: ["value", "resultQuantity"] }]),
      once,
    );
    const none = listed([{ name: "members", fields: [] }]);
    assert.ok(none.some((item) => membersOf(item).length > 0));
    for (const item of none)
      for (const member of membersOf(item))
        assert.deepEqual(factsOf(member), []);
  });

  it("gives the lead of one entry, and no entries at all, the fields asked, as the full include gives them", () => {
    const include: IncludeAsked[] = [
      { name: "lead", fields: ["flag"] },
      { name: "members", fields: ["flag"] },
    ];
    const [item] = listed(include);
    assert.ok(item);
    const shown = calls.entry(String(item["id"]), {
      include,
    }) as unknown as Loose;
    assert.deepEqual(shown["lead"], item["lead"]);
    const statements = (shown["lead"] as { statements: Loose[] }).statements;
    assert.ok(statements.length > 0);
    assert.ok(
      statements.every(({ predicate }) =>
        String(predicate).includes("resultInterpretationCode"),
      ),
    );
    assert.deepEqual(
      calls.entries({
        kind: "lab-result",
        status: "no such status",
        include,
      }).items,
      [],
    );
  });

  it("takes value, unit, flag and date as the terms the entry's fields read them from", () => {
    const words = ["value", "unit", "flag", "date"];
    const names = [...new Set(words.flatMap((word) => WORDS[word] ?? []))];
    const full = listed(["members"]);
    const some = listed([{ name: "members", fields: words }]);
    for (const [at, item] of some.entries())
      membersOf(item).forEach((member, each) =>
        assert.deepEqual(
          factsOf(member),
          taken(factsOf(membersOf(full[at] as Loose)[each] as Loose), names),
        ),
      );
  });

  it("gives the statements of a term stated twice in the order of their objects, in a member's fields and in the lead's statements", () => {
    const [item] = listed([
      { name: "members", fields: ["flag"] },
      { name: "lead", fields: ["flag"] },
    ]).filter((each) => factsOf(membersOf(each)[0] as Loose).length === 2);
    assert.ok(item, "a result with two interpretation codes");
    const codes = factsOf(membersOf(item)[0] as Loose).map(
      (fact) => fact["value"],
    );
    assert.deepEqual(codes, ["A", "N"]);
    const lead = item["lead"] as { statements: Loose[] };
    assert.deepEqual(
      lead.statements.map((statement) => statement["value"]),
      ["A", "N"],
    );
  });

  it("gives the lead the statements of the terms named only, in the same order", () => {
    const names = ["resultInterpretationCode", "resultValueText"];
    const full = listed(["lead"]);
    const some = listed([{ name: "lead", fields: names }]);
    let kept = 0;
    for (const [at, item] of some.entries()) {
      const lead = item["lead"] as { record: string; statements: Loose[] };
      const all = (full[at] as Loose)["lead"] as typeof lead;
      assert.equal(lead.record, all.record);
      const expected = all.statements.filter((statement) =>
        names.some((name) => statement["predicate"] === `${CASCADE}${name}`),
      );
      assert.deepEqual(lead.statements, expected);
      kept += expected.length;
    }
    assert.ok(kept > 0);
  });

  it("refuses a fields list on an include that has none, a list that is no list of words, a word an include does not give, and an include named twice with lists, each for its own reason", () => {
    const refused = (include: unknown) => () =>
      calls.entries({ include: include as IncludeAsked[] });
    const OWN = [
      "id",
      "ref",
      "name",
      "kind",
      "status",
      "criticality",
      "abatement",
      "sources",
      "codes",
      "takingAnswer",
      "results",
    ];
    const table: [unknown, RegExp][] = [
      [
        [{ name: "history", fields: ["value"] }],
        /include history takes no fields: only lead, members, report, results, notes and from do/,
      ],
      [
        [{ name: "from", fields: ["value"] }],
        /value is not a field include from gives: label, from, arrived, writers, documents, activities, sessions/,
      ],
      [
        [{ name: "members", fields: "value" }],
        /fields must be a list of field names/,
      ],
      [
        [{ name: "members", fields: [1] }],
        /fields must be a list of field names/,
      ],
      [
        [{ name: "members", fields: ["a b"] }],
        /"a b" is not a field name: a short word such as value/,
      ],
      [[{ name: "members", fields: ["Value"] }], /"Value" is not a field name/],
      [
        [{ name: "members", fields: ["value"] }, "members"],
        /include members is named twice, and one of them has fields/,
      ],
      [
        [
          { name: "lead", fields: ["value"] },
          { name: "lead", fields: [] },
        ],
        /include lead is named twice, and one of them has fields/,
      ],
      [
        [{ name: "members", extra: 1 }],
        /an include has a name and fields, not "extra"/,
      ],
      [
        [{ name: "leads" }],
        /no include "leads": one of lead, members, history, from, judgments, report, results, notes/,
      ],
      [
        [{}],
        /no include undefined: one of lead, members, history, from, judgments, report, results, notes/,
      ],
      [
        { name: "members" },
        /include must be a list of lead, members, history, from, judgments, report, results/,
      ],
      ...OWN.flatMap((word): [unknown, RegExp][] =>
        ["lead", "members"].map((name) => [
          [{ name, fields: ["value", word] }],
          new RegExp(
            `^${word} is not a field an include gives: value, unit, flag, date, identifier, or a term's name such as onsetDate`,
          ),
        ]),
      ),
    ];
    for (const [include, message] of table)
      assert.throws(refused(include), (error: unknown) => {
        assert.ok(error instanceof Refusal, JSON.stringify(include));
        assert.match((error as Error).message, message);
        return true;
      });
  });

  it("gives entry(id) the same members with a fields list as entries does", () => {
    const include: IncludeAsked[] = [
      { name: "members", fields: ["value", "flag"] },
    ];
    for (const item of listed(include)) {
      const shown = calls.entry(String(item["id"]), { include });
      assert.deepEqual((shown as unknown as Loose)["members"], item["members"]);
    }
  });
});

describe("a page sorted by date or by name keeps the order of its sort key, then the other of date and name, then its iri, with entries that have no date and entries that share a date or a name, across pages and in both orders", () => {
  let store: PodStore;
  before(async () => {
    store = await labsStore(10);
    store.db.exec(
      `UPDATE entry SET date_key = NULL WHERE iri IN (SELECT iri FROM entry ORDER BY iri LIMIT 3);
       UPDATE entry SET date_key = '2025-05-05' WHERE iri IN (SELECT iri FROM entry WHERE date_key IS NOT NULL ORDER BY iri LIMIT 4);
       UPDATE entry SET date_key = '2024-04-04' WHERE iri IN (SELECT iri FROM entry WHERE date_key = '2025-01-01' ORDER BY iri LIMIT 2);`,
    );
    // Names that run against the iris, so that a tie is not already in the order of its iri.
    const iris = store.db
      .prepare("SELECT iri FROM entry ORDER BY iri")
      .all()
      .map((row) => String(row["iri"]));
    const rename = store.db.prepare("UPDATE entry SET name = ? WHERE iri = ?");
    for (const [at, iri] of iris.entries()) rename.run(`N${(9 - at) % 3}`, iri);
  });

  it("lists the same ids as a sort by (key, the other of date and name, iri) in either order, pages of two joined", () => {
    const rows = store.db
      .prepare(
        "SELECT iri, name, date_key FROM entry WHERE kind = 'cascade:LaboratoryTestResult'",
      )
      .all();
    assert.equal(rows.length, 10);
    const text = (row: Loose, column: string) => String(row[column] ?? "");
    const key = (row: Loose, sort: string) =>
      (sort === "date"
        ? [text(row, "date_key"), text(row, "name"), text(row, "iri")]
        : [text(row, "name"), text(row, "date_key"), text(row, "iri")]
      ).join("\u0000");
    const times = new Set(rows.map((row) => row["date_key"]));
    assert.ok(
      times.has(null) && times.size > 2,
      "dateless rows and a few dates",
    );
    assert.ok(
      rows.some((row) =>
        rows.some(
          (other) =>
            other !== row &&
            other["date_key"] === row["date_key"] &&
            row["date_key"] !== null,
        ),
      ),
      "a tie",
    );
    for (const sort of ["date", "name"] as const)
      for (const order of ["asc", "desc"] as const) {
        const expected = [...rows]
          .sort((a, b) => {
            const by = key(a, sort) < key(b, sort) ? -1 : 1;
            return by * (order === "asc" ? 1 : -1);
          })
          .map((row) => String(row["iri"]));
        const calls = new EntryCalls(store.db);
        const got: string[] = [];
        let cursor: string | undefined;
        do {
          const page = calls.entries({
            kind: "lab-result",
            fields: ["id"],
            sort,
            order,
            limit: 2,
            ...(cursor === undefined ? {} : { cursor }),
          });
          got.push(...page.items.map((item) => String(item.id)));
          cursor = page.next;
        } while (cursor !== undefined);
        assert.deepEqual(got, expected, `${sort} ${order}`);
      }
  });

  it("refuses a cursor that holds two keys, as before the order was total, and one of another query", () => {
    const calls = new EntryCalls(store.db);
    const query = { kind: "lab-result", sort: "name", order: "asc" };
    assert.throws(
      () =>
        calls.entries({
          kind: "lab-result",
          cursor: toCursor(query, ["N0", "urn:cascade:entry:a"]),
        }),
      /not a cursor/,
    );
    assert.throws(
      () =>
        calls.entries({
          kind: "lab-result",
          sort: "date",
          cursor: toCursor(query, ["N0", "", "urn:cascade:entry:a"]),
        }),
      /another query/,
    );
  });

  for (const sort of ["date", "name"] as const)
    it(`reads the second page of a sort by ${sort} from the index, with no sort of its own`, () => {
      const calls = new EntryCalls(store.db);
      const first = calls.entries({ kind: "lab-result", sort, limit: 2 });
      assert.ok(first.next);
      const { ran } = statementsRead(store, (db) =>
        new EntryCalls(db).entries({
          kind: "lab-result",
          sort,
          limit: 2,
          cursor: first.next,
        }),
      );
      const page = ran.find(({ sql }) =>
        /FROM entry\s+WHERE (kind|laboratory)/.test(sql),
      );
      assert.ok(page, "the page's query");
      const plan = store.db
        .prepare(`EXPLAIN QUERY PLAN ${page.sql}`)
        .all(...(page.values as never[]))
        .map((row) => String(row["detail"]))
        .join("\n");
      assert.match(plan, /USING INDEX/);
      assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
    });
});

test("include members gives each medication member's structured dosages, and none for a member that states its dosage as text alone (#1421)", async () => {
  const store = newPodStore();
  const medication = (name: string, says: string, nodes = "") =>
    `:${name} a cascade:PrescribedOrReportedMedication .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "lisinopril" ; ${says} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     ${nodes}`;
  /** A structured dosage of `name`'s version: `dose` of `unit` (UCUM) `frequency` times in `period` `periodUnit`. */
  const dosage = (
    name: string,
    dose: string,
    unit: string,
    frequency: string,
    period: string,
    periodUnit: string,
  ) => ({
    link: `cascade:structuredDosage :${name}D`,
    nodes: `:${name}D cascade:dosageDoseQuantity :${name}Q ; cascade:dosageRepeatFrequency ${frequency} ;
              cascade:dosageRepeatPeriod ${period} ; cascade:dosageRepeatPeriodUnit "${periodUnit}" .
            :${name}Q cascade:writtenValue "${dose}" ; cascade:decimalValue ${dose} ; cascade:ucumUnit "${unit}" ;
              cascade:unitText "${unit}" .`,
  });
  const a = dosage("a", "10", "mg", "1", "1", "d");
  const b = dosage("b", "20", "mg", "2", "1", "d");
  await loadTurtle(
    store,
    "dosages.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     ${medication("a", a.link, a.nodes)}
     ${medication("b", b.link, b.nodes)}
     ${medication("c", `cascade:dosage "Take one a day"`)}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const members = (
    new EntryCalls(store.db).entries({
      kind: "medication",
      fields: ["id"],
      include: ["members"],
    }).items as unknown as { members: Loose[] }[]
  )
    .flatMap((item) => item.members)
    .map((member) => [
      String(member["record"]).replace("urn:x:", ""),
      member["dosages"],
    ])
    .sort(([x], [y]) => String(x).localeCompare(String(y)));
  const shown = (dose: string, frequency: string): Loose[] => [
    {
      dose,
      doseUnit: "mg",
      doseUnitText: "mg",
      frequency,
      period: "1",
      periodUnit: "d",
    },
  ];
  assert.deepEqual(members, [
    ["a", shown("10", "1")],
    ["b", shown("20", "2")],
    ["c", undefined],
  ]);
});

test("include members gives a dose's comparator, leaves out a key not stated, keeps several dosages, and gives none to a non-medication member (#1421)", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "dosages-more.ttl",
    `:subject a cascade:Subject .
     :m a cascade:PrescribedOrReportedMedication .
     :mV prov:specializationOf :m ; cascade:patient :subject ; cascade:drugName "ibuprofen" ;
       cascade:structuredDosage :mD1 , :mD2 .
     :mR a cascade:Revision ; cascade:revisionOf :m ; cascade:version :mV ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :mD1 cascade:dosageDoseQuantity :mQ1 ; cascade:dosageRepeatFrequency 3 .
     :mQ1 cascade:writtenValue "2" ; cascade:quantityComparator "<=" ; cascade:unitText "tablet" .
     :mD2 cascade:dosageDoseQuantity :mQ2 .
     :mQ2 cascade:writtenValue "1" ; cascade:ucumUnit "mg" .
     :c a cascade:Condition .
     :cV prov:specializationOf :c ; cascade:patient :subject ; cascade:conditionName "asthma" ;
       cascade:structuredDosage :cD .
     :cR a cascade:Revision ; cascade:revisionOf :c ; cascade:version :cV ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :cD cascade:dosageRepeatFrequency 9 .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const dosagesOf = (kind: string): unknown =>
    (
      new EntryCalls(store.db).entries({
        kind,
        fields: ["id"],
        include: ["members"],
      }).items as unknown as { members: Loose[] }[]
    )[0]?.members[0]?.["dosages"];
  const shown = dosagesOf("medication") as Loose[];
  assert.equal(shown.length, 2);
  const [one, two] = shown;
  assert.deepEqual(one, {
    dose: "2",
    doseComparator: "<=",
    doseUnitText: "tablet",
    frequency: "3",
  });
  assert.deepEqual(two, { dose: "1", doseUnit: "mg" });
  assert.equal(dosagesOf("condition"), undefined);
});

test("include members with fields gives dosages only when a dosage term is asked (#1421)", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "dosages-fields.ttl",
    `:subject a cascade:Subject .
     :m a cascade:PrescribedOrReportedMedication .
     :mV prov:specializationOf :m ; cascade:patient :subject ; cascade:drugName "lisinopril" ;
       cascade:structuredDosage :mD .
     :mR a cascade:Revision ; cascade:revisionOf :m ; cascade:version :mV ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     :mD cascade:dosageRepeatFrequency 1 .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const member = (fields?: string[]): Loose | undefined =>
    (
      new EntryCalls(store.db).entries({
        kind: "medication",
        fields: ["id"],
        include: [
          fields === undefined ? "members" : { name: "members", fields },
        ],
      }).items as unknown as { members: Loose[] }[]
    )[0]?.members[0];
  assert.ok(member()?.["dosages"]);
  assert.equal(member(["drugName"])?.["dosages"], undefined);
  assert.ok(member(["structuredDosage"])?.["dosages"]);
});

/** A name a short reference is made from, one of its first twelve digits `n`'s and `kind`'s, so no two share one. */
const named = (kind: number, n: number) =>
  `urn:uuid:${kind}${String(n).padStart(7, "0")}-1111-4000-8000-000000000000`;

/**
 * Three medication entries, each name one a short reference is made from: one of fifteen records a person's Same joins,
 * the second and third of which a person's Before orders, a Same over the first two of which was taken back; one record
 * a person judged Different from the fifteenth; and one record no judgment names.
 */
async function judgedStore(): Promise<PodStore> {
  const store = newPodStore();
  const medication = (n: number) =>
    `<${named(1, n)}> a cascade:PrescribedOrReportedMedication .
     <${named(3, n)}> prov:specializationOf <${named(1, n)}> ; cascade:patient :subject ; cascade:drugName "Drug ${n}" .
     <${named(2, n)}> a cascade:Revision ; cascade:revisionOf <${named(1, n)}> ; cascade:version <${named(3, n)}> ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:wasGeneratedBy :pull .`;
  const judgment = (n: number, verdict: string, members: string, more = "") =>
    `<${named(4, n)}> a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember ${members} ;
       prov:wasAttributedTo <${named(5, 0)}> ; prov:generatedAtTime "2026-02-0${n}T00:00:00Z"^^xsd:dateTime ${more} .`;
  const fifteen = Array.from({ length: 15 }, (_, at) => at + 1);
  await loadTurtle(
    store,
    "judged.ttl",
    `:subject a cascade:Subject . <${named(5, 0)}> a prov:Person .
     :pull a cascade:DocumentImport , prov:Activity .
     ${[...fifteen, 16, 17].map(medication).join("\n")}
     ${judgment(1, "Same", fifteen.map((n) => `<${named(1, n)}>`).join(", "))}
     ${judgment(2, "Same", `<${named(1, 1)}>, <${named(1, 2)}>`)}
     <${named(6, 0)}> a prov:Activity ; prov:invalidated <${named(4, 2)}> .
     ${judgment(3, "Before", `<${named(2, 2)}>, <${named(2, 3)}>`, `; cascade:earlierMember <${named(2, 2)}>`)}
     ${judgment(4, "Different", `<${named(1, 15)}>, <${named(1, 16)}>`)}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return store;
}

describe("include judgments gives each member of an entry the judgments that stand naming it, in one query for the page", () => {
  let store: PodStore;
  let calls: EntryCalls;
  let reads: Reads;
  before(async () => {
    store = await judgedStore();
    calls = new EntryCalls(store.db);
    reads = new Reads(store.db);
  });

  /** The entry a record is in. */
  const entryOf = (n: number): string =>
    String(calls.entriesOf([named(1, n)])[0]?.entry);

  it("gives one item a member, its record and reference, with what record(id) lists of it that stands, one that none names included", () => {
    for (const n of [1, 16, 17]) {
      const shown = calls.entry(entryOf(n), { include: ["judgments"] });
      const judged = (shown as unknown as Loose)["judgments"] as Loose[];
      assert.deepEqual(
        judged.map(({ record }) => record).sort(),
        shown!.members.map(({ record }) => record).sort(),
      );
      for (const item of judged) {
        const read = reads.record(String(item["record"]));
        assert.deepEqual(item, {
          record: read!.id,
          ref: read!.ref,
          judgments: read!.judgments.filter(({ stands }) => stands),
        });
      }
    }
    const verdicts = (n: number) =>
      (
        (
          calls.entry(entryOf(1), { include: ["judgments"] }) as unknown as {
            judgments: { record: string; judgments: { verdict: string }[] }[];
          }
        ).judgments.find(({ record }) => record === named(1, n))?.judgments ??
        []
      ).map(({ verdict }) => verdict.replace(CASCADE, ""));
    assert.deepEqual(
      verdicts(2),
      ["Same", "Before"],
      "the Same taken back left out",
    );
    assert.deepEqual(verdicts(15), ["Same", "Different"]);
  });

  it("gives entries each row's judgments as entry(id) gives them", () => {
    const rows = calls.entries({
      kind: "medication",
      fields: ["id"],
      include: ["judgments"],
    }).items as unknown as Loose[];
    assert.equal(rows.length, 3);
    for (const row of rows)
      assert.deepEqual(
        row["judgments"],
        (
          calls.entry(String(row["id"]), {
            include: ["judgments"],
          }) as unknown as Loose
        )["judgments"],
      );
  });

  it("runs as many queries for an entry of fifteen records as for an entry of one", () => {
    const added = (n: number) =>
      statementsOfCall(
        store,
        (each) => void each.entry(entryOf(n), { include: ["judgments"] }),
      ) - statementsOfCall(store, (each) => void each.entry(entryOf(n)));
    assert.ok(added(1) > 0);
    assert.equal(added(1), added(17));
  });
});

/** A medication (or a dispense) of its own entry, with its current version and revision. */
const recorded = (
  name: string,
  says: string,
  nodes = "",
  kind = "PrescribedOrReportedMedication",
): string =>
  `:${name} a cascade:${kind} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "${name}" ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-05-01T00:00:00Z"^^xsd:dateTime .
   ${nodes}`;

/** Each member of the kind's entries with `members` included, by its record's name. */
async function membersOf(
  turtle: string,
  kind: string,
  fields?: string[],
): Promise<Map<string, Loose>> {
  const store = newPodStore();
  // What says no is the vocabulary's scheme, kept in the store.
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "members.ttl",
    `:subject a cascade:Subject .\n${turtle}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  const { items } = new EntryCalls(store.db).entries({
    kind,
    fields: ["id"],
    limit: 100,
    include: [fields === undefined ? "members" : { name: "members", fields }],
  });
  return new Map(
    (items as unknown as { members: Loose[] }[])
      .flatMap((item) => item.members)
      .map((member) => [
        String(member["record"]).replace("urn:x:", ""),
        member,
      ]),
  );
}

test("include members gives each medication member the span its dates and supply cover, and none to a negative member, a proposal or an unknown start", async () => {
  const supplied = (request: string, name: string) =>
    `cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active" ;
     cascade:prescriptionWrittenDate "2026-01-10"^^xsd:date ;
     cascade:dispenseRequest :${name}Q .
     :${name}Q ${request} .
     :${name}S cascade:decimalValue 30 ; cascade:ucumUnit "d" .
     :${name}F cascade:decimalValue 14 ; cascade:ucumUnit "d"`;
  const members = await membersOf(
    [
      recorded(
        "supplied",
        supplied(
          "cascade:expectedSupplyDuration :suppliedS ; cascade:numberOfRepeatsAllowed 2",
          "supplied",
        ),
      ),
      recorded(
        "firstFill",
        supplied(
          "cascade:expectedSupplyDuration :firstFillS ; cascade:numberOfRepeatsAllowed 2 ; cascade:initialFill :firstFillI . :firstFillI cascade:initialFillDuration :firstFillF",
          "firstFill",
        ),
      ),
      recorded(
        "window",
        `cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active" ;
         cascade:dispenseRequest :windowQ .
         :windowQ cascade:dispenseRequestValidityPeriodStart "2026-01-10"^^xsd:date`,
      ),
      recorded(
        "taken",
        `cascade:workflowStatus "active" ; cascade:medicationUseStartDate "2025-06"^^xsd:gYearMonth`,
      ),
      recorded(
        "notTaken",
        `cascade:workflowStatus "not-taken" ; cascade:medicationUseStartDate "2026-01-05"^^xsd:date`,
      ),
      recorded(
        "doNot",
        `cascade:medicationRequestIntent "order" ; cascade:doNotPerform true ;
         cascade:medicationUseStartDate "2026-01-05"^^xsd:date`,
      ),
      recorded(
        "proposal",
        `cascade:medicationRequestIntent "proposal" ; cascade:workflowStatus "active" ;
         cascade:prescriptionWrittenDate "2026-01-05"^^xsd:date`,
      ),
      recorded("undated", `cascade:workflowStatus "active"`),
      recorded(
        "neverStarted",
        `cascade:workflowStatus "never started" ; cascade:medicationUseStartDate "2026-01-05"^^xsd:date`,
      ),
    ].join("\n"),
    "medication",
  );
  const exposure = (name: string) => members.get(name)?.["exposure"];
  // 30 days times one fill and two repeats from 10 January: 90 days; a first fill of 14 days is 74.
  const written = {
    start: "2026-01-10",
    startBasis: "written-date",
    endBasis: "supply-end",
  };
  assert.deepEqual(exposure("supplied"), { ...written, end: "2026-04-09" });
  assert.deepEqual(exposure("firstFill"), { ...written, end: "2026-03-24" });
  assert.deepEqual(exposure("taken"), {
    start: "2025-06-30",
    startBasis: "use-start",
    ongoing: true,
  });
  for (const name of [
    "window",
    "notTaken",
    "doNot",
    "proposal",
    "undated",
    "neverStarted",
  ])
    assert.equal(members.has(name) && exposure(name), undefined, name);
});

test("include members gives a member's status reason, and a dispense's type, performer and dosages, each only when stated or asked", async () => {
  const turtle = [
    recorded(
      "stopped",
      `cascade:workflowStatus "stopped" ; cascade:statusReasonText "side effects" ;
       cascade:statusReasonCode <http://snomed.info/id/281647001> ; cascade:statusReasonCodeInOtherSystem "AE"^^<urn:x:local>`,
    ),
    recorded("plain", `cascade:workflowStatus "active"`),
    recorded(
      "fill",
      `cascade:workflowStatus "completed" ; cascade:dispenseTypeText "Partial fill" ;
       cascade:dispenseTypeCode <http://terminology.hl7.org/CodeSystem/v3-ActCode#FFP> ;
       prov:wasAttributedTo :pharmacy ; cascade:structuredDosage :fillD .
       :fillD cascade:dosageRepeatFrequency "1"`,
      "",
      "MedicationDispense",
    ),
  ].join("\n");
  const medications = await membersOf(turtle, "medication");
  assert.deepEqual(medications.get("stopped")?.["statusReason"], {
    texts: ["side effects"],
    codes: ["http://snomed.info/id/281647001"],
    codesInOtherSystem: [{ system: "urn:x:local", code: "AE" }],
  });
  assert.equal(medications.get("plain")?.["statusReason"], undefined);
  const fill = (await membersOf(turtle, "dispense")).get("fill");
  assert.deepEqual(fill?.["dispenseType"], {
    text: "Partial fill",
    codes: ["http://terminology.hl7.org/CodeSystem/v3-ActCode#FFP"],
  });
  assert.equal(fill?.["performer"], "urn:x:pharmacy");
  assert.deepEqual(fill?.["dosages"], [{ frequency: "1" }]);
  const asked = (await membersOf(turtle, "dispense", ["drugName"])).get("fill");
  for (const key of ["dispenseType", "performer", "dosages", "statusReason"])
    assert.equal(asked?.[key], undefined, key);
});

/**
 * A store of one record for each of `records`, of the class named, each with the dosages given: what each dosage node
 * states by its name, in Turtle.
 */
async function dosedStore(
  records: Record<string, [string, Record<string, string>]>,
  nodes = "",
): Promise<PodStore> {
  const store = newPodStore();
  const said = Object.entries(records).map(([name, [kind, dosages]]) => {
    const links = Object.keys(dosages).map((dosage) => `:${dosage}`);
    return `:${name} a cascade:${kind} .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "${name}" ;
       cascade:structuredDosage ${links.join(" , ")} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
     ${Object.entries(dosages)
       .map(([dosage, states]) => `:${dosage} ${states} .`)
       .join("\n")}`;
  });
  await loadTurtle(
    store,
    "dosed.ttl",
    `:subject a cascade:Subject . ${said.join("\n")} ${nodes}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return store;
}

/** The dosages of each record of `kind`, by the record's local name, as `include: members` gives them. */
function dosagesOf(store: PodStore, kind: string): Record<string, Loose[]> {
  const items = new EntryCalls(store.db).entries({
    kind,
    fields: ["id"],
    include: ["members"],
  }).items as unknown as { members: Loose[] }[];
  return Object.fromEntries(
    items
      .flatMap((item) => item.members)
      .map((member) => [
        String(member["record"]).replace("urn:x:", ""),
        member["dosages"] as Loose[],
      ]),
  );
}

const dosed = (
  dosages: Record<string, string>,
): [string, Record<string, string>] => [
  "PrescribedOrReportedMedication",
  dosages,
];

/** Every quantity of a dosage: its key, its link, and whether it may carry a comparator. */
const QUANTITIES: readonly [string, string, boolean][] = [
  ["dose", "DoseQuantity", true],
  ["doseLow", "DoseRangeLow", false],
  ["doseHigh", "DoseRangeHigh", false],
  ["rate", "RateQuantity", false],
  ["rateNumerator", "RateRatioNumerator", true],
  ["rateDenominator", "RateRatioDenominator", true],
  ["rateLow", "RateRangeLow", false],
  ["rateHigh", "RateRangeHigh", false],
  ["maxPerPeriodNumerator", "MaxDosePerPeriodNumerator", true],
  ["maxPerPeriodDenominator", "MaxDosePerPeriodDenominator", true],
  ["maxPerAdministration", "MaxDosePerAdministration", false],
  ["maxPerLifetime", "MaxDosePerLifetime", false],
  ["boundsDuration", "BoundsDuration", true],
  ["boundsLow", "BoundsRangeLow", false],
  ["boundsHigh", "BoundsRangeHigh", false],
];

/** Every code of a dosage: the key of its IRIs, and its property's name. */
const CODED: readonly [string, string][] = [
  ["asNeededReasonCodes", "AsNeededReasonCode"],
  ["doseRateTypeCodes", "DoseRateTypeCode"],
  ["timingCodes", "TimingCode"],
  ["routeCodes", "RouteCode"],
  ["siteCodes", "SiteCode"],
  ["methodCodes", "MethodCode"],
  ["additionalInstructionCodes", "AdditionalInstructionCode"],
];

test("include members gives every member of the api's dosage definition, as stated (#1537)", async () => {
  // One value of each property; two of each that a dosage may state more than once, given out of order.
  const single: [string, string, string][] = [
    ["sequence", "Sequence", "1"],
    ["text", "Text", "Take with food"],
    ["asNeededReasonText", "AsNeededReasonText", "for pain"],
    ["timingCodeText", "TimingCodeText", "twice daily"],
    ["frequency", "RepeatFrequency", "1"],
    ["frequencyMax", "RepeatFrequencyMax", "2"],
    ["period", "RepeatPeriod", "4"],
    ["periodMax", "RepeatPeriodMax", "6"],
    ["periodUnit", "RepeatPeriodUnit", "h"],
    ["offset", "Offset", "30"],
    ["count", "Count", "10"],
    ["countMax", "CountMax", "12"],
    ["duration", "Duration", "1"],
    ["durationMax", "DurationMax", "2"],
    ["durationUnit", "DurationUnit", "h"],
    ["boundsStart", "BoundsPeriodStart", "2026-03-02"],
    ["boundsEnd", "BoundsPeriodEnd", "2026-04-02"],
    ["siteText", "SiteText", "left arm"],
    ["methodText", "MethodText", "swallow"],
    ["patientInstructionText", "PatientInstructionText", "One a day"],
  ];
  const several: [string, string, string, string][] = [
    ["whens", "When", "PC", "AC"],
    ["timesOfDay", "TimeOfDay", "20:00:00", "08:00:00"],
    ["daysOfWeek", "DayOfWeek", "tue", "mon"],
    ["events", "Event", "2026-03-03", "2026-03-02"],
    ["additionalInstructionTexts", "AdditionalInstructionText", "b", "a"],
  ];
  // Each quantity states a comparator: only those the definition gives one show it.
  const quantity = ([key]: (typeof QUANTITIES)[number]) =>
    `:${key} cascade:writtenValue "1.0" ; cascade:ucumUnit "mg" ; cascade:unitText "milligram" ; cascade:quantityComparator "<=" .`;
  const states = [
    ...single.map(([, term, value]) => `cascade:dosage${term} "${value}"`),
    ...several.map(([, term, x, y]) => `cascade:dosage${term} "${x}" , "${y}"`),
    ...CODED.flatMap(([key, term]) => [
      `cascade:dosage${term} :${key}2 , :${key}1`,
      `cascade:dosage${term}InOtherSystem "b"^^<urn:x:system> , "a"^^<urn:x:system>`,
    ]),
    ...QUANTITIES.map(([key, link]) => `cascade:dosage${link} :${key}`),
  ].join(" ;\n");
  const store = await dosedStore(
    { m: dosed({ d1: states, d2: "cascade:dosageAsNeeded false" }) },
    QUANTITIES.map(quantity).join("\n"),
  );
  const full = Object.fromEntries([
    ...single.map(([key, , value]) => [key, value]),
    ...several.map(([key, , x, y]) => [key, [x, y].sort()]),
    ...CODED.flatMap(([key]) => [
      [key, [`urn:x:${key}1`, `urn:x:${key}2`]],
      [
        `${key}InOtherSystem`,
        [
          { system: "urn:x:system", code: "a" },
          { system: "urn:x:system", code: "b" },
        ],
      ],
    ]),
    ...QUANTITIES.flatMap(([key, , compares]) => [
      [key, "1.0"],
      [`${key}Unit`, "mg"],
      [`${key}UnitText`, "milligram"],
      ...(compares ? [[`${key}Comparator`, "<="]] : []),
    ]),
  ]) as Loose;
  const shown = dosagesOf(store, "medication")["m"];
  assert.deepEqual(shown, [full, { asNeeded: false }]);
  const schema = JSON.parse(
    await readText(vocabulary.files, "api/entry.schema.json"),
  ) as { $defs: { dosage: { properties: object } } };
  assert.deepEqual(
    Object.keys({ ...shown?.[0], ...shown?.[1] }).sort(),
    Object.keys(schema.$defs.dosage.properties).sort(),
  );
});

test("include members gives dosages by sequence where each states one, else by the start of their bounds where each does, else by their nodes' names (#1537)", async () => {
  const sequence = (n: number) => `cascade:dosageSequence ${n}`;
  const start = (on: string) => `cascade:dosageBoundsPeriodStart "${on}"`;
  const site = (text: string) => `cascade:dosageSiteText "${text}"`;
  const placed = (at: { site?: string; sequence?: number; start?: string }) =>
    [
      at.sequence === undefined ? "" : sequence(at.sequence),
      at.start === undefined ? "" : start(at.start),
      at.site === undefined ? "" : site(at.site),
    ]
      .filter((each) => each !== "")
      .join(" ; ");
  const store = await dosedStore({
    // Node names in another order than the one expected, but for `mixed`.
    sequenced: dosed({
      a1: placed({ sequence: 10, start: "2026-01-01" }),
      a2: placed({ sequence: 2, start: "2026-02-01" }),
    }),
    partly: dosed({
      p1: placed({ sequence: 1, start: "2026-03-01" }),
      p2: placed({ start: "2026-01-01" }),
      p3: placed({ sequence: 2, start: "2026-02-01" }),
    }),
    bounded: dosed({
      b1: placed({ start: "2026-03-02T09:00:00Z" }),
      b2: placed({ start: "2026-02" }),
    }),
    mixed: dosed({
      m1: placed({ start: "2026-03-01" }),
      m2: placed({ sequence: 2 }),
      m3: placed({ sequence: 1, start: "2026-01-01" }),
    }),
    sites: dosed({
      c1: placed({ sequence: 1, site: "left" }),
      c2: placed({ sequence: 1, site: "right" }),
    }),
    neither: dosed({ n1: site("left"), n2: site("right") }),
  });
  const shown = dosagesOf(store, "medication");
  assert.deepEqual(shown["sequenced"], [
    { sequence: "2", boundsStart: "2026-02-01" },
    { sequence: "10", boundsStart: "2026-01-01" },
  ]);
  assert.deepEqual(shown["partly"], [
    { boundsStart: "2026-01-01" },
    { sequence: "2", boundsStart: "2026-02-01" },
    { sequence: "1", boundsStart: "2026-03-01" },
  ]);
  assert.deepEqual(shown["bounded"], [
    { boundsStart: "2026-02" },
    { boundsStart: "2026-03-02T09:00:00Z" },
  ]);
  assert.deepEqual(shown["mixed"], [
    { boundsStart: "2026-03-01" },
    { sequence: "2" },
    { sequence: "1", boundsStart: "2026-01-01" },
  ]);
  for (const [name, states] of [
    ["sites", { sequence: "1" }],
    ["neither", {}],
  ] as const)
    assert.deepEqual(
      shown[name]?.toSorted((a, b) =>
        String(a["siteText"]).localeCompare(String(b["siteText"])),
      ),
      [
        { ...states, siteText: "left" },
        { ...states, siteText: "right" },
      ],
      name,
    );
});

test("include members gives a dispense's dosages, a time as written where the pod pads it, and a dosage that holds only a nested value (#1537)", async () => {
  const padded = (dosage: string, property: string, written: string) =>
    `:${dosage}-padded-${property} cascade:paddedDateTimeProperty cascade:${property} ; cascade:timeAsWritten "${written}" .`;
  const store = await dosedStore(
    {
      given: [
        "MedicationDispense",
        {
          p1: `cascade:dosageSequence 1 ; cascade:dosageEvent "2026-03-02T09:00:00"^^xsd:dateTime ;
            cascade:dosageBoundsPeriodStart "2026-03-02T09:00:00"^^xsd:dateTime ;
            cascade:dosageBoundsPeriodEnd "2026-04-02T21:30:00"^^xsd:dateTime ;
            cascade:paddedDateTime :p1-padded-dosageEvent , :p1-padded-dosageBoundsPeriodStart , :p1-padded-dosageBoundsPeriodEnd`,
          p2: "cascade:dosageDoseQuantity :q",
        },
      ],
    },
    `:q cascade:writtenValue "10" .
     ${padded("p1", "dosageEvent", "2026030209")}
     ${padded("p1", "dosageBoundsPeriodStart", "202603020900")}
     ${padded("p1", "dosageBoundsPeriodEnd", "202604022130")}`,
  );
  assert.deepEqual(dosagesOf(store, "dispense")["given"], [
    {
      sequence: "1",
      events: ["2026030209"],
      boundsStart: "202603020900",
      boundsEnd: "202604022130",
    },
    { dose: "10" },
  ]);
});

test("include members runs as many statements for a page of nine medications with nested quantities as for a page of one (#1537)", async () => {
  const store = await dosedStore(
    Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [
        `m${n}`,
        dosed({
          [`d${n}`]: `cascade:dosageDoseQuantity :q${n} ; cascade:dosageRateQuantity :r${n}`,
        }),
      ]),
    ),
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
      .map(
        (n) =>
          `:q${n} cascade:writtenValue "${n}" . :r${n} cascade:writtenValue "${n}" .`,
      )
      .join("\n"),
  );
  const ran = (limit: number) =>
    statementsRun(store, (db) =>
      new EntryCalls(db).entries({
        kind: "medication",
        fields: ["id"],
        include: ["members"],
        limit,
      }),
    );
  assert.equal(ran(9), ran(1));
});
