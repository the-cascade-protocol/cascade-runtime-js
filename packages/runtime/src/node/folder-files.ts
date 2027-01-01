import type { EventEmitter } from "node:events";
import { constants, type Stats } from "node:fs";
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative as relativePath,
  resolve,
  sep,
} from "node:path";
import process, { pid, platform } from "node:process";
import { pathToFileURL } from "node:url";
import { type Files, relative, sameBytes } from "../files.js";
import { timedAside } from "../probe.js";
import { UnreadablePath } from "../refusal.js";
import { Refusal } from "../step.js";

/** The name of a file being written, which is no file of the folder until it is renamed over its name. */
const WRITING = /\.\d+\.\d+\.writing$/;
let writes = 0;

/** How many files `writeMany` has in hand at once, which is what the descriptors and libuv's threads give. */
const WRITING_AT_ONCE = 16;

/** How many files `flush` has open at once: Windows refuses to open more than a few thousand files in a process (EMFILE). */
const FLUSHING_AT_ONCE = 64;

/** Does `each` to every item with at most `limit` in hand, and throws the first failure once those begun have settled. */
async function inPool<T>(
  items: readonly T[],
  limit: number,
  each: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: { readonly error: unknown } | undefined;
  const worker = async (): Promise<void> => {
    try {
      while (failure === undefined && next < items.length)
        await each(items[next++] as T);
    } catch (error) {
      failure ??= { error };
    }
  };
  await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  if (failure !== undefined) throw failure.error;
}

/** What touches one path in this process: Windows refuses a rename over a file while any handle on it is open, so a write waits for the reads to end and holds new ones. */
interface Touching {
  reads: number;
  renames: number;
  changed: Array<() => void>;
}
const touching = new Map<string, Touching>();

/** Waits while `blocked`, then enters in the same turn, so nothing can slip between the check and the count. */
async function enter(
  local: string,
  blocked: (t: Touching) => boolean,
  entering: keyof Pick<Touching, "reads" | "renames">,
): Promise<Touching> {
  for (;;) {
    let state = touching.get(local);
    if (!state)
      touching.set(local, (state = { reads: 0, renames: 0, changed: [] }));
    if (!blocked(state)) {
      state[entering] += 1;
      return state;
    }
    await new Promise<void>((resolve) => state.changed.push(resolve));
  }
}

function settled(local: string, state: Touching): void {
  for (const resolve of state.changed.splice(0)) resolve();
  if (state.reads + state.renames === 0 && touching.get(local) === state)
    touching.delete(local);
}

/** Whether a read failed because no file, or no folder, is at the path: a folder read as a file, a file as a folder. */
function absent(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR";
}

/** None for a path where nothing is; any other failure thrown again. */
function gone(error: unknown): undefined {
  if (!absent(error)) throw error;
}

/** Does what may meet a file that is open: Windows refuses with EPERM or EBUSY while a reader holds it, for a moment. */
async function retried<T>(doing: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await doing();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 50 || (code !== "EPERM" && code !== "EBUSY")) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt));
    }
  }
}

const renamedOver = (from: string, to: string): Promise<void> =>
  retried(() => rename(from, to));

/**
 * Writes the file as `writeFile` does, new, and flushes its bytes to storage before closing it. Node's permission model
 * refuses `fsync` on a handle, so there each write goes to storage as it is made, by a handle opened to do that; every
 * write is made so there, flushed or not, because `flush` can do nothing for it afterwards. There the file is opened by
 * flags, as `writeFile` opens it: created exclusively when `isNew`, so that a link or a file left at the temp name is
 * refused and never written through or onto, and truncated otherwise, so that bytes left by a crashed write are gone.
 */
async function writtenAndFlushed(
  path: string,
  bytes: Uint8Array,
  isNew: boolean,
): Promise<void> {
  const permitted = process.permission !== undefined;
  const handle = await open(
    path,
    permitted ? writeThrough(isNew) : isNew ? "wx" : "w",
  );
  try {
    await handle.writeFile(bytes);
    if (!permitted) await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The flags of a write-through open for writing only, that creates the file, and fails on one there when `isNew`, else empties it. O_SYNC is no flag on Windows. */
const writeThrough = (isNew: boolean): number =>
  constants.O_WRONLY |
  constants.O_CREAT |
  (constants.O_SYNC ?? 0) |
  (isNew ? constants.O_EXCL : constants.O_TRUNC);

/**
 * The codes of a system that cannot flush a folder: no such call on it (EINVAL, ENOTSUP, ENOSYS: some network and FUSE
 * file systems), no folder to open for it (EISDIR), or a handle it will not flush (EBADF). Any other failure is a failed flush.
 */
const NO_FOLDER_FLUSH = new Set([
  "EINVAL",
  "ENOTSUP",
  "ENOSYS",
  "EISDIR",
  "EBADF",
]);

/**
 * Flushes a folder's entries, so a rename or a link in it survives a power cut. A system that cannot flush a folder
 * (`NO_FOLDER_FLUSH`) is passed over; EIO and any other failure is thrown, so that the write is not reported done.
 * Windows opens no folder for a flush (see `flushedEntry`), and Node's permission model refuses `fsync` on every handle.
 */
async function flushedFolder(
  folder: string,
  host: NodeJS.Platform,
  openFolder: LinkChecks["openFolder"],
): Promise<void> {
  if (host === "win32" || process.permission !== undefined) return;
  try {
    const handle = await openFolder(folder);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!NO_FOLDER_FLUSH.has((error as NodeJS.ErrnoException).code ?? ""))
      throw error;
  }
}

/**
 * Makes the name a rename or a link gave the file at `at` survive a power cut. Elsewhere that is a flush of its folder.
 * On Windows no folder can be opened for a flush, so the file itself is flushed after the rename: on NTFS flushing a
 * file's handle writes the file's directory entry with its data, and the entry is then on storage whatever is written
 * after it. Under Node's permission model, which refuses `fsync`, there is only the write-through the file was written
 * with.
 */
async function flushedEntry(
  at: string,
  host: NodeJS.Platform,
  openFolder: LinkChecks["openFolder"],
): Promise<void> {
  if (host !== "win32" || process.permission !== undefined)
    return flushedFolder(dirname(at), host, openFolder);
  const handle = await retried(() => open(at, "r+"));
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * The handle each file's ranged reads share, and its size: opened by the first, and closed once a turn of the event loop
 * passes with none in flight, so that a caller's next batch of reads, begun as the last ended, finds it open. Opening an
 * archive costs far more than reading an entry of it (0.5 to 3.5 ms on Windows, by its size, against 0.02 ms). A rename
 * or a removal that meets the handle in that turn is retried, as for any reader's.
 */
const sharedHandles = new Map<
  string,
  {
    readonly handle: Promise<FileHandle>;
    readonly size: Promise<number>;
    reads: number;
  }
>();

/** How many of those handles are open now, from the opening to the handle's own `close` event. */
let sharedOpen = 0;

/**
 * How many handles on files this process's ranged reads hold open. On Windows a rename succeeds with a handle open, so
 * only this count shows a handle left open once its turn has passed.
 */
export const openSharedHandles = (): number => sharedOpen;

/** The replaces on each path in this process, one after another, so that no two look at a file at once. */
const replacing = new Map<string, Promise<unknown>>();

/** The calls a folder that refuses links makes to look at a path, handed in so that a test can count them. */
interface LinkChecks {
  readonly lstat: (path: string) => Promise<Stats>;
  readonly realpath: (path: string) => Promise<string>;
  readonly mkdir: (path: string) => Promise<unknown>;
  /** Opens a folder to flush its entries. */
  readonly openFolder: (path: string) => Promise<FileHandle>;
  /** Opens a file to flush its bytes. */
  readonly openFile: (path: string) => Promise<FileHandle>;
  /** The flag that makes opening a file fail at a link, where the platform has one. */
  readonly noFollow: number | undefined;
}

/**
 * The file opened to flush it: for writing, since Windows flushes nothing else, and a shared drive may pass over a flush of a
 * file open only for reading; and, elsewhere than on Windows, for reading where it is one that can only be read.
 */
async function openedToFlush(path: string): Promise<FileHandle> {
  try {
    return await open(path, "r+");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (platform === "win32" || !["EACCES", "EPERM", "EROFS"].includes(code!))
      throw error;
    return open(path, "r");
  }
}

const NODE_CHECKS: LinkChecks = {
  lstat: (path) => lstat(path),
  realpath: (path) => realpath(path),
  mkdir: (path) => mkdir(path),
  openFolder: (path) => open(path, "r"),
  openFile: (path) => openedToFlush(path),
  noFollow: constants.O_NOFOLLOW,
};

interface FolderFilesOptions {
  /**
   * Refuses, with a `Refusal`, a read or a write of a path with a link in any part under the folder, the file's own
   * included. The folder itself may be behind a link, and a hard link is no link. Off, a link is followed.
   */
  readonly refuseLinks?: boolean;
  readonly fs?: Partial<LinkChecks>;
  /** The system the folder is on, for how its names are flushed; the running one unless a test says another. */
  readonly platform?: NodeJS.Platform;
}

const linked = (path: string): Refusal =>
  new UnreadablePath(
    `${path} is, or lies behind, a link: a pod's files are never read or written through one.`,
  );

/** The refusal of what is at the path in place of the file, or the folder, the pod keeps there. */
const inTheWay = (
  what: string,
  path: string,
  unchanged: string,
  kept = "file",
) =>
  new UnreadablePath(
    `${what} is at ${path}, where the pod keeps a ${kept}: ${unchanged}. Move it out of the pod's folder, then open the pod again.`,
  );

/** Files in a local folder, named by the folder's file IRI unless given another. */
export class FolderFiles implements Files {
  readonly iri: string;
  readonly #refuse: boolean;
  readonly #fs: LinkChecks;
  readonly #host: NodeJS.Platform;
  #root: Promise<string> | undefined;
  /** The folders under the folder found to be folders, no link and none of their parents; one that is none is not kept. */
  readonly #checked = new Map<string, Promise<boolean>>();
  /** The files a listing found to be files, no link, as the folders are: a read of one skips the look at the file where the platform has no flag for it. */
  readonly #listed = new Set<string>();
  /** The folders a folder was made in, by their place on disk, whose entries no flush has put on storage since; each with how many were made. */
  readonly #unflushed = new Map<string, number>();

  constructor(
    readonly folder: string,
    iri?: string,
    options: FolderFilesOptions = {},
  ) {
    this.iri = iri ?? `${pathToFileURL(folder).href.replace(/\/?$/, "/")}`;
    this.#refuse = options.refuseLinks === true;
    this.#fs = { ...NODE_CHECKS, ...options.fs };
    this.#host = options.platform ?? platform;
  }

  #local(pathOrIri: string): string {
    return join(this.folder, ...relative(this, pathOrIri).split("/"));
  }

  #parts(pathOrIri: string): string[] {
    return relative(this, pathOrIri)
      .split("/")
      .filter((part) => part !== "");
  }

  /** The folder as the system resolves it, once, for it may be behind a link; none while it does not exist, unless made. */
  async #resolved(make: boolean): Promise<string | undefined> {
    if (this.#root === undefined) {
      const resolving = (async () => {
        const first = make
          ? await mkdir(this.folder, { recursive: true })
          : undefined;
        const root = await this.#fs.realpath(this.folder);
        this.#madeFrom(first, this.folder, root);
        return root;
      })();
      this.#root = resolving;
      resolving.catch(() => {
        if (this.#root === resolving) this.#root = undefined;
      });
    }
    try {
      return await this.#root;
    } catch (error) {
      if (absent(error)) return undefined;
      throw error;
    }
  }

  /** Whether the folder is one, no link and none of its parents either, looked at once however many files are in it. */
  #isFolder(root: string, parts: readonly string[]): Promise<boolean> {
    const key = parts.join("/");
    let found = this.#checked.get(key);
    if (found === undefined) {
      const checking = (async () => {
        if (parts.length === 0) return true;
        if (!(await this.#isFolder(root, parts.slice(0, -1)))) return false;
        let stat: Stats;
        try {
          stat = await this.#fs.lstat(join(root, ...parts));
        } catch (error) {
          if (absent(error)) return false;
          throw error;
        }
        if (stat.isSymbolicLink()) throw linked(key);
        return stat.isDirectory();
      })();
      found = checking;
      this.#checked.set(key, checking);
      const forget = (): void => {
        if (this.#checked.get(key) === checking) this.#checked.delete(key);
      };
      checking.then((is) => (is ? undefined : forget()), forget);
    }
    return found;
  }

  /** Notes that a folder was made in the folder. */
  #madeIn(folder: string): void {
    this.#unflushed.set(folder, (this.#unflushed.get(folder) ?? 0) + 1);
  }

  /**
   * Notes each folder a `mkdir` of `folder` made, `first` being the highest, as it gives it: the folder itself is at
   * `place`, which is another path where one of those above it is a link.
   */
  #madeFrom(first: string | undefined, folder: string, place: string): void {
    if (first === undefined) return;
    // Windows gives the first as a path of its own kind, `\\?\C:\...`.
    const { length } = first.replace(/^\\\\\?\\/, "");
    let to = place;
    for (let at = resolve(folder); ; at = dirname(at)) {
      to = dirname(to);
      this.#madeIn(to);
      if (at.length <= length) break;
    }
  }

  /**
   * Flushes the entries of each folder above the folder that one was made in: without them a power cut can take away a file
   * whose own folder was flushed. One outside the root that may be written in and not opened (EACCES) is passed over.
   */
  async #flushedAbove(folder: string): Promise<void> {
    for (const [above, made] of [...this.#unflushed]) {
      const inside = relativePath(above, folder);
      if (inside === "" || inside.startsWith("..") || isAbsolute(inside))
        continue;
      try {
        await flushedFolder(above, this.#host, this.#fs.openFolder);
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        const root = (await this.#root) ?? resolve(this.folder);
        const outside = relativePath(root, above).startsWith("..");
        if (!outside || (code !== "EACCES" && code !== "EPERM")) throw error;
      }
      if (this.#unflushed.get(above) === made) this.#unflushed.delete(above);
    }
  }

  /** The folder made, as far as it is not, one at a time, each looked at once it is there. */
  async #made(root: string, parts: readonly string[]): Promise<void> {
    if (await this.#isFolder(root, parts)) return;
    await this.#made(root, parts.slice(0, -1));
    try {
      await this.#fs.mkdir(join(root, ...parts));
      this.#madeIn(join(root, ...parts.slice(0, -1)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (await this.#isFolder(root, parts)) return;
    // A writer's look that began before this mkdir finished may be the one joined, and it found no folder.
    this.#checked.delete(parts.join("/"));
    if (!(await this.#isFolder(root, parts)))
      throw new Error(`${join(root, ...parts)} is no folder`);
  }

  /** Where to open the file and how; none when no file can be there. A file is looked at only where it cannot be opened without following a link. */
  async #opening(
    pathOrIri: string,
  ): Promise<{ path: string; flag: string | number } | undefined> {
    if (!this.#refuse) return { path: this.#local(pathOrIri), flag: "r" };
    const parts = this.#parts(pathOrIri);
    const root = await this.#resolved(false);
    if (root === undefined) return undefined;
    if (!(await this.#isFolder(root, parts.slice(0, -1)))) return undefined;
    const path = join(root, ...parts);
    const { noFollow } = this.#fs;
    if (noFollow !== undefined)
      return { path, flag: constants.O_RDONLY | noFollow };
    if (
      !this.#listed.has(parts.join("/")) &&
      !(await this.#notLink(path, parts))
    )
      return undefined;
    return { path, flag: "r" };
  }

  /** Whether the file can be there: false when it is not, and a refusal when it is a link. */
  async #notLink(path: string, parts: readonly string[]): Promise<boolean> {
    let stat: Stats;
    try {
      stat = await this.#fs.lstat(path);
    } catch (error) {
      if (absent(error)) return false;
      throw error;
    }
    if (stat.isSymbolicLink()) throw linked(parts.join("/"));
    return true;
  }

  /** Where to write the file, its folders made; a link in them, or at the file's path, is refused. */
  async #writable(pathOrIri: string): Promise<string> {
    if (!this.#refuse) {
      const local = this.#local(pathOrIri);
      const to = dirname(local);
      const first = await mkdir(to, { recursive: true });
      this.#madeFrom(first, to, resolve(to));
      return local;
    }
    const parts = this.#parts(pathOrIri);
    // A listing that ran first may have shared a failed resolve of a folder not yet made; the second makes it.
    const root = (await this.#resolved(true)) ?? (await this.#resolved(true));
    if (root === undefined) throw new Error(`${this.folder} cannot be made`);
    await this.#made(root, parts.slice(0, -1));
    const path = join(root, ...parts);
    await this.#notLink(path, parts);
    // The folders were looked at once; the folder the file goes in is resolved again, for a swap since then.
    const inside = relativePath(root, await this.#fs.realpath(dirname(path)));
    if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      throw linked(parts.join("/"));
    return path;
  }

  /** The error a read or a write failed with, or the refusal of the link it was stopped at. */
  #stopped(error: unknown, pathOrIri: string): unknown {
    const code = (error as NodeJS.ErrnoException).code;
    return this.#refuse && (code === "ELOOP" || code === "EMLINK")
      ? linked(this.#parts(pathOrIri).join("/"))
      : error;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const local = this.#local(pathOrIri);
    const state = await enter(local, (t) => t.renames > 0, "reads");
    try {
      const opening = await this.#opening(pathOrIri);
      if (opening === undefined) return undefined;
      return new Uint8Array(
        await timedAside("files.read.file", () =>
          retried(() => readFile(opening.path, { flag: opening.flag })),
        ),
      );
    } catch (error) {
      if (absent(error)) return undefined;
      throw this.#stopped(error, pathOrIri);
    } finally {
      state.reads -= 1;
      settled(local, state);
    }
  }

  async readRange(
    pathOrIri: string,
    start: number,
    length: number,
  ): Promise<Uint8Array | undefined> {
    const local = this.#local(pathOrIri);
    const state = await enter(local, (t) => t.renames > 0, "reads");
    try {
      const opening = await this.#opening(pathOrIri);
      if (opening === undefined) return undefined;
      const key = `${opening.path}\0${String(opening.flag)}`;
      let shared = sharedHandles.get(key);
      if (shared === undefined) {
        const handle = open(opening.path, opening.flag).then((opened) => {
          sharedOpen += 1;
          (opened as unknown as EventEmitter).once("close", () => {
            sharedOpen -= 1;
          });
          return opened;
        });
        shared = {
          handle,
          size: handle.then(async (opened) => (await opened.stat()).size),
          reads: 0,
        };
        shared.size.catch(() => undefined);
        sharedHandles.set(key, shared);
      }
      shared.reads += 1;
      try {
        const [handle, size] = await Promise.all([shared.handle, shared.size]);
        const from = start < 0 ? Math.max(0, size + start) : start;
        const bytes = new Uint8Array(
          Math.max(0, Math.min(length, size - from)),
        );
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
        return bytes.subarray(0, bytesRead);
      } finally {
        shared.reads -= 1;
        if (shared.reads === 0) {
          const ending = shared;
          setImmediate(() => {
            if (ending.reads > 0 || sharedHandles.get(key) !== ending) return;
            sharedHandles.delete(key);
            ending.handle.then(
              (handle) => handle.close(),
              () => undefined,
            );
          });
        }
      }
    } catch (error) {
      if (absent(error)) return undefined;
      throw this.#stopped(error, pathOrIri);
    } finally {
      state.reads -= 1;
      settled(local, state);
    }
  }

  /**
   * Does a write, again with its folders looked at afresh when it found no folder where one was: another process's
   * `remove` takes away a folder it left empty, which this one may have looked at already.
   */
  async #again<T>(pathOrIri: string, writing: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await writing();
      } catch (error) {
        if (attempt === 5 || (error as NodeJS.ErrnoException).code !== "ENOENT")
          throw error;
        const parts = this.#parts(pathOrIri);
        for (let depth = 1; depth < parts.length; depth++)
          this.#checked.delete(parts.slice(0, depth).join("/"));
      }
    }
  }

  async write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    await this.#again(pathOrIri, () => this.#write(pathOrIri, bytes, false));
  }

  /** As `write`, the bytes flushed to storage before the rename, and the name after it (the folder, and those a folder was made in for it, or on Windows the file). */
  async writeFlushed(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    await this.#again(pathOrIri, () => this.#write(pathOrIri, bytes, true));
  }

  /**
   * Flushes the bytes of each file there is to storage, several at once, then each folder they are in, except on Windows,
   * which opens no folder for a flush: there a file's own flush writes its directory entry with it, on NTFS, as
   * `flushedEntry` relies on. A file another
   * process removed since it was written is passed over, and so is its folder when that process removed it too, as a
   * folder it left empty: the commit that names the file is then refused for the other's index. Under Node's permission model, which refuses `fsync` on a
   * handle, it flushes nothing, and needs to flush nothing: every write there goes to storage as it is made.
   */
  async flush(pathsOrIris: readonly string[]): Promise<void> {
    if (process.permission !== undefined) return;
    const folders = new Set<string>();
    await inPool(pathsOrIris, FLUSHING_AT_ONCE, async (pathOrIri) => {
      const at = await this.#removable(pathOrIri);
      if (at === undefined) return;
      try {
        const handle = await retried(() => this.#fs.openFile(at));
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        folders.add(dirname(at));
      } catch (error) {
        if (!absent(error)) throw this.#stopped(error, pathOrIri);
      }
    });
    await inPool([...folders], FLUSHING_AT_ONCE, (folder) =>
      flushedFolder(folder, this.#host, this.#fs.openFolder)
        .then(() => this.#flushedAbove(folder))
        .catch((error: unknown) => {
          if (!absent(error)) throw error;
        }),
    );
  }

  /**
   * Writes the files with up to `WRITING_AT_ONCE` in hand, each as `write` does. After a failure it starts no more and,
   * once those begun have settled, throws the first failure.
   */
  async writeMany(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    const queue = files[Symbol.iterator]();
    let failure: { readonly error: unknown } | undefined;
    const writer = async (): Promise<void> => {
      try {
        for (
          let next = queue.next();
          next.done !== true && failure === undefined;
          next = queue.next()
        )
          await this.write(...next.value);
      } catch (error) {
        failure ??= { error };
      }
    };
    await Promise.allSettled(
      Array.from({ length: WRITING_AT_ONCE }, () => writer()),
    );
    if (failure !== undefined) throw failure.error;
  }

  /** Writes the file under another name and renames it over its own; false, writing nothing, when `still` says no between the two. */
  async #write(
    pathOrIri: string,
    bytes: Uint8Array,
    flush: boolean,
    still?: () => Promise<boolean>,
  ): Promise<boolean> {
    const local = this.#local(pathOrIri);
    const at = await this.#writable(pathOrIri);
    const writing = join(
      dirname(at),
      `${basename(at)}.${pid}.${(writes += 1)}.writing`,
    );
    try {
      await timedAside("files.write.file", () =>
        flush || process.permission !== undefined
          ? writtenAndFlushed(writing, bytes, this.#refuse)
          : writeFile(writing, bytes, this.#refuse ? { flag: "wx" } : {}),
      );
      if (still !== undefined && !(await still())) {
        await rm(writing, { force: true });
        return false;
      }
      const state = await enter(local, () => false, "renames");
      try {
        while (state.reads > 0)
          await new Promise<void>((resolve) => state.changed.push(resolve));
        await timedAside("files.write.rename", () => renamedOver(writing, at));
      } finally {
        state.renames -= 1;
        settled(local, state);
      }
      if (flush) {
        await flushedEntry(at, this.#host, this.#fs.openFolder);
        await this.#flushedAbove(dirname(at));
      }
      return true;
    } catch (error) {
      await rm(writing, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Writes the file only when none is at its path, whole or not at all; false when one is, and refused when what is
   * there is no file, which `read` gives as none. When `flushed`, its bytes are on storage before the link and its
   * folder's entry after it, where the system lets one be flushed.
   */
  writeNew(
    pathOrIri: string,
    bytes: Uint8Array,
    flushed = false,
  ): Promise<boolean> {
    return this.#again(pathOrIri, () =>
      this.#writeNew(pathOrIri, bytes, flushed),
    );
  }

  async #writeNew(
    pathOrIri: string,
    bytes: Uint8Array,
    flushed: boolean,
  ): Promise<boolean> {
    const at = await this.#writable(pathOrIri);
    const writing = join(
      dirname(at),
      `${basename(at)}.${pid}.${(writes += 1)}.writing`,
    );
    try {
      await timedAside("files.write.file", () =>
        flushed || process.permission !== undefined
          ? writtenAndFlushed(writing, bytes, this.#refuse)
          : writeFile(writing, bytes, this.#refuse ? { flag: "wx" } : {}),
      );
      await link(writing, at);
      if (flushed) {
        await flushedEntry(at, this.#host, this.#fs.openFolder);
        await this.#flushedAbove(dirname(at));
      }
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const what = await this.#noFile(at);
      if (what === undefined) return false;
      throw inTheWay(
        what,
        this.#parts(pathOrIri).join("/"),
        "nothing was written there",
      );
    } finally {
      await rm(writing, { force: true }).catch(() => undefined);
    }
  }

  async checkPath(pathOrIri: string): Promise<void> {
    // Refuses a link on the way, where links are refused.
    await this.#removable(pathOrIri);
    const parts = this.#parts(pathOrIri);
    const unchanged = "nothing was changed";
    for (let depth = 1; depth < parts.length; depth++) {
      const on = parts.slice(0, depth);
      // Looked at one by one: Windows says of a path behind a file only that nothing is there.
      const found = await stat(join(this.folder, ...on)).catch(gone);
      if (found === undefined) return;
      if (!found.isDirectory())
        throw inTheWay("a file", on.join("/"), unchanged, "folder");
    }
    const what = await this.#noFile(this.#local(pathOrIri));
    if (what !== undefined) throw inTheWay(what, parts.join("/"), unchanged);
  }

  /** What is there that is no file, in words; none for a file, or for nothing, another process having removed what was. */
  async #noFile(at: string): Promise<string | undefined> {
    const found = await retried(() => this.#fs.lstat(at)).catch(gone);
    if (found === undefined || found.isFile()) return undefined;
    if (found.isDirectory()) return "a folder";
    return found.isSymbolicLink() ? "a link" : "something that is no file";
  }

  /**
   * Writes the file only when it holds `holds`, none when undefined. A look and a write, which no other replace in this
   * process comes between. Another process may, in the moment between a second look, once the bytes are written and
   * flushed under another name, and the rename that puts them at the path.
   */
  async replace(
    pathOrIri: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
    flushed = false,
  ): Promise<boolean> {
    const local = this.#local(pathOrIri);
    const turn = (replacing.get(local) ?? Promise.resolve()).then(async () => {
      const still = async () => sameBytes(await this.read(pathOrIri), holds);
      if (!(await still())) return false;
      return this.#again(pathOrIri, () =>
        this.#write(pathOrIri, bytes, flushed, still),
      );
    });
    const done = turn.catch(() => undefined);
    replacing.set(local, done);
    void done.then(() => {
      if (replacing.get(local) === done) replacing.delete(local);
    });
    return turn;
  }

  /** Where the file to remove is, its folders looked at as a read's are; none when no file can be there. */
  async #removable(pathOrIri: string): Promise<string | undefined> {
    if (!this.#refuse) return this.#local(pathOrIri);
    const parts = this.#parts(pathOrIri);
    const root = await this.#resolved(false);
    if (root === undefined) return undefined;
    if (!(await this.#isFolder(root, parts.slice(0, -1)))) return undefined;
    return join(root, ...parts);
  }

  /**
   * Removes each file, a link at a file's own path as the link itself, and then each folder that leaves empty, deepest
   * first, forgetting that it was looked at.
   */
  async remove(pathsOrIris: readonly string[]): Promise<void> {
    const emptied = new Set<string>();
    await Promise.all(
      pathsOrIris.map(async (pathOrIri) => {
        const parts = this.#parts(pathOrIri);
        const at = await this.#removable(pathOrIri);
        if (at === undefined) return;
        const local = this.#local(pathOrIri);
        const state = await enter(local, () => false, "renames");
        try {
          while (state.reads > 0)
            await new Promise<void>((resolve) => state.changed.push(resolve));
          await retried(() => rm(at, { force: true }));
        } finally {
          state.renames -= 1;
          settled(local, state);
        }
        this.#listed.delete(parts.join("/"));
        for (let depth = parts.length - 1; depth > 0; depth--)
          emptied.add(parts.slice(0, depth).join("/"));
      }),
    );
    const root = this.#refuse ? await this.#resolved(false) : this.folder;
    if (root === undefined) return;
    const deepestFirst = [...emptied].sort(
      (one, other) => other.split("/").length - one.split("/").length,
    );
    for (const folder of deepestFirst) {
      try {
        await rmdir(join(root, ...folder.split("/")));
      } catch {
        continue;
      }
      for (const key of [...this.#checked.keys()])
        if (key === folder || key.startsWith(`${folder}/`))
          this.#checked.delete(key);
    }
  }

  async list(folder: string): Promise<string[]> {
    const parts = this.#parts(folder).filter((part) => part !== ".");
    const prefix = parts.map((part) => `${part}/`).join("");
    let paths: string[];
    try {
      if (this.#refuse) {
        const resolved = await this.#resolved(false);
        if (resolved === undefined || !(await this.#isFolder(resolved, parts)))
          return [];
        paths = await filesUnder(join(resolved, ...parts), prefix, (found) =>
          this.#checked.set(found.slice(0, -1), Promise.resolve(true)),
        );
      } else paths = await filesUnder(join(this.folder, ...parts), prefix);
    } catch (error) {
      if (absent(error)) return [];
      throw error;
    }
    if (this.#refuse) for (const path of paths) this.#listed.add(path);
    return paths.sort();
  }

  /**
   * Each file's size, times and inode: a file written again has other times or another inode, a rename's file another
   * inode, and a path that is no plain file, a link among them, is left out.
   */
  async identities(
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    for (let from = 0; from < paths.length; from += IDENTIFIED_AT_ONCE) {
      const named = await Promise.all(
        paths.slice(from, from + IDENTIFIED_AT_ONCE).map(async (given) => {
          const path = relative(this, given);
          try {
            const stat = await lstat(this.#local(path), { bigint: true });
            if (stat.isFile())
              return [
                path,
                `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`,
              ] as const;
          } catch (error) {
            if (!absent(error)) throw error;
          }
          return undefined;
        }),
      );
      for (const one of named) if (one !== undefined) found.set(...one);
    }
    return found;
  }
}

/** How many files `identities` looks at at once. */
const IDENTIFIED_AT_ONCE = 64;

/**
 * The path, under the folder's root, of every file under the folder, `prefix` naming the folder there with a slash
 * after it; its subfolders read in parallel: on Windows a third of a recursive `readdir`'s time. A path is built as a
 * string, which on Windows is several times faster than `join` and `relative` for each of tens of thousands of files.
 * A subfolder another process removed once it was empty, while this one read, holds nothing.
 */
async function filesUnder(
  folder: string,
  prefix: string,
  seen?: (prefix: string) => void,
): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  seen?.(prefix);
  const found = await Promise.all(
    entries.map((entry) => {
      if (entry.isDirectory())
        return filesUnder(
          folder + sep + entry.name,
          `${prefix}${entry.name}/`,
          seen,
        ).catch((error: unknown) => {
          if (absent(error)) return [];
          throw error;
        });
      return entry.isFile() && !WRITING.test(entry.name)
        ? [prefix + entry.name]
        : [];
    }),
  );
  return found.flat();
}
