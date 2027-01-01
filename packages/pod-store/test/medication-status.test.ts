import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { medicationClass, medicationStatus } from "../src/medication-status.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";

// Rules L1 and L2 (the vocabulary's runtime/lifecycle.feature) on the entries Ben makes in their backgrounds, each
// medication named by the status it carries. The entry file holds versions; each is given the revision the pod writes
// for an entry, so the store has a current version to read. The classes are the examples' expected rows.

/** The status `entries` gives each medication of the kind in Ben's entry file, by its name. */
async function statuses(
  file: string,
  kind: string,
): Promise<Record<string, string | null>> {
  let turtle = await readText(
    vocabulary.files,
    `runtime/scripted-input/ben/entries/${file}`,
  );
  for (const [, record] of turtle.matchAll(/^<(urn:cascade:output-\d+)> a /gm))
    turtle += `<${record}-revision> a <https://ns.cascadeprotocol.org/cascade#Revision> ; <https://ns.cascadeprotocol.org/cascade#revisionOf> <${record}> ; <https://ns.cascadeprotocol.org/cascade#version> <${record}-version> .\n`;
  // The patient the entries name is Ben, the pod's subject.
  for (const [, patient] of new Set(turtle.matchAll(/#patient> <([^>]+)>/g)))
    turtle += `<${patient}> a <https://ns.cascadeprotocol.org/cascade#Subject> .
`;
  const store = newPodStore();
  store.load(file, await parsed(turtle, file));
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const { items: entries } = new EntryCalls(store.db).entries({
    kind,
    limit: 100,
  });
  return Object.fromEntries(
    entries.map(({ name, status }) => [name ?? "", status ?? null]),
  );
}

test("a medication's status is classed by the first step of L1 that holds", async () => {
  const found = await statuses("medication-statuses.ttl", "medication");
  assert.deepEqual(
    {
      "status: ON-HOLD": found["status: ON-HOLD"],
      "status: d/c": found["status: d/c"],
      "status: none": found["status: none"],
      "status: blank": found["status: blank"],
      "status: completed": found["status: completed"],
      "status: draft": found["status: draft"],
      "status: discontinued": found["status: discontinued"],
      "status: aborted": found["status: aborted"],
      "status: nullified": found["status: nullified"],
      "status: suspended": found["status: suspended"],
      "status: no longer taking": found["status: no longer taking"],
      "status: NotActive": found["status: NotActive"],
      "status: currently taking": found["status: currently taking"],
      "status: see pharmacy": found["status: see pharmacy"],
      "status: new": found["status: new"],
      "status: cancelled": found["status: cancelled"],
      "status: never started": found["status: never started"],
      "request: completed": found["request: completed"],
      "request: active": found["request: active"],
      "do not take: active": found["do not take: active"],
      "do not take, INT mood: active": found["do not take, INT mood: active"],
      "do not take: stopped": found["do not take: stopped"],
      "proposal: active": found["proposal: active"],
    },
    {
      "status: ON-HOLD": "paused",
      "status: d/c": "stopped",
      "status: none": "unknown",
      "status: blank": "unknown",
      "status: completed": "stopped",
      "status: draft": "unknown",
      "status: discontinued": "stopped",
      "status: aborted": "stopped",
      "status: nullified": "entered-in-error",
      "status: suspended": "paused",
      "status: no longer taking": "stopped",
      "status: NotActive": "stopped",
      "status: currently taking": "active",
      "status: see pharmacy": "unknown",
      "status: new": "unknown",
      "status: cancelled": "not-taken",
      "status: never started": "not-taken",
      "request: completed": "unknown",
      "request: active": "active",
      "do not take: active": "do-not-take",
      "do not take, INT mood: active": "do-not-take",
      "do not take: stopped": "unknown",
      "proposal: active": "unknown",
    },
  );
});

test("a request's completed or expired never says the medicine stopped, and a statement's does", () => {
  assert.deepEqual(
    ["completed", "expired", "Rx expired"].flatMap((status) => [
      medicationStatus(status, "request"),
      medicationStatus(status, "statement"),
    ]),
    ["unknown", "stopped", "unknown", "stopped", "unknown", "stopped"],
  );
});

test('a "do not take" stands unless its status says that it does not, and no status of it says that taking ended', () => {
  const classed = (intent: string | null, statuses: (string | null)[]) =>
    statuses.map((status) =>
      medicationClass(
        (property) =>
          ({
            "cascade:workflowStatus": status,
            "cascade:medicationRequestIntent": intent,
            "cascade:prescribedOrReported": "prescribed",
            "cascade:doNotPerform": "true",
          })[property],
      ),
    );
  const open = ["active", "unknown", "see pharmacy", null];
  const not = "do-not-take";
  assert.deepEqual(classed("order", open), [not, not, not, not]);
  assert.deepEqual(classed("order", ["on-hold", "draft", "completed"]), [
    "unknown",
    "unknown",
    "unknown",
  ]);
  // The source withdrew its request: it does not say that taking ended, or that the medicine was not taken.
  assert.deepEqual(classed("order", ["stopped", "cancelled"]), [
    "unknown",
    "unknown",
  ]);
  assert.deepEqual(classed("order", ["entered-in-error"]), [
    "entered-in-error",
  ]);
  // C-CDA states no intent, and its completed may say only that the prescription was written.
  assert.deepEqual(classed(null, [...open, "completed"]), [
    not,
    not,
    not,
    not,
    not,
  ]);
  assert.deepEqual(classed(null, ["suspended", "aborted", "nullified"]), [
    "unknown",
    "unknown",
    "entered-in-error",
  ]);
});

test("a dispense's status is classed by L2, never by L1", async () => {
  const found = await statuses("medication-dispense-statuses.ttl", "dispense");
  assert.deepEqual(
    {
      "dispense: completed": found["dispense: completed"],
      "dispense: In Progress": found["dispense: In Progress"],
      "dispense: stopped": found["dispense: stopped"],
      "dispense: none": found["dispense: none"],
      "dispense: picked up": found["dispense: picked up"],
    },
    {
      "dispense: completed": "completed",
      "dispense: In Progress": "in-progress",
      "dispense: stopped": "not-completed",
      "dispense: none": "unknown",
      "dispense: picked up": "unknown",
    },
  );
});
