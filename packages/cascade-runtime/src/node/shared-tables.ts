import { readdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Files } from "@cascade-runtime/runtime";
import { FolderFiles } from "@cascade-runtime/runtime/node";
import { BUILDING } from "./version-databases.js";

/** The environment variable that names the folder of the shared tables, for an app or a test that keeps its own. */
export const TABLES_STORE = "CASCADE_TABLES_STORE";

/** How old a file left being written is before it is removed. */
const STALE_MS = 24 * 60 * 60 * 1000;

/** What a file being written is called until it is renamed over its name (see `FolderFiles`). */
const WRITING = /\.\d+\.\d+\.writing$/;

interface Where {
  /** The folder the app or the caller names; it wins over the variable and the system's default. */
  readonly configured?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
}

/**
 * The folder the reference tables' version files are kept in, one for every pods folder of the user: the one named,
 * else the one `CASCADE_TABLES_STORE` names, else the system's folder for an app's local data. A relative folder is made
 * absolute against the process's own folder, as `configureTables`' is.
 * Local, not roaming, and not a cache the system may empty: the files are large and can be rebuilt, but not by every login. A sandboxed macOS
 * app's home is its container, so the folder is the app's own.
 */
export function tablesStoreFolder({
  configured,
  env = process.env,
  platform = process.platform,
  home = homedir(),
}: Where = {}): string {
  if (configured !== undefined && configured !== "") return resolve(configured);
  const named = env[TABLES_STORE];
  if (named !== undefined && named !== "") return resolve(named);
  const own = join("cascade-runtime", "tables");
  if (platform === "win32")
    return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), own);
  if (platform === "darwin")
    return join(home, "Library", "Application Support", own);
  const data = env.XDG_DATA_HOME;
  return join(
    data !== undefined && isAbsolute(data)
      ? data
      : join(home, ".local", "share"),
    own,
  );
}

const opened = new Map<string, Files>();

/**
 * The files of the shared folder, one object for each folder in the process. The first of a folder also removes what a
 * process that died left being written in it more than a day ago.
 */
export function sharedTables(folder: string): Files {
  let found = opened.get(folder);
  if (found === undefined) {
    found = namingTheStore(new FolderFiles(folder), folder);
    opened.set(folder, found);
    void removeStaleTemporaries(folder).catch(() => undefined);
  }
  return found;
}

/**
 * The files, but a write that Node's permission model refuses in the folder fails saying what to do, not with the
 * bare `ERR_ACCESS_DENIED` from deep in the tables: an app run with `--permission` names a store it may write.
 */
function namingTheStore(files: Files, folder: string): Files {
  return new Proxy(files, {
    get(target, property) {
      const member = Reflect.get(target, property, target) as unknown;
      if (typeof member !== "function") return member;
      return async (...args: unknown[]): Promise<unknown> => {
        try {
          return await (member as (...each: unknown[]) => unknown).apply(
            target,
            args,
          );
        } catch (error) {
          const { code, permission } = error as {
            code?: unknown;
            permission?: unknown;
          };
          if (code === "ERR_ACCESS_DENIED" && permission === "FileSystemWrite")
            throw new Error(
              `The reference tables' store ${folder} is not writable under Node's permission model. Name a store the app may write: set ${TABLES_STORE} or configureTables({ store }) to a folder inside one \`--allow-fs-write\` allows, and allow reads there too.`,
              { cause: error },
            );
          throw error;
        }
      };
    },
  });
}

/** Removes from the folder each file left being written more than a day before `now`; nothing else. */
export async function removeStaleTemporaries(
  folder: string,
  now = Date.now(),
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return;
  }
  await Promise.all(
    names
      .filter((name) => WRITING.test(name) || BUILDING.test(name))
      .map(async (name) => {
        const path = join(folder, name);
        try {
          if (now - (await stat(path)).mtimeMs > STALE_MS)
            await rm(path, { force: true });
        } catch {
          // Another process removed it, or is renaming it.
        }
      }),
  );
}
