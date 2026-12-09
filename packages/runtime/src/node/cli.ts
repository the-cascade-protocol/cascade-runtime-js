import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { promisify } from "node:util";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve as absolute,
} from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { podStated } from "../dataset.js";
import { archivedFiles } from "../archives.js";
import {
  type Assertion,
  type ConformanceOptions,
  earl,
  type OfferedTool,
  runConformance,
  type TestedWith,
} from "../conformance.js";
import { repositoryName, type RuntimeConfig } from "../config.js";
import type { Proposer } from "../replay.js";
import { Shapes } from "../shapes.js";
import { type Files, MemoryFiles } from "../files.js";
import { Layout } from "../layout.js";
import { FolderFiles } from "./folder-files.js";
import { catFile, unpack } from "./archive-commands.js";
import { featuresOf } from "../features.js";
import { folderOf } from "../files.js";
import { importersNamed } from "../importers.js";
import {
  type Resolved,
  type ResolverOptions,
  resolveAdapter,
} from "./resolver.js";
import { checkouts } from "./components.js";
import { sourceOf } from "./adapters.js";
import {
  findRoot,
  localVocabulary,
  readConfig,
  resolveVocabulary,
  siblingsOf,
  thisRuntime,
} from "./runtime.js";
import { featurePod } from "./story-pod.js";
import { OxigraphStore } from "../oxigraph-store.js";
import type { AdaptersOf } from "../adapter.js";
import { useOxigraph, usedOxigraph } from "../oxigraph-engine.js";
import {
  chooseOxigraph,
  fetchNativeOxigraph,
  nativeOxigraph,
} from "./oxigraph-native.js";
import { kitAssertions, kitCountsLine, kitFindings } from "../kit-findings.js";
import { kitsOf } from "../kit.js";
import { loadAdapters, ofMediaType } from "../load-adapter.js";
import { exitCodeOf, summary } from "./outcomes.js";

const RUNTIME = "cascade-runtime-js";
const KIT = "conformance/";
const log = (line: string): void => console.error(line);

function folderMap(pairs: readonly string[]): Map<string, string> {
  return new Map(
    pairs.map((pair) => {
      const at = pair.lastIndexOf("=");
      if (at <= 0)
        throw new Error(`--folder ${pair} is not <repository>=<folder>`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

function testedWith(resolved: Resolved): TestedWith {
  return {
    name: repositoryName(resolved.component),
    iri: resolved.iri,
    revision: resolved.version,
  };
}

/** What `cascade-runtime/tools/node` performs a model's proposal with, loaded as `toolsOffered` loads its tools. */
async function proposerOf(): Promise<Proposer> {
  const name = "cascade-runtime/tools/node";
  try {
    return ((await import(name)) as { proposer: Proposer }).proposer;
  } catch (error) {
    throw new Error(
      `${name} performs a model's proposals, and did not load (tsc -b packages/cascade-runtime builds it)`,
      { cause: error },
    );
  }
}

/**
 * The tools `cascade-runtime/tools` offers a model. That package is built on this one, so this one imports nothing of
 * it: the command loads it when it runs, by a name TypeScript does not follow.
 */
async function toolsOffered(): Promise<
  (door: { canAsk: boolean }) => readonly OfferedTool[]
> {
  const name = "cascade-runtime/tools/propose";
  let built: {
    offeredToolsOf?: (door: { canAsk: boolean }) => OfferedTool[];
  };
  try {
    built = (await import(name)) as typeof built;
  } catch (error) {
    throw new Error(
      `${name} lists the tools the examples read, and did not load (tsc -b packages/cascade-runtime builds it)`,
      { cause: error },
    );
  }
  if (built.offeredToolsOf === undefined)
    throw new Error(
      `${name} loaded but lists no \`offeredToolsOf\`: its build is stale (tsc -b packages/cascade-runtime builds it)`,
    );
  const { offeredToolsOf } = built;
  log(
    `the run lists ${offeredToolsOf({ canAsk: true }).length} tools, ${offeredToolsOf({ canAsk: false }).length} through a door that cannot ask`,
  );
  return offeredToolsOf;
}

async function conformance(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      report: { type: "string" },
      // A feature file of the vocabulary, by its path there, that this run is limited to; the checks the whole command makes beside the features are not made.
      feature: { type: "string", multiple: true },
      folder: { type: "string", multiple: true, default: [] },
      jobs: { type: "string" },
      // Set by a run that shards: where a shard writes its assertions, as JSON, instead of the report.
      assertions: { type: "string" },
    },
  });
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const config = await readConfig(root);
  const report = absolute(
    values.report ?? join(root, "build", "conformance", "earl.nt"),
  );
  const folders = folderMap(values.folder);
  if (values.assertions === undefined)
    log(`conformance: on Oxigraph's ${usedOxigraph().name} build`);
  const vocabulary = await resolveVocabulary(root, config, folders, log);
  const options = {
    siblingsIn: await siblingsOf(root),
    folders,
    cache: join(root, "build", "cache"),
    log,
  };
  const adapters = await Promise.all(
    config.adapters.map((adapter) => resolveAdapter(adapter, options)),
  );
  const files = new FolderFiles(vocabulary.folder, vocabulary.iri);
  const converting = adaptersLoader(config, options);
  try {
    const shards =
      values.feature === undefined && values.assertions === undefined
        ? await shardsOf(files, jobsOf(values.jobs))
        : [];
    const assertions =
      shards.length > 1
        ? await shardedRun(
            [
              ...shards.map((features) =>
                features.flatMap((feature) => ["--feature", feature]),
              ),
            ],
            values.folder,
            { iri: files.iri, features: await featuresOf(files) },
          )
        : await conformed(
            files,
            values.feature,
            config.importers,
            converting.adapters,
          );
    if (values.assertions !== undefined) {
      await writeFile(values.assertions, JSON.stringify(assertions));
      return 0;
    }
    const everything =
      values.feature === undefined
        ? [
            ...assertions,
            ...(await kitFindingAssertions(files, config, converting.adapters)),
          ]
        : assertions;
    await reported(everything, report, vocabulary, adapters);
    return exitCodeOf(everything);
  } finally {
    await converting.end();
  }
}

/**
 * The adapters `config` names, loaded the first time they are asked for, once for every conversion of the run; `end`
 * lets go of them, if they were.
 */
function adaptersLoader(
  config: RuntimeConfig,
  options: ResolverOptions,
): { adapters: () => Promise<AdaptersOf>; end: () => Promise<void> } {
  let loading: ReturnType<typeof loadAdapters> | undefined;
  const load = () =>
    loadAdapters(config.adapters, async (followed) =>
      sourceOf(await resolveAdapter(followed, options)),
    );
  return {
    adapters: async () => ofMediaType(await (loading ??= load())),
    end: async () => {
      if (loading === undefined) return;
      for (const { adapter } of await loading.catch(() => []))
        await adapter.free();
    },
  };
}

/**
 * One assertion for each kit: that each document its imports hand an adapter is accepted, draws no Violation, and, where
 * the kit saves its graph, is converted to it.
 */
async function kitFindingAssertions(
  files: FolderFiles,
  config: RuntimeConfig,
  adaptersOf: () => Promise<AdaptersOf>,
): Promise<Assertion[]> {
  const found = await kitFindings({
    vocabulary: files,
    importers: importersNamed(config.importers),
    adaptersOf: await adaptersOf(),
  });
  log(kitCountsLine(found));
  return kitAssertions(found, await kitsOf(files), files.iri);
}

function jobsOf(given: string | undefined): number {
  const jobs = given === undefined ? availableParallelism() : Number(given);
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error(`--jobs ${given} is not a number of runs, 1 or more`);
  return Math.min(jobs, 4);
}

/**
 * The feature files of the vocabulary in at most `jobs` shards of about the same size, a folder's features together
 * (they share a person, and so a replay), the biggest folder first into the smallest shard. One shard when `jobs` is 1.
 */
async function shardsOf(files: FolderFiles, jobs: number): Promise<string[][]> {
  const features = await featuresOf(files);
  const folders = new Map<string, { paths: string[]; size: number }>();
  for (const path of features) {
    const group = folders.get(folderOf(path)) ?? { paths: [], size: 0 };
    group.paths.push(path);
    group.size += (await files.read(path))?.length ?? 0;
    folders.set(folderOf(path), group);
  }
  const shards: { paths: string[]; size: number }[] = Array.from(
    { length: Math.min(jobs, folders.size) },
    () => ({ paths: [], size: 0 }),
  );
  for (const { paths, size } of [...folders.values()].sort(
    (a, b) =>
      b.size - a.size || (a.paths[0] ?? "").localeCompare(b.paths[0] ?? ""),
  )) {
    const [smallest] = [...shards].sort((a, b) => a.size - b.size);
    if (smallest === undefined) break;
    smallest.paths.push(...paths);
    smallest.size += size;
  }
  return shards.map(({ paths }) => paths);
}

/**
 * Each shard, its arguments to this command, run as a child of it, beside the others, with the flags this process runs
 * under; the assertions come back in the order of `order`, the vocabulary's feature files, however many shards there
 * are, and those of no feature file after them. When one fails the others are stopped and have ended before the folder
 * they write to is removed. `ended` is told each shard's arguments and how many assertions it wrote, as it ends.
 */
async function shardedRun(
  shards: readonly (readonly string[])[],
  folders: readonly string[],
  order: { readonly iri: string; readonly features: readonly string[] },
  ended?: (shard: readonly string[], assertions: number) => void,
): Promise<Assertion[]> {
  const out = await mkdtemp(join(tmpdir(), "conformance-shards-"));
  const stop = new AbortController();
  try {
    const ran = await Promise.allSettled(
      shards.map(async (shard, index) => {
        const written = join(out, `${index}.json`);
        try {
          await promisify(execFile)(
            process.execPath,
            [
              ...process.execArgv,
              fileURLToPath(import.meta.url),
              "conformance",
              "--assertions",
              written,
              ...shard,
              ...folders.flatMap((folder) => ["--folder", folder]),
            ],
            { maxBuffer: 64 * 1024 * 1024, signal: stop.signal },
          );
        } catch (error) {
          stop.abort();
          const { stderr } = error as { stderr?: string };
          throw new Error(
            `the conformance run ${shard.join(" ")} failed:${stderr?.trim() || String(error)}`,
            { cause: error },
          );
        }
        const found = JSON.parse(
          await readFile(written, "utf8"),
        ) as Assertion[];
        ended?.(shard, found.length);
        return found;
      }),
    );
    // The first to fail aborted the rest, which reject as aborted: the failure reported is the first that is not that.
    const failed = ran.filter(
      (each): each is PromiseRejectedResult => each.status === "rejected",
    );
    const cause =
      failed.find(
        ({ reason }) =>
          (reason as { cause?: { name?: string } }).cause?.name !==
          "AbortError",
      ) ?? failed[0];
    if (cause !== undefined) throw cause.reason;
    const rank = (test: string): number => {
      const path = test.slice(order.iri.length);
      const own = order.features.findIndex((feature) =>
        path.startsWith(feature),
      );
      return own >= 0
        ? own
        : order.features.findIndex((feature) =>
            path.startsWith(`${folderOf(feature)}/`),
          );
    };
    return ran
      .flatMap((each) => (each.status === "fulfilled" ? each.value : []))
      .map((assertion) => ({ assertion, at: rank(assertion.test) }))
      .sort(
        (x, y) =>
          (x.at < 0 ? Number.MAX_SAFE_INTEGER : x.at) -
          (y.at < 0 ? Number.MAX_SAFE_INTEGER : y.at),
      )
      .map(({ assertion }) => assertion);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

async function conformed(
  files: FolderFiles,
  features: string[] | undefined,
  importers: readonly string[],
  adapters: () => Promise<AdaptersOf>,
): Promise<Assertion[]> {
  const layout = await Layout.read(files, () => new OxigraphStore());
  return runConformance({
    vocabulary: files,
    runtime: await thisRuntime(),
    newStore: () => new OxigraphStore(),
    newPod: (address) => new MemoryFiles(address),
    importers: importersNamed(importers),
    adapters,
    layout,
    // Read before the tools load: the other way round, V8's deoptimizer crashed inside this read on the Node before 24 (vocabulary#397); not shown unneeded on 24.
    shapes: await Shapes.read(files, () => new OxigraphStore()),
    tools: await toolsOffered(),
    proposer: await proposerOf(),
    entriesOf: await storeEntries(),
    keptStore: await storeKept(),
    ...(features === undefined ? {} : { features }),
  });
}

/** The pod store's reading of a replayed pod's entries, which the examples read in place of the view files (#1124). */
async function storeEntries(): Promise<
  NonNullable<ConformanceOptions["entriesOf"]>
> {
  const name = "@cascade-runtime/pod-store/node";
  let built: { conformanceEntries?: ConformanceOptions["entriesOf"] };
  try {
    built = (await import(name)) as typeof built;
  } catch (error) {
    throw new Error(
      `${name} answers the examples' entries, and did not load (tsc -b packages/cascade-runtime builds it)`,
      { cause: error },
    );
  }
  if (built.conformanceEntries === undefined)
    throw new Error(
      `${name} loaded but has no \`conformanceEntries\`: its build is stale (tsc -b packages/cascade-runtime builds it)`,
    );
  return built.conformanceEntries;
}

/** The pod store kept beside each replayed pod, in memory, which the matcher runs over (#1124). */
async function storeKept(): Promise<
  NonNullable<ConformanceOptions["keptStore"]>
> {
  const name = "@cascade-runtime/pod-store/node";
  const built = (await import(name)) as {
    keptStore?: NonNullable<ConformanceOptions["keptStore"]>;
  };
  if (built.keptStore === undefined)
    throw new Error(
      `${name} loaded but has no \`keptStore\`: its build is stale (tsc -b packages/cascade-runtime builds it)`,
    );
  const kept = built.keptStore;
  return (pod, address) => kept(pod, address);
}

async function reported(
  assertions: readonly Assertion[],
  report: string,
  vocabulary: Resolved,
  adapters: readonly Resolved[],
): Promise<void> {
  await mkdir(dirname(report), { recursive: true });
  await writeFile(
    report,
    earl(assertions, RUNTIME, [vocabulary, ...adapters].map(testedWith)),
  );
  for (const { test, outcome, why } of assertions)
    if (outcome !== "passed")
      console.error(
        `${outcome}: ${test}\n  ${(why ?? "").replaceAll("\n", "\n  ")}`,
      );
  console.error(`${summary(assertions)}; the EARL report is ${report}`);
}

/** Replays the vocabulary's conformance kit `conformance/<name>/` into build/<name>/pod. */
async function buildExamplePod(args: string[]): Promise<number> {
  const [name] = args;
  if (name === undefined || name === "")
    throw new Error(
      "name the example, as in conformance/<name>/ in the vocabulary",
    );
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const vocabulary = await localVocabulary(root, log);
  const story = `${KIT}${name}/${name}.feature`;
  if ((await vocabulary.files.read(story)) === undefined) {
    console.error(
      `build:example-pod ${name}: the vocabulary has no ${story} to build the pod from`,
    );
    return 2;
  }
  const folder = join(root, "build", name, "pod");
  await rm(folder, { recursive: true, force: true });
  const { steps } = await featurePod(
    vocabulary,
    story,
    new FolderFiles(folder),
  );
  const refused = steps.filter(({ refused }) => refused !== undefined);
  for (const { step, refused: why } of refused)
    console.error(`step ${step.name} was refused: ${why}`);
  console.error(`${story} replayed into ${folder}`);
  return 0;
}

/** Fetches Oxigraph's native build for this platform, unless it is kept already, and checks that it loads. */
async function fetchOxigraph(): Promise<number> {
  const file = await fetchNativeOxigraph();
  const engine = nativeOxigraph(file);
  if (engine instanceof Error) throw engine;
  log(`Oxigraph's native build is at ${file}, and loads`);
  return 0;
}

/**
 * Finds the built module of each adapter the runtime follows, downloading the build its repository published where its
 * checkout holds none, and says which each is. A run that reaches no network, as the tests do, then reads them from the cache.
 */
async function adaptersCommand(): Promise<number> {
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const components = await checkouts(root, log);
  for (const adapter of components.config.adapters)
    await components.adapter(adapter);
  return 0;
}

/** The pod layout of the vocabulary this checkout runs against. */
async function layoutHere(): Promise<Layout> {
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const { files } = await localVocabulary(root, log);
  return Layout.read(files, () => new OxigraphStore());
}

/** Prints a file of a pod, held at its own path or in an archive. */
async function cat(args: string[]): Promise<number> {
  const [pod, path] = args;
  if (pod === undefined || path === undefined)
    throw new Error("usage: cat <pod folder> <path of a file in it>");
  process.stdout.write(await catFile(pod, await layoutHere(), path));
  return 0;
}

/** Writes a pod's files, or an archive's, into an empty folder, each at its own path, to look at them. */
async function unpackCommand(args: string[]): Promise<number> {
  const [from, to] = args;
  if (from === undefined || to === undefined)
    throw new Error("usage: unpack <pod folder or archive> <empty folder>");
  const written = await unpack(from, to, await layoutHere());
  console.error(`${written} files written to ${to}`);
  return 0;
}

/**
 * Writes the clinical folder of the pod in a folder into another folder: one JSON file per kind, as the store kept
 * beside the pod reads it. No view is written into the pod (#1124); this writes them when someone wants to look at them
 * or hand them on.
 */
async function viewsCommand(args: string[]): Promise<number> {
  const [from, to] = args;
  if (from === undefined || to === undefined)
    throw new Error(
      "usage: views <pod folder> <folder to write the views into>",
    );
  const inside = relative(absolute(from), absolute(to));
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside)))
    throw new Error(
      `${to} is inside ${from}: views are never written into the pod`,
    );
  const root = findRoot(dirname(fileURLToPath(import.meta.url)));
  const { layout } = await localVocabulary(root, log);
  const pod = archivedFiles(
    new FolderFiles(from, undefined, { refuseLinks: true }),
    layout,
    () => new OxigraphStore(),
  );
  const store = new OxigraphStore();
  const { address } = await podStated(pod, layout, store);
  store.free?.();
  const name = "@cascade-runtime/pod-store/node";
  const { keptStore, writeClinical } = (await import(name)) as {
    keptStore(
      pod: Files,
      address: string,
    ): Promise<{ index: { store: unknown }; close?(): Promise<void> }>;
    writeClinical(store: unknown, folder: string): string[];
  };
  const kept = await keptStore(pod, address);
  try {
    const written = writeClinical(kept.index.store, to);
    console.error(`${written.length} view files written to ${to}`);
  } finally {
    await kept.close?.();
  }
  return 0;
}

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  cat,
  views: viewsCommand,
  unpack: unpackCommand,
  conformance,
  adapters: adaptersCommand,
  "fetch-oxigraph": fetchOxigraph,
  "build-example-pod": buildExamplePod,
};

async function main(argv: string[]): Promise<number> {
  useOxigraph(() => chooseOxigraph());
  const [command = "", ...args] = argv;
  const run = COMMANDS[command];
  if (run === undefined) {
    console.error(`usage: cli.js ${Object.keys(COMMANDS).join(" | ")} ...`);
    return 2;
  }
  try {
    return await run(args);
  } catch (error) {
    console.error(
      `${command}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
