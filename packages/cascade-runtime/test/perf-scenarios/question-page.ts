import { type Context } from "../perf-context.js";
import {
  maybeProbed,
  type Measured,
  type Job,
  measured,
  openedAt,
  samplesOf,
  type TraceNote,
} from "../perf-job.js";
import { entriesOf, readStore, type StoreRead } from "../perf-store.js";
import { clockRow, part, type Row, unique } from "../perf-rows.js";
import { FIRST_READ } from "./reopen-first-answer.js";

/** Each kind's first page of entries from the pod's store, and what waits on review. */
export const PAGES: readonly StoreRead[] = [
  ...[
    "lab-result",
    "medication",
    "condition",
    "allergy",
    "immunization",
    "procedure",
    "variant",
    "report",
    "note",
  ].map((kind) => entriesOf(kind)),
  ["imports", (store) => store.imports()],
  ["counts", (store) => store.counts()],
  ["review", (store) => store.review()],
  ["subjects", (store) => store.subjects()],
];
export const PAGE_SIZE = 20;

/** A pod that already holds the record is opened and one page of the answer to each question is fetched. */
export async function measureQuestionPage(job: Job): Promise<Measured> {
  const seconds: Record<string, number> = {};
  const notes: TraceNote[] = [];
  const opened = await openedAt(job.folder, job.encrypted);
  await readStore(opened, FIRST_READ);
  const rssBytes = process.memoryUsage.rss();
  const body = await maybeProbed(job, "question-page", notes, async () => {
    for (const read of PAGES) {
      const started = performance.now();
      await readStore(opened, read);
      seconds[`question:${read[0]}`] = (performance.now() - started) / 1000;
    }
  });
  await opened.close();
  return measured({
    seconds,
    parts: {},
    rssBytes,
    wrote: 0,
    seen: body.seen,
    notes,
  });
}

/** The sum of every question's seconds in one run. */
export const questionPageTotal = (each: Measured): number =>
  Object.entries(each.seconds).reduce((sum, [, value]) => sum + value, 0);

/** The headline rows of the question-page runs. */
export function questionPageRows(
  ctx: Context,
  name: string,
  runs: readonly Measured[],
): Row[] {
  const { how } = ctx;
  const from = (pick: (each: Measured) => number | undefined) =>
    samplesOf(runs, pick);
  const taken = new Set<string>();
  const rows: Row[] = [
    clockRow(
      `${name}/total`,
      "s",
      runs.map(questionPageTotal),
      `${PAGES.length} questions, a page of ${PAGE_SIZE} each, from pod.db; ${how}`,
    ),
    clockRow(
      `${name}/rss`,
      "By",
      runs.map((each) => each.rssBytes),
      `after a first read, before the pages; ${how}`,
    ),
    clockRow(
      `${name}/peak-rss`,
      "By",
      runs.map((each) => each.peakRssBytes),
      how,
    ),
  ];
  for (const [read] of PAGES)
    rows.push(
      clockRow(
        `${name}/${unique(taken, `question-${part(read)}`)}`,
        "s",
        from((each) => each.seconds[`question:${read}`]),
        `the store's ${read}; ${how}`,
      ),
    );
  return rows;
}
