// The tests that compare this repository's copies with the cascade-vocabulary beside it, which that repository's own
// check runs before a merge: `npm run test:vocabulary`. A test that is renamed fails here, where `node --test` would
// leave it out and pass.
import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync } from "node:fs";
import process from "node:process";

const FILES = [
  ...["api", "reply", "guide"].map(
    (name) => `packages/cascade-runtime/dist/test/${name}.test.js`,
  ),
  ...[
    "naming-vectors",
    "short-references",
    "words",
    "snapshots",
    "references",
  ].map((name) => `packages/runtime/dist/test/${name}.test.js`),
];

const missing = FILES.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`No such test: ${missing.join(", ")}`);
  process.exit(1);
}
const { status } = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=3", ...FILES],
  { stdio: "inherit" },
);
process.exit(status ?? 1);
