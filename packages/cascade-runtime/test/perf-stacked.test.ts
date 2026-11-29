import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { held, rowsOfHeld } from "./perf-held.js";
import { rowsOfJobs } from "./perf-jobs-held.js";
import { rowsOfImport, rowsOfQueries } from "./perf-queries-held.js";

const script = async <T>(name: string): Promise<T> =>
  (await import(
    pathToFileURL(
      fileURLToPath(new URL(`../../../../scripts/${name}`, import.meta.url)),
    ).href
  )) as T;

interface Column {
  id: string;
  total: number;
  runs?: number;
  measured: boolean;
  bands: number[];
  other: number;
  href?: string;
}
interface Step {
  key: string;
  label: string;
  says?: string;
  span: string;
  colour: string;
}
interface Chart {
  key: string;
  os?: string;
  steps: Step[];
  columns: Column[];
}
interface File {
  build: {
    id: string;
    date: string;
    sha: string;
    event: string;
    run: string;
    os?: string;
  };
  file: { results: object[]; env?: object };
}
interface Stacked {
  BANDS: number;
  OTHER: string;
  PALETTE: string[];
  shape(files: File[], options?: object): Chart[];
  stackedPage(charts: Chart[], options: object): string;
  pages(options: object): Chart[];
  sentenceOf(extra: string | undefined): string | undefined;
  shortOf(sentence: string): string;
  readBuilds(data: string, glossary: object, window?: number): File[];
  buildsIn(
    data: string,
  ): { id: string; os: string; event: string; run: string }[];
  readGlossary(): object;
  chartSvg(chart: object, index: number): string;
}

const KEY = "fresh-first-screen-synthea-10y";
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** A build's file: the headline total, the probed run's time and an own-time row for each step given. */
const file = (
  run: number,
  total: number | undefined,
  own: Record<string, number>,
  {
    probed = total,
    key = KEY,
    runs,
  }: { probed?: number; key?: string; runs?: number } = {},
): File => ({
  build: {
    id: `${run}-aaaaaa${run % 10}`,
    date: "2026-11-20",
    sha: `aaaaaa${run % 10}`,
    event: "push",
    run: String(run),
  },
  file: {
    results: [
      ...(total === undefined
        ? []
        : [
            {
              name: `${key}/total`,
              unit: "s",
              value: total,
              ...(runs !== undefined && { samples: runs }),
            },
          ]),
      ...(probed === undefined
        ? []
        : [{ name: `${key}/probed-total`, unit: "s", value: probed }]),
      ...Object.entries(own).map(([name, value]) => ({
        name: `${key}/self/${name}`,
        unit: "s",
        value,
        extra: `Opening the pod: ${name}. Sits inside scenario.open. | Own time: ... | probed run; 1 calls; ${name}`,
      })),
    ],
  },
});

/** What a hosted Windows or macOS runner's file says of itself: the system and the chip. */
const SYSTEMS = {
  windows: {
    os: "win32 10.0.26100",
    runner:
      "github-actions Windows X64; Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz; other load: a shared hosted runner",
    cpus: 4,
  },
  macos: {
    os: "darwin 24.6.0",
    runner:
      "github-actions macOS ARM64; Apple M1 (Virtual); other load: a shared hosted runner",
    cpus: 3,
  },
} as const;

/** The file of a build run on another system: its name and its environment both say which. */
const onSystem = (
  system: keyof typeof SYSTEMS,
  built: File,
  extra: object[] = [],
): File => ({
  build: {
    ...built.build,
    id: `${built.build.id}-${system}`,
    os: system,
  },
  file: {
    env: SYSTEMS[system],
    results: [...built.file.results, ...extra],
  },
});

const scratch: string[] = [];

/**
 * The page "Where the time goes, over time": stacked charts of each scenario's steps over the builds, shaped from the
 * performance files kept on perf-data, and drawn as a static page.
 */
describe("The stacked performance page · perf-stacked.mjs", () => {
  after(async () => {
    await Promise.all(
      scratch.map((each) => rm(each, { recursive: true, force: true })),
    );
  });

  describe("given builds whose own times are taken from one probed run", () => {
    it("scales the own times so that the bands and everything else add up to the measured total, whether the own times sum to less than the probed run or to more", async () => {
      const { shape } = await script<Stacked>("perf-stacked.mjs");
      const [chart] = shape([
        // Own times sum to 3 of a probed 4 s: they are kept as they are, the 1 s unaccounted for is everything else.
        file(1, 4, { a: 2, b: 1 }),
        // They sum to 6 of a probed 4 s, steps overlapping: scaled down to fit the 5 s measured.
        file(2, 5, { a: 4, b: 2 }, { probed: 4 }),
      ]) as [Chart];
      const [first, second] = chart.columns as [Column, Column];
      assert.ok(Math.abs(sum(first.bands) + first.other - 4) < 1e-9);
      assert.deepEqual(first.bands, [2, 1]);
      assert.ok(Math.abs(first.other - 1) < 1e-9);
      assert.ok(Math.abs(sum(second.bands) + second.other - 5) < 1e-9);
      assert.ok(Math.abs((second.bands[0] ?? 0) - 5 * (4 / 6)) < 1e-9);
      assert.ok(second.other < 1e-9);
    });
  });

  describe("given a perf-data checkout with more builds than a chart draws and a file that cannot be read", () => {
    it("reads the newest builds, cuts each file to the rows the charts use, and skips the unreadable file with a warning", async () => {
      const { readBuilds, readGlossary } =
        await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      scratch.push(data);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      for (const run of [1, 2, 3, 4]) {
        const built = file(run, 2, { "scenario.open": 1 });
        await writeFile(
          join(day, `${run}-aaaaaa${run}-push.json`),
          run === 3
            ? "{ not json"
            : JSON.stringify({
                ...built.file,
                results: [
                  ...built.file.results,
                  { name: `${KEY}/stage/scenario.open`, unit: "s", value: 1 },
                  {
                    name: `${KEY}/count/probe.calls`,
                    unit: "{count}",
                    value: 9,
                  },
                  { name: `${KEY}/rss`, unit: "By", value: 100 },
                ],
              }),
        );
      }
      const warned: string[] = [];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((text: string) => {
        warned.push(text);
        return true;
      }) as typeof process.stderr.write;
      let kept: File[];
      try {
        kept = readBuilds(data, readGlossary(), 2);
      } finally {
        process.stderr.write = write;
      }
      assert.deepEqual(
        kept.map(({ build }) => build.run),
        ["2", "4"],
      );
      assert.equal(warned.length, 1);
      assert.match(warned[0] ?? "", /3-aaaaaa3 is left out/);
      for (const { file: reducedFile } of kept)
        assert.deepEqual(
          (reducedFile.results as { name: string }[]).map(({ name }) =>
            name.slice(KEY.length + 1),
          ),
          ["total", "probed-total", "self/scenario.open"],
        );
    });
  });

  describe("given builds measured on Windows and macOS as well as Linux", () => {
    const windows = (run: number) =>
      onSystem("windows", file(run, 30, { "scenario.open": 12 }));

    it("leaves out a file whose name says one system and whose environment says another, with a warning", async () => {
      const { readBuilds, readGlossary } =
        await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      scratch.push(data);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      const real = windows(5);
      await writeFile(
        join(day, "5-aaaaaa5-push-windows.json"),
        JSON.stringify(real.file),
      );
      await writeFile(
        join(day, "6-aaaaaa6-push-macos.json"),
        JSON.stringify(real.file),
      );
      const warned: string[] = [];
      const write = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((text: string) => {
        warned.push(text);
        return true;
      }) as typeof process.stderr.write;
      let kept: File[];
      try {
        kept = readBuilds(data, readGlossary());
      } finally {
        process.stderr.write = write;
      }
      assert.deepEqual(
        kept.map(({ build }) => build.id),
        ["5-aaaaaa5-windows"],
      );
      assert.match(warned.join(""), /6-aaaaaa6-macos is left out.*Windows/);
    });
  });

  describe("given a perf-data checkout whose newest builds hold the counts of a pod", () => {
    it("writes a section What a pod holds, with a table of the newest build's counts for each size and no limit set on any, and keeps nothing of the older builds' rows in it", async () => {
      const { pages } = await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      const out = await mkdtemp(join(tmpdir(), "perf-stacked-out-"));
      scratch.push(data, out);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      const older = held();
      const newer = {
        ...held(),
        kinds: {
          ...held().kinds,
          versions: { files: 10, statements: 650, bytes: 3145728 },
        },
      };
      for (const [run, sha, stored] of [
        [100, "aaaaaaa", older],
        [200, "bbbbbbb", newer],
      ] as const) {
        const base = file(run, 2, { "scenario.open": 1 }).file;
        await writeFile(
          join(day, `${run}-${sha}-push.json`),
          JSON.stringify({
            results: [...base.results, ...rowsOfHeld(stored)],
          }),
        );
      }
      pages({ data, out, repo: "owner/repo" });
      const page = await readFile(join(out, "index.html"), "utf8");
      assert.match(page, /<h2>What a pod holds<\/h2>/);
      const block =
        /<section class="stored"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
      assert.match(
        block,
        /A fresh import of 647 source entries left 10 pod records in 41 files \(10\.0 MiB\) and 1,050 statements/,
      );
      assert.match(block, /<td[^>]*>640<\/td>/);
      assert.doesNotMatch(block, /<td[^>]*>590<\/td>/);
      assert.match(block, /bbbbbbb/);
      assert.doesNotMatch(block, /threshold|alarm|limit/i);
    });
  });

  describe("given a perf-data checkout whose newest build measured the jobs of every day", () => {
    it("writes a section What people do after the first import with one plain line for each job, read against the first import and the reopen of the same build, and no limit set on any", async () => {
      const { pages } = await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      const out = await mkdtemp(join(tmpdir(), "perf-stacked-out-"));
      scratch.push(data, out);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      await writeFile(
        join(day, "100-aaaaaaa-push.json"),
        JSON.stringify({ results: rowsOfJobs() }),
      );
      pages({ data, out, repo: "owner/repo" });
      const page = await readFile(join(out, "index.html"), "utf8");
      assert.match(page, /<h2>What people do after the first import<\/h2>/);
      const block =
        /<section class="jobs"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
      const text = block.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
      for (const line of [
        "Importing the same file again took 800 ms (0.3 x the first import) and wrote 0 files; the document was not converted again.",
        "Importing the same file with 10 source entries changed took 2.40 s (0.8 x the first import) and wrote 24 files holding 160 statements (10 new versions, 10 new revisions); the document was converted once.",
        "Importing the same file with one source entry added took 1.60 s (0.5 x the first import) and wrote 4 files holding 31 statements (1 new version, 1 new revision, 1 new pod record); the document was converted once.",
        "Opening a pod whose process stopped before it closed, and asking its first question, took 2.00 s (4.0 x the same after a proper close) and read 1,712 files holding 19,636 statements; it held no database, so it was built whole.",
        "Opening a pod after an update, and asking its first question, took 600 ms (1.2 x the same right after the first import).",
      ])
        assert.ok(text.includes(line), line);
      assert.doesNotMatch(block, /threshold|alarm|limit|too slow/i);
      assert.match(text, /647 source entries/);
      assert.doesNotMatch(text, /\b\d[\d,]* records\b/, "never a bare count");
    });
  });

  describe("given a perf-data checkout whose newest build measured every query on both engines", () => {
    it("writes a section What each query costs with the lines of the build and a table of each query's two times and whether they agree, and sets no limit on any", async () => {
      const { pages } = await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      const out = await mkdtemp(join(tmpdir(), "perf-stacked-out-"));
      scratch.push(data, out);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      await writeFile(
        join(day, "100-aaaaaaa-push.json"),
        JSON.stringify({ results: [...rowsOfImport(), ...rowsOfQueries()] }),
      );
      pages({ data, out, repo: "owner/repo" });
      const page = await readFile(join(out, "index.html"), "utf8");
      assert.match(page, /<h2>What each query costs<\/h2>/);
      const block =
        /<section class="queries"[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
      const text = block.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
      for (const line of [
        "Of the first import's 10.0 s (measured with the probe on), the Bridge's conversion took 2.50 s (25%), and the adapters' own queries inside it 300 ms (3%).",
        "3 of the 6 queries have a SQL version. On the 2 queries whose rows matched they took 3.80 s on the reference engine and 236 ms in SQL (16.1 times as fast, 94% less); 1 gave other rows and is left out.",
        "My lab results 8,100 1.80 s 36.0 ms 50.0 times as fast yes",
        "What each folder holds 300 70.0 s 4.00 s 17.5 times as fast no",
        "My lab results: 8,100 rows; SPARQL 1.80 s; SQL 36.0 ms (SQL 50.0 times as fast); same rows: yes.",
      ])
        assert.ok(text.includes(line), line);
      assert.match(text, /agreement/i);
      assert.match(text, /647 source entries/);
      assert.doesNotMatch(block, /threshold|alarm|too slow/i);
    });
  });

  describe("given the perf-data checkout and the index of builds", () => {
    it("writes a page with a column for each build that opens the build's entry only where the index has one, and the data it draws", async () => {
      const { pages } = await script<Stacked>("perf-stacked.mjs");
      const data = await mkdtemp(join(tmpdir(), "perf-stacked-data-"));
      const out = await mkdtemp(join(tmpdir(), "perf-stacked-out-"));
      scratch.push(data, out);
      const day = join(data, "runtime", "2026", "11", "20");
      await mkdir(day, { recursive: true });
      await mkdir(join(out, "runs"), { recursive: true });
      for (const [run, sha] of [
        [100, "aaaaaaa"],
        [200, "bbbbbbb"],
      ] as const)
        await writeFile(
          join(day, `${run}-${sha}-push.json`),
          JSON.stringify(file(run, 2, { "scenario.open": 1 }).file),
        );
      await writeFile(
        join(out, "runs", "index.html"),
        '<details class="build" id="200-bbbbbbb" open></details><div id="100-aaaaaaa"></div>',
      );
      const charts = pages({
        data,
        out,
        repo: "owner/repo",
        runs: join(out, "runs"),
      });
      assert.equal(charts.length, 1);
      assert.deepEqual(
        charts[0]?.columns.map(({ href }) => href),
        [undefined, "runs/#200-bbbbbbb"],
      );
      const page = await readFile(join(out, "index.html"), "utf8");
      assert.equal((page.match(/<a class="col"/g) ?? []).length, 2);
      assert.match(page, /href="runs\/#200-bbbbbbb"/);
      assert.doesNotMatch(page, /href="runs\/#100-aaaaaaa"/);
      assert.match(page, /<a href="\.\.\/">Documentation home<\/a>/);
      assert.match(page, /href="detail\/"/);
      assert.match(page, /Opening the pod: scenario\.open/);
      const json = JSON.parse(
        await readFile(join(out, "stacked.json"), "utf8"),
      ) as { charts: Chart[] };
      assert.equal(json.charts[0]?.columns.length, 2);
    });
  });
});
