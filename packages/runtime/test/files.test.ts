import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  mkdir,
  mkdtemp,
  type FileHandle,
  open as openFile,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative as relativePath } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { after, before, describe, it, mock } from "node:test";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { runInNewContext } from "node:vm";
import { ExportedFiles, folderOf, MemoryFiles } from "../src/files.js";
import { Refusal, UnreadablePath } from "../src/refusal.js";
import {
  type FolderPack,
  packFolder,
  unpackFolder,
} from "../src/folder-pack.js";
import { FolderFiles } from "../src/node/folder-files.js";
import { FetchedFiles } from "../src/web/fetched-files.js";
import { got, type Kept, kept } from "./kept.js";

const POD = "https://pod.example/";
const text = (bytes: Uint8Array | undefined): string | undefined =>
  bytes && new TextDecoder().decode(bytes);
const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

/**
 * The runtime reaches everything it reads or writes, a pod, the vocabulary, an export, through `Files`: bytes by a path
 * under one root, or by the IRI that path has. The same calls work over memory, over a folder on disk and over the files
 * an app holds, and none reaches outside its root.
 */
describe("Reading and writing files by path · Files, MemoryFiles, FolderFiles, ExportedFiles", () => {
  /**
   * Each leaf runs over both kinds, naming the kind in the message. Each holds `subject/7c/a.ttl`, written by path,
   * `records/b.ttl`, written by IRI, and `records/long.ttl` (`0123456789`); no leaf writes a file.
   */
  describe("given files in memory, and given a folder on disk", () => {
    let folder: string;
    let kinds: [string, MemoryFiles | FolderFiles][];

    before(async () => {
      folder = await mkdtemp(join(tmpdir(), "files-"));
      kinds = [
        ["memory", new MemoryFiles(POD)],
        ["folder", new FolderFiles(folder, POD)],
      ];
      for (const [, files] of kinds) {
        await files.write("subject/7c/a.ttl", bytes("a"));
        await files.write(`${POD}records/b.ttl`, bytes("b"));
        await files.write("records/long.ttl", bytes("0123456789"));
      }
    });

    after(() => rm(folder, { recursive: true, force: true }));

    it("reads what was written, by its path and by its IRI", async () => {
      for (const [kind, files] of kinds) {
        assert.equal(
          text(await files.read(`${POD}subject/7c/a.ttl`)),
          "a",
          kind,
        );
        assert.equal(text(await files.read("records/b.ttl")), "b", kind);
      }
    });

    it("returns undefined for a file that is not there, for a folder, and for a path below a file", async () => {
      for (const [kind, files] of kinds) {
        for (const nothing of [
          "records/none.ttl",
          "records/b.ttl/export.xml",
          "records",
        ])
          assert.equal(
            await files.read(nothing),
            undefined,
            `${kind} ${nothing}`,
          );
        assert.equal(
          await files.readRange("records/none.ttl", 0, 1),
          undefined,
          kind,
        );
      }
    });

    it("lists the files under a folder by path, in order, and none for a file or for a folder that is not there", async () => {
      for (const [kind, files] of kinds) {
        assert.deepEqual(
          await files.list(""),
          ["records/b.ttl", "records/long.ttl", "subject/7c/a.ttl"],
          kind,
        );
        assert.deepEqual(
          await files.list("subject"),
          ["subject/7c/a.ttl"],
          kind,
        );
        assert.deepEqual(await files.list("records/b.ttl"), [], kind);
        assert.deepEqual(await files.list("nowhere"), [], kind);
      }
    });

    it("lists a folder's files sorted by code unit, under a folder by its path and its IRI, with no file being written and nothing for an empty folder, whether or not it refuses links", async () => {
      const tricky = await mkdtemp(join(tmpdir(), "files-sort-"));
      try {
        const writer = new FolderFiles(tricky, POD);
        for (const path of [
          "a.ttl",
          "a/b.ttl",
          "a/c/d.ttl",
          "a-b/c.ttl",
          "B/e.ttl",
        ])
          await writer.write(path, bytes(path));
        await mkdir(join(tricky, "z", "y"), { recursive: true });
        await writeFile(join(tricky, "a", "b.ttl.123.4.writing"), "partial");
        for (const refuseLinks of [false, true]) {
          const files = new FolderFiles(tricky, POD, { refuseLinks });
          const kind = `refuseLinks ${refuseLinks}`;
          assert.deepEqual(
            await files.list(""),
            ["B/e.ttl", "a-b/c.ttl", "a.ttl", "a/b.ttl", "a/c/d.ttl"],
            kind,
          );
          assert.deepEqual(
            await files.list("a"),
            ["a/b.ttl", "a/c/d.ttl"],
            kind,
          );
          assert.deepEqual(await files.list(`${POD}a/c`), ["a/c/d.ttl"], kind);
          assert.deepEqual(await files.list("z/y"), [], kind);
          assert.deepEqual(await files.list("z"), [], kind);
        }
      } finally {
        await rm(tricky, { recursive: true, force: true });
      }
    });

    it("returns from `readRange()` the bytes asked for, counted from the end for a negative start, and never more than the file holds", async () => {
      for (const [kind, files] of kinds)
        for (const [start, length, expected] of [
          [0, 3, "012"],
          [-2, 2, "89"],
          [-20, 3, "012"],
          [8, 5, "89"],
          [10, 5, ""],
        ] as const)
          assert.equal(
            text(await files.readRange("records/long.ttl", start, length)),
            expected,
            `${kind} ${start} ${length}`,
          );
    });

    it("rejects a read of a path outside its root", async () => {
      for (const [kind, files] of kinds)
        for (const outside of [
          "https://elsewhere.example/a.ttl",
          "../a.ttl",
          "/a.ttl",
        ])
          await assert.rejects(
            files.read(outside),
            /is not a path under/,
            `${kind} ${outside}`,
          );
    });

    it("rejects a write, a `list()` and a ranged read outside its root", async () => {
      for (const [kind, files] of kinds) {
        await assert.rejects(
          files.write("../a.ttl", bytes("x")),
          /is not a path under/,
          `${kind} write`,
        );
        await assert.rejects(
          files.list(".."),
          /is not a path under/,
          `${kind} list`,
        );
        await assert.rejects(
          files.readRange("../a.ttl", 0, 1),
          /is not a path under/,
          `${kind} readRange`,
        );
      }
    });
  });

  describe("given a folder on disk, writing a file only where none is, flushing, and reading a file another process is removing", () => {
    let folder: string;
    before(async () => {
      folder = await mkdtemp(join(tmpdir(), "files-"));
    });
    after(() => rm(folder, { recursive: true, force: true }));

    it("writes a file only where none is, refusing what is no file there, with its bytes flushed when asked, and flushes files already written, passing over one that is gone", async () => {
      const files = new FolderFiles(folder, POD);
      assert.equal(await files.writeNew("flushed/one", bytes("1"), true), true);
      assert.equal(
        await files.writeNew("flushed/one", bytes("2"), true),
        false,
      );
      await mkdir(join(folder, "flushed", "folder"));
      const nowhere = join(folder, "nowhere");
      await symlink(nowhere, join(folder, "flushed", "link"), "junction");
      for (const [path, what] of [
        ["flushed/folder", "a folder is at flushed/folder"],
        ["flushed/link", "a link is at flushed/link"],
      ] as const) {
        const refused = (error: unknown) =>
          error instanceof UnreadablePath &&
          error.code === "unreadable-path" &&
          error.message.startsWith(what);
        assert.equal(await files.read(path), undefined, path);
        await assert.rejects(files.writeNew(path, bytes("2")), refused, path);
        await assert.rejects(files.checkPath(path), refused, path);
      }
      await assert.rejects(
        files.checkPath("flushed/one/more/yet"),
        /^Refusal: a file is at flushed\/one, where the pod keeps a folder/,
      );
      await files.checkPath("flushed/one");
      await files.checkPath("flushed/none");
      await files.write("flushed/two", bytes("2"));
      const fs = createRequire(import.meta.url)("node:fs/promises") as {
        open: (path: string, flags: unknown) => Promise<unknown>;
      };
      const { open } = fs;
      const opened: unknown[] = [];
      const opening = mock.method(
        fs,
        "open",
        async (path: string, flags: unknown) => {
          if (path.endsWith("two")) opened.push(flags);
          return open(path, flags);
        },
      );
      syncBuiltinESMExports();
      try {
        await files.flush(["flushed/two", "flushed/gone", "flushed/one"]);
      } finally {
        opening.mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual(opened, ["r+"], "open for writing as it is flushed");
      assert.equal(text(await files.read("flushed/one")), "1");
      assert.equal(text(await files.read("flushed/two")), "2");
    });

    it("reads again a file that Windows refuses with EPERM or EBUSY while another process removes or holds it, and reads it absent once it is gone", async () => {
      const files = new FolderFiles(folder, POD);
      await files.write("held/file", bytes("held"));
      const fs = createRequire(import.meta.url)("node:fs/promises") as {
        readFile: (...args: unknown[]) => Promise<Uint8Array>;
      };
      const real = fs.readFile;
      let refused = 0;
      const reading = mock.method(
        fs,
        "readFile",
        async (...args: unknown[]) => {
          if (String(args[0]).includes("held") && refused < 3) {
            refused += 1;
            throw Object.assign(new Error("EPERM: operation not permitted"), {
              code: refused === 2 ? "EBUSY" : "EPERM",
            });
          }
          return real.apply(fs, args);
        },
      );
      syncBuiltinESMExports();
      try {
        assert.equal(text(await files.read("held/file")), "held");
        assert.equal(refused, 3);
      } finally {
        reading.mock.restore();
        syncBuiltinESMExports();
      }
    });
  });

  describe("folderOf(path)", () => {
    it("returns the folder a path is in, and an empty string for a file at the root", () => {
      assert.equal(
        folderOf("runtime/vectors/arrivals/story.json"),
        "runtime/vectors/arrivals",
      );
      assert.equal(folderOf("story.json"), "");
    });
  });

  /**
   * A reader of `held.json` must see a whole version of it while it is written again. Eight readers read it and list the
   * folder as it is written 40 times, with versions of 50 kB and 100 kB. Another program's file, `held.json.notmine.writing`,
   * is in the folder from the start.
   */
  describe("given a folder on disk whose file is written 40 times while eight readers read it and list the folder", () => {
    const VERSIONS = [1, 2].map((n) =>
      JSON.stringify({ n, rows: "x".repeat(n * 50_000) }),
    );
    let folder: string;
    let outcome: Kept<{
      seen: Set<string | undefined>;
      listed: Set<string>;
    }>;

    before(async () => {
      folder = await mkdtemp(join(tmpdir(), "files-"));
      outcome = await kept(async () => {
        const files = new FolderFiles(folder, POD);
        await files.write("held.json", bytes(VERSIONS[0] ?? ""));
        let writing = true;
        const writer = (async () => {
          try {
            for (let time = 0; time < 40; time += 1)
              await files.write("held.json", bytes(VERSIONS[time % 2] ?? ""));
          } finally {
            writing = false;
          }
        })();
        await files.write("held.json.notmine.writing", new Uint8Array());
        const seen = new Set<string | undefined>();
        const listed = new Set<string>();
        const readers = [1, 1, 1, 1, 0, 0, 0, 0].map(async (pause) => {
          while (writing) {
            seen.add(text(await files.read("held.json")));
            for (const path of await files.list("")) listed.add(path);
            if (pause)
              await new Promise((resolve) => setTimeout(resolve, pause));
          }
        });
        await Promise.all([writer, ...readers]);
        return { seen, listed };
      });
    });

    after(() => rm(folder, { recursive: true, force: true }));

    it("returns to every read the whole of one version of the file or the whole of the other", () => {
      const { seen } = got(outcome);
      assert.ok(seen.size > 0, "no reader read the file");
      for (const read of seen)
        assert.ok(VERSIONS.includes(read ?? ""), "a read was cut short");
    });

    it("lists no file that is half written", () => {
      const { listed } = got(outcome);
      assert.ok(listed.has("held.json"), "no listing held the file");
      assert.deepEqual(
        [...listed].filter(
          (path) =>
            path !== "held.json" && path !== "held.json.notmine.writing",
        ),
        [],
      );
    });

    it("lists another program's file whose name ends as a half-written file's does", () => {
      assert.ok(got(outcome).listed.has("held.json.notmine.writing"));
    });
  });

  /** Node 24.22 refuses `fsync` on any open handle to a process started with `--permission`, which a flushed write must still survive whole. */
  describe("when Node's permission model is on", () => {
    it("writes a flushed file whole", async () => {
      const folder = await mkdtemp(join(tmpdir(), "permitted-"));
      try {
        const runtime = fileURLToPath(new URL("../../", import.meta.url));
        const script = `
          import { FolderFiles } from ${JSON.stringify(new URL("../src/node/folder-files.js", import.meta.url).href)};
          await new FolderFiles(process.argv[1]).writeFlushed("a/held.json", new TextEncoder().encode("whole"));
        `;
        await promisify(execFile)(process.execPath, [
          "--permission",
          `--allow-fs-read=${runtime}`,
          `--allow-fs-read=${folder}`,
          `--allow-fs-write=${folder}`,
          "--input-type=module",
          "--eval",
          script,
          folder,
        ]);
        assert.equal(
          await readFile(join(folder, "a", "held.json"), "utf8"),
          "whole",
        );
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });
  });

  /**
   * What a flushed write asks of the system, in order, on a folder that is a Windows one, one that is not, and one run
   * under the permission model; each call to `open`, `link` and `rename`, and each `fsync`, recorded, and a flush of the
   * folder made to fail with a code when asked.
   */
  describe("when a flushed write makes its name last", () => {
    type Calls = Record<string, (...args: unknown[]) => Promise<unknown>>;
    let folder: string;
    before(async () => {
      folder = await mkdtemp(join(tmpdir(), "named-"));
    });
    after(() => rm(folder, { recursive: true, force: true }));

    async function traced(
      options: { platform: NodeJS.Platform; permitted?: boolean },
      folderFails: string | undefined,
      doing: (files: FolderFiles) => Promise<unknown>,
    ): Promise<{ events: string[]; failure: unknown }> {
      const fs = createRequire(import.meta.url)("node:fs/promises") as Calls;
      const events: string[] = [];
      const [open, link, rename] = [fs.open, fs.link, fs.rename] as [
        NonNullable<Calls[string]>,
        NonNullable<Calls[string]>,
        NonNullable<Calls[string]>,
      ];
      const sub = join(folder, "w");
      const label = (path: string) =>
        path.endsWith(".writing") ? "temp" : "file";
      const opening = mock.method(fs, "open", async (...args: unknown[]) => {
        const path = String(args[0]);
        if (path === sub) {
          events.push(`open folder ${String(args[1])}`);
          return {
            sync: async () => {
              events.push("sync folder");
              if (folderFails !== undefined)
                throw Object.assign(new Error(folderFails), {
                  code: folderFails,
                });
            },
            close: async () => undefined,
          };
        }
        const handle = (await open(...args)) as {
          sync: () => Promise<void>;
        };
        events.push(`open ${label(path)} ${String(args[1])}`);
        const sync = handle.sync.bind(handle);
        handle.sync = async () => {
          events.push(`sync ${label(path)}`);
          return sync();
        };
        return handle;
      });
      const linking = mock.method(fs, "link", async (...args: unknown[]) => {
        events.push("link");
        return link(...args);
      });
      const renaming = mock.method(fs, "rename", async (...args: unknown[]) => {
        events.push("rename");
        return rename(...args);
      });
      syncBuiltinESMExports();
      if (options.permitted === true)
        Object.defineProperty(process, "permission", {
          value: {},
          configurable: true,
        });
      try {
        const files = new FolderFiles(folder, POD, {
          platform: options.platform,
        });
        let failure: unknown;
        await doing(files).catch((error: unknown) => {
          failure = error;
        });
        return { events, failure };
      } finally {
        if (options.permitted === true)
          Reflect.deleteProperty(process, "permission");
        for (const mocked of [opening, linking, renaming])
          mocked.mock.restore();
        syncBuiltinESMExports();
      }
    }

    it("flushes the file itself after the link or the rename on Windows, where no folder can be opened for a flush, and opens no folder", async () => {
      const made = await traced(
        { platform: "win32" },
        undefined,
        async (files) => {
          assert.equal(await files.writeNew("w/new", bytes("1"), true), true);
          await files.writeFlushed("w/over", bytes("2"));
        },
      );
      assert.equal(made.failure, undefined);
      assert.deepEqual(made.events, [
        "open temp w",
        "sync temp",
        "link",
        "open file r+",
        "sync file",
        "open temp w",
        "sync temp",
        "rename",
        "open file r+",
        "sync file",
      ]);
    });

    it("flushes the folder after the link or the rename elsewhere", async () => {
      const made = await traced(
        { platform: "linux" },
        undefined,
        async (files) => {
          await files.writeNew("w/new2", bytes("1"), true);
          await files.writeFlushed("w/over2", bytes("2"));
        },
      );
      assert.equal(made.failure, undefined);
      assert.deepEqual(made.events, [
        "open temp w",
        "sync temp",
        "link",
        "open folder r",
        "sync folder",
        "open temp w",
        "sync temp",
        "rename",
        "open folder r",
        "sync folder",
      ]);
    });

    it("flushes, after the first flushed write in new folders, each folder a new one was made in too, once, links refused or not", async () => {
      for (const refuseLinks of [true, false]) {
        const root = await mkdtemp(join(folder, "deep-"));
        const flushed: string[] = [];
        const files = new FolderFiles(root, POD, {
          platform: "linux",
          refuseLinks,
          fs: {
            openFolder: async (at) =>
              ({
                sync: async () => {
                  flushed.push(relativePath(root, at).replaceAll("\\", "/"));
                },
                close: async () => undefined,
              }) as unknown as FileHandle,
          },
        });
        await files.writeNew("one/two/a", bytes("1"), true);
        assert.deepEqual(flushed.splice(0).sort(), ["", "one", "one/two"]);
        await files.writeFlushed("one/two/b", bytes("1"));
        assert.deepEqual(flushed.splice(0), ["one/two"]);
        await files.write("one/three/c", bytes("1"));
        await files.flush(["one/three/c"]);
        assert.deepEqual(flushed.splice(0).sort(), ["one", "one/three"]);
      }
    });

    it("flushes, when its first flushed write makes the folder itself, the folder that one was made in, and each made above it, links refused or not", async () => {
      for (const refuseLinks of [true, false]) {
        const root = await mkdtemp(join(folder, "new-pod-"));
        const flushed: string[] = [];
        const files = new FolderFiles(join(root, "pods", "ada"), POD, {
          platform: "linux",
          refuseLinks,
          fs: {
            openFolder: async (at) =>
              ({
                sync: async () => {
                  flushed.push(
                    relativePath(await realpath(root), await realpath(at)),
                  );
                },
                close: async () => undefined,
              }) as unknown as FileHandle,
          },
        });
        await files.write("probe", bytes("1"));
        await files.writeNew("a", bytes("1"), true);
        assert.deepEqual(flushed.splice(0).sort(), [
          "",
          "pods",
          join("pods", "ada"),
        ]);
        await files.writeFlushed("b", bytes("1"));
        assert.deepEqual(flushed, [join("pods", "ada")]);
      }
    });

    it("passes over the folder its own was made in, when that one may be written in and not opened, and fails on a folder of its own that may not", async () => {
      for (const [code, refuseLinks] of [
        ["EACCES", true],
        ["EPERM", false],
      ] as const) {
        const root = await mkdtemp(join(folder, "closed-"));
        let closed = await realpath(root);
        const files = new FolderFiles(join(root, "ada"), POD, {
          platform: "linux",
          refuseLinks,
          fs: {
            openFolder: async (at) => {
              if ((await realpath(at)) === closed)
                throw Object.assign(new Error(code), { code });
              return {
                sync: async () => undefined,
                close: async () => undefined,
              } as unknown as FileHandle;
            },
          },
        });
        assert.ok(await files.writeNew("a", bytes("1"), true));
        closed = await realpath(join(root, "ada"));
        await assert.rejects(files.writeNew("b", bytes("1"), true), { code });
      }
    });

    it("passes over a folder that cannot be flushed (EINVAL, ENOTSUP, ENOSYS, EISDIR, EBADF), and fails the write on EIO and any other error", async () => {
      for (const code of ["EINVAL", "ENOTSUP", "ENOSYS", "EISDIR", "EBADF"]) {
        const made = await traced({ platform: "linux" }, code, (files) =>
          files.writeNew(`w/${code}`, bytes("1"), true),
        );
        assert.equal(made.failure, undefined, code);
      }
      for (const code of ["EIO", "ENOSPC", "EPERM"]) {
        const made = await traced({ platform: "linux" }, code, (files) =>
          files.writeNew(`w/${code}`, bytes("1"), true),
        );
        assert.equal(
          (made.failure as NodeJS.ErrnoException | undefined)?.code,
          code,
        );
        const over = await traced({ platform: "linux" }, code, (files) =>
          files.writeFlushed(`w/${code}-over`, bytes("1")),
        );
        assert.equal(
          (over.failure as NodeJS.ErrnoException | undefined)?.code,
          code,
        );
      }
    });

    it("writes every file as it is made under the permission model, flushed or not, since nothing can be flushed after: `fsync` is refused", async () => {
      const made = await traced(
        { platform: "linux", permitted: true },
        undefined,
        async (files) => {
          await files.write("w/plain", bytes("1"));
          await files.writeNew("w/plain-new", bytes("2"));
          await files.writeNew("w/flushed-new", bytes("3"), true);
          await files.writeFlushed("w/flushed", bytes("4"));
          await files.flush(["w/plain", "w/flushed"]);
        },
      );
      assert.equal(made.failure, undefined);
      assert.deepEqual(
        made.events.filter((event) => event.startsWith("open")),
        Array(4).fill(
          `open temp ${constants.O_WRONLY | constants.O_CREAT | (constants.O_SYNC ?? 0) | constants.O_TRUNC}`,
        ),
      );
      assert.ok(
        made.events.every((event) => !event.includes("sync")),
        made.events.join("\n"),
      );
    });

    /** Plants a file at the first temp name a write opens, as a crashed write of a process with the same id leaves, under the permission model. */
    async function withStaleTemp(
      refuseLinks: boolean,
      doing: (files: FolderFiles, at: string) => Promise<unknown>,
    ): Promise<{ failure: unknown; at: string }> {
      const fs = createRequire(import.meta.url)("node:fs/promises") as Calls;
      const open = fs.open as NonNullable<Calls[string]>;
      const at = await mkdtemp(join(folder, "stale-"));
      let planted = false;
      const opening = mock.method(fs, "open", async (...args: unknown[]) => {
        const path = String(args[0]);
        if (!planted && path.endsWith(".writing")) {
          planted = true;
          await writeFile(path, "stale bytes of a crashed write");
        }
        return open(...args);
      });
      syncBuiltinESMExports();
      Object.defineProperty(process, "permission", {
        value: {},
        configurable: true,
      });
      try {
        const files = new FolderFiles(at, POD, { refuseLinks });
        let failure: unknown;
        await doing(files, at).catch((error: unknown) => {
          failure = error;
        });
        return { failure, at };
      } finally {
        Reflect.deleteProperty(process, "permission");
        opening.mock.restore();
        syncBuiltinESMExports();
      }
    }

    it("never writes onto a temp file left at its name under the permission model: a folder that refuses links refuses it, then writes whole once it is gone", async () => {
      const made = await withStaleTemp(true, (files) =>
        files.write("held.json", bytes("new")),
      );
      assert.equal(
        (made.failure as NodeJS.ErrnoException | undefined)?.code,
        "EEXIST",
      );
      assert.deepEqual(
        (await readdir(made.at)).filter((name) => name.endsWith(".writing")),
        [],
      );
      assert.equal(
        await new FolderFiles(made.at, POD).read("held.json"),
        undefined,
      );
      const files = new FolderFiles(made.at, POD, { refuseLinks: true });
      await files.write("held.json", bytes("new"));
      assert.equal(text(await files.read("held.json")), "new");
    });

    it("empties a temp file left at its name under the permission model, in a folder that follows links, so that what is renamed in is what was written", async () => {
      for (const write of ["write", "writeNew", "writeFlushed"] as const) {
        const made = await withStaleTemp(false, (files) =>
          files[write]("held.json", bytes("new")),
        );
        assert.equal(made.failure, undefined, write);
        assert.equal(
          await readFile(join(made.at, "held.json"), "utf8"),
          "new",
          write,
        );
      }
    });
  });

  describe("ExportedFiles", () => {
    it("returns a copy of the bytes an app holds, of a Buffer and of a Uint8Array made in another realm", async () => {
      const held: [string, Uint8Array][] = [
        ["a/buffer.xml", Buffer.from("abc")],
        ["a/realm.xml", runInNewContext("new Uint8Array([97, 98, 99])")],
      ];
      const files = new ExportedFiles(new Map(held), "a");
      for (const [path, original] of held) {
        const read = await files.read(path);
        assert.equal(text(read), "abc", path);
        read?.fill(0);
        assert.equal(text(original), "abc", `${path} after the copy changed`);
      }
    });

    it("reads the bytes a view of any kind or a Blob holds, and refuses a file that is neither with a Refusal", async () => {
      const files = new ExportedFiles(
        new Map<string, unknown>([
          ["a/view.xml", new DataView(bytes("xabcx").buffer, 1, 3)],
          ["a/wide.xml", new Uint16Array(bytes("ab").buffer)],
          ["a/blob.xml", new Blob(["abc"])],
          ["a/text.xml", "abc"],
          ["a/number.xml", 7],
        ]) as ReadonlyMap<string, Uint8Array>,
        "a",
      );
      assert.deepEqual(
        await Promise.all(
          ["a/view.xml", "a/wide.xml", "a/blob.xml"].map(async (path) =>
            text(await files.read(path)),
          ),
        ),
        ["abc", "ab", "abc"],
      );
      for (const path of ["a/text.xml", "a/number.xml"])
        await assert.rejects(files.read(path), Refusal, path);
    });
  });
});

const COMPONENTS = "https://site.example/components/";
const PACKED_FILES = new Map([
  ["queries/a.rq", bytes("SELECT * {}")],
  ["bom.ttl", new Uint8Array([0xef, 0xbb, 0xbf, 0x40])],
  ["schema/b.bin", new Uint8Array([0xff, 0x00, 0xc3])],
]);
const UNPACKED = "fixtures/c.json";

/** Every read of `FetchedFiles` over the folder `c/`, and what it asked the server, with the pack served or not. */
interface Fetching {
  /** The text of the first read, and what had been asked once it was made. */
  readonly first: {
    readonly text: string | undefined;
    readonly asked: string[];
  };
  /** The failure of the read that needed the pack while the pack's address answered 500. */
  readonly pending: unknown;
  /** Two more rounds of reads and a listing. */
  readonly rounds: readonly {
    readonly query: string | undefined;
    readonly fixture: string | undefined;
    readonly missing: Uint8Array | undefined;
    readonly queries: string[];
  }[];
  readonly asked: string[];
}

/** Fetches through a fake `fetch` that serves the folder `c/` and, when `packed`, the pack `c.json`, which answers 500 once. */
async function fetching(packed: boolean): Promise<Fetching> {
  const pack = packFolder([...PACKED_FILES.keys(), UNPACKED], PACKED_FILES);
  const served = new Map<string, string>([
    [`c/${UNPACKED}`, "{}"],
    ["c/queries/a.rq", "SELECT * {}"],
    ["c/files.json", JSON.stringify(["queries/a.rq", UNPACKED])],
  ]);
  if (packed) served.set("c.json", JSON.stringify(pack));
  const asked: string[] = [];
  let failing = true;
  const fetchedNow = globalThis.fetch;
  globalThis.fetch = (url) => {
    const path = String(url instanceof Request ? url.url : url).slice(
      COMPONENTS.length,
    );
    asked.push(path);
    if (path === "c.json" && failing) {
      failing = false;
      return Promise.resolve(new Response(null, { status: 500 }));
    }
    const body = served.get(path);
    return Promise.resolve(
      new Response(body ?? null, { status: body === undefined ? 404 : 200 }),
    );
  };
  try {
    const files = new FetchedFiles(`${COMPONENTS}c/`, undefined, {
      pack: `${COMPONENTS}c.json`,
    });
    const first = {
      text: text(await files.read("queries/a.rq")),
      asked: [...asked],
    };
    let pending: unknown;
    try {
      await files.read(UNPACKED);
    } catch (failure) {
      pending = failure;
    }
    const rounds = [];
    for (let time = 0; time < 2; time += 1)
      rounds.push({
        query: text(await files.read("queries/a.rq")),
        fixture: text(await files.read(UNPACKED)),
        missing: await files.read("none.ttl"),
        queries: await files.list("queries"),
      });
    return { first, pending, rounds, asked };
  } finally {
    globalThis.fetch = fetchedNow;
  }
}

describe("Flushing many files of a folder · FolderFiles.flush()", () => {
  it("flushes 3,000 files with a bounded number open at once, so that an import of thousands of files stays under the system's limit on open files", async () => {
    const folder = await mkdtemp(join(tmpdir(), "flush-many-"));
    try {
      const open = { now: 0, most: 0, synced: 0 };
      const files = new FolderFiles(folder, POD, {
        fs: {
          openFile: async (path) => {
            const handle = await openFile(path, "r+");
            open.now += 1;
            open.most = Math.max(open.most, open.now);
            const { sync, close } = handle;
            handle.sync = async () => {
              await new Promise((resolve) => setImmediate(resolve));
              open.synced += 1;
              return sync.call(handle);
            };
            handle.close = async () => {
              open.now -= 1;
              return close.call(handle);
            };
            return handle;
          },
        },
      });
      const paths = Array.from({ length: 3000 }, (_, n) => `r/${n % 50}/${n}`);
      await files.writeMany(paths.map((path) => [path, bytes(path)]));
      await files.flush(paths);
      assert.equal(open.synced, paths.length);
      assert.equal(open.now, 0);
      assert.ok(open.most > 1 && open.most <= 100, `${open.most} open at once`);
      assert.equal(text(await files.read("r/7/2957")), "r/7/2957");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("Naming what a file holds without reading it � Files.identities()", () => {
  it("gives a file's path another identity once its bytes are written again, even to the same size, and the same while they are not", async () => {
    const folder = await mkdtemp(join(tmpdir(), "identities-"));
    try {
      for (const [kind, files] of [
        ["memory", new MemoryFiles(POD)],
        ["folder", new FolderFiles(folder, POD)],
      ] as const) {
        await files.write("records/a.ttl", bytes("one"));
        await files.write("records/b.ttl", bytes("two"));
        const paths = ["records/a.ttl", "records/b.ttl", "records/none.ttl"];
        const before = await files.identities(paths);
        assert.deepEqual(
          [...before.keys()],
          ["records/a.ttl", "records/b.ttl"],
          kind,
        );
        assert.deepEqual(await files.identities(paths), before, kind);
        // In place, as another process writes a file: the same size, so only its times say so.
        if (kind === "folder")
          await writeFile(join(folder, "records/a.ttl"), bytes("ONE"));
        else await files.write("records/a.ttl", bytes("ONE"));
        const after = await files.identities(paths);
        assert.notEqual(
          after.get("records/a.ttl"),
          before.get("records/a.ttl"),
          kind,
        );
        assert.equal(
          after.get("records/b.ttl"),
          before.get("records/b.ttl"),
          kind,
        );
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("names the files in the order they were asked for, whichever of them is looked at first", async () => {
    const folder = await mkdtemp(join(tmpdir(), "identities-order-"));
    try {
      for (const [kind, files] of [
        ["memory", new MemoryFiles(POD)],
        ["folder", new FolderFiles(folder, POD)],
      ] as const) {
        const asked: string[] = [];
        for (let at = 0; at < 60; at++) {
          const path = `records/${at % 2 === 0 ? "z" : "a"}${at}.ttl`;
          asked.push(path);
          await files.write(path, bytes(`file ${at}`.repeat(at + 1)));
        }
        asked.splice(7, 0, "records/none.ttl");
        const expected = asked.filter((path) => path !== "records/none.ttl");
        for (let again = 0; again < 20; again++)
          assert.deepEqual(
            [...(await files.identities(asked)).keys()],
            expected,
            kind,
          );
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

/**
 * In a browser the vocabulary and a sample's pod are folders on a web server. `FetchedFiles` reads one over HTTP, and in
 * one request where the server also holds the folder's pack: one JSON file that holds every file of the folder.
 */
describe("Fetching a folder of files in a web page · FetchedFiles, packFolder(), unpackFolder()", () => {
  describe("packFolder(paths, files), unpackFolder(pack)", () => {
    const pack = packFolder([...PACKED_FILES.keys(), UNPACKED], PACKED_FILES);

    it("returns from `unpackFolder()` the bytes that were packed, once the pack has been through JSON", () => {
      assert.deepEqual(
        unpackFolder(JSON.parse(JSON.stringify(pack)) as FolderPack),
        PACKED_FILES,
      );
    });

    it("writes as base64 only the file that is not UTF-8 text", () => {
      assert.deepEqual(Object.keys(pack.base64), ["schema/b.bin"]);
    });
  });

  /**
   * One `FetchedFiles` reads the folder `c/` of `https://site.example/components/`, whose pack is `c.json`. The pack's
   * address answers 500 the first time it is asked. It is read once with the pack served and once with the address
   * answering 404, and the server is asked every question the reads cause. Each read changes what the next fetches, so
   * the leaves read what the reads left.
   */
  describe("given a `FetchedFiles` with a pack's address", () => {
    let withPack: Kept<Fetching>;
    let withoutPack: Kept<Fetching>;

    before(async () => {
      withPack = await kept(() => fetching(true));
      withoutPack = await kept(() => fetching(false));
    });

    it("fetches the first file read on its own, before the pack", () => {
      for (const [kind, run] of [
        ["with the pack served", got(withPack)],
        ["without the pack", got(withoutPack)],
      ] as const) {
        assert.equal(run.first.text, "SELECT * {}", kind);
        assert.deepEqual(run.first.asked, ["c/queries/a.rq"], kind);
      }
    });

    it("rejects a read that needs the pack while the pack's address responds 500", () => {
      for (const [kind, run] of [
        ["with the pack served", got(withPack)],
        ["without the pack", got(withoutPack)],
      ] as const) {
        assert.ok(run.pending instanceof Error, `${kind}: the read resolved`);
        assert.match(run.pending.message, /c.json answered 500/, kind);
      }
    });

    it("fetches the pack again after that failure, and each file once however often it is read", () => {
      for (const [kind, run] of [
        ["with the pack served", got(withPack)],
        ["without the pack", got(withoutPack)],
      ] as const) {
        assert.equal(run.rounds.length, 2, kind);
        for (const round of run.rounds) {
          assert.equal(round.query, "SELECT * {}", kind);
          assert.equal(round.fixture, "{}", kind);
          assert.equal(round.missing, undefined, kind);
        }
        assert.deepEqual(
          run.asked.filter((path) => path !== "c/files.json").sort(),
          [
            "c.json",
            "c.json",
            "c/queries/a.rq",
            `c/${UNPACKED}`,
            "c/none.ttl",
          ].sort(),
          kind,
        );
      }
    });

    it("reads files, and lists folders, from the pack where one is served, with no request for `files.json`", () => {
      const run = got(withPack);
      for (const round of run.rounds)
        assert.deepEqual(round.queries, ["queries/a.rq"]);
      assert.ok(!run.asked.includes("c/files.json"), run.asked.join(", "));
    });

    it("reads the folder itself, and `files.json` to list it, where the pack's address responds 404", () => {
      const run = got(withoutPack);
      for (const round of run.rounds)
        assert.deepEqual(round.queries, ["queries/a.rq"]);
      assert.deepEqual(
        run.asked.filter((path) => path === "c/files.json"),
        ["c/files.json"],
        run.asked.join(", "),
      );
    });

    it("rejects, saying it is no pack of a folder, a pack's address that serves other JSON", async () => {
      const fetchedNow = globalThis.fetch;
      globalThis.fetch = () =>
        Promise.resolve(new Response(JSON.stringify({ paths: [] })));
      try {
        const bad = new FetchedFiles(`${COMPONENTS}c/`, undefined, {
          pack: `${COMPONENTS}bad.json`,
        });
        await assert.rejects(bad.list(""), /bad.json is no pack of a folder/);
      } finally {
        globalThis.fetch = fetchedNow;
      }
    });
  });

  /**
   * Vite and most hosts answer a missing path with the app's own page, status 200 and `text/html`, so a file that is not
   * there reads as a page. The server here does so, answers 503 for `down.ttl`, and serves `queries/a.rq` as text and
   * lists it with the page `about.html` in `files.json`.
   */
  describe("given a server that sends its app's own page for a missing file", () => {
    const PAGE = "<!doctype html><title>The app</title>";
    const served = new Map<string, string>([
      ["c/files.json", JSON.stringify(["queries/a.rq", "about.html"])],
      ["c/queries/a.rq", "SELECT * {}"],
    ]);
    let fetchedNow: typeof globalThis.fetch;

    const folder = () =>
      new FetchedFiles(`${COMPONENTS}c/`, undefined, {
        pack: `${COMPONENTS}c.json`,
      });

    before(() => {
      fetchedNow = globalThis.fetch;
      globalThis.fetch = (url) => {
        const asked = String(url instanceof Request ? url.url : url);
        const body = served.get(asked.slice(COMPONENTS.length));
        return Promise.resolve(
          new Response(body ?? PAGE, {
            status: asked.endsWith("down.ttl") ? 503 : 200,
            headers: {
              "content-type":
                body === undefined ? "text/html; charset=utf-8" : "text/plain",
            },
          }),
        );
      };
    });

    after(() => {
      globalThis.fetch = fetchedNow;
    });

    it("returns undefined for a missing file the server sends an HTML page for", async () => {
      assert.equal(await folder().read("none.ttl"), undefined);
    });

    it("reads the folder itself when the pack's address gets that page", async () => {
      const files = folder();
      assert.deepEqual(await files.list(""), ["about.html", "queries/a.rq"]);
      assert.equal(text(await files.read("queries/a.rq")), "SELECT * {}");
    });

    it("returns the page for an HTML file `files.json` names", async () => {
      const files = folder();
      await files.list("");
      assert.equal(text(await files.read("about.html")), PAGE);
    });

    it("rejects a read the server responds to with 503", async () => {
      await assert.rejects(folder().read("down.ttl"), /503/);
    });
  });
});
