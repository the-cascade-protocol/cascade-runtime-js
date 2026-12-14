import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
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

/**
 * A new store in the file at `path`, or in memory for `:memory:`, with the tables of what it works out; sealed under
 * `key` when given.
 */
export function newPodStore(path = ":memory:", key?: Uint8Array): PodStore {
  const store = PodStore.made(
    openDatabase(path, key === undefined ? {} : { key }),
    layoutSql(),
  );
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

/** The file a session works on a sealed store in: the kept file is moved there as it opens, and back once it is kept. */
const openName = (path: string): string => `${path}-open`;

/**
 * How a session works on a sealed store: nothing synced, since a store a session stopped in is never kept but made
 * again, and a cache of up to 256 MiB, which holds a large pod's store whole, so that each page is unsealed once and
 * sealed again only when it is written out (a 2,197-entry pod's take and tables: 14.5 s, not 18 to 21 s).
 */
function working(db: ReturnType<typeof openDatabase>): void {
  db.exec("PRAGMA synchronous=OFF; PRAGMA cache_size=-262144");
}

/** Whether the file and its logs are gone: false when one cannot be removed, as Windows refuses for a file held open. */
function removed(path: string): boolean {
  try {
    for (const each of withLogs(path)) rmSync(each, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Where Node keeps an encrypted pod's store: in a file sealed page by page under `key` (`openDatabase`), its log too,
 * with temporary tables in memory, so that nothing of it is ever on disk in the clear. A session works on it under
 * another name, moved there as it opens; it is moved back only once kept whole, so a session stopped at any point
 * leaves no store kept, and the next open makes it again. One whose pages do not all open under the key, as one with a
 * byte changed, is made again from the pod's files.
 */
function sealedShelf(key: Uint8Array): StoreShelf {
  return {
    async open(path, by, revision) {
      const open = openName(path);
      refusingLinks(path);
      refusingLinks(open);
      // A session stopped while it had the store open left its file: removed, unless another session has it open.
      if (!removed(open)) return "held";
      if (!existsSync(path)) return undefined;
      let db: ReturnType<typeof openDatabase> | undefined;
      try {
        renameSync(path, open);
        db = openDatabase(open, { key });
        // Reads every page, so that one that does not open under the key is found now, not by a read.
        const checked = db.prepare("PRAGMA quick_check").all();
        const whole =
          checked.length === 1 && Object.values(checked[0] ?? {})[0] === "ok";
        const store = whole ? PodStore.reopened(db, layoutSql()) : undefined;
        if (store !== undefined && keptBy(store, by, revision)) {
          working(db);
          return store;
        }
      } catch {
        // Not sealed under the key, changed, or kept by no store this runtime makes: made again.
      }
      try {
        db?.close();
      } catch {
        // Already closed.
      }
      return removed(open) ? undefined : "held";
    },
    make(path) {
      if (path === undefined) return newPodStore();
      const open = openName(path);
      refusingLinks(open);
      mkdirSync(dirname(path), { recursive: true });
      const store = newPodStore(open, key);
      working(store.db);
      return store;
    },
    async keep(store, path, by, revision) {
      noteKept(store, by, revision);
      // Its log written into the file, so that the file alone holds the store when it is moved.
      store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      store.db.close();
      const open = openName(path);
      // A store that does not hold the pod at a revision is not kept: the next open makes it again.
      if (revision !== "")
        try {
          renameSync(open, path);
          return;
        } catch {
          // Another session's store is kept in its place, or none is.
        }
      removed(open);
    },
  };
}

/**
 * A store kept beside a pod, for `openPod`'s `store` option: every file of the pod a build loads taken in when it opens, then
 * every file a step writes as the step writes it; read for what the pod holds of the records a step names, and by the
 * store's calls. Given `beside`, the store is kept in its file between sessions: one kept at the pod's revision now is
 * opened as it is, and any other is made again from the pod's files; sealed under the key `beside` gives, if any.
 * Without it the store is in memory.
 */
export async function keptStore(
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside:
    | {
        readonly path: string;
        revision(): Promise<string>;
        key?(): Promise<Uint8Array>;
      }
    | undefined,
  inputs: StoreInputs,
): Promise<Kept> {
  if (beside?.key === undefined)
    return keptOn(fileShelf, sqlOf(), pod, address, beside, inputs);
  const key = await beside.key();
  try {
    return await keptOn(
      sealedShelf(key),
      sqlOf(),
      pod,
      address,
      beside,
      inputs,
    );
  } finally {
    key.fill(0);
  }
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
