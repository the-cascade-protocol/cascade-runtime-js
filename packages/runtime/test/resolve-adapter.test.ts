import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { create, WriteEntry } from "tar";
import { MODULE_BUILT_FROM, MODULE_WASM } from "../src/load-adapter.js";
import { untar } from "../src/node/adapter-build.js";
import { download } from "../src/node/download.js";
import { git } from "../src/node/git.js";
import { resolveAdapter } from "../src/node/resolver.js";

let root: string;
let made = 0;

async function commit(folder: string, message: string): Promise<string> {
  await git(
    folder,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    message,
  );
  return (await git(folder, "rev-parse", "HEAD")).trim();
}

/** A repository of an adapter with one commit and no built module, under a name no other test uses. */
async function adapter(
  under: string,
): Promise<{ folder: string; repository: string; start: string }> {
  const folder = join(root, under, `cascade-adapter-${++made}`);
  await mkdir(join(folder, "tables"), { recursive: true });
  await git(folder, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(folder, "tables", "all.yaml"), "rows: []\n");
  await writeFile(join(folder, ".gitignore"), "dist/\n");
  await git(folder, "add", ".");
  const start = await commit(folder, "start");
  return { folder, repository: pathToFileURL(folder).href, start };
}

/** A gzipped tarball of one top folder, `adapter`, holding these files. */
async function tarball(files: Record<string, string>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of create(
    { gzip: true },
    Object.entries(files).map(
      ([path, text]) => new WriteEntry({ path: `adapter/${path}` }, text),
    ),
  ))
    chunks.push(chunk);
  return Buffer.concat(chunks);
}

const real = globalThis.fetch;
let asked: string[] = [];

/** Answers each release's download with the tarball given for its commit, and anything else with a 404. */
function publishing(
  repository: string,
  builds: Record<string, Uint8Array>,
): void {
  asked = [];
  globalThis.fetch = async (input) => {
    const address = String(input);
    asked.push(address);
    for (const [at, bytes] of Object.entries(builds))
      if (address === `${repository}/releases/download/build-${at}/adapter.tgz`)
        return new Response(new Uint8Array(bytes));
    return new Response("", { status: 404, statusText: "Not Found" });
  };
}

/**
 * A run finds each adapter's built module without building it: in the adapter's checkout where one is built there,
 * else as its repository published it for a commit, kept in the cache once downloaded.
 */
describe("The folder an adapter's built module is read from · resolveAdapter()", () => {
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "resolve-adapter-"));
  });
  after(() => rm(root, { recursive: true, force: true }));
  afterEach(() => {
    globalThis.fetch = real;
    delete process.env.GITHUB_EVENT_PATH;
  });

  const options = (siblings: string) => ({
    siblingsIn: [join(root, siblings)],
    cache: join(root, "cache"),
  });

  it("uses a checkout that holds a module built from the commit it is at as it is, and downloads nothing", async () => {
    const { folder, repository, start } = await adapter("built");
    await mkdir(join(folder, "dist"));
    await writeFile(join(folder, MODULE_WASM), "built here");
    await writeFile(join(folder, MODULE_BUILT_FROM), `${start}\n`);
    publishing(repository, {});
    const found = await resolveAdapter({ repository }, options("built"));
    assert.equal(found.folder, folder);
    assert.deepEqual(asked, []);
  });

  it("refuses a checkout whose module was built from another commit, naming the command that builds it", async () => {
    const { folder, repository, start } = await adapter("stale");
    await mkdir(join(folder, "dist"));
    await writeFile(join(folder, MODULE_WASM), "built before");
    await writeFile(join(folder, MODULE_BUILT_FROM), `${start}\n`);
    await commit(folder, "changed since");
    publishing(repository, {});
    await assert.rejects(
      resolveAdapter({ repository }, options("stale")),
      /sh adapter\.sh build/,
    );
    assert.deepEqual(asked, []);
  });

  it("refuses a checkout whose module does not say what it was built from", async () => {
    const { folder, repository } = await adapter("unstamped");
    await mkdir(join(folder, "dist"));
    await writeFile(join(folder, MODULE_WASM), "built by an older script");
    publishing(repository, {});
    await assert.rejects(
      resolveAdapter({ repository }, options("unstamped")),
      /sh adapter\.sh build/,
    );
  });

  it("reads, for a clean checkout with no module, the build published for the commit it is at", async () => {
    const { repository, start } = await adapter("clean");
    publishing(repository, {
      [start]: await tarball({ [MODULE_WASM]: "published" }),
    });
    const found = await resolveAdapter({ repository }, options("clean"));
    assert.equal(
      await readFile(join(found.folder, MODULE_WASM), "utf8"),
      "published",
    );
    assert.equal(found.commit, start);
  });

  it("refuses a checkout with no module and uncommitted changes, naming the command that builds it", async () => {
    const { folder, repository } = await adapter("dirty");
    await writeFile(join(folder, "tables", "all.yaml"), "rows: [{}]\n");
    publishing(repository, {});
    await assert.rejects(
      resolveAdapter({ repository }, options("dirty")),
      /sh adapter\.sh build/,
    );
    assert.deepEqual(asked, []);
  });

  it("reads, with no checkout, the newest commit of the default branch that has a build, passing over a head that has none", async () => {
    const { folder, repository, start } = await adapter("remote");
    await git(folder, "tag", `build-${start}`);
    const head = await commit(folder, "not built yet");
    publishing(repository, {
      [start]: await tarball({ [MODULE_WASM]: "of start" }),
      [head]: await tarball({ [MODULE_WASM]: "of head" }),
    });
    const found = await resolveAdapter({ repository }, options("nowhere"));
    assert.equal(found.commit, start);
    assert.equal(
      await readFile(join(found.folder, MODULE_WASM), "utf8"),
      "of start",
    );
  });

  it("reads, with no checkout, the head of the pull request the run's own pull request names on a Depends-On: line", async () => {
    const { folder, repository, start } = await adapter("remote");
    await git(folder, "tag", `build-${start}`);
    await git(folder, "checkout", "--quiet", "-b", "change");
    const pull = await commit(folder, "the change");
    await git(folder, "update-ref", "refs/pull/7/head", pull);
    await git(folder, "checkout", "--quiet", "main");
    const event = join(root, "event.json");
    await writeFile(
      event,
      JSON.stringify({
        pull_request: { body: `Why.\n\nDepends-On: ${repository}/pull/7\n` },
      }),
    );
    process.env.GITHUB_EVENT_PATH = event;
    publishing(repository, {
      [start]: await tarball({ [MODULE_WASM]: "of main" }),
      [pull]: await tarball({ [MODULE_WASM]: "of the pull request" }),
    });
    const lines: string[] = [];
    const found = await resolveAdapter(
      { repository },
      { ...options("nowhere"), log: (line) => lines.push(line) },
    );
    assert.equal(found.commit, pull);
    assert.equal(
      await readFile(join(found.folder, MODULE_WASM), "utf8"),
      "of the pull request",
    );
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", /pull request 7/);
  });

  it("leaves one folder for a build that two runs download at once", async () => {
    const { repository, start } = await adapter("twice");
    publishing(repository, {
      [start]: await tarball({ [MODULE_WASM]: "published" }),
    });
    const [one, other] = await Promise.all([
      resolveAdapter({ repository }, options("twice")),
      resolveAdapter({ repository }, options("twice")),
    ]);
    assert.equal(one.folder, other.folder);
    assert.deepEqual(await readdir(join(one.folder, "..")), [`build-${start}`]);
  });

  it("says, of a commit with no published build, that its repository published none", async () => {
    const { repository, start } = await adapter("unbuilt");
    publishing(repository, {});
    await assert.rejects(
      resolveAdapter({ repository }, options("unbuilt")),
      new RegExp(`no built adapter for ${start}`),
    );
  });

  it("says, where the build cannot be asked for, the command that puts it in the cache, without trying again", async () => {
    const { repository } = await adapter("offline");
    let tries = 0;
    globalThis.fetch = () => {
      tries += 1;
      throw new Error("tests run offline");
    };
    await assert.rejects(
      resolveAdapter({ repository }, options("offline")),
      /npm run adapters/,
    );
    assert.equal(tries, 1);
  });

  it("refuses a published file that holds no module", async () => {
    const { repository, start } = await adapter("empty");
    publishing(repository, {
      [start]: await tarball({ "tables/all.yaml": "rows: []\n" }),
    });
    await assert.rejects(
      resolveAdapter({ repository }, options("empty")),
      /no built adapter/,
    );
  });
});

describe("Unpacking a published build · untar()", () => {
  let into: string;
  before(async () => {
    into = await mkdtemp(join(tmpdir(), "untar-"));
  });
  after(() => rm(into, { recursive: true, force: true }));

  it("writes each file under the folder, without the tarball's top folder", async () => {
    const folder = join(into, "plain");
    await mkdir(folder);
    await untar(await tarball({ "tables/all.yaml": "rows: []\n" }), folder);
    assert.equal(
      await readFile(join(folder, "tables", "all.yaml"), "utf8"),
      "rows: []\n",
    );
  });

  it("refuses a path that would leave the folder", async () => {
    const folder = join(into, "inner", "leaving");
    await mkdir(folder, { recursive: true });
    const leaving = await tarball({ "../../outside.txt": "out" });
    await assert.rejects(untar(leaving, folder));
    assert.equal(existsSync(join(into, "outside.txt")), false);
    assert.equal(existsSync(join(into, "inner", "outside.txt")), false);
  });
});

describe("A download tried again · download()", () => {
  it("tries again after a network error, which fetch throws as a TypeError", async () => {
    let tries = 0;
    const response = await download(
      async () => {
        tries += 1;
        if (tries === 1) throw new TypeError("fetch failed");
        return new Response("ok");
      },
      "https://example.org/file",
      [0],
    );
    assert.equal(await response.text(), "ok");
    assert.equal(tries, 2);
  });

  it("throws at once anything else that asking throws", async () => {
    let tries = 0;
    await assert.rejects(
      download(
        async () => {
          tries += 1;
          throw new Error("refused");
        },
        "https://example.org/file",
        [0],
      ),
      /refused/,
    );
    assert.equal(tries, 1);
  });
});
