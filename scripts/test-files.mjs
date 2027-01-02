import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import process from "node:process";

/** The describe whose case runs the whole conformance command when no report is named. */
const CONFORMANCE_CASE = "Reporting a conformance run";

/** The longest a test or a hook may run, in milliseconds: 4 times the slowest suite on CI (74.8 s), rounded up, for a slower machine. */
const TEST_TIMEOUT = 300_000;

/** The value of a variable naming a whole number above 0, or `fallback` when it is unset. */
function wholeNumber(env, name, fallback) {
  if (!env[name]) return fallback;
  const value = Number(env[name]);
  if (!Number.isInteger(value) || value < 1)
    throw new Error(`${name} is "${env[name]}", not a whole number above 0`);
  return value;
}

/**
 * The `node --test` options every run of the suite carries, before the ones the caller gave: how many test files run at
 * once (3, or one fewer than the processors if that is less, `CASCADE_TEST_CONCURRENCY` to change it), how long a test or
 * a hook may take (`CASCADE_TEST_TIMEOUT`, in milliseconds), and, unless `CASCADE_CONFORMANCE_REPORT` names a report or the caller names a test name pattern (the skip would win over it and the
 * run would be empty), a skip of the case that would run the conformance command itself. An option the caller names is
 * not given a second time.
 */
export function suiteOptions(
  given = [],
  env = process.env,
  processors = availableParallelism(),
) {
  const options = {
    "--test-concurrency": wholeNumber(
      env,
      "CASCADE_TEST_CONCURRENCY",
      Math.max(1, Math.min(3, processors - 1)),
    ),
    "--test-timeout": wholeNumber(env, "CASCADE_TEST_TIMEOUT", TEST_TIMEOUT),
  };
  const named = (flag) =>
    given.some((option) => option === flag || option.startsWith(`${flag}=`));
  const passed = Object.entries(options)
    .filter(([flag]) => !named(flag))
    .map(([flag, value]) => `${flag}=${value}`);
  if (!env.CASCADE_CONFORMANCE_REPORT && !named("--test-name-pattern"))
    passed.push(`--test-skip-pattern=${CONFORMANCE_CASE}`);
  return passed;
}

/** The compiled test files of every package, from the repository's root, by their path. */
export function compiledTests() {
  const compiled = [];
  const packages = readdirSync("packages", { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of packages) {
    let entries;
    try {
      entries = readdirSync(join("packages", name, "test"), {
        recursive: true,
      });
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    for (const entry of entries.sort()) {
      if (!entry.endsWith(".test.ts")) continue;
      compiled.push(
        join("packages", name, "dist", "test", entry.slice(0, -3) + ".js"),
      );
    }
  }
  return compiled;
}

/**
 * The slowest test files and the seconds each takes on CI, which `partOf` shares out first. A file not named here takes
 * `USUAL` seconds. A time that is off makes one part longer than another; it never leaves a file out.
 */
export const SLOW = {
  "packages/pod-store/dist/test/rules-sparql.test.js": 60,
  "packages/cascade-runtime/dist/test/pod-encryption.test.js": 58,
  "packages/cascade-runtime/dist/test/do-not-take.test.js": 55,
  "packages/pod-store/dist/test/kept-arrivals.test.js": 51,
  "packages/cascade-runtime/dist/test/said-at.test.js": 48,
  "packages/pod-store/dist/test/allergies-called-over.test.js": 41,
  "packages/cascade-runtime/dist/test/allergy-called-over.test.js": 40,
  "packages/pod-store/dist/test/write-by-write.test.js": 40,
  "packages/cascade-runtime/dist/test/newest-document.test.js": 29,
  "packages/pod-store/dist/test/kept.test.js": 27,
  "packages/cascade-runtime/dist/test/match-owed.test.js": 24,
  "packages/runtime/dist/test/sealed-index.test.js": 24,
  "packages/cascade-runtime/dist/test/pod.test.js": 23,
  "packages/pod-store/dist/test/directions.test.js": 23,
  "packages/pod-store/dist/test/medications.test.js": 23,
  "packages/cascade-runtime/dist/test/proposals.test.js": 22,
};

/** The seconds a test file not named in `SLOW` takes, as a rule. */
const USUAL = 3;

/**
 * The files of one part of the suite, `part` written `<which>/<how many>` with the first part 0, as a job of a matrix
 * is numbered (`strategy.job-index` and `strategy.job-total`): each file, the slowest first, goes to the part with the
 * least to do so far. Every file is in exactly one part, one this knows no time of included.
 */
export function partOf(files, part) {
  const [, which, total] = /^(\d+)\/(\d+)$/.exec(part) ?? [];
  if (total === undefined || Number(which) >= Number(total))
    throw new Error(
      `CASCADE_TEST_PART is "${part}", not a part and how many there are, as 0/2 and 1/2`,
    );
  const taking = (path) => SLOW[path.replaceAll("\\", "/")] ?? USUAL;
  const parts = Array.from({ length: Number(total) }, () => ({
    seconds: 0,
    files: [],
  }));
  for (const path of [...files].sort(
    (a, b) => taking(b) - taking(a) || (a < b ? -1 : 1),
  )) {
    const least = parts.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    least.files.push(path);
    least.seconds += taking(path);
  }
  return parts[Number(which)].files;
}
