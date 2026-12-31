import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import process from "node:process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { after, before, describe, it, mock } from "node:test";
import {
  byFile,
  byProcess,
  locked,
  lockCleared,
  type LockSystem,
  type SeesLock,
  startInStat,
} from "../src/node/lock.js";

const LOCK = "changes.lock";
const inProgress = { code: "change-in-progress" };

/**
 * A lock keeps two processes from changing one thing at once. It is refused at once while anything holds it, and taken
 * over only when its maker is known to have ended; anything less certain is a person's to clear.
 */
describe("Holding a lock beside a pod · locked(), lockCleared()", () => {
  let root: string;
  let made = 0;

  const folder = async (lock?: unknown) => {
    const at = join(root, String((made += 1)));
    await mkdir(at);
    if (lock !== undefined)
      await writeFile(
        join(at, LOCK),
        typeof lock === "string" ? lock : JSON.stringify(lock),
      );
    return at;
  };
  const held = async (at: string) =>
    JSON.parse(await readFile(join(at, LOCK), "utf8")) as Record<
      string,
      unknown
    >;

  /** A folder as a process killed while it held the lock there leaves it. */
  async function killed(): Promise<string> {
    const at = await folder();
    const script = `
      const { locked } = await import(process.argv[1]);
      await locked(process.argv[2], ${JSON.stringify(LOCK)}, {}, () => process.kill(process.pid, "SIGKILL"));`;
    await new Promise((resolve) =>
      execFile(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          script,
          new URL("../src/node/lock.js", import.meta.url).href,
          at,
        ],
        resolve,
      ),
    );
    assert.ok((await readdir(at)).includes(LOCK));
    return at;
  }

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "lock-"));
  });
  after(() => rm(root, { recursive: true, force: true }));

  it("holds the lock while it runs, refuses another at once, and removes it after, whether what ran returned or threw", async () => {
    const at = await folder();
    const seen: SeesLock = {};
    await locked(at, LOCK, {}, async () => {
      await assert.rejects(
        locked(at, LOCK, seen, () => assert.fail("two at once")),
        inProgress,
      );
    });
    assert.deepEqual(
      [seen.lock?.madeOnThisComputer, seen.lock?.makerRunning],
      [true, true],
    );
    await assert.rejects(
      locked(at, LOCK, {}, () => Promise.reject(new Error("stopped"))),
      /stopped/,
    );
    assert.deepEqual(await readdir(at), []);
  });

  it("takes over the lock of a process that was killed", async () => {
    const at = await killed();
    assert.equal(await locked(at, LOCK, {}, async () => "ran"), "ran");
    assert.deepEqual(await readdir(at), []);
  });

  it("starts no program and opens no connection, when it makes a lock, finds one held, takes a dead one over, or clears one", async () => {
    const at = await killed();
    const require = createRequire(import.meta.url);
    const tried: string[] = [];
    const refusing = (module: string, names: readonly string[]) =>
      names.map((name) =>
        mock.method(
          require(module) as Record<string, () => never>,
          name,
          () => {
            tried.push(name);
            throw new Error(`${name} is forbidden here`);
          },
        ),
      );
    const mocks = [
      ...refusing("node:child_process", [
        "spawn",
        "spawnSync",
        "exec",
        "execSync",
        "execFile",
        "execFileSync",
        "fork",
      ]),
      ...refusing("node:net", ["connect", "createConnection"]),
    ];
    syncBuiltinESMExports();
    try {
      await locked(at, LOCK, {}, () =>
        assert.rejects(
          locked(at, LOCK, {}, async () => undefined),
          inProgress,
        ),
      );
      await lockCleared(at, LOCK);
    } finally {
      for (const each of mocks) each.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(tried, []);
  });

  it("shows on macOS and Windows that a process runs by a file it holds, which a copy of the folder, a shared drive and a system that holds nothing do not", async (t) => {
    if (process.platform !== "darwin" && process.platform !== "win32")
      return t.skip("told by /proc here");
    const refused = async (at: string, system?: LockSystem) => {
      const seen: SeesLock = {};
      await assert.rejects(
        locked(at, LOCK, seen, () => assert.fail("taken"), system),
        inProgress,
      );
      return seen.lock?.makerRunning;
    };
    const at = await killed();
    const copy = join(root, "copy");
    await cp(at, copy, { recursive: true, preserveTimestamps: true });
    assert.equal(await refused(copy), null, "a copy");
    // What lets go of a file held, as a drive pulled out and put back does, is seen by the one that held it.
    const letGo = await folder();
    await locked(letGo, LOCK, {}, async (stands) => {
      assert.equal(await stands(), true);
      if (process.platform === "win32")
        return t.diagnostic(
          "Windows removes no file that is held, so nothing here covers a hold that is let go of",
        );
      const { file } = (await held(letGo)).maker as { file: string };
      await rm(join(letGo, file));
      await writeFile(join(letGo, file), "");
      assert.equal(await stands(), false);
    });
    const elsewhere = byFile(undefined, async () => false);
    assert.equal(await refused(at, elsewhere), null, "a shared drive");
    // One that names a file of another folder, held by no one, as a lock written by hand can.
    const lock = await held(at);
    const { file, ...rest } = lock.maker as { file: string };
    const outside = { file: join("..", basename(at), file), ...rest };
    const named = await folder({ ...lock, maker: outside });
    assert.equal(await refused(named), null, "a file elsewhere");
    for (const [what, system] of [
      ["held by nothing", byFile(0)],
      ["on a shared drive", elsewhere],
    ] as const) {
      const running = await folder();
      await locked(
        running,
        LOCK,
        {},
        async () => assert.equal((await held(running)).maker, null, what),
        system,
      );
      assert.deepEqual(await readdir(running), [], what);
    }
  });

  it("tries again to remove its lock when the system refuses for a moment, and when it goes on refusing leaves what shows that its maker let go, so that the next takes it over", async () => {
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      rm: (path: string, options?: object) => Promise<void>;
    };
    const remove = fs.rm;
    const refusing = async (
      times: number,
      run: () => Promise<unknown>,
    ): Promise<unknown> => {
      let left = times;
      const removing = mock.method(
        fs,
        "rm",
        async (path: string, options?: object) => {
          // The lock, or a right to take it over: never the file held beside them.
          if (/changes\.lock(?:\.[0-9a-f]{16})?$/.test(path) && left-- > 0)
            throw Object.assign(new Error("EBUSY"), {
              code: "EBUSY",
              syscall: "unlink",
            });
          return remove(path, options);
        },
      );
      syncBuiltinESMExports();
      try {
        return await run().catch((error: { code?: string }) => error.code);
      } finally {
        removing.mock.restore();
        syncBuiltinESMExports();
      }
    };
    const ran = (at: string) => () => locked(at, LOCK, {}, async () => "ran");

    const moment = await folder();
    assert.equal(await refusing(1, ran(moment)), "ran");
    assert.deepEqual(await readdir(moment), []);

    const kept = await folder();
    assert.equal(await refusing(Infinity, ran(kept)), "ran");
    assert.ok((await readdir(kept)).includes(LOCK));
    // Linux tells by the process, which here still runs.
    if (process.platform !== "darwin" && process.platform !== "win32") return;
    assert.equal(await ran(kept)(), "ran");
    assert.deepEqual(await readdir(kept), []);

    const dead = await killed();
    assert.equal(await refusing(Infinity, ran(dead)), "EBUSY");
    assert.equal(await ran(dead)(), "ran", "a right to take over left");
    assert.deepEqual(await readdir(dead), []);
  });

  interface Answers {
    readonly boot?: string | undefined;
    readonly started?: number | undefined;
    readonly exists?: (id: number) => boolean;
    /** Runs as the process's start is asked for, with how many times it was. */
    readonly asked?: (times: number) => Promise<void>;
  }
  const BOOT = "0b0f4d3e-8d2c-4f6a-9c55-2f6d1f0a7e11";
  /** A Linux that gives these answers: this start of the computer, and no process but this one, unless told otherwise. */
  const system = (answers: Answers = {}): LockSystem => {
    const { boot, started, exists, asked } = {
      boot: BOOT,
      started: 5,
      exists: (id: number) => id === process.pid,
      ...answers,
    };
    let times = 0;
    return byProcess(async (path) => {
      if (path === "sys/kernel/random/boot_id") return boot;
      if (path === "self/ns/pid") return "pid:[4026531836]";
      await asked?.((times += 1));
      return started === undefined
        ? undefined
        : `71 (no de) S ${"0 ".repeat(18)}${started} 0`;
    }, exists);
  };
  const running = { exists: () => true };

  /** The lock a process on the system holds, as a process there finds it once that one is gone. */
  async function lockFrom(made: LockSystem, stated: object = {}) {
    const at = await folder();
    let lock: object = {};
    await locked(
      at,
      LOCK,
      {},
      async () => {
        lock = await held(at);
      },
      made,
    );
    const { maker } = lock as { maker: object | null };
    return { ...lock, maker: maker && { ...maker, pid: 71 }, ...stated };
  }

  it("takes over a lock only when it was made on this computer since it started, and no process has its maker's id or the one that has it started at another time, whatever the lock's own time says", async () => {
    const later = system({ ...running, started: 6 });
    for (const [what, lock, found] of [
      ["no such process", await lockFrom(system()), system()],
      ["its id used again", await lockFrom(system()), later],
      [
        "made in the future",
        await lockFrom(system(), { at: 4_000_000_000_000 }),
        system(),
      ],
    ] as const) {
      const at = await folder(lock);
      assert.equal(await locked(at, LOCK, {}, async () => what, found), what);
      assert.deepEqual(await readdir(at), []);
    }
  });

  it("refuses any other lock, and leaves it there until a person clears it: one still held however old, another computer's, one the system does not answer for, or what is no lock", async () => {
    const lock = await lockFrom(system());
    const nowhere = system({ boot: undefined });
    for (const [what, made, found] of [
      ["still held, long ago", { ...lock, at: 0 }, system(running)],
      [
        "a computer made from the same disk, or this one before it started again",
        lock,
        system({ boot: BOOT.replace("0b", "1c") }),
      ],
      ["this computer not known", lock, nowhere],
      ["its computer not known", await lockFrom(nowhere), system()],
      ["neither known", await lockFrom(nowhere), nowhere],
      [
        "the start of the process with its id not known",
        lock,
        system({ ...running, started: undefined }),
      ],
      [
        "its own start not known, a process with its id",
        await lockFrom(system({ started: undefined })),
        system(running),
      ],
      ["no process", { ...lock, maker: { on: 1 } }, system()],
      ["empty", "", system()],
      ["not a lock", "null", system()],
    ] as const) {
      const at = await folder(made);
      const before = await readFile(join(at, LOCK), "utf8");
      await assert.rejects(
        locked(at, LOCK, {}, () => assert.fail(what), found),
        inProgress,
        what,
      );
      assert.equal(await readFile(join(at, LOCK), "utf8"), before, what);
      await lockCleared(at, LOCK);
      assert.equal(await locked(at, LOCK, {}, async () => what, found), what);
    }
    await lockCleared(join(root, "none"), LOCK);
  });

  it("removes what killed takers left, when it is next held and when it is cleared, and no other file", async () => {
    const right = `${LOCK}.0123456789abcdef`;
    for (const removed of [
      (at: string) => locked(at, LOCK, {}, async () => undefined),
      (at: string) => lockCleared(at, LOCK),
    ]) {
      const at = await folder();
      for (const left of [
        right,
        `${right}.alive`,
        `${right}.71.2.writing`,
        `${LOCK}.71.1.writing`,
        "pod.json",
        `${LOCK}.mine`,
      ])
        await writeFile(join(at, left), "");
      await removed(at);
      assert.deepEqual(await readdir(at), [`${LOCK}.mine`, "pod.json"]);
    }
  });

  it("reads a process's start from Linux's stat line, whatever the process is called, and none from another line", () => {
    const rest = Array.from({ length: 30 }, (_, at) => at + 3).join(" ");
    assert.equal(startInStat(`71 (a) b (c) d) ${rest}`), "22");
    for (const line of [undefined, "", "71 (node) S 1", "no line"])
      assert.equal(startInStat(line), undefined);
  });

  for (const [what, left] of [
    ["no lock", undefined],
    ["a dead lock", "dead"],
  ] as const)
    it(`gives the lock to one of the takers that find ${what} at once, never to two`, async () => {
      const at = left === undefined ? await folder() : await killed();
      let inside = 0;
      let ran = 0;
      const takers = Array.from({ length: 12 }, () =>
        locked(at, LOCK, {}, async () => {
          ran += 1;
          inside += 1;
          assert.equal(inside, 1, "two at once");
          await new Promise((resolve) => setTimeout(resolve, 20));
          inside -= 1;
        }),
      );
      for (const each of await Promise.allSettled(takers))
        if (each.status === "rejected")
          assert.equal(
            (each.reason as { code?: string }).code,
            inProgress.code,
          );
      assert.equal(ran, 1);
      assert.deepEqual(await readdir(at), []);
    });

  it("leaves a dead lock to the first that takes it over, when another found it dead before, or finds it dead while the first is about to remove it", async () => {
    const lock = await lockFrom(system());
    /** Holds the lock until told to end, and says once it is held. */
    const holding = (at: string) => {
      let end = () => {};
      const ended = new Promise<void>((resolve) => (end = resolve));
      return new Promise<() => Promise<void>>((resolve, reject) => {
        const done = locked(
          at,
          LOCK,
          {},
          async () => {
            resolve(async () => {
              end();
              await done;
            });
            await ended;
          },
          system(),
        );
        done.catch(reject);
      });
    };

    const at = await folder(lock);
    let release: (() => Promise<void>) | undefined;
    const slow = system({
      ...running,
      started: 6,
      // Asked of its own process first, then of the one with the lock's id.
      asked: async (times) => {
        if (times === 2) release = await holding(at);
      },
    });
    await assert.rejects(
      locked(at, LOCK, {}, () => assert.fail("two at once"), slow),
      inProgress,
    );
    assert.ok(release !== undefined);
    await release();

    const other = await folder(lock);
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      rm: (path: string, options?: object) => Promise<void>;
    };
    const remove = fs.rm;
    let second: Promise<unknown> | undefined;
    const removing = mock.method(
      fs,
      "rm",
      async (path: string, options?: object) => {
        if (path === join(other, LOCK) && second === undefined) {
          second = holding(other).then(
            (each) => each,
            (error: unknown) => error,
          );
          await second;
        }
        return remove(path, options);
      },
    );
    syncBuiltinESMExports();
    try {
      const first = await holding(other);
      assert.equal(((await second) as { code?: string }).code, inProgress.code);
      await first();
    } finally {
      removing.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it("refuses a disk that has no links, saying what to do, and passes on any other failure", async () => {
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      link: () => Promise<void>;
    };
    for (const [code, refused] of [
      ["ENOTSUP", { code: "unsupported-disk", message: /own disk/ }],
      ["EIO", { code: "EIO" }],
    ] as const) {
      const linking = mock.method(fs, "link", async () => {
        throw Object.assign(new Error(code), { code, syscall: "link" });
      });
      syncBuiltinESMExports();
      try {
        const at = await folder();
        await assert.rejects(
          locked(at, LOCK, {}, () => assert.fail("it ran")),
          refused,
        );
        assert.deepEqual(await readdir(at), []);
      } finally {
        linking.mock.restore();
        syncBuiltinESMExports();
      }
    }
  });

  it("does not take a link that fails for the moment for a disk that has none: it makes the lock once a link to another name works, or passes the failure on", async () => {
    const fs = createRequire(import.meta.url)("node:fs/promises") as {
      link: (from: string, to: string) => Promise<void>;
    };
    const { link } = fs;
    for (const [what, fails, outcome] of [
      ["once", (to: string, times: number) => times === 1, "ran"],
      ["at the lock alone", (to: string) => to.endsWith(LOCK), "EPERM"],
      [
        "everywhere",
        () => true,
        process.platform === "win32" ? "EPERM" : "unsupported-disk",
      ],
    ] as const) {
      let times = 0;
      const linking = mock.method(
        fs,
        "link",
        async (from: string, to: string) => {
          times += 1;
          if (fails(to, times))
            throw Object.assign(new Error("EPERM"), {
              code: "EPERM",
              syscall: "link",
            });
          return link(from, to);
        },
      );
      syncBuiltinESMExports();
      try {
        const at = await folder();
        const got = await locked(at, LOCK, {}, async () => "ran").catch(
          (error: { code?: string }) => error.code,
        );
        assert.equal(got, outcome, what);
        assert.ok(times <= 3, `${what}: ${times} links`);
        assert.deepEqual(await readdir(at), [], what);
      } finally {
        linking.mock.restore();
        syncBuiltinESMExports();
      }
    }
  });

  it("leaves in place a lock another made once this one was cleared, and what is no file where a lock goes", async () => {
    const at = await folder();
    await locked(at, LOCK, {}, async () => {
      await lockCleared(at, LOCK);
      await writeFile(join(at, LOCK), "another's");
    });
    assert.equal(await readFile(join(at, LOCK), "utf8"), "another's");
    const blocked = await folder();
    await mkdir(join(blocked, LOCK));
    const nowhere = join(root, "nowhere");
    await symlink(join(root, "none"), nowhere, "junction");
    const file = join(blocked, "file");
    await writeFile(file, "");
    for (const [where, what] of [
      [blocked, /no file is at .*pod's folder>\/changes\.lock/],
      [file, /no folder is at .*pod's folder>, beside/],
      [join(file, "pod"), /no folder is at file, beside/],
      [join(nowhere, "pod"), /no folder is at nowhere, beside/],
    ] as const)
      for (const asked of [
        () => locked(where, LOCK, {}, () => assert.fail("it ran")),
        () => lockCleared(where, LOCK),
      ])
        await assert.rejects(asked, { code: "unreadable-path", message: what });
    assert.deepEqual(await readdir(blocked), [LOCK, "file"]);
  });
});
