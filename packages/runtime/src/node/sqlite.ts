import { createRequire } from "node:module";
import {
  type Database,
  type DatabaseFunction,
  DatabaseKeyRefused,
} from "../database.js";

/** The bytes of a key `openDatabase` seals a database with. */
const DATABASE_KEY_BYTES = 32;

interface Binding {
  pragma(text: string, options?: { simple: boolean }): unknown;
  key(key: Buffer): number;
  function(
    name: string,
    options: { deterministic: boolean; varargs: boolean },
    apply: (...values: unknown[]) => unknown,
  ): unknown;
  prepare(sql: string): {
    all(...parameters: unknown[]): Record<string, unknown>[];
    iterate(
      ...parameters: unknown[]
    ): IterableIterator<Record<string, unknown>>;
    get(...parameters: unknown[]): Record<string, unknown> | undefined;
    columns(): { name: string }[];
    run(...parameters: unknown[]): { changes: number };
  };
  exec(sql: string): unknown;
  transaction<T>(work: () => T): () => T;
  close(): unknown;
}

type Constructor = new (
  path: string,
  options?: { readonly?: boolean; fileMustExist?: boolean },
) => Binding;

let constructor: Constructor | undefined;

/** The binding, loaded when the first database is opened: a run that opens none pays nothing for it. */
function binding(): Constructor {
  const require = createRequire(import.meta.url);
  constructor ??= require("better-sqlite3-multiple-ciphers") as Constructor;
  return constructor;
}

/** What `openDatabase` opens a database with. */
interface DatabaseOptions {
  /** The 32 random bytes the file is sealed with. */
  readonly key?: Uint8Array;
  readonly functions?: readonly DatabaseFunction[];
  /** Whether the file is kept in write-ahead mode; a file written once, then only read, is not (true when not given). */
  readonly writeAhead?: boolean;
}

/**
 * The key is given in SQLite3 Multiple Ciphers' raw form, `raw:bin:` and its 32 bytes, so it is used as it is, with no
 * key derivation. `bin:` is needed: after `raw:` the engine looks for a second prefix, and strips one that the key's own
 * first bytes spell (`bin:`, `hex:`), which leaves a key of the wrong length that it refuses. It is copied once into a buffer
 * the binding reads, and that copy is zeroed as soon as it has.
 */
function keyed(db: Binding, key: Uint8Array): void {
  db.pragma("cipher='chacha20'");
  const copy = Buffer.concat([Buffer.from("raw:bin:"), key]);
  try {
    db.key(copy);
  } finally {
    copy.fill(0);
  }
}

/**
 * Opens the database at `path`, or makes it, in write-ahead mode with temporary tables kept in memory, with each of
 * `functions` registered for its SQL to call. Given a `key`, the file is sealed page by page with ChaCha20-Poly1305 under
 * it, so nothing of what it holds, its journal included, is written in the clear; the key is the file's own random bytes,
 * not a passphrase, so it is used as it is (`keyed`). A database that does not open under the key it is given, or
 * without one, throws `DatabaseKeyRefused` at once, and a `key` that is not 32 bytes throws before anything is opened.
 */
export function openDatabase(
  path: string,
  { key, functions = [], writeAhead = true }: DatabaseOptions = {},
): Database {
  if (key !== undefined && key.length !== DATABASE_KEY_BYTES)
    throw new RangeError(
      `a database's key is ${DATABASE_KEY_BYTES} bytes, not ${key.length}`,
    );
  const db = new (binding())(path);
  try {
    if (key !== undefined) keyed(db, key);
    try {
      db.pragma(writeAhead ? "journal_mode=WAL" : "journal_mode=DELETE");
    } catch (error) {
      if ((error as { code?: unknown }).code === "SQLITE_NOTADB")
        throw new DatabaseKeyRefused(path, error);
      throw error;
    }
    db.pragma("temp_store=MEMORY");
    for (const { name, deterministic = false, apply } of functions)
      db.function(name, { deterministic, varargs: true }, apply);
  } catch (error) {
    try {
      db.close();
    } catch {
      // What failed first is what the caller needs to see.
    }
    throw error;
  }
  return over(db);
}

/**
 * Opens the database at `path`, which must exist, to read only, as a file written once and never changed is: no
 * write-ahead log, nothing written beside it, so it opens from a folder it cannot write to. The shared lock is taken at
 * the first read and held until the connection closes (`locking_mode=EXCLUSIVE` on a connection that only reads), so a
 * lookup does not take and drop the file's lock each time; other readers still open it, a writer is refused.
 */
export function openReadOnly(path: string): Database {
  const db = new (binding())(path, { readonly: true, fileMustExist: true });
  try {
    db.pragma("locking_mode=EXCLUSIVE");
    db.pragma("temp_store=MEMORY");
  } catch (error) {
    db.close();
    throw error;
  }
  return over(db);
}

function over(db: Binding): Database {
  return {
    prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        all: (...parameters) => statement.all(...parameters),
        iterate: (...parameters) => statement.iterate(...parameters),
        get: (...parameters) => statement.get(...parameters),
        run: (...parameters) => statement.run(...parameters),
        columns: () => statement.columns().map(({ name }) => name),
      };
    },
    exec: (sql) => void db.exec(sql),
    transaction: (work) => db.transaction(work)(),
    close: () => void db.close(),
  };
}
