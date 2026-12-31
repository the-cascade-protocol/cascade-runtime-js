import "./offline.js";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { type FilesWritten, filesWritten } from "./store-files.js";
import { type Shape, SHAPES } from "./store-shapes.js";
import { type Counted, type Measured, workOf } from "./store-work.js";
import {
  COUNTS,
  FILES,
  LARGE,
  PLANS,
  readStatistics,
  STATISTICS,
  statisticsDigest,
} from "./store-work-kept.js";
import {
  compare,
  type Moved,
  readTable,
  type Row,
  rowKey,
  type Table,
  tableOf,
  writeTable,
} from "./store-work-table.js";

/**
 * The work the store does, counted and held to main's. `npm run store-work -- <what>`:
 *
 * - `check` counts it and fails, naming the statement, when one costs more than twice what `store-work/counts.tsv` says it
 *   costs on main, or less than half, for then the file is out of date. It stops as failed after two minutes.
 * - `record` counts it and writes the files. A rise is written only with `--reason "<why it is wanted>"`, kept beside it.
 * - `statistics` takes a large pod's statistics of each shape again (about five minutes), then run `record`.
 */
const LIMIT_MS = 120_000;
const SIZES = [300, 600];
const shapes = Object.keys(SHAPES) as Shape[];
const pods = shapes.flatMap((shape) => SIZES.map((n) => `${shape} ${n}`));

const { positionals, values } = parseArgs({
  allowPositionals: true,
  // `--at` names the file the counting process says where it is in, for the one that stops it.
  options: { reason: { type: "string" }, at: { type: "string" } },
});
const [what] = positionals;

const number = (n: number) => n.toLocaleString("en-US");

/** A plan's steps, by statement and shape, as Node's build makes them on the image of a pod's store. */
type Plans = Map<string, string>;
const planKey = (statement: string, shape: string) => `${statement}\t${shape}`;

function plansOf(shape: Shape, { image, statements }: Counted): Plans {
  const folder = mkdtempSync(join(tmpdir(), "store-plans-"));
  try {
    const path = join(folder, "store.db");
    writeFileSync(path, image);
    const db = openDatabase(path);
    const plans: Plans = new Map();
    for (const [name, sql] of statements) {
      if (!/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(sql)) continue;
      try {
        const steps = db
          .prepare(`EXPLAIN QUERY PLAN ${sql.replace(/\?\d*/g, "'x'")}`)
          .all()
          .map((row) => String(row["detail"]));
        if (steps.length > 0)
          plans.set(planKey(name, shape), steps.join(" | "));
      } catch {
        // A statement on a table of the session that ran it, which the image does not hold.
      }
    }
    db.close();
    return plans;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The plans as they are kept: a line for each plan of a statement, with the shapes it is made on. */
function writePlans(plans: Plans): string {
  const lines = new Map<string, string[]>();
  for (const [key, plan] of plans) {
    const [statement, shape] = key.split("\t") as [string, string];
    const line = `${statement}\t${plan}`;
    lines.set(line, [...(lines.get(line) ?? []), shape]);
  }
  return `statement\tplan\tshapes\n${[...lines]
    .map(([line, on]) => `${line}\t${on.join(", ")}`)
    .sort()
    .join("\n")}\n`;
}

function readPlans(text: string): Plans {
  const plans: Plans = new Map();
  for (const line of text.trimEnd().split(/\r?\n/).slice(1)) {
    const [statement, plan, on] = line.split("\t") as [string, string, string];
    for (const shape of on.split(", "))
      plans.set(planKey(statement, shape), plan);
  }
  return plans;
}

interface Run {
  readonly table: Table;
  readonly plans: Plans;
  readonly files: FilesWritten;
  readonly statements: ReadonlyMap<string, string>;
}

/** Counts every pod, and the plans of the statements it keeps a count of; those of `kept`, main's table, however small they are now. */
async function counted(kept: Table | undefined): Promise<Run> {
  const { digest, shapes: told } = readStatistics();
  if (digest !== (await statisticsDigest()))
    throw new Error(
      "the schema, measure.ts or a shape changed since the statistics were taken: npm run store-work -- statistics",
    );
  const rows = new Map<string, Omit<Row, "why"> & { counts: number[] }>();
  const statements = new Map<string, string>();
  const plans: Plans = new Map();
  let column = 0;
  for (const shape of shapes)
    for (const size of SIZES) {
      const since = performance.now();
      const one = await workOf(shape, size, told[shape], (step) => {
        if (values.at !== undefined)
          writeFileSync(values.at, `${step}, on ${shape} ${size} records`);
      });
      for (const [step, of] of one.work)
        for (const [statement, steps] of of) {
          const key = rowKey(step, statement);
          let row = rows.get(key);
          if (row === undefined)
            rows.set(
              key,
              (row = { step, statement, counts: pods.map(() => 0) }),
            );
          row.counts[column] = steps;
        }
      for (const [name, sql] of one.statements) statements.set(name, sql);
      if (size === SIZES.at(-1))
        for (const [key, plan] of plansOf(shape, one)) plans.set(key, plan);
      console.log(
        `${shape}, ${size} records: ${((performance.now() - since) / 1000).toFixed(1)} s`,
      );
      column++;
    }
  const table = tableOf(pods, rows.values(), kept);
  const costly = new Set([...table.rows.values()].map((row) => row.statement));
  return {
    table,
    plans: new Map(
      [...plans].filter(([key]) => costly.has(key.split("\t")[0]!)),
    ),
    files: await filesWritten(),
    statements,
  };
}

const read = <T>(path: string, parse: (text: string) => T): T | undefined => {
  try {
    return parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

/** The acts whose files left main's count by more than a quarter, each way. */
function filesMoved(main: FilesWritten, now: FilesWritten) {
  const acts = Object.keys(now) as (keyof FilesWritten)[];
  const line = (act: keyof FilesWritten) =>
    `${act} of an encrypted pod: ${number(main[act])} files written on main, ${number(now[act])} now`;
  return {
    rises: acts.filter((act) => now[act] > main[act] * 1.25).map(line),
    falls: acts.filter((act) => now[act] * 1.25 < main[act]).map(line),
  };
}

function told(moved: Moved, run: Run, main: Plans | undefined): string {
  const { step, statement, pod, fresh } = moved;
  const shape = pod.slice(0, pod.lastIndexOf(" "));
  const key = planKey(statement, shape);
  const sql = (run.statements.get(statement) ?? statement).replace(/\s+/g, " ");
  const was = main?.get(key);
  const is = run.plans.get(key);
  return [
    `${step}, on ${pod} records: ${number(moved.main)} steps on main, ${number(moved.now)} now${fresh ? " (statements whose text is not on main, held to those they replace)" : ""}`,
    `  ${sql.slice(0, 900)}`,
    ...(is === undefined ? [] : [`  Node's plan: ${is}`]),
    ...(was === undefined || was === is ? [] : [`  on main:     ${was}`]),
  ].join("\n");
}

async function main(): Promise<number> {
  const before = read(COUNTS, readTable);
  const plansBefore = read(PLANS, readPlans);
  const filesBefore = read(FILES, (text) => JSON.parse(text) as FilesWritten);
  if (what === "check" && (!before || !filesBefore))
    throw new Error("main's counts are not kept: npm run store-work -- record");
  const run = await counted(before);
  const work =
    before === undefined
      ? { rises: [], falls: [] }
      : compare(before, run.table);
  const files =
    filesBefore === undefined
      ? { rises: [], falls: [] }
      : filesMoved(filesBefore, run.files);
  const lines = (moved: readonly Moved[]) =>
    moved.map((each) => told(each, run, plansBefore));
  const rises = [...lines(work.rises), ...files.rises];
  const falls = [...lines(work.falls), ...files.falls];
  const out: string[] = [];
  if (rises.length > 0)
    out.push(`${rises.length} do much more work than on main:`, ...rises);
  if (falls.length > 0)
    out.push(
      `${falls.length} do much less work than main's files say, which would hide a later rise:`,
      ...falls,
    );
  const planned = [...run.plans].filter(([key, plan]) => {
    const was = plansBefore?.get(key);
    return was !== undefined && was !== plan;
  });
  if (planned.length > 0)
    out.push(
      `${planned.length} plans of Node's build changed (told, not failed):`,
      ...planned
        .slice(0, 40)
        .map(
          ([key, plan]) =>
            `${key.replace("\t", ", on ")}\n  now:     ${plan}\n  on main: ${plansBefore?.get(key)}`,
        ),
    );
  if (what === "record") {
    console.log(out.join("\n"));
    if (rises.length > 0 && values.reason === undefined) {
      console.log('Nothing written: a rise needs --reason "<why>".');
      return 1;
    }
    const why = new Map(
      work.rises.map(({ step, statement }) => [
        rowKey(step, statement),
        values.reason!.replace(/\s+/g, " "),
      ]),
    );
    const { table } = run;
    writeFileSync(
      COUNTS,
      writeTable({
        ...table,
        rows: new Map(
          [...table.rows].map(([key, row]) => [
            key,
            { ...row, why: why.get(key) ?? row.why },
          ]),
        ),
      }),
    );
    writeFileSync(PLANS, writePlans(run.plans));
    writeFileSync(FILES, `${JSON.stringify(run.files, null, 2)}\n`);
    return 0;
  }
  const failed = rises.length + falls.length > 0;
  out.push(
    failed
      ? 'If this is wanted: npm run store-work -- record --reason "<why>", and commit packages/cascade-runtime/test/store-work.'
      : `No statement of ${run.table.rows.size} does much more work than on main.`,
  );
  console.log(out.join("\n"));
  const summary = process.env["GITHUB_STEP_SUMMARY"];
  if (summary !== undefined)
    appendFileSync(summary, `\`\`\`\n${out.join("\n")}\n\`\`\`\n`);
  return failed ? 1 : 0;
}

async function statistics(): Promise<void> {
  const taken: Partial<Record<Shape, Measured>> = {};
  for (const shape of shapes) {
    const since = performance.now();
    taken[shape] = (await workOf(shape, LARGE)).measured;
    console.log(
      `${shape}: ${((performance.now() - since) / 1000).toFixed(0)} s`,
    );
  }
  writeFileSync(
    STATISTICS,
    `${JSON.stringify({ digest: await statisticsDigest(), shapes: taken }, null, 2)}\n`,
  );
}

if (what === "statistics") await statistics();
else if (what === "record" || (what === "check" && values.at !== undefined))
  process.exitCode = await main();
else if (what === "check") {
  // In a process of its own, which is stopped however busy it is.
  const folder = mkdtempSync(join(tmpdir(), "store-work-at-"));
  const at = join(folder, "at");
  const { error, status } = spawnSync(
    process.execPath,
    [...process.execArgv, fileURLToPath(import.meta.url), "check", "--at", at],
    { stdio: "inherit", timeout: LIMIT_MS, killSignal: "SIGKILL" },
  );
  if (error !== undefined)
    console.log(
      `Stopped after ${LIMIT_MS / 1000} s, where a run takes about one minute (${error.message}). It was in: ${read(at, String) ?? "the first pod"}.`,
    );
  rmSync(folder, { recursive: true, force: true });
  process.exitCode = error === undefined ? (status ?? 1) : 1;
} else throw new Error("say check, record or statistics");
