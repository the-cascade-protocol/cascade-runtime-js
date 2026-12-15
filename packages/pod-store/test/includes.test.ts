import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { Facts, long, type PodStore } from "../src/index.js";
import { EntryCalls, type Include } from "../src/node.js";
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
