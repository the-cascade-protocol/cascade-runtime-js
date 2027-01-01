import type { AdaptersOf } from "./adapter.js";
import type { CorePodOptions } from "./core-pod.js";
import { type NegativeStatement, negativeStatements } from "./negatives.js";
import { dataset, filesRead } from "./dataset.js";
import {
  type Example,
  type Feature,
  featuresOf,
  readFeature,
} from "./features.js";
import { type Files, folderOf, MemoryFiles, readText } from "./files.js";
import { Graph } from "./graph.js";
import type { Importer } from "./importer.js";
import { isKitStory, kitChecks, KIT_CHECKS, KIT_LENS } from "./kit.js";
import { Layout } from "./layout.js";
import { namedVersions, storeMatcherInputs } from "./matcher.js";
import {
  compile,
  type Compiled,
  type Compiling,
  type EntriesRead,
  type Reading,
} from "./phrases.js";
import {
  blank,
  iri,
  literal,
  ntriples,
  RDF,
  type Term,
  type Triple,
  written,
} from "./rdf.js";
import { referenceIndex, References } from "./references.js";
import {
  importing,
  type Performers,
  PERFORMERS,
  type Proposer,
  type Writer,
  type Looker,
  Replay,
  type Replayed,
  titleOf,
} from "./replay.js";
import type { Shapes } from "./shapes.js";
import {
  Refusal,
  CASCADE,
  type StoreRuleList,
  type StoreTables,
} from "./step.js";
import type { Dataset, StoreFactory, Union } from "./store.js";
import type { Step, ToolsDoor } from "./story.js";
import { peopleOf, type Person, Words } from "./words.js";

const EARL = "http://www.w3.org/ns/earl#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const COUNTS_UNDER_LENS =
  "https://ns.cascadeprotocol.org/cascade#countsUnderLens";
const IN_ENTRY = "https://ns.cascadeprotocol.org/cascade#inEntry";
/** The graph the lens's derived state, as the store reads it, is said to in. */
const LENS_GRAPH = "urn:cascade:counts-under-lens";
const DOAP = "http://usefulinc.com/ns/doap#";
const DCT = "http://purl.org/dc/terms/";
const REFERENCES_GRAPH = "urn:cascade:references";
const TOOLS_GRAPH = "urn:cascade:tools";
const VOCABULARY_GRAPH = "urn:cascade:vocabulary";
const TOOL = "urn:cascade:tool:";
const RDFS_LABEL = "http://www.w3.org/2000/01/rdf-schema#label";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const ONTOLOGY = "ontologies/cascade.ttl";

/**
 * A tool the runtime offers a model, as it declares itself: `kind` the IRI of the kind of act it takes, and `tier` the
 * `skos:notation` of the tier it declares. A tool that declares none leaves it out.
 */
export interface OfferedTool {
  readonly name: string;
  readonly kind?: string;
  readonly tier?: string;
}

/**
 * Adds the tables to the pod as a `Then` reads it: the rows of each series' version current then as a graph named by
 * the version, outside the default graph, and the descriptions of those versions and their series as
 * `urn:cascade:references`, in it. A series whose current version is not in the folder is left out, as the matcher
 * leaves it; so is a series the pod names several current versions of, which the matcher refuses its step over: a read
 * refuses nothing. The rows of a version in `added` are not added again, and without `describe` no description is.
 */
async function addTables(
  union: Union,
  tables: References,
  rows: (version: string) => Promise<readonly Triple[]>,
  added: Set<string>,
  describe = true,
): Promise<void> {
  const named = await namedVersions(union);
  const described: Triple[] = [];
  for (const { value: series } of tables.index.subjects(
    `${RDF}type`,
    iri(`${CASCADE}ReferenceSeries`),
  )) {
    let version: string | undefined;
    try {
      version = tables.current(series, named.get(series) ?? []);
    } catch (error) {
      if (error instanceof Refusal) continue;
      throw error;
    }
    if (version === undefined) continue;
    if (!added.has(version)) {
      added.add(version);
      await union.store.add(await rows(version), { graph: version });
    }
    described.push(
      ...tables.description(version),
      ...tables.description(series),
    );
  }
  if (describe)
    await union.add(await unstated(union, described), REFERENCES_GRAPH);
}

/**
 * The triples the default graph does not yet hold: it is a set, and the store would answer a triple two graphs hold
 * twice.
 */
async function unstated(
  union: Union,
  triples: readonly Triple[],
): Promise<Triple[]> {
  if (triples.length === 0) return [];
  const key = (subject: Term, predicate: Term, object: Term): string =>
    `${written(subject)} ${written(predicate)} ${written(object)}`;
  const subjects = [...new Set(triples.map(([s]) => written(s)))];
  const { rows } = await union.select(
    `SELECT ?s ?p ?o WHERE { VALUES ?s { ${subjects.join(" ")} } ?s ?p ?o }`,
  );
  const held = new Set<string>();
  for (const row of rows) {
    const [subject, predicate, object] = [
      row.get("s"),
      row.get("p"),
      row.get("o"),
    ];
    if (subject && predicate && object)
      held.add(key(subject, predicate, object));
  }
  return triples.filter(([s, p, o]) => !held.has(key(s, p, o)));
}

export type Outcome = "passed" | "failed" | "inapplicable" | "untested";

export interface Assertion {
  /** The test's IRI. */
  readonly test: string;
  readonly name: string;
  readonly outcome: Outcome;
  readonly why?: string;
  /** What the check saw, for a check over a whole run of the others to read; the report holds none of it. */
  readonly observed?: readonly string[];
}

export interface ConformanceOptions {
  /** The vocabulary, named by its tree's IRI, which every feature file and the files its steps name are under. */
  readonly vocabulary: Files;
  /** The runtime performing the examples' acts, as N7 names it. */
  readonly runtime: string;
  /** The app the examples' write calls are made through, by its package URL (U1). */
  readonly app: string;
  readonly newStore: StoreFactory;
  /** An empty pod at the address, for an example to be replayed into. */
  readonly newPod: (address: string) => Files;
  readonly importers?: readonly Importer[];
  readonly performers?: Performers;
  /** The adapters an import step is converted with when its folder saves no converted output, loaded when a step first needs them; not to be given with an import performer of your own. */
  readonly adapters?: () => Promise<AdaptersOf>;
  /**
   * The tools the runtime offers a model, which `When the tools offered a model are listed` lists, or those it offers
   * through a door that can ask the person, or cannot; none when not given.
   */
  readonly tools?:
    readonly OfferedTool[] | ((door: ToolsDoor) => readonly OfferedTool[]);
  /** Performs what a model proposes, which `When a model proposes` steps do; without it, a runtime cannot perform them. */
  readonly proposer?: Proposer;
  /** Performs a JSON write, which `{someone} writes {name}` steps do; without it, a runtime cannot perform them. */
  readonly writer?: Writer;
  /** Makes a look for patients, which `the download {name} is looked at for its patients` steps do; without it, a runtime cannot perform them. */
  readonly looker?: Looker;
  /** The vocabulary's layout, when already read. */
  readonly layout?: Layout;
  /** The vocabulary's shapes, which a kit's check 2 reads; without them, no kit's checks are run. */
  readonly shapes?: Shapes;
  /**
   * The pod's entries as its store answers them, for the files a step's writer reads, under the lens the example reads
   * the pod under: given, the steps that read the entries read them from it, in place of the view files (#1124).
   */
  readonly entriesOf?: (
    pod: Pick<Files, "read">,
    address: string,
    paths: readonly string[],
    lens?: EntriesLens,
    under?: "everyday" | "export",
    negatives?: () => Promise<readonly NegativeStatement[]>,
  ) => Promise<EntriesRead>;
  /** A store kept beside each replayed pod, made over its files, which the matcher runs over, as for a pod the app opens. */
  readonly keptStore: CorePodOptions["keptStore"];
  /** The feature files to run, by their paths; every one of the vocabulary when not given. */
  readonly features?: readonly string[];
}

const failure = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const ruleOf = (example: Pick<Example, "rule">): string =>
  example.rule === undefined ? "" : `${example.rule}: `;

/** An example, or a feature file read as one, failed: under its rule, why. */
const failed = (
  example: Pick<Example, "iri" | "name" | "rule">,
  error: unknown,
): Assertion => ({
  test: example.iri,
  name: example.name,
  outcome: "failed",
  why: `${ruleOf(example)}${failure(error)}`,
});

const stopped = ({ step, why }: NonNullable<Replayed["stopped"]>): Error =>
  new Error(`the replay stopped at step ${step.name}: ${why}`);

/** What the steps of a feature file's examples compile with: its people, and each one's reference index, read once. */
function compilingOf(
  vocabulary: Files,
  people: ReadonlyMap<string, Person>,
  newStore: StoreFactory,
  indexes = new Map<string, Promise<Graph>>(),
): Compiling {
  return {
    vocabulary,
    people,
    references: (person) => {
      let found = indexes.get(person.folder);
      if (found === undefined) {
        found = referenceIndex(vocabulary, person.folder, (bytes, base) =>
          newStore().parse(bytes, base),
        );
        indexes.set(person.folder, found);
      }
      return found;
    },
  };
}

/** One step of a replay, shared by every example that begins with the steps leading to it. */
interface Node {
  readonly step?: Step;
  readonly children: Map<string, Node>;
  replayed?: Replayed;
  readonly datasets: Map<string, Promise<Dataset>>;
}

const newNode = (step?: Step): Node => ({
  ...(step === undefined ? {} : { step }),
  children: new Map(),
  datasets: new Map(),
});

/** The replays of one person's pod, from the scripted input beside one feature file. */
interface Root {
  readonly person: Person;
  readonly feature: Feature;
  readonly node: Node;
}

interface Planned {
  readonly example: Example;
  readonly feature: Feature;
  readonly compiled: Compiled & { readonly person: Person };
  /** Everyone the feature file's scripted input names, whom a `Then` step may name too. */
  readonly people: ReadonlyMap<string, Person>;
  /** The node of each of the example's steps, in order. */
  readonly path: readonly Node[];
}

/** Adds a run of steps to a replay tree, sharing the steps it begins with, and gives the node of each. */
function grow(root: Node, steps: readonly Step[]): Node[] {
  const path: Node[] = [];
  let node = root;
  for (const [index, step] of steps.entries()) {
    // A shared step is performed under its position, which every example that shares it gives it alike.
    const { happened } = step;
    const positioned: Step = {
      name: String(index),
      when: step.when,
      happened:
        happened.kind === "matcher" && happened.takes !== undefined
          ? {
              ...happened,
              takes: String(
                steps
                  .slice(0, index)
                  .findLastIndex(({ name }) => name === happened.takes),
              ),
            }
          : happened.kind === "judgment"
            ? {
                ...happened,
                steps: Object.fromEntries(
                  steps
                    .slice(0, index)
                    .map(({ name }, at) => [name, String(at)]),
                ),
              }
            : happened,
      ...(step.writer === undefined ? {} : { writer: step.writer }),
    };
    const key = JSON.stringify(
      step.writer === undefined
        ? [positioned.when, positioned.happened]
        : [positioned.when, positioned.happened, step.writer],
    );
    let child = node.children.get(key);
    if (child === undefined) {
      child = newNode(positioned);
      node.children.set(key, child);
    }
    path.push(child);
    node = child;
  }
  return path;
}

/** Performs each step of the tree once, forking the replay where examples part. */
async function walk(node: Node, replay: Replay): Promise<void> {
  const children = [...node.children.values()];
  for (const [index, child] of children.entries()) {
    const branch = index < children.length - 1 ? await replay.fork() : replay;
    await branch.perform(child.step as Step);
    child.replayed = branch.replayed();
    await walk(child, branch);
  }
}

/** A replay as an example names its steps: one that takes the same steps under other labels shares it. */
function named(
  replayed: Replayed | undefined,
  names: readonly string[] | undefined,
): Replayed | undefined {
  if (replayed === undefined || names === undefined) return replayed;
  const steps = replayed.steps.map((done, index) => ({
    ...done,
    step: { ...done.step, name: names[index] ?? done.step.name },
  }));
  const { stopped } = replayed;
  return {
    ...replayed,
    story: { ...replayed.story, steps: steps.map(({ step }) => step) },
    steps,
    ...(stopped === undefined
      ? {}
      : {
          stopped: {
            ...stopped,
            step: {
              ...stopped.step,
              name: names[steps.length] ?? stopped.step.name,
            },
          },
        }),
  };
}

/**
 * What the everyday lens's matcher check (M7) reads beside the pod: the tables the story then holds, as a store's
 * matcher takes them, and the layout.
 */
interface EntriesLens {
  readonly ruleList: () => Promise<StoreRuleList | undefined>;
  readonly tables: StoreTables;
  readonly layout: Layout;
}

/** Entries read from a store made only once something reads them. */
function lazyEntries(make: () => Promise<EntriesRead>): EntriesRead {
  let made: Promise<EntriesRead> | undefined;
  const read = () => (made ??= make());
  return {
    of: async (kind) => (await read()).of(kind),
    holding: async (record) => (await read()).holding(record),
    shows: async (record) => (await read()).shows(record),
    exposureOf: async (record) => (await read()).exposureOf(record),
    review: async () => (await read()).review(),
    leftOut: async (record) => (await read()).leftOut(record),
    notTaken: async () => (await read()).notTaken(),
    current: async (record) => (await read()).current(record),
    counts: async (judgment) => (await read()).counts(judgment),
    counting: async () => (await read()).counting(),
    memberships: async () => (await read()).memberships(),
    lapsed: async (judgment) => (await read()).lapsed(judgment),
    referenceOf: async (name) => (await read()).referenceOf(name),
    subjects: async (record) => (await read()).subjects(record),
  };
}

/** A dataset built only once something reads it. */
class LazyDataset implements Dataset {
  #made: Promise<Dataset> | undefined;
  readonly #make: () => Promise<Dataset>;

  constructor(make: () => Promise<Dataset>) {
    this.#make = make;
  }

  #dataset(): Promise<Dataset> {
    this.#made ??= this.#make();
    return this.#made;
  }

  async select(query: string) {
    return (await this.#dataset()).select(query);
  }

  async ask(query: string) {
    return (await this.#dataset()).ask(query);
  }

  async construct(query: string) {
    return (await this.#dataset()).construct(query);
  }
}

class Run {
  readonly #options: ConformanceOptions;
  readonly layout: Layout;
  readonly #references = new Map<string, Promise<Graph>>();
  readonly #handles = new Map<string, ReturnType<typeof Words.handlesOf>>();
  /** Each folder of tables a story holds, read once. */
  readonly #held = new Map<string, Promise<References | undefined>>();
  /** The vocabulary's terms, read once for the examples that list the tools. */
  #ontology: Promise<Triple[]> | undefined;
  /** Each version's rows, by the tables that hold it, read once. */
  readonly #versions = new WeakMap<
    References,
    Map<string, Promise<readonly Triple[]>>
  >();

  /** What the replays converted for the import steps whose folders save nothing, where a kit would save it. */
  readonly converted: Files;

  constructor(options: ConformanceOptions, layout: Layout) {
    this.#options = options;
    this.layout = layout;
    this.converted = new MemoryFiles(options.vocabulary.iri);
  }

  compiling(people: ReadonlyMap<string, Person>): Compiling {
    const { vocabulary, newStore } = this.#options;
    return compilingOf(vocabulary, people, newStore, this.#references);
  }

  /**
   * The pod as it stood at the node, under the lens, its steps named as the example names them; given the folder of the
   * person's scripted input, with the tables the story then holds; a kit's checks read the same dataset and look only at
   * the files under the pod's address.
   */
  dataset(
    node: Node,
    lens: string,
    names?: readonly string[],
    folder?: string,
    tools?: ToolsDoor,
    derived?: Pick<EntriesRead, "counting" | "memberships">,
  ): Promise<Dataset> {
    const key = JSON.stringify([
      lens,
      names,
      folder,
      derived !== undefined,
      ...(tools === undefined ? [] : [tools]),
    ]);
    let found = node.datasets.get(key);
    if (found === undefined) {
      const replayed = named(node.replayed, names);
      found =
        replayed === undefined
          ? Promise.reject(new Error("the step was not replayed"))
          : replayed.stopped !== undefined
            ? Promise.reject(stopped(replayed.stopped))
            : (async () => {
                const tables =
                  folder === undefined
                    ? undefined
                    : await this.#tables(folder, replayed);
                const { newStore } = this.#options;
                const rowsOf = (held: References) => (version: string) =>
                  this.#rows(held, version);
                const added = new Set<string>();
                const union = await dataset(
                  replayed,
                  replayed.steps.at(-1)?.step.name ?? "",
                  newStore(),
                );
                if (tables !== undefined)
                  await addTables(union, tables, rowsOf(tables), added);
                if (tools !== undefined) await this.#addTools(union, tools);
                // Each judgment that counts under the lens, as the store reads it, says so (cascade:countsUnderLens),
                // and each record the entry that holds it (cascade:inEntry), as the vocabulary's derivations say them.
                if (derived !== undefined)
                  await union.add(
                    [
                      ...(await derived.counting()).map((judgment): Triple => [
                        iri(judgment),
                        iri(COUNTS_UNDER_LENS),
                        literal("true", `${XSD}boolean`),
                      ]),
                      ...(await derived.memberships()).map(
                        ([record, entry]): Triple => [
                          iri(record),
                          iri(IN_ENTRY),
                          iri(entry),
                        ],
                      ),
                    ],
                    LENS_GRAPH,
                  );
                return union;
              })();
      found.catch(() => undefined);
      node.datasets.set(key, found);
    }
    return found;
  }

  /**
   * The tools the runtime offers a model, and the vocabulary, as two graphs outside the default graph: each tool named
   * by its name and labelled with it, with the kind it declares and the tier whose notation it declares, where it
   * declares one the vocabulary has.
   */
  async #addTools(union: Union, door: ToolsDoor): Promise<void> {
    const { vocabulary, newStore } = this.#options;
    const given = this.#options.tools ?? [];
    const tools = typeof given === "function" ? given(door) : given;
    this.#ontology ??= readText(vocabulary, ONTOLOGY).then((text) =>
      newStore().parse(text, vocabulary.iri + ONTOLOGY),
    );
    const ontology = await this.#ontology;
    const held = new Graph(ontology);
    const tiers = new Map(
      held
        .subjects(`${SKOS}inScheme`, iri(`${CASCADE}ConsentTiers`))
        .flatMap((tier) =>
          held
            .objects(tier, `${SKOS}notation`)
            .map((notation) => [notation.value, tier] as const),
        ),
    );
    const listed: Triple[] = [];
    for (const { name, kind, tier } of tools) {
      const tool = iri(`${TOOL}${encodeURIComponent(name)}`);
      listed.push([tool, iri(RDFS_LABEL), literal(name)]);
      if (kind !== undefined)
        listed.push([tool, iri(`${CASCADE}modelToolActKind`), iri(kind)]);
      const declared = tier === undefined ? undefined : tiers.get(tier);
      if (declared !== undefined)
        listed.push([tool, iri(`${CASCADE}consentTier`), declared]);
    }
    await union.store.add(listed, { graph: TOOLS_GRAPH });
    await union.store.add(ontology, { graph: VOCABULARY_GRAPH });
  }

  #rows(tables: References, version: string): Promise<readonly Triple[]> {
    let held = this.#versions.get(tables);
    if (held === undefined) {
      held = new Map();
      this.#versions.set(tables, held);
    }
    let found = held.get(version);
    if (found === undefined) {
      found = tables.rows(version);
      held.set(version, found);
    }
    return found;
  }

  /** The tables the story holds after its last step: the last open's, or else the person's `references/`, if any. */
  #tables(folder: string, replayed: Replayed): Promise<References | undefined> {
    const opened = replayed.steps.findLast(
      ({ step, refused }) =>
        step.happened.kind === "open" && refused === undefined,
    )?.step.happened;
    const open = opened?.kind === "open" ? opened.tables : undefined;
    const path = `${folder === "" ? "" : `${folder}/`}${open ?? "references/"}`;
    let found = this.#held.get(path);
    if (found === undefined) {
      const { vocabulary, newStore } = this.#options;
      found = vocabulary
        .read(`${path}references.ttl`)
        .then((bytes) =>
          bytes === undefined
            ? undefined
            : References.of(vocabulary, path, newStore, vocabulary),
        );
      this.#held.set(path, found);
    }
    return found;
  }

  async replayAll(roots: Iterable<Root>): Promise<void> {
    const options = this.#options;
    for (const { person, feature, node } of roots) {
      await walk(
        node,
        new Replay({
          story: {
            address: person.address,
            subject: person.subject,
            steps: [],
          },
          source: options.vocabulary,
          vocabulary: options.vocabulary,
          folder: person.folder,
          title: await titleOf(options.vocabulary, feature.folder),
          pod: options.newPod(person.address),
          layout: this.layout,
          runtime: options.runtime,
          app: options.app,
          newStore: options.newStore,
          importers: options.importers ?? [],
          ...(options.adapters === undefined
            ? options.performers === undefined
              ? {}
              : { performers: options.performers }
            : {
                performers: {
                  ...(options.performers ?? PERFORMERS),
                  import: importing(options.adapters, this.converted),
                },
              }),
          ...(options.proposer === undefined
            ? {}
            : { proposer: options.proposer }),
          ...(options.writer === undefined ? {} : { writer: options.writer }),
          ...(options.looker === undefined ? {} : { looker: options.looker }),
          keptStore: options.keptStore,
        }),
      );
    }
  }

  async #reading(planned: Planned, node: Node, lens: string): Promise<Reading> {
    const { feature, compiled } = planned;
    const vocabulary = this.#options.vocabulary;
    const replayed = named(
      node.replayed,
      compiled.steps.map(({ name }) => name),
    );
    if (replayed === undefined) throw new Error("the example was not replayed");
    const { person } = compiled;
    const store = new LazyDataset(() =>
      this.dataset(
        node,
        lens,
        replayed.steps.map(({ step }) => step.name),
        person.folder,
        compiled.toolsListed,
        entries,
      ),
    );
    let handles = this.#handles.get(feature.folder);
    if (handles === undefined) {
      handles = Words.handlesOf(vocabulary, feature.folder);
      this.#handles.set(feature.folder, handles);
    }
    const handled = await handles;
    const { entriesOf, newStore } = this.#options;
    const entries =
      entriesOf === undefined || (lens !== "everyday" && lens !== "export")
        ? undefined
        : lazyEntries(async () => {
            const tables = await this.#tables(person.folder, replayed);
            return entriesOf(
              replayed.pod,
              replayed.story.address,
              filesRead(replayed.steps),
              tables === undefined
                ? undefined
                : {
                    ...storeMatcherInputs(
                      tables,
                      vocabulary,
                      false,
                      this.#options.newStore,
                    ),
                    layout: this.layout,
                  },
              lens,
              // What says no (M26), as a store that opens the pod is given it, whether or not any rule runs.
              newStore === undefined
                ? undefined
                : () => negativeStatements(vocabulary, newStore),
            );
          });
    return {
      ...(entries === undefined ? {} : { entries }),
      store,
      replayed,
      person,
      vocabulary,
      folder: feature.folder,
      layout: this.layout,
      words: new Words({
        store,
        newStore: this.#options.newStore,
        replayed,
        vocabulary,
        person,
        people: planned.people,
        folder: feature.folder,
        ...(handled === undefined ? {} : { handles: handled }),
        ...(entries === undefined
          ? {}
          : { entryOf: (record: string) => entries.holding(record) }),
      }),
    };
  }

  async outcome(planned: Planned): Promise<Assertion> {
    const { example, compiled, path } = planned;
    const at = compiled.at ?? {
      index: compiled.steps.length - 1,
      lens: "everyday",
    };
    const node = path[at.index];
    const end = named(
      path.at(-1)?.replayed,
      compiled.steps.map(({ name }) => name),
    );
    if (end?.stopped !== undefined)
      return failed(example, stopped(end.stopped));
    let reading: Reading;
    try {
      if (node === undefined)
        throw new Error("the example takes no step to read the pod after");
      reading = await this.#reading(planned, node, at.lens);
    } catch (error) {
      return failed(example, error);
    }
    for (const { text, check } of compiled.checks) {
      let why: string | undefined;
      try {
        why = await check(reading);
      } catch (error) {
        why = failure(error);
      }
      if (why !== undefined) return failed(example, `Then ${text}\n${why}`);
    }
    return { test: example.iri, name: example.name, outcome: "passed" };
  }
}

/**
 * Runs every example of the vocabulary's feature files, replaying each run of steps the examples share once, and each
 * kit's checks 2 to 5 over one replay of its story: one assertion per example and per check.
 */
export async function runConformance(
  options: ConformanceOptions,
): Promise<Assertion[]> {
  const { vocabulary } = options;
  if (
    options.adapters !== undefined &&
    options.performers?.import !== undefined
  )
    throw new Error(
      "give `adapters` or an import performer of your own, not both: the adapters make the import performer",
    );
  const layout =
    options.layout ?? (await Layout.read(vocabulary, options.newStore));
  const run = new Run(options, layout);
  const results = new Map<string, Assertion>();
  const plans: Planned[] = [];
  const roots = new Map<string, Root>();
  const kits: {
    feature: Feature;
    person: Person;
    names: string[];
    path: Node[];
  }[] = [];
  const rootOf = (person: Person, feature: Feature): Node => {
    let root = roots.get(person.folder);
    if (root === undefined) {
      root = { person, feature, node: newNode() };
      roots.set(person.folder, root);
    }
    return root.node;
  };
  const kitFailed = (folder: string, why: string): void => {
    for (const check of Object.values(KIT_CHECKS)) {
      const test = `${vocabulary.iri}${folder}/#${check}`;
      results.set(test, { test, name: check, outcome: "failed", why });
    }
  };

  for (const path of options.features ?? (await featuresOf(vocabulary))) {
    let feature: Feature;
    try {
      feature = await readFeature(vocabulary, path);
    } catch (error) {
      const test = vocabulary.iri + path;
      results.set(test, failed({ iri: test, name: path }, error));
      if (isKitStory(path) && options.shapes !== undefined)
        kitFailed(folderOf(path), failure(error));
      continue;
    }
    let people: Map<string, Person>;
    try {
      people = await peopleOf(
        vocabulary,
        feature.folder,
        async (turtle, base) =>
          new Graph(await options.newStore().parse(turtle, base)),
      );
    } catch (error) {
      for (const example of feature.examples)
        results.set(example.iri, failed(example, error));
      if (isKitStory(feature.path) && options.shapes !== undefined)
        kitFailed(feature.folder, failure(error));
      continue;
    }
    const compiling = run.compiling(people);
    const iris = feature.examples.map(({ iri }) => iri);
    for (const example of feature.examples) {
      if (iris.indexOf(example.iri) !== iris.lastIndexOf(example.iri)) {
        results.set(
          example.iri,
          failed(
            example,
            `two examples of ${path} are named "${example.name}": an outline's need a <placeholder> in their name`,
          ),
        );
        continue;
      }
      try {
        const compiled = await compile(example.steps, compiling);
        plans.push({
          example,
          feature,
          compiled,
          people,
          path: grow(rootOf(compiled.person, feature), compiled.steps),
        });
        results.set(example.iri, {
          test: example.iri,
          name: example.name,
          outcome: "inapplicable",
        });
      } catch (error) {
        results.set(example.iri, failed(example, error));
      }
    }
    if (isKitStory(feature.path) && options.shapes !== undefined) {
      try {
        const story = await compile(feature.background, compiling);
        kits.push({
          feature,
          person: story.person,
          names: story.steps.map(({ name }) => name),
          path: grow(rootOf(story.person, feature), story.steps),
        });
      } catch (error) {
        kitFailed(feature.folder, failure(error));
      }
    }
  }

  await run.replayAll(roots.values());
  for (const planned of plans)
    results.set(planned.example.iri, await run.outcome(planned));
  for (const { feature, person, names, path } of kits) {
    const node = path.at(-1);
    try {
      const replayed = named(node?.replayed, names);
      if (node === undefined || replayed === undefined)
        throw new Error(`${feature.path} tells no story`);
      for (const assertion of await kitChecks({
        vocabulary,
        converted: run.converted,
        kit: feature.folder,
        folder: person.folder,
        replayed,
        final: await run.dataset(node, KIT_LENS, names, person.folder),
        newStore: options.newStore,
        layout,
        shapes: options.shapes as Shapes,
      }))
        results.set(assertion.test, assertion);
    } catch (error) {
      kitFailed(feature.folder, failure(error));
    }
  }
  return [...results.values()];
}

/** A repository the runtime was run with: its name, the IRI of the version used, and that version's revision. */
export interface TestedWith {
  readonly name: string;
  readonly iri: string;
  readonly revision: string;
}

/**
 * The EARL report of the assertions, with the runtime as the subject, as N-Triples. The subject requires each version
 * it was run with (`dct:requires`), named by its IRI with its `doap:name` and `doap:revision`.
 */
export function earl(
  assertions: readonly Assertion[],
  runtime: string,
  testedWith: readonly TestedWith[] = [],
): Uint8Array {
  const subject = blank("runtime");
  const type = iri(`${RDF}type`);
  const triples: Triple[] = [
    [subject, type, iri(`${EARL}TestSubject`)],
    [subject, iri(`${DOAP}name`), literal(runtime)],
  ];
  for (const used of testedWith)
    triples.push(
      [subject, iri(`${DCT}requires`), iri(used.iri)],
      [iri(used.iri), iri(`${DOAP}name`), literal(used.name)],
      [iri(used.iri), iri(`${DOAP}revision`), literal(used.revision)],
    );
  assertions.forEach(({ test, outcome, why }, index) => {
    const assertion = blank(`assertion${index}`);
    const result = blank(`result${index}`);
    triples.push(
      [assertion, type, iri(`${EARL}Assertion`)],
      [assertion, iri(`${EARL}test`), iri(test)],
      [assertion, iri(`${EARL}subject`), subject],
      [assertion, iri(`${EARL}mode`), iri(`${EARL}automatic`)],
      [assertion, iri(`${EARL}result`), result],
      [result, type, iri(`${EARL}TestResult`)],
      [result, iri(`${EARL}outcome`), iri(EARL + outcome)],
    );
    if (why !== undefined)
      triples.push([result, iri(`${DCT}description`), literal(why)]);
  });
  return ntriples(triples);
}

/**
 * The story a feature file tells: its background's steps, or those of the example named, through the step named or
 * all of them; whose pod it is, and the feature file read.
 */
export async function featureStory(
  vocabulary: Files,
  path: string,
  newStore: StoreFactory,
  options: { readonly example?: string; readonly through?: string } = {},
): Promise<{
  readonly feature: Feature;
  readonly person: Person;
  readonly steps: readonly Step[];
}> {
  const feature = await readFeature(vocabulary, path);
  const stated =
    options.example === undefined
      ? feature.background
      : feature.examples.find(({ name }) => name === options.example)?.steps;
  if (stated === undefined)
    throw new Error(`${path} has no example "${options.example ?? ""}"`);
  const people = await peopleOf(
    vocabulary,
    feature.folder,
    async (turtle, base) => new Graph(await newStore().parse(turtle, base)),
  );
  const { person, steps } = await compile(
    stated,
    compilingOf(vocabulary, people, newStore),
  );
  const end =
    options.through === undefined
      ? steps.length
      : steps.findIndex(({ name }) => name === options.through) + 1;
  if (end === 0)
    throw new Error(`${path} has no step ${options.through ?? ""}`);
  return { feature, person, steps: steps.slice(0, end) };
}
