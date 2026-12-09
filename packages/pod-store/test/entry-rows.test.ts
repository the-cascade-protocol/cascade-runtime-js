import assert from "node:assert/strict";
import { test } from "node:test";
import { type EntryRow, EntryRows } from "../src/node.js";
import { entryOf, fixtureStore } from "./derived.js";

// Each fact of an entry's row on the vocabulary's fixture made for it; the values are those its expected rows give.

/** The row of the entry each record of the fixture is in. */
async function rowOf(
  fixture: string,
): Promise<(record: string) => EntryRow | undefined> {
  const store = await fixtureStore(fixture);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return (record) => rows.row(entryOf(store, record) ?? "");
}

test("an allergy entry shows the highest criticality its members state", async () => {
  const row = await rowOf("highest-criticality");
  assert.equal(row("urn:x:high")?.criticality, "high");
});

test("the lead is the member at the latest source change time, and one the person entered over any pulled", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:older")?.lead, "urn:x:newer");
  assert.equal(row("urn:x:pulled")?.lead, "urn:x:entered");
});

test("an allergy entry takes its status only from a member read from a document", async () => {
  const row = await rowOf("status-from-the-latest-that-states-one");
  assert.equal(row("urn:x:allergyEntered")?.status, "active");
  assert.equal(row("urn:x:allergyEnteredAlone")?.status, null);
});

test("the lead is the member a person's Before does not place before another member's current revision", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:clocksFirst")?.lead, "urn:x:shownFirst");
});

test("a member whose act's clock a person discounted stands beside the one observed last, and the least IRI leads", async () => {
  const row = await rowOf("an-act-whose-clock-is-discounted");
  assert.equal(
    row("urn:x:migrainePulledByThemLater")?.lead,
    "urn:x:migraineNotedOnTheSkewedClock",
  );
});
