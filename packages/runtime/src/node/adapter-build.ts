import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve as absolute } from "node:path";
import { gunzipSync } from "node:zlib";
import { repositoryName } from "../config.js";
import { download } from "./download.js";
import { git } from "./git.js";

/**
 * The tag of the release a repository publishes for every commit of its main and every head of a pull request from
 * itself: an adapter's holds `adapter.tgz`, the built adapter.
 */
export const BUILD = "build-";
const PACKAGE = "adapter.tgz";
const MADE = "dist/adapter_bg.wasm";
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

const same = (one: string, other: string): boolean =>
  one.replace(/(\.git)?\/?$/, "").toLowerCase() ===
  other.replace(/(\.git)?\/?$/, "").toLowerCase();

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

/**
 * The commit whose build a run with no checkout of the adapter reads, and how it was picked: the head of the pull
 * request that the run's own pull request names on a `Depends-On:` line, else the newest build of the default branch.
 */
export async function pickedBuild(
  repository: string,
  at: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ commit: string; how: string }> {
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

/** The files of a gzipped tarball, by their paths inside its one top folder. */
export function untar(gzipped: Uint8Array): Map<string, Uint8Array> {
  const bytes = gunzipSync(gzipped);
  const text = (from: number, length: number): string =>
    bytes
      .subarray(from, from + length)
      .toString("utf8")
      .replace(/\0.*$/s, "");
  const files = new Map<string, Uint8Array>();
  for (let at = 0; at + 512 <= bytes.length;) {
    const name = text(at, 100);
    if (name === "") break;
    const prefix = text(at + 345, 155);
    const size = parseInt(text(at + 124, 12).trim() || "0", 8);
    const type = text(at + 156, 1);
    const path = (prefix === "" ? name : `${prefix}/${name}`).replace(
      /^[^/]+\//,
      "",
    );
    if (path.split("/").includes("..") || path.startsWith("/"))
      throw new Error(`the tarball holds ${path}, outside its folder`);
    if (type === "" || type === "0")
      files.set(path, bytes.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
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
  if (existsSync(join(folder, MADE))) return folder;
  const address = `${repository.replace(/(\.git)?\/?$/, "")}/releases/download/${tag}/${PACKAGE}`;
  let response: Response;
  try {
    // A plain download is not the API, so it needs no token and has no hourly limit.
    response = await download(
      (url) => fetch(url, { headers: { "user-agent": "cascade-runtime-js" } }),
      address,
    );
  } catch (error) {
    if ((error as { status?: number } | null)?.status !== 404) throw error;
    throw new Error(
      `${repository} has no built adapter for ${commit}: its publish workflow makes ${address} for every commit of main and every pull request head`,
      { cause: error },
    );
  }
  const files = untar(new Uint8Array(await response.arrayBuffer()));
  if (!files.has(MADE))
    throw new Error(`${address} holds no ${MADE}, so it is no built adapter`);
  await mkdir(dirname(folder), { recursive: true });
  const partial = await mkdtemp(`${folder}.partial-`);
  for (const [path, file] of files) {
    await mkdir(dirname(join(partial, path)), { recursive: true });
    await writeFile(join(partial, path), file);
  }
  try {
    if (!existsSync(join(folder, MADE))) {
      await rm(folder, { recursive: true, force: true });
      await rename(partial, folder);
    }
  } catch (error) {
    // Another run downloading the same build may have put it in place first.
    if (!existsSync(join(folder, MADE))) throw error;
  }
  await rm(partial, { recursive: true, force: true });
  return folder;
}
