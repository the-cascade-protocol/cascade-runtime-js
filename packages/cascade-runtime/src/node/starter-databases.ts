import { readdir } from "node:fs/promises";
import { fileStem, MemoryFiles } from "@cascade-runtime/runtime";
import { FolderFiles } from "@cascade-runtime/runtime/node";
import { currentOf, DATABASE, Tables, type TablesOptions } from "../tables.js";
import {
  closeVersionDatabases,
  versionDatabases,
} from "./version-databases.js";

/**
 * Builds into `folder`, beside the starter copies in it, the database of each version they carry, named as the shared
 * folder names it and checked as a build there is, so the package's versions are read where it is installed. Every
 * database this process holds is closed once they are built. Their file names, sorted; a version left without one is
 * an error.
 */
export async function writeStarterDatabases(
  options: Pick<TablesOptions, "vocabulary" | "newStore">,
  folder: string,
): Promise<string[]> {
  const tables = new Tables({
    ...options,
    files: new MemoryFiles("urn:cascade:starter-databases/"),
    feeds: [],
    starter: new FolderFiles(folder),
    databases: versionDatabases(folder),
  });
  try {
    await tables.start();
  } finally {
    closeVersionDatabases();
  }
  const built = (await readdir(folder))
    .filter((name) => name.endsWith(DATABASE))
    .sort();
  const missing = currentOf(await tables.references()).filter(
    (version) =>
      !built.some((name) => name.startsWith(`${fileStem(version)}.`)),
  );
  if (missing.length > 0)
    throw new Error(
      `the starter copies give no database of ${missing.join(", ")}`,
    );
  return built;
}
