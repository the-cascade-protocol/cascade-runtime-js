import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Pod } from "cascade-runtime";
import { probing, type Seen } from "@cascade-runtime/runtime/probe";
import { type DatasetId, DATASETS, loadDataset, pullOf } from "./perf-data.js";
import { openedAt } from "./perf-job.js";
import { subjectSession, written } from "./writing.js";

/**
 * `node --import ./dist/test/offline.js dist/test/time-app-import.js <synthea-10y|synthea-lifetime>`, a tool, not a
 * test: a record imported into an empty folder pod as an app imports it, timed in its two calls, `session.import` (filing, its audit record,
 * profile claims) and `pod.match` (the matcher on the import). Run once plain, for the times an app sees, and once
 * probed into a second empty pod, for the spans that took the most time in each call.
 */
const [, , size] = process.argv;
if (!(size !== undefined && size in DATASETS))
  throw new Error(`name one of ${Object.keys(DATASETS).join(", ")}`);
const data = await loadDataset(size as DatasetId);
const pull = pullOf(data, data.bundle);

const ms = (since: number) => performance.now() - since;

async function inEmptyPod<T>(run: (pod: Pod) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "time-app-import-"));
  const pod: Pod = await openedAt(join(folder, "pod"), false);
  try {
    return await run(pod);
  } finally {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  }
}

/** The two calls an app makes, each timed. */
async function imported(
  pod: Pod,
): Promise<{ filed: number; matched: number; files: number }> {
  const session = await subjectSession(pod);
  let since = performance.now();
  const filed = written(
    await session.import(pull, {
      claimProfiles: (named) => named,
      match: false,
    }),
  );
  const filedMs = ms(since);
  since = performance.now();
  if (filed.activity !== undefined) await pod.match(filed.activity);
  return { filed: filedMs, matched: ms(since), files: filed.wrote.length };
}

function top(seen: Seen, count: number): string {
  return [...seen.spans]
    .sort(([, a], [, b]) => b.wallMs - a.wallMs)
    .slice(0, count)
    .map(
      ([name, { calls, wallMs }]) =>
        `    ${name}: ${wallMs.toFixed(0)} ms (${String(calls)} calls)`,
    )
    .join("\n");
}

const plain = await inEmptyPod(imported);
console.log(
  `${size}: ${String((data.bundle as { entry: unknown[] }).entry.length)} resources, ${String(plain.files)} files; session.import ${plain.filed.toFixed(0)} ms, pod.match ${plain.matched.toFixed(0)} ms, total ${(plain.filed + plain.matched).toFixed(0)} ms`,
);

await inEmptyPod(async (pod) => {
  const session = await subjectSession(pod);
  let since = performance.now();
  const filed = await probing(() =>
    session.import(pull, { claimProfiles: (named) => named, match: false }),
  );
  console.log(`  probed session.import: ${ms(since).toFixed(0)} ms`);
  console.log(top(filed.seen, 15));
  const activity = written(filed.result).activity;
  if (activity === undefined) return;
  since = performance.now();
  const matched = await probing(() => pod.match(activity));
  console.log(`  probed pod.match: ${ms(since).toFixed(0)} ms`);
  console.log(top(matched.seen, 15));
});
