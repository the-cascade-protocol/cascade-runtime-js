import {
  type Database,
  type DatabaseRow,
  type Files,
  type Layout,
  OxigraphStore,
  type Statement,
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
import type { Meanings } from "./meanings.js";
import { Reads } from "./reads.js";
import { ShortReferences } from "./short-references.js";
import type { PodStore } from "./index.js";

/** Whether the store takes the file at a path in: a Turtle file a build loads, but those the runtime writes again from the others. */
export function loadedBy(
  layout?: Pick<Layout, "loads" | "rebuilt">,
): (path: string) => boolean {
  const rebuilt = new Set(layout?.rebuilt);
  return layout === undefined
    ? (path) => path.endsWith(".ttl")
    : (path) => layout.loads(path) && !rebuilt.has(path);
}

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
  readonly #touched: Touched;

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
    /** What the vocabulary's terms say of a result's flags and a condition's statuses, which the calls that read them need. */
    meanings?: Meanings,
  ) {
    this.#loads = loadedBy(layout);
    this.#touched = new Touched(store.db);
    this.calls = new EntryCalls(store.db, meanings);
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
    // A few files are looked up one by one; many, as a store made takes in, against the paths the store holds.
    const some = files.length <= FEW;
    const held = some
      ? this.store.db.prepare("SELECT 1 FROM file WHERE path = ?")
      : undefined;
    const have = some
      ? undefined
      : new Set(
          this.store.db
            .prepare("SELECT path FROM file")
            .all()
            .map((row) => String(row["path"])),
        );
    const wanted = files
      .map((file) => (typeof file === "string" ? { path: file } : file))
      .filter(
        ({ path }) =>
          this.#loads(path) &&
          (held === undefined
            ? !(have as Set<string>).has(path)
            : held.get(path) === undefined),
      );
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
      this.store.loadAll(parsed);
      records = this.#touched.of(since + 1);
      load = performance.now() - started;
      started = performance.now();
      this.references.workOut(since + 1);
      this.#current.workOut(records);
      const moved = this.#entries.workOut(records);
      // A medication's lifecycle and exposure, which the matcher's medication rules read (M15, M16).
      this.#medications.workOut([...records, ...moved.records]);
      this.#rows.workOut([
        ...moved.entries,
        ...this.#rows.entriesOf([
          ...records,
          ...this.#rows.answerMates([...records, ...moved.records]),
        ]),
      ]);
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

/** How many files a take looks up one by one among those the store holds. */
const FEW = 64;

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
 * a judgment they file, take back (an act that invalidates it, which brings back the judgments it replaced) or replace, or by a judgment of an agent they say is a
 * person, directly or by a revision of theirs; those with a revision a document or an entry session such a judgment names
 * brought, since a ClockDiscounted may make that revision current (C7); those a document such a judgment names states a version of, and
 * those whose version a document they keep states beside a document a judgment or a state names (C8); and those whose current version names a patient profile such a
 * judgment names, or one they say is the subject, since whether those are left out of every entry turns on it.
 *
 * Each part is a query of its own, from the rows of the new files by their file's index, then the few judgments they
 * name: one query over the union of them is planned as an ordered scan of whole tables.
 */
class Touched {
  readonly #fresh: readonly Statement[];
  readonly #judged: readonly Statement[];
  readonly #named: Statement;
  readonly #by: readonly Statement[];
  readonly #subject: Statement;

  constructor(db: Database) {
    const each = (...sql: string[]): Statement[] =>
      sql.map((one) => db.prepare(one));
    this.#fresh = each(
      "SELECT iri AS record FROM record WHERE file >= ?",
      "SELECT record FROM revision WHERE file >= ? AND record IS NOT NULL",
      "SELECT record FROM version WHERE file >= ? AND record IS NOT NULL",
      // What says a revision was a person's entry (`entered`, src/entry-rows.ts) may come in a file after the revision's:
      // the session's class, or the class of a person who took part in it.
      `SELECT revision.record FROM is_a JOIN revision_activity wrote ON wrote.activity = is_a.subject
       JOIN revision ON revision.iri = wrote.revision
       WHERE is_a.file >= ? AND is_a.class = 'cascade:HandEntrySession' AND revision.record IS NOT NULL`,
      `SELECT revision.record FROM is_a JOIN association who ON who.agent = is_a.subject
       JOIN activity_association made ON made.association = who.iri
       JOIN revision_activity wrote ON wrote.activity = made.activity JOIN revision ON revision.iri = wrote.revision
       WHERE is_a.file >= ? AND is_a.class = 'prov:Person' AND revision.record IS NOT NULL`,
      // A version a kept document states, which it or another document a judgment or a state names states too (A11): the
      // arrival wrote no revision, yet what a judgment over that document, or over a state in it, leaves out or asks may
      // now change. A later file may state a new version for a document an earlier one kept.
      `SELECT version.record FROM document_states_version said JOIN version ON version.iri = said.version
       WHERE said.file >= ? AND version.record IS NOT NULL
         AND EXISTS (SELECT 1 FROM document_states_version also WHERE also.version = said.version
           AND (EXISTS (SELECT 1 FROM judgment_member WHERE member = also.document)
                OR EXISTS (SELECT 1 FROM state WHERE state.document = also.document)))`,
    );
    this.#judged = each(
      "SELECT iri FROM judgment WHERE file >= ?",
      `SELECT judgment.iri FROM is_a JOIN judgment ON judgment.attributed_to = is_a.subject
       WHERE is_a.file >= ? AND is_a.class = 'prov:Person'`,
      `SELECT invalidated.thing AS iri FROM activity JOIN activity_invalidated invalidated
       ON invalidated.activity = activity.iri WHERE activity.file >= ?`,
      `SELECT replaces.replaced AS iri FROM judgment JOIN judgment_replaces replaces
       ON replaces.judgment = judgment.iri WHERE judgment.file >= ?`,
      `SELECT replaces.replaced AS iri FROM activity JOIN activity_invalidated invalidated
       ON invalidated.activity = activity.iri JOIN judgment_replaces replaces ON replaces.judgment = invalidated.thing
       WHERE activity.file >= ?`,
    );
    [this.#named] = each(
      `WITH asked (iri) AS (SELECT value FROM json_each(?))
       SELECT member FROM judgment_member WHERE judgment IN asked
       UNION SELECT judged_entry_session FROM judgment WHERE iri IN asked AND judged_entry_session IS NOT NULL`,
    ) as [Statement];
    this.#by = each(
      "SELECT iri AS record FROM record WHERE iri IN (SELECT value FROM json_each(?))",
      "SELECT record FROM revision WHERE iri IN (SELECT value FROM json_each(?)) AND record IS NOT NULL",
      `SELECT current.record FROM version JOIN current ON current.version = version.iri
       WHERE version.patient IN (SELECT value FROM json_each(?))`,
      `SELECT revision.record FROM revision_activity brought JOIN revision ON revision.iri = brought.revision
       WHERE brought.activity IN (SELECT value FROM json_each(?)) AND revision.record IS NOT NULL`,
      `SELECT version.record FROM document_states_version said JOIN version ON version.iri = said.version
       WHERE said.document IN (SELECT value FROM json_each(?)) AND version.record IS NOT NULL`,
      `SELECT revision.record FROM revision_document read JOIN revision ON revision.iri = read.revision
       WHERE read.document IN (SELECT value FROM json_each(?)) AND revision.record IS NOT NULL`,
    );
    [this.#subject] = each(
      `SELECT current.record FROM is_a JOIN version ON version.patient = is_a.subject
       JOIN current ON current.version = version.iri WHERE is_a.file >= ? AND is_a.class = 'cascade:Subject'`,
    ) as [Statement];
  }

  /** The records, in order, that the files from number `first` on touch. */
  of(first: number): string[] {
    const records = new Set<string>();
    const add = (rows: readonly DatabaseRow[], column: string): string[] => {
      const names = rows.map((row) => String(row[column]));
      for (const name of names) records.add(name);
      return names;
    };
    for (const statement of this.#fresh) add(statement.all(first), "record");
    const judged = new Set(
      this.#judged.flatMap((statement) =>
        statement.all(first).map((row) => String(row["iri"])),
      ),
    );
    if (judged.size > 0) {
      const named = this.#named
        .all(JSON.stringify([...judged]))
        .map((row) => String(row["member"]));
      if (named.length > 0) {
        const members = JSON.stringify(named);
        for (const statement of this.#by) add(statement.all(members), "record");
      }
    }
    add(this.#subject.all(first), "record");
    return [...records].sort();
  }
}
