import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Files, KeptStore } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore, Reads } from "./index.js";
import { type EntriesRead, entriesRead } from "./conformance.js";
import { PodIndex } from "./pod-index.js";

export * from "./calls.js";
export * from "./conformance.js";
export * from "./entries.js";
export * from "./entry-rows.js";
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

/**
 * Bumped when what the store works out changes without its SQL changing, so that a store kept by an earlier runtime is
 * made again rather than read.
 */
const DERIVED = "1";

/** What made a kept store: its SQL and the version of what it works out. A store made by anything else is made again. */
function madeBy(): string {
  return createHash("sha256")
    .update(layoutSql())
    .update(derivedSql())
    .update(DERIVED)
    .digest("hex");
}

/**
 * The store kept at `path` when it was kept by this runtime at the pod's revision `revision`. Any other is removed so that
 * it is made again, and "held" when it cannot be: another open of the pod has the file (Windows refuses to remove an open
 * file), so this open keeps its store in memory and leaves the file to that one.
 */
function keptAt(path: string, revision: string): PodStore | "held" | undefined {
  if (!existsSync(path)) return undefined;
  let db: ReturnType<typeof openDatabase> | undefined;
  try {
    db = openDatabase(path);
    const kept = db.prepare("SELECT made_by, revision FROM kept").get() as
      { made_by: string; revision: string } | undefined;
    if (kept?.made_by === madeBy() && kept.revision === revision) {
      db.exec("PRAGMA synchronous=OFF");
      const store = PodStore.reopened(db, layoutSql());
      reopened.add(store);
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
    for (const each of [path, `${path}-wal`, `${path}-shm`])
      rmSync(each, { force: true });
  } catch {
    return "held";
  }
  return undefined;
}

/** Notes in the store the pod's revision it now holds. */
function noteKept(store: PodStore, revision: string): void {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS kept (made_by TEXT NOT NULL, revision TEXT NOT NULL)",
  );
  store.db.transaction(() => {
    store.db.exec("DELETE FROM kept");
    store.db
      .prepare("INSERT INTO kept (made_by, revision) VALUES (?, ?)")
      .run(madeBy(), revision);
  });
}

/**
 * A store kept beside a pod, for `openPod`'s `store` option: every RDF file the pod holds taken in when it opens, then
 * every file a step writes as the step writes it; read for what the pod holds of the records a step names, and by the
 * store's calls. Given `beside`, the store is kept in its file between sessions: one kept at the pod's revision now is
 * opened as it is, and any other is made again from the pod's files. Without it the store is in memory.
 */
export async function keptStore(
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside?: { readonly path: string; revision(): Promise<string> },
): Promise<
  KeptStore & {
    readonly index: PodIndex;
    readonly reads: StoreCalls;
    /** Whether the store was made from the pod's files at this open, rather than opened as it was kept. */
    readonly made: boolean;
  }
> {
  const found =
    beside === undefined
      ? undefined
      : keptAt(beside.path, await beside.revision());
  // A file another open holds is left to it: this open's store is in memory and is not kept.
  const kept = found === "held" ? undefined : beside;
  const store =
    found === "held" || found === undefined ? madeFor(kept?.path) : found;
  const index = new PodIndex(store, pod, address);
  const made = !reopened.has(store);
  if (made) {
    await index.take((await pod.list("")).sort());
  }
  const { calls, reads, facts } = index;
  const held = store;
  return {
    index,
    made,
    held: index.held,
    async written(files) {
      await index.take(files);
    },
    // The pod's revision is noted as the pod closes, after the last file it writes: a session that ends without
    // closing it leaves the revision of its open, and the next open makes the store again.
    async close() {
      if (kept !== undefined) noteKept(held, await kept.revision());
      held.db.close();
    },
    reads: {
      record: (id, options) => reads.record(id, options),
      counts: () => reads.counts(),
      review: () => reads.review(),
      imports: (options) => reads.imports(options),
      import: (id) => reads.import(id),
      subject: () => reads.subject(),
      entries: (options) => calls.entries(options),
      entry: (id) => calls.entry(id),
      labResults: (options) => facts.labResults(options),
      medicationHistory: () => facts.medicationHistory(),
      joinedBy: () => facts.joinedBy(),
    },
  };
}

/** The stores opened as they were kept, which take nothing in when they open. */
const reopened = new WeakSet<PodStore>();

/** A new store in the file at `path`, its folder made, or in memory with none. */
function madeFor(path: string | undefined): PodStore {
  if (path === undefined) return newPodStore();
  mkdirSync(dirname(path), { recursive: true });
  const store = newPodStore(path);
  store.db.exec("PRAGMA synchronous=OFF");
  return store;
}

/** The store's read calls, as the model's tools call them. */
export interface StoreCalls {
  record: Reads["record"];
  counts: Reads["counts"];
  review: Reads["review"];
  imports: Reads["imports"];
  import: Reads["import"];
  subject: Reads["subject"];
  entries: PodIndex["calls"]["entries"];
  entry: PodIndex["calls"]["entry"];
  labResults: PodIndex["facts"]["labResults"];
  medicationHistory: PodIndex["facts"]["medicationHistory"];
  joinedBy: PodIndex["facts"]["joinedBy"];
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
