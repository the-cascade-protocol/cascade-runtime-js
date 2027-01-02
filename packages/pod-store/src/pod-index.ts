import { measure } from "./measure.js";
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
import { ingredientsChanged } from "./ingredient-codes.js";
import { Laboratory } from "./laboratory.js";
import { Medications } from "./medications.js";
import type { Meanings } from "./meanings.js";
import type { PodMatcher } from "./matcher.js";
import { keepNegatives } from "./negatives.js";
import { Reads } from "./reads.js";
import { ShortReferences } from "./short-references.js";
import { TableRows } from "./tables.js";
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
  readonly #laboratory: Laboratory;
  readonly #medications: Medications;
  readonly #parser = new OxigraphStore();
  readonly #loads: (path: string) => boolean;
  readonly #touched: Touched;
  /**
   * The matcher that judges the app's joins again as what a step touches changes (M28), none while the store has no rule
   * list to ask. Asked at each take, so that a join is never read as it was before the step.
   */
  judging?: () => Promise<PodMatcher | undefined>;
  /** How many files the store held when the planner's statistics were last taken here; undefined before the first take. */
  #measured: number | undefined;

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
    this.facts = new Facts(store.db, meanings);
    this.held = new StoreHeld(store);
    this.references = new ShortReferences(store.db);
    this.#current = new CurrentRevisions(store.db);
    this.#entries = new Entries(store.db);
    this.#rows = new EntryRows(store.db);
    this.#laboratory = new Laboratory(store.db, new TableRows(store.db));
    this.#medications = new Medications(store.db);
    if (meanings !== undefined && keepNegatives(store.db, meanings.negatives)) {
      this.#entries.workOutAll();
      this.#rows.workOutAll();
    }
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
    const matcher = await this.judging?.();
    let worked = 0;
    let load = 0;
    let grown: number | undefined;
    // One transaction: the files and everything worked out from them land together, or none of it does.
    this.store.transaction(() => {
      const held = this.store.loads;
      grown = this.#grown(parsed.length);
      // The indexes are made again from the whole table only when this take itself brings as many files as it held.
      this.store.loadAll(parsed, {
        reindexing: grown !== undefined && parsed.length >= held,
      });
      if (grown !== undefined) measure(this.store.db);
      const touched = this.#touched.of(since + 1);
      load = performance.now() - started;
      started = performance.now();
      const { seenAgain } = touched;
      worked = touched.records.length + seenAgain.length;
      const picked = this.#current.workOut(
        [...touched.records, ...seenAgain],
        touched.stated,
      );
      // Of a record whose state was only given again, the entry it is in can change with its revision alone.
      const records = [
        ...new Set([
          ...touched.records,
          ...this.#touched.withClinicians(
            seenAgain.filter((record) => picked.has(record)),
          ),
        ]),
      ].sort();
      this.references.workOut(since + 1, records);
      const judged = matcher?.judgeAgain(records).moved ?? [];
      const moved = this.#entries.workOut(new Set([...records, ...judged]));
      // A medication's lifecycle and exposure, which the matcher's medication rules read (M15, M16).
      this.#medications.workOut([...records, ...moved.records]);
      this.#rows.workOut(
        [
          ...moved.entries,
          ...this.#rows.entriesOf([
            ...records,
            ...this.#rows.answerMates(
              [...records, ...moved.records],
              seenAgain,
            ),
          ]),
          // A record of `seenAgain` whose revision is another now is one of `records`: of the rest, only when each was
          // last seen has changed.
          ...this.#rows.entriesSeenAgain(seenAgain),
          ...this.#rows.placedFrom([...records, ...seenAgain]),
          ...this.#rows.stoppedUnder(records),
        ],
        seenAgain,
      );
      // A file may name another version of a table the pod's.
      this.#laboratory.refresh();
      if (ingredientsChanged(this.store.db)) this.#rows.settleAgain();
      // Again, now that the tables worked out from the files are filled too.
      if (grown !== undefined) measure(this.store.db);
    });
    this.#measured = grown ?? this.#measured;
    this.store.workedOut();
    return {
      files: parsed.length,
      records: worked,
      parse,
      load,
      derive: performance.now() - started,
    };
  }

  /**
   * How many files the store will hold with `added` more, once that is twice what it held when the planner's statistics
   * were last taken; undefined until then, and while it holds only a few. A pod's first import goes into a store measured while it held
   * almost nothing, where SQLite reads a whole table to find one row, believing the table holds one.
   */
  #grown(added: number): number | undefined {
    const held = this.store.loads;
    const files = held + added;
    this.#measured ??= held;
    return files > FEW && files >= 2 * this.#measured ? files : undefined;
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
 * The records a state of which one of the acts, a query of `iri`, gave again: by a document it used that names a revision
 * or a state of its own, or by retrieving again one a revision was read from.
 */
function repeatedBy(acts: string): string[] {
  const used = `FROM (${acts}) act CROSS JOIN activity_used used ON used.activity = act.iri`;
  const said = `${used} CROSS JOIN other said INDEXED BY other_subject ON said.subject = used.used
    AND said.predicate = 'cascade:repeatsState'`;
  return [
    `SELECT revision.record ${said} CROSS JOIN revision ON revision.iri = said.object WHERE revision.record IS NOT NULL`,
    `SELECT version.record ${said} CROSS JOIN repeated_state state ON state.iri = said.object
     CROSS JOIN version ON version.iri = state.version WHERE version.record IS NOT NULL`,
    `SELECT revision.record ${used}
     CROSS JOIN activity again ON again.iri = act.iri AND again.retrieved_again_on IS NOT NULL
     CROSS JOIN revision_document read INDEXED BY revision_document_document ON read.document = used.used
     CROSS JOIN revision ON revision.iri = read.revision WHERE revision.record IS NOT NULL`,
  ];
}

/**
 * The records the files from number `first` on touch: those their records, revisions and versions are of; those named by
 * a judgment they file, take back (an act that invalidates it, which brings back the judgments it replaced) or replace, or by a judgment of an agent they say is a
 * person, directly or by a revision of theirs; those with a revision an act such a judgment names brought, since a
 * ClockDiscounted may make that revision current (C7); and those whose current version names a patient profile such a
 * judgment names, or one they say is the subject, since whether those are left out of every entry turns on it.
 *
 * Apart from those (`seenAgain`), the records a state of which an import in the files gave again, or an act such a
 * judgment names: the state is ranked by when it was last given (C1), and nothing else of the record is touched.
 *
 * And the practitioners these records' versions, and the documents their revisions were read from, name as
 * participants, and those the new files' own participants name, as a header that arrives after its document does:
 * whether a practitioner's record is in an entry turns on what names it.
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
  readonly #repeated: readonly Statement[];
  readonly #repeatedIn: readonly Statement[];
  #clinicians: Statement | undefined;
  #linked: readonly Statement[] | undefined;

  constructor(private readonly db: Database) {
    const each = (...sql: string[]): Statement[] =>
      sql.map((one) => db.prepare(one));
    this.#fresh = each(
      "SELECT iri AS record FROM record WHERE file >= ?",
      "SELECT record FROM revision WHERE file >= ? AND record IS NOT NULL",
      "SELECT record FROM version WHERE file >= ? AND record IS NOT NULL",
      // A record the store holds that a file gives another class, on its own.
      `SELECT record.iri AS record FROM is_a CROSS JOIN record ON record.iri = is_a.subject WHERE is_a.file >= ?`,
      // What says a revision was a person's entry (`entered`, src/entry-rows.ts) may come in a file after the revision's:
      // the session's class, or the class of a person who took part in it. Joined in the order written, from the few
      // sessions or persons: told the tables' sizes, SQLite starts from every revision.
      `SELECT revision.record FROM is_a CROSS JOIN revision_activity wrote ON wrote.activity = is_a.subject
       CROSS JOIN revision ON revision.iri = wrote.revision
       WHERE is_a.file >= ? AND is_a.class = 'cascade:HandEntrySession' AND revision.record IS NOT NULL`,
      `SELECT revision.record FROM is_a CROSS JOIN association who ON who.agent = is_a.subject
       CROSS JOIN activity_association made ON made.association = who.iri
       CROSS JOIN revision_activity wrote ON wrote.activity = made.activity
       CROSS JOIN revision ON revision.iri = wrote.revision
       WHERE is_a.file >= ? AND is_a.class = 'prov:Person' AND revision.record IS NOT NULL`,
    );
    this.#judged = each(
      "SELECT iri FROM judgment WHERE file >= ?",
      `SELECT judgment.iri FROM is_a CROSS JOIN judgment ON judgment.attributed_to = is_a.subject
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
      "SELECT DISTINCT member FROM judgment_member WHERE judgment IN (SELECT value FROM json_each(?))",
    ) as [Statement];
    this.#by = each(
      "SELECT iri AS record FROM record WHERE iri IN (SELECT value FROM json_each(?))",
      "SELECT record FROM revision WHERE iri IN (SELECT value FROM json_each(?)) AND record IS NOT NULL",
      `SELECT current.record FROM version JOIN current ON current.version = version.iri
       WHERE version.patient IN (SELECT value FROM json_each(?))`,
      `SELECT revision.record FROM revision_activity brought JOIN revision ON revision.iri = brought.revision
       WHERE brought.activity IN (SELECT value FROM json_each(?)) AND revision.record IS NOT NULL`,
    );
    this.#repeated = each(
      ...repeatedBy("SELECT iri FROM activity WHERE file >= ?"),
    );
    this.#repeatedIn = each(
      ...repeatedBy("SELECT value AS iri FROM json_each(?)"),
    );
    [this.#subject] = each(
      `SELECT current.record FROM is_a CROSS JOIN version ON version.patient = is_a.subject
       CROSS JOIN current ON current.version = version.iri WHERE is_a.file >= ? AND is_a.class = 'cascade:Subject'`,
    ) as [Statement];
  }

  /** The practitioners' records that the versions of `records`, and the documents they were read from, name. */
  #namedBy(records: readonly string[]): DatabaseRow[] {
    this.#clinicians ??= this.db.prepare(
      `WITH wanted (value) AS MATERIALIZED (SELECT value FROM json_each(?)),
       holder (iri) AS MATERIALIZED (
         SELECT version.iri FROM wanted
         CROSS JOIN version INDEXED BY version_record ON version.record = wanted.value
         UNION
         SELECT came.document FROM wanted
         CROSS JOIN revision INDEXED BY revision_record ON revision.record = wanted.value
         CROSS JOIN revision_document came ON came.revision = revision.iri),
       holding (iri) AS MATERIALIZED (
         SELECT iri FROM holder
         UNION
         SELECT link.object FROM holder CROSS JOIN other link INDEXED BY other_subject ON link.subject = holder.iri
           AND link.predicate IN ('cascade:dispenseRequest', 'cascade:dispensedSubstitution'))
       SELECT record.iri AS record FROM holding
       CROSS JOIN other link INDEXED BY other_subject ON link.subject = holding.iri
         AND link.predicate IN (SELECT predicate FROM participation_link)
       CROSS JOIN other who INDEXED BY other_subject ON who.subject = link.object
         AND who.predicate = 'cascade:participantPractitioner'
       CROSS JOIN record ON record.iri = who.object`,
    );
    return this.#clinicians.all(JSON.stringify(records));
  }

  /**
   * The practitioners' records named by the participants of the files from number `first` on: by a participant's own
   * statement, or by a link to a participant. The `+` keeps each query going from the new files' rows.
   */
  #linkedSince(first: number): DatabaseRow[] {
    this.#linked ??= [
      `SELECT record.iri AS record FROM other who
       CROSS JOIN record ON record.iri = who.object
       WHERE who.file >= ? AND +who.predicate = 'cascade:participantPractitioner'`,
      `SELECT record.iri AS record FROM other link
       CROSS JOIN other who INDEXED BY other_subject ON who.subject = link.object
         AND who.predicate = 'cascade:participantPractitioner'
       CROSS JOIN record ON record.iri = who.object
       WHERE link.file >= ? AND +link.predicate IN (SELECT predicate FROM participation_link)`,
    ].map((sql) => this.db.prepare(sql));
    return this.#linked.flatMap((statement) => statement.all(first));
  }

  /** The records, and the practitioners' records their versions and documents name. */
  withClinicians(records: readonly string[]): string[] {
    return records.length === 0
      ? []
      : [
          ...records,
          ...this.#namedBy(records).map((row) => String(row["record"])),
        ];
  }

  /** The records, in order, that the files from number `first` on touch; `stated`, those whose own statements they hold. */
  of(first: number): {
    records: string[];
    stated: ReadonlySet<string>;
    seenAgain: string[];
  } {
    const records = new Set<string>();
    const again = this.#repeated.flatMap((statement) => statement.all(first));
    const add = (rows: readonly DatabaseRow[], column: string): string[] => {
      const names = rows.map((row) => String(row[column]));
      for (const name of names) records.add(name);
      return names;
    };
    for (const statement of this.#fresh) add(statement.all(first), "record");
    const stated = new Set(records);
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
        for (const statement of this.#repeatedIn)
          again.push(...statement.all(members));
      }
    }
    add(this.#subject.all(first), "record");
    if (records.size > 0) add(this.#namedBy([...records]), "record");
    add(this.#linkedSince(first), "record");
    const seenAgain = new Set(again.map((row) => String(row["record"])));
    return {
      records: [...records].sort(),
      stated,
      seenAgain: [...seenAgain].filter((record) => !records.has(record)).sort(),
    };
  }
}
