import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Files, KeptStore } from "@cascade-runtime/runtime";
import type { PodStore } from "./index.js";
import { PodIndex } from "./pod-index.js";
import { Reads } from "./reads.js";
import { TableRows } from "./tables.js";

/**
 * Bumped when what the store works out changes without its SQL changing, so that a store kept by an earlier runtime is
 * made again rather than read.
 */
const DERIVED = "1";

/** The store's SQL, as the package ships it: read from its files on Node, bundled in a browser. */
export interface StoreSql {
  readonly layout: string;
  readonly derived: string;
}

/** What made a kept store: its SQL and the version of what it works out. A store made by anything else is made again. */
export function madeBy(sql: StoreSql): string {
  return bytesToHex(sha256(utf8ToBytes(sql.layout + sql.derived + DERIVED)));
}

/** Where a platform keeps a store between sessions: a file on Node, an IndexedDB database in a browser. */
export interface StoreShelf {
  /**
   * The store kept at `place` when `madeBy` made it at the pod's revision `revision`; any other is removed so that it is
   * made again, and "held" when it cannot be, so this open keeps its store in memory and leaves the kept one alone.
   */
  open(
    place: string,
    madeBy: string,
    revision: string,
  ): Promise<PodStore | "held" | undefined>;
  /** A new store with the tables of what it works out, kept at `place` when given, else in memory. */
  make(place: string | undefined): PodStore;
  /** Keeps the store at `place`, noted as made by `madeBy` at `revision`, and closes it. */
  keep(
    store: PodStore,
    place: string,
    madeBy: string,
    revision: string,
  ): Promise<void>;
}

/** Notes in the store what made it and the pod's revision it now holds. */
export function noteKept(
  store: PodStore,
  madeBy: string,
  revision: string,
): void {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS kept (made_by TEXT NOT NULL, revision TEXT NOT NULL)",
  );
  store.db.transaction(() => {
    store.db.exec("DELETE FROM kept");
    store.db
      .prepare("INSERT INTO kept (made_by, revision) VALUES (?, ?)")
      .run(madeBy, revision);
  });
}

/** Whether `store` was kept by `madeBy` at `revision`; a store that cannot say is not. */
export function keptBy(
  store: PodStore,
  madeBy: string,
  revision: string,
): boolean {
  try {
    const kept = store.db
      .prepare("SELECT made_by, revision FROM kept")
      .get() as { made_by: string; revision: string } | undefined;
    return kept?.made_by === madeBy && kept.revision === revision;
  } catch {
    return false;
  }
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
  allFacts: PodIndex["calls"]["allFacts"];
  personFacts: PodIndex["calls"]["personFacts"];
  labResults: PodIndex["facts"]["labResults"];
  medicationHistory: PodIndex["facts"]["medicationHistory"];
  variants: PodIndex["facts"]["variants"];
  variantReports: PodIndex["facts"]["variantReports"];
  holds: PodIndex["facts"]["holds"];
  judgment: PodIndex["facts"]["judgment"];
  recordFrom: PodIndex["facts"]["recordFrom"];
  joinedBy: PodIndex["facts"]["joinedBy"];
  exportLens: PodIndex["facts"]["exportLens"];
  codeNames: TableRows["codeNames"];
  retiredCodes: TableRows["retiredCodes"];
}

/** A store a pod keeps, as `openPod`'s `store` option gives it. */
export type Kept = KeptStore & {
  readonly index: PodIndex;
  readonly reads: StoreCalls;
  /** Whether the store was made from the pod's files at this open, rather than opened as it was kept. */
  readonly made: boolean;
};

/**
 * A store kept beside a pod on `shelf`: every RDF file the pod holds taken in when it opens, then every file a step writes
 * as the step writes it. Given `beside`, the store is kept between sessions: one kept at the pod's revision now is opened
 * as it is, and any other is made again from the pod's files. Without it the store is in memory.
 */
export async function keptOn(
  shelf: StoreShelf,
  sql: StoreSql,
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside?: { readonly path: string; revision(): Promise<string> },
  parsing?: () => Promise<unknown>,
): Promise<Kept> {
  const by = madeBy(sql);
  const found =
    beside === undefined
      ? undefined
      : await shelf.open(beside.path, by, await beside.revision());
  // A store another open holds is left to it: this open's store is in memory and is not kept.
  const kept = found === "held" ? undefined : beside;
  const made = found === "held" || found === undefined;
  const store = made ? shelf.make(kept?.path) : found;
  const index = new PodIndex(store, pod, address);
  if (made) {
    // Making the store parses the pod's files, which needs the parser ready: a browser's loads with its engine.
    await parsing?.();
    await index.take((await pod.list("")).sort());
  }
  const { calls, reads, facts } = index;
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
      if (kept === undefined) store.db.close();
      else await shelf.keep(store, kept.path, by, await kept.revision());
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
      allFacts: () => calls.allFacts(),
      personFacts: () => calls.personFacts(),
      labResults: (options) => facts.labResults(options),
      medicationHistory: () => facts.medicationHistory(),
      variants: () => facts.variants(),
      variantReports: () => facts.variantReports(),
      holds: (iri) => facts.holds(iri),
      judgment: (iri) => facts.judgment(iri),
      recordFrom: (iri) => facts.recordFrom(iri),
      joinedBy: () => facts.joinedBy(),
      exportLens: () => facts.exportLens(),
      codeNames: (codes) => new TableRows(store.db).codeNames(codes),
      retiredCodes: (codes) => new TableRows(store.db).retiredCodes(codes),
    },
  };
}
