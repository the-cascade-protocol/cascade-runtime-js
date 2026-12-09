import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore } from "./index.js";

/** The layout's SQL, as the package ships it. */
export function layoutSql(): string {
  return readFileSync(
    fileURLToPath(new URL("../../sql/layout.sql", import.meta.url)),
    "utf8",
  );
}

/** A new store in the file at `path`, or in memory for `:memory:`. */
export function newPodStore(path = ":memory:"): PodStore {
  return PodStore.made(openDatabase(path), layoutSql());
}
