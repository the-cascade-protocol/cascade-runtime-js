import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { Facts, long, type PodStore } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type Include,
  newPodStore,
} from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTurtle, workOutAll } from "./derived.js";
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
