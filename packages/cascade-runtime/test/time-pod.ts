import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { probing } from "@cascade-runtime/runtime/probe";
import { openedAt } from "./perf-job.js";
import { type Shape, SHAPES } from "./store-shapes.js";
import { appsOrder } from "./store-work.js";

/**
 * `npm run time:pod -- <shape> <records> [--encrypted] [--probed]`, a tool, not a test: a folder pod taken through an app's order
 * of calls on the store Node keeps, each step timed once, and the most memory the process held. The steps and the shapes are those
 * the check of the store's work counts (store-work-run.ts): the import, the person's claim, the match, twenty records
 * more, all of them again with one changed, every read the store offers, and the reads again after a reopen. `--probed` also tells each step's longest spans, which slows it. The
 * first pod of a process also pays for compiling the code, so compare runs of one size only.
 */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    encrypted: { type: "boolean", default: false },
    probed: { type: "boolean", default: false },
  },
});
const [shape = "", records] = positionals;
const count = Number(records);
if (!(shape in SHAPES) || !Number.isInteger(count) || count < 1)
  throw new Error(
    `name a shape (${Object.keys(SHAPES).join(", ")}) and how many records`,
  );

const row = (name: string, ms: number) =>
  console.log(`${ms.toFixed(0).padStart(8)} ms  ${name}`);
/** The reads of each pass over them, told together: their sum, and the slowest. */
const passes = new Map<string, [name: string, ms: number][]>();

console.log(
  `${shape}, ${count} records, ${values.encrypted ? "encrypted" : "not encrypted"}`,
);
const folder = await mkdtemp(join(tmpdir(), "time-pod-"));
try {
  await appsOrder(
    async () => {
      const pod = await openedAt(join(folder, "pod"), values.encrypted);
      return { pod, reads: () => pod.store };
    },
    shape as Shape,
    count,
    async (step, work) => {
      const since = performance.now();
      const { result, seen } = values.probed
        ? await probing(async () => work())
        : { result: await work(), seen: undefined };
      const ms = performance.now() - since;
      const [, pass, name] = /^(read again|read) (.+)$/.exec(step) ?? [];
      if (pass !== undefined && name !== undefined)
        passes.set(pass, [...(passes.get(pass) ?? []), [name, ms]]);
      else row(step, ms);
      for (const [span, { calls, wallMs }] of [...(seen?.spans ?? [])]
        .filter(([, { wallMs }]) => wallMs >= Math.max(ms / 20, 5))
        .sort(([, a], [, b]) => b.wallMs - a.wallMs))
        console.log(
          `             ${wallMs.toFixed(0)} ms  ${span} (${calls} calls)`,
        );
      return result;
    },
  );
} finally {
  await rm(folder, { recursive: true, force: true });
}
for (const [pass, reads] of passes) {
  row(
    pass === "read" ? "every read" : "every read, after the reopen",
    reads.reduce((sum, [, ms]) => sum + ms, 0),
  );
  for (const [name, ms] of reads.sort(([, a], [, b]) => b - a).slice(0, 5))
    console.log(`             ${ms.toFixed(0)} ms  ${name}`);
}
console.log(
  `${(process.resourceUsage().maxRSS / 1024).toFixed(0).padStart(8)} MB  the most memory held`,
);
