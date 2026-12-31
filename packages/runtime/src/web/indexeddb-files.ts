import { type Files, relative } from "../files.js";
import { UnreadablePath } from "../refusal.js";

const STORE = "files";

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The bytes as stored: a structured clone copies a view's whole buffer, so only a view of a larger one is cut out. */
function stored(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : bytes.slice();
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

/**
 * The files of one IndexedDB database, in its one object store, `files`, by path. A database that does not exist is
 * created empty.
 */
export class IndexedDbFiles implements Files {
  readonly #database: IDBDatabase;

  private constructor(database: IDBDatabase, iri: string) {
    this.#database = database;
    this.iri = iri;
  }

  readonly iri: string;

  static async open(name: string, iri: string): Promise<IndexedDbFiles> {
    const opening = indexedDB.open(name, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    const database = await settled(opening);
    database.onversionchange = () => database.close();
    return new IndexedDbFiles(database, iri);
  }

  /** Deletes the database, once every connection to it is closed. */
  static async delete(name: string): Promise<void> {
    const deleting = indexedDB.deleteDatabase(name);
    await new Promise<void>((resolve, reject) => {
      deleting.onsuccess = () => resolve();
      deleting.onerror = () => reject(deleting.error);
    });
  }

  /** The same database's files, named by another IRI. */
  at(iri: string): IndexedDbFiles {
    return new IndexedDbFiles(this.#database, iri);
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    const stored = await settled(
      this.#database.transaction(STORE).objectStore(STORE).get(path),
    );
    return stored instanceof Uint8Array ? stored : undefined;
  }

  write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    return this.writeAll([[pathOrIri, bytes]]);
  }

  /** Writes every file, or, when one fails, none. */
  async writeAll(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    const transaction = this.#database.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    for (const [pathOrIri, bytes] of files)
      store.put(stored(bytes), relative(this, pathOrIri));
    await done(transaction);
  }

  /** Writes the file only when none is at its path; false when one is. */
  async writeNew(pathOrIri: string, bytes: Uint8Array): Promise<boolean> {
    const transaction = this.#database.transaction(STORE, "readwrite");
    let created = true;
    const adding = transaction
      .objectStore(STORE)
      .add(stored(bytes), relative(this, pathOrIri));
    adding.onerror = (event) => {
      if (adding.error?.name !== "ConstraintError") return;
      event.preventDefault();
      event.stopPropagation();
      created = false;
    };
    await done(transaction);
    return created;
  }

  /** Throws an `UnreadablePath` for a value that is no file's bytes, as another program can store: `read` gives none for it, and `writeNew` takes it for a file. */
  async checkPath(pathOrIri: string): Promise<void> {
    const path = relative(this, pathOrIri);
    const store = this.#database.transaction(STORE).objectStore(STORE);
    const [key, value] = await Promise.all([
      settled(store.getKey(path)),
      settled<unknown>(store.get(path)),
    ]);
    if (key !== undefined && !(value instanceof Uint8Array))
      throw new UnreadablePath(
        `something that is no file is at ${path}, where the pod keeps a file: nothing was changed. Remove it from the pod's database, then open the pod again.`,
      );
  }

  /** Writes the file only when it holds `holds`, none when undefined: the look and the write are one transaction. */
  async replace(
    pathOrIri: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ): Promise<boolean> {
    const path = relative(this, pathOrIri);
    const transaction = this.#database.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    let written = false;
    const looking = store.get(path);
    looking.onsuccess = () => {
      const held: unknown = looking.result;
      const current = held instanceof Uint8Array ? held : undefined;
      if (
        current === undefined || holds === undefined
          ? current === holds
          : current.length === holds.length &&
            current.every((byte, i) => byte === holds[i])
      ) {
        store.put(stored(bytes), path);
        written = true;
      }
    };
    await done(transaction);
    return written;
  }

  /** Removes every file named, in one transaction. */
  async remove(pathsOrIris: readonly string[]): Promise<void> {
    if (pathsOrIris.length === 0) return;
    const transaction = this.#database.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    for (const pathOrIri of pathsOrIris)
      store.delete(relative(this, pathOrIri));
    await done(transaction);
  }

  async list(folder: string): Promise<string[]> {
    const prefix = relative(this, folder).replace(/\/$/, "");
    const range =
      prefix === ""
        ? undefined
        : IDBKeyRange.bound(`${prefix}/`, `${prefix}0`, false, true);
    const keys = await settled(
      this.#database.transaction(STORE).objectStore(STORE).getAllKeys(range),
    );
    return keys.map(String);
  }

  close(): void {
    this.#database.close();
  }
}
