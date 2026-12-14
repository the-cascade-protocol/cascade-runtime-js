import {
  type Files,
  type Layout,
  OxigraphStore,
  type Triple,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import { EntryCalls } from "./calls.js";
import { CurrentRevisions } from "./current.js";
import { Entries } from "./entries.js";
import { EntryRows } from "./entry-rows.js";
import { Facts } from "./facts.js";
import { StoreHeld } from "./held.js";
import { Medications } from "./medications.js";
import { Reads } from "./reads.js";
import { ShortReferences } from "./short-references.js";
import type { PodStore } from "./index.js";

/** How long each part of taking files in took, in milliseconds. */
export interface Took {
  readonly files: number;
  readonly records: number;
  readonly parse: number;
  readonly load: number;
  readonly derive: number;
}

/**
 * A pod's store kept beside it: each step's new files loaded as the step writes them, and what the store works out
 * from them worked out again only for the records they touch. Reads go to the store, never to the pod's files.
 */
export class PodIndex {
  readonly calls: EntryCalls;
  /** The store's other read calls: a record, counts, review, imports, the subject. */
  readonly reads: Reads;
  /** What a screen reads of each entry beyond its list fields: lab values, medication dates, the tables that joined it. */
  readonly facts: Facts;
  /** What the store holds of the records an import names, for the pod's `held` option. */
  readonly held: StoreHeld;
  /** What each short reference points at (the vocabulary's runtime/short-references.feature). */
  readonly references: ShortReferences;
  readonly #current: CurrentRevisions;
  readonly #entries: Entries;
  readonly #rows: EntryRows;
  readonly #medications: Medications;
  readonly #parser = new OxigraphStore();
  readonly #loads: (path: string) => boolean;

  constructor(
    readonly store: PodStore,
    /** The pod's files, which `take` reads. */
    readonly pod: Pick<Files, "read">,
    /** The pod's address, which a file's relative names are read against. */
    readonly address: string,
    /**
     * The pod's layout: the store takes a file a build loads, never an AppleDouble `._` file nor a requirement's, and
     * none the runtime writes again from the others, the type index and the manifest. Without it, every Turtle file.
     */
    layout?: Pick<Layout, "loads" | "rebuilt">,
  ) {
    const rebuilt = new Set(layout?.rebuilt);
    this.#loads =
      layout === undefined
        ? (path) => path.endsWith(".ttl")
        : (path) => layout.loads(path) && !rebuilt.has(path);
    this.calls = new EntryCalls(store.db);
    this.reads = new Reads(store.db);
    this.facts = new Facts(store.db);
    this.held = new StoreHeld(store);
    this.references = new ShortReferences(store.db);
    this.#current = new CurrentRevisions(store.db);
    this.#entries = new Entries(store.db);
    this.#rows = new EntryRows(store.db);
    this.#medications = new Medications(store.db);
  }

  /**
   * Loads the files a step wrote, by path, that the store does not hold, and works out again what every file loaded
   * since the last take touched: these, and those the matcher loaded as it filed them. A file the store held before
   * touches nothing new. A file given with its statements is taken as they are; only the others are read from the pod
   * and parsed.
   */
  async take(files: readonly (string | WrittenFile)[]): Promise<Took> {
    let started = performance.now();
    const held = this.store.db.prepare("SELECT 1 FROM file WHERE path = ?");
    const wanted = files
      .map((file) => (typeof file === "string" ? { path: file } : file))
      .filter(({ path }) => this.#loads(path) && held.get(path) === undefined);
    // Read and parsed several at a time, so one file's read and decryption overlap another's; taken in in order.
    const parsed = await inOrder(
      wanted,
      READING,
      async ({ path, triples }): Promise<[string, readonly Triple[]]> => {
        if (triples !== undefined) return [path, triples];
        const bytes = await this.pod.read(path);
        if (bytes === undefined) throw new Error(`${path} is not in the pod`);
        return [
          path,
          await this.#parser.parse(bytes, this.address + encodeURI(path)),
        ];
      },
    );
    const parse = performance.now() - started;
    started = performance.now();
    const since = this.store.worked;
    // A step that changes nothing, as an import of documents the pod holds already, works out nothing.
    if (parsed.length === 0 && this.store.loads === since)
      return { files: 0, records: 0, parse, load: 0, derive: 0 };
    let records: string[] = [];
    let load = 0;
    // One transaction: the files and everything worked out from them land together, or none of it does.
    this.store.transaction(() => {
      for (const [path, triples] of parsed) this.store.load(path, triples);
      records = touched(this.store, since + 1);
      load = performance.now() - started;
      started = performance.now();
      this.references.workOut(since + 1);
      this.#current.workOut(records);
      const moved = this.#entries.workOut(records);
      // A medication's lifecycle and exposure, which the matcher's medication rules read (M15, M16).
      this.#medications.workOut([...records, ...moved.records]);
      this.#rows.workOut([...moved.entries, ...this.#rows.entriesOf(records)]);
    });
    this.store.workedOut();
    return {
      files: parsed.length,
      records: records.length,
      parse,
      load,
      derive: performance.now() - started,
    };
  }

  /** Works out everything again, from every row the store holds, in one transaction. */
  workOutAll(): void {
    this.store.db.transaction(() => {
      this.#current.workOutAll();
      this.#entries.workOutAll();
      this.#medications.workOutAll();
      this.#rows.workOutAll();
    });
  }
}

/** How many of a take's files are read at once. */
const READING = 16;

/** `work` done on each of `items`, at most `limit` at a time, its results in the items' order; none starts after one fails. */
async function inOrder<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const at = next++;
      try {
        results[at] = await work(items[at] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

/**
 * The records the files from number `first` on touch: those their records, revisions and versions are of; those named by
 * a judgment they file, take back (an act that invalidates it) or replace, or by a judgment of an agent they say is a
 * person, directly or by a revision of theirs; those with a revision an act such a judgment names brought, since a
 * ClockDiscounted may make that revision current (C7); and those whose current version names a patient profile such a
 * judgment names, or one they say is the subject, since whether those are left out of every entry turns on it.
 */
function touched(store: PodStore, first: number): string[] {
  return store.db
    .prepare(
      `WITH judged(iri) AS (
         SELECT iri FROM judgment WHERE file >= ?
         UNION SELECT judgment.iri FROM is_a JOIN judgment ON judgment.attributed_to = is_a.subject
               WHERE is_a.file >= ? AND is_a.class = 'prov:Person'
         UNION SELECT invalidated.thing FROM activity JOIN activity_invalidated invalidated
               ON invalidated.activity = activity.iri WHERE activity.file >= ?
         UNION SELECT replaces.replaced FROM judgment JOIN judgment_replaces replaces
               ON replaces.judgment = judgment.iri WHERE judgment.file >= ?),
       named(member) AS (
         SELECT member.member FROM judged JOIN judgment_member member ON member.judgment = judged.iri)
       SELECT iri AS record FROM record WHERE file >= ?
       UNION SELECT record FROM revision WHERE file >= ? AND record IS NOT NULL
       UNION SELECT record FROM version WHERE file >= ? AND record IS NOT NULL
       UNION SELECT record.iri FROM named JOIN record ON record.iri = named.member
       UNION SELECT revision.record FROM named JOIN revision ON revision.iri = named.member
             WHERE revision.record IS NOT NULL
       UNION SELECT current.record FROM named JOIN version ON version.patient = named.member
             JOIN current ON current.version = version.iri
       UNION SELECT current.record FROM is_a JOIN version ON version.patient = is_a.subject
             JOIN current ON current.version = version.iri WHERE is_a.file >= ? AND is_a.class = 'cascade:Subject'
       UNION SELECT revision.record FROM named JOIN revision_activity brought ON brought.activity = named.member
             JOIN revision ON revision.iri = brought.revision WHERE revision.record IS NOT NULL`,
    )
    .all(...Array<number>(8).fill(first))
    .map((row) => String(row["record"]));
}
