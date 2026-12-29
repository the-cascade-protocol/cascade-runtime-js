import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { priyasPod } from "./priyas-pod.js";

// Priya's kit (the vocabulary's conformance/priya-natarajan) imported into a pod with no build, its files taken into
// the store as each import writes them. Kestrel Harbor sends her aspirin allergy as FHIR through Apple Health (E2,
// KHF-ALG-ASPIRIN) and as a C-CDA (E3, KHC-ALG-ASPIRIN), each saying it is active. No matcher runs here, so the two
// stay two entries until a Same joins them (P1).

describe("allergies imported into the store, read by the entry calls", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  it("lists each source's aspirin allergy as an entry of its own, named by its allergen", () => {
    const { items: entries } = priya.index.calls.entries({
      kind: "allergy",
      fields: ["kind", "sources"],
    });
    assert.deepEqual(
      entries.map(({ kind, name, sources }) => ({ kind, name, sources })),
      [
        { kind: "allergy", name: "Aspirin", sources: 1 },
        { kind: "allergy", name: "Aspirin", sources: 1 },
      ],
    );
  });

  it("gives an entry the status its member states, and filters by it", () => {
    const { items: entries } = priya.index.calls.entries({ kind: "allergy" });
    assert.deepEqual(
      entries.map(({ status }) => status),
      ["active", "active"],
    );
    assert.equal(
      priya.index.calls.entries({ kind: "allergy", status: "active" }).items
        .length,
      2,
    );
    assert.equal(
      priya.index.calls.entries({ kind: "allergy", status: "inactive" }).items
        .length,
      0,
    );
  });

  it("pages by cursor: a page of one, then the other, then none after", () => {
    const first = priya.index.calls.entries({ kind: "allergy", limit: 1 });
    assert.equal(first.items.length, 1);
    assert.ok(first.next);
    const second = priya.index.calls.entries({
      kind: "allergy",
      limit: 1,
      cursor: first.next,
    });
    assert.equal(second.items.length, 1);
    assert.equal(second.next, undefined);
    assert.notEqual(second.items[0]?.ref, first.items[0]?.ref);
  });

  it("shows one entry with its record, its current version and the document it was read from", () => {
    const [listed] = priya.index.calls.entries({
      kind: "allergy",
      fields: ["id"],
    }).items;
    const shown = priya.index.calls.entry(listed?.id ?? "");
    assert.equal(shown?.members.length, 1);
    const [member] = shown?.members ?? [];
    assert.equal(member?.lead, true);
    assert.equal(member?.name, "Aspirin");
    assert.equal(member?.status, "active");
    assert.ok(member?.version);
    assert.equal(member?.documents.length, 1);
  });

  it("a download again whose entries say the same revises no allergy (P7)", async () => {
    const before = priya.index.calls.entries({ kind: "allergy" });
    const done = await priya.imported(
      "kestrel-harbor-health-summary-2.xml",
      "2025-04-20T08:15:04Z",
    );
    const records = priya.index.store.db
      .prepare(
        `SELECT revision.iri FROM revision JOIN record ON record.iri = revision.record
         WHERE record.kind = 'cascade:AllergyOrIntolerance'
           AND revision.file IN (SELECT id FROM file WHERE path IN (SELECT value FROM json_each(?)))`,
      )
      .all(JSON.stringify(done.wrote));
    assert.equal(records.length, 0);
    assert.deepEqual(priya.index.calls.entries({ kind: "allergy" }), before);
  });

  it("a download with the reaction's severity changed makes the new version the record's current one (P8)", async () => {
    await priya.imported(
      "kestrel-harbor-health-summary-3.xml",
      "2025-05-05T17:45:04Z",
    );
    const severities = priya.index.store.db
      .prepare(
        `SELECT severity.object AS severity, current.version IS NOT NULL AS current
         FROM other link
         JOIN other severity ON severity.subject = link.object AND severity.predicate = 'cascade:reactionSeverity'
         LEFT JOIN current ON current.version = link.subject
         WHERE link.predicate = 'cascade:reaction' ORDER BY severity.object`,
      )
      .all()
      .map((row) => [row["severity"], Number(row["current"])]);
    assert.deepEqual(severities, [
      ["mild", 0],
      ["moderate", 1],
    ]);
    const { items } = priya.index.calls.entries({
      kind: "allergy",
      fields: ["severity"],
    });
    assert.equal(items.length, 2);
    // The aspirin entry of the C-CDA download shows its current version's reaction severity, the other none.
    assert.deepEqual(items.map(({ severity }) => severity).sort(), [
      "moderate",
      undefined,
    ]);
  });
  it("shows every value of its member's current version, with the record and version that state it (C6)", () => {
    const [listed] = priya.index.calls.entries({
      kind: "allergy",
      fields: ["id"],
    }).items;
    const entry = priya.index.calls.entry(listed!.id!)!;
    const [member] = entry.members;
    assert.ok(entry.fields.length > 0);
    for (const fact of entry.fields) {
      assert.equal(fact.entry, entry.id);
      assert.equal(fact.record, member!.record);
      assert.equal(fact.version, member!.version);
      assert.equal(fact.lead, true);
    }
    assert.ok(
      entry.fields.some(
        ({ value, part }) => value === entry.name && part === undefined,
      ),
      "the name the list shows is a value the lead's version states",
    );
    assert.deepEqual(priya.index.calls.facts(entry.id), entry.fields);
    assert.deepEqual(priya.index.calls.facts("urn:cascade:entry:none"), []);
  });
});
