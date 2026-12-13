import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityRow } from "../src/reads.js";
import { fixtureStore, reads } from "./derived.js";

// GET /activity over the vocabulary's fixtures for queries/reads/activity.rq: each case gives, from the rule its
// fixture shows, what the call lists. reads-sparql.test.ts holds the rows equal to the read's; these hold what the
// SPARQL does not say: the order, and a page at a time. An act or an agent is named with `urn:x:` left off.

const bare = (value: string | null): string | null =>
  value === null
    ? null
    : value
        .replace(/^urn:x:/, "")
        .replace(/^https:\/\/ns\.cascadeprotocol\.org\/cascade#/, "cascade:");

async function activity(fixture: string): Promise<ActivityRow[]> {
  return [...reads(await fixtureStore(fixture)).activity({ limit: 100 }).items];
}

test("the acts are listed oldest first, a matcher run after the import it took at the same instant", async () => {
  const rows = await activity(
    "an-import-an-entry-a-judgment-and-the-matcher-run-the-import-caused",
  );
  assert.deepEqual(
    rows.map((row) => [bare(row.id), row.kind, bare(row.cause)]),
    [
      ["pull", "import", null],
      ["run", "matcher", "pull"],
      ["entered", "entry", null],
      ["same", "judgment", null],
      ["upload", "import", null],
    ],
  );
});

test("an import is said by the hospital its document names, one whose documents name no one by no one, and the patient's acts by the patient", async () => {
  const rows = await activity(
    "an-import-an-entry-a-judgment-and-the-matcher-run-the-import-caused",
  );
  assert.deepEqual(
    rows.map((row) => ({
      act: bare(row.id),
      said: row.saidBy.map((one) => one.name),
      wrote: row.writtenDownBy.map((one) => one.name),
      records: row.records,
    })),
    [
      { act: "pull", said: ["Larkspur Valley Health"], wrote: [], records: 2 },
      { act: "run", said: [null], wrote: [], records: 0 },
      {
        act: "entered",
        said: ["the patient"],
        wrote: ["the patient"],
        records: 1,
      },
      {
        act: "same",
        said: ["the patient"],
        wrote: ["the patient"],
        records: 2,
      },
      { act: "upload", said: [], wrote: ["Northgate Clinic"], records: 0 },
    ],
  );
});

test("an act a model proposed is marked and names the model, by its label and, when it states one, its version, and a retraction is said by whom it is associated with; an act two models are in that role of is one row, the model of least IRI, with the label and version of least text", async () => {
  const rows = await activity(
    "a-model-proposal-and-a-retraction-in-the-history",
  );
  assert.deepEqual(
    rows.map((row) => [
      bare(row.id),
      row.kind,
      row.proposedByModel,
      row.proposedBy && [
        bare(row.proposedBy.id),
        row.proposedBy.label,
        row.proposedBy.version,
      ],
      row.saidBy.map((one) => one.name).join(),
      row.writtenDownBy.map((one) => one.name).join(),
    ]),
    [
      [
        "proposed",
        "entry",
        true,
        ["assistant", "Family assistant", "2026-11"],
        "Alex Rivera",
        "Alex Rivera",
      ],
      [
        "erroneous",
        "judgment",
        true,
        ["assistant", "Family assistant", "2026-11"],
        "the patient",
        "Alex Rivera",
      ],
      ["withdrawn", "retraction", false, null, "Alex Rivera", "the patient"],
      [
        "proposedWithdrawal",
        "retraction",
        true,
        ["helper", "Drafting helper", null],
        "the patient",
        "",
      ],
      [
        "twoModels",
        "entry",
        true,
        ["alpha", "Alpha", "1"],
        "Alex Rivera",
        "Alex Rivera",
      ],
    ],
  );
});

test("the runtime's own acts each have their kind, and what has no time has no row", async () => {
  const rows = await activity("the-runtimes-own-acts-take-their-class-labels");
  assert.deepEqual(
    rows.map((row) => [bare(row.id), row.kind]),
    [
      ["recheck", "matcher"],
      ["connect", "connect"],
      ["otherWritersImport", "import"],
      ["sync", "sync"],
      ["afterSync", "matcher"],
      ["migration", "migration"],
      ["releaseRetraction", "retraction"],
      ["laterMigration", "migration"],
    ],
  );
});

test("a release's retraction is listed from the earliest migration it was informed by, said by the release by its name", async () => {
  const rows = await activity("the-runtimes-own-acts-take-their-class-labels");
  const retraction = rows.find((row) => bare(row.id) === "releaseRetraction");
  assert.deepEqual(
    retraction && [
      retraction.started,
      retraction.saidBy.map((agent) => [bare(agent.id), agent.name]),
      bare(retraction.cause),
      retraction.records,
    ],
    [
      "2026-03-04T06:00:00Z",
      [["ruleListVersion", "Matcher rules 0b"]],
      "migration",
      1,
    ],
  );
});

test("a release's retraction is listed at the migration that wrote it, not at an earlier one on its release", async () => {
  const rows = await activity(
    "a-release-retraction-is-listed-at-the-migration-that-wrote-it",
  );
  assert.deepEqual(
    rows
      .filter((row) => row.kind === "retraction")
      .map((row) => [bare(row.id), row.started, bare(row.cause)]),
    [
      ["firstRetraction", "2026-05-01T09:00:00Z", "firstMigration"],
      ["secondRetraction", "2026-05-06T10:00:00Z", "syncMigration"],
      ["thirdRetraction", "2026-05-07T09:00:00Z", "migrationA"],
    ],
  );
});

test("a page at a time, each page going on from the last", async () => {
  const pod = reads(
    await fixtureStore("the-runtimes-own-acts-take-their-class-labels"),
  );
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = pod.activity({
      limit: 4,
      ...(cursor === undefined ? {} : { cursor }),
    });
    seen.push(...page.items.map((row) => bare(row.id) ?? ""));
    cursor = page.next;
  } while (cursor !== undefined);
  assert.deepEqual(seen, [
    "recheck",
    "connect",
    "otherWritersImport",
    "sync",
    "afterSync",
    "migration",
    "releaseRetraction",
    "laterMigration",
  ]);
});
