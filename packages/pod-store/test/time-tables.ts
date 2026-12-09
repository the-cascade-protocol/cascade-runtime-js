import {
  OxigraphStore,
  References,
  storeMatcherInputs,
} from "@cascade-runtime/runtime";
import { FolderFiles } from "@cascade-runtime/runtime/node";
import { takeTables } from "../src/tables.js";
import { vocabulary } from "./fixtures.js";
import { priyasPod } from "./priyas-pod.js";

/**
 * `node dist/test/time-tables.js <tables folder>`, a tool, not a test: Priya's pod, imported, and how long its store
 * takes to take in a tables folder before a matcher run, every row of every version against only the rows her
 * records' codes find in the current versions, and how many rows each keeps.
 */
const folder = process.argv[2];
if (folder === undefined) {
  console.error("usage: node dist/test/time-tables.js <tables folder>");
  process.exit(2);
}

const newStore = () => new OxigraphStore();

async function timed(scoped: boolean): Promise<void> {
  const { index, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
  const references = await References.of(
    new FolderFiles(folder!),
    "",
    newStore,
    vocabulary.files,
    // As an app opens a pod's tables: N-Triples in canonical order, as a check keeps them.
    { canonical: true },
  );
  const { tables } = storeMatcherInputs(
    references,
    vocabulary.files,
    false,
    scoped ? newStore : undefined,
  );
  const start = performance.now();
  await takeTables(index.store, tables);
  const ms = performance.now() - start;
  const rows = index.store.db
    .prepare("SELECT count(*) AS n FROM reference_row")
    .get()?.["n"];
  console.log(
    `${scoped ? "what the codes find" : "every row"}: ${ms.toFixed(0)} ms, ${String(rows)} rows`,
  );
}

await timed(true);
await timed(false);
