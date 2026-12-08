import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve as absolute } from "node:path";
import {
  type Followed,
  parseConfig,
  repositoryName,
  type RuntimeConfig,
  treeIri,
} from "../config.js";
import { vocabularyBuild } from "../build.js";
import { Layout, type Placed } from "../layout.js";
import { OxigraphStore } from "../oxigraph-store.js";
import { FolderFiles } from "./folder-files.js";
import {
  type Resolved,
  type ResolverOptions,
  resolve,
  resolveAdapter,
} from "./resolver.js";
import {
  CONFIG_FILE,
  findRoot,
  type LocalVocabulary,
  readConfig,
  siblingsOf,
} from "./runtime.js";

/** Where each repository's tree and each adapter's build are: checkouts and downloads, or what a package carries. */
export interface Components {
  /** cascade-runtime.json, as checked in or as packed. */
  readonly config: RuntimeConfig;
  /** A component's folder and its N8 IRI. */
  resolve(component: Followed): Promise<Resolved>;
  /** An adapter's folder, which holds its built module, and its N8 IRI. */
  adapter(component: Followed): Promise<Resolved>;
}

/** The record a package's build writes beside the packed cascade-runtime.json: which commit of each repository it carries. */
export const PACKED = "packed.json";

export interface Packed {
  readonly components: readonly {
    readonly repository: string;
    readonly commit: string;
  }[];
  /** The vocabulary's layout as `Layout.read` places it, which a browser builds with `Layout.of`, without the engine. */
  readonly layout: readonly Placed[];
}

/** The components the runtime at `root` uses, found as every development run finds them. */
export async function checkouts(
  root: string,
  log?: (line: string) => void,
): Promise<Components> {
  const config = await readConfig(root);
  const options: ResolverOptions = {
    siblingsIn: await siblingsOf(root),
    cache: join(root, "build", "cache"),
    log,
  };
  return {
    config,
    resolve: (component) => resolve(component, options),
    adapter: (component) => resolveAdapter(component, options),
  };
}

/**
 * The components a package carries in its `components/` folder, `folder`, at the commits its build recorded, each
 * adapter as built. It reads nothing outside the package: no git, no fetch, no sibling.
 */
export async function packed(folder: string): Promise<Components> {
  const at = absolute(folder);
  const config = parseConfig(await readFile(join(at, CONFIG_FILE), "utf8"));
  const record = JSON.parse(await readFile(join(at, PACKED), "utf8")) as Packed;
  const commits = new Map(
    record.components.map(({ repository, commit }) => [repository, commit]),
  );
  const carried = async (component: Followed): Promise<Resolved> => {
    const name = repositoryName(component);
    const commit = commits.get(component.repository);
    if (commit === undefined || !existsSync(join(at, name, commit)))
      throw new Error(
        `the package carries no ${name} (${component.repository}) in ${at}`,
      );
    return {
      component,
      source: "packed",
      folder: join(at, name, commit),
      commit,
      uncommitted: 0,
      version: commit,
      iri: treeIri(component, commit),
    };
  };
  return { config, resolve: carried, adapter: carried };
}

/** What a package carries when it was built with its components, otherwise the checkouts its repository resolves. */
export function componentsOf(packageFolder: string): Promise<Components> {
  const carried = join(packageFolder, "components");
  return existsSync(join(carried, CONFIG_FILE))
    ? packed(carried)
    : checkouts(findRoot(packageFolder));
}

/** The vocabulary the components name, read as a folder, with its layout and its build. */
export async function vocabularyOf(
  components: Components,
): Promise<LocalVocabulary> {
  const resolved = await components.resolve(components.config.vocabulary);
  const files = new FolderFiles(resolved.folder, resolved.iri);
  const layout = await Layout.read(files, () => new OxigraphStore());
  return {
    config: components.config,
    files,
    layout,
    build: await vocabularyBuild(files, layout),
    resolved,
  };
}
