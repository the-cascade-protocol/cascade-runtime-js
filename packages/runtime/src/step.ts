import type { Files } from "./files.js";
import { Graph } from "./graph.js";
import type { IdsAndTime } from "./ids.js";
import type { Layout } from "./layout.js";
import type { StepWrites } from "./pod.js";
import { Refusal } from "./refusal.js";
import type { MatcherRule } from "./matcher.js";
import type { Triple } from "./rdf.js";
import type { Dataset, Rows, StoreFactory, Union } from "./store.js";

export { Refusal };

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
  /**
   * The pod as the matcher reads it before the step, built once for the pod as it stands. The step may add to it and
   * drop from it, through the union, until it releases it; the pod releases it when the step ends.
   */
  matcherView(): Promise<Union>;
  /**
   * Takes the matcher's view out of what the pod keeps, so whatever reads the pod next builds a view of its own, and
   * undoes what the step changed in it where the view is the dataset the pod keeps.
   */
  releaseMatcherView(): Promise<void>;
  /**
   * The dataset the pod keeps as it stands before the step, when it keeps one: every file of it a graph named by the
   * pod's address plus its path, beside the derived state; the files the build writes and the layout may be out of it,
   * lent to the matcher's view. Read only.
   */
  keptDataset(): Promise<Dataset | undefined>;
  /** The query's rows over the pod's RDF files as they stand before the step, but those the build writes, with nothing derived. */
  selectStated(query: string): Promise<Rows>;
  /**
   * What the pod holds of the records named, read in one batch from a store kept beside the pod; when the pod keeps
   * none, an import reads its records' files instead.
   */
  readonly held?: HeldState;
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
  /** The records' revisions, the pod's files holding each record and its revisions, and the types its files give it. */
  revisionsOf(records: readonly string[]): {
    readonly revisions: readonly HeldRevision[];
    readonly files: ReadonlyMap<string, readonly string[]>;
    readonly kinds: ReadonlyMap<string, readonly string[]>;
  };
  /** Each record's current version, the ladder's pick (C2); none for one that has none. */
  currentOf(records: readonly string[]): ReadonlyMap<string, string>;
  /** `currentOf` with the files given taken in first, those the store does not hold: what it holds is left as it was. */
  currentWith(
    records: readonly string[],
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
  ): ReadonlyMap<string, string>;
  /**
   * The arrivals no matcher run is informed by, oldest first: each import, session of hand entry, connect to a server or
   * sync that brought a revision of a record the matcher takes, one of the subject's or a server's (M1).
   */
  notTaken(): readonly string[];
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
   * to write; and whether the pod holds a run informed by the act already. None where the store matches nothing.
   */
  match?(
    activity: string,
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables?: StoreTables,
  ): Promise<{
    readonly files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[];
    readonly informed: boolean;
  }>;
  /**
   * A recheck over the store (M7) under the rule list given, the tables taken in first: its files for the step to
   * write. None where the store has no rule list to recheck under.
   */
  recheck?(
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
  open?(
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
  context: Pick<StepContext, "keptDataset" | "selectStated">,
  agent: string,
): Promise<boolean> {
  const typed = `SELECT ?type WHERE { <${agent}> a ?type } LIMIT 1`;
  const kept = await context.keptDataset();
  const { rows } = await (kept?.select(typed) ?? context.selectStated(typed));
  return rows.length > 0;
}

/** A file a step is given: an entry's or a person's judgment's Turtle. */
export interface StepFile {
  readonly bytes: Uint8Array;
  /** The IRI its Turtle is parsed against. */
  readonly base: string;
  /** What its refusals and errors call it. */
  readonly name: string;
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
