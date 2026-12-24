import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { link, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { Database } from "@cascade-runtime/runtime";
import { openReadOnly } from "@cascade-runtime/runtime/node";
import { databaseDerivation } from "../tables/derived-names.js";
import { DATABASE } from "../tables/starter.js";
import {
  type BuildInputs,
  DATABASE_FORMAT,
  rowsHeld,
  type VersionDatabases,
} from "../tables/version-database.js";
import type { BuildAnswer, BuildRequest } from "./version-build-worker.js";

/** What a version's database is called while it is being built, beside the name it is renamed to. */
export const BUILDING = /\.tmp-\d+-[\da-f]+$/;

/** Every connection this process holds, closed as it exits so that a folder it read can be removed. */
const held = new Set<Database>();
let closingOnExit = false;

function hold(db: Database): Database {
  held.add(db);
  if (!closingOnExit) {
    closingOnExit = true;
    process.prependOnceListener("exit", closeVersionDatabases);
  }
  return db;
}

/** Closes a database this process holds and forgets it. */
function release(db: Database | undefined): void {
  if (db === undefined || !held.delete(db)) return;
  db.close();
}

/**
 * Closes every version's database the process holds and forgets them, so that their folders can be removed (Windows
 * refuses to remove an open file): what a process does as it exits, and a test before it removes its folder. A
 * `Tables` that read them reads nothing more from them.
 */
export function closeVersionDatabases(): void {
  for (const each of held) each.close();
  held.clear();
  inFolders.clear();
}

/** The builds, one at a time in the process: a version's rows are held whole while it is built. */
let building: Promise<unknown> = Promise.resolve();

/** Builds a version's database at `path` in a worker thread, which ends with the build. */
function built(request: BuildRequest): Promise<number> {
  const run = building.then(
    () =>
      new Promise<number>((resolve, reject) => {
        const worker = new Worker(
          new URL("./version-build-worker.js", import.meta.url),
          {
            workerData: request,
            transferList: [request.text.buffer as ArrayBuffer],
          },
        );
        let answered = false;
        worker.once("message", (answer: BuildAnswer) => {
          answered = true;
          if ("rows" in answer) resolve(answer.rows);
          else
            reject(
              new Error(
                `a reference table's database was not built: ${answer.error}`,
              ),
            );
        });
        worker.once("error", reject);
        worker.once("exit", (code) => {
          if (!answered)
            reject(
              new Error(
                `the reference tables' builder exited with code ${code}`,
              ),
            );
        });
      }),
  );
  building = run.catch(() => undefined);
  return run;
}

/**
 * How much of each file's pages a connection keeps, in KiB: a lookup reads a few pages, and the binding's default
 * (16 MB a connection) held about 160 MB more for the 18 versions a package ships.
 */
const PAGE_CACHE_KIB = 2048;

/**
 * The database at `path` opened to read, if it is one of this format, as long as its pages say and holding every row
 * its build read; `"damaged"` when it is anything else, and none when nothing is there. These are cheap, a few
 * milliseconds: `PRAGMA quick_check` took 2.7 s over the 18 versions a package ships. The worker's check before the
 * rename is the once-per-machine one, the rename the marker of it; a page that goes bad after is found by the read that
 * reads it (`SqlReads`), which builds the file again.
 */
function checked(path: string): Database | "damaged" | undefined {
  if (!existsSync(path)) return undefined;
  let db: Database | undefined;
  try {
    db = openReadOnly(path);
    db.exec(`PRAGMA cache_size=-${PAGE_CACHE_KIB}`);
    const format = db
      .prepare("SELECT value FROM meta WHERE key = 'format'")
      .get()?.value;
    const pages =
      Number(db.prepare("PRAGMA page_count").get()?.page_count) *
      Number(db.prepare("PRAGMA page_size").get()?.page_size);
    const { held, read } = rowsHeld(db);
    if (
      format === String(DATABASE_FORMAT) &&
      pages === statSync(path).size &&
      held === read
    )
      return hold(db);
  } catch {
    // Not a database, or one cut short.
  }
  db?.close();
  return "damaged";
}

const codeOf = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | undefined)?.code;

/**
 * Puts the built file at `path` under its name: linked, so that of two processes that built it at once one wins and the
 * other's file is deleted, a file already there being the same version's. A damaged file there is replaced; where it
 * cannot be (another process holds it open), the built file is read where it is, and left for the clean-up of files
 * being built once a day has passed. The path to read.
 */
async function placed(
  building: string,
  path: string,
  damaged: boolean,
): Promise<string> {
  if (damaged)
    try {
      await rm(path, { force: true });
    } catch {
      return building;
    }
  try {
    await link(building, path);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") {
      if (existsSync(path)) {
        await rm(building, { force: true });
        return path;
      }
      try {
        await rename(building, path);
        return path;
      } catch {
        return existsSync(path) ? path : building;
      }
    }
  }
  await rm(building, { force: true }).catch(() => undefined);
  return path;
}

/**
 * The databases of the versions in `folder`, the folder the tables' version files are shared in: `<stem>.<derivation>.sqlite`,
 * built in a worker thread from the version's rows the first time a process on the machine asks for it, into a file
 * of its own (`<name>.tmp-<pid>-<random>`) that is checked, flushed and then linked to its name, and never changed after.
 * A file that does not pass its check, or that a read finds damaged, is built again, never read after. Each is opened once in the process, to read only,
 * and held open until it exits: one object for each pair of folders in the process.
 *
 * Given `installed`, the folder the package carries its versions' databases in, named the same way: a version the
 * shared folder has no good file of is read there, in place, when the file there passes its check. The installed folder
 * is only ever read: a version it lacks, or holds a damaged file of, is built into the shared folder.
 */
export function versionDatabases(
  folder: string,
  installed?: string,
): VersionDatabases {
  const key = `${folder}\0${installed ?? ""}`;
  let found = inFolders.get(key);
  if (found === undefined) {
    found = databasesIn(folder, installed);
    inFolders.set(key, found);
  }
  return found;
}

const inFolders = new Map<string, VersionDatabases>();

/** The stems of the versions the installed folder carries a database of, whatever it was built with. */
function stemsIn(installed: string | undefined): ReadonlySet<string> {
  if (installed === undefined) return new Set();
  try {
    return new Set(
      readdirSync(installed)
        .filter((name) => name.endsWith(DATABASE))
        .map((name) => name.slice(0, name.indexOf("."))),
    );
  } catch {
    return new Set();
  }
}

function databasesIn(
  folder: string,
  installed: string | undefined,
): VersionDatabases {
  const opened = new Map<string, Promise<Database | undefined>>();
  /** The names whose open handle is the installed file: one a read finds damaged is not read there again. */
  const readInPlace = new Set<string>();
  let carried: ReadonlySet<string> | undefined;
  const named = async (stem: string, inputs: BuildInputs): Promise<string> =>
    `${stem}.${await databaseDerivation(inputs)}${DATABASE}`;
  const opening = (
    name: string,
    inputs: BuildInputs,
    rows: () => Promise<Uint8Array | undefined>,
    damaged = false,
  ): Promise<Database | undefined> => {
    const path = join(folder, name);
    const skipInstalled = damaged && readInPlace.has(name);
    readInPlace.delete(name);
    const made = openOrBuild(
      folder,
      path,
      installed === undefined || skipInstalled
        ? undefined
        : join(installed, name),
      inputs,
      rows,
      damaged,
      () => readInPlace.add(name),
    );
    made.then(
      (db) =>
        db === undefined && opened.get(name) === made && opened.delete(name),
      () => opened.get(name) === made && opened.delete(name),
    );
    opened.set(name, made);
    return made;
  };
  return {
    open: async (stem, inputs, rows, damaged = false) => {
      const name = await named(stem, inputs);
      if (damaged) {
        const old = opened.get(name);
        opened.delete(name);
        release(await old?.catch(() => undefined));
        return opening(name, inputs, rows, true);
      }
      return opened.get(name) ?? opening(name, inputs, rows);
    },
    inPlace: (stem) => (carried ??= stemsIn(installed)).has(stem),
  };
}

/**
 * The version's database: the shared folder's file at `path` when it passes its check, else the installed one at
 * `inPlace` when that does, else one built from the rows into the shared folder.
 */
async function openOrBuild(
  folder: string,
  path: string,
  inPlace: string | undefined,
  inputs: BuildInputs,
  rows: () => Promise<Uint8Array | undefined>,
  damaged: boolean,
  readInstalled: () => void,
): Promise<Database | undefined> {
  const there = damaged ? "damaged" : checked(path);
  if (there !== undefined && there !== "damaged") return there;
  const carried = inPlace === undefined ? undefined : checked(inPlace);
  if (carried !== undefined && carried !== "damaged") {
    readInstalled();
    return carried;
  }
  const text = await rows();
  if (text === undefined) return undefined;
  await mkdir(folder, { recursive: true });
  const building = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await built({ path: building, text: new Uint8Array(text), inputs });
  } catch (error) {
    await rm(building, { force: true }).catch(() => undefined);
    throw error;
  }
  const at = await placed(building, path, there === "damaged");
  const db = checked(at);
  if (db === undefined || db === "damaged")
    throw new Error(
      `the reference table's database ${at} does not pass its check once built`,
    );
  return db;
}
