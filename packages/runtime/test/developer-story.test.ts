import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, describe, it } from "node:test";
import { promisify } from "node:util";
import { packed, vocabularyOf } from "../src/node/components.js";
import { localVocabulary } from "../src/node/runtime.js";
import { ROOT } from "./vocabulary.js";

const FIRST_EXPORT =
  "conformance/alex-rivera/scripted-input/alex/downloads/x-e2/apple_health_export";
const PRIYA_DOWNLOADS =
  "conformance/priya-natarajan/scripted-input/priya/downloads";
/** A folder cascade-runtime's tarball is installed in, beside a copy of the script, to run the installed package. */
const APP =
  process.env.CASCADE_RUNTIME_APP === undefined
    ? undefined
    : resolve(process.env.CASCADE_RUNTIME_APP);

/** The folder the developer story's scripts and downloads are in: the repository's, or the app's copy of it. */
const STORY = APP ?? join(ROOT, "developer-story");

/** A tables store holding one version of a drug products series, so a fresh folder reads it without the feed. */
const DRUG_PRODUCTS = join(
  ROOT,
  "packages",
  "runtime",
  "test",
  "drug-products",
);

/** A row the script printed: a string for each column, an array of strings for each list column. */
type StoryRow = Record<string, string | readonly string[]>;

/**
 * What the script printed, run from a fresh folder, or the app's, on the arguments; its pod is removed after. The
 * folder starts with `tables` as its `.tables/`, the app's too, removed after.
 */
async function printedBy(
  script: string,
  pod: string,
  downloads: readonly string[],
  tables?: string,
): Promise<string> {
  const folder = APP ?? (await mkdtemp(join(tmpdir(), "developer-story-")));
  if (tables !== undefined)
    await cp(tables, join(folder, ".tables"), { recursive: true });
  if (APP === undefined)
    await writeFile(
      join(folder, "cascade-runtime.json"),
      JSON.stringify({ tables: { checkOnOpen: false } }),
    );
  const permissions =
    APP === undefined
      ? []
      : [
          "--permission",
          `--allow-fs-read=${APP}`,
          `--allow-fs-write=${APP}`,
          "--allow-worker",
          // The store is SQLite, a native addon.
          "--allow-addons",
        ];
  // An app under the permission model names a tables store inside the folder it may write, as the guide says; a fresh
  // one for each run, so no run reads what another built.
  const store =
    APP === undefined ? undefined : await mkdtemp(join(APP, ".tables-store-"));
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [...permissions, join(STORY, script), ...downloads],
      {
        cwd: folder,
        timeout: 120_000,
        maxBuffer: 64 * 1024 * 1024,
        env:
          store === undefined
            ? process.env
            : { ...process.env, CASCADE_TABLES_STORE: store },
      },
    ).catch((error: { stderr?: string; code?: unknown; signal?: unknown }) => {
      throw new Error(
        `the script stopped (code ${String(error.code)}, signal ${String(error.signal)}): ${error.stderr || String(error)}`,
      );
    });
    return stdout;
  } finally {
    if (store !== undefined) {
      await rm(store, { recursive: true, force: true });
      // What this run held is in the store just removed: the next run's fresh store holds nothing of it.
      await rm(join(folder, ".tables"), { recursive: true, force: true });
    }
    await rm(APP === undefined ? folder : join(APP, pod), {
      recursive: true,
      force: true,
    });
  }
}

/** Each row the script printed, a line of JSON each. */
async function story(
  script: string,
  pod: string,
  downloads: readonly string[],
  tables?: string,
): Promise<StoryRow[]> {
  return (await printedBy(script, pod, downloads, tables))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => {
          assert.ok(
            typeof value === "string" ||
              (Array.isArray(value) &&
                value.every((each) => typeof each === "string")),
            `?${column} is neither a string nor an array of strings`,
          );
          return [column, value as string | readonly string[]];
        }),
      ),
    );
}

/** Each row as one string, its columns in name order, so two answers compare as multisets. */
function multiset(rows: readonly Record<string, unknown>[]): string[] {
  return rows
    .map((row) =>
      JSON.stringify(
        Object.entries(row).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    )
    .sort();
}

/** The vocabulary the kits are in: the checkout's, or the installed package's. */
async function kits() {
  return APP === undefined
    ? localVocabulary(ROOT)
    : vocabularyOf(
        await packed(
          join(APP, "node_modules", "cascade-runtime", "components"),
        ),
      );
}

/** The allergies Alex's first export holds, all active, as the get-started page names them. */
const ALEX_ALLERGIES = ["Codeine", "Latex", "Penicillin G", "Sulfamethoxazole"];

const LISINOPRIL = {
  medication: "lisinopril 10 MG Oral Tablet",
  sources: "2",
};
const AMLODIPINE = {
  medication: "amlodipine 5 MG Oral Tablet",
  sources: "1",
};

/**
 * The scripts the README and the get-started page walk a developer through, run as that developer runs them: from a
 * folder outside the repository, on a kit's downloads, with the real adapters.
 */
describe("The developer story's scripts, run from a fresh folder · developer-story/allergies.mjs, developer-story/medications.mjs, developer-story/first.mjs", () => {
  describe("when `allergies.mjs` is run on Alex's first export", () => {
    let printed: StoryRow[];

    before(async () => {
      const { files } = await kits();
      printed = await story("allergies.mjs", "alex-pod", [
        join(files.folder, FIRST_EXPORT),
      ]);
    });

    it("prints each active allergy the export holds once, each with a source", (t) => {
      for (const row of printed) t.diagnostic(JSON.stringify(row));
      assert.deepEqual(
        printed.map(({ allergy }) => allergy).sort(),
        ALEX_ALLERGIES,
      );
      assert.ok(printed.every(({ sources }) => Number(sources) > 0));
    });
  });

  describe("when `first.mjs`, the get-started page's script, is run on Alex's sample export", () => {
    let printed: string;

    before(async () => {
      printed = await printedBy("first.mjs", "pods", []);
    });

    it("prints one source, Meridian Health System", (t) => {
      t.diagnostic(printed);
      assert.deepEqual(
        [...printed.matchAll(/^\s+name: '(.+)',$/gm)].map(([, name]) => name),
        ["Meridian Health System"],
      );
    });

    it("prints Codeine, Latex, Penicillin G and Sulfamethoxazole, each with a source", () => {
      const allergies = [
        ...printed.matchAll(/^([^\s:][^:\n]*): .*, (\d+) sources\r?$/gm),
      ].map(([, allergen, sources]) => ({ allergen, sources }));
      assert.deepEqual(
        allergies.map(({ allergen }) => allergen).sort(),
        ALEX_ALLERGIES,
      );
      for (const { allergen, sources } of allergies)
        assert.ok(Number(sources) > 0, allergen);
    });
  });

  /**
   * The lisinopril of Priya's FHIR export and of her C-CDA summary is one entry: a README script reaches rule P2.
   * @rule conformance/priya-natarajan/priya-natarajan.feature P2
   */
  describe("when `medications.mjs` is run on Priya's export and her health summary", () => {
    let printed: StoryRow[];
    const medication = ({ medication, sources }: StoryRow) => ({
      medication,
      sources,
    });

    before(async () => {
      const { files } = await kits();
      printed = await story(
        "medications.mjs",
        "priya-pod",
        [
          join(files.folder, PRIYA_DOWNLOADS, "x-e2", "apple_health_export"),
          join(
            files.folder,
            PRIYA_DOWNLOADS,
            "kestrel-harbor-health-summary.xml",
          ),
        ],
        DRUG_PRODUCTS,
      );
    });

    it("prints an entry for every row, and no entry twice", (t) => {
      for (const row of printed) t.diagnostic(JSON.stringify(row));
      assert.ok(
        printed.every((row) => row.entry !== undefined),
        "a row names no ?entry",
      );
      assert.equal(
        new Set(printed.map((row) => row.entry)).size,
        printed.length,
        "two rows name one entry",
      );
    });

    it("prints lisinopril once, from two sources", () => {
      assert.deepEqual(
        printed
          .filter((row) => row.medication === LISINOPRIL.medication)
          .map(medication),
        [LISINOPRIL],
      );
    });

    it("prints amlodipine once, from one source, and no other medication", () => {
      assert.deepEqual(
        multiset(printed.map(medication)),
        multiset([LISINOPRIL, AMLODIPINE]),
      );
    });
  });
});
