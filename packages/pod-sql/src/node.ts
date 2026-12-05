import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodSql } from "./index.js";

const SQL = fileURLToPath(new URL("../../sql/", import.meta.url));

/** The package's SQL: the table, then each file of views, in the order of their names. */
export function sqlFiles(): string[] {
  return readdirSync(SQL)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(SQL + name, "utf8"));
}

/** A new store in the file at `path`, or in memory for `:memory:`. */
export function newPodSql(path = ":memory:"): PodSql {
  return PodSql.made(openDatabase(path), sqlFiles());
}
