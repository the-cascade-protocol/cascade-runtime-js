import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type {
  Files,
  KeptStore,
  Layout,
  ParsedReference,
  StoreRuleList,
  StoreTables,
} from "@cascade-runtime/runtime";
import { parseReference } from "@cascade-runtime/runtime";
import type { PodStore } from "./index.js";
import { PodMatcher } from "./matcher.js";
import { loadedBy, PodIndex } from "./pod-index.js";
import { Reads } from "./reads.js";
import type { Referred } from "./short-references.js";
import {
  dumpTables,
  restoreTables,
  TABLES_INDEX,
  TableRows,
  type TakenTables,
  takeTables,
  tablesGrown,
} from "./tables.js";

/** The store's SQL, as the package ships it: read from its files on Node, bundled in a browser. */
export interface StoreSql {
  readonly layout: string;
  readonly derived: string;
  /**
   * The build of the code that works the store out: on Node the stamp of what the package derives (`DERIVE_STAMP`), in a
   * browser the runtime's commit. A store kept by another build is made again.
   */
  readonly build: string;
}

/** What made a kept store: its SQL and the build that works it out. A store made by anything else is made again. */
function madeBy(sql: StoreSql): string {
  return bytesToHex(
    sha256(utf8ToBytes(`${sql.layout}|${sql.derived}|${sql.build}`)),
  );
}

/** Where a platform keeps a store between sessions: a file on Node, an IndexedDB database in a browser. */
export interface StoreShelf {
  /**
   * The store kept at `place` when `madeBy` made it at the pod's revision `revision`; any other is removed so that it is
   * made again, and "held" when it cannot be, so this open keeps its store in memory and leaves the kept one alone.
   * A store whole in every way but its revision, which `madeBy` made at another, is asked of `behind`, and kept to be
   * taken up to date when that says so, removed when it does not.
   */
  open(
    place: string,
    madeBy: string,
    revision: string,
    behind?: (store: PodStore) => Promise<boolean>,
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
  /** What `keepRows` kept beside the store at `place`: none when nothing is kept, or what is kept is no longer sound. */
  rowsKept?(place: string): Promise<unknown>;
  /** Keeps, beside the store at `place`, what a store took in of the reference tables, for the store made after it. */
  keepRows?(place: string, rows: TakenTables): Promise<void>;
  /**
   * Keeps a copy of a store held in memory at `place`, as `keep` does, and leaves the store open: a browser's, which
   * keeps nothing until it is copied out. A store kept in a file has none.
   */
  save?(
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

/** Whether `store` was kept by `madeBy`, at whatever revision; a store that cannot say is not. */
export function keptMadeBy(store: PodStore, madeBy: string): boolean {
  try {
    const kept = store.db.prepare("SELECT made_by FROM kept").get() as
      { made_by: string } | undefined;
    return kept?.made_by === madeBy;
  } catch {
    return false;
  }
}

/** The store's read calls, as the model's tools call them. */
export interface StoreCalls {
  record: Reads["record"];
  counts: Reads["counts"];
  review: Reads["review"];
  leftOut: Reads["leftOut"];
  imports: Reads["imports"];
  activity: Reads["activity"];
  audit: Reads["audit"];
  people: Reads["people"];
  classesOf: Reads["classesOf"];
  modelOf: Reads["modelOf"];
  standingJudgment: Reads["standingJudgment"];
  import: Reads["import"];
  subjects: Reads["subjects"];
  entries: PodIndex["calls"]["entries"];
  entry: PodIndex["calls"]["entry"];
  allFacts: PodIndex["calls"]["allFacts"];
  personFacts: PodIndex["calls"]["personFacts"];
  labResults: PodIndex["facts"]["labResults"];
  medicationHistory: PodIndex["facts"]["medicationHistory"];
  leadStatements: PodIndex["facts"]["leadStatements"];
  variants: PodIndex["facts"]["variants"];
  variantReports: PodIndex["facts"]["variantReports"];
  holds: PodIndex["facts"]["holds"];
  judgment: PodIndex["facts"]["judgment"];
  recordFrom: PodIndex["facts"]["recordFrom"];
  joinedBy: PodIndex["facts"]["joinedBy"];
  exportLens: PodIndex["facts"]["exportLens"];
  codeNames: TableRows["codeNames"];
  retiredCodes: TableRows["retiredCodes"];
  variantRows: TableRows["variantRows"];
  /** The short reference of the thing named `iri`, or undefined for a thing with none, or whose reference is a clash's. */
  referenceOf(iri: string): string | undefined;
  /** What the reference points at, or undefined when nothing has it or two things do (R6). */
  referenceTo(reference: ParsedReference): Referred | undefined;
}

/** A store a pod keeps, as `openPod`'s `store` option gives it. */
export type Kept = KeptStore & {
  readonly index: PodIndex;
  readonly reads: StoreCalls;
  /** Whether the store was made from the pod's files at this open, rather than opened as it was kept. */
  readonly made: boolean;
};

/** What a store kept beside a pod is given beside the pod's files. */
export interface StoreInputs {
  /** Settles once the pod's files can be parsed: a browser's parser loads with its engine. */
  parsing?(): Promise<unknown>;
  /**
   * What the matcher reads, as a read reads it: the tables, which a store made takes in the rows its codes find of, as a
   * matcher run would, and the rule list, under which it works out the everyday lens's check (M7), as a recheck does.
   */
  matcher?(): Promise<{
    readonly tables: StoreTables;
    readonly ruleList: () => Promise<StoreRuleList | undefined>;
  }>;
  /** The pod's layout: the files a build loads, which the store takes, and the matcher's. */
  readonly layout: Layout;
}

/**
 * A store kept beside a pod on `shelf`: every file of the pod a build loads taken in when it opens, then every file a step writes
 * as the step writes it. Given `beside`, the store is kept between sessions: one kept at the pod's revision now is opened
 * as it is, and any other is made again from the pod's files and the tables, and kept at once, so the next open reads it
 * as it is; `keep` keeps it again after a step. Without it the store is in memory.
 */
export async function keptOn(
  shelf: StoreShelf,
  sql: StoreSql,
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside: { readonly path: string; revision(): Promise<string> } | undefined,
  inputs: StoreInputs,
): Promise<Kept> {
  const by = madeBy(sql);
  const revision = await beside?.revision();
  const loads = loadedBy(inputs.layout);
  /**
   * The pod's files a store kept at another revision does not hold, when it holds no file the pod has not: files that
   * arrived from outside (a sync, another device), which are taken in rather than the store made again. A store that
   * holds a file the pod no longer lists, or all of them, is made again.
   */
  let arrived: string[] | undefined;
  const behind = async (old: PodStore): Promise<boolean> => {
    const listed = (await pod.list("")).filter(loads).sort();
    const held = new Set(
      old.db
        .prepare("SELECT path FROM file")
        .all()
        .map((row) => String(row["path"])),
    );
    const there = new Set(listed);
    for (const path of held)
      if (!there.has(path) && !path.startsWith(TABLES_INDEX)) return false;
    arrived = listed.filter((path) => !held.has(path));
    return arrived.length > 0;
  };
  const found =
    beside === undefined || revision === undefined
      ? undefined
      : await shelf.open(beside.path, by, revision, behind);
  // A store another open holds is left to it: this open's store is in memory and is not kept.
  const kept = found === "held" ? undefined : beside;
  const made = found === "held" || found === undefined;
  const store = made ? shelf.make(kept?.path) : found;
  const index = new PodIndex(store, pod, address, inputs.layout);
  /**
   * Whether the store holds what the pod does: not during a take, nor ever after one that failed or a step that failed
   * once its files began to land.
   */
  let matches = true;
  /** How many files the store had taken in when it last matched the pod. */
  let synced = 0;
  const caughtUp = !made && arrived !== undefined;
  // The tables' rows an earlier session found for the pod's codes, which the store made again need not find again.
  if (made && kept !== undefined)
    restoreTables(store.db, await shelf.rowsKept?.(kept.path));
  if (made || caughtUp) {
    // Making the store parses the pod's files, which needs the parser ready: a browser's loads with its engine.
    await inputs.parsing?.();
    await index.take(made ? (await pod.list("")).sort() : (arrived ?? []));
    const matcher = await inputs.matcher?.();
    if (matcher !== undefined) {
      await takeTables(store, matcher.tables);
      const rules = await matcher.ruleList();
      // The everyday lens counts no matcher Same the check finds stale, from the first read.
      if (rules !== undefined)
        await new PodMatcher(store, inputs.layout, rules, {
          index: matcher.tables.index,
        }).recheck(false);
    }
  }
  // The planner has no statistics for a store just made, which no read of it has yet had: it learns the tables' sizes now,
  // from a sample, so that no query is planned as if each table held one row.
  if (made) store.db.exec("PRAGMA analysis_limit=1000; ANALYZE");
  synced = store.loads;
  // A store kept in a file is the file itself: until this session keeps it, it says it holds no revision, so a session
  // that ends without keeping it (a crash, a step the pod never committed) leaves it to be made again.
  if (kept !== undefined && found !== undefined && found !== "held")
    noteKept(store, by, "");
  // Kept at the revision read before the files were: a step that wrote meanwhile leaves it older, so made again.
  if ((made || caughtUp) && kept !== undefined && revision !== undefined)
    await shelf.save?.(store, kept.path, by, revision);
  /**
   * The revision to keep the store at: the pod's as it stands, unless the store took in files no successful step gave
   * it (a matcher run's files for a step that then failed), a take failed or a step could not be undone, when none: it
   * is made again at the next open.
   */
  const keptAt = async (place: { revision(): Promise<string> }) =>
    matches && store.loads === synced && !store.spoiled
      ? await place.revision()
      : "";
  const { calls, reads, facts } = index;
  let tables: TableRows | undefined;
  /** The store's one `TableRows`, made at its first read, its current versions found again at each: a step may name others. */
  const tableRows = () => {
    tables ??= new TableRows(store.db);
    tables.forget();
    return tables;
  };
  /**
   * The full name `given` stands for: itself, or when it is the short reference of a `is` the index resolves, that
   * thing's name. A reference that points at nothing, or at another sort of thing, stays as it is, and is unknown as a
   * name the pod does not hold is.
   */
  const named = (given: string, is: Referred["is"]): string => {
    const parsed = parseReference(given);
    const referred =
      parsed === undefined ? undefined : index.references.resolve(parsed);
    return referred?.is === is ? referred.iri : given;
  };
  return {
    index,
    made,
    held: index.held,
    // A take that failed leaves the store missing files the pod holds, so it matches the pod no more this session.
    async written(files) {
      const matched = matches;
      matches = false;
      await index.take(files);
      synced = store.loads;
      matches = matched;
    },
    step: (work) => store.step(work),
    missed() {
      matches = false;
    },
    // A store in memory is copied out after each step, once its manifest is written; any store is kept as the pod
    // closes, after the last file it writes. A session that ends between a step's files and its keep leaves an older
    // revision, and the next open makes the store again.
    async keep() {
      if (kept === undefined || shelf.save === undefined) return;
      const at = await keptAt(kept);
      if (at !== "") await shelf.save(store, kept.path, by, at);
    },
    async close() {
      if (kept === undefined) store.db.close();
      else {
        // What this session wrote changed the tables' sizes: the statistics of those that changed enough are taken again.
        store.db.exec("PRAGMA analysis_limit=1000; PRAGMA optimize");
        // What the tables gave for the pod's codes this session is kept beside the store, so one made again takes it in.
        if (shelf.keepRows !== undefined && (made || tablesGrown(store.db))) {
          const taken = dumpTables(store.db);
          if (taken !== undefined) await shelf.keepRows(kept.path, taken);
        }
        await shelf.keep(store, kept.path, by, await keptAt(kept));
      }
    },
    reads: {
      record: (id, options) => reads.record(named(id, "record"), options),
      counts: () => reads.counts(),
      review: () => reads.review(),
      leftOut: () => reads.leftOut(),
      imports: (options) => reads.imports(options),
      activity: (options) => reads.activity(options),
      audit: (options) => reads.audit(options),
      people: () => reads.people(),
      classesOf: (name) => reads.classesOf(name),
      modelOf: (name) => reads.modelOf(name),
      standingJudgment: (verdicts, author, members) =>
        reads.standingJudgment(verdicts, author, members),
      import: (id) => reads.import(id),
      subjects: () => reads.subjects(),
      entries: calls.entries.bind(calls),
      entry: (id, options) => calls.entry(named(id, "entry"), options),
      allFacts: () => calls.allFacts(),
      personFacts: () => calls.personFacts(),
      labResults: (options) => facts.labResults(options),
      medicationHistory: () => facts.medicationHistory(),
      leadStatements: (kind, predicates) =>
        facts.leadStatements(kind, predicates),
      variants: () => facts.variants(),
      variantReports: () => facts.variantReports(),
      holds: (iri) => facts.holds(iri),
      judgment: (iri) => facts.judgment(iri),
      recordFrom: (iri) => facts.recordFrom(iri),
      joinedBy: () => facts.joinedBy(),
      exportLens: () => facts.exportLens(),
      codeNames: (codes) => tableRows().codeNames(codes),
      retiredCodes: (codes) => tableRows().retiredCodes(codes),
      variantRows: (variant) => tableRows().variantRows(variant),
      referenceOf: (iri) => index.references.of(iri),
      referenceTo: (reference) => index.references.resolve(reference),
    },
  };
}
