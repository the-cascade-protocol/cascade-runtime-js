import { type PodStore, Facts, Reads } from "../src/index.js";
import { EntryCalls } from "../src/node.js";
import { labsStore } from "./lab-results.js";
import { medicationsStore } from "./medications-store.js";
import { notedStore } from "./noted-store.js";
import { ShortReferences } from "../src/short-references.js";

/**
 * `node dist/test/time-reads.js`, a tool, not a test: the reads a screen makes on stores of about 2,200 entries, each
 * timed as the fastest of five runs after two that warm the statements and the compiler (a loaded machine only slows
 * a run, so the fastest is kept), with the size the read was last held to, and two ratios, each measured in one run so
 * that a loaded runner slows both sides. It fails on nothing: the store timing job in .github/workflows/perf.yml writes
 * the table to its summary, and the statement counts that guard these reads are in the unit tests
 * (read-budgets.test.ts, report-includes.test.ts, facts.test.ts).
 */
const fastest = (read: () => unknown): number => {
  read();
  read();
  const times: number[] = [];
  for (let run = 0; run < 5; run++) {
    const started = performance.now();
    read();
    times.push(performance.now() - started);
  }
  return Math.min(...times);
};

const rows: string[] = [];
const report = (name: string, took: number, held?: string): void => {
  rows.push(
    `${took.toFixed(1).padStart(8)} ms  ${name}${held === undefined ? "" : `  (held to ${held})`}`,
  );
};

const worked = async (store: Promise<PodStore>): Promise<PodStore> => {
  const made = await store;
  new ShortReferences(made.db).workOut(0);
  return made;
};

const labs = await worked(labsStore(2000));
const ranged = await worked(labsStore(2000, { ranges: true }));
const sharing = await medicationsStore(75, { sharing: true });
const medications = await medicationsStore(200);
const noted = await notedStore();
const reported = await worked(labsStore(2000, { reports: 197 }));

const LABS = ["value", "unit", "flag"];
const RANGE = ["rangeLow", "rangeLowUnit", "rangeHigh", "rangeHighUnit"];
const WITH_MEMBERS = (limit: number) => ({
  kind: "lab-result",
  fields: LABS,
  include: [
    { name: "members" as const, fields: [...LABS, "date"] },
    "from" as const,
  ],
  limit,
});

report(
  "a page of 50 medication entries with every include",
  fastest(() =>
    new EntryCalls(medications.db).entries({
      kind: "medication",
      limit: 50,
      include: ["lead", "members", "history", "from"],
    }),
  ),
  "20 ms",
);
const labCalls = new EntryCalls(labs.db);
report(
  "500 lab result entries with value, unit and flag",
  fastest(() =>
    labCalls.entries({ kind: "lab-result", fields: LABS, limit: 500 }),
  ),
  "40 ms",
);
report(
  "500 lab result entries with value, unit, flag and reference range",
  fastest(() =>
    new EntryCalls(ranged.db).entries({
      kind: "lab-result",
      fields: [...LABS, ...RANGE],
      limit: 500,
    }),
  ),
  "150 ms",
);
const notes = new EntryCalls(noted.db);
const first = notes.notes({ limit: 50 });
let cursor = first.next;
for (let page = 0; page < 8 && cursor !== undefined; page++)
  cursor = notes.notes({ limit: 50, cursor }).next ?? cursor;
report(
  "a page of notes on 2,300 entries with 1,000 noted, first page",
  fastest(() => notes.notes({ limit: 50 })),
  "50 ms",
);
report(
  "a page of notes on 2,300 entries with 1,000 noted, deep page",
  fastest(() => notes.notes({ limit: 50, cursor })),
  "50 ms",
);
const reads = new Reads(sharing.db);
report(
  "review of 2,700 pairs of medications that share a code",
  fastest(() => reads.review()),
  "60 ms",
);
const asked = { status: "final", q: "test 1" };
report(
  "counts with filters on 2,000 lab results",
  fastest(() => labCalls.counts(asked)),
  "100 ms",
);
const records = Array.from({ length: 500 }, (_, n) => `urn:x:r${n}`);
const rangedCalls = new EntryCalls(ranged.db);
report(
  "the entries of 500 records",
  fastest(() => rangedCalls.entriesOf(records)),
  "100 ms",
);
report(
  "500 lab result entries with members and from, their value, unit, flag and date",
  fastest(() => labCalls.entries(WITH_MEMBERS(500))),
  "150 ms",
);
report(
  "a page of 50 lab result entries with members and from, their value, unit, flag and date",
  fastest(() => labCalls.entries(WITH_MEMBERS(50))),
  "40 ms",
);
const reportedCalls = new EntryCalls(reported.db);
for (const [kind, include] of [
  ["lab-result", "report"],
  ["report", "results"],
] as const)
  report(
    `a page of 50 ${kind} entries with ${include}`,
    fastest(() =>
      reportedCalls.entries({ kind, limit: 50, include: [include] }),
    ),
    "40 ms",
  );

// Ratios.
const every = (fields: string[]) => () => {
  let cursor: string | undefined;
  do {
    const page = labCalls.entries({
      kind: "lab-result",
      fields,
      limit: 500,
      cursor,
    });
    cursor = page.next;
  } while (cursor !== undefined);
};
// Scanning the pod for each field cost ninety times an own field.
const own = fastest(every(["date"]));
const term = fastest(every(["testName"]));
const three = fastest(every(LABS));
rows.push(
  `${own.toFixed(1).padStart(8)} ms  2,000 lab result entries with an own field`,
  `${term.toFixed(1).padStart(8)} ms  ... with a term: ${(term / own).toFixed(1)} times it  (held to 5 times)`,
  `${three.toFixed(1).padStart(8)} ms  ... with value, unit and flag: ${(three / own).toFixed(1)} times it  (held to 30 times)`,
);
// Four times the results cost about four times as much; a quadratic read costs sixteen times.
const small = new Facts((await labsStore(500)).db);
const big = new Facts(labs.db);
const best = { small: Infinity, large: Infinity };
for (let run = 0; run < 3; run++) {
  let started = performance.now();
  small.labResults();
  best.small = Math.min(best.small, performance.now() - started);
  started = performance.now();
  big.labResults();
  best.large = Math.min(best.large, performance.now() - started);
}
rows.push(
  `${best.large.toFixed(1).padStart(8)} ms  the lab results of 2,000 results: ${(best.large / best.small).toFixed(1)} times the 500's ${best.small.toFixed(1)} ms  (held to 12 times)`,
);

console.log(
  "```\nstore reads, the fastest of five runs\n" + rows.join("\n") + "\n```",
);
