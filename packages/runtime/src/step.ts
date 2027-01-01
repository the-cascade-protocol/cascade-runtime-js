import type { Files } from "./files.js";
import { Graph } from "./graph.js";
import type { IdsAndTime } from "./ids.js";
import type { Layout } from "./layout.js";
import type { StepWrites } from "./pod.js";
import { Refusal } from "./refusal.js";
import type { MatcherRule } from "./matcher.js";
import type { NegativeStatement } from "./negatives.js";
import { RDF, type Triple } from "./rdf.js";
import type { StoreFactory } from "./store.js";

export { Refusal };
export {
  type Diagnostics,
  type RefusalCode,
  UnreadablePath,
} from "./refusal.js";

export const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

/** What an import is doing, as it begins each part, with what is done so far. */
export interface ImportProgress {
  readonly part: "loading the adapter" | "converting" | "saving" | "judging";
  /** How many of the part's documents, or of judging's steps, are done, where they are counted. */
  readonly done?: number;
  /** How many there are, where they are counted. */
  readonly of?: number;
}

/** Told of each part of an import as it begins; the import goes on once what it returns settles. */
export type OnProgress = (progress: ImportProgress) => void | Promise<void>;

/** What a step is performed with. */
export interface StepContext {
  /** The pod's address, which every file of it is named from. */
  readonly address: string;
  readonly subject: string;
  /** The pod as the steps before this one left it. */
  readonly pod: Files;
  readonly time: IdsAndTime;
  readonly writes: StepWrites;
  readonly newStore: StoreFactory;
  /** Where the pod files what a step writes. */
  readonly layout: Layout;
  /** The vocabulary, whose queries the matcher runs. */
  readonly vocabulary: Files;
  /** The writer's last snapshot, which its next act's snapshot names as its first parent; none for a new writer. */
  readonly lastSnapshot?: string;
  /** What the store kept beside the pod holds, as it stands before the step. */
  readonly held: HeldState;
}

/** A file a step wrote, with its statements where the runtime wrote it from triples. */
export interface WrittenFile {
  readonly path: string;
  readonly triples?: readonly Triple[];
}

/** A store kept beside a pod: what it holds, read for a step, and told of every file a step writes. */
export interface KeptStore {
  readonly held: HeldState;
  written(files: readonly WrittenFile[]): Promise<void>;
  /**
   * Runs a step's work, from its perform to `written`: when it throws, what it did to the store is undone, so a step the
   * pod did not take (a failed write, a refusal) leaves the store as it was.
   */
  step?<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Told that a step failed once its files began to land: the pod may hold some of them, which the store did not take,
   * so the store no longer matches the pod, and where it is kept it is made again at the next open.
   */
  missed?(): void;
  /** Keeps the store, where it is kept between sessions, at the pod's revision now: the pod calls it after each step. */
  keep?(): Promise<void>;
  /** Lets go of what the store holds open, a file it is kept in among it; the pod calls it as it closes, last. */
  close?(): Promise<void>;
}

/** A revision the pod holds, as an import reads it to tell what an arrival adds. */
export interface HeldRevision {
  readonly revision: string;
  readonly record: string;
  readonly version: string;
  /** The revisions it follows (`prov:wasRevisionOf`). */
  readonly previous: readonly string[];
  readonly sourceVersion?: string;
  /** Its source change time (`pav:lastUpdateOn`). */
  readonly changed?: string;
  readonly observed?: string;
  readonly documents: readonly string[];
}

/** What the pod holds of some records, read in one batch each. */
export interface HeldState {
  /** Every statement the pod's files make whose subject is one of these IRIs, read by its key. */
  statedOf(subjects: readonly string[]): readonly Triple[];
  /**
   * Each assertion of a matcher judgment under one of the rules that no act invalidates, with the rule and the rule
   * list version it was asserted under (N15).
   */
  standingAssertions(rules: readonly string[]): readonly {
    readonly assertion: string;
    readonly rule: string;
    readonly version: string;
  }[];
  /**
   * Whether an act in the first-parent ancestry of the snapshot `head` added one of the files at `paths` (findings it
   * filed) that no person's judgment answers: neither an Acknowledged of the kind ClockBehind nor a ClockDiscounted
   * naming the act stands, one that no act invalidates and no judgment that stands replaces.
   */
  filedUnanswered(head: string, paths: readonly string[]): boolean;
  /** The profiles held back (M2a): a counting NotAbout of each, and a person's standing About against it. */
  heldBackProfiles(): readonly string[];
  /** The patient profiles, IRIs, the versions of the revisions the act generated name. */
  patientsNamedBy(activity: string): readonly string[];
  /**
   * Of the documents the subject's records' revisions came from (the records the matcher takes, M2), the server base
   * URLs they name, and for those that name none, the label of who each is attributed to, or the name a version of that
   * agent's record states.
   */
  sourcesOf(): {
    readonly servers: readonly string[];
    readonly authors: readonly string[];
  };
  /** The records' revisions, and the types the pod's files give each. */
  revisionsOf(records: readonly string[]): {
    readonly revisions: readonly HeldRevision[];
    readonly kinds: ReadonlyMap<string, readonly string[]>;
  };
  /**
   * Whether a pull that retrieved the document again at the time says something new: the document gave a state that
   * carries no source change time, or one `notGivenSinceWithdrawn` names, a revision of its own or one it repeats, and
   * no import states it retrieved it then.
   */
  retrievedAnew(document: string, retrieved: string): boolean;
  /** Whether the version was seen at the source change time, an arrival that ranks by it having given it. */
  seenChanged(version: string, changed: string): boolean;
  /** Each record's current version, the ladder's pick (C2); none for one that has none. */
  currentOf(records: readonly string[]): ReadonlyMap<string, string>;
  /**
   * Of each record whose current version is one by which its source took it back, known from files with no date alone,
   * its other versions that no live pull is known to have given since (A3, C2): with the files given taken in, as
   * `currentWith` does.
   */
  notGivenSinceWithdrawn(
    records: readonly string[],
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
  ): ReadonlyMap<string, ReadonlySet<string>>;
  /** `currentOf` with the files given taken in first, those the store does not hold: what it holds is left as it was. */
  currentWith(
    records: readonly string[],
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
  ): ReadonlyMap<string, string>;
  /**
   * The arrivals the matcher has not taken, oldest first (M1): each import, session of hand entry, connect to a server or
   * sync that brought a record the matcher takes and that no matcher run is informed by, and each that brought a record
   * that is the subject's now, where something said of whose it is, as a late claim, is named by none of its runs.
   */
  notTaken(): readonly string[];
  /**
   * The version the pod names of each series a matcher Same that an assertion still keeps used another version of (M7,
   * M10): where the tables do not hold it, the Same counts on what a device that holds it finds.
   */
  namedOverUsed(): readonly string[];
  /**
   * Of each member that is a record with a current version, or a revision, the documents its current revision, or it,
   * was derived from: none for one entered by hand. A member that is neither is not in the map.
   */
  shownFrom(
    members: readonly string[],
  ): ReadonlyMap<string, ReadonlySet<string>>;
  /** The version of each series the pod names (M10), by series: of those its own files describe, the newest. */
  namedVersions(): ReadonlyMap<string, readonly string[]>;
  /**
   * A matcher run over the store for the records the act made (M1), under the rule list given, its files for the step
   * to write, none where the store matches nothing. With `owedOnly`, of an act a run has taken already, only the
   * records something was said of since, where there are any; without it, all the act made. With what the run's act names of whose the records are, the judgments it used
   * and the retractions it was influenced by, and whether the runs informed by the act that the pod holds name them all.
   */
  match(
    activity: string,
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables?: StoreTables,
    owedOnly?: boolean,
  ): Promise<{
    readonly files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[];
    readonly used: readonly string[];
    readonly influencedBy: readonly string[];
    readonly informed: boolean;
  }>;
  /**
   * A recheck over the store (M7) under the rule list given, the tables taken in first: its files for the step to
   * write. None where the store has no rule list to recheck under.
   */
  recheck(
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables: StoreTables,
  ): Promise<{
    readonly files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[];
  }>;
  /**
   * The pod opened with the tables over the store (O1), adopting the versions whose descriptions are given, the rules
   * of the rule list the pod names given (none when it names none or M11 refuses it): its files for the step to write.
   */
  open(
    described: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
    named: readonly MatcherRule[],
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables: StoreTables,
  ): Promise<{
    readonly files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[];
  }>;
}

/**
 * The pod's reference tables as a store takes them in: their index (`references.ttl`) and the rows of a version it
 * lists, none where the tables hold none.
 */
export interface StoreTables {
  readonly index: readonly Triple[];
  rows(version: string): Promise<readonly Triple[] | undefined>;
  /**
   * Only the rows of a version that the pod's values can find: its codes, as IRIs and as literals a code system names.
   * A store that has it takes in no more of a table than its records can reach, and only the current version of each
   * series (M10); one without it takes every row of every version.
   */
  rowsAbout?(
    version: string,
    values: {
      readonly iris: ReadonlySet<string>;
      readonly literals: ReadonlySet<string>;
    },
  ): Promise<readonly Triple[] | undefined>;
}

/** A version of the matcher's rule list and the rules it holds. */
export interface StoreRuleList {
  readonly version: string;
  readonly rules: readonly MatcherRule[];
  /** The vocabulary's `cascade:NegativeStatements`, which M26 and the reads that count read; none when not given. */
  readonly negatives?: readonly NegativeStatement[];
}

/**
 * `recorder`, whoever runs the pod, as the agent of an association in `cascade:EntererRole`: an absolute IRI.
 *
 * @throws Refusal when it is none.
 */
export function recorderIri(recorder: string): string {
  if (!URL.canParse(recorder) || /[\s<>"{}|\\^`]/.test(recorder))
    throw new Refusal(
      `the option recorder must be an absolute IRI, not ${JSON.stringify(recorder)}`,
    );
  return recorder;
}

/** Whether the pod's files type `agent`, as the pod keeps them. */
export async function typedInPod(
  context: Pick<StepContext, "held">,
  agent: string,
): Promise<boolean> {
  return context.held
    .statedOf([agent])
    .some(([, p]) => p.value === `${RDF}type`);
}

/** A file a step is given: an entry's or a person's judgment's Turtle. */
export interface StepFile {
  readonly bytes: Uint8Array;
  /** The IRI its Turtle is parsed against. */
  readonly base: string;
  /** What its refusals and errors call it. */
  readonly name: string;
  /** Of an entry: whether its session's start is a day it was put in with (D1a), and not when it was written. */
  readonly isStartGiven?: boolean;
}

/** A step's file, parsed: Turtle that does not parse refuses the step. */
export async function parseStepFile(
  file: StepFile,
  newStore: StoreFactory,
): Promise<Graph> {
  const store = newStore();
  let triples;
  try {
    triples = await store.parse(file.bytes, file.base);
  } catch (error) {
    throw new Refusal(
      `${file.name} is no Turtle: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return new Graph(triples);
}
