import { readFile } from "node:fs/promises";
import { versionDatabases } from "../src/node/version-databases.js";
import { VersionDatabase } from "../src/tables/version-database.js";

/**
 * A second process of `table-databases.test`: opens a version's database in the folder, built from the N-Triples in a
 * file when there is none, once the test says go on its input, and says how many rows the code finds.
 * `node table-databases-child.js <folder> <stem> <N-Triples file> <inputs as JSON> <code>`.
 */
const [folder, stem, rows, inputs, code] = process.argv.slice(2);
if (
  folder === undefined ||
  stem === undefined ||
  rows === undefined ||
  inputs === undefined ||
  code === undefined
)
  throw new Error("a folder, a stem, a rows file, the inputs and a code");
process.stdout.write("ready\n");
await new Promise((resolve) => process.stdin.once("data", resolve));
const db = await versionDatabases(folder).open(
  stem,
  JSON.parse(inputs) as { uriSpaces: string[]; foundBy: string[] },
  () => readFile(rows),
);
if (db === undefined) throw new Error("no database");
process.stdout.write(
  `${new VersionDatabase(db).lines(new Set([code])).length}\n`,
);
process.exit(0);
