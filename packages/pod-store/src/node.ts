import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createSecretKey,
  hkdfSync,
  type KeyObject,
  randomBytes,
} from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Files, Refusal } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { DERIVE_STAMP } from "./derive-stamp.js";
import { PodStore, Reads } from "./index.js";
import { type EntriesRead, entriesRead } from "./conformance.js";
import {
  type Kept,
  keptBy,
  keptMadeBy,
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

/** The store's SQL and the stamp of what derives it, read once: a store kept by another stamp is made again. */
export const storeSql = (): StoreSql => ({
  layout: layoutSql(),
  derived: derivedSql(),
  build: `derived-${DERIVE_STAMP}`,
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

/**
 * Nothing synced, since a store a session stopped in is made again, and a cache of up to `mebibytes`, taken as pages are
 * read: SQLite's own holds 2 MiB, and filling a large pod's indexes writes its pages out and reads them back all through
 * an import (a 5,000-entry import and its matching: 12.9 s with 64 MiB, 14.6 s without).
 */
function unsynced(
  db: ReturnType<typeof openDatabase>,
  mebibytes: number,
): void {
  db.exec(`PRAGMA synchronous=OFF; PRAGMA cache_size=-${mebibytes * 1024}`);
}

/** Where Node keeps a store: in a file. */
const fileShelf: StoreShelf = {
  async open(path, by, revision, behind) {
    refusingLinks(path);
    if (!existsSync(path)) return undefined;
    let db: ReturnType<typeof openDatabase> | undefined;
    try {
      db = openDatabase(path);
      const store = PodStore.reopened(db, layoutSql());
      if (
        keptBy(store, by, revision) ||
        (behind !== undefined && keptMadeBy(store, by) && (await behind(store)))
      ) {
        unsynced(db, 64);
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
    unsynced(store.db, 64);
    return store;
  },
  async keep(store, _path, by, revision) {
    noteKept(store, by, revision);
    store.db.close();
  },
  async rowsKept(path) {
    try {
      refusingLinks(rowsName(path));
      return JSON.parse(readFileSync(rowsName(path), "utf8"));
    } catch {
      return undefined;
    }
  },
  async keepRows(path, rows) {
    try {
      refusingLinks(rowsName(path));
      await writtenWhole(rowsName(path), Buffer.from(JSON.stringify(rows)));
    } catch {
      // What the tables found is kept to save the next make the finding; without it the next make finds it again.
    }
  },
};

/** The file a session works on a sealed store in: the kept file is moved there as it opens, and back once it is kept. */
const openName = (path: string): string => `${path}-open`;

/** The file beside a store that holds what it took in of the reference tables, for the store made after it. */
const rowsName = (path: string): string => `${path}-rows`;

/** The file beside a sealed store that says, sealed, what it was kept as: its revision, its build and its digest. */
const sealName = (path: string): string => `${path}-kept`;

/**
 * How a session works on a sealed store: nothing synced, since a store a session stopped in is never kept but made
 * again, and a cache of up to 256 MiB, which holds a large pod's store whole, so that each page is unsealed once and
 * sealed again only when it is written out (a 2,197-entry pod's take and tables: 14.5 s, not 18 to 21 s).
 */
function working(db: ReturnType<typeof openDatabase>): void {
  unsynced(db, 256);
}

/**
 * Moves `from` to `to`, tried again for a moment while Windows refuses it, as it does while antivirus or the indexer
 * holds a file just closed.
 */
async function moved(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries++)
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (tries === 6 || !["EBUSY", "EPERM", "EACCES"].includes(code ?? ""))
        throw error;
      await new Promise((done) => setTimeout(done, 10 * 2 ** tries));
    }
}

/** The SHA-256 of the file at `path`, read in pieces; written to the disk first when `sync`. */
function digestOf(path: string, sync: boolean): string {
  const fd = openSync(path, sync ? "r+" : "r");
  try {
    const hash = createHash("sha256");
    const piece = Buffer.allocUnsafe(1 << 20);
    for (let read; (read = readSync(fd, piece, 0, piece.length, null)) > 0;)
      hash.update(piece.subarray(0, read));
    if (sync) fsyncSync(fd);
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

/** Writes the folder's entries to the disk, a move among them, where the platform can: Windows syncs no folder. */
function syncFolder(folder: string): void {
  try {
    const fd = openSync(folder, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Windows opens a folder but refuses to sync it.
  }
}

/** What a sealed store was kept as, as its seal says. */
interface Seal {
  readonly revision: string;
  readonly build: string;
  readonly sha256: string;
}

/** `value` as JSON sealed with AES-256-GCM under `key`: a random 12-byte nonce, the ciphertext, the 16-byte tag. */
function sealed(value: unknown, key: KeyObject): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const text = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, text, cipher.getAuthTag()]);
}

/** The JSON in `bytes`, or undefined for bytes not sealed under `key` or changed. */
function unsealed(bytes: Buffer, key: KeyObject): unknown {
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, 12),
    );
    decipher.setAuthTag(bytes.subarray(-16));
    const text = Buffer.concat([
      decipher.update(bytes.subarray(12, -16)),
      decipher.final(),
    ]);
    return JSON.parse(text.toString("utf8"));
  } catch {
    return undefined;
  }
}

/** Writes `bytes` to `path` whole or not at all: to a new file beside it, never through a link, synced, then moved. */
async function writtenWhole(path: string, bytes: Buffer): Promise<void> {
  const writing = `${path}-new`;
  rmSync(writing, { force: true });
  const fd = openSync(writing, "wx");
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  await moved(writing, path);
}

/** The size of the file at `path`, 0 if there is none. */
function logSize(path: string): number {
  try {
    return lstatSync(path).size;
  } catch {
    return 0;
  }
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
 * another name, moved there as it opens; it is moved back only once kept whole and synced to the disk, beside a seal
 * (AES-256-GCM under a key HKDF derives from `key`, info `cascade-pod-store-seal`) of its revision, its build and the
 * SHA-256 of the whole file. So a session stopped at any point leaves no store kept, and the next open makes it
 * again; and a file that is not byte for byte the one kept, as one with a byte changed, one torn by a power loss or one
 * with a page of an older copy of itself spliced in (each page still opens under the key), is made again from the
 * pod's files, never read.
 */
function sealedShelf(key: Uint8Array): StoreShelf {
  const sealing = Buffer.from(
    hkdfSync("sha256", key, new Uint8Array(), "cascade-pod-store-seal", 32),
  );
  const sealKey = createSecretKey(sealing);
  sealing.fill(0);
  return {
    async rowsKept(path) {
      try {
        refusingLinks(rowsName(path));
        return unsealed(readFileSync(rowsName(path)), sealKey);
      } catch {
        return undefined;
      }
    },
    async keepRows(path, rows) {
      try {
        refusingLinks(rowsName(path));
        await writtenWhole(rowsName(path), sealed(rows, sealKey));
      } catch {
        // What the tables found is kept to save the next make the finding; without it the next make finds it again.
      }
    },
    async open(path, by, revision, behind) {
      const open = openName(path);
      const seal = sealName(path);
      refusingLinks(path);
      refusingLinks(open);
      refusingLinks(seal);
      // A session stopped while it had the store open left its file: removed, unless another session has it open.
      if (!removed(open)) return "held";
      if (!existsSync(path)) return undefined;
      let db: ReturnType<typeof openDatabase> | undefined;
      try {
        await moved(path, open);
        // A kept file was truncated and closed, so it has no log: a log with frames is another file's, planted to be
        // replayed over the file the seal's digest covers.
        if (logSize(`${open}-wal`) > 0)
          throw new Error("a log beside a kept store");
        const kept = unsealed(readFileSync(seal), sealKey) as Seal | undefined;
        if (
          (kept?.revision === revision || behind !== undefined) &&
          kept?.build === by &&
          kept.sha256 === digestOf(open, false)
        ) {
          db = openDatabase(open, { key });
          // The same, as the engine sees it, should a log have been planted after the check above.
          const [log] = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").all();
          if (Number((log as { log?: unknown } | undefined)?.log ?? 0) > 0)
            throw new Error("a log beside a kept store");
          working(db);
          // Reads every page into the cache, each checked as it is unsealed: the reads after it are then as fast as on
          // a store just made (1.8 s for a 2,197-entry pod's lab values without it, 0.9 s with).
          const checked = db.prepare("PRAGMA quick_check").all();
          const whole =
            checked.length === 1 && Object.values(checked[0] ?? {})[0] === "ok";
          const store = whole ? PodStore.reopened(db, layoutSql()) : undefined;
          if (
            store !== undefined &&
            (keptBy(store, by, revision) ||
              (behind !== undefined &&
                keptMadeBy(store, by) &&
                (await behind(store))))
          )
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
      // Its log written into the file, synced, so that the file alone holds the store, on the disk, when it is moved.
      store.db.exec("PRAGMA synchronous=FULL; PRAGMA wal_checkpoint(TRUNCATE)");
      store.db.close();
      const open = openName(path);
      // A store that does not hold the pod at a revision is not kept: the next open makes it again.
      if (revision !== "")
        try {
          const seal = { revision, build: by, sha256: digestOf(open, true) };
          await writtenWhole(sealName(path), sealed(seal, sealKey));
          await moved(open, path);
          syncFolder(dirname(path));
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
  pod: Pick<Files, "read" | "list" | "identities">,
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
    return keptOn(fileShelf, storeSql(), pod, address, beside, inputs);
  const key = await beside.key();
  try {
    return await keptOn(
      sealedShelf(key),
      storeSql(),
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
  negatives?: Parameters<typeof entriesRead>[6],
): Promise<EntriesRead> {
  return entriesRead(
    () => newPodStore(),
    pod,
    address,
    paths,
    lens,
    under,
    negatives,
  );
}
