import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore } from "./index.js";

export * from "./calls.js";
export * from "./entries.js";
export * from "./entry-rows.js";
export * from "./pod-index.js";

function sql(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../sql/${name}`, import.meta.url)),
    "utf8",
  );
}

/** The layout's SQL, as the package ships it. */
export function layoutSql(): string {
  return sql("layout.sql");
}

/** The tables and views of what the store works out, as the package ships them. */
export function derivedSql(): string {
  return sql("derived.sql");
}

/** A new store in the file at `path`, or in memory for `:memory:`, with the tables of what it works out. */
export function newPodStore(path = ":memory:"): PodStore {
  const store = PodStore.made(openDatabase(path), layoutSql());
  store.db.exec(derivedSql());
  return store;
}
