import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { promisify } from "node:util";
import {
  type DeriveKey,
  EncryptedFiles,
  harmedFiles,
  HEADER,
  heldWhileMaking,
  madeNewPod,
  markName,
  newHeader,
  openHeader,
  type PodKey,
  SEALED_INDEX,
  SealedIndex,
  Unopened,
} from "../src/encryption.js";
import { Abandoned, type Files, MemoryFiles, sameBytes } from "../src/files.js";
import { archivedFiles } from "../src/archives.js";
import { FolderFiles } from "../src/node/folder-files.js";
import { IndexedDbFiles } from "../src/web/indexeddb-files.js";
import { PowerCut } from "./power-cut.js";
import { Refusal } from "../src/step.js";
import { layout as vocabularyLayout } from "./vocabulary.js";

const SECRET = "abacus abdomen abdominal abide abiding zoom";
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const encoded = (value: string) => new TextEncoder().encode(value);

const derive: DeriveKey = async (secret, salt) =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array([...secret, ...salt])),
  );

const VIEW = "views/medications.ttl";
const STOPPED = "<#metformin> <#status> <#stopped> .\n";
const AGAIN =
  /written by another opening since this one opened it; open it again/;

/** A pod's files: a record version, a view, and a plaintext file. */
const FILES: readonly (readonly [string, string])[] = [
  [
    "clinical/medications/9f/9f2c4e1a7b3d5f60.ttl",
    "<#metformin> a <#Medication> .\n",
  ],
  [VIEW, "<#metformin> <#status> <#active> .\n"],
  ["README.md", "A pod.\n"],
];

const WRITTEN = [...FILES]
  .sort(([one], [other]) => (one < other ? -1 : 1))
  .map(([path, body]) => [path, body]);

/** A new pod in the files, opened, holding `FILES`. */
async function madePod(files: Files = new MemoryFiles("urn:test:pod/")) {
  const made = await newHeader(SECRET, derive);
  assert.ok(await madeNewPod(files, made));
  const { key } = made;
  const index = await SealedIndex.open(files, key);
  const pod = new EncryptedFiles(files, key, { index });
  await pod.writeAll(FILES.map(([path, body]) => [path, encoded(body)]));
  return { files, key, index, pod };
}

/** The pod in the files opened again, as a new opening of it would: its header read, its index opened. */
async function reopened(
  files: Files,
  options?: Parameters<typeof SealedIndex.open>[2],
): Promise<EncryptedFiles> {
  const key = await openHeader(
    (await files.read(HEADER)) ?? new Uint8Array(),
    SECRET,
    derive,
  );
  const index = await SealedIndex.open(files, key, options);
  return new EncryptedFiles(files, index.key, { index });
}

/** What a pod reads as: each file it lists, with its text. */
async function readAs(pod: Files): Promise<string[][]> {
  return Promise.all(
    (await pod.list("")).map(async (path) => [
      path,
      text(await pod.read(path)),
    ]),
  );
}

/** The files a pod stores under keyed names, the mark of its last commit aside. */
const keyed = async (files: Files, key: PodKey) => {
  const mark = await markName(key);
  return (await files.list("sealed")).filter(
    (path) => !path.startsWith(`${SEALED_INDEX}/`) && path !== mark,
  );
};

/** The files with no `writeNew`, as a host is that writes a file in place, where a stop can leave one cut short. */
function inPlace(memory: MemoryFiles): Files {
  return {
    iri: memory.iri,
    read: (path) => memory.read(path),
    write: (path, bytes) => memory.write(path, bytes),
    replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
    remove: (paths) => memory.remove(paths),
    list: (folder) => memory.list(folder),
  };
}

/** The files, each write that must reach storage, each flush and each removal, in the order asked. */
function recording(memory: MemoryFiles, events: string[]): Files {
  return {
    iri: memory.iri,
    read: (path) => memory.read(path),
    write: (path, bytes) => memory.write(path, bytes),
    writeFlushed: (path, bytes) => {
      events.push(`writeFlushed ${path}`);
      return memory.write(path, bytes);
    },
    writeNew: (path, bytes, flushed) => {
      events.push(`writeNew ${path}${flushed === true ? " flushed" : ""}`);
      return memory.writeNew(path, bytes);
    },
    flush: async (paths) => {
      events.push(`flush ${[...paths].sort().join(" ")}`);
    },
    replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
    remove: (paths) => {
      events.push(`remove ${[...paths].sort().join(" ")}`);
      return memory.remove(paths);
    },
    list: (folder) => memory.list(folder),
  };
}

/** The stored index the pod reads: the last one written, its path and bytes. */
async function storedIndex(files: Files): Promise<[string, Uint8Array]> {
  const [path] = (await files.list(SEALED_INDEX)).sort(
    (one, other) =>
      Number(other.slice(SEALED_INDEX.length + 1)) -
      Number(one.slice(SEALED_INDEX.length + 1)),
  );
  assert.ok(path !== undefined, "no stored index");
  return [path, (await files.read(path)) ?? new Uint8Array()];
}

/**
 * Files in memory that count each call that changes them, by kind and path, and throw on the call numbered `stopAt`
 * and on every call after it, as a process that stopped there would leave them; `restart` is a new process.
 */
class StoppingFiles implements Files {
  readonly iri = "urn:test:pod/";
  readonly changes: string[] = [];
  stopAt: number | undefined;
  constructor(readonly memory = new MemoryFiles("urn:test:pod/")) {}

  #change(kind: string, path: string): void {
    this.changes.push(`${kind} ${path}`);
    if (this.stopAt !== undefined && this.changes.length >= this.stopAt)
      throw new Error(`stopped at ${kind} ${path}`);
  }

  restart(): void {
    this.stopAt = undefined;
  }

  /** The bytes written to, and read from, the files of the sealed index. */
  indexWritten = 0;
  indexRead = 0;

  async read(path: string) {
    const bytes = await this.memory.read(path);
    if (path.startsWith(`${SEALED_INDEX}/`))
      this.indexRead += bytes?.length ?? 0;
    return bytes;
  }

  readRange(path: string, start: number, length: number) {
    return this.memory.readRange(path, start, length);
  }

  async write(path: string, bytes: Uint8Array) {
    this.#change("write", path);
    if (path.startsWith(`${SEALED_INDEX}/`)) this.indexWritten += bytes.length;
    return this.memory.write(path, bytes);
  }

  async writeNew(path: string, bytes: Uint8Array) {
    this.#change("writeNew", path);
    if (path.startsWith(`${SEALED_INDEX}/`)) this.indexWritten += bytes.length;
    return this.memory.writeNew(path, bytes);
  }

  async replace(
    path: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ) {
    this.#change("replace", path);
    if (path.startsWith(`${SEALED_INDEX}/`)) this.indexWritten += bytes.length;
    return this.memory.replace(path, bytes, holds);
  }

  async remove(paths: readonly string[]) {
    for (const path of paths) {
      this.#change("remove", path);
      await this.memory.remove([path]);
    }
  }

  list(folder: string) {
    return this.memory.list(folder);
  }

  count(path: string): number {
    return this.changes.filter((change) => change.endsWith(` ${path}`)).length;
  }

  /** The writes of a sealed index. */
  indexWrites(): number {
    return this.changes.filter((change) =>
      /^(write|writeNew|replace) sealed\/index\/\d/.test(change),
    ).length;
  }
}

/**
 * Files in memory whose `replace` looks, then lets the other replace waiting look too, then writes: two processes'
 * replaces of one file meet so; `writeNew` is whole, as a link is.
 */
class Interleaving implements Files {
  readonly iri = "urn:test:pod/";
  readonly #looked: (() => void)[] = [];
  constructor(readonly memory = new MemoryFiles("urn:test:pod/")) {}

  read(path: string) {
    return this.memory.read(path);
  }

  readRange(path: string, start: number, length: number) {
    return this.memory.readRange(path, start, length);
  }

  write(path: string, bytes: Uint8Array) {
    return this.memory.write(path, bytes);
  }

  writeNew(path: string, bytes: Uint8Array) {
    return this.memory.writeNew(path, bytes);
  }

  async replace(
    path: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ) {
    const held = await this.memory.read(path);
    await new Promise<void>((resolve) => {
      this.#looked.push(resolve);
      if (this.#looked.length >= 2)
        for (const go of this.#looked.splice(0)) go();
      setTimeout(resolve, 50);
    });
    if (!sameBytes(held, holds)) return false;
    await this.memory.write(path, bytes);
    return true;
  }

  remove(paths: readonly string[]) {
    return this.memory.remove(paths);
  }

  list(folder: string) {
    return this.memory.list(folder);
  }
}

/** The files, but a write of a kind and path that `refused` says throws, as a file system that cannot take it would. */
function refusing(
  memory: MemoryFiles,
  refused: (kind: "write" | "writeNew", path: string) => boolean,
): Files {
  const check = (kind: "write" | "writeNew", path: string) => {
    if (refused(kind, path))
      throw new Error(`EPERM: operation not permitted, ${kind} '${path}'`);
  };
  return {
    iri: memory.iri,
    read: (path) => memory.read(path),
    write: async (path, bytes) => {
      check("write", path);
      return memory.write(path, bytes);
    },
    writeNew: async (path, bytes) => {
      check("writeNew", path);
      return memory.writeNew(path, bytes);
    },
    replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
    remove: (paths) => memory.remove(paths),
    list: (folder) => memory.list(folder),
  };
}

/** The files, with `landing` run once where `at` says, before that call returns: where another opening's write lands. */
function landingAt(
  memory: MemoryFiles,
  at: "the first listing" | "the index's read",
  landing: () => Promise<unknown>,
): Files {
  let pending: (() => Promise<unknown>) | undefined = landing;
  const land = async () => {
    const run = pending;
    pending = undefined;
    await run?.();
  };
  return {
    iri: memory.iri,
    read: async (path) => {
      const bytes = await memory.read(path);
      if (at === "the index's read" && path.startsWith(`${SEALED_INDEX}/`))
        await land();
      return bytes;
    },
    write: (path, bytes) => memory.write(path, bytes),
    writeNew: (path, bytes) => memory.writeNew(path, bytes),
    replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
    remove: (paths) => memory.remove(paths),
    list: async (folder) => {
      if (at === "the first listing") await land();
      return memory.list(folder);
    },
  };
}

/** The files, but the sealed index, though listed, reads as no file while `times` is above none. */
function goneAtFirst(memory: MemoryFiles, gone: { times: number }): Files {
  return {
    iri: memory.iri,
    read: async (path) => {
      // A turn for timers, so that looks without end meet the test's time limit.
      await new Promise((resolve) => setImmediate(resolve));
      return path.startsWith(`${SEALED_INDEX}/`) && gone.times-- > 0
        ? undefined
        : memory.read(path);
    },
    write: (path, bytes) => memory.write(path, bytes),
    writeNew: (path, bytes) => memory.writeNew(path, bytes),
    remove: (paths) => memory.remove(paths),
    list: (folder) => memory.list(folder),
  };
}

/** A browser's files over the map: as much of IndexedDB as they use, each answer in a turn of its own. */
async function databaseOver(held: Map<string, unknown>) {
  type Handler = ((event: object) => void) | undefined;
  const transaction = () => {
    const on: { oncomplete?: Handler } = {};
    let waiting = 0;
    const asked = (answer: () => unknown) => {
      const request: Record<string, unknown> = {};
      waiting += 1;
      setImmediate(() => {
        try {
          request.result = answer();
          (request.onsuccess as Handler)?.({});
        } catch (error) {
          request.error = error;
          (request.onerror as Handler)?.({
            preventDefault: () => undefined,
            stopPropagation: () => undefined,
          });
        }
        waiting -= 1;
        if (waiting === 0) setImmediate(() => on.oncomplete?.({}));
      });
      return request;
    };
    const store = {
      get: (path: string) => asked(() => held.get(path)),
      getKey: (path: string) =>
        asked(() => (held.has(path) ? path : undefined)),
      put: (value: unknown, path: string) => asked(() => held.set(path, value)),
      delete: (path: string) => asked(() => held.delete(path)),
      add: (value: unknown, path: string) =>
        asked(() => {
          if (held.has(path))
            throw Object.assign(new Error(), { name: "ConstraintError" });
          held.set(path, value);
        }),
      getAllKeys: (prefix = "") =>
        asked(() => [...held.keys()].filter((path) => path.startsWith(prefix))),
    };
    return Object.assign(on, { objectStore: () => store });
  };
  const opening: { onsuccess?: Handler; result: object } = {
    result: { transaction },
  };
  const browser = globalThis as unknown as Record<string, unknown>;
  browser.IDBKeyRange = { bound: (from: string) => from };
  browser.indexedDB = {
    open: () => {
      setImmediate(() => opening.onsuccess?.({}));
      return opening;
    },
  };
  try {
    return await IndexedDbFiles.open("pod", "urn:test:pod/");
  } finally {
    delete browser.indexedDB;
  }
}

async function outcomeOf(doing: Promise<unknown>): Promise<string> {
  try {
    await doing;
    return "done";
  } catch (error) {
    if (error instanceof Unopened) return error.outcome;
    if (error instanceof Refusal) return `refused: ${error.message}`;
    throw error;
  }
}

/** Everything in the folder: each file's bytes, and each folder there is, an empty one too. */
async function heldIn(at: string): Promise<string[]> {
  const entries = await readdir(at, { recursive: true, withFileTypes: true });
  const held = entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return `${path} ${entry.isFile() ? await readFile(path, "hex") : "folder"}`;
  });
  return (await Promise.all(held)).sort();
}

/** A pod whose view was written twice again, with where the first of the two was stored and what was there, which the second removed. */
async function rewrittenPod() {
  const files = new MemoryFiles("urn:test:pod/");
  const { pod, key } = await madePod(files);
  await pod.write(VIEW, encoded("<#metformin> <#status> <#on-hold> .\n"));
  const before = new Map<string, Uint8Array>();
  for (const path of await keyed(files, key))
    before.set(path, (await files.read(path)) ?? new Uint8Array());
  await pod.write(VIEW, encoded(STOPPED));
  const now = await keyed(files, key);
  const [earlier] = [...before].filter(([path]) => !now.includes(path));
  const [later] = now.filter((path) => !before.has(path));
  assert.ok(earlier !== undefined && later !== undefined);
  return { files, pod, earlier, later };
}

/** A child process that opens the pod in the folder and writes a file of its own, again and again: what it wrote, and what failed other than a write refused for another opening's. */
const WRITER = `
  const [encryption, folders, at, me, rounds] = process.argv.slice(1);
  const { EncryptedFiles, HEADER, openHeader, SealedIndex } = await import(encryption);
  const { FolderFiles } = await import(folders);
  const derive = async (secret, salt) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...secret, ...salt])));
  const files = new FolderFiles(at, undefined, { refuseLinks: true });
  const done = [];
  const failed = [];
  for (let n = 0; n < Number(rounds); n++) {
    const path = "notes/" + me + "-" + n + ".ttl";
    let pod;
    try {
      const key = await openHeader(await files.read(HEADER), ${JSON.stringify(SECRET)}, derive);
      const index = await SealedIndex.open(files, key);
      pod = new EncryptedFiles(files, index.key, { index });
    } catch (error) {
      failed.push("open: " + error.message);
      continue;
    }
    try {
      await pod.write(path, new TextEncoder().encode("<#" + me + "> <#n> " + n + " ."));
      done.push(path);
    } catch (error) {
      if (!/open it again/.test(error.message)) failed.push("write: " + error.message);
    }
  }
  console.log(JSON.stringify({ done, failed }));
`;

let folders: string;

before(async () => {
  folders = await mkdtemp(join(tmpdir(), "sealed-index-"));
});

after(async () => {
  await rm(folders, { recursive: true, force: true });
});

/**
 * A pod stores each sealed file under a name keyed by its pod's data key, so its folder shows no path, kind or
 * hash of what it holds; a sealed index names each file with its keyed name and the tag it was sealed with, so a file
 * deleted, restored from an older copy, or swapped with another refuses with `changed outside the runtime`.
 */
describe("Keeping a pod's sealed files under keyed names · SealedIndex.open(), EncryptedFiles", () => {
  describe("when a pod names what its files hold", () => {
    it("gives each file a name of its sealing, another once the path is written again, and the same as the pod is opened again", async () => {
      const { files, pod } = await madePod();
      const medicines = "clinical/medications/9f/9f2c4e1a7b3d5f60.ttl";
      const named = await pod.identities?.([medicines, VIEW, "none.ttl"]);
      assert.deepEqual(
        [...(named?.keys() ?? [])].sort(),
        [medicines, VIEW].sort(),
      );
      const again = await reopened(files);
      assert.deepEqual(await again.identities?.([medicines, VIEW]), named);
      await again.write(VIEW, encoded(STOPPED));
      const written = await again.identities?.([medicines, VIEW]);
      assert.equal(written?.get(medicines), named?.get(medicines));
      assert.notEqual(written?.get(VIEW), named?.get(VIEW));
    });
  });

  describe("when a pod's files are written", () => {
    it("stores each sealed file under a name that holds no part of its path and no hash of its bytes, and reads it back", async () => {
      const { files, key, pod } = await madePod();
      const stored = await files.list("");
      const told = FILES.flatMap(([path, body]) => [
        ...path.split(/[/.]/),
        createHash("sha256").update(body).digest("hex"),
      ]).filter((part) => part.length > 2 && part !== "ttl");
      for (const name of await keyed(files, key))
        for (const part of told)
          assert.ok(!name.includes(part), `${name} holds ${part}`);
      assert.deepEqual(
        stored.filter(
          (path) => !/^sealed\/[0-9a-f]{2}\/[0-9a-f]{62}$/.test(path),
        ),
        ["README.md", `${SEALED_INDEX}/1`, HEADER],
      );
      assert.deepEqual(await readAs(pod), WRITTEN);
    });

    it("stores the mark of its last commit under a keyed name as it stores each sealed file, and a different name in each pod", async () => {
      const { files, key } = await madePod();
      const other = await madePod();
      const mark = await markName(key);
      assert.match(mark, /^sealed\/[0-9a-f]{2}\/[0-9a-f]{62}$/);
      assert.ok((await files.list("")).includes(mark), mark);
      assert.ok(!(await files.list("")).includes("sealed/tip"));
      assert.notEqual(mark, await markName(other.key));
      assert.ok(!(await files.list("")).includes(await markName(other.key)));
    });

    it("writes the index once for a `writeAll` of 10 files and once for one of 10,000", async () => {
      const writes: number[] = [];
      for (const count of [10, 10_000]) {
        const files = new StoppingFiles();
        const made = await newHeader(SECRET, derive);
        await madeNewPod(files.memory, made);
        const index = await SealedIndex.open(files, made.key);
        await new EncryptedFiles(files, made.key, { index }).writeAll(
          Array.from(
            { length: count },
            (_, n) =>
              [`records/${n}.ttl`, encoded(`<#r${n}> a <#R> .`)] as const,
          ),
        );
        writes.push(files.indexWrites());
      }
      assert.deepEqual(writes, [1, 1]);
    });

    it("ignores a file the index does not name, and leaves it, under `sealed/` or outside it, at the next write", async () => {
      const at = join(folders, "unnamed");
      const files = new FolderFiles(at, undefined, { refuseLinks: true });
      const { key } = await madePod(files);
      await files.write("sealed/zz/added", encoded("from outside"));
      await files.write("notes/kept.txt", encoded("from outside"));
      await files.write(".DS_Store", encoded("from outside"));
      const again = await reopened(files);
      assert.deepEqual(await readAs(again), WRITTEN);
      await again.write(VIEW, encoded(STOPPED));
      assert.equal(text(await again.read(VIEW)), STOPPED);
      const now = await files.list("");
      assert.ok(now.includes("sealed/zz/added"), "the added sealed file");
      assert.ok(now.includes("notes/kept.txt"), "the added plain file");
      assert.ok(now.includes(".DS_Store"), "the added file at the top");
      assert.equal(
        (await keyed(files, key)).length,
        3,
        "the pack the record is in still, the view's, and the added one",
      );
    });
  });

  describe("given a path the pod's own files are stored at", () => {
    it("refuses a write of a path under `sealed/`, and writes nothing", async () => {
      const { files, pod } = await madePod();
      const held = await files.list("");
      for (const path of ["sealed", "sealed/index", "sealed/ab/cd"])
        await assert.rejects(
          pod.write(path, encoded("<#a> <#b> <#c> .")),
          (error) => error instanceof Refusal && error.message.includes(path),
          path,
        );
      assert.deepEqual(await files.list(""), held);
    });
  });

  describe("when a new pod is made", () => {
    it("writes its empty sealed index and then its mark before its header, so a header with no index beside it refuses with `changed outside the runtime`", async () => {
      const files = new StoppingFiles();
      const made = await newHeader(SECRET, derive);
      assert.ok(await madeNewPod(files, made));
      assert.deepEqual(
        files.changes.filter((change) => !change.includes("/probe-")),
        [
          `writeNew ${SEALED_INDEX}/0`,
          `writeNew ${await markName(made.key)}`,
          `writeNew ${HEADER}`,
        ],
      );
      assert.deepEqual(await readAs(await reopened(files)), []);
      const bare = new MemoryFiles("urn:test:pod/");
      await bare.write(HEADER, made.bytes);
      assert.equal(
        await outcomeOf(reopened(bare)),
        "changed outside the runtime",
      );
      assert.deepEqual(await bare.list(""), [HEADER]);
    });

    it("keeps the pod when a host says the header was there already and it is the one just written, as a lost reply makes it say", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      const files: Files = {
        ...refusing(memory, () => false),
        writeNew: async (path, bytes) =>
          (await memory.writeNew(path, bytes)) && path !== HEADER,
      };
      assert.ok(await madeNewPod(files, await newHeader(SECRET, derive)));
      assert.deepEqual(await readAs(await reopened(memory)), []);
    });
  });

  describe("given a folder that cannot hold a pod", () => {
    it("refuses a new pod with a `Refusal`, leaving the folder as it was", async () => {
      const cases: [
        string,
        (kind: "write" | "writeNew", path: string) => boolean,
      ][] = [
        [
          "no hard links, as FAT and exFAT have none",
          (kind) => kind === "writeNew",
        ],
        ["no file under sealed/", (_kind, path) => path.startsWith("sealed/")],
      ];
      const plain = (error: unknown) =>
        error instanceof Refusal &&
        !(error instanceof Unopened) &&
        /file system/.test(error.message);
      for (const [what, refused] of cases) {
        const fresh = new MemoryFiles("urn:test:pod/");
        await assert.rejects(
          madeNewPod(refusing(fresh, refused), await newHeader(SECRET, derive)),
          plain,
          what,
        );
        assert.deepEqual(await fresh.list(""), [], what);
      }
      const taken = new MemoryFiles("urn:test:pod/");
      await taken.write("sealed", encoded("a file where the folder goes"));
      await assert.rejects(
        madeNewPod(taken, await newHeader(SECRET, derive)),
        /holds a file at sealed/,
      );
      assert.deepEqual(await taken.list(""), ["sealed"]);
    });
  });

  describe("when a pod was changed outside the runtime", () => {
    it("refuses with `changed outside the runtime`: at open, a named file or the index gone or cut short; on read, an older copy at a file's name; on write, an older index", async () => {
      const cases: [
        string,
        (pod: Awaited<ReturnType<typeof rewrittenPod>>) => Promise<unknown>,
      ][] = [
        [
          "a named file deleted",
          async ({ files, later }) => {
            await files.remove([later]);
            return reopened(files);
          },
        ],
        [
          "the index deleted",
          async ({ files }) => {
            await files.remove(await files.list(SEALED_INDEX));
            return reopened(files);
          },
        ],
        [
          "the index cut short",
          async ({ files }) => {
            const [path] = (await files.list(SEALED_INDEX)).sort();
            const index = (await files.read(path ?? "")) ?? new Uint8Array();
            await files.write(path ?? "", index.subarray(0, 40));
            return reopened(files);
          },
        ],
        [
          "the view's older copy put at its keyed name",
          async ({ files, pod, earlier, later }) => {
            await files.write(later, earlier[1]);
            return pod.read(VIEW);
          },
        ],
        [
          "an older index put back while the pod is open",
          async ({ files, pod }) => {
            const [path, older] = await storedIndex(files);
            await pod.write("views/allergies.ttl", encoded("<#a> <#b> <#c> ."));
            await files.remove(await files.list(SEALED_INDEX));
            await files.write(path, older);
            return pod.write(
              "views/allergies.ttl",
              encoded("<#d> <#e> <#f> ."),
            );
          },
        ],
        [
          "an older index put at the newer one's name while the pod is open",
          async ({ files, pod }) => {
            const [, older] = await storedIndex(files);
            await pod.write("views/allergies.ttl", encoded("<#a> <#b> <#c> ."));
            const [path] = await storedIndex(files);
            await files.write(path, older);
            return pod.write(
              "views/allergies.ttl",
              encoded("<#d> <#e> <#f> ."),
            );
          },
        ],
      ];
      const outcomes: string[] = [];
      for (const [, tamper] of cases)
        outcomes.push(await outcomeOf(tamper(await rewrittenPod())));
      assert.deepEqual(
        outcomes,
        cases.map(() => "changed outside the runtime"),
        cases.map(([name]) => name).join("; "),
      );
    });

    it("reads the latest copy of a file whose older copy was put back at its earlier name, and leaves that copy at the next write", async () => {
      const { files, earlier } = await rewrittenPod();
      await files.write(earlier[0], earlier[1]);
      const again = await reopened(files);
      assert.equal(text(await again.read(VIEW)), STOPPED);
      await again.write("views/allergies.ttl", encoded("<#a> <#b> <#c> ."));
      assert.ok((await files.list("")).includes(earlier[0]));
      assert.equal(text(await (await reopened(files)).read(VIEW)), STOPPED);
    });
  });

  describe("when an older index and mark were put back", () => {
    /** The pod's index files and its mark, as a backup of its small files keeps them. */
    const small = async (files: Files, key: PodKey) => {
      const mark = await markName(key);
      return Promise.all(
        [...(await files.list(SEALED_INDEX)), mark].map(
          async (path) =>
            [path, (await files.read(path)) ?? new Uint8Array()] as const,
        ),
      );
    };
    const putBack = async (
      files: MemoryFiles,
      saved: Awaited<ReturnType<typeof small>>,
    ) => {
      await files.remove(await files.list(SEALED_INDEX));
      for (const [path, bytes] of saved) await files.write(path, bytes);
    };

    it("opens the pod as it was then, and keeps, through two sessions' writes, every file the newer index names, so that putting that one back opens the pod with everything in it", async () => {
      for (const closed of [true, false]) {
        const files = new MemoryFiles("urn:test:pod/");
        const { pod, key } = await longPod(files, 20);
        // A pack of its own, which the newer index names still and the older day's next write replaces.
        await pod.write(VIEW, encoded(STOPPED));
        if (closed) await pod.settle();
        const older = await small(files, key);
        const day = await reopened(files);
        await day.write(...note(0));
        await day.write(...note(1));
        if (closed) await day.settle();
        const newer = await small(files, key);
        const whole = await readAs(await reopened(files));

        await putBack(files, older);
        for (const n of [2, 3]) {
          const old = await reopened(files);
          assert.ok(!(await old.list("notes")).includes(note(0)[0]));
          await old.write(VIEW, encoded(`<#again> <#n> ${n} .`));
          await old.write(...note(n));
          await old.settle();
        }
        const went = await reopened(files);
        assert.deepEqual(await went.list("notes"), [note(2)[0], note(3)[0]]);
        assert.equal(text(await went.read(VIEW)), "<#again> <#n> 3 .");

        await putBack(files, newer);
        assert.deepEqual(await readAs(await reopened(files)), whole);
      }
    });

    it("keeps every file of the newer day, new or written again, and its index files, when that day is copied over the older one written on since, whose later index files stay", async () => {
      let older = 0;
      for (const closed of [true, false])
        for (const settles of [true, false])
          for (const edits of [1, 2, 3, 4])
            for (const rewrites of [true, false]) {
              const files = new MemoryFiles("urn:test:pod/");
              const { pod, key } = await longPod(files, 20);
              await pod.write(VIEW, encoded(STOPPED));
              await pod.settle();
              const before = await small(files, key);
              const day = await reopened(files);
              await day.write(...note(0));
              await day.write("records/3.ttl", encoded("edited"));
              if (closed) await day.settle();
              const newer = await small(files, key);
              const whole = await readAs(await reopened(files));

              await putBack(files, before);
              const old = await reopened(files);
              for (let n = 1; n <= edits; n++)
                if (rewrites) await old.write(VIEW, encoded(`old ${n}`));
                else await old.write(...note(n));
              if (settles) await old.settle();

              for (const [path, bytes] of newer) await files.write(path, bytes);
              const where = JSON.stringify({
                closed,
                settles,
                edits,
                rewrites,
              });
              for (const n of [7, 8]) {
                const over = await reopened(files);
                if (!(await over.list("notes")).includes(note(0)[0])) {
                  older += 1;
                  for (const [path, bytes] of newer.slice(0, -1))
                    assert.ok(
                      sameBytes(await files.read(path), bytes),
                      `${where}: ${path}`,
                    );
                }
                await over.write(...note(n));
                await over.write(VIEW, encoded(`over ${n}`));
                await over.settle();
              }
              await putBack(files, newer);
              assert.deepEqual(
                await readAs(await reopened(files)),
                whole,
                where,
              );
            }
      assert.ok(older > 0, "the older day opened at least once");
    });

    it("keeps the files of a commit that stopped once its index was stored, when the index files of the day before it are put back in place of all there were", async () => {
      const commit = (pod: EncryptedFiles) =>
        pod.writeAll([note(0), [VIEW, encoded("<#newer> <#b> <#c> .")]]);
      let after = 0;
      for (let stop = 1; stop <= 9; stop++) {
        const files = new StoppingFiles();
        const { pod, key } = await longPod(files, 20);
        await pod.write(VIEW, encoded(STOPPED));
        const before = await small(files, key);
        files.stopAt = files.changes.length + stop;
        await commit(pod).catch(() => undefined);
        files.restart();
        const newer = await small(files, key);
        const whole = await readAs(await reopened(files));
        if (whole.every(([path]) => path !== note(0)[0])) continue;
        // The replaced view's pack may be gone by then: the day before does not open.
        await putBack(files.memory, before);
        const old = await reopened(files).catch(() => undefined);
        if (old === undefined) continue;
        after += newer.some(([path]) => path.includes("/next-")) ? 1 : 0;
        await old.write(...note(1));
        await old.write(...note(2));
        await old.settle();
        // Copied over, they bring the stopped commit's note of what it wrote, which is no stopped write's of this day.
        for (const [path, bytes] of newer) await files.write(path, bytes);
        await (await reopened(files)).write(...note(3));
        await putBack(files.memory, newer);
        assert.deepEqual(
          await readAs(await reopened(files)),
          whole,
          `stopped at ${stop}`,
        );
      }
      assert.ok(after > 0, "the day before opened at least once");
    });

    it("removes still, while it keeps those, the copies its own session wrote and wrote again", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 20);
      await pod.settle();
      const older = await small(files, key);
      await pod.write(...note(0));
      await putBack(files, older);
      const old = await reopened(files);
      await old.write(VIEW, encoded("first"));
      const before = (await keyed(files, key)).length;
      for (let n = 0; n < 5; n++) await old.write(VIEW, encoded(`again ${n}`));
      assert.equal((await keyed(files, key)).length, before);
    });
  });

  describe("when two openings write one pod", () => {
    it("refuses the later writer's write, saying to open the pod again, and its read of a file the other wrote again, and leaves the pod as the first wrote it", async () => {
      const { files } = await madePod();
      const [one, other] = [await reopened(files), await reopened(files)];
      await one.write(VIEW, encoded(STOPPED));
      assert.notEqual(
        text(await other.read(VIEW)),
        STOPPED,
        "the copy it opened, while its pack is kept for the record in it",
      );
      await assert.rejects(
        other.write("views/allergies.ttl", encoded("<#a> <#b> <#c> .")),
        AGAIN,
        "write",
      );
      const rest = (await one.list("")).filter((path) => path !== VIEW);
      await one.writeAll(rest.map((path) => [path, encoded("<#x> a <#Y> .")]));
      await assert.rejects(other.read(VIEW), AGAIN, "read");
      assert.equal(text(await (await reopened(files)).read(VIEW)), STOPPED);
      assert.ok(
        !(await (await reopened(files)).list("")).includes(
          "views/allergies.ttl",
        ),
      );
    });

    it("writes one of two writes whose looks at the stored index meet, as two processes' do, and refuses the other", async () => {
      const files = new Interleaving();
      await madePod(files);
      const [one, other] = [await reopened(files), await reopened(files)];
      const outcomes = await Promise.all([
        outcomeOf(one.write("views/one.ttl", encoded("<#one> <#b> <#c> ."))),
        outcomeOf(
          other.write("views/other.ttl", encoded("<#other> <#b> <#c> .")),
        ),
      ]);
      assert.deepEqual(
        outcomes.map((outcome) => outcome.replace(AGAIN, "again")).sort(),
        ["done", "refused: the pod was again"],
      );
      const written = outcomes[0] === "done" ? "one" : "other";
      const fresh = await reopened(files);
      assert.deepEqual(
        (await fresh.list("views")).filter((path) => path !== VIEW),
        [`views/${written}.ttl`],
      );
      assert.equal(
        text(await fresh.read(`views/${written}.ttl`)),
        `<#${written}> <#b> <#c> .`,
      );
    });

    it("opens a pod that another opening writes while it opens, and leaves the other's write in it", async () => {
      const outcomes: string[] = [];
      for (const at of ["the first listing", "the index's read"] as const) {
        const memory = new MemoryFiles("urn:test:pod/");
        await madePod(memory);
        const writer = await reopened(memory);
        await writer.write(VIEW, encoded("<#metformin> <#status> <#one> .\n"));
        const files = landingAt(memory, at, () =>
          writer.write(VIEW, encoded(STOPPED)),
        );
        outcomes.push(await outcomeOf(reopened(files)));
        assert.equal(
          text(await (await reopened(memory)).read(VIEW)),
          STOPPED,
          at,
        );
      }
      assert.deepEqual(outcomes, ["done", "done"]);
    });

    it("looks again for a sealed index that is listed and reads as no file, and refuses the pod, and a write, when it does each time", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      await madePod(memory);
      const gone = { times: 1 };
      const files = goneAtFirst(memory, gone);
      const pod = await reopened(files);
      gone.times = 1;
      await pod.write(VIEW, encoded(STOPPED));
      const held = await memory.identities(await memory.list(""));
      gone.times = Infinity;
      const unread =
        /^refused: the pod's sealed index is there and cannot.*Open the pod again/;
      assert.match(await outcomeOf(reopened(files)), unread);
      assert.match(await outcomeOf(pod.write("a.ttl", encoded("a"))), unread);
      assert.deepEqual(await memory.identities(await memory.list("")), held);
      assert.equal(text(await (await reopened(memory)).read(VIEW)), STOPPED);
    });

    it("refuses a new pod where a link or a file is at `sealed/index`, or something that is no file is at its header's in a browser's database, changing nothing", async () => {
      const at = join(folders, "no-index");
      const index = join(at, SEALED_INDEX);
      await mkdir(dirname(index), { recursive: true });
      const making = async (files: Files) =>
        madeNewPod(files, await newHeader(SECRET, derive));
      const inFolder = () =>
        new FolderFiles(at, undefined, { refuseLinks: true });
      await symlink(join(at, "nowhere"), index, "junction");
      const behindLink = await heldIn(at);
      await assert.rejects(making(inFolder()), {
        code: "unreadable-path",
        message: /^sealed\/index is, or lies behind, a link/,
      });
      assert.deepEqual(await heldIn(at), behindLink, "behind a link");
      await rm(index);
      await writeFile(index, "");
      const behindFile = await heldIn(at);
      assert.match(
        await outcomeOf(making(inFolder())),
        /^refused: a file is at sealed\/index, where the pod keeps a folder/,
      );
      assert.deepEqual(await heldIn(at), behindFile, "behind a file");
      for (const value of ["no file's bytes", undefined]) {
        const held = new Map<string, unknown>();
        const files = await databaseOver(held);
        held.set(HEADER, value);
        await assert.rejects(making(files), {
          code: "unreadable-path",
          message: /^something that is no file/,
        });
        assert.deepEqual([...held], [[HEADER, value]]);
      }
    });

    it("is never refused for being overtaken, at six looks at its index in a row", async () => {
      let overtaken = 0;
      const memory = new MemoryFiles("urn:test:pod/");
      const { pod } = await madePod(memory);
      const written: Files = {
        ...inPlace(memory),
        writeNew: (path, bytes) => memory.writeNew(path, bytes),
        read: async (path) => {
          if (path.startsWith(`${SEALED_INDEX}/`) && overtaken < 6) {
            overtaken += 1;
            await pod.write(VIEW, encoded(`${STOPPED}# ${overtaken}\n`));
          }
          return memory.read(path);
        },
      };
      const opened = await reopened(written);
      assert.equal(overtaken, 6);
      assert.equal(text(await opened.read(VIEW)), `${STOPPED}# 6\n`);
    });

    it("refuses a write, and a new pod, changing nothing, where a folder is at the next index's path or the header's", async () => {
      const at = join(folders, "no-next-index");
      const files = new FolderFiles(at, undefined, { refuseLinks: true });
      const { pod } = await madePod(files);
      const [latest] = await storedIndex(files);
      const next = `${SEALED_INDEX}/${Number(latest.split("/").pop()) + 1}`;
      await mkdir(join(at, next));
      const whole = await heldIn(at);
      const outcome = await outcomeOf(
        pod.writeAll([
          [VIEW, encoded(STOPPED)],
          ["README.md", encoded("Another.\n")],
        ]),
      );
      assert.ok(outcome.startsWith(`refused: a folder is at ${next}`), outcome);
      assert.deepEqual(await heldIn(at), whole);
      await rm(join(at, next), { recursive: true });
      await pod.write(VIEW, encoded(STOPPED));
      assert.equal(text(await (await reopened(files)).read(VIEW)), STOPPED);

      const fresh = join(folders, "no-header");
      await mkdir(join(fresh, HEADER), { recursive: true });
      const made = madeNewPod(
        new FolderFiles(fresh),
        await newHeader(SECRET, derive),
      );
      assert.match(await outcomeOf(made), /^refused: a folder is at settings/);
      assert.deepEqual(await heldIn(fresh), [
        `${join(fresh, dirname(HEADER))} folder`,
        `${join(fresh, HEADER)} folder`,
      ]);
    });

    it("tells a writer its write was written, though another opening wrote the next index before it looked, when that index names every file the writer wrote; refuses it when it does not", async () => {
      const told = async (
        another: (pod: EncryptedFiles) => Promise<unknown>,
      ) => {
        const memory = new MemoryFiles("urn:test:pod/");
        await madePod(memory);
        let wrote = false;
        let landed = false;
        const files: Files = {
          iri: memory.iri,
          read: (path) => memory.read(path),
          readRange: (path, start, length) =>
            memory.readRange(path, start, length),
          write: (path, bytes) => memory.write(path, bytes),
          writeNew: async (path, bytes) => {
            const done = await memory.writeNew(path, bytes);
            if (path.startsWith(`${SEALED_INDEX}/`)) wrote = true;
            return done;
          },
          replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
          remove: (paths) => memory.remove(paths),
          list: async (folder) => {
            if (wrote && !landed && folder === SEALED_INDEX) {
              landed = true;
              await another(await reopened(memory));
            }
            return memory.list(folder);
          },
        };
        const writer = await reopened(files);
        const outcome = await outcomeOf(
          writer.writeAll([
            ["views/a.ttl", encoded("<#a> <#b> <#c> .\n")],
            ["views/c.ttl", encoded("<#c> <#b> <#a> .\n")],
          ]),
        );
        return { memory, writer, outcome };
      };
      const elsewhere = await told((other) =>
        other.write("views/b.ttl", encoded("<#b> <#c> <#d> .\n")),
      );
      assert.equal(elsewhere.outcome, "done");
      const fresh = await reopened(elsewhere.memory);
      for (const path of ["views/a.ttl", "views/b.ttl", "views/c.ttl"])
        assert.ok((await fresh.list("views")).includes(path), path);
      assert.equal(
        text(await elsewhere.writer.read("views/a.ttl")),
        "<#a> <#b> <#c> .\n",
        "the writer reads what it was told it wrote",
      );
      const rewritten = await told((other) =>
        other.write("views/a.ttl", encoded("<#a> <#b> <#c> .\n")),
      );
      assert.match(rewritten.outcome, AGAIN);
    });

    it("keeps a refused commit's pack when the index the pod then has names a file in it: the commit landed, was reported as another's, and one of its paths was written again", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      await madePod(memory);
      let landed = false;
      const files: Files = {
        ...inPlace(memory),
        readRange: (path, start, length) =>
          memory.readRange(path, start, length),
        writeNew: async (path, bytes) => {
          const done = await memory.writeNew(path, bytes);
          if (landed || !path.startsWith(`${SEALED_INDEX}/`)) return done;
          landed = true;
          await (await reopened(memory)).write(...note(0));
          return false;
        },
      };
      const writer = await reopened(files);
      assert.match(await outcomeOf(writer.writeAll([note(0), note(1)])), AGAIN);
      const fresh = await reopened(memory);
      assert.equal(text(await fresh.read(note(1)[0])), text(note(1)[1]));
    });

    it("refuses a write, as written by another opening since, when that opening removed the write's file and its folder as what a stopped write left, between the file's flush and its folder's", async () => {
      let shared = 0;
      for (let attempt = 0; attempt < 20; attempt++) {
        const at = join(folders, `swept-folder-${attempt}`);
        await madePod(new FolderFiles(at));
        let meanwhile: (() => Promise<void>) | undefined;
        let removed: boolean | undefined;
        const mine = new FolderFiles(at, undefined, {
          platform: "linux",
          fs: {
            openFolder: async (folder) => {
              // The index files' folder is flushed first, for the note of what the write is about to store.
              const run = folder.endsWith("index") ? undefined : meanwhile;
              if (run !== undefined) meanwhile = undefined;
              await run?.();
              removed ??=
                run === undefined
                  ? undefined
                  : await stat(folder).then(
                      () => false,
                      () => true,
                    );
              const handle = await open(folder, "r");
              // Windows flushes no folder, and what is tested is a folder that is gone.
              if (process.platform === "win32")
                handle.sync = () => Promise.resolve();
              return handle;
            },
          },
        });
        const writer = await reopened(mine);
        meanwhile = async () => {
          const other = await reopened(new FolderFiles(at));
          await other.write("notes/b.ttl", encoded("<#b> <#n> 1 ."));
        };
        const outcome = await outcomeOf(
          writer.write("notes/a.ttl", encoded("<#a> <#n> 1 .")),
        );
        if (removed !== true) {
          // Another sealed file of the pod is in the written file's folder, which the removal then leaves: no window.
          shared += 1;
          continue;
        }
        assert.match(outcome, AGAIN);
        const fresh = await reopened(new FolderFiles(at));
        assert.equal(text(await fresh.read("notes/b.ttl")), "<#b> <#n> 1 .");
        assert.ok(!(await fresh.list("notes")).includes("notes/a.ttl"));
        return;
      }
      assert.fail(
        `the written file's folder was shared in ${shared} of 20 pods`,
      );
    });

    it("ends, when two processes write one pod again and again, with a pod that opens and holds every write either was told was written", async () => {
      const at = join(folders, "two-processes");
      await madePod(new FolderFiles(at, undefined, { refuseLinks: true }));
      const writing = (me: string) =>
        promisify(execFile)(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            WRITER,
            new URL("../src/encryption.js", import.meta.url).href,
            new URL("../src/node/folder-files.js", import.meta.url).href,
            at,
            me,
            "20",
          ],
          { timeout: 120_000 },
        ).then(
          ({ stdout }) =>
            JSON.parse(stdout) as { done: string[]; failed: string[] },
        );
      const ran = await Promise.all([writing("a"), writing("b")]);
      assert.deepEqual(
        ran.flatMap(({ failed }) => failed),
        [],
      );
      const done = ran.flatMap(({ done }) => done);
      assert.ok(done.length > 0);
      const pod = await reopened(
        new FolderFiles(at, undefined, { refuseLinks: true }),
      );
      const held = await pod.list("notes");
      for (const path of done) {
        assert.ok(held.includes(path), path);
        const [, me, n] = /^notes\/(\w)-(\d+)\.ttl$/.exec(path) ?? [];
        assert.equal(text(await pod.read(path)), `<#${me}> <#n> ${n} .`);
      }
    });
  });

  describe("when a write stops part way", () => {
    it("leaves a pod that opens and reads as it was before the write or after it, wherever it stopped", async () => {
      const probe = new StoppingFiles();
      const { pod: whole } = await madePod(probe);
      const before = probe.changes.length;
      await whole.writeAll([
        [VIEW, encoded(STOPPED)],
        ["views/allergies.ttl", encoded("<#a> <#b> <#c> .\n")],
      ]);
      const steps = probe.changes.length - before;
      assert.ok(steps >= 4, probe.changes.slice(before).join("\n"));
      const reads: string[] = [];
      for (let stop = 1; stop <= steps; stop++) {
        const files = new StoppingFiles();
        const { pod } = await madePod(files);
        files.stopAt = files.changes.length + stop;
        await pod
          .writeAll([
            [VIEW, encoded(STOPPED)],
            ["views/allergies.ttl", encoded("<#a> <#b> <#c> .\n")],
          ])
          .catch(() => undefined);
        files.restart();
        const again = await reopened(files);
        reads.push(text(await again.read(VIEW)));
      }
      assert.ok(
        reads.every((read) => read === STOPPED || read === FILES[1]?.[1]),
        reads.join(""),
      );
    });
  });
});

/** A new pod in the files, holding `count` records written in one `writeAll`: its index is as long as its files are many. */
async function longPod(files: Files, count: number) {
  const made = await newHeader(SECRET, derive);
  assert.ok(await madeNewPod(files, made));
  const index = await SealedIndex.open(files, made.key);
  const pod = new EncryptedFiles(files, made.key, { index });
  await pod.writeAll(
    Array.from(
      { length: count },
      (_, n) => [`records/${n}.ttl`, encoded(`<#r${n}> a <#R> .`)] as const,
    ),
  );
  return { files, key: made.key, index, pod };
}

const note = (n: number) =>
  [`notes/${n}.ttl`, encoded(`<#n${n}> <#b> <#c> .`)] as const;

/** A document large enough to be stored alone. */
const LARGE = new Uint8Array(4 * 1024 * 1024).fill(7);

const NOTES = (count: number) =>
  Array.from({ length: count }, (_, n) => `notes/${n}.ttl`);

/**
 * A sealed index that is a whole index and the small deltas appended after it: a write names only the files it wrote,
 * so it costs the same in a pod of 200 files and of 2,000; a whole index is written again after 64 deltas and when the
 * session is settled; one commit holds all that a call writes; and a delta cut short, or a write that stopped, leaves
 * every earlier commit.
 */
describe("Appending to a pod's sealed index · SealedIndex, EncryptedFiles", () => {
  describe("when a pod's files are written", () => {
    it("appends a delta of a few hundred bytes and reads back only the delta, in a pod of 200 files as in one of 2,000", async () => {
      const costs: { written: number; read: number }[] = [];
      for (const count of [200, 2000]) {
        const files = new StoppingFiles();
        const { pod } = await longPod(files, count);
        await pod.write(...note(0));
        const [written, read] = [files.indexWritten, files.indexRead];
        await pod.write(...note(1));
        costs.push({
          written: files.indexWritten - written,
          read: files.indexRead - read,
        });
      }
      for (const { written, read } of costs) {
        assert.ok(written > 0 && written < 1024, JSON.stringify(costs));
        assert.ok(read < 1024, JSON.stringify(costs));
      }
      assert.ok(
        Math.abs((costs[0]?.written ?? 0) - (costs[1]?.written ?? 0)) < 64,
        JSON.stringify(costs),
      );
    });

    it("writes the whole index again after 64 deltas, and at `settle`, which leaves one index file that opens with every file", async () => {
      const files = new StoppingFiles();
      const { pod } = await longPod(files, 200);
      let most = 0;
      for (let n = 0; n < 150; n++) {
        await pod.write(...note(n));
        most = Math.max(most, (await files.list(SEALED_INDEX)).length);
      }
      assert.ok(most > 10, `the index files at most: ${most}`);
      assert.ok(most <= 66, `the index files at most: ${most}`);
      await pod.settle();
      assert.equal((await files.list(SEALED_INDEX)).length, 1);
      const again = await reopened(files);
      assert.deepEqual(await again.list("notes"), NOTES(150).sort());
      assert.equal((await again.list("records")).length, 200);
      assert.equal(text(await again.read("notes/149.ttl")), text(note(149)[1]));
    });

    it("opens a pod whose last writes were deltas, with every file written, and writes on from it", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod } = await longPod(files, 200);
      for (let n = 0; n < 5; n++) await pod.write(...note(n));
      const again = await reopened(files);
      assert.deepEqual(await again.list("notes"), NOTES(5));
      await again.write(...note(5));
      assert.deepEqual(await (await reopened(files)).list("notes"), NOTES(6));
    });
  });

  describe("when a call writes several times at once · EncryptedFiles.together()", () => {
    it("commits once for every write it makes, which it reads and lists as written, and another opening sees none of until it returns", async () => {
      const files = new StoppingFiles();
      const { pod, key } = await longPod(files, 200);
      const before = files.indexWrites();
      await pod.together(async () => {
        await pod.write(...note(0));
        await pod.writeAll([note(1), note(2)]);
        await pod.write(...note(0));
        assert.equal(text(await pod.read("notes/2.ttl")), text(note(2)[1]));
        assert.deepEqual(await pod.list("notes"), NOTES(3));
        assert.deepEqual(await (await reopened(files)).list("notes"), []);
      });
      assert.equal(files.indexWrites() - before, 1);
      const fresh = await reopened(files);
      assert.deepEqual(await fresh.list("notes"), NOTES(3));
      assert.equal(text(await fresh.read("notes/0.ttl")), text(note(0)[1]));
      assert.equal(
        (await keyed(files, key)).length,
        2,
        "the records' pack, and one for all the call wrote",
      );
    });

    it("commits nothing, and leaves no stored file, when the call throws `Abandoned`", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod } = await longPod(files, 200);
      const held = await files.identities(await files.list(""));
      await assert.rejects(
        pod.together(async () => {
          await pod.writeAll([note(0), ["records/0.ttl", encoded("other")]]);
          await pod.write("documents/scan", LARGE);
          throw new Abandoned("the call gives up");
        }),
        Abandoned,
      );
      assert.deepEqual(await files.identities(await files.list("")), held);
      assert.deepEqual(await pod.list("notes"), []);
      assert.equal(text(await pod.read("records/0.ttl")), "<#r0> a <#R> .");
    });

    it("commits what was written when the call throws, and throws what it threw", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod } = await longPod(files, 200);
      await assert.rejects(
        pod.together(async () => {
          await pod.write(...note(0));
          throw new Error("the call failed");
        }),
        /the call failed/,
      );
      assert.deepEqual(await (await reopened(files)).list("notes"), NOTES(1));
    });

    it("refuses the call's commit, saying to open the pod again, when another opening wrote since, and leaves the pod as the other wrote it", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 200);
      const other = await reopened(files);
      await other.write(...note(9));
      await assert.rejects(
        pod.together(async () => {
          await pod.write(...note(0));
        }),
        AGAIN,
      );
      const fresh = await reopened(files);
      assert.deepEqual(await fresh.list("notes"), NOTES(10).slice(9));
      assert.equal(
        (await keyed(files, key)).length,
        2,
        "nothing the refused call wrote is left",
      );
    });
  });

  describe("when a write stops part way, or a delta is cut short", () => {
    it("leaves, wherever a call that writes three times stops, a pod holding all of the call or none of it, and every earlier commit", async () => {
      const call = (pod: EncryptedFiles) =>
        pod.together(async () => {
          await pod.write(...note(0));
          await pod.writeAll([note(1), note(2)]);
          await pod.write("documents/scan", LARGE);
          await pod.write("notes/0.ttl", encoded("<#n0> <#b> <#d> ."));
        });
      const probe = new StoppingFiles();
      const { pod: whole } = await longPod(probe, 200);
      const before = probe.changes.length;
      await call(whole);
      const steps = probe.changes.length - before;
      assert.ok(steps >= 4, probe.changes.slice(before).join("\n"));
      const held: string[] = [];
      for (let stop = 1; stop <= steps; stop++) {
        const files = new StoppingFiles();
        const { pod, key } = await longPod(files, 200);
        await pod.write(...note(7));
        files.stopAt = files.changes.length + stop;
        await call(pod).catch(() => undefined);
        files.restart();
        const again = await reopened(files);
        const notes = (await again.list("notes")).filter(
          (path) => path !== note(7)[0],
        );
        assert.ok(
          notes.length === 0 || notes.length === 3,
          `stopped at ${stop}: ${notes.join(" ")}`,
        );
        held.push(notes.length === 0 ? "none" : "all");
        assert.equal((await again.list("records")).length, 200);
        assert.equal(text(await again.read("notes/7.ttl")), text(note(7)[1]));
        await again.write(...note(8));
        const written = await reopened(files);
        assert.ok((await written.list("notes")).includes("notes/8.ttl"));
        const stored = (await keyed(files, key)).length;
        assert.equal(
          stored,
          notes.length > 0 ? 5 : 3,
          `stopped at ${stop}: no file but the pod's`,
        );
      }
      assert.ok(held.includes("none") && held.includes("all"), held.join(" "));
    });

    it("keeps every earlier commit, ignoring the last delta, when it is cut at any byte of it, on files with no `writeNew`, and writes on from there", async () => {
      const fresh = async () => {
        const files = inPlace(new MemoryFiles("urn:test:pod/"));
        const { pod, key } = await longPod(files, 200);
        const next = `${SEALED_INDEX}/next`;
        let told = new Uint8Array();
        const { remove } = files;
        files.remove = async (paths) => {
          for (const path of await files.list(SEALED_INDEX))
            if (path.startsWith(`${next}-`))
              told = new Uint8Array((await files.read(path)) ?? []);
          await remove?.(paths);
        };
        for (let n = 0; n < 3; n++) await pod.write(...note(n));
        const [path, delta] = await storedIndex(files);
        // A stop that cut it short left the note of its write, which came before it, here where earlier builds kept one.
        await files.write(next, told);
        return { files, key, path, delta };
      };
      const { delta } = await fresh();
      const length = delta.length;
      for (const keep of [
        0,
        1,
        11,
        12,
        13,
        Math.floor(length / 2),
        length - 17,
        length - 16,
        length - 1,
      ]) {
        const { files, key, path } = await fresh();
        await files.write(path, delta.subarray(0, keep));
        const again = await reopened(files);
        assert.deepEqual(await again.list("notes"), NOTES(2), `cut at ${keep}`);
        assert.equal(text(await again.read("notes/1.ttl")), text(note(1)[1]));
        assert.equal((await again.list("records")).length, 200);
        await again.write(...note(5));
        await again.settle();
        const written = await reopened(files);
        assert.deepEqual(
          await written.list("notes"),
          ["notes/0.ttl", "notes/1.ttl", "notes/5.ttl"],
          `cut at ${keep}, written on`,
        );
        assert.equal(
          (await keyed(files, key)).length,
          203,
          `cut at ${keep}: the file the cut delta named is removed`,
        );
      }
    });

    it("refuses with `changed outside the runtime`, on files that write an index whole or not at all, a pod whose last delta is cut short or junk, or is gone with the files it named", async () => {
      const outcomes: string[] = [];
      for (const damage of ["cut", "junk", "gone"] as const) {
        const files = new MemoryFiles("urn:test:pod/");
        const { pod, key } = await longPod(files, 200);
        for (let n = 0; n < 2; n++) await pod.write(...note(n));
        const before = new Set(await keyed(files, key));
        await pod.write(...note(2));
        const named = (await keyed(files, key)).filter(
          (path) => !before.has(path),
        );
        assert.equal(named.length, 1, named.join(" "));
        const [path, delta] = await storedIndex(files);
        if (damage === "gone") await files.remove([path, ...named]);
        else
          await files.write(
            path,
            damage === "cut"
              ? delta.subarray(0, delta.length - 1)
              : crypto.getRandomValues(new Uint8Array(delta.length)),
          );
        outcomes.push(await outcomeOf(reopened(files)));
      }
      assert.deepEqual(outcomes, Array(3).fill("changed outside the runtime"));
    });

    it("flushes the files a commit wrote, then its delta, before it removes anything, and the new whole index before the compaction removes the deltas", async () => {
      const events: string[] = [];
      const memory = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(recording(memory, events), 200);
      await pod.write(...note(0));
      const before = new Set(await keyed(memory, key));
      events.length = 0;
      await pod.write(note(0)[0], encoded("<#n0> <#b> <#changed> ."));
      const named = (await keyed(memory, key)).filter(
        (path) => !before.has(path),
      );
      assert.equal(named.length, 1, named.join(" "));
      const removed = events.findIndex((event) => event.startsWith("remove "));
      assert.ok(removed > 0, events.join("\n"));
      const first = (prefix: string) =>
        events.findIndex((event) => event.startsWith(prefix));
      assert.ok(
        first(`flush ${named[0]}`) >= 0 &&
          first(`flush ${named[0]}`) < first("writeNew sealed/index/"),
        events.join("\n"),
      );
      assert.ok(
        events.some((event) =>
          /^writeNew sealed\/index\/\d+ flushed$/.test(event),
        ) && first("writeNew sealed/index/") < removed,
        events.join("\n"),
      );
      events.length = 0;
      await pod.settle();
      const compacted = events.findIndex((event) =>
        event.startsWith("remove "),
      );
      assert.ok(compacted > 0, events.join("\n"));
      assert.ok(
        events
          .slice(0, compacted)
          .some((event) => /^writeNew sealed\/index\/\d+ flushed$/.test(event)),
        events.join("\n"),
      );
    });

    it("opens a pod that stopped between its last delta and the file that marks it, and writes on from it", async () => {
      const files = new StoppingFiles();
      const { pod, key } = await longPod(files, 200);
      await pod.write(...note(0));
      const before = files.changes.length;
      await pod.write(...note(1));
      const steps = files.changes.slice(before);
      const mark = await markName(key);
      const marked = steps.findIndex((change) => change.endsWith(mark));
      assert.ok(marked > 0, steps.join("\n"));
      const again = new StoppingFiles();
      const { pod: second } = await longPod(again, 200);
      await second.write(...note(0));
      again.stopAt = again.changes.length + marked + 1;
      await second.write(...note(1)).catch(() => undefined);
      again.restart();
      const reopenedPod = await reopened(again);
      assert.deepEqual(await reopenedPod.list("notes"), NOTES(2));
      await reopenedPod.write(...note(2));
      assert.deepEqual(await (await reopened(again)).list("notes"), NOTES(3));
    });

    /**
     * A commit flushes its delta, name included, before it writes its mark, so a power cut leaves the mark behind the last
     * delta, never past it: a mark past the last delta the pod holds is a delta taken away, and a pod never rolled back
     * in silence.
     */
    it("opens a pod whose mark is equal to or behind its last delta, and refuses one whose mark names a commit past the last delta it holds", async () => {
      const copied = async (from: Files): Promise<MemoryFiles> => {
        const copy = new MemoryFiles(from.iri);
        for (const path of await from.list(""))
          await copy.write(path, (await from.read(path)) ?? new Uint8Array());
        return copy;
      };
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 200);
      const mark = await markName(key);
      await pod.write(...note(0));
      const one = await copied(files);
      await pod.write(...note(1));
      const two = await copied(files);
      const tipOne = await one.read(mark);
      const tipTwo = await two.read(mark);
      assert.ok(tipOne !== undefined && tipTwo !== undefined);
      assert.notDeepEqual(tipOne, tipTwo);

      assert.deepEqual(await (await reopened(two)).list("notes"), NOTES(2));
      const behind = await copied(two);
      await behind.write(mark, tipOne);
      assert.deepEqual(await (await reopened(behind)).list("notes"), NOTES(2));

      const ahead = await copied(one);
      await ahead.write(mark, tipTwo);
      assert.equal(
        await outcomeOf(reopened(ahead)),
        "changed outside the runtime",
      );
    });

    it("refuses with `changed outside the runtime` a pod whose mark was deleted: alone, as it was made or since, and with the last commit's index, which would open the pod one commit older", async () => {
      const outcomes: string[] = [];
      for (const taken of ["as made", "alone", "with the last delta"]) {
        const files = new MemoryFiles("urn:test:pod/");
        const made = await newHeader(SECRET, derive);
        assert.ok(await madeNewPod(files, made));
        const gone = [await markName(made.key)];
        if (taken !== "as made") {
          const pod = await reopened(files);
          await pod.writeAll([
            ...Array.from({ length: 40 }, (_, n) => note(n)),
            [VIEW, encoded("<#metformin> <#status> <#active> .\n")],
          ]);
          await pod.write(VIEW, encoded(STOPPED));
          if (taken !== "alone") gone.push((await storedIndex(files))[0]);
        }
        await files.remove(gone);
        outcomes.push(await outcomeOf(reopened(files)));
      }
      assert.deepEqual(outcomes, Array(3).fill("changed outside the runtime"));
    });

    it("opens a pod whose mark alone is missing when that is accepted, writing nothing until the opening is done, then the mark alone, and as any pod from then on; refuses it still, writing nothing, when anything else is harmed or the mark is there and wrong", async () => {
      const accepting = { acceptMissingMark: true };
      const opened = async (files: Files, key: PodKey, options = {}) =>
        (await SealedIndex.open(files, key, options)).newestMayBeMissing;
      for (const taken of ["the mark", "the last delta too"]) {
        const files = new MemoryFiles("urn:test:pod/");
        const { pod, key } = await longPod(files, 200);
        for (const n of [0, 1]) await pod.write(...note(n));
        assert.equal(await opened(files, key, accepting), false);
        const mark = await markName(key);
        await files.remove([mark]);
        if (taken !== "the mark")
          await files.remove([(await storedIndex(files))[0]]);
        const before = await files.list("");
        assert.equal(
          await outcomeOf(opened(files, key)),
          "changed outside the runtime",
        );
        assert.deepEqual(await files.list(""), before);
        // An opening that stops before it is done leaves no mark, so the next says it again; two at once both say it.
        const stopped = await SealedIndex.open(files, key, accepting);
        assert.equal(stopped.newestMayBeMissing, true);
        assert.deepEqual(await files.list(""), before);
        const both = [
          await SealedIndex.open(files, key, accepting),
          await SealedIndex.open(files, key, accepting),
        ];
        for (const index of both) {
          assert.equal(index.newestMayBeMissing, true);
          // The file the lost delta named is still there, and no index names it.
          assert.equal(index.newerFilesFound, taken !== "the mark");
          await index.markAccepted();
        }
        assert.deepEqual(await files.list(""), [...before, mark].sort());
        assert.equal(await opened(files, key), false);
        const again = await reopened(files);
        const kept = taken === "the mark" ? 2 : 1;
        assert.deepEqual(await again.list("notes"), NOTES(kept));
        await again.write(...note(kept));
        assert.deepEqual(
          await (await reopened(files)).list("notes"),
          NOTES(kept + 1),
        );
      }
      const harms: [
        string,
        (files: MemoryFiles, mark: string, pack: string) => Promise<unknown>,
      ][] = [
        [
          "a changed pack too",
          async (files, mark, pack) => {
            await files.remove([mark]);
            await files.write(pack, LARGE);
          },
        ],
        ["a missing pack too", (files, ...gone) => files.remove(gone)],
        [
          "a mark that does not open",
          (files, mark) => files.write(mark, LARGE),
        ],
        [
          "a mark ahead",
          async (files) => files.remove([(await storedIndex(files))[0]]),
        ],
      ];
      for (const [harm, harmed] of harms) {
        const { files, key, pack } = await packedPod();
        await (await reopened(files)).write(...note(3));
        await harmed(files, await markName(key), pack);
        const before = await readAs(files);
        assert.equal(
          await outcomeOf(opened(files, key, accepting)),
          "changed outside the runtime",
          harm,
        );
        assert.deepEqual(await readAs(files), before, harm);
      }
    });

    it("leaves the mark missing through a commit made while it opens, and refuses a mark that came meanwhile and is ahead", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 200);
      await pod.write(...note(0));
      const mark = await markName(key);
      const ahead = await (async () => {
        const copy = new MemoryFiles(files.iri);
        for (const path of await files.list(""))
          await copy.write(path, (await files.read(path)) ?? new Uint8Array());
        const later = await reopened(copy);
        for (const n of [1, 2, 3]) await later.write(...note(n));
        return copy.read(mark);
      })();
      assert.ok(ahead !== undefined);
      await files.remove([mark]);
      const accepting = { acceptMissingMark: true };
      const index = await SealedIndex.open(files, key, accepting);
      const writing = new EncryptedFiles(files, key, { index });
      await writing.write(...note(1));
      assert.equal(await files.read(mark), undefined);
      await index.markAccepted();
      assert.ok((await files.read(mark)) !== undefined);
      assert.deepEqual(await (await reopened(files)).list("notes"), NOTES(2));

      await files.remove([mark]);
      const overtaken = await SealedIndex.open(files, key, accepting);
      await files.write(mark, ahead);
      assert.equal(
        await outcomeOf(overtaken.markAccepted()),
        "changed outside the runtime",
      );
    });

    it("refuses with `changed outside the runtime` a pod whose first index file is cut short, or one between the first and the last is cut short or gone", async () => {
      const outcomes: string[] = [];
      for (const damage of ["first", "middle", "middle gone"] as const) {
        const files = new MemoryFiles("urn:test:pod/");
        const { pod } = await longPod(files, 200);
        for (let n = 0; n < 3; n++) await pod.write(...note(n));
        const paths = (await files.list(SEALED_INDEX)).sort();
        assert.equal(paths.length, 4, paths.join(" "));
        const path = paths[damage === "first" ? 0 : 2] ?? "";
        if (damage === "middle gone") await files.remove([path]);
        else
          await files.write(
            path,
            ((await files.read(path)) ?? new Uint8Array()).subarray(0, 40),
          );
        outcomes.push(await outcomeOf(reopened(files)));
      }
      assert.deepEqual(outcomes, Array(3).fill("changed outside the runtime"));
    });
  });
});

/** A sealed index's plaintext, as it is stored. */
interface Stated {
  counter: number;
  packs?: unknown;
  files: unknown[];
}

const INDEX_BOUND = new Uint8Array([
  ...encoded("cascade-pod-index"),
  0,
  ...encoded("5"),
]);

const gcm = (iv: Uint8Array<ArrayBuffer>) => ({
  name: "AES-GCM",
  iv,
  additionalData: INDEX_BOUND,
});

/** What the pod's latest index file states, opened by WebCrypto alone. */
async function statedIn(files: Files, key: PodKey): Promise<Stated> {
  const [, bytes] = await storedIndex(files);
  const plain = await crypto.subtle.decrypt(
    gcm(new Uint8Array(bytes.subarray(0, 12))),
    key.key,
    new Uint8Array(bytes.subarray(12)),
  );
  return JSON.parse(text(new Uint8Array(plain))) as Stated;
}

/** Writes, by WebCrypto alone, the pod's next index: what its latest one states, a whole one, as `change` makes it. */
async function restated(
  files: Files,
  key: PodKey,
  change: (stated: Stated) => string | Stated,
): Promise<void> {
  const stated = await statedIn(files, key);
  stated.counter += 1;
  const next = change(stated);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    gcm(iv),
    key.key,
    encoded(typeof next === "string" ? next : JSON.stringify(next)),
  );
  await files.write(
    `${SEALED_INDEX}/${stated.counter}`,
    new Uint8Array([...iv, ...new Uint8Array(sealed)]),
  );
}

/** Three notes of one length written at once, the pack that holds them, and the rows that name them, in order. */
async function packedPod() {
  const files = new MemoryFiles("urn:test:pod/");
  const made = await newHeader(SECRET, derive);
  assert.ok(await madeNewPod(files, made));
  const { key } = made;
  await (await reopened(files)).writeAll([note(0), note(1), note(2)]);
  const [pack = "", another] = await keyed(files, key);
  assert.equal(another, undefined);
  const { files: rows } = await statedIn(files, key);
  return {
    files,
    key,
    pack,
    rows: rows as [string, number, string, number, number][],
  };
}

/** Telling what of a pod is harmed reads every file the index names, and writes nothing. */
describe("Telling which files of a pod are harmed · harmedFiles()", () => {
  const indexAt = (counter: number) => `${SEALED_INDEX}/${counter}`;
  const cut = async (files: Files, path: string) =>
    files.write(
      path,
      ((await files.read(path)) ?? new Uint8Array()).subarray(0, 40),
    );

  it("names each missing or changed file, a file of the sealed index or the mark by where it is stored, and none of a whole pod", async () => {
    const cases: [
      string,
      (files: MemoryFiles, key: PodKey, alone: string) => Promise<unknown>,
      (mark: string) => object[],
    ][] = [
      ["nothing", async () => undefined, () => []],
      [
        "a file stored alone gone, and a pack and the mark changed",
        async (files, key, alone) => {
          await files.remove([alone]);
          for (const path of await keyed(files, key))
            if (
              (await files.read(path))?.length ===
              2 * (note(0)[1].length + 28)
            )
              await cut(files, path);
          await files.write(await markName(key), LARGE);
        },
        (mark) => [
          { path: mark, kind: "mark", why: "changed" },
          { path: "documents/a.xml", kind: "file", why: "missing" },
          { path: note(0)[0], kind: "file", why: "changed" },
          { path: note(1)[0], kind: "file", why: "changed" },
        ],
      ],
      [
        "the mark gone",
        async (files, key) => files.remove([await markName(key)]),
        (mark) => [{ path: mark, kind: "mark", why: "missing" }],
      ],
      [
        "the last file of the index gone",
        (files) => files.remove([indexAt(5)]),
        () => [{ path: indexAt(5), kind: "sealed index", why: "missing" }],
      ],
      [
        "one file of the index cut short, and two before it gone",
        async (files) => {
          await files.remove([indexAt(2), indexAt(3)]);
          await cut(files, indexAt(5));
        },
        () => [
          { path: indexAt(5), kind: "sealed index", why: "changed" },
          { path: indexAt(3), kind: "sealed index", why: "missing" },
          { path: indexAt(2), kind: "sealed index", why: "missing" },
        ],
      ],
      [
        "the whole index gone",
        (files) => files.remove([indexAt(1)]),
        () => [{ path: indexAt(1), kind: "sealed index", why: "missing" }],
      ],
      [
        "every file of the index gone",
        async (files) => files.remove(await files.list(SEALED_INDEX)),
        () => [{ path: SEALED_INDEX, kind: "sealed index", why: "missing" }],
      ],
    ];
    for (const [damage, harm, harmed] of cases) {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 200);
      const before = await keyed(files, key);
      await pod.write("documents/a.xml", LARGE);
      const [alone = ""] = (await keyed(files, key)).filter(
        (path) => !before.includes(path),
      );
      await pod.writeAll([note(0), note(1)]);
      await pod.write(...note(2));
      await pod.write(...note(3));
      await harm(files, key, alone);
      const held = await readAs(files);
      assert.deepEqual(
        await harmedFiles(files, key),
        harmed(await markName(key)),
        damage,
      );
      assert.deepEqual(await readAs(files), held, damage);
    }
  });

  it("names a file the system fails to read, and the others still", async () => {
    const { files, key, pack } = await packedPod();
    await (await reopened(files)).write(...note(3));
    const read = files.read.bind(files);
    files.read = (path) =>
      path === pack
        ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
        : read(path);
    assert.deepEqual(
      await harmedFiles(files, key),
      [0, 1, 2].map((n) => ({
        path: note(n)[0],
        kind: "file",
        why: "unreadable",
      })),
    );
  });

  it("names none of a pod another opening writes while it is checked, though files it was to read are replaced", async () => {
    const { files, key, pack } = await packedPod();
    const pod = await reopened(files);
    const read = files.read.bind(files);
    let written = false;
    files.read = async (path) => {
      if (path === pack && !written) {
        written = true;
        await pod.writeAll([note(0), note(1), note(2)]);
      }
      return read(path);
    };
    assert.deepEqual(await harmedFiles(files, key), []);
    assert.ok(written);
    assert.equal(await files.read(pack), undefined);
  });
});

/** A pack holds many files' sealings end to end, each sealed as one stored alone is; the index says where each one is. */
describe("Holding a commit's files in a pack · SealedIndex, EncryptedFiles", () => {
  it("writes a commit of a thousand files and a document as five files, the note of what it is about to write, the pack, the document, the index and the mark, with a cipher call for each file and three more", async () => {
    const files = new StoppingFiles();
    const made = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(files, made));
    const pod = await reopened(files);
    const written = [
      ...Array.from({ length: 1000 }, (_, n) => note(n)),
      ["documents/scan", LARGE] as const,
    ];
    const before = files.changes.length;
    const encrypt = mock.method(crypto.subtle, "encrypt");
    try {
      await pod.writeAll(written);
      assert.equal(encrypt.mock.callCount(), written.length + 3);
    } finally {
      encrypt.mock.restore();
    }
    const writes = files.changes
      .slice(before)
      .filter((change) => !change.startsWith("remove "));
    assert.equal(writes.length, 5, writes.join("\n"));
    const { packs, files: rows } = await statedIn(files, made.key);
    assert.equal((packs as string[]).length, 1);
    assert.deepEqual(
      (rows as unknown[][]).filter((row) => row.length === 3).map(([at]) => at),
      ["documents/scan"],
    );
    const again = await reopened(files);
    assert.deepEqual(
      await again.list(""),
      written.map(([path]) => path).sort(),
    );
    for (const [path, bytes] of written)
      assert.ok(sameBytes(await again.read(path), bytes), path);
  });

  it("writes a commit of more than 64 MiB as packs of at most that, each file whole in one, and a run's first before the run ends", async () => {
    const files = new MemoryFiles("urn:test:pod/");
    const made = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(files, made));
    const pod = await reopened(files);
    const most = 4 * 1024 * 1024 - 29;
    const parts = Array.from(
      { length: 17 },
      (_, n) => [`parts/${n}`, new Uint8Array(most).fill(n)] as const,
    );
    await pod.together(async () => {
      for (const part of parts) await pod.writeAll([part]);
      assert.equal((await keyed(files, made.key)).length, 1);
      assert.deepEqual(await (await reopened(files)).list("parts"), []);
    });
    const packs = await keyed(files, made.key);
    assert.equal(packs.length, 2);
    for (const pack of packs)
      assert.ok(
        ((await files.read(pack))?.length ?? 0) <= 64 * 1024 * 1024,
        pack,
      );
    const again = await reopened(files);
    for (const [path, bytes] of parts)
      assert.ok(sameBytes(await again.read(path), bytes), path);
  });

  /** A run that writes more than a pack holds, one file after another, and what each write came to. */
  const PARTS = 18;
  const longRun = async (pod: EncryptedFiles, throws: boolean) => {
    const failed: string[] = [];
    const most = 4 * 1024 * 1024 - 29;
    await pod.together(async () => {
      for (let n = 0; n < PARTS; n++)
        try {
          await pod.write(`parts/${n}`, new Uint8Array(most).fill(n));
        } catch (error) {
          failed.push(`parts/${n}`);
          if (throws) throw error;
        }
    });
    return failed;
  };

  it("leaves the pod as it was, and its next commit removes the packs left, when a run stops once it has stored a pack early", async () => {
    const files = new StoppingFiles();
    const { pod, key } = await madePod(files);
    // The run's changes: what it is about to write, the pack stored early, then the same for its last pack, at the commit.
    files.stopAt = files.changes.length + 4;
    await assert.rejects(longRun(pod, true), /stopped at write sealed/);
    files.restart();
    assert.equal((await keyed(files, key)).length, 2);
    const again = await reopened(files);
    assert.deepEqual(await readAs(again), WRITTEN);
    await again.write(...note(0));
    assert.equal((await keyed(files, key)).length, 2);
    assert.deepEqual(await (await reopened(files)).list("parts"), []);
  });

  /** The files, with no way to read a part of one, as a browser's are: each of a pod's files is stored alone. */
  const wholeOnly = <T extends Files>(files: T): T =>
    Object.defineProperty(files, "readRange", { value: undefined });

  it("stores as many files, six sessions on, wherever an import, or the next session's writes after it, stopped, as had nothing stopped, and no text a stored file replaced, on files that hold packs and on those that hold none", async () => {
    const bulk = (n: number) => new Uint8Array(5000).fill(n);
    const imported = (pod: EncryptedFiles) =>
      pod.together(async () => {
        await pod.writeAll([note(0), note(1), [VIEW, bulk(1)]]);
        await pod.write("documents/scan", LARGE);
        await pod.write("records/0.ttl", encoded("withdrawn"));
      });
    for (const packs of [true, false])
      for (const records of [1, 40]) {
        const fresh = async () => {
          const files = packs
            ? new StoppingFiles()
            : wholeOnly(new StoppingFiles());
          const { pod, key } = await longPod(files, records);
          await pod.write(VIEW, bulk(0));
          return { files, pod, key };
        };
        const ran = async (stop: number, again: number) => {
          const { files, pod, key } = await fresh();
          const from = files.changes.length;
          files.stopAt = from + stop;
          await imported(pod)
            .then(() => pod.settle())
            .catch(() => undefined);
          files.restart();
          const second = await reopened(files);
          files.stopAt = files.changes.length + again;
          await second.write(VIEW, bulk(2)).catch(() => undefined);
          files.restart();
          for (let n = 3; n < 9; n++) {
            const pod = await reopened(files);
            if (n === 3) await imported(pod);
            await pod.write(VIEW, bulk(n));
            await pod.settle();
          }
          const last = await reopened(files);
          assert.ok(sameBytes(await last.read(VIEW), bulk(8)));
          assert.equal(text(await last.read("records/0.ttl")), "withdrawn");
          assert.equal((await files.list(SEALED_INDEX)).length, 1);
          return {
            stored: (await keyed(files, key)).length,
            steps: files.changes.length - from,
          };
        };
        const { files, pod } = await fresh();
        const from = files.changes.length;
        await imported(pod);
        await pod.settle();
        const steps = files.changes.length - from;
        const { stored } = await ran(Infinity, Infinity);
        for (let stop = 1; stop <= steps; stop++)
          for (const again of [1, 3, Infinity]) {
            const found = (await ran(stop, again)).stored;
            assert.equal(
              found,
              stored,
              `packs ${packs}, ${records} records, stopped at ${stop} and ${again}`,
            );
          }
      }
  });

  it("says once for a commit what it is about to write, however many writes it gathers, and takes that away", async () => {
    for (const packs of [true, false]) {
      const files = packs
        ? new StoppingFiles()
        : wholeOnly(new StoppingFiles());
      const { pod } = await longPod(files, 40);
      const from = files.changes.length;
      await pod.together(async () => {
        for (let n = 0; n < 10; n++) await pod.write(...note(n));
      });
      const told = files.changes
        .slice(from)
        .filter((change) => change.includes(`${SEALED_INDEX}/next-`))
        .map((change) => change.replace(/-[0-9a-f]{32}$/, "-"));
      assert.deepEqual(told, [
        `write ${SEALED_INDEX}/next-`,
        `remove ${SEALED_INDEX}/next-`,
      ]);
      assert.ok(
        files.changes[from]?.includes("/next-"),
        "before anything else",
      );
    }
  });

  it("removes at the next session, wherever a commit or a compaction stopped once its index was stored, each pack that commit replaced", async () => {
    const session = async (files: StoppingFiles, records: number) => {
      const { pod, key } = await longPod(files, records);
      await pod.write(VIEW, encoded("first"));
      const from = files.changes.length;
      return {
        key,
        from,
        rest: async () => {
          await pod.write(VIEW, encoded(STOPPED));
          await pod.settle();
        },
      };
    };
    // A commit in a pod of 200 files is a delta, and in one of 2 a whole index.
    for (const records of [200, 1]) {
      const probe = new StoppingFiles();
      const whole = await session(probe, records);
      await whole.rest();
      const steps = probe.changes.length - whole.from;
      let after = 0;
      for (let stop = 1; stop <= steps; stop++)
        for (const writes of [true, false]) {
          const files = new StoppingFiles();
          const { key, from, rest } = await session(files, records);
          files.stopAt = from + stop;
          await rest().catch(() => undefined);
          files.restart();
          const again = await reopened(files);
          if (text(await again.read(VIEW)) !== STOPPED) continue;
          after += 1;
          if (writes) await again.write(...note(0));
          await again.settle();
          const last = await reopened(files);
          await last.write(...note(1));
          await last.settle();
          assert.equal(
            (await keyed(files, key)).length,
            writes ? 4 : 3,
            `${records} records, stopped at ${stop} of ${steps}`,
          );
        }
      assert.ok(after >= 4, `${after} stops after the index`);
    }
  });

  it("commits no file whose write was reported failed, a pack stored early having failed once, and every other the run wrote, whether the run throws or goes on", async () => {
    for (const throws of [true, false]) {
      const memory = new MemoryFiles("urn:test:pod/");
      await madePod(memory);
      let failing = true;
      const pod = await reopened(
        Object.assign(
          refusing(memory, (kind, path) => {
            const now =
              failing && kind === "write" && path.startsWith("sealed/");
            if (now) failing = false;
            return now;
          }),
          {
            readRange: (path: string, start: number, length: number) =>
              memory.readRange(path, start, length),
          },
        ),
      );
      const failed: string[] = [];
      try {
        failed.push(...(await longRun(pod, throws)));
        assert.ok(!throws);
      } catch (error) {
        assert.match((error as Error).message, /EPERM/);
        failed.push("parts/16");
      }
      assert.deepEqual(
        failed,
        ["parts/16"],
        "the write the pack was stored at",
      );
      const written = Array.from(
        { length: throws ? 16 : PARTS },
        (_, n) => `parts/${n}`,
      )
        .filter((path) => path !== "parts/16")
        .sort();
      const again = await reopened(memory);
      assert.deepEqual(await again.list("parts"), written);
      assert.deepEqual(await pod.list("parts"), written);
      for (const path of written)
        assert.equal((await again.read(path))?.[0], Number(path.slice(6)));
    }
  });

  it("reads a file by one read of its own bytes, and, on files that can read no part of a file, reads the pack once for all of them and stores its own files alone", async () => {
    const { files, rows, pack } = await packedPod();
    const reads: unknown[][] = [];
    const watched = (ranged: boolean): Files => ({
      ...inPlace(files),
      writeNew: (path, bytes) => files.writeNew(path, bytes),
      read: (path) => {
        reads.push([path]);
        return files.read(path);
      },
      ...(ranged
        ? {
            readRange: (path: string, start: number, length: number) => {
              reads.push([path, start, length]);
              return files.readRange(path, start, length);
            },
          }
        : {}),
    });
    const [one, other] = [
      await reopened(watched(true)),
      await reopened(watched(false)),
    ];
    reads.length = 0;
    assert.equal(text(await one.read(note(1)[0])), text(note(1)[1]));
    assert.deepEqual(reads, [[pack, rows[1]?.[3], rows[1]?.[4]]]);
    reads.length = 0;
    assert.deepEqual(
      await readAs(other),
      [0, 1, 2].map((n) => [note(n)[0], text(note(n)[1])]),
    );
    assert.deepEqual(reads, [[pack]]);
    await other.writeAll([note(3), note(4)]);
    assert.equal((await files.list("sealed")).length, 3 + 3, "each alone");
    assert.equal(
      text(await (await reopened(files)).read(note(4)[0])),
      text(note(4)[1]),
    );
  });

  it("refuses, with `changed outside the runtime`, each file whose bytes in the pack are not those the index names, and reads the others; refuses the pod for a pack that is gone", async () => {
    const damages: [
      string,
      (pack: Uint8Array, length: number) => Uint8Array,
      refused: number[],
    ][] = [
      [
        "one file's sealing over another's",
        (pack, length) => pack.copyWithin(length, 0, length),
        [1],
      ],
      [
        "two files' sealings swapped",
        (pack, length) =>
          Buffer.concat([
            pack.subarray(length, 2 * length),
            pack.subarray(0, length),
            pack.subarray(2 * length),
          ]),
        [0, 1],
      ],
      [
        "a byte changed",
        (pack, length) => pack.fill(0, length, length + 1),
        [1],
      ],
      [
        "cut inside the second",
        (pack, length) => pack.slice(0, length + 9),
        [1, 2],
      ],
      ["cut at the last byte", (pack) => pack.slice(0, -1), [2]],
      [
        "a byte put in front",
        (pack) => Buffer.concat([pack.slice(0, 1), pack]),
        [0, 1, 2],
      ],
      ["empty", () => new Uint8Array(), [0, 1, 2]],
    ];
    for (const ranged of [true, false])
      for (const [damage, change, refused] of damages) {
        const { files, key, rows, pack } = await packedPod();
        const bytes = (await files.read(pack)) ?? new Uint8Array();
        await files.write(pack, change(bytes, rows[0]?.[4] ?? 0));
        assert.deepEqual(
          await harmedFiles(ranged ? files : inPlace(files), key),
          refused.map((n) => ({
            path: note(n)[0],
            kind: "file",
            why: "changed",
          })),
          damage,
        );
        const pod = await reopened(ranged ? files : inPlace(files));
        const seen: number[] = [];
        for (const n of [0, 1, 2]) {
          const reading = pod.read(note(n)[0]);
          const outcome = await outcomeOf(reading);
          if (outcome === "changed outside the runtime") seen.push(n);
          else assert.equal(text(await reading), text(note(n)[1]), damage);
        }
        assert.deepEqual(seen, refused, damage);
      }
    const { files, pack } = await packedPod();
    const open = await reopened(files);
    await files.remove([pack]);
    for (const doing of [open.read(note(1)[0]), reopened(files)])
      await assert.rejects(
        doing,
        (error) =>
          error instanceof Unopened &&
          error.outcome === "changed outside the runtime" &&
          /notes\/\d\.ttl is missing.*may not have arrived yet.*finish syncing.*Otherwise restore/.test(
            error.message,
          ),
      );
  });

  it("refuses, with `changed outside the runtime`, an index with a row of no shape it writes, or whose parts of a pack overlap", async () => {
    const { files, key, rows } = await packedPod();
    const [first, second, third] = rows;
    assert.ok(first && second && third);
    const [path, pack, tag, offset, length] = second;
    const wrong: [string, unknown[] | ((stated: Stated) => string | Stated)][] =
      [
        ["a place past the packs", [path, 1, tag, offset, length]],
        ["a place before them", [path, -1, tag, offset, length]],
        ["no length", [path, pack, tag, offset]],
        ["a member more", [path, pack, tag, offset, length, 0]],
        ["a pack by its name", [path, "ab".repeat(32), tag, offset, length]],
        ["a file alone by a place", [path, pack, tag]],
        ["an offset as text", [path, pack, tag, String(offset), length]],
        ["an offset below none", [path, pack, tag, -1, length]],
        ["a length under a sealing's least", [path, pack, tag, offset, 27]],
        [
          "an offset past what a number holds",
          [path, pack, tag, 2 ** 53, length],
        ],
        ["a byte of the file before", [path, pack, tag, offset - 1, length]],
        ["a byte of the file after", [path, pack, tag, offset, length + 1]],
        ["a path named twice", [first[0], pack, tag, offset, length]],
        ["packs of no name", (stated) => ({ ...stated, packs: ["ab"] })],
        ["packs that are no list", (stated) => ({ ...stated, packs: {} })],
        [
          "an offset not in plain digits",
          (stated) =>
            JSON.stringify(stated).replace(
              `${offset},${length}]`,
              `${offset}.0,${length}]`,
            ),
        ],
      ];
    for (const [what, row] of wrong) {
      const copy = new MemoryFiles(files.iri);
      for (const at of await files.list(""))
        await copy.write(at, (await files.read(at)) ?? new Uint8Array());
      await restated(copy, key, (stated) =>
        typeof row === "function"
          ? row(stated)
          : { ...stated, files: [first, row, third] },
      );
      assert.equal(
        await outcomeOf(reopened(copy)),
        "changed outside the runtime",
        what,
      );
    }
  });

  it("opens an index whose paths hold what would be a number not in plain digits outside a string", async () => {
    const { files, key, rows } = await packedPod();
    await restated(files, key, (stated) => ({
      ...stated,
      files: [
        ...rows.slice(1),
        ['x",1.5,-2.ttl', ...(rows[0]?.slice(1) ?? [])],
      ],
    }));
    assert.equal((await (await reopened(files)).list("")).length, 3);
  });

  it("keeps a pack while the index names a file in it, and removes it with the commit that writes the last of them again", async () => {
    const { files, pack } = await packedPod();
    const pod = await reopened(files);
    await pod.writeAll([
      [note(0)[0], encoded("zero")],
      [note(1)[0], encoded("one")],
    ]);
    assert.ok((await files.list("sealed")).includes(pack));
    const again = await reopened(files);
    assert.deepEqual(
      (await readAs(again)).map(([, body]) => body),
      ["zero", "one", text(note(2)[1])],
    );
    await again.write(note(2)[0], encoded("two"));
    assert.ok(!(await files.list("sealed")).includes(pack));
    assert.deepEqual(
      (await readAs(await reopened(files))).map(([, body]) => body),
      ["zero", "one", "two"],
    );
  });
});

describe("Losing power part way through a write · SealedIndex, EncryptedFiles", () => {
  /** The calls a pod is written by: each writes two notes, a plaintext file and a manifest, once as a `writeAll` and once rewritten. */
  const MANIFEST = "views/manifest.ttl";
  const README = "README.md";
  const call = (pod: EncryptedFiles, k: number) =>
    pod.together(async () => {
      await pod.write(...note(k));
      await pod.writeAll([note(k + 10), [MANIFEST, encoded(`first ${k}\n`)]]);
      await pod.write(README, encoded(`readme ${k}\n`));
      await pod.write(MANIFEST, encoded(`manifest ${k}\n`));
      await pod.write("documents/scan", LARGE);
    });
  const WORK = ["call 1", "call 2", "call 3", "settle"] as const;

  /** The workload, up to the cut: which of its steps was running, or `WORK.length` when it ended. */
  async function worked(cutAt: number, over: Over = (files) => files) {
    const files = new PowerCut();
    const { pod } = await longPod(over(files), 50);
    await call(pod, 0);
    files.arm();
    files.cutAt = cutAt;
    let running = 0;
    for (; running < WORK.length;) {
      try {
        if (running === 3) await pod.settle();
        else await call(pod, running + 1);
      } catch {
        break;
      }
      running += 1;
      if (files.cut) break;
    }
    return { files, running };
  }

  /** The files a pod is written through, over the ones that lose power. */
  type Over = (files: Files) => Files;

  /** A pod opened whatever step the power is lost at, with every call that finished, the call that did not whole or not there. */
  async function opensAtEveryCut(over: Over) {
    const { files: whole, running } = await worked(Infinity, over);
    assert.equal(running, WORK.length);
    const steps = whole.steps;
    assert.ok(steps >= 20, `${steps} steps`);
    for (const loose of ["absent", "empty"] as const)
      for (let cutAt = 1; cutAt <= steps; cutAt++) {
        const { files, running: at } = await worked(cutAt, over);
        const where = `${loose}, cut at step ${cutAt} of ${WORK[at] ?? "the end"}`;
        const disk = await files.crashed(loose);
        const again = await reopened(disk);
        const done = Math.min(at, 3);
        const notes = await again.list("notes");
        const calls = [0, 1, 2, 3].filter((k) => notes.includes(note(k)[0]));
        const held = [0, ...Array.from({ length: done }, (_, n) => n + 1)];
        const maybe = at < 3 ? [at + 1] : [];
        assert.ok(
          held.every((k) => calls.includes(k)) &&
            calls.every((k) => held.includes(k) || maybe.includes(k)),
          `${where}: calls held ${calls.join(",")}`,
        );
        for (const k of calls) {
          assert.ok(
            notes.includes(note(k + 10)[0]),
            `${where}: call ${k} whole`,
          );
          assert.equal(text(await again.read(note(k)[0])), text(note(k)[1]));
        }
        const last = Math.max(...calls);
        assert.equal(
          text(await again.read(MANIFEST)),
          `manifest ${last}\n`,
          where,
        );
        const readme = text(await again.read(README));
        assert.ok(
          readme === `readme ${last}\n` ||
            (maybe.length > 0 && readme === `readme ${at + 1}\n`),
          `${where}: ${readme}`,
        );
        assert.equal((await again.list("records")).length, 50, where);
        await again.write(...note(99));
        await again.settle();
        assert.ok(
          (await (await reopened(disk)).list("notes")).includes(note(99)[0]),
          where,
        );
      }
  }

  it("leaves, whatever step of making a pod and its first commit the power is lost at, a pod that opens, its mark there, or a folder a pod can be made in", async () => {
    const working = async (files: PowerCut) => {
      const made = await newHeader(SECRET, derive);
      files.arm();
      assert.ok(await madeNewPod(files, made));
      await (await reopened(files)).writeAll([note(0), note(1)]);
    };
    const whole = new PowerCut();
    await working(whole);
    const seen = new Set<string>();
    for (const loose of ["absent", "empty"] as const)
      for (let cutAt = 1; cutAt <= whole.steps; cutAt++) {
        const files = new PowerCut();
        files.cutAt = cutAt;
        await working(files).catch(() => undefined);
        const disk = await files.crashed(loose);
        const where = `${loose}, cut at step ${cutAt}`;
        const made = (await disk.read(HEADER)) === undefined;
        if (made) {
          const held = await disk.list("");
          assert.ok(await heldWhileMaking(disk, held), where);
          assert.ok(
            await madeNewPod(disk, await newHeader(SECRET, derive), held),
          );
        }
        const pod = await reopened(disk);
        const notes = await pod.list("");
        seen.add(notes.join(" "));
        if (made)
          assert.equal(
            (await disk.list("sealed")).length,
            (await disk.list(SEALED_INDEX)).length + 1,
            `${where}: nothing of the maker that stopped but its index`,
          );
        await pod.write(...note(2));
        assert.deepEqual(
          await (await reopened(disk)).list(""),
          [...notes, note(2)[0]],
          where,
        );
      }
    assert.deepEqual([...seen], ["", NOTES(2).join(" ")]);
  });

  it("removes, once it made a pod where a maker stopped, only what the caller found there before, not what a sync brings in meanwhile", async () => {
    const files = new MemoryFiles("urn:test:pod/");
    const stopped = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(files, stopped));
    await files.remove([HEADER]);
    const held = await files.list("");
    assert.ok(await heldWhileMaking(files, held));
    const brought = `sealed/ab/${"c".repeat(62)}`;
    await files.write(brought, new Uint8Array(100));
    assert.ok(await madeNewPod(files, await newHeader(SECRET, derive), held));
    assert.ok((await files.read(brought)) !== undefined);
    assert.equal(await files.read(await markName(stopped.key)), undefined);
  });

  it("takes the folder of a pod whose header is gone for no pod being made, once a commit named a file in it", async () => {
    const files = new MemoryFiles("urn:test:pod/");
    const made = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(files, made));
    await files.remove([HEADER]);
    assert.ok(await heldWhileMaking(files, await files.list("")));
    await files.write(HEADER, made.bytes);
    await (await reopened(files)).write(...note(0));
    await files.remove([HEADER]);
    assert.ok(!(await heldWhileMaking(files, await files.list(""))));
    await files.remove(
      (await files.list("")).filter((path) => !path.startsWith(SEALED_INDEX)),
    );
    assert.ok(!(await heldWhileMaking(files, await files.list(""))));
  });

  it("opens, whatever step of a write call or a compaction the power is lost at, with every call that finished, the call that did not whole or not there, and writes on", () =>
    opensAtEveryCut((files) => files));

  it("does so for a pod held through ArchivedFiles, which flushes a commit's sealed files before the index that names them", async () => {
    const layout = await vocabularyLayout();
    await opensAtEveryCut((files) => archivedFiles(files, layout));
  });
});
