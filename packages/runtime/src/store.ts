import { timedAside } from "./probe.js";
import type { Term, Triple } from "./rdf.js";

export type Row = ReadonlyMap<string, Term>;

export interface Rows {
  readonly variables: readonly string[];
  readonly rows: readonly Row[];
}

export interface LoadOptions {
  /** The named graph the triples go in, which is also the base their relative IRIs resolve against. */
  readonly graph: string;
}

/** A file's Turtle and the graph it is loaded into, which is also the base its relative IRIs resolve against. */
export interface GraphFile {
  readonly graph: string;
  readonly turtle: Uint8Array;
}

export interface LoadFilesOptions {
  /** Each file was loaded into a store before, its Turtle checked then, so it is read again without the checks. */
  readonly parsedBefore?: boolean;
}

/** The failure to load a file that is no Turtle, naming the graph it was to be loaded into. */
export class NotTurtle extends Error {
  constructor(
    readonly graph: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/**
 * Holds named graphs and runs SPARQL over them: a query's default graph is the union of the graphs it is given, and
 * GRAPH reads every graph the store holds.
 */
export interface Store {
  loadTurtle(turtle: Uint8Array | string, options: LoadOptions): Promise<void>;
  /**
   * Loads each file into its graph as `loadTurtle` would, one after another, in as few parses as it can. A file that is
   * no Turtle throws a `NotTurtle`, the files before it loaded.
   */
  loadFiles(
    files: readonly GraphFile[],
    options?: LoadFilesOptions,
  ): Promise<void>;
  /** The Turtle's triples as it writes them, each literal's lexical form kept, its relative IRIs resolved against `base`. */
  parse(turtle: Uint8Array | string, base: string): Promise<Triple[]>;
  add(triples: Iterable<Triple>, options: LoadOptions): Promise<void>;
  /** Removes a graph and its triples. */
  drop(graph: string): Promise<void>;
  select(query: string, union: ReadonlySet<string>): Promise<Rows>;
  ask(query: string, union: ReadonlySet<string>): Promise<boolean>;
  construct(query: string, union: ReadonlySet<string>): Promise<Triple[]>;
  /** For each triple, whether a graph of the union holds it. */
  holds(
    triples: readonly Triple[],
    union: ReadonlySet<string>,
  ): Promise<boolean[]>;
  /** Releases what the store holds; a store freed is never read again. */
  free?(): void;
}

export type StoreFactory = () => Store;

/** A dataset as a query reads it: a default graph and named graphs. */
export interface Dataset {
  select(query: string): Promise<Rows>;
  ask(query: string): Promise<boolean>;
  construct(query: string): Promise<Triple[]>;
}

/**
 * A store read with the union of some of its graphs as the default graph. A graph loaded or added to through it joins
 * the union.
 */
export class Union implements Dataset {
  readonly #graphs: Set<string>;

  constructor(
    readonly store: Store,
    graphs: Iterable<string> = [],
  ) {
    this.#graphs = new Set(graphs);
  }

  get graphs(): ReadonlySet<string> {
    return this.#graphs;
  }

  async loadTurtle(turtle: Uint8Array | string, graph: string): Promise<void> {
    await timedAside("union.loadTurtle", () =>
      this.store.loadTurtle(turtle, { graph }),
    );
    this.#graphs.add(graph);
  }

  /** Loads each file into its graph, as `Store.loadFiles` does; the graphs of the files loaded join the union. */
  async loadFiles(
    files: readonly GraphFile[],
    options?: LoadFilesOptions,
  ): Promise<void> {
    try {
      await timedAside("union.loadFiles", () =>
        this.store.loadFiles(files, options),
      );
    } catch (error) {
      const failed = files.findIndex(
        ({ graph }) => error instanceof NotTurtle && graph === error.graph,
      );
      for (const { graph } of files.slice(0, Math.max(0, failed)))
        this.#graphs.add(graph);
      throw error;
    }
    for (const { graph } of files) this.#graphs.add(graph);
  }

  async add(triples: Iterable<Triple>, graph: string): Promise<void> {
    await timedAside("union.add", () => this.store.add(triples, { graph }));
    this.#graphs.add(graph);
  }

  select(query: string): Promise<Rows> {
    return timedAside("union.select", () =>
      this.store.select(query, this.#graphs),
    );
  }

  ask(query: string): Promise<boolean> {
    return this.store.ask(query, this.#graphs);
  }

  construct(query: string): Promise<Triple[]> {
    return timedAside("union.construct", () =>
      this.store.construct(query, this.#graphs),
    );
  }

  holds(triples: readonly Triple[]): Promise<boolean[]> {
    return timedAside("union.holds", () =>
      this.store.holds(triples, this.#graphs),
    );
  }
}

/** The query's rows, each the values of its variables in order, an unbound one as "". */
export async function selected(
  dataset: Dataset,
  query: string,
): Promise<string[][]> {
  const { rows, variables } = await dataset.select(query);
  return rows.map((row) =>
    variables.map((variable) => row.get(variable)?.value ?? ""),
  );
}
