import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { Facts, long, type PodStore } from "../src/index.js";
import {
  EntryCalls,
  EntryRows,
  type Include,
  type IncludeAsked,
  newPodStore,
} from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { labsStore } from "./lab-results.js";
import { medicationsStore } from "./medications-store.js";
import { statementsRead, statementsRun } from "./statements-run.js";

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
        /include history takes no fields: only lead and members do/,
      ],
      [[{ name: "from", fields: ["value"] }], /include from takes no fields/],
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
        /no include "leads": one of lead, members, history, from/,
      ],
      [[{}], /no include undefined: one of lead, members, history, from/],
      [
        { name: "members" },
        /include must be a list of lead, members, history, from/,
      ],
      ...OWN.flatMap((word): [unknown, RegExp][] =>
        ["lead", "members"].map((name) => [
          [{ name, fields: ["value", word] }],
          new RegExp(
            `^${word} is not a field an include gives: value, unit, flag, date, or a term's name such as onsetDate`,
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

describe("a page sorted by date or by name keeps the order of its sort key then its iri, with entries that have no date and entries that share one, across pages and in both orders", () => {
  let store: PodStore;
  before(async () => {
    store = await labsStore(10);
    store.db.exec(
      `UPDATE entry SET date_key = NULL WHERE iri IN (SELECT iri FROM entry ORDER BY iri LIMIT 3);
       UPDATE entry SET date_key = '2025-05-05' WHERE iri IN (SELECT iri FROM entry WHERE date_key IS NOT NULL ORDER BY iri LIMIT 4);
       UPDATE entry SET date_key = '2024-04-04' WHERE iri IN (SELECT iri FROM entry WHERE date_key = '2025-01-01' ORDER BY iri LIMIT 2);`,
    );
  });

  it("lists the same ids as a sort by (key, iri) in either order, pages of two joined", () => {
    const rows = store.db
      .prepare(
        "SELECT iri, name, date_key FROM entry WHERE kind = 'cascade:LaboratoryTestResult'",
      )
      .all();
    assert.equal(rows.length, 10);
    const key = (row: Loose, sort: string) =>
      String((sort === "date" ? row["date_key"] : row["name"]) ?? "");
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
            const by =
              key(a, sort) < key(b, sort)
                ? -1
                : key(a, sort) > key(b, sort)
                  ? 1
                  : 0;
            const then = String(a["iri"]) < String(b["iri"]) ? -1 : 1;
            return (by === 0 ? then : by) * (order === "asc" ? 1 : -1);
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

  it("reads the second page from the index, with no sort of its own", () => {
    const calls = new EntryCalls(store.db);
    const first = calls.entries({ kind: "lab-result", sort: "date", limit: 2 });
    assert.ok(first.next);
    const { ran } = statementsRead(store, (db) =>
      new EntryCalls(db).entries({
        kind: "lab-result",
        sort: "date",
        limit: 2,
        cursor: first.next,
      }),
    );
    const page = ran.find(({ sql }) => /FROM entry\s+WHERE kind/.test(sql));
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
