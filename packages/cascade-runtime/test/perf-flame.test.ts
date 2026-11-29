import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  probing,
  recorded,
  type SpanEvent,
  timed,
  timedAside,
  timedSync,
} from "@cascade-runtime/runtime/probe";
import { explain } from "./perf-glossary.js";
import { keptCpu, probedRows, tabulated } from "./perf-report.js";
import { chromeTrace, selfTimes } from "./perf-trace.js";

const script = async <T>(name: string): Promise<T> =>
  (await import(
    pathToFileURL(
      fileURLToPath(new URL(`../../../../scripts/${name}`, import.meta.url)),
    ).href
  )) as T;

interface Runs {
  runsIn(data: string): { folder: string; id: string; event: string }[];
  pages(options: object): { id: string; kept: Set<string> }[];
  runsPage(runs: object[], options: object): string;
}
interface Compare {
  compare(before: object, after: object, options?: object): string;
  summary(file: object, options?: object): string;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const event = (
  name: string,
  start: number,
  end: number,
  parent = -1,
  track?: string,
): SpanEvent => ({ name, start, end, parent, ...(track && { track }) });

const scratch: string[] = [];
const folder = async (): Promise<string> => {
  const made = await mkdtemp(join(tmpdir(), "perf-flame-test-"));
  scratch.push(made);
  return made;
};

/**
 * The flame graphs of a build: a traced probe that gives every call with the call it ran inside, the trace file and the
 * own times drawn from those calls, the CPU profiles kept with their workers' beside them, and the pages that serve
 * them.
 */
describe("Flame graphs of a build · perf-trace.ts, perf-flame.mjs, perf-runs.mjs", () => {
  after(async () => {
    await Promise.all(
      scratch.map((each) => rm(each, { recursive: true, force: true })),
    );
  });

  describe("given spans that run at the same time, inside one that began first", () => {
    it("gives each call the span it was called inside of, not the last one begun, and a worker's step as the child of the span that waited for it", async () => {
      const { seen } = await probing(
        async () => {
          await timed("outer", async () => {
            await Promise.all([
              timed("a", async () => {
                await sleep(20);
                await timedAside("a.inner", () => sleep(10));
              }),
              timed("b", () => sleep(15)),
            ]);
            await timedAside("waits", async () => {
              await sleep(5);
              recorded("elsewhere", 3, 1, {
                track: "a worker",
                start: performance.now(),
              });
            });
            timedSync("sync", () => undefined);
          });
        },
        { trace: true },
      );
      const events = seen.events ?? [];
      const at = (name: string) => events.findIndex((e) => e.name === name);
      const parentOf = (name: string) =>
        events[(events[at(name)] as SpanEvent).parent]?.name;
      assert.equal(parentOf("outer"), undefined);
      assert.equal(parentOf("a"), "outer");
      assert.equal(parentOf("b"), "outer");
      assert.equal(parentOf("a.inner"), "a");
      assert.equal(parentOf("elsewhere"), "waits");
      assert.equal(parentOf("sync"), "outer");
      assert.equal(events[at("elsewhere")]?.track, "a worker");
      assert.ok(events.every((each) => each.end >= each.start));
    });
  });

  describe("given calls that overlap and calls inside calls", () => {
    // outer 0-100 holds a 10-30 and b 20-50, which overlap; c 60-70 is alone.
    const events = [
      event("outer", 0, 100),
      event("a", 10, 30, 0),
      event("b", 20, 50, 0),
      event("c", 60, 70, 0),
      event("c", 80, 90, 0),
    ];

    it("takes a span's own time as the time none of the calls inside it were running, once where its calls overlap", () => {
      const own = selfTimes(events);
      assert.equal(own.get("outer"), 100 - 40 - 10 - 10);
      assert.equal(own.get("a"), 20);
      assert.equal(own.get("b"), 30);
      assert.equal(own.get("c"), 20);
    });

    it("puts calls that nest on one track and a call that does not nest on a track beside it, each track properly nested", () => {
      const { file } = chromeTrace(events, { title: "t", says: () => "s" });
      const drawn = file.traceEvents.filter(
        (
          each,
        ): each is {
          ph: "X";
          tid: number;
          ts: number;
          dur: number;
          name: string;
        } => (each as { ph: string }).ph === "X",
      );
      assert.equal(drawn[0]?.name, "t");
      assert.ok(new Set(drawn.map(({ tid }) => tid)).size >= 2);
      // a (10-30) and b (20-50) overlap without nesting, so they are on two tracks.
      const track = (name: string) => drawn.find((e) => e.name === name)?.tid;
      assert.notEqual(track("a"), track("b"));
      assert.equal(track("outer"), track("a"));
      for (const tid of new Set(drawn.map((each) => each.tid))) {
        const open: number[] = [];
        for (const each of drawn.filter((e) => e.tid === tid)) {
          while (open.length > 0 && (open.at(-1) as number) <= each.ts)
            open.pop();
          assert.ok(
            open.length === 0 || each.ts + each.dur <= (open.at(-1) as number),
            `${each.name} does not nest on track ${tid}`,
          );
          open.push(each.ts + each.dur);
        }
      }
    });
  });

  describe("given a probed run with its calls", () => {
    it("writes a row of own time for each span, under the name its stage row has, and says what it is", async () => {
      const { seen } = await probing(
        async () => {
          await timed("question:pod/My lab results", async () => {
            await sleep(15);
            await timedAside("files.read.file", () => sleep(10));
          });
        },
        { trace: true },
      );
      const rows = probedRows("close-synthea-10y", tabulated(seen));
      const self = rows.find(
        ({ name }) =>
          name === "close-synthea-10y/self/question-pod-my-lab-results",
      );
      assert.ok(self !== undefined, rows.map(({ name }) => name).join());
      assert.ok(self.value >= 0.012 && self.value < 0.05, String(self.value));
      const stage = rows.find(
        ({ name }) =>
          name === "close-synthea-10y/stage/question-pod-my-lab-results",
      );
      assert.ok((stage?.value ?? 0) > self.value);
      assert.ok(explain(self.name) !== undefined);
      assert.match(explain(self.name) ?? "", /Own time/);
    });
  });

  describe("given the profiles node wrote for a process and its worker threads", () => {
    it("keeps the main thread's as <name>.cpuprofile and each worker's by the script it ran, numbered when one script ran twice", async () => {
      const from = await folder();
      const into = await folder();
      const profile = (url: string) =>
        JSON.stringify({
          nodes: [{ callFrame: { url: `file:///x/dist/${url}` } }],
        });
      await writeFile(
        join(from, "CPU.20261120.1.77.0.001.cpuprofile"),
        profile("test/perf-report.js"),
      );
      await writeFile(
        join(from, "CPU.20261120.2.77.2.002.cpuprofile"),
        profile("src/node/wasm-worker.js"),
      );
      await writeFile(
        join(from, "CPU.20261120.3.77.3.003.cpuprofile"),
        profile("src/node/wasm-worker.js"),
      );
      await writeFile(
        join(from, "CPU.20261120.4.77.10.004.cpuprofile"),
        profile("src/node/pod-database-worker.js"),
      );
      await writeFile(
        join(from, "CPU.20261120.5.77.11.005.cpuprofile"),
        profile("src/node/argon2-worker.js"),
      );
      const note = await keptCpu(from, into, "fresh-first-screen-synthea-10y");
      assert.equal(note.file, "fresh-first-screen-synthea-10y.cpuprofile");
      assert.deepEqual(
        note.workers.map(({ file }) => file),
        [
          "fresh-first-screen-synthea-10y.wasm-worker.cpuprofile",
          "fresh-first-screen-synthea-10y.wasm-worker-2.cpuprofile",
          "fresh-first-screen-synthea-10y.pod-database-worker.cpuprofile",
          "fresh-first-screen-synthea-10y.argon2-worker.cpuprofile",
        ],
      );
      assert.ok(existsSync(join(into, note.workers[2]?.file as string)));
    });
  });

  describe("given the perf-flame branch holding the builds' folders", () => {
    const put = async (
      data: string,
      day: string,
      id: string,
      event: string,
      datasets: string[],
      /** Files the branch no longer has, because their build fell outside the window it keeps. */
      pruned: string[] = [],
    ) => {
      const dir = join(data, "runtime", day, `${id}-${event}`);
      await mkdir(dir, { recursive: true });
      const builds = datasets.map((dataset) => ({
        name: `close-${dataset}`,
        scenario: "close",
        dataset,
        encrypted: false,
        trace: {
          file: `close-${dataset}.trace.json`,
          bytes: 10,
          calls: 1,
          drawn: 1,
          shortestMs: 0,
          merged: 0,
          mergedEvents: 0,
          top: [],
          bridgeQueries: [],
        },
        cpu: { file: `close-${dataset}.cpuprofile`, bytes: 10, workers: [] },
      }));
      await writeFile(join(dir, "flame.json"), JSON.stringify({ builds }));
      for (const dataset of datasets)
        for (const file of [
          `close-${dataset}.trace.json`,
          `close-${dataset}.cpuprofile`,
        ])
          if (!pruned.includes(file)) await writeFile(join(dir, file), "{}");
    };

    it("lists them newest first and serves the viewer, the newest builds' files, an index of them, and a link to it from the history page", async () => {
      const { runsIn, pages } = await script<Runs>("perf-runs.mjs");
      const data = await folder();
      const out = await folder();
      const viewer = await folder();
      await writeFile(join(viewer, "index.html"), "<html></html>");
      await writeFile(join(viewer, "perf-vertx-stacks-01.txt"), "a sample");
      await writeFile(join(viewer, "LICENSE-given"), "MIT");
      await mkdir(join(out, "detail"), { recursive: true });
      await writeFile(
        join(out, "detail", "index.html"),
        '<body><header id="header"></header></body>',
      );
      // The oldest build kept lost its CPU profile and the nightly run its large size's files to the window of the branch.
      await put(
        data,
        "2026/11/19",
        "100-aaaaaaa",
        "push",
        ["synthea-10y"],
        ["close-synthea-10y.cpuprofile"],
      );
      await put(data, "2026/11/20", "300-ccccccc", "push", ["synthea-10y"]);
      await put(
        data,
        "2026/11/20",
        "200-bbbbbbb",
        "schedule",
        ["synthea-10y", "synthea-lifetime"],
        [
          "close-synthea-lifetime.trace.json",
          "close-synthea-lifetime.cpuprofile",
        ],
      );
      assert.deepEqual(
        runsIn(data).map(({ id }) => id),
        ["300-ccccccc", "200-bbbbbbb", "100-aaaaaaa"],
      );
      const kept = pages({
        data,
        out,
        viewerFolder: viewer,
        viewerLicense: join(viewer, "LICENSE-given"),
        repo: "owner/repo",
        pagesAt: "https://owner.github.io/repo/perf",
      });
      assert.deepEqual(
        kept.map(({ id }) => id),
        ["300-ccccccc", "200-bbbbbbb", "100-aaaaaaa"],
      );
      assert.ok(existsSync(join(out, "speedscope", "index.html")));
      assert.ok(existsSync(join(out, "speedscope", "LICENSE")));
      assert.ok(
        !existsSync(join(out, "speedscope", "perf-vertx-stacks-01.txt")),
      );
      assert.ok(
        existsSync(
          join(out, "runs", "300-ccccccc", "close-synthea-10y.trace.json"),
        ),
      );
      assert.ok(
        existsSync(
          join(out, "runs", "200-bbbbbbb", "close-synthea-10y.cpuprofile"),
        ),
      );
      assert.ok(
        !existsSync(
          join(out, "runs", "200-bbbbbbb", "close-synthea-lifetime.trace.json"),
        ),
      );
      assert.ok(
        existsSync(
          join(out, "runs", "100-aaaaaaa", "close-synthea-10y.trace.json"),
        ),
      );
      assert.ok(
        !existsSync(
          join(out, "runs", "100-aaaaaaa", "close-synthea-10y.cpuprofile"),
        ),
      );
      const index = await readFile(join(out, "runs", "index.html"), "utf8");
      assert.ok(index.indexOf("run 300") !== -1);
      assert.ok(index.indexOf("run 300") < index.indexOf("run 200"));
      assert.match(
        index,
        /#profileURL=https%3A%2F%2Fowner\.github\.io%2Frepo%2Fperf%2Fruns%2F300-ccccccc%2Fclose-synthea-10y\.trace\.json/,
      );
      // Each missing file says why: the window it fell outside of, not that it is large.
      assert.match(
        index,
        /not kept, outside the newest 7 builds that ran the large size/,
      );
      assert.match(
        index,
        /Which code took it \(CPU profile\): not kept, outside the newest 5 builds/,
      );
      assert.doesNotMatch(index, /it is large/);
      assert.match(index, /<details class="build" id="300-ccccccc" open>/);
      // Before any link to a graph, a plain table of the steps; the box says how to read a flame graph and not to open the files in an editor.
      assert.match(index, /How to read a flame graph/);
      assert.match(index, /Don't open the files in an editor/);
      assert.match(index, /<em>Left Heavy<\/em>/);
      assert.match(index, /<em>Sandwich<\/em> for a table/);
      assert.match(
        index,
        /<a href="\.\.\/">Where the time goes, over time<\/a>/,
      );
      assert.match(index, /<a href="\.\.\/detail\/">/);
      assert.match(index, /<a href="\.\.\/\.\.\/">Documentation home<\/a>/);
      assert.match(
        await readFile(join(out, "detail", "index.html"), "utf8"),
        /<a href="\.\.\/runs\/">/,
      );
    });
  });

  describe("given two files with the own time of a step", () => {
    const row = (name: string, value: number, extra?: string) => ({
      name,
      unit: "s",
      value,
      kind: "clock",
      samples: 1,
      range: `${value}-${value}`,
      ...(extra !== undefined && { extra }),
    });
    const file = (own: number) => ({
      env: { os: "linux", runner: "ci; cpu", cpus: 4, node: "24.0.0" },
      commit: {},
      results: [
        row("close-synthea-10y/total", 1),
        row(
          "close-synthea-10y/stage/a",
          1,
          "Step a does a thing. | probed run",
        ),
        row(
          "close-synthea-10y/self/a",
          own,
          "Step a does a thing. | Own time: what it did itself. | probed run",
        ),
        row("close-synthea-10y/self/b", 0.1),
      ],
    });

    it("ranks the steps whose own time moved, apart from the stages, in a comparison and in a summary, each with its plain sentence", async () => {
      const { compare, summary } = await script<Compare>("perf-compare.mjs");
      const text = compare(file(0.5), file(0.25));
      assert.match(text, /Steps whose own time moved most/i);
      assert.match(
        text,
        /close-synthea-10y\/self\/a\s+500 ms\s+250 ms\s+-50%[^\n]*Step a does a thing\.$/m,
      );
      assert.doesNotMatch(text, /Own time: what it did itself/);
      const listed = summary(file(0.5));
      assert.match(listed, /longest own time/i);
      assert.match(listed, /a\s+500 ms\s+Step a does a thing\./);
    });
  });
});
