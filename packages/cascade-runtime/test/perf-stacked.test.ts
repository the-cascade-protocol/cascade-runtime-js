import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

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
