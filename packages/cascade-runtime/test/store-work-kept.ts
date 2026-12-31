import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DATASETS } from "./perf-data.js";
import { FIRST, pullOfShape, type Shape } from "./store-shapes.js";
import type { Measured } from "./store-work.js";

const kept = (name: string) =>
  fileURLToPath(new URL(`../../test/store-work/${name}`, import.meta.url));

/** What each statement cost on main. */
export const COUNTS = kept("counts.tsv");
/** How Node's build of SQLite planned each statement on main. */
export const PLANS = kept("plans.tsv");
/** How many files an encrypted pod's acts wrote on main. */
export const FILES = kept("files.json");
/** The commits of the vocabulary and the adapters the counts were taken at, by repository. */
export const COMMITS = kept("commits.json");
/** What a large pod of each shape measured of its tables. */
export const STATISTICS = kept("statistics.json");

/** The size of the pods the kept statistics are of. */
export const LARGE = 6_000;

export interface KeptStatistics {
  /** What they were taken of (`statisticsDigest`). */
  readonly digest: string;
  readonly shapes: Readonly<Record<Shape, Measured>>;
}

export const readStatistics = (): KeptStatistics =>
  JSON.parse(readFileSync(STATISTICS, "utf8")) as KeptStatistics;

const source = (path: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../pod-store/${path}`, import.meta.url)),
    "utf8",
  );

/** A digest of what the kept statistics are taken of: the schema, how it is measured, and the shapes; no comment counts. */
export async function statisticsDigest(): Promise<string> {
  const hash = createHash("sha256");
  for (const path of ["sql/layout.sql", "sql/derived.sql", "src/measure.ts"])
    hash.update(
      source(path)
        .replace(
          path.endsWith(".sql") ? /--.*$/gm : /\/\*[^]*?\*\/|\/\/.*$/gm,
          "",
        )
        .replace(/\s+/g, " "),
    );
  for (const shape of ["prescriptions", "results", "one code"] as const)
    for (const [name, bytes] of await pullOfShape(shape, 400))
      hash.update(name).update(bytes);
  hash.update(`${DATASETS["synthea-lifetime"].sha256} ${FIRST} ${LARGE}`);
  return hash.digest("hex");
}
