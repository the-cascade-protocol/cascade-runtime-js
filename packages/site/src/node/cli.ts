import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join, resolve as absolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { gzipSync } from "node:zlib";
import {
  clock,
  type Followed,
  kitsOf,
  OxigraphStore,
  podStated,
  repositoryName,
  treeIri,
} from "@cascade-runtime/runtime";
import {
  archivedFiles,
  BUILD as RELEASE,
  checkout,
  FolderFiles,
  findRoot,
  latestBuild,
  type LocalVocabulary,
  localVocabulary,
  PACKED,
  type Packed,
  readConfig,
  type Resolved,
  resolve,
  resolveVocabulary,
  siblingsOf,
} from "@cascade-runtime/runtime/node";
import { keptStore } from "@cascade-runtime/pod-store/node";
import type * as Published from "cascade-runtime/published";
import {
  type Example,
  hubFiles,
  type Ingredient,
  podOf,
  kindTitles,
} from "../front-page.js";
import type { AdapterRead, Conformance, PagesContext } from "../hub/context.js";
import { type Chrome, markup } from "../html.js";
import {
  EXPLORER_BUDGET,
  EXPLORER_FILE,
  explorerBuild,
  explorerFiles,
} from "../explorer.js";
import { buildTree } from "../sections.js";
import {
  EXPLORER_PAGE,
  EXPLORER_SCRIPT,
  EXPLORER_SCRIPT_FILE,
  EXPLORER_STYLE,
  EXPLORER_STYLE_FILE,
  explorerPage,
} from "../explorer-app.js";
import { Paths, storePage, storePages } from "../store-pages.js";
import { STORY_PAGE, storyMain } from "../story-page.js";
import { readSpecReport, type SpecReport, specPages } from "../spec.js";
import { COPY } from "../terms.js";
import { FINISHERS, SECTIONS } from "./hub/index.js";
import { servePages } from "./serve.js";
import { assertStagedCurrent } from "./staged.js";
import { STARTER_REPOSITORY, startOf } from "./start.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const RUNTIME_CLI = join(
  ROOT,
  "packages",
  "runtime",
  "dist",
  "src",
  "node",
  "cli.js",
);
const RUNTIME = "https://github.com/the-cascade-protocol/cascade-runtime-js";
const EXAMPLE = "alex-rivera";
const STAGE = join(ROOT, "build", "package");
const STARTER = "cascade-starter-kit";
const PAGES = join(ROOT, "build", "pages");
const SPEC = join(ROOT, "build", "spec");
const BRIDGE_SPEC = {
  repository: "https://github.com/the-cascade-protocol/cascade-bridge-spec",
};
const log = (line: string): void => console.error(line);
/** The hub's folders of the term reference and the spec's pages. */
const TERMS = "terms/";
const SPEC_FOLDER = "spec/";

interface Target {
  readonly name: string;
  readonly pod: FolderFiles;
  /** Whether the pod is one the caller named, not the example's own. */
  readonly own: boolean;
}

function target(name: string | undefined, pod: string | undefined): Target {
  if (name === undefined || name === "")
    throw new Error("name the example, as in build/<name>/pod");
  const folder =
    pod === undefined ? join(ROOT, "build", name, "pod") : absolute(pod);
  return { name, pod: new FolderFiles(folder), own: pod !== undefined };
}

/**
 * The options that set the chrome of every page: the website's address, which every link of the chrome to the website is
 * built from, the hub's own address, which every link of the chrome to the hub is built from (for each, none or an empty
 * one links no page of it), and the build date, which the caller reads from the commit and the build never from the clock.
 */
const CHROME_OPTIONS = {
  website: { type: "string" },
  hub: { type: "string" },
  built: { type: "string" },
} as const;

function chromeOf(values: {
  readonly website?: string | undefined;
  readonly hub?: string | undefined;
  readonly built?: string | undefined;
}): Chrome {
  const { built, website, hub } = values;
  if (built !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(built))
    throw new Error(`--built is ${built}, not a date as YYYY-MM-DD`);
  for (const [flag, address] of [
    ["--website", website],
    ["--hub", hub],
  ])
    if (address && !/^https?:\/\/[^/\s]+(\/\S*)?$/.test(address))
      throw new Error(`${flag} is ${address}, not an http(s) address`);
  return {
    ...(website && { website: website.replace(/\/+$/, "") }),
    ...(hub && { hub: hub.replace(/\/+$/, "") }),
    ...(built !== undefined && { built }),
  };
}

/** The hub's pages a kit's site links, from the site's root. */
interface InHub {
  readonly terms?: string;
  readonly spec?: string;
  readonly chrome?: Chrome;
}

/** Where a kit's site, in a folder of the hub, finds the hub's pages it links: those a section of the hub writes. */
function inHub(): InHub {
  const written = (path: string) =>
    SECTIONS.some((section) => section.path === path);
  return {
    ...(written(`${TERMS}index.html`) && { terms: `../${TERMS}` }),
    ...(written(`${SPEC_FOLDER}index.html`) && { spec: `../${SPEC_FOLDER}` }),
  };
}

/**
 * Builds a kit's site from the store (#1124): the pod's files taken into a store, every page read from it, the explorer
 * and, for a kit, the story. Built alone it links no term and no rule, since nothing beside it holds the term reference
 * or the spec; the hub gives it the folders of those it holds.
 */
async function buildExampleSite(
  args: string[],
  hub: InHub = {},
): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      ...CHROME_OPTIONS,
      pod: { type: "string" },
      out: { type: "string" },
    },
  });
  const vocabulary = await localVocabulary(ROOT, log);
  const { name, pod: given, own } = target(positionals[0], values.pod);
  const chrome = hub.chrome ?? chromeOf(values);
  const out = absolute(values.out ?? join(ROOT, "build", name, "site"));
  const { files: vocabularyFiles, layout } = vocabulary;
  // A pod keeps what it imported in archives; the explorer and the store read the files they hold.
  const pod = archivedFiles(given, layout, () => new OxigraphStore());
  const stated = await podStated(pod, layout, new OxigraphStore());
  const title = stated.title ?? name;
  const kept = await keptStore(pod, stated.address, undefined, { layout });
  const kit = `conformance/${name}`;
  const paths = new Paths();
  const hasKit = !own && (await kitsOf(vocabularyFiles)).includes(kit);
  const beside = [
    { href: EXPLORER_PAGE, label: "Explorer" },
    ...(hasKit ? [{ href: STORY_PAGE, label: "The story" }] : []),
  ];
  const site = new Map<string, Uint8Array>();
  const encoder = new TextEncoder();
  for (const [path, text] of storePages(
    kept.reads,
    chrome,
    paths,
    beside,
    stated.title,
  ))
    site.set(path, encoder.encode(text));
  const { iri } = vocabulary.resolved;
  const { data, story } = await explorerBuild({
    vocabulary: vocabularyFiles,
    layout,
    pod,
    address: stated.address,
    title,
    newStore: () => new OxigraphStore(),
    store: kept.reads,
    ...(hasKit && { kit: name }),
    ...(iri.includes("/tree/") && { blob: iri.replace("/tree/", "/blob/") }),
    ...(hub.terms !== undefined && { terms: hub.terms }),
    ...(hub.spec !== undefined && { spec: hub.spec }),
    page: (thing) => paths.given(thing),
  });
  await kept.close?.();
  const nav = markup`<a href="index.html">${title}</a>`;
  site.set(
    EXPLORER_PAGE,
    encoder.encode(explorerPage(title, chrome, nav).text),
  );
  site.set(EXPLORER_SCRIPT_FILE, encoder.encode(EXPLORER_SCRIPT));
  site.set(EXPLORER_STYLE_FILE, encoder.encode(EXPLORER_STYLE));
  for (const [path, bytes] of await explorerFiles(vocabularyFiles, data))
    site.set(path, bytes);
  if (story.length > 0)
    site.set(
      STORY_PAGE,
      encoder.encode(
        storePage(
          STORY_PAGE,
          storyMain(title, story, data.log),
          title,
          chrome,
          beside,
          "The story",
        ),
      ),
    );
  // The pod's own files, which the explorer shows.
  for (const path of await pod.list("")) {
    const bytes = await pod.read(path);
    if (bytes !== undefined) site.set(COPY + path, bytes);
  }
  const explorer = site.get(EXPLORER_FILE) as Uint8Array;
  console.error(
    `${name}: ${EXPLORER_FILE} is ${explorer.length} bytes, ${gzipSync(explorer).length} gzipped`,
  );
  if (explorer.length > EXPLORER_BUDGET)
    throw new Error(
      `${name}: ${EXPLORER_FILE} is ${explorer.length} bytes, over its budget of ${EXPLORER_BUDGET}`,
    );
  if (values.out === undefined) await rm(out, { recursive: true, force: true });
  const folder = new FolderFiles(out);
  for (const [path, bytes] of site) await folder.write(path, bytes);
  console.error(`${site.size} files written to ${out}`);
  return 0;
}

async function buildExample(args: string[]): Promise<number> {
  const [name] = args;
  try {
    await promisify(execFile)(
      process.execPath,
      [RUNTIME_CLI, "build-example-pod", ...args],
      { cwd: ROOT },
    );
  } catch (error) {
    const { stderr, code } = error as { stderr?: string; code?: number };
    process.stderr.write(stderr ?? "");
    console.error(`build:example ${name ?? ""}: no pod was built, so no site`);
    return typeof code === "number" ? code : 1;
  }
  return buildExampleSite(args.slice(0, 1));
}

function atCommit(
  name: string,
  href: string,
  commit: string,
  uncommitted = 0,
): Ingredient {
  const changes =
    uncommitted === 0 ? "" : `, with ${uncommitted} uncommitted files`;
  return { name, version: `${commit.slice(0, 12)}${changes}`, href };
}

const resolvedIngredient = (resolved: Resolved): Ingredient =>
  atCommit(
    repositoryName(resolved.component),
    resolved.iri,
    resolved.version,
    resolved.uncommitted,
  );

/**
 * The commit of the vocabulary the package `npm run build:package` staged carries, whose published samples are the
 * examples' pods: only a packed package publishes them.
 */
async function stagedVocabulary(repository: string): Promise<string> {
  const packedFile = join(STAGE, "components", PACKED);
  if (!existsSync(packedFile))
    throw new Error(
      `${STAGE} holds no package; run npm run build:package first`,
    );
  await assertStagedCurrent(STAGE, ROOT);
  const packed = JSON.parse(await readFile(packedFile, "utf8")) as Packed;
  const commit = packed.components.find(
    (component) => component.repository === repository,
  )?.commit;
  if (commit === undefined)
    throw new Error(`${packedFile} records no ${repository}`);
  return commit;
}

/** The runtime checkout and the vocabulary the pages are built from. */
async function builtFromRuntime(resolved: Resolved): Promise<Ingredient[]> {
  const runtime = await checkout(ROOT);
  const self = { repository: RUNTIME };
  return [
    ...(runtime === undefined
      ? []
      : [
          atCommit(
            repositoryName(self),
            treeIri(self, runtime.commit),
            runtime.commit,
            runtime.uncommitted,
          ),
        ]),
    resolvedIngredient(resolved),
  ];
}

/**
 * A conformance run's report, read, with the table the run wrote beside it as table.md. A missing file is no error: the
 * pages show every result as not run.
 */
async function readConformance(
  file: string,
  vocabulary: string,
): Promise<Conformance> {
  const none = { report: { results: new Map(), ranWith: [], repeated: [] } };
  if (!existsSync(file)) {
    log(`no conformance report at ${file}, so every example shows as not run`);
    return none;
  }
  const earl = await readFile(file);
  let report: SpecReport;
  try {
    report = await readSpecReport(earl);
  } catch (error) {
    log(
      `the conformance report at ${file} cannot be read (${error instanceof Error ? error.message : String(error)}), so every example shows as not run`,
    );
    return none;
  }
  if (report.vocabulary !== undefined && report.vocabulary !== vocabulary)
    log(
      `the report is of ${report.vocabulary}, the pages read ${vocabulary}; results are joined by path`,
    );
  const tableFile = join(dirname(file), "table.md");
  return {
    report,
    earl,
    ...(existsSync(tableFile) ? { table: await readFile(tableFile) } : {}),
  };
}

const reportFileOf = (named: string | undefined): string =>
  absolute(named ?? join(ROOT, "build", "conformance", "earl.nt"));

/**
 * Each adapter the runtime follows, a sibling checkout as it stands or else its default branch's head, fetched shallowly
 * into the build's cache. One that cannot be got is reported as not available and fails nothing, since the page it feeds is
 * no reason to stop a deploy.
 */
async function readAdapters(
  followed: readonly Followed[],
): Promise<AdapterRead[]> {
  const siblingsIn = await siblingsOf(ROOT);
  const cache = join(ROOT, "build", "cache");
  return Promise.all(
    followed.map(async (adapter): Promise<AdapterRead> => {
      try {
        const resolved = await resolve(adapter, { siblingsIn, cache, log });
        return {
          repository: adapter.repository,
          files: new FolderFiles(resolved.folder, resolved.iri),
          commit: resolved.version,
        };
      } catch (error) {
        const unavailable =
          error instanceof Error ? error.message : String(error);
        log(`${adapter.repository} cannot be read: ${unavailable}`);
        return { repository: adapter.repository, unavailable };
      }
    }),
  );
}

/** Runs the work on the first call, and gives the same answer to every call after. */
function once<T>(work: () => Promise<T>): () => Promise<T> {
  let answer: Promise<T> | undefined;
  return () => (answer ??= work());
}

/** The cascade-bridge-spec checkout the Bridge terms are read from, resolved once. */
const bridgeSpec = once(async () =>
  resolve(BRIDGE_SPEC, {
    siblingsIn: await siblingsOf(ROOT),
    cache: join(ROOT, "build", "cache"),
    log,
  }),
);

/**
 * The providers of the hub's context: every kit's published sample built with the staged package, as an app that
 * installed it would, each one's pod and site, and what the pages were built from.
 */
function pagesContext(
  vocabulary: LocalVocabulary,
  reportFile: string,
  chrome: Chrome,
): PagesContext {
  const adapters = once(() => readAdapters(vocabulary.config.adapters));
  return {
    root: ROOT,
    log,
    chrome,
    // Set only by the deploy's build, so a pull request's artifact and a local build keep relative links.
    ...(process.env.PAGES_URL ? { base: process.env.PAGES_URL } : {}),
    examples: once(async () => {
      const staged = await stagedVocabulary(
        vocabulary.config.vocabulary.repository,
      );
      log(
        `the sites are built from cascade-vocabulary at ${vocabulary.resolved.version}; the pods read the one the package carries, at ${staged}`,
      );
      const { samplesToPublish } = (await import(
        pathToFileURL(join(STAGE, "dist", "src", "node", "published.js")).href
      )) as typeof Published;
      const samples = await samplesToPublish();
      const examples: Example[] = [];
      for (const [name, title] of samples.kits) {
        const sample = new Map(
          [...samples.files]
            .filter(([path]) => path.startsWith(`${name}/`))
            .map(
              ([path, bytes]) => [path.slice(name.length + 1), bytes] as const,
            ),
        );
        const pod = join(ROOT, "build", name, "pod");
        await rm(pod, { recursive: true, force: true });
        const podFiles = new FolderFiles(pod);
        for (const [path, bytes] of podOf(sample))
          await podFiles.write(path, bytes);
        const built = await buildExampleSite([name], { ...inHub(), chrome });
        if (built !== 0) throw new Error(`the site of ${name} was not built`);
        const folder = new FolderFiles(join(ROOT, "build", name, "site"));
        const site = new Map<string, Uint8Array>();
        // The pod's own files come from the sample; the views, which no build writes into a pod (#1124), from the
        // site's copy, which writes them for the pages to link.
        for (const path of await folder.list(""))
          if (!path.startsWith(COPY) || !sample.has(path)) {
            const bytes = await folder.read(path);
            if (bytes !== undefined) site.set(path, bytes);
          }
        for (const [path, bytes] of sample) site.set(path, bytes);
        examples.push({ folder: name, title, site });
      }
      return examples;
    }),
    builtFrom: once(async () => {
      const siblingsIn = await siblingsOf(ROOT);
      const cache = join(ROOT, "build", "cache");
      const adapters = await Promise.all(
        vocabulary.config.adapters.map((followed) =>
          resolve(followed, { siblingsIn, cache, log }),
        ),
      );
      const runtime = await checkout(ROOT);
      if (runtime === undefined)
        throw new Error(
          `${ROOT} is not a git checkout, so no commit built the pages`,
        );
      const self = { repository: RUNTIME };
      return {
        ingredients: [
          atCommit(
            repositoryName(self),
            treeIri(self, runtime.commit),
            runtime.commit,
            runtime.uncommitted,
          ),
          resolvedIngredient(vocabulary.resolved),
        ],
        configured: adapters.map(resolvedIngredient),
        at: clock.now(),
      };
    }),
    vocabulary: once(async () => ({
      files: new FolderFiles(
        vocabulary.resolved.folder,
        vocabulary.resolved.iri,
      ),
      builtFrom: await builtFromRuntime(vocabulary.resolved),
      at: clock.now(),
    })),
    report: once(() => readConformance(reportFile, vocabulary.resolved.iri)),
    adapters,
    bridgeSpec: async () => {
      const { folder, iri, version } = await bridgeSpec();
      return { files: new FolderFiles(folder, iri), commit: version };
    },
    start: once(async () => {
      const starter = await latestBuild(
        STARTER_REPOSITORY,
        join(ROOT, "build", "cache", STARTER),
      );
      log(
        `${STARTER}: the quick start names the release ${RELEASE}${starter}, the newest build of its default branch`,
      );
      return startOf(starter, vocabulary.layout, EXAMPLE);
    }),
  };
}

/**
 * Builds the whole Pages tree into build/pages: the hub's sections, the front page above them, and what reads the tree
 * once it is written. The one command that the pull request's docs site and the deploy both run. `--no-kits` leaves out
 * what is made of the kits, which is most of the time. `--out` names the folder to write instead of build/pages. `--report` names the conformance run's EARL report, with its
 * table.md beside it; the spec and conformance pages show every result as not run when there is none.
 */
async function buildPages(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      ...CHROME_OPTIONS,
      "no-kits": { type: "boolean" },
      report: { type: "string" },
      out: { type: "string" },
    },
  });
  const vocabulary = await localVocabulary(ROOT, log);
  const chrome: Chrome = { ...chromeOf(values), search: true };
  const { tree } = await buildTree({
    sections: SECTIONS,
    ctx: pagesContext(vocabulary, reportFileOf(values.report), chrome),
    front: (rows) => hubFiles(kindTitles(vocabulary.layout), rows, chrome),
    finishers: FINISHERS,
    skip: ({ needsKits }) => values["no-kits"] === true && needsKits === true,
  });
  const out = absolute(values.out ?? PAGES);
  await rm(out, { recursive: true, force: true });
  const pages = new FolderFiles(out);
  for (const [path, bytes] of tree) await pages.write(path, bytes);
  console.error(`${tree.size} files written to ${out}`);
  return 0;
}

/**
 * Builds the spec's pages into build/spec from the vocabulary beside this checkout and the conformance run's EARL
 * report, and prints each place the pages and the report do not agree, which fails nothing yet.
 */
async function buildSpec(args: string[]): Promise<number> {
  const started = performance.now();
  const { values } = parseArgs({
    args,
    options: {
      ...CHROME_OPTIONS,
      report: { type: "string" },
      out: { type: "string" },
    },
  });
  const resolved = await resolveVocabulary(
    ROOT,
    await readConfig(ROOT),
    undefined,
    log,
  );
  const { report } = await readConformance(
    reportFileOf(values.report),
    resolved.iri,
  );
  const { files, warnings } = await specPages({
    vocabulary: new FolderFiles(resolved.folder, resolved.iri),
    report,
    builtFrom: await builtFromRuntime(resolved),
    at: clock.now(),
    chrome: chromeOf(values),
  });
  const out = absolute(values.out ?? SPEC);
  await rm(out, { recursive: true, force: true });
  const folder = new FolderFiles(out);
  for (const [path, bytes] of files) await folder.write(path, bytes);
  const kinds = new Map<string, number>();
  for (const { kind, where, what } of warnings) {
    console.error(`warning: ${where}: ${what}`);
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  console.error(
    `${warnings.length} warnings${kinds.size === 0 ? "" : ` (${[...kinds].map(([kind, count]) => `${count} ${kind}`).join(", ")})`}; ${files.size} files written to ${out} in ${Math.round(performance.now() - started)} ms`,
  );
  return 0;
}

/** Serves build/pages until stopped. */
async function servePagesCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { port: { type: "string" } } });
  if (!existsSync(join(PAGES, "index.html")))
    throw new Error(`${PAGES} holds no pages; run npm run build:pages first`);
  const { url } = await servePages(PAGES, Number(values.port ?? 0));
  console.log(`serving ${PAGES} at ${url}`);
  await new Promise(() => undefined);
  return 0;
}

const COMMANDS: Record<string, (args: string[]) => Promise<number>> = {
  "build-example-site": buildExampleSite,
  "build-example": buildExample,
  "build-pages": buildPages,
  "build-spec": buildSpec,
  "serve-pages": servePagesCommand,
};

async function main(argv: string[]): Promise<number> {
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
