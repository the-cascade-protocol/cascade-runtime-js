import { existsSync } from "node:fs";
import { keptStore } from "./store.js";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve as absolute } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appTablesSettings,
  type Files,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  type StoreFactory,
  type TablesSettings,
  tablesSettings,
  withTables,
} from "@cascade-runtime/runtime";
import {
  archivedFiles,
  argon2id,
  CONFIG_FILE,
  type Components,
  componentsOf,
  findRoot,
  FolderFiles,
  loadSharedAdapters,
  type LocalVocabulary,
  thisRuntime,
  vocabularyOf,
} from "@cascade-runtime/runtime/node";
import { adaptersLoaded, type Parts } from "../pod.js";
import { Tables } from "../tables.js";
import { derivationsIn } from "../tables/derived-names.js";
import { SplitFiles } from "../tables/split-files.js";
import { acceptOptions } from "../options.js";
import { builderAt, localBuilds, withFiles } from "./builders.js";
import { withKeptRows } from "./rowCache.js";
import { sharedTables, tablesStoreFolder } from "./shared-tables.js";
import { versionDatabases } from "./version-databases.js";

export interface ResolvedParts extends Parts {
  /** The vocabulary as a folder, which a kit is replayed from. */
  readonly local: LocalVocabulary;
  /**
   * The tables of the folder, `.tables/` beside an app's pods: its state is kept there, and each version's files in the
   * folder shared by every pods folder on the machine, started from the starter copies; `tables` is kept in memory.
   */
  tablesIn(folder: string): Tables;
}

interface PartsOptions {
  /** The package's starter copies of the feeds' series. */
  readonly starter?: Files;
  /** What reads the feeds, and what a builder downloads with. */
  readonly fetch?: typeof fetch;
  /** The app's settings of its tables, each replacing the package's; a builder's path in them is absolute. */
  readonly tables?: TablesSettings;
  /** The folder the version files of the tables are shared in, in place of the system's folder for local data. */
  readonly store?: string;
}

/** The app's tables settings: its own `cascade-runtime.json` in the folder it runs in, unless that is the package's. */
async function appSettings(
  folder: string,
  packageConfig: string,
): Promise<TablesSettings> {
  const path = join(folder, CONFIG_FILE);
  if (!existsSync(path) || absolute(path) === absolute(packageConfig))
    return {};
  const settings = appTablesSettings(await readFile(path, "utf8"));
  return settings.builders === undefined
    ? settings
    : {
        ...settings,
        builders: settings.builders.map((builder) =>
          builderAt(builder, dirname(path)),
        ),
      };
}

let configured: TablesSettings = {};
let configuredFetch: typeof fetch | undefined;
let configuredStore: string | undefined;
let tablesMade = false;

/**
 * Sets the app's tables in code, each setting replacing the package's and the app's file's, before the first pod opens.
 * `store` names the folder the tables' version files are shared in, which every pods folder of the user keeps its
 * tables in: by default the system's folder for an app's local data, or `CASCADE_TABLES_STORE`.
 */
export function configureTables(
  settings: TablesSettings & {
    readonly fetch?: typeof fetch;
    readonly store?: string;
  },
): void {
  if (tablesMade)
    throw new Error(
      "configureTables comes before the first pod opens: the tables are already made",
    );
  const { fetch: fetching, store, ...rest } = settings;
  if (store !== undefined && (typeof store !== "string" || store === ""))
    throw new Error("configureTables.store is not a folder");
  const given = tablesSettings(rest, "configureTables");
  configured =
    given.builders === undefined
      ? given
      : {
          ...given,
          builders: given.builders.map((builder) =>
            builderAt(builder, process.cwd()),
          ),
        };
  configuredFetch = fetching;
  configuredStore = store === undefined ? undefined : absolute(store);
}

/** The folder `configureTables` named for the tables' shared version files, if it did. */
export const configuredTablesStore = (): string | undefined => configuredStore;

/**
 * The tables' files for a pods folder's `.tables/`: its state there, and the version files in the shared folder, which
 * is `store` when given, else the one `CASCADE_TABLES_STORE` names, else the system's folder for an app's local data.
 */
export function tablesFilesIn(
  folder: string,
  vocabulary: Files,
  newStore: StoreFactory,
  store?: string,
): Files {
  return new SplitFiles(
    new FolderFiles(absolute(folder)),
    sharedTables(
      tablesStoreFolder(store === undefined ? {} : { configured: store }),
    ),
    () => derivationsIn(vocabulary, newStore),
  );
}

/** The folder of what is kept beside the pod in the folder, `.answers/<name>`. */
export function besideFolder(path: string): string {
  const folder = absolute(path);
  return join(dirname(folder), ".answers", basename(folder));
}

/** The files kept beside the pod in the folder, its `pod.json`: a folder of their own, `.answers/<name>`, beside the pod's. */
export function filesBeside(path: string): FolderFiles {
  return new FolderFiles(besideFolder(path), undefined, { refuseLinks: true });
}

/** The file the store of the pod in the folder is kept in between sessions (#1124), beside its `pod.json`. */
export function storeBeside(path: string): string {
  return join(besideFolder(path), "store.db");
}

const PACKAGE = fileURLToPath(new URL("../../../", import.meta.url));
/** The package's starter copies, and the databases of their versions, read in place. */
export const STARTER = join(PACKAGE, "components", "tables");

const carriedStarter = (): PartsOptions =>
  existsSync(STARTER) ? { starter: new FolderFiles(STARTER) } : {};

let installed: Promise<ResolvedParts> | undefined;

/** What a pod is opened with from what the package carries alone, its components and its starter copies, as no app's settings change them; resolved once per process. */
export function installedParts(): Promise<ResolvedParts> {
  if (installed === undefined) {
    const resolving = componentsOf(PACKAGE).then((components) =>
      partsOf(components, carriedStarter()),
    );
    installed = resolving;
    resolving.catch(() => {
      if (installed === resolving) installed = undefined;
    });
  }
  return installed;
}

async function resolve(): Promise<ResolvedParts> {
  const carried = join(PACKAGE, "components", CONFIG_FILE);
  tablesMade = true;
  const parts = await partsOf(await componentsOf(PACKAGE), {
    ...carriedStarter(),
    ...(configuredFetch === undefined ? {} : { fetch: configuredFetch }),
    ...(configuredStore === undefined ? {} : { store: configuredStore }),
    tables: {
      ...(await appSettings(
        process.cwd(),
        existsSync(carried) ? carried : join(findRoot(PACKAGE), CONFIG_FILE),
      )),
      ...configured,
    },
  });
  return { ...parts, beside: filesBeside, storeBeside };
}

/** What a pod is opened with over the components, folders on disk; nothing is kept. */
export async function partsOf(
  components: Components,
  options: PartsOptions = {},
): Promise<ResolvedParts> {
  acceptOptions("partsOf", options, {
    starter: true,
    fetch: true,
    tables: true,
    store: true,
  });
  const found = await vocabularyOf(components);
  const config = withTables(found.config, options.tables ?? {});
  const local = { ...found, config };
  const { files, layout } = local;
  const newStore = () => new OxigraphStore();
  const fetching = withFiles(withKeptRows(options.fetch ?? fetch));
  const { feeds, preference, builders } = config.tables;
  const tablesOver = (store: Files, pods?: string): Tables =>
    new Tables({
      files: store,
      feeds,
      vocabulary: files,
      newStore,
      preference,
      fetch: fetching,
      databases: versionDatabases(
        tablesStoreFolder(
          options.store === undefined ? {} : { configured: options.store },
        ),
        options.starter instanceof FolderFiles
          ? options.starter.folder
          : undefined,
      ),
      ...(options.starter === undefined ? {} : { starter: options.starter }),
      ...(pods === undefined || builders.length === 0
        ? {}
        : {
            builds: localBuilds(
              builders,
              join(pods, ".builds"),
              local.resolved.folder,
              fetching,
            ),
          }),
    });
  return {
    local,
    keepStore: keptStore,
    performer: await thisRuntime(),
    vocabulary: files,
    layout,
    lens: config.lens,
    importers: importersNamed(config.importers),
    tables: tablesOver(new MemoryFiles("urn:cascade:tables/")),
    tablesIn: (folder) =>
      tablesOver(
        tablesFilesIn(folder, files, newStore, options.store),
        dirname(absolute(folder)),
      ),
    newStore,
    derive: argon2id,
    folder: (path, iri) => {
      const folder = absolute(path);
      return {
        files: archivedFiles(
          new FolderFiles(folder, iri, { refuseLinks: true }),
          layout,
          newStore,
        ),
        name: basename(folder),
      };
    },
    exportAt: (path) => {
      const at = absolute(path);
      return { files: new FolderFiles(dirname(at)), name: basename(at) };
    },
    adaptersAtHand: true,
    loadAdapters: async () =>
      adaptersLoaded(await loadSharedAdapters(config.adapters, components)),
  };
}

let found: Promise<ResolvedParts> | undefined;

/** What a pod is opened with, resolved once per process: from what the package carries, or in the repository as every run on main resolves it. */
export function resolved(): Promise<ResolvedParts> {
  if (found === undefined) {
    const resolving = resolve();
    found = resolving;
    resolving.catch(() => {
      if (found !== resolving) return;
      found = undefined;
      tablesMade = false;
    });
  }
  return found;
}
