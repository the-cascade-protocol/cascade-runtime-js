import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  type FileHandle,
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
  changedHeader,
  type DeriveKey,
  EncryptedFiles,
  HEADER,
  madeNewPod,
  markName,
  newHeader,
  openHeader,
  type PodKey,
  replaceHeader,
  SEALED_INDEX,
  SealedIndex,
  unlockMethods,
  UPGRADE_CLAIM,
  Unopened,
} from "../src/encryption.js";
import { type Files, MemoryFiles, sameBytes } from "../src/files.js";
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

/** A pod's files as a 1.2 pod and a 1.3 pod hold them: a record version, a view, and a plaintext file. */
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

/** The paths the pod layout uses in these tests: a file there that does not open is one changed outside the runtime. */
const laidOut = (path: string) => /^(clinical|views)\//.test(path);

/** A new 1.3 pod in the files, opened, holding `FILES`. */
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

/** A 1.2 pod in the files, holding `FILES` each sealed under its own path, as a 1.2 runtime wrote it; its key. */
async function earlierPod(files: Files): Promise<PodKey> {
  const { bytes } = await newHeader(SECRET, derive);
  const header = encoded(
    text(bytes)
      .replace('"version": "1.3"', '"version": "1.2"')
      .replace('"resourceFormat": 3', '"resourceFormat": 2'),
  );
  await files.write(HEADER, header);
  const key = await openHeader(header, SECRET, derive);
  assert.equal(key.version, "1.2");
  await new EncryptedFiles(files, key).writeAll(
    FILES.map(([path, body]) => [path, encoded(body)]),
  );
  return key;
}

/** A file sealed as a 1.2 runtime sealed it, at any path, bound to the path, whether or not this runtime would write there. */
async function earlierSealed(
  key: PodKey,
  path: string,
  body: string,
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: new Uint8Array([
        ...encoded("cascade-pod-resource"),
        0,
        ...encoded("2"),
        0,
        ...encoded(path),
      ]),
    },
    key.key,
    encoded(body),
  );
  return new Uint8Array([...iv, ...new Uint8Array(sealed)]);
}

/** What an upgrade's claim, as stored, says: the text of the claim sealed as a 1.2 file under the pod's key. */
async function claimSays(key: PodKey, stored: Uint8Array): Promise<string> {
  const bytes = new Uint8Array(stored);
  return text(
    new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.subarray(0, 12),
          tagLength: 128,
          additionalData: new Uint8Array([
            ...encoded("cascade-pod-resource"),
            0,
            ...encoded("2"),
            0,
            ...encoded(UPGRADE_CLAIM),
          ]),
        },
        key.key,
        bytes.subarray(12),
      ),
    ),
  );
}

/** An upgrade's claim, sealed as a 1.2 file at its path under the pod's key: claimed at the time, stating a count of files or none. */
const sealedClaim = (key: PodKey, at: number, count?: number) =>
  earlierSealed(
    key,
    UPGRADE_CLAIM,
    `# cascade-runtime upgrades this pod from 1.2 to 1.3; claimed ${at}${count === undefined ? "" : `; ${count} files`}\n`,
  );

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

/** The header version stated in the pod's files. */
const versionIn = async (files: Files) =>
  (JSON.parse(text(await files.read(HEADER))) as { version: string }).version;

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
      /^(write|writeNew|replace) sealed\/index\//.test(change),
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

/** A folder's handle whose flush does nothing, as Windows can flush no folder. */
const unflushed = async () =>
  ({
    sync: async () => undefined,
    close: async () => undefined,
  }) as FileHandle;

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

/** A 1.3 pod whose view was written again, with what its first copy was stored under and held, which that write removed. */
async function rewrittenPod() {
  const files = new MemoryFiles("urn:test:pod/");
  const { pod, key } = await madePod(files);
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
 * A 1.3 pod stores each sealed file under a name keyed by its pod's data key, so its folder shows no path, kind or
 * hash of what it holds; a sealed index names each file with its keyed name and the tag it was sealed with, so a file
 * deleted, restored from an older copy, or swapped with another refuses with `changed outside the runtime`. A 1.2 pod is
 * upgraded to 1.3 in place on its first open with the secret.
 */
describe("Keeping a pod's sealed files under keyed names · SealedIndex.open(), EncryptedFiles", () => {
  describe("when a 1.3 pod names what its files hold", () => {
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

  describe("when a 1.3 pod's files are written", () => {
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

    it("ignores a file the index does not name; at the next write removes one under `sealed/`, and the earlier copy of a file written again, and leaves one outside it", async () => {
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
      assert.ok(!now.includes("sealed/zz/added"), "the added sealed file");
      assert.ok(now.includes("notes/kept.txt"), "the added plain file");
      assert.ok(now.includes(".DS_Store"), "the added file at the top");
      assert.equal(
        (await keyed(files, key)).length,
        2,
        "the record and one view",
      );
      assert.ok(!(await readdir(join(at, "sealed"))).includes("zz"));
    });
  });

  describe("given a path the pod's own files are stored at", () => {
    it("refuses a write of `upgrading.ttl` or of a path under `sealed/`, in a 1.3 pod and in a 1.2 pod, and writes nothing", async () => {
      const { files: newer, pod } = await madePod();
      const older = new MemoryFiles("urn:test:pod/");
      const earlier = new EncryptedFiles(older, await earlierPod(older));
      for (const [files, writing] of [
        [newer, pod],
        [older, earlier],
      ] as const) {
        const held = await files.list("");
        for (const path of [
          UPGRADE_CLAIM,
          "sealed",
          "sealed/index",
          "sealed/ab/cd",
        ])
          await assert.rejects(
            writing.write(path, encoded("<#a> <#b> <#c> .")),
            (error) => error instanceof Refusal && error.message.includes(path),
            path,
          );
        assert.deepEqual(await files.list(""), held);
      }
    });
  });

  describe("when a new 1.3 pod is made", () => {
    it("writes its empty sealed index before its header, so a header with no index and no claim beside it refuses with `changed outside the runtime`", async () => {
      const files = new StoppingFiles();
      const made = await newHeader(SECRET, derive);
      assert.ok(await madeNewPod(files, made));
      assert.deepEqual(
        files.changes.filter((change) => !change.includes("/probe-")),
        [`writeNew ${SEALED_INDEX}/0`, `writeNew ${HEADER}`],
      );
      assert.deepEqual(await files.list(""), [`${SEALED_INDEX}/0`, HEADER]);
      assert.deepEqual(await readAs(await reopened(files)), []);
      const bare = new MemoryFiles("urn:test:pod/");
      await bare.write(HEADER, made.bytes);
      assert.equal(
        await outcomeOf(reopened(bare)),
        "changed outside the runtime",
      );
      assert.deepEqual(await bare.list(""), [HEADER]);
    });
  });

  describe("given a folder that cannot hold a 1.3 pod", () => {
    it("refuses an upgrade and a new pod with a `Refusal` that says the file system cannot hold it, leaving a whole 1.2 pod and an empty folder", async () => {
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
        const memory = new MemoryFiles("urn:test:pod/");
        await earlierPod(memory);
        const held = await memory.list("");
        await assert.rejects(
          reopened(refusing(memory, refused)),
          plain,
          `${what}: an upgrade`,
        );
        assert.equal(await versionIn(memory), "1.2", what);
        assert.deepEqual(await memory.list(""), held, what);
        const fresh = new MemoryFiles("urn:test:pod/");
        await assert.rejects(
          madeNewPod(refusing(fresh, refused), await newHeader(SECRET, derive)),
          plain,
          `${what}: a new pod`,
        );
        assert.deepEqual(await fresh.list(""), [], what);
      }
    });

    it("refuses a 1.2 pod holding a file at `sealed`, the name its sealed folder needs, each time it is opened, and leaves it whole with no claim", async () => {
      const files = new FolderFiles(
        join(folders, "file-at-sealed"),
        undefined,
        {
          refuseLinks: true,
        },
      );
      const key = await earlierPod(files);
      await files.write(
        "sealed",
        await earlierSealed(key, "sealed", "<#a> <#b> <#c> .\n"),
      );
      const held = await files.list("");
      for (const open of [1, 2]) {
        await assert.rejects(
          reopened(files),
          (error) => error instanceof Refusal && !(error instanceof Unopened),
          `open ${open}`,
        );
        assert.equal(await versionIn(files), "1.2", `open ${open}`);
        assert.deepEqual(await files.list(""), held, `open ${open}`);
      }
    });
  });

  describe("when a 1.3 pod was changed outside the runtime", () => {
    it("refuses with `changed outside the runtime`: at open, a named file or the index gone or cut short, or an earlier header beside the index; on read, an older copy at a file's name; on write, an older index", async () => {
      const restate = async (files: Files) =>
        files.write(
          HEADER,
          encoded(
            text(await files.read(HEADER))
              .replace('"version": "1.3"', '"version": "1.2"')
              .replace('"resourceFormat": 3', '"resourceFormat": 2'),
          ),
        );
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
          "the header restated as 1.2",
          async ({ files }) => {
            await restate(files);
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

    it("reads the latest copy of a file whose older copy was put back at its earlier name, and removes that copy at the next write", async () => {
      const { files, earlier } = await rewrittenPod();
      await files.write(earlier[0], earlier[1]);
      const again = await reopened(files);
      assert.equal(text(await again.read(VIEW)), STOPPED);
      await again.write("views/allergies.ttl", encoded("<#a> <#b> <#c> ."));
      assert.ok(!(await files.list("")).includes(earlier[0]));
    });

    it("refuses with `changed outside the runtime`, removing nothing, a 1.3 pod whose index is gone beside an upgrade's claim held too long", async () => {
      const outcomes: string[] = [];
      for (const count of [undefined, 2]) {
        const files = new MemoryFiles("urn:test:pod/");
        const { key } = await madePod(files);
        await files.remove(await files.list(SEALED_INDEX));
        await files.write(
          UPGRADE_CLAIM,
          await sealedClaim(key, Date.now() - 3_600_000, count),
        );
        const held = await files.list("");
        outcomes.push(await outcomeOf(reopened(files, { claimHolds: 0 })));
        assert.deepEqual(await files.list(""), held, `a claim of ${count}`);
      }
      assert.deepEqual(outcomes, [
        "changed outside the runtime",
        "changed outside the runtime",
      ]);
    });
  });

  describe("when two openings write one pod", () => {
    it("refuses the later writer's write, saying to open the pod again, and its read of a file the other wrote again, and leaves the pod as the first wrote it", async () => {
      const { files } = await madePod();
      const [one, other] = [await reopened(files), await reopened(files)];
      await one.write(VIEW, encoded(STOPPED));
      await assert.rejects(
        other.write("views/allergies.ttl", encoded("<#a> <#b> <#c> .")),
        AGAIN,
        "write",
      );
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
      for (const claimed of [false, true])
        for (const at of ["the first listing", "the index's read"] as const) {
          const memory = new MemoryFiles("urn:test:pod/");
          const key = await earlierPod(memory);
          const writer = await reopened(memory);
          await writer.write(
            VIEW,
            encoded("<#metformin> <#status> <#one> .\n"),
          );
          if (claimed)
            await memory.write(
              UPGRADE_CLAIM,
              await sealedClaim(key, Date.now(), 2),
            );
          const files = landingAt(memory, at, () =>
            writer.write(VIEW, encoded(STOPPED)),
          );
          outcomes.push(await outcomeOf(reopened(files)));
          assert.equal(
            text(await (await reopened(memory)).read(VIEW)),
            STOPPED,
            `${at}${claimed ? ", a claim beside the index" : ""}`,
          );
        }
      assert.deepEqual(outcomes, ["done", "done", "done", "done"]);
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

    it("refuses a 1.2 pod whose upgrade can make no claim and read none, as where a folder is at the claim's path", async () => {
      const at = join(folders, "no-claim");
      const files = new FolderFiles(at);
      await earlierPod(files);
      await mkdir(join(at, UPGRADE_CLAIM));
      assert.match(
        await outcomeOf(reopened(files)),
        /^refused: a folder is at upgrading\.ttl/,
      );
      assert.equal(await versionIn(files), "1.2");
    });

    it("refuses a 1.2 pod with a folder at `sealed/index/1`, or a link or a file at `sealed/index`, changing nothing, never sealing it again and again", async () => {
      const at = join(folders, "no-index");
      const layout = await vocabularyLayout();
      const inFolder = () =>
        archivedFiles(
          new FolderFiles(at, undefined, { refuseLinks: true }),
          layout,
        );
      const files = inFolder();
      const key = await earlierPod(files);
      await mkdir(join(at, SEALED_INDEX, "1"), { recursive: true });
      const refused =
        /^refused: a folder is at sealed\/index\/1, .*nothing was changed/;
      const whole = await heldIn(at);
      assert.match(await outcomeOf(reopened(files)), refused);
      assert.deepEqual(await heldIn(at), whole, "at the first open");

      const index = join(at, SEALED_INDEX);
      await rm(index, { recursive: true });
      await symlink(join(at, "nowhere"), index, "junction");
      const behindLink = await heldIn(at);
      await assert.rejects(reopened(inFolder()), {
        code: "unreadable-path",
        message: /^sealed\/index is, or lies behind, a link/,
      });
      assert.deepEqual(await heldIn(at), behindLink, "behind a link");
      await rm(index);
      await writeFile(index, "");
      const behindFile = await heldIn(at);
      assert.match(
        await outcomeOf(reopened(inFolder())),
        /^refused: a file is at sealed\/index, where the pod keeps a folder/,
      );
      assert.deepEqual(await heldIn(at), behindFile, "behind a file");
      await rm(index);
      await mkdir(join(index, "1"), { recursive: true });

      // As an earlier runtime left it, which claimed the pod and wrote its 1.3 header before it met the folder.
      const header = text(await files.read(HEADER))
        .replace('"version": "1.2"', '"version": "1.3"')
        .replace('"resourceFormat": 2', '"resourceFormat": 3');
      await files.write(HEADER, encoded(header));
      await files.write(UPGRADE_CLAIM, await sealedClaim(key, 0, 2));
      const claimed = await heldIn(at);
      assert.match(await outcomeOf(reopened(files)), refused);
      assert.deepEqual(await heldIn(at), claimed, "with a claim left");
      await rm(join(at, SEALED_INDEX, "1"), { recursive: true });
      assert.deepEqual(await readAs(await reopened(files)), WRITTEN);
    });

    it("refuses a pod in a browser's database with something that is no file at the claim's path, or at its first index's, changing nothing", async () => {
      for (const path of [UPGRADE_CLAIM, `${SEALED_INDEX}/1`])
        for (const value of ["no file's bytes", undefined]) {
          const held = new Map<string, unknown>();
          const files = await databaseOver(held);
          await earlierPod(files);
          held.set(path, value);
          const before = [...held];
          await assert.rejects(
            reopened(files),
            path === UPGRADE_CLAIM
              ? {
                  code: "unreadable-path",
                  message: /^something that is no file/,
                }
              : Refusal,
          );
          assert.deepEqual([...held], before, path);
        }
    });

    it("refuses a 1.2 pod whose claim can be neither made nor read, or not taken over, or whose index can be neither written nor found, rather than try without end", async () => {
      const outcomes: string[] = [];
      for (const [taken, claimed] of [
        [UPGRADE_CLAIM, false],
        [UPGRADE_CLAIM, true],
        [`${SEALED_INDEX}/1`, false],
      ] as const) {
        const memory = new MemoryFiles("urn:test:pod/");
        const key = await earlierPod(memory);
        if (claimed)
          await memory.write(UPGRADE_CLAIM, await sealedClaim(key, 0));
        const files: Files = {
          ...inPlace(memory),
          writeNew: async (path, bytes) =>
            path !== taken && memory.writeNew(path, bytes),
          replace: async (path, bytes, holds) =>
            path !== UPGRADE_CLAIM && memory.replace(path, bytes, holds),
        };
        outcomes.push(await outcomeOf(reopened(files, { claimHolds: 0 })));
        if (taken !== UPGRADE_CLAIM) {
          assert.match(outcomes.at(-1) ?? "", /No record was lost: .* 1\.3,/);
          assert.equal(await versionIn(memory), "1.3");
        }
        const resumed = await reopened(memory, { claimHolds: 0 });
        assert.deepEqual(await readAs(resumed), WRITTEN);
      }
      assert.deepEqual(
        outcomes.map((outcome) => outcome.slice(0, 50)),
        [
          "refused: the pod's upgrade to 1.3 could not be cla",
          "refused: the pod's upgrade to 1.3 could not be cla",
          "refused: the pod's upgrade to 1.3 did not finish: ",
        ],
      );
    });

    it("is never refused for being overtaken: at six looks at its index in a row, at four takeovers of a claim, at three claims whose winners failed and took them away", async () => {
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

      const stale = new MemoryFiles("urn:test:pod/");
      const key = await earlierPod(stale);
      const claim = () => sealedClaim(key, 0);
      await stale.write(UPGRADE_CLAIM, await claim());
      let lost = 0;
      const takenOver: Files = {
        ...inPlace(stale),
        writeNew: (path, bytes) => stale.writeNew(path, bytes),
        replace: async (path, bytes, holds) => {
          if (lost === 4) return stale.replace(path, bytes, holds);
          lost += 1;
          await stale.write(path, await claim());
          return false;
        },
      };
      const taken = await reopened(takenOver, { claimHolds: 0 });
      assert.equal(lost, 4);
      assert.deepEqual(await readAs(taken), WRITTEN);

      // The pod is whole, or a file of it is damaged, which is what each winner failed on and what is to be told.
      for (const [damaged, outcome] of [
        [false, "done"],
        [true, "changed outside the runtime"],
      ] as const) {
        const earlier = new MemoryFiles("urn:test:pod/");
        await earlierPod(earlier);
        if (damaged) await earlier.write(VIEW, encoded("damaged"));
        let losses = 3;
        const failing: Files = {
          ...inPlace(earlier),
          checkPath: async () => undefined,
          writeNew: async (path, bytes) => {
            if (path !== UPGRADE_CLAIM || losses === 0)
              return earlier.writeNew(path, bytes);
            losses -= 1;
            return false;
          },
        };
        assert.equal(await outcomeOf(reopened(failing)), outcome);
        assert.equal(losses, 0);
      }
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

    it("opens a pod whose claim it lost again and again to openings that each stopped, having waited on each one's claim", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      const key = await earlierPod(memory);
      let losses = 3;
      const files: Files = {
        ...inPlace(memory),
        read: async (path) => {
          const bytes = await memory.read(path);
          if (path === UPGRADE_CLAIM && losses > 0) await memory.remove([path]);
          return bytes;
        },
        writeNew: async (path, bytes) => {
          if (path !== UPGRADE_CLAIM || losses === 0)
            return memory.writeNew(path, bytes);
          losses -= 1;
          await memory.write(path, await sealedClaim(key, Date.now()));
          return false;
        },
      };
      const pod = await reopened(files, { lookEvery: 1, claimHolds: 50 });
      assert.deepEqual(await readAs(pod), WRITTEN);
      assert.equal(losses, 0);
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

    it("refuses a write, as written by another opening since, when that opening removed the write's file and its folder as unnamed between the file's flush and its folder's", async () => {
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
              const run = meanwhile;
              meanwhile = undefined;
              await run?.();
              removed ??=
                run === undefined
                  ? undefined
                  : await stat(folder).then(
                      () => false,
                      () => true,
                    );
              return open(folder, "r");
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

  describe("given a 1.2 pod", () => {
    it("upgrades it to 1.3 in place on its first open: the same files and bytes, none stored under its own path, and no claim left", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      await earlierPod(files);
      const pod = await reopened(files);
      assert.equal(await versionIn(files), "1.3");
      assert.deepEqual(await readAs(pod), WRITTEN);
      const stored = await files.list("");
      for (const [path] of FILES.filter(([path]) => path !== "README.md"))
        assert.ok(!stored.includes(path), path);
      assert.ok(!stored.includes(UPGRADE_CLAIM));
      assert.deepEqual(await readAs(await reopened(files)), WRITTEN);
    });

    it("leaves a pod that opens with the same files, as 1.2 until the 1.3 header is written, wherever the upgrade stopped, and wherever the upgrade that resumed it stopped again", async () => {
      const upgraded = async (first: number, second: number) => {
        const files = new StoppingFiles();
        await earlierPod(files.memory);
        files.stopAt = first;
        await reopened(files).catch(() => undefined);
        const version = await versionIn(files);
        files.restart();
        const resumed = files.changes.length;
        if (second > 0) {
          files.stopAt = resumed + second;
          await reopened(files, { claimHolds: 0 }).catch(() => undefined);
          files.restart();
        }
        return { files, version, resumed };
      };
      const whole = new StoppingFiles();
      await earlierPod(whole.memory);
      await reopened(whole);
      const steps = whole.changes.length;
      assert.ok(steps >= 5, whole.changes.join("\n"));
      const seen = new Set<string>();
      for (let first = 1; first <= steps; first++) {
        const { files: dry, resumed } = await upgraded(first, 0);
        await reopened(dry, { claimHolds: 0 });
        const again = dry.changes.length - resumed;
        for (let second = 0; second <= again; second++) {
          const { files, version } = await upgraded(first, second);
          seen.add(version);
          const stopped = `stopped at ${whole.changes[first - 1]}, then at change ${second} of the resume`;
          const opened = await reopened(files, { claimHolds: 0 });
          assert.deepEqual(await readAs(opened), WRITTEN, stopped);
          assert.equal(await versionIn(files), "1.3", stopped);
          const stored = await files.memory.list("");
          for (const path of [UPGRADE_CLAIM, ...FILES.map(([path]) => path)])
            assert.equal(
              stored.includes(path),
              path === "README.md",
              `${stopped}: ${path}`,
            );
        }
      }
      assert.deepEqual([...seen].sort(), ["1.2", "1.3"]);
    });

    it("states the file count in the claim a stop before the index leaves, though a renewal that began before the count was set lands after it", async () => {
      mock.timers.enable({ apis: ["setInterval"] });
      try {
        const memory = new MemoryFiles("urn:test:pod/");
        const key = await earlierPod(memory);
        let ticked = false;
        let held: Promise<void> | undefined;
        let release = () => {};
        const files: Files = {
          iri: memory.iri,
          read: async (path) => {
            if (!ticked && FILES.some(([earlier]) => earlier === path)) {
              ticked = true;
              mock.timers.tick(5000);
            }
            return memory.read(path);
          },
          write: async (path, bytes) => {
            if (
              path === UPGRADE_CLAIM &&
              held === undefined &&
              !/; \d+ files/.test(await claimSays(key, bytes))
            ) {
              held = new Promise<void>((resolve) => {
                release = resolve;
                setTimeout(resolve, 100);
              });
              await held;
            }
            return memory.write(path, bytes);
          },
          writeNew: async (path, bytes) => {
            if (path.startsWith(`${SEALED_INDEX}/`)) {
              release();
              throw new Error("stopped before the index");
            }
            return memory.writeNew(path, bytes);
          },
          replace: (path, bytes, holds) => memory.replace(path, bytes, holds),
          remove: (paths) => memory.remove(paths),
          list: (folder) => memory.list(folder),
        };
        await assert.rejects(reopened(files), /stopped before the index/);
        assert.ok(held !== undefined, "a renewal without the count was slow");
        assert.equal(await versionIn(memory), "1.3");
        const resumed = await reopened(memory, { claimHolds: 0 });
        assert.deepEqual(await readAs(resumed), WRITTEN);
      } finally {
        mock.timers.reset();
      }
    });

    /** How a step fails: before it lands; after, or after with its path and any folder unreadable from then on; or after, a write saying that it was refused. */
    const FAILS = ["before", "after", "unread", "denied"] as const;

    /** The files, with the change numbered `at` failing so, and with every one after it when `lasting`; `changes` names each. */
    function failing(
      memory: MemoryFiles,
      at = Infinity,
      how: (typeof FAILS)[number] = "before",
      lasting = false,
    ) {
      const changes: string[] = [];
      const step = async <T>(what: string, run: () => Promise<T>) => {
        changes.push(what);
        const failed = new Error(`EIO: ${what}`);
        if (lasting && changes.length > at) throw failed;
        if (changes.length !== at) return run();
        if (how === "before") throw failed;
        const done = await run();
        if (how === "denied" && done === true) return false as T;
        if (how === "unread") unread = what.split(" ")[1];
        throw failed;
      };
      let unread: string | undefined;
      const files: Files = {
        iri: memory.iri,
        read: async (path) => {
          if (path === unread) throw new Error("EIO: read");
          return memory.read(path);
        },
        list: async (folder) => {
          if (unread !== undefined) throw new Error("EIO: list");
          return memory.list(folder);
        },
        write: (path, bytes) =>
          step(`write ${path}`, () => memory.write(path, bytes)),
        writeFlushed: (path, bytes) =>
          step(`writeFlushed ${path}`, () => memory.write(path, bytes)),
        writeNew: (path, bytes) =>
          step(`writeNew ${path}`, () => memory.writeNew(path, bytes)),
        replace: (path, bytes, holds) =>
          step(`replace ${path}`, () => memory.replace(path, bytes, holds)),
        flush: (paths) => step(`flush ${paths.length}`, async () => undefined),
        remove: async (paths) => {
          for (const path of paths)
            await step(`remove ${path}`, () => memory.remove([path]));
        },
      };
      return { files, changes };
    }

    it("leaves a pod the next opening opens, whichever step of an upgrade fails, before it lands or after, once or for good, on a 1.2 pod and on one whose upgrade stopped", async () => {
      const open = (files: Files) => reopened(files, { claimHolds: 0 });
      const copyOf = async (memory: MemoryFiles) => {
        const copy = new MemoryFiles(memory.iri);
        for (const path of await memory.list(""))
          await copy.write(path, (await memory.read(path))!);
        return copy;
      };
      const earlier = new MemoryFiles("urn:test:pod/");
      await earlierPod(earlier);
      /** The pod as an upgrade that stopped for good once it had written the path left it. */
      const stoppedAt = async (path: string) => {
        const whole = failing(await copyOf(earlier));
        await open(whole.files);
        const at =
          whole.changes.findIndex((what) => what.endsWith(` ${path}`)) + 1;
        assert.ok(at > 0, whole.changes.join("\n"));
        const memory = await copyOf(earlier);
        const { files } = failing(memory, at, "after", true);
        await open(files).catch(() => undefined);
        return memory;
      };
      const lost: string[] = [];
      let cells = 0;
      for (const [start, pod] of [
        ["a 1.2 pod", earlier],
        ["its header written", await stoppedAt(HEADER)],
        ["its index written", await stoppedAt(`${SEALED_INDEX}/1`)],
      ] as const) {
        const whole = failing(await copyOf(pod));
        await open(whole.files);
        for (const [at, what] of whole.changes.entries())
          for (const how of FAILS)
            for (const lasting of [false, true]) {
              if (how === "denied" && !/^(writeNew|replace) /.test(what))
                continue;
              cells += 1;
              const memory = await copyOf(pod);
              const { files } = failing(memory, at + 1, how, lasting);
              await open(files).catch(() => undefined);
              const next = await open(memory).then(
                async (opened) =>
                  (await readAs(opened)).join() === WRITTEN.join() &&
                  (await memory.read(UPGRADE_CLAIM)) === undefined
                    ? ""
                    : "opens otherwise",
                (error: Error) => error.message,
              );
              if (next !== "")
                lost.push(
                  `${start}, ${what} fails ${how}${lasting ? " for good" : ""}: ${next}`,
                );
            }
      }
      assert.deepEqual(lost, []);
      assert.ok(cells > 100, `${cells} cells`);
    });

    it("leaves a pod the next opening opens, whatever step of an upgrade the power is lost at", async () => {
      const upgraded = async (from: Files, cutAt = Infinity) => {
        const files = new PowerCut();
        for (const path of await from.list(""))
          await files.write(path, (await from.read(path))!);
        files.arm();
        files.cutAt = cutAt;
        await reopened(files, { claimHolds: 0 }).catch(() => undefined);
        return files;
      };
      const earlier = new MemoryFiles("urn:test:pod/");
      await earlierPod(earlier);
      /** The pod as the first cut that left it a 1.3 header, and no index yet, left it. */
      const half = async () => {
        const { steps } = await upgraded(earlier);
        for (let cutAt = 1; cutAt <= steps; cutAt++) {
          const disk = await (await upgraded(earlier, cutAt)).crashed("absent");
          if ((await versionIn(disk)) === "1.3") return disk;
        }
        return assert.fail("no cut leaves a header that says 1.3");
      };
      for (const start of [earlier, await half()]) {
        const { steps } = await upgraded(start);
        assert.ok(steps > 5, `${steps} steps`);
        for (const loose of ["absent", "empty"] as const)
          for (let cutAt = 1; cutAt <= steps; cutAt++) {
            const disk = await (await upgraded(start, cutAt)).crashed(loose);
            const pod = await reopened(disk, { claimHolds: 0 });
            const at = `${await versionIn(start)}, ${loose}, ${cutAt}`;
            assert.deepEqual(await readAs(pod), WRITTEN, at);
          }
      }
    });

    it("resumes an upgrade whose header was written and whose folder then failed to flush, which had its claim taken away, and tells a change of its unlock methods to open the pod first", async () => {
      const at = join(folders, "header-not-flushed");
      await earlierPod(new FolderFiles(at));
      const files = new FolderFiles(at, undefined, {
        platform: "linux",
        fs: {
          openFolder: async (folder) => {
            if (folder.endsWith("settings"))
              throw Object.assign(new Error("EIO: fsync"), { code: "EIO" });
            return unflushed();
          },
        },
      });
      await assert.rejects(reopened(files), /EIO/);
      const whole = new FolderFiles(at);
      assert.equal(await versionIn(whole), "1.3");
      const header = (await whole.read(HEADER))!;
      await assert.rejects(
        changedHeader(whole, header, SECRET, { add: "more words" }, derive),
        { code: "earlier-version" },
      );
      const pod = await reopened(whole, { claimHolds: 0 });
      assert.deepEqual(await readAs(pod), WRITTEN);
    });

    it("leaves the claim of another opening that took over from it, when it fails", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      const key = await earlierPod(memory);
      const theirs = await sealedClaim(key, Date.now());
      const files: Files = {
        ...inPlace(memory),
        writeNew: (path, bytes) => memory.writeNew(path, bytes),
        read: async (path) => {
          if (path !== VIEW) return memory.read(path);
          await memory.write(UPGRADE_CLAIM, theirs);
          throw new Error("EIO: read");
        },
      };
      await assert.rejects(reopened(files), /EIO/);
      assert.deepEqual(await memory.read(UPGRADE_CLAIM), theirs);
    });

    it("leaves the header as it is, when another opening finished the upgrade and had the pod's words changed while this one was about to write its own", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      await earlierPod(memory);
      let meanwhile: (() => Promise<void>) | undefined = async () => {
        await reopened(memory, { claimHolds: 0 });
        const held = (await memory.read(HEADER))!;
        const { bytes } = await changedHeader(
          memory,
          held,
          SECRET,
          { replace: unlockMethods(held)[0]!.id!, with: "new words" },
          derive,
        );
        await replaceHeader(memory, held, bytes);
      };
      const first = async (path: string) => {
        if (path !== HEADER) return;
        const run = meanwhile;
        meanwhile = undefined;
        await run?.();
      };
      const slow: Files = {
        ...inPlace(memory),
        writeNew: (path, bytes) => memory.writeNew(path, bytes),
        write: async (path, bytes) => {
          await first(path);
          return memory.write(path, bytes);
        },
        replace: async (path, bytes, holds) => {
          await first(path);
          return memory.replace(path, bytes, holds);
        },
      };
      assert.match(await outcomeOf(reopened(slow)), /open it again/);
      assert.equal(meanwhile, undefined);
      const key = await openHeader(
        (await memory.read(HEADER))!,
        "new words",
        derive,
      );
      const index = await SealedIndex.open(memory, key);
      const pod = new EncryptedFiles(memory, index.key, { index });
      assert.deepEqual(await readAs(pod), WRITTEN);
    });

    it("upgrades it once when two openings race, and opens it for both", async () => {
      const files = new StoppingFiles();
      await earlierPod(files.memory);
      const [one, other] = await Promise.all([
        reopened(files, { lookEvery: 5 }),
        reopened(files, { lookEvery: 5 }),
      ]);
      assert.deepEqual(await readAs(one), WRITTEN);
      assert.deepEqual(await readAs(other), WRITTEN);
      assert.equal(files.indexWrites(), 1, files.changes.join("\n"));
      assert.equal(files.count(HEADER), 1);
    });

    it("waits on another opening's claim while it holds, and takes over one it has held too long", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const key = await earlierPod(files);
      await files.write(UPGRADE_CLAIM, await sealedClaim(key, Date.now()));
      const waited = await Promise.race([
        reopened(files, { lookEvery: 5 }).then(() => "opened"),
        new Promise((resolve) => setTimeout(() => resolve("waiting"), 200)),
      ]);
      assert.equal(waited, "waiting");
      await reopened(files, { claimHolds: 0 });
      assert.equal(await versionIn(files), "1.3");
    });

    it("upgrades a pod holding files at no path the layout uses that do not open, and leaves them where they are", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      await earlierPod(files);
      await files.write(".DS_Store", encoded("by the system"));
      await files.write("notes/mine.txt", encoded("by the person"));
      const pod = await reopened(files, { laidOut });
      assert.equal(await versionIn(files), "1.3");
      assert.deepEqual(await readAs(pod), WRITTEN);
      assert.equal(text(await files.read(".DS_Store")), "by the system");
      assert.equal(text(await files.read("notes/mine.txt")), "by the person");
    });

    it("refuses with `changed outside the runtime` a pod holding a file at a path the layout uses that does not open, and leaves it a whole 1.2 pod with no claim", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      await earlierPod(files);
      await files.write(
        "clinical/medications/aa/aa00.ttl",
        encoded("<#x> a <#Medication> ."),
      );
      const held = await files.list("");
      assert.equal(
        await outcomeOf(reopened(files, { laidOut })),
        "changed outside the runtime",
      );
      assert.equal(await versionIn(files), "1.2");
      assert.deepEqual(await files.list(""), held);
    });
  });
});

/** A new 1.3 pod in the files, holding `count` records written in one `writeAll`: its index is as long as its files are many. */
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

const NOTES = (count: number) =>
  Array.from({ length: count }, (_, n) => `notes/${n}.ttl`);

/** `text` sealed as an index of a runtime before the append-only one sealed it: bound to `cascade-pod-index`, `3`. */
async function earlierIndex(key: PodKey, plain: string): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: new Uint8Array([
        ...encoded("cascade-pod-index"),
        0,
        ...encoded("3"),
      ]),
    },
    key.key,
    encoded(plain),
  );
  return new Uint8Array([...iv, ...new Uint8Array(sealed)]);
}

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
        203,
        "the file written twice is stored once",
      );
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
        201,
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
          await pod.write("notes/0.ttl", encoded("<#n0> <#b> <#d> ."));
        });
      const probe = new StoppingFiles();
      const { pod: whole } = await longPod(probe, 200);
      const before = probe.changes.length;
      await call(whole);
      const steps = probe.changes.length - before;
      assert.ok(steps >= 6, probe.changes.slice(before).join("\n"));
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
        assert.equal(
          (await keyed(files, key)).length,
          notes.length === 0 ? 202 : 205,
          `stopped at ${stop}: what the stop left is removed`,
        );
      }
      assert.ok(held.includes("none") && held.includes("all"), held.join(" "));
    });

    it("keeps every earlier commit, ignoring the last delta, when it is cut at any byte of it, on files with no `writeNew`, and writes on from there", async () => {
      const fresh = async () => {
        const files = inPlace(new MemoryFiles("urn:test:pod/"));
        const { pod, key } = await longPod(files, 200);
        for (let n = 0; n < 3; n++) await pod.write(...note(n));
        const [path, delta] = await storedIndex(files);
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

    it("opens a pod with no mark, as a pod written by another implementation has none, and marks it with its next commit", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const { pod, key } = await longPod(files, 200);
      await pod.write(...note(0));
      const mark = await markName(key);
      await files.remove([mark]);
      const again = await reopened(files);
      assert.deepEqual(await again.list("notes"), NOTES(1));
      await again.write(...note(1));
      assert.ok((await files.list("sealed")).includes(mark));
      assert.deepEqual(await (await reopened(files)).list("notes"), NOTES(2));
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

    it("refuses a pod whose index is of an earlier version, with a message that says to import its records again", async () => {
      const files = new MemoryFiles("urn:test:pod/");
      const made = await newHeader(SECRET, derive);
      assert.ok(await madeNewPod(files, made));
      await files.write(
        `${SEALED_INDEX}/0`,
        await earlierIndex(made.key, '{"counter":0,"files":[]}'),
      );
      await assert.rejects(
        reopened(files),
        (error) =>
          error instanceof Unopened &&
          error.outcome === "unsupported version" &&
          /import/i.test(error.message),
      );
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
  ...encoded("4"),
]);

/** Writes, by WebCrypto alone, the pod's next index: what its latest one states, a whole one, as `change` makes it. */
async function restated(
  files: Files,
  key: PodKey,
  change: (stated: Stated) => string | Stated | Promise<Stated>,
): Promise<void> {
  const [, bytes] = await storedIndex(files);
  const gcm = (iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM",
    iv,
    additionalData: INDEX_BOUND,
  });
  const stated = JSON.parse(
    text(
      new Uint8Array(
        await crypto.subtle.decrypt(
          gcm(new Uint8Array(bytes.subarray(0, 12))),
          key.key,
          new Uint8Array(bytes.subarray(12)),
        ),
      ),
    ),
  ) as Stated;
  stated.counter += 1;
  const { counter } = stated;
  const next = await change(stated);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    gcm(iv),
    key.key,
    encoded(typeof next === "string" ? next : JSON.stringify(next)),
  );
  await files.write(
    `${SEALED_INDEX}/${counter}`,
    new Uint8Array([...iv, ...new Uint8Array(sealed)]),
  );
}

const PACK = `sealed/${"ab".repeat(32).replace("ab", "ab/")}`;

/** Three notes of one length held in one pack, put there by hand; and the rows that name them, in order. */
async function packedPod() {
  const files = new MemoryFiles("urn:test:pod/");
  const made = await newHeader(SECRET, derive);
  assert.ok(await madeNewPod(files, made));
  const { key } = made;
  await (await reopened(files)).writeAll([note(0), note(1), note(2)]);
  const rows: [string, number, string, number, number][] = [];
  await restated(files, key, async (stated) => {
    const sealings: Uint8Array[] = [];
    let offset = 0;
    for (const [path, name, tag] of stated.files as string[][]) {
      const at = `sealed/${name?.slice(0, 2)}/${name?.slice(2)}`;
      const sealing = (await files.read(at)) ?? new Uint8Array();
      await files.remove([at]);
      sealings.push(sealing);
      rows.push([path ?? "", 0, tag ?? "", offset, sealing.length]);
      offset += sealing.length;
    }
    await files.write(PACK, Buffer.concat(sealings));
    return { ...stated, packs: ["ab".repeat(32)], files: rows };
  });
  return { files, key, rows, pack: PACK };
}

/** A pack holds many files' sealings end to end, each sealed as one stored alone is; the index says where each one is. */
describe("Reading files held in a pack · SealedIndex, EncryptedFiles", () => {
  it("reads a file by one read of its own bytes, and, on files that can read no part of a file, reads the pack once for all of them", async () => {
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
        const { files, rows, pack } = await packedPod();
        const bytes = (await files.read(pack)) ?? new Uint8Array();
        await files.write(pack, change(bytes, rows[0]?.[4] ?? 0));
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
          /notes\/\d\.ttl is missing/.test(error.message),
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

  it("opens, whatever step of a write call or a compaction the power is lost at, with every call that finished, the call that did not whole or not there, and writes on", () =>
    opensAtEveryCut((files) => files));

  it("does so for a pod held through ArchivedFiles, which flushes a commit's sealed files before the index that names them", async () => {
    const layout = await vocabularyLayout();
    await opensAtEveryCut((files) => archivedFiles(files, layout));
  });
});
