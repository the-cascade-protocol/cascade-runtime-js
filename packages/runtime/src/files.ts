import { Refusal } from "./refusal.js";

/**
 * Reads and writes bytes under one root, by a path relative to it or by an IRI under the root's IRI. A path uses
 * forward slashes and never starts with one.
 */
export interface Files {
  /** The root's IRI, ending in a slash: each file's IRI is this followed by its path. */
  readonly iri: string;
  /** The file's bytes, or undefined when there is no such file. */
  read(pathOrIri: string): Promise<Uint8Array | undefined>;
  /**
   * Up to `length` bytes of the file from `start`, or, when `start` is negative, from that many bytes before its
   * end; undefined when there is no such file. For a host that can read part of a file without reading the rest.
   */
  readRange?(
    pathOrIri: string,
    start: number,
    length: number,
  ): Promise<Uint8Array | undefined>;
  write(pathOrIri: string, bytes: Uint8Array): Promise<void>;
  /**
   * Writes the file, whole or not at all, only when none is at its path; false when one is, and an `UnreadablePath` when
   * what is there is no file. When `flushed`, its bytes reach storage before it is at its path, and its folder's entry
   * before this returns, so that a file at its path after a power cut is whole.
   */
  writeNew?(
    pathOrIri: string,
    bytes: Uint8Array,
    flushed?: boolean,
  ): Promise<boolean>;
  /**
   * Throws an `UnreadablePath` when no file can be at the path for what is there already, which `read` gives as no file:
   * a look for before a call's first change. A host that has it answers `writeNew` with false only for a file that was
   * there, though it may be gone since.
   */
  checkPath?(pathOrIri: string): Promise<void>;
  /**
   * Flushes to storage the bytes of each file there is, written already, and the folders' entries: what a host that
   * leaves its writes to the system does before what depends on them is made or something is removed. A path with no
   * file is passed over.
   */
  flush?(pathsOrIris: readonly string[]): Promise<void>;
  /**
   * Writes every file, or, when one fails, none: where the host has transactions, one of them. Files without it are
   * written one by one, and a failure leaves those before it written.
   */
  writeAll?(files: Iterable<readonly [string, Uint8Array]>): Promise<void>;
  /**
   * Writes every file, in no order, several at once. When one fails, some are written and none is still being
   * written when it returns, which is by throwing the first failure.
   */
  writeMany?(files: Iterable<readonly [string, Uint8Array]>): Promise<void>;
  /**
   * Writes the file whole or not at all, and, before it returns, flushes its bytes to storage: a file that is at its
   * path after a crash or a power cut is whole. For a host whose `write` leaves its bytes to the system.
   */
  writeFlushed?(pathOrIri: string, bytes: Uint8Array): Promise<void>;
  /**
   * Writes the files one step adds, none of which changes once written, whole or not at all as the host can: a host that
   * keeps files in archives (X1) keeps those it may in one, written as W1 says, and the rest at their paths.
   */
  writeStep?(files: Iterable<readonly [string, Uint8Array]>): Promise<void>;
  /**
   * Writes the file only when it holds `holds`, or, when that is undefined, only when there is none; false, writing
   * nothing, when it holds anything else. Where the host has transactions, the look and the write are one. When
   * `flushed`, the write is `writeFlushed`'s, for a host that has one.
   */
  replace?(
    pathOrIri: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
    flushed?: boolean,
  ): Promise<boolean>;
  /**
   * Runs `run`, with what the files write while it runs kept back from the host's own record of what they hold, and
   * recorded together once it returns, or throws: a host whose every write is such a record (an encrypted pod's sealed
   * index) makes one for a call that writes many times. What was written is read and listed as written meanwhile. A run
   * that throws `Abandoned` has none of it recorded: the pod is as it was.
   */
  together?<T>(run: () => Promise<T>): Promise<T>;
  /**
   * Ends the files' session: what the host keeps in small pieces it writes whole, so that the next opening reads it
   * in one. Never throws: files that cannot are as they were, and as whole.
   */
  settle?(): Promise<void>;
  /** Removes each file there is, and each folder that removing one leaves empty; a path with no file is passed over. */
  remove?(pathsOrIris: readonly string[]): Promise<void>;
  /** The path of every file under the folder, the whole root when it is "", sorted. */
  list(folder: string): Promise<string[]>;
  /**
   * What names the bytes each of the paths holds now, with no read of them: a path's identity is the same at two
   * looks only when the file's bytes are the same, and another when they were written again, even to the same size.
   * A path with no file is left out. For a host that can say so cheaply (a sealed pod's index names each file and its
   * sealing's tag; a folder's files have a size, a time and an inode); a host that cannot leaves it out.
   */
  identities?(paths: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

/** Whether two files' bytes are the same, none being the same as none. */
export function sameBytes(
  one: Uint8Array | undefined,
  other: Uint8Array | undefined,
): boolean {
  if (one === undefined || other === undefined) return one === other;
  return equalBytes(one, other);
}

/** Whether the two hold the same bytes: four at a time where both are aligned to words, which is most of the time. */
export function equalBytes(one: Uint8Array, other: Uint8Array): boolean {
  const { length } = one;
  if (length !== other.length) return false;
  let at = 0;
  if (length >= 16 && one.byteOffset % 4 === 0 && other.byteOffset % 4 === 0) {
    const words = Math.floor(length / 4);
    const ones = new Uint32Array(one.buffer, one.byteOffset, words);
    const others = new Uint32Array(other.buffer, other.byteOffset, words);
    for (; at < words; at++) if (ones[at] !== others[at]) return false;
    at = words * 4;
  }
  for (; at < length; at++) if (one[at] !== other[at]) return false;
  return true;
}

/** `files.replace`, or, where the files have none, a read and a write, which another writer may come between. */
export async function replaced(
  files: Files,
  path: string,
  bytes: Uint8Array,
  holds: Uint8Array | undefined,
  flushed = false,
): Promise<boolean> {
  if (files.replace !== undefined)
    return files.replace(path, bytes, holds, flushed);
  if (!sameBytes(await files.read(path), holds)) return false;
  if (flushed && files.writeFlushed !== undefined)
    await files.writeFlushed(path, bytes);
  else await files.write(path, bytes);
  return true;
}

/** Writes the files in one `writeAll` where the files have one, else one by one, in the order given. */
export async function writeAll(
  files: Files,
  written: readonly (readonly [string, Uint8Array])[],
): Promise<void> {
  if (written.length === 0) return;
  if (files.writeAll !== undefined) return files.writeAll(written);
  for (const [path, bytes] of written) await files.write(path, bytes);
}

/** Writes the files in no order, several at once where the files have `writeMany`, else as `writeAll` does. */
export async function writeEach(
  files: Files,
  written: readonly (readonly [string, Uint8Array])[],
): Promise<void> {
  if (files.writeMany !== undefined) return files.writeMany(written);
  return writeAll(files, written);
}

/**
 * What a `together` run throws to say that nothing it wrote is to stand: the host commits none of it, and the error is
 * thrown again to whoever called. Any other error leaves what was written before it committed.
 */
export class Abandoned extends Error {
  constructor(
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "Abandoned";
  }
}

/**
 * The path an IRI under the root's IRI names, or the path itself; anything else is refused. A backslash is a
 * separator and a colon a drive or a stream on Windows, so no path has either, on any platform.
 */
export function relative(files: Pick<Files, "iri">, pathOrIri: string): string {
  const path = pathOrIri.startsWith(files.iri)
    ? pathOrIri.slice(files.iri.length)
    : pathOrIri;
  if (
    /[\\:]/.test(path) ||
    path.startsWith("/") ||
    path.split("/").some((part) => part === "..")
  ) {
    throw new Error(`${pathOrIri} is not a path under ${files.iri}`);
  }
  return path;
}

/** The folder the file at the path is in, "" at the root, without a trailing slash. */
export function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export async function readText(
  files: Files,
  pathOrIri: string,
): Promise<string> {
  const bytes = await files.read(pathOrIri);
  if (bytes === undefined)
    throw new Error(`${files.iri}${relative(files, pathOrIri)} does not exist`);
  return new TextDecoder().decode(bytes);
}

export function under(folder: string, path: string): boolean {
  return (
    folder === "" ||
    path.startsWith(folder.endsWith("/") ? folder : `${folder}/`)
  );
}

/** The SHA-256 of the bytes, in hex. */
async function digestOf(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export class MemoryFiles implements Files {
  #files = new Map<string, Uint8Array>();

  constructor(readonly iri: string) {}

  /** The same files, named by another IRI. */
  at(iri: string): MemoryFiles {
    const named = new MemoryFiles(iri);
    named.#files = this.#files;
    return named;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    return this.#files.get(relative(this, pathOrIri))?.slice();
  }

  async readRange(
    pathOrIri: string,
    start: number,
    length: number,
  ): Promise<Uint8Array | undefined> {
    const bytes = this.#files.get(relative(this, pathOrIri));
    if (bytes === undefined) return undefined;
    const from = start < 0 ? Math.max(0, bytes.length + start) : start;
    return bytes.slice(from, from + length);
  }

  async write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    this.#files.set(relative(this, pathOrIri), bytes.slice());
  }

  async writeNew(pathOrIri: string, bytes: Uint8Array): Promise<boolean> {
    const path = relative(this, pathOrIri);
    if (this.#files.has(path)) return false;
    this.#files.set(path, bytes.slice());
    return true;
  }

  async replace(
    pathOrIri: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ): Promise<boolean> {
    const path = relative(this, pathOrIri);
    if (!sameBytes(this.#files.get(path), holds)) return false;
    this.#files.set(path, bytes.slice());
    return true;
  }

  async remove(pathsOrIris: readonly string[]): Promise<void> {
    for (const pathOrIri of pathsOrIris)
      this.#files.delete(relative(this, pathOrIri));
  }

  async list(folder: string): Promise<string[]> {
    const prefix = relative(this, folder);
    return [...this.#files.keys()].filter((path) => under(prefix, path)).sort();
  }

  /** A file's bytes are its identity: a digest of them. */
  async identities(
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    for (const given of paths) {
      const path = relative(this, given);
      const bytes = this.#files.get(path);
      if (bytes !== undefined) found.set(path, await digestOf(bytes));
    }
    return found;
  }
}

/**
 * An export or a download as the files an app holds, each by its path: a folder or a file a person picked, or bytes
 * the app fetched. Its one top-level name is the export, as a path names one folder or file.
 */
export type Exported = ReadonlyMap<string, Blob | Uint8Array>;

/** Whether `value` is a file's bytes as an export holds them: a view on bytes, of any realm, or a `Blob`. */
export function isFileBytes(value: unknown): value is ArrayBufferView | Blob {
  return ArrayBuffer.isView(value) || value instanceof Blob;
}

/** The bytes of a file `isFileBytes` accepts: a view is read as it is, never copied. */
export async function fileBytes(
  file: ArrayBufferView | Blob,
): Promise<Uint8Array> {
  return ArrayBuffer.isView(file)
    ? new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
    : new Uint8Array(await file.arrayBuffer());
}

const EXPORTED = "urn:cascade:exported/";

/** Each top-level name the export holds, sorted, once each; one is the export's name. A key that is no path throws. */
export function exportedNames(exported: Exported): string[] {
  const names = new Set<string>();
  for (const path of exported.keys()) {
    const [top = ""] = path.split("/");
    let isPath = top !== "";
    try {
      relative({ iri: EXPORTED }, path);
    } catch {
      isPath = false;
    }
    if (!isPath) throw new Error(`the export holds ${path}, which is no path`);
    names.add(top);
  }
  return [...names].sort();
}

/** The files of an export an app holds, never written; a `Blob` is read only when its file is. */
export class ExportedFiles implements Files {
  readonly iri = EXPORTED;
  readonly #files: Exported;
  readonly #name: string;

  /** The export, its keys paths as `exportedNames` takes them, named `name` in what it says. */
  constructor(exported: Exported, name: string) {
    this.#name = name;
    this.#files = exported;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const file = this.#files.get(relative(this, pathOrIri));
    if (file === undefined) return undefined;
    if (!isFileBytes(file))
      throw new Refusal(
        `${this.#name} holds ${pathOrIri} as neither bytes nor a Blob`,
      );
    const bytes = await fileBytes(file);
    return ArrayBuffer.isView(file) ? bytes.slice() : bytes;
  }

  async write(pathOrIri: string): Promise<void> {
    throw new Error(
      `${this.#name} is held by the app and never written: ${pathOrIri}`,
    );
  }

  async list(folder: string): Promise<string[]> {
    const prefix = relative(this, folder);
    return [...this.#files.keys()].filter((path) => under(prefix, path)).sort();
  }
}

/** What a folder served over HTTP lists of itself: every path under it but this file, sorted, as a JSON array. */
export const FILES_JSON = "files.json";
