import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkouts,
  findRoot,
  FolderFiles,
} from "@cascade-runtime/runtime/node";
import { partsOf } from "../src/node/resolved.js";

/**
 * A second process of `shared-tables.test`: starts the tables of a pods folder from the starter copies in a folder, into
 * the store named. `node shared-tables-child.js <starter folder> <store> <pods tables folder>`.
 */
const [starter, store, pods] = process.argv.slice(2);
if (starter === undefined || store === undefined || pods === undefined)
  throw new Error("a starter folder, a store and a pods tables folder");
const parts = await partsOf(
  await checkouts(findRoot(dirname(fileURLToPath(import.meta.url)))),
  { starter: new FolderFiles(starter), store, tables: { feeds: [] } },
);
await parts.tablesIn(pods).start();
