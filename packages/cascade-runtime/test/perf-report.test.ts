import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { after, describe, it } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { Ajv2020 } from "ajv/dist/2020.js";
import { unpack } from "@cascade-runtime/runtime/node";
import { type Plan } from "./perf-plan.js";
import { explain, readGlossary } from "./perf-glossary.js";
import { resolved } from "../src/node/resolved.js";
import { loadPlainly } from "./perf-floor.js";
import { rowsOfHeld } from "./perf-held.js";
import { rowsOfJobs } from "./perf-jobs-held.js";
import { heldQueries, rowsOfQueries } from "./perf-queries-held.js";
import { profileOf, syntheticPull } from "./import-bench.js";
import {
  changedBundle,
  CHANGED_ENTRIES,
  clockRow,
  commits,
  folderFingerprint,
  openedAt,
  countRow,
  envOf,
  fileOpsAt,
  foldersCompared,
  fileOpsOnce,
  FILE_OPS,
  FIRST_SCREEN,
  IN_FLIGHT,
  KIT,
  parsed as parsedPlan,
  probedRows,
  refused,
  RUNTIME_ROOT,
  SCENARIOS,
  windowsScanner,
  storedIn,
  STORED_KINDS,
  type Scanner,
  type ScannerSettings,
  THEN,
  type Row,
  type Stored,
  type StoredKind,
} from "./perf-report.js";

const stacked = (await import(
  pathToFileURL(
    fileURLToPath(
      new URL("../../../../scripts/perf-stacked.mjs", import.meta.url),
    ),
  ).href
)) as { readGlossary(folder?: string): object };

interface Rates {
  lines?: number;
  files?: number;
}
interface Speed {
  imported: number;
  floor?: { total: number };
  times?: number;
  records?: number;
  lines?: number;
  files?: number;
  queries?: number;
  facts?: number;
  rates: { saving: Rates };
}
interface Compare {
  compare(before: object, after: object, options?: object): string;
  comparison(file: object, options?: object): string;
  cpuModelOf(file: object): string | undefined;
  summary(file: object, options?: object): string;
  speedOf(file: object, key: string): Speed | undefined;
  floorLine(speed: Speed | undefined): string | undefined;
  shown(value: number | undefined, unit: string): string;
}

const execFileAsync = promisify(execFile);

const scratch: string[] = [];
after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

/** A checkout beside the runtime's, as CI lays them out. */
const beside = (...path: string[]) => join(dirname(RUNTIME_ROOT), ...path);

const compare = (await import(
  pathToFileURL(
    fileURLToPath(
      new URL("../../../../scripts/perf-compare.mjs", import.meta.url),
    ),
  ).href
)) as Compare;

const file = (rows: Row[]) => ({
  env: { os: "linux", runner: "ci; cpu", cpus: 4, node: "24.0.0" },
  commit: { runtime: "a".repeat(40) },
  results: rows,
});

/**
 * The runtime's performance file is rows in cascade-bridge-spec's result format: the headline times come from unprobed
 * runs and the stages and counts from one probed run, and a comparison of two files says what moved, as a change in
 * percent and a multiple.
 */
describe("The performance file · perf-report.ts, perf-compare.mjs", () => {
  describe("given the names of spans, counts and questions the runtime records", () => {
    it("names every one as a row of the result schema's name pattern, none twice", () => {
      const rows = probedRows("fresh-first-screen-synthea-10y", {
        spans: [
          {
            name: "core-pod.step.rebuild:import+judge",
            calls: 1,
            ms: 1500,
            wallMs: 1500,
          },
          {
            name: "matcher.rule:https://ns.cascadeprotocol.org/cascade#SameCodeAndDay",
            calls: 3,
            wallMs: 20,
            ms: 20,
          },
          { name: "question:pod/My lab results", calls: 1, ms: 12, wallMs: 12 },
          {
            name: "adapter.stage:find the records",
            calls: 1,
            ms: 9,
            wallMs: 9,
          },
        ],
        counts: {
          "store.queries": 40,
          "matcher.query: SELECT ?a WHERE { ?a <x> ?b }": 2,
          "matcher.query: SELECT ?a WHERE { ?a <y> ?b }": 2,
        },
      });
      assert.equal(rows.filter((row) => refused(row) !== undefined).length, 0);
      assert.equal(new Set(rows.map(({ name }) => name)).size, rows.length);
      assert.ok(
        rows.some(
          ({ name }) =>
            name ===
            "fresh-first-screen-synthea-10y/stage/core-pod.step.rebuild-import-judge",
        ),
      );
    });
  });

  describe("given a row with no samples, a name of one part, or a negative time", () => {
    it("refuses each as the result schema would", () => {
      const row: Row = {
        name: "close-x/total",
        unit: "s",
        value: 1,
        kind: "clock",
        samples: 3,
        range: "1.000-2.000",
      };
      assert.equal(refused(row), undefined);
      assert.match(refused({ ...row, samples: undefined }) ?? "", /samples/);
      assert.match(refused({ ...row, name: "total" }) ?? "", /name/);
      assert.match(refused({ ...row, value: -1 }) ?? "", /value/);
    });
  });

  describe("given the files of main's run and of a pull request's, taken in one job", () => {
    const EPYC = "AMD EPYC 9V74 80-Core Processor";
    const clockRows = (seconds: number, more: Row[] = []): Row[] => [
      {
        name: "fresh-first-screen-x/total",
        unit: "s",
        value: seconds,
        kind: "clock",
        samples: 3,
        range: `${seconds - 1}-${seconds + 1}`,
      },
      ...more,
    ];
    const counted = (queries: number): Row[] =>
      [
        ["store.queries", queries],
        ["graph.scans", 7],
      ].map(([name, value]) => ({
        name: `fresh-first-screen-x/count/${name}`,
        unit: "{count}",
        value: value as number,
        kind: "cost",
      }));
    const taken = (
      seconds: number,
      commit: string,
      more: Row[] = [],
      cpus = 4,
    ) => ({
      env: {
        os: "linux 6.8.0-1017-azure",
        runner: `github-actions Linux; ${EPYC}; other load: a shared hosted runner`,
        cpus,
        node: "24.1.0",
      },
      commit: { runtime: commit.repeat(40) },
      results: clockRows(seconds, more),
    });
    const main = taken(10, "a");
    const pull = taken(16, "c");

    it("gives before and after, the change in percent and the multiple, and lists a count that changed and not one that did not", () => {
      const text = compare.compare(
        taken(40, "a", counted(100)),
        taken(10, "c", counted(50)),
      );
      assert.match(
        text,
        /fresh-first-screen-x\/total\s+40\.0 s\s+10\.0 s\s+-75% \(4\.0x faster\)/,
      );
      assert.match(text, /count\/store\.queries\s+100\s+50\s+-50%/);
      assert.doesNotMatch(text, /graph\.scans/);
    });

    it("says that two files taken on different machines do not compare", () => {
      assert.match(
        compare.compare(taken(40, "a"), taken(10, "c", [], 8)),
        /different cpus/,
      );
    });

    it("says the pods differ, and that the times are not the same work, when main's pod and this build's hold a different number of statements, and says nothing when they hold the same", () => {
      const holding = (file: typeof main, statements: number) => ({
        ...file,
        results: [
          ...file.results,
          {
            name: "stored-synthea-10y/statements/all",
            unit: "statements",
            value: statements,
            kind: "count" as const,
          },
        ],
      });
      const differs = compare.comparison(holding(pull, 29_829), {
        sameJob: holding(main, 19_636),
      });
      assert.match(
        differs,
        /The pods differ \(synthea-10y: main 19,636 statements, this pull request 29,829 statements\); times are not the same work\./,
      );
      const same = compare.comparison(holding(pull, 19_636), {
        sameJob: holding(main, 19_636),
      });
      assert.doesNotMatch(same, /The pods differ/);
      assert.doesNotMatch(
        compare.comparison(pull, { sameJob: main }),
        /The pods differ/,
      );
    });

    it("exits 0 and falls back when the file of main's run is missing", async () => {
      const folder = await mkdtemp(join(tmpdir(), "perf-main-"));
      scratch.push(folder);
      await writeFile(join(folder, "pr.json"), JSON.stringify(pull));
      await writeFile(join(folder, "latest.json"), JSON.stringify(main));
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          fileURLToPath(
            new URL("../../../../scripts/perf-compare.mjs", import.meta.url),
          ),
          "against",
          join(folder, "pr.json"),
          "--markdown",
          "--same-job",
          join(folder, "missing.json"),
          "--latest",
          join(folder, "latest.json"),
          "--latest-name",
          "runtime/latest.json",
        ],
        { encoding: "utf8" },
      );
      assert.match(stdout, /did not give a file/);
      assert.match(stdout, /Against `runtime\/latest\.json`/);
    });
  });

  describe("given the folder of a pod", () => {
    it("has the fingerprint of a folder tell two statements apart, and not two labels of one blank node", async () => {
      const folder = await mkdtemp(join(tmpdir(), "fingerprint-"));
      scratch.push(folder);
      const holding = async (name: string, text: string) => {
        await mkdir(join(folder, name), { recursive: true });
        await writeFile(join(folder, name, "judgment.ttl"), text);
        return (await folderFingerprint(join(folder, name))).sha256;
      };
      const was = (label: string, object: string) =>
        `<urn:a> <urn:was> _:${label} .\n_:${label} <urn:is> ${object} .\n`;
      const one = await holding(
        "one",
        was("b54691f5b548c1716b41a26b585b05b1", "<urn:x>"),
      );
      assert.equal(
        await holding("two", was("edf3f236a17f1520697b3359340125f", "<urn:x>")),
        one,
        "another label",
      );
      assert.notEqual(
        await holding(
          "three",
          was("b54691f5b548c1716b41a26b585b05b1", "<urn:y>"),
        ),
        one,
        "another statement",
      );
      // The store sorts a file's lines, and a label decides where its lines fall.
      const before = `_:${"0".repeat(32)} <urn:is> <urn:x> .\n<urn:a> <urn:was> _:${"0".repeat(32)} .\n`;
      const after = `<urn:a> <urn:was> _:${"f".repeat(32)} .\n_:${"f".repeat(32)} <urn:is> <urn:x> .\n`;
      assert.equal(
        await holding("four", after),
        await holding("five", before),
        "lines in another order because of another label",
      );
    });
  });

  describe("given a record to load as plainly as SQL can", () => {
    const entry = (resource: object) => ({ resource });
    const gz = async (bundle: object): Promise<string> => {
      const dir = await mkdtemp(join(tmpdir(), "perf-floor-test-"));
      scratch.push(dir);
      const path = join(dir, "bundle.json.gz");
      await writeFile(path, gzipSync(JSON.stringify(bundle)));
      return path;
    };
    const sqlite = (path: string) => {
      const Database = createRequire(import.meta.url)(
        "better-sqlite3-multiple-ciphers",
      ) as new (file: string) => {
        prepare(sql: string): { all(): Record<string, unknown>[] };
        close(): void;
      };
      return new Database(path);
    };

    it("reads, parses, flattens and inserts a gzipped Bundle in one transaction, and says what each stage took and how many rows went in", async () => {
      const bundle = {
        resourceType: "Bundle",
        entry: [
          entry({ resourceType: "Patient", id: "p1", name: [{ family: "A" }] }),
          entry({ resourceType: "Observation", id: "o1", status: "final" }),
          entry({ resourceType: "Observation", id: "o2", status: "amended" }),
        ],
      };
      const path = await gz(bundle);
      const database = join(dirname(path), "floor.db");
      const loaded = await loadPlainly(path, database);
      assert.equal(loaded.rows, 3);
      assert.equal(loaded.records, 3);
      assert.equal(loaded.tables, 2);
      for (const stage of [loaded.parse, loaded.flatten, loaded.insert])
        assert.ok(Number.isFinite(stage) && stage >= 0);
      assert.equal(
        loaded.sha256,
        createHash("sha256").update(JSON.stringify(bundle)).digest("hex"),
      );
      const opened = sqlite(database);
      try {
        assert.deepEqual(
          opened
            .prepare(`select id, status from "Observation" order by id`)
            .all(),
          [
            { id: "o1", status: "final" },
            { id: "o2", status: "amended" },
          ],
        );
        assert.deepEqual(opened.prepare(`select name from "Patient"`).all(), [
          { name: '[{"family":"A"}]' },
        ]);
      } finally {
        opened.close();
      }
    });
  });

  describe("given the glossary", () => {
    it("explains every scenario, size, headline measurement and phase row of the file", () => {
      for (const name of [
        "floor-synthea-10y/total",
        "floor-synthea-lifetime/parse",
        "floor-synthea-10y/flatten",
        "floor-synthea-10y/insert",
        "floor-synthea-10y/count/rows",
        "fresh-first-screen-synthea-10y/total",
        "fresh-first-screen-synthea-lifetime-encrypted/import",
        "fresh-first-screen-synthea-10y/phase-converting",
        "fresh-first-screen-synthea-10y/count/records",
        "fresh-first-screen-synthea-10y/count/files-written",
        "reopen-first-answer-synthea-10y/second-read",
        "question-page-synthea-10y/total",
        "question-page-synthea-10y/question-pod-my-lab-results",
        "close-synthea-10y/total",
        "close-synthea-10y/stage/core-pod.keepdatabase",
        "close-synthea-10y/peak-rss",
        "close-synthea-10y/probed-total",
      ])
        assert.ok(explain(name), name);
    });
  });

  describe("given the glossary as the files of a folder, one for each scenario", () => {
    it("joins the files in the order of their names, and refuses a key or a text that two of them give", async () => {
      const folder = await mkdtemp(join(tmpdir(), "glossary-"));
      try {
        const given = (file: string, body: object) =>
          writeFile(join(folder, file), JSON.stringify(body));
        await given("10-b.json", {
          about: "a",
          measures: { y: "b" },
          families: [{ says: "second" }],
        });
        await given("05-a.json", {
          measures: { x: "a" },
          families: [{ says: "first" }],
        });
        const merged = readGlossary(pathToFileURL(`${folder}/`)) as unknown as {
          measures: object;
          families: { says: string }[];
        };
        assert.deepEqual(Object.keys(merged.measures), ["x", "y"]);
        assert.deepEqual(
          merged.families.map(({ says }) => says),
          ["first", "second"],
        );
        await given("20-c.json", { measures: { x: "again" } });
        assert.throws(
          () => readGlossary(pathToFileURL(`${folder}/`)),
          /20-c\.json gives measures\.x/,
        );
        await rm(join(folder, "20-c.json"));
        await given("20-e.json", { families: [{ says: "first" }] });
        const listedTwice = /20-e\.json lists .*"first".* in families/;
        assert.throws(
          () => readGlossary(pathToFileURL(`${folder}/`)),
          listedTwice,
        );
        assert.throws(
          () => stacked.readGlossary(`${folder}/`),
          listedTwice,
          "the page script too",
        );
        await rm(join(folder, "20-e.json"));
        await given("20-f.json", {
          families: [{ says: "within" }, { says: "within" }],
        });
        assert.throws(
          () => readGlossary(pathToFileURL(`${folder}/`)),
          /20-f\.json lists .*"within".* in families/,
          "twice in one file",
        );
        await rm(join(folder, "20-f.json"));
        await given("20-d.json", { about: "twice" });
        assert.throws(
          () => readGlossary(pathToFileURL(`${folder}/`)),
          /20-d\.json gives about/,
        );
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });
  });

  describe("given a file as the harness writes it", () => {
    it("holds to cascade-bridge-spec's result schema, when its checkout is beside this one", async (t) => {
      let schema: object;
      try {
        schema = JSON.parse(
          await readFile(
            beside("cascade-bridge-spec", "bench", "result.schema.json"),
            "utf8",
          ),
        ) as object;
      } catch {
        t.skip("no cascade-bridge-spec beside this checkout");
        return;
      }
      const validate = new Ajv2020({ allErrors: true, strict: false }).compile(
        schema,
      );
      const produced = {
        env: envOf({
          scenarios: new Set(SCENARIOS),
          sizes: ["synthea-10y"],
          encryption: "auto",
          repeats: 3,
          probe: true,
        }),
        commit: await commits(),
        results: [
          clockRow(
            "fresh-first-screen-synthea-10y/total",
            "s",
            [14, 13, 15],
            "x",
          ),
          clockRow(
            "fresh-first-screen-synthea-10y/rss",
            "By",
            [2.5e8, 2.6e8],
            "x",
          ),
          countRow("fresh-first-screen-synthea-10y/count/records", 6112, "x"),
          ...probedRows("fresh-first-screen-synthea-10y", {
            spans: [
              {
                name: "core-pod.step.rebuild:import+judge",
                calls: 1,
                ms: 9,
                wallMs: 9,
              },
              {
                name: "question:pod/My lab results",
                calls: 2,
                ms: 0.4,
                wallMs: 0.3,
              },
            ],
            counts: { "store.queries": 40 },
          }),
        ],
      };
      assert.ok(validate(produced), JSON.stringify(validate.errors));
    });
  });

  describe("given the starter kit's own files, when its checkout is beside this one", () => {
    it("holds the questions the harness asks as the kit's first screen", async (t) => {
      let said: string;
      let api: string;
      try {
        said = await readFile(beside(KIT, "app", "said.ts"), "utf8");
        api = await readFile(beside(KIT, "app", "pod-api.ts"), "utf8");
      } catch {
        t.skip(`no ${KIT} beside this checkout`);
        return;
      }
      for (const question of FIRST_SCREEN)
        assert.ok(
          said.includes(`"${question}"`),
          `${question} is not in said.ts`,
        );
      assert.ok(api.includes(`"${THEN}"`), `${THEN} is not in pod-api.ts`);
    });
  });

  describe("given the file micro-bench, which says what one file costs on the machine it runs on", () => {
    it("times each operation per file at 1, 16 and 64 in flight and the one-file write, and leaves nothing in its folder", async () => {
      const folder = await mkdtemp(join(tmpdir(), "file-ops-test-"));
      scratch.push(folder);
      const run = await fileOpsOnce(folder, 24);
      assert.equal(run.files, 24);
      assert.deepEqual(
        Object.keys(run.perFile).sort(),
        FILE_OPS.flatMap((op) =>
          IN_FLIGHT.map((at) => `${op}/in-flight-${at}`),
        ).sort(),
      );
      for (const [name, seconds] of Object.entries(run.perFile))
        assert.ok(seconds > 0 && Number.isFinite(seconds), name);
      assert.ok(run.whole > 0);
      assert.deepEqual(await readdir(folder), []);
    });
  });

  describe("given the file micro-bench and a scanner whose checking can be switched and a folder excluded", () => {
    const plan = parsedPlan(["--scenario", "file-ops"]).plan;
    const run = {
      files: 3000,
      perFile: { "create/in-flight-1": 1 },
      whole: 1,
    };
    /** A laptop's scanner: everything on, nothing left alone. */
    const checking: ScannerSettings = {
      realtime: true,
      fileOpening: true,
      behaviour: true,
      scripts: true,
      excludedFolders: [],
    };
    /** The hosted image's: nothing checks, and both drives are left alone. */
    const hosted: ScannerSettings = {
      realtime: false,
      fileOpening: false,
      behaviour: false,
      scripts: false,
      excludedFolders: ["D:\\", "C:\\"],
      mode: "Normal",
    };
    /** A scanner that remembers what it is set to, and can refuse to have its live checking switched off. */
    const scanner = (
      options: { refuseOff?: boolean; start?: ScannerSettings } = {},
    ) => {
      const calls: string[] = [];
      let settings = options.start ?? checking;
      const fake: Scanner = {
        read: () => Promise.resolve(settings),
        set: (to) => {
          calls.push("set");
          if (options.refuseOff && settings.realtime && !to.realtime)
            return Promise.reject(new Error("tamper protection"));
          settings = to;
          return Promise.resolve();
        },
      };
      return { fake, calls, state: () => settings };
    };
    it("puts it back even when a measurement fails", async () => {
      const s = scanner({ start: hosted });
      let calls = 0;
      await assert.rejects(
        fileOpsAt({ ...plan, scannerCompare: true }, "work", () => undefined, {
          scanner: s.fake,
          once: () => {
            calls += 1;
            return calls === 4
              ? Promise.reject(new Error("disk full"))
              : Promise.resolve(run);
          },
        }),
        /disk full/,
      );
      assert.deepEqual(s.state(), hosted);
    });
  });

  describe("given the file micro-bench and a machine whose scanner is only read", () => {
    /** A folder the scanner leaves alone and one it does not, on this machine's own disk. */
    const places = async () => {
      const base = await mkdtemp(join(tmpdir(), "folders-"));
      const left = join(base, "left");
      const scanned = join(base, "scanned");
      await mkdir(left);
      await mkdir(scanned);
      return {
        base,
        left: await realpath(left),
        scanned: await realpath(scanned),
      };
    };
    /** PowerShell as Defender has it: it answers a read, and the commands that change it are recorded and refused. */
    const defender = (
      excludedFolders: string[],
      status: { realtime?: boolean; mode?: string } = {},
    ) => {
      const scripts: string[] = [];
      const powershell = (script: string): Promise<string> => {
        scripts.push(script);
        if (/(Set|Add|Remove)-MpPreference/.test(script))
          return Promise.reject(new Error("a change was asked for"));
        return Promise.resolve(
          JSON.stringify({
            realtime: status.realtime ?? true,
            fileOpening: true,
            behaviour: true,
            scripts: true,
            excludedFolders,
            mode: status.mode ?? "Normal",
            reportedFileOpening: true,
            reportedBehaviour: true,
          }),
        );
      };
      return { scripts, scanner: windowsScanner(powershell) };
    };
    const asked = (...flags: string[]): Plan => ({
      ...parsedPlan(["--scanner-folders", ...flags], {}).plan,
      repeats: 2,
    });
    const never = () => Promise.reject(new Error("nothing should be run"));
    const noChange = (scripts: readonly string[]) => {
      assert.ok(scripts.length > 0, "the scanner was read");
      assert.deepEqual(
        scripts.filter((script) =>
          /(Set|Add|Remove)-MpPreference/.test(script),
        ),
        [],
      );
    };

    it("refuses, with nothing run and nothing changed, a scanner it cannot read, a list hidden from a shell that is not an administrator's, an empty list, a folder not in the list, and two folders in the same state", async () => {
      const { base, left, scanned } = await places();
      const ask = (
        reading: Pick<Scanner, "read">,
        flags: string[] = [],
        tmp?: string,
      ) =>
        foldersCompared(asked(...flags), () => undefined, {
          scanner: reading,
          once: never,
          ...(tmp !== undefined && { tmp }),
        });
      await assert.rejects(
        ask(windowsScanner(() => Promise.reject(new Error("no powershell")))),
        /could not.*Nothing was changed/,
      );
      const hiddenList = defender([
        "N/A: Must be an administrator to view exclusions",
      ]);
      await assert.rejects(ask(hiddenList.scanner), /administrator PowerShell/);
      const empty = defender([]);
      await assert.rejects(ask(empty.scanner), /no folder is excluded/);
      const listing = defender([left]);
      await assert.rejects(
        ask(listing.scanner, [
          "--folder-excluded",
          scanned,
          "--folder-scanned",
          scanned,
        ]),
        /--folder-excluded .* is not inside any folder Windows Defender leaves alone/,
      );
      await assert.rejects(
        ask(listing.scanner, [
          "--folder-excluded",
          left,
          "--folder-scanned",
          left,
        ]),
        /same state/,
      );
      await assert.rejects(
        ask(listing.scanner, [], left),
        /the temporary folder .* is inside .*same state/,
      );
      for (const used of [hiddenList, empty, listing]) noChange(used.scripts);
      await rm(base, { recursive: true });
    });
  });

  describe("given the files of a pod, counted by what the pod's layout says they are", () => {
    it(
      "counts a real pod's files, statements and bytes as the folder holds them, whichever kinds they are in",
      { skip: "legacy: replaced by #1124" },
      async () => {
        const claimProfiles = await profileOf("first");
        const folder = await mkdtemp(join(tmpdir(), "stored-plain-"));
        scratch.push(folder);
        const pod = await openedAt(join(folder, "pod"), false);
        await pod.import(syntheticPull(20), { claimProfiles });
        await pod.close();
        const stored = await storedIn(join(folder, "pod"), false);
        // The oracle: the pod's files unpacked loose and the folder walked, with no notion of kinds.
        const found: { path: string; bytes: Buffer }[] = [];
        const walk = async (
          at: string,
          root: string,
          into: { path: string; bytes: Buffer }[],
        ): Promise<void> => {
          for (const entry of await readdir(at, { withFileTypes: true }))
            if (entry.isDirectory())
              await walk(join(at, entry.name), root, into);
            else
              into.push({
                path: join(at, entry.name)
                  .slice(root.length + 1)
                  .replaceAll("\\", "/"),
                bytes: await readFile(join(at, entry.name)),
              });
        };
        const loose = join(folder, "loose");
        await unpack(join(folder, "pod"), loose, (await resolved()).layout);
        await walk(loose, loose, found);
        const sum = (pick: (each: Stored["kinds"][StoredKind]) => number) =>
          STORED_KINDS.reduce(
            (total, kind) => total + pick(stored.kinds[kind]),
            0,
          );
        assert.equal(
          sum((each) => each.files),
          found.length,
        );
        assert.equal(
          sum((each) => each.bytes),
          found.reduce((total, { bytes }) => total + bytes.length, 0),
        );
        assert.equal(
          sum((each) => each.statements),
          found
            .filter(({ path }) => !path.startsWith("attachments/"))
            .reduce(
              (total, { bytes }) =>
                total +
                bytes.toString("utf8").split("\n").filter(Boolean).length,
              0,
            ),
        );
        const onDisk: { path: string; bytes: Buffer }[] = [];
        await walk(join(folder, "pod"), join(folder, "pod"), onDisk);
        assert.deepEqual(stored.onDisk.files, onDisk.length);
        assert.ok(
          onDisk.length < found.length / 2,
          `the folder holds ${onDisk.length} files for the pod's ${found.length}`,
        );
        assert.equal(
          stored.kinds.other.files,
          0,
          "every file of a plain pod is placed",
        );
        for (const kind of [
          "records",
          "versions",
          "revisions",
          "acts",
          "views",
          "creation-settings",
        ] as const)
          assert.ok(stored.kinds[kind].files > 0, kind);
        assert.equal(stored.kinds["stored-documents"].files, 1);
        assert.equal(stored.kinds["stored-documents"].statements, 0);
        assert.equal(
          stored.versionLinks,
          stored.kinds.versions.files,
          "a version file states one link to its record",
        );
        assert.ok(stored.podRecords >= stored.kinds.records.files);
        assert.ok(
          stored.podRecords <=
            stored.kinds.records.files + stored.kinds.servers.files,
          "a pod record is a record's file, a server's included",
        );
        assert.equal(
          Object.values(stored.predicates).reduce((a, b) => a + b, 0),
          sum((each) => each.statements),
        );
        assert.ok((stored.database?.file ?? 0) > 0);
        assert.equal(
          (await stat(join(folder, ".answers", "pod", "pod.db"))).size,
          stored.database?.file,
        );
        assert.ok(stored.beside.bytes >= (stored.database?.file ?? 0));
        assert.ok((stored.database?.statements ?? 0) > 0);
        const { tables = 0, indexes = 0 } = stored.database ?? {};
        assert.ok(tables > 0 && indexes > 0);
        assert.ok(tables + indexes <= (stored.database?.file ?? 0));
        const [first, second] = stored.database?.largest ?? [];
        assert.ok(
          first !== undefined &&
            second !== undefined &&
            first.bytes >= second.bytes,
        );
      },
    );
  });

  describe("given the counts of a pod written as rows", () => {
    it("names every row as the result schema takes it, once, and leaves no kind out", () => {
      const rows = rowsOfHeld();
      assert.ok(rows.length > 40);
      assert.deepEqual(
        rows.filter((row) => refused(row) !== undefined),
        [],
      );
      assert.equal(new Set(rows.map(({ name }) => name)).size, rows.length);
      assert.ok(rows.every(({ kind }) => kind === "output"));
      const value = (name: string) =>
        rows.find((row) => row.name === `stored-synthea-10y/${name}`)?.value;
      for (const kind of STORED_KINDS) {
        assert.notEqual(value(`files/${kind}`), undefined, kind);
        assert.notEqual(value(`statements/${kind}`), undefined, kind);
        assert.notEqual(value(`bytes/${kind}`), undefined, kind);
      }
      assert.equal(value("files/all"), 41);
      assert.equal(value("statements/all"), 1000);
      assert.equal(value("bytes/all"), 10485760);
      assert.equal(value("count/entries"), 647);
      assert.equal(value("count/pod-records"), 10);
      assert.equal(value("count/version-links"), 10);
      assert.equal(value("statements/versions"), 600);
      assert.equal(value("predicates/cascade"), 700);
      assert.equal(value("database/file"), 2097152);
      assert.equal(value("bytes/in-4k-blocks"), 12582912);
      assert.equal(
        rows.find((row) => row.name.endsWith("bytes/versions"))?.unit,
        "By",
      );
    });
  });

  interface Entry {
    fullUrl: string;
    resource: {
      resourceType: string;
      id: string;
      category?: { coding: { code: string }[] }[];
      meta?: { versionId?: string; lastUpdated?: string };
      valueQuantity?: { value: number };
      effectiveDateTime?: string;
      issued?: string;
    };
  }
  interface Bundled {
    resourceType: "Bundle";
    entry: Entry[];
  }
  const DAY = 86_400_000;
  /**
   * A Bundle of a patient, 45 Observations (every third with no number; of the others, 6 vital signs, which the pod does not keep
   * as records, and 24 laboratory results) and a Condition.
   */
  const bundleOf = (): Bundled => ({
    resourceType: "Bundle",
    entry: [
      {
        fullUrl: "https://h.invalid/fhir/Patient/p1",
        resource: { resourceType: "Patient", id: "p1" },
      },
      ...Array.from({ length: 45 }, (_, n): Entry => {
        const id = `o${n}`;
        return {
          fullUrl: `https://h.invalid/fhir/Observation/${id}`,
          resource: {
            resourceType: "Observation",
            id,
            category: [
              {
                coding: [{ code: n % 5 === 4 ? "vital-signs" : "laboratory" }],
              },
            ],
            meta: {
              versionId: "1",
              lastUpdated: `2017-02-${String(10 + (n % 10))}T07:29:38.825Z`,
            },
            effectiveDateTime: "2017-02-13T07:29:38+00:00",
            issued: "2017-02-13T07:29:38.825+00:00",
            ...(n % 3 !== 2 && { valueQuantity: { value: 5 + n } }),
          },
        };
      }),
      {
        fullUrl: "https://h.invalid/fhir/Condition/c1",
        resource: { resourceType: "Condition", id: "c1" },
      },
    ],
  });
  const numbered = (bundle: Bundled) =>
    bundle.entry.flatMap(({ resource }, at) =>
      resource.resourceType === "Observation" &&
      resource.valueQuantity !== undefined &&
      resource.category?.[0]?.coding[0]?.code === "laboratory"
        ? [at]
        : [],
    );

  describe("given a Bundle that is imported again with ten of its source entries changed", () => {
    it("changes exactly ten laboratory Observations that carry a number, spread evenly through the Bundle, each in its value, version and change time and nothing else, and leaves the Bundle it was given as it was", () => {
      const bundle = bundleOf();
      const before = structuredClone(bundle);
      const edited = changedBundle(bundle);
      assert.deepEqual(bundle, before, "the given Bundle is not touched");
      const after = edited.bundle as Bundled;
      assert.equal(after.entry.length, bundle.entry.length);
      const differing = after.entry.flatMap((entry, at) =>
        JSON.stringify(entry) === JSON.stringify(bundle.entry[at]) ? [] : [at],
      );
      const eligible = numbered(bundle);
      assert.equal(eligible.length, 24, "the vital signs are left out");
      assert.equal(CHANGED_ENTRIES, 10);
      assert.deepEqual(
        differing,
        Array.from(
          { length: CHANGED_ENTRIES },
          (_, i) =>
            eligible[Math.floor((i * eligible.length) / CHANGED_ENTRIES)],
        ),
      );
      for (const at of differing) {
        const was = bundle.entry[at]?.resource as Entry["resource"];
        const now = (after.entry[at] as Entry).resource;
        assert.equal(
          now.valueQuantity?.value,
          (was.valueQuantity?.value ?? 0) + 1,
        );
        assert.equal(now.meta?.versionId, "2");
        assert.equal(
          Date.parse(now.meta?.lastUpdated ?? "") -
            Date.parse(was.meta?.lastUpdated ?? ""),
          DAY,
        );
        assert.deepEqual(
          {
            ...now,
            valueQuantity: was.valueQuantity,
            meta: was.meta,
          },
          was,
          "nothing but those three fields differs",
        );
        assert.equal(
          (after.entry[at] as Entry).fullUrl,
          bundle.entry[at]?.fullUrl,
        );
      }
      assert.equal(edited.changed, 10);
      assert.equal(edited.added, 0);
    });
  });

  describe("given the jobs of every day", () => {
    it("writes rows the result schema takes, with a sentence of the job's own for its total", () => {
      assert.deepEqual(
        rowsOfJobs().flatMap((row) => refused(row) ?? []),
        [],
      );
      assert.match(
        explain("reimport-identical-synthea-10y/total") ?? "",
        /same file/i,
      );
      assert.match(
        explain("reopen-after-kill-synthea-10y/total") ?? "",
        /stopped|closed/i,
      );
    });
  });

  describe("given every query of the vocabulary asked of one pod on both engines", () => {
    const rows = rowsOfQueries();
    const at = (name: string) =>
      rows.find((row) => row.name === `each-query-synthea-10y/${name}`);

    it("writes the time of each engine, its rows with a fingerprint, whether they agree, and the query that ran past its limit, under the name of the query's file", () => {
      assert.deepEqual(
        rows.filter((row) => refused(row) !== undefined),
        [],
      );
      assert.equal(new Set(rows.map(({ name }) => name)).size, rows.length);
      const lab = "questions-pod-my-lab-results.rq";
      assert.equal(at(`sparql/${lab}`)?.value, 1.8);
      assert.equal(at(`sparql/${lab}`)?.kind, "clock");
      assert.equal(at(`sql/${lab}`)?.value, 0.036);
      assert.equal(at(`page/${lab}`)?.value, 0.004);
      assert.equal(at(`rows/${lab}`)?.value, 8100);
      assert.equal(at(`rows/${lab}`)?.kind, "output");
      assert.match(at(`rows/${lab}`)?.sha256 ?? "", /^[0-9a-f]{64}$/);
      assert.equal(at(`equal/${lab}`)?.value, 1);
      assert.equal(
        at("equal/questions-pod-what-each-folder-holds.rq")?.value,
        0,
      );
      assert.equal(at("sql/views-lab-results.rq")?.value, 0.2);
      // A query with no .sql has its reference time and rows and no SQL row and no verdict.
      assert.equal(at("sparql/derivations-records.rq")?.value, 0.8);
      assert.equal(at("sql/derivations-records.rq"), undefined);
      assert.equal(at("equal/derivations-records.rq"), undefined);
      // The one over its limit says so, in the schema's form: seconds, an output.
      const over = at("timeout/questions-pod-what-each-folder-holds.rq");
      assert.equal(over?.value, 60);
      assert.equal(over?.unit, "s");
      assert.equal(over?.kind, "output");
      assert.equal(at(`timeout/${lab}`), undefined);
      // A query the pod's database cannot run is counted, says why, and is left without a time.
      assert.equal(at("sparql/tables-agreement.rq"), undefined);
      assert.equal(at("not-run/tables-agreement.rq")?.value, 1);
      assert.match(
        at("not-run/tables-agreement.rq")?.extra ?? "",
        /reference tables/,
      );
      assert.match(
        at(`sparql/${lab}`)?.extra ?? "",
        /questions\/pod\/My lab results\.rq$/,
      );
      assert.equal(at("reference-load")?.value, 0.9);
      assert.equal(at("database-load")?.value, 1.4);
      assert.equal(at("count/queries")?.value, 6);
      assert.equal(at("count/with-sql")?.value, 3);
      assert.equal(at("count/without-sql")?.value, 3);
      assert.equal(at("count/not-run")?.value, 1);
    });

    const queries$ = (name: string) =>
      import(
        pathToFileURL(
          fileURLToPath(
            new URL(`../../../../scripts/${name}`, import.meta.url),
          ),
        ).href
      ) as Promise<{
        queriesKeys(file: object): string[];
        queriesOf(
          file: object,
          key: string,
        ):
          | {
              lines: { id: string; text: string }[];
              queries: { name: string; sparql?: number; sql?: number }[];
            }
          | undefined;
        queriesHtml(page: object, options?: object): string;
      }>;
    it("says that the reference engine itself failed on a query, as that and not as a SQL version that gave no answer or a query not asked", async () => {
      const { queriesOf, queriesHtml } = await queries$("perf-queries.mjs");
      const failedOn = file(
        rowsOfQueries("synthea-10y", {
          ...heldQueries(),
          queries: [
            {
              rq: "views/lab-results.rq",
              kind: "view",
              records: 0,
              hasSql: true,
              why: "the reference engine failed: out of memory",
            },
          ],
        }),
      );
      const rows = failedOn.results as { name: string; extra?: string }[];
      assert.equal(
        rows.some(({ name }) => name.includes("/equal/views-lab-results.rq")),
        false,
        "no verdict on a SQL version that was never compared",
      );
      const page = queriesOf(failedOn, "synthea-10y") as unknown as {
        lines: { id: string; text: string }[];
      };
      assert.equal(
        page.lines.some((line) => line.id === "failed"),
        false,
        "not a SQL version that gave no answer",
      );
      assert.match(
        page.lines.find((line) => line.id === "reference-failed")?.text ?? "",
        /1 query failed on the reference engine: lab-results/,
      );
      const html = queriesHtml(page, { heading: "" });
      assert.match(html, /the reference engine failed: out of memory/);
      assert.doesNotMatch(html, /not asked: the reference engine failed/);
    });
  });
});
