import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Files, Refusal } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore, Reads } from "./index.js";
import { type EntriesRead, entriesRead } from "./conformance.js";
import {
  type Kept,
  keptBy,
  keptOn,
  type StoreInputs,
  noteKept,
  type StoreShelf,
  type StoreSql,
} from "./kept.js";

export * from "./calls.js";
export * from "./conformance.js";
export * from "./entries.js";
export * from "./entry-rows.js";
export type { Kept, StoreCalls } from "./kept.js";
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

/** Writes the clinical folder `Reads.clinical` gives into `folder`, one JSON file per kind; returns the files' names. */
export function writeClinical(store: PodStore, folder: string): string[] {
  mkdirSync(folder, { recursive: true });
  const files = new Reads(store.db).clinical();
  for (const [name, records] of files)
    writeFileSync(
      join(folder, name),
      `${JSON.stringify(records, null, 2)}
`,
    );
  return [...files.keys()];
}

/** A digest of the package's compiled files, read once: the build a kept store was made by. */
let builtBy: string | undefined;
function build(): string {
  if (builtBy === undefined) {
    const folder = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(folder)
      .filter((name) => name.endsWith(".js"))
      .sort();
    builtBy = bytesToHex(
      sha256(
        utf8ToBytes(
          files
            .map(
              (name) => `${name}|${readFileSync(join(folder, name), "utf8")}`,
            )
            .join("|"),
        ),
      ),
    );
  }
  return builtBy;
}

/** The store's SQL and the build that works it out, read once. */
const sqlOf = (): StoreSql => ({
  layout: layoutSql(),
  derived: derivedSql(),
  build: build(),
});

/** A store's file and the two a connection in write-ahead mode keeps beside it. */
const withLogs = (path: string): string[] => [
  path,
  `${path}-wal`,
  `${path}-shm`,
];

/**
 * Refuses a store's file, or a log of it, that is a symbolic link, as a pod's other files refuse one (`FolderFiles`'
 * `refuseLinks`): SQLite would read and write whatever it points at, outside the folder kept beside the pod.
 */
function refusingLinks(path: string): void {
  for (const each of withLogs(path)) {
    let link = false;
    try {
      link = lstatSync(each).isSymbolicLink();
    } catch {
      // Not there.
    }
    if (link)
      throw new Refusal(
        `${basename(each)} is a link: the store kept beside a pod is never read or written through one.`,
      );
  }
}

/** Where Node keeps a store: in a file. */
const fileShelf: StoreShelf = {
  async open(path, by, revision) {
    refusingLinks(path);
    if (!existsSync(path)) return undefined;
    let db: ReturnType<typeof openDatabase> | undefined;
    try {
      db = openDatabase(path);
      const store = PodStore.reopened(db, layoutSql());
      if (keptBy(store, by, revision)) {
        db.exec("PRAGMA synchronous=OFF");
        return store;
      }
    } catch {
      // A file that is no store this runtime kept, or one a session left without closing it, is made again.
    }
    // Closed before it is removed: a handle left open is what Windows refuses to remove under.
    try {
      db?.close();
    } catch {
      // Already closed.
    }
    try {
      for (const each of withLogs(path)) rmSync(each, { force: true });
    } catch {
      // Another open of the pod has the file: Windows refuses to remove an open file.
      return "held";
    }
    return undefined;
  },
  make(path) {
    if (path === undefined) return newPodStore();
    refusingLinks(path);
    mkdirSync(dirname(path), { recursive: true });
    const store = newPodStore(path);
    store.db.exec("PRAGMA synchronous=OFF");
    return store;
  },
  async keep(store, _path, by, revision) {
    noteKept(store, by, revision);
    store.db.close();
  },
};

/**
 * A store kept beside a pod, for `openPod`'s `store` option: every file of the pod a build loads taken in when it opens, then
 * every file a step writes as the step writes it; read for what the pod holds of the records a step names, and by the
 * store's calls. Given `beside`, the store is kept in its file between sessions: one kept at the pod's revision now is
 * opened as it is, and any other is made again from the pod's files. Without it the store is in memory.
 */
export function keptStore(
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside: { readonly path: string; revision(): Promise<string> } | undefined,
  inputs: StoreInputs,
): Promise<Kept> {
  return keptOn(fileShelf, sqlOf(), pod, address, beside, inputs);
}

/** The conformance command's reading of a replayed pod's entries, from a store in memory (#1124). */
export function conformanceEntries(
  pod: Pick<Files, "read">,
  address: string,
  paths: readonly string[],
  lens?: Parameters<typeof entriesRead>[4],
  under?: Parameters<typeof entriesRead>[5],
): Promise<EntriesRead> {
  return entriesRead(() => newPodStore(), pod, address, paths, lens, under);
}
