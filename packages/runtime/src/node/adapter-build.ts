import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join, resolve as absolute } from "node:path";
import { extract } from "tar";
import { repositoryName } from "../config.js";
import { MODULE_WASM } from "../load-adapter.js";
import { download } from "./download.js";
import { git } from "./git.js";

/**
 * The tag of the release a repository publishes for every commit of its main and every head of a pull request from
 * itself: an adapter's holds `adapter.tgz`, the built adapter.
 */
export const BUILD = "build-";
const PACKAGE = "adapter.tgz";
const HISTORY = 100;

/**
 * The newest commit of the default branch with a published build: its head, or the nearest before it while that one
 * builds.
 */
export function latestBuild(repository: string, at: string): Promise<string> {
  let found = latest.get(repository);
  if (found === undefined) {
    found = newestBuild(repository, at);
    latest.set(repository, found);
  }
  return found;
}

/** Read once per process, so every part of one run uses the same build. */
const latest = new Map<string, Promise<string>>();

async function newestBuild(repository: string, at: string): Promise<string> {
  await mkdir(at, { recursive: true });
  const head = "HEAD";
  const tags = `refs/tags/${BUILD}`;
  let tip: string | undefined;
  const built = new Set<string>();
  for (const line of (
    await git(at, "ls-remote", repository, head, `${tags}*`)
  ).split("\n")) {
    const [commit, ref = ""] = line.trim().split("\t");
    if (ref === head) tip = commit;
    else if (ref.startsWith(tags) && !ref.endsWith("^{}"))
      built.add(ref.slice(tags.length));
  }
  if (tip === undefined) throw new Error(`${repository} has no default branch`);
  if (built.has(tip)) return tip;
  const history = await mkdtemp(join(at, "history-"));
  try {
    await git(history, "init", "--quiet");
    await git(
      history,
      "fetch",
      "--quiet",
      `--depth=${HISTORY}`,
      "--filter=tree:0",
      repository,
      head,
    );
    const found = (
      await git(history, "rev-list", "--first-parent", "FETCH_HEAD")
    )
      .split("\n")
      .find((commit) => built.has(commit.trim()));
    if (found === undefined)
      throw new Error(
        `none of the last ${HISTORY} commits of ${repository}'s default branch has a ${BUILD}<commit> release`,
      );
    return found.trim();
  } finally {
    await rm(history, { recursive: true, force: true });
  }
}

const DEPENDS_ON =
  /^[^\S\n]*Depends-On:[^\S\n]*(\S+?)\/pull\/(\d+)[^\S\n]*$/gim;

/** A repository's address without a `.git` or a `/` at its end. */
const bare = (repository: string): string =>
  repository.replace(/(\.git)?\/?$/, "");

const same = (one: string, other: string): boolean =>
  bare(one).toLowerCase() === bare(other).toLowerCase();

/** The pull request of `repository` that a description names on a `Depends-On:` line, the first where it names several. */
export function dependedOn(
  description: string,
  repository: string,
): number | undefined {
  for (const [, named = "", number] of description.matchAll(DEPENDS_ON))
    if (same(named, repository)) return Number(number);
  return undefined;
}

/** The description of the pull request this run is of, where it is a run of one. */
function runDescription(env: NodeJS.ProcessEnv): string {
  try {
    const event = JSON.parse(
      readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"),
    ) as { pull_request?: { body?: string | null } };
    return event.pull_request?.body ?? "";
  } catch {
    return "";
  }
}

export interface Picked {
  readonly commit: string;
  /** How the commit was picked, for the run's log. */
  readonly how: string;
}

/** Read once per process, so every part of one run uses the same build. */
const picked = new Map<string, Promise<Picked>>();

/**
 * The commit whose build a run with no checkout of the adapter reads, and how it was picked: the head of the pull
 * request that the run's own pull request names on a `Depends-On:` line, else the newest build of the default branch.
 */
export function pickedBuild(
  repository: string,
  at: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Picked> {
  const key = JSON.stringify([repository, env.GITHUB_EVENT_PATH ?? ""]);
  let found = picked.get(key);
  if (found === undefined) {
    found = pick(repository, at, env);
    picked.set(key, found);
    found.catch(() => picked.delete(key));
  }
  return found;
}

async function pick(
  repository: string,
  at: string,
  env: NodeJS.ProcessEnv,
): Promise<Picked> {
  const pull = dependedOn(runDescription(env), repository);
  if (pull === undefined)
    return {
      commit: await latestBuild(repository, at),
      how: "the newest build of its default branch",
    };
  await mkdir(at, { recursive: true });
  const ref = `refs/pull/${pull}/head`;
  const [commit] = (await git(at, "ls-remote", repository, ref))
    .trim()
    .split("\t");
  if (!commit) throw new Error(`${repository} has no pull request ${pull}`);
  return {
    commit,
    how: `the head of its pull request ${pull}, named on a Depends-On: line`,
  };
}

/**
 * Writes the files of a gzipped tarball into `folder`, without the one top folder they are in. A link is not
 * written, and a path that would leave `folder` is refused.
 */
export async function untar(
  gzipped: Uint8Array,
  folder: string,
): Promise<void> {
  await extract({
    input: gzipped,
    cwd: folder,
    strip: 1,
    strict: true,
    filter: (_path, entry) =>
      entry.type !== "SymbolicLink" && entry.type !== "Link",
  });
}

/**
 * The built adapter the release `build-<commit>` of its repository publishes, downloaded once into
 * `cache/<name>/build-<commit>`, by any number of runs at once.
 */
export async function releasedAdapter(
  repository: string,
  commit: string,
  cache: string,
): Promise<string> {
  const tag = `${BUILD}${commit}`;
  const folder = absolute(cache, repositoryName({ repository }), tag);
  if (existsSync(join(folder, MODULE_WASM))) return folder;
  const address = `${bare(repository)}/releases/download/${tag}/${PACKAGE}`;
  let response: Response;
  try {
    // A plain download is not the API, so it needs no token and has no hourly limit.
    response = await download(
      (url) => fetch(url, { headers: { "user-agent": "cascade-runtime-js" } }),
      address,
    );
  } catch (error) {
    if ((error as { status?: number } | null)?.status === 404)
      throw new Error(
        `${repository} has no built adapter for ${commit}: its publish workflow makes ${address} for every commit of main and every pull request head`,
        { cause: error },
      );
    throw new Error(
      `the built adapter of ${repository} at ${commit} is not in ${folder} and could not be downloaded: with a network, \`npm run adapters\` in the runtime's checkout puts it there`,
      { cause: error },
    );
  }
  await mkdir(dirname(folder), { recursive: true });
  const partial = await mkdtemp(`${folder}.partial-`);
  try {
    await untar(new Uint8Array(await response.arrayBuffer()), partial);
    if (!existsSync(join(partial, MODULE_WASM)))
      throw new Error(
        `${address} holds no ${MODULE_WASM}, so it is no built adapter`,
      );
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw error;
  }
  try {
    if (!existsSync(join(folder, MODULE_WASM))) {
      await rm(folder, { recursive: true, force: true });
      await rename(partial, folder);
    }
  } catch (error) {
    // Another run downloading the same build may have put it in place first.
    if (!existsSync(join(folder, MODULE_WASM))) throw error;
  }
  await rm(partial, { recursive: true, force: true });
  return folder;
}
