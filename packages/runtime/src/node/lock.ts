import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import process, { pid, platform } from "node:process";
import { setTimeout } from "node:timers/promises";
import { sameBytes } from "../files.js";
import { Refusal } from "../refusal.js";
import { fileSystemOf } from "./diagnostics.js";
import { FolderFiles } from "./folder-files.js";

/** What a lock found in the way is, as far as this process can tell; null for what it cannot. */
export interface LockSeen {
  /** Seconds since it was made, by this computer's clock and its maker's. For a person to read: nothing is decided by it. */
  readonly age: number | null;
  /** That it was; never that it was not, which nothing here can show. */
  readonly madeOnThisComputer: true | null;
  readonly makerRunning: boolean | null;
}

/** Who holds a lock: digests, numbers and names of its own making alone, for a lock may be synced to other computers. */
interface Holder {
  /** What `LockSystem.shows` stated; null where the system can show nothing. */
  readonly maker: unknown;
  readonly at: number;
  /** Random, so that no two locks are the same bytes. */
  readonly token: string;
}

/**
 * How a process shows that it still runs, and how another tells that it has ended. It starts no program, which a host may
 * forbid (Node's permission model, a sandbox), and opens no connection. What cannot be told is never told as ended.
 */
export interface LockSystem {
  /** Shows, until `end` or until the process ends, that the maker of the lock `name` in the folder runs: what the lock states of it, null for nothing. */
  shows(
    folder: string,
    name: string,
  ): Promise<{
    readonly maker: unknown;
    /** Whether it is still shown: a drive pulled out lets go of what was held on it, and does not take it up again. */
    readonly stands: () => Promise<boolean>;
    /** `left` when a lock that names this maker could not be removed: what tells the next taker that it has ended then stays. */
    readonly end: (left: boolean) => Promise<void>;
  }>;
  /** What a lock's `maker` tells here: whether it is of this computer, and runs. */
  seen(
    folder: string,
    maker: unknown,
  ): Promise<Pick<LockSeen, "madeOnThisComputer" | "makerRunning">>;
}

const UNKNOWN = { madeOnThisComputer: null, makerRunning: null } as const;
const NOTHING = {
  maker: null,
  stands: async () => true,
  end: async () => undefined,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** libuv's `UV_FS_O_EXLOCK`, for macOS and for Windows: a file opened so is this handle's alone, until it is closed, its process ends, however it ends, or its drive is pulled out. */
const ALONE =
  platform === "darwin"
    ? 0x20 | constants.O_NONBLOCK | constants.O_NOFOLLOW
    : 0x10000000;

/** Whether no process holds the file alone: true once it was opened alone here, and it is the file `is` asks for; none where that cannot be told. */
async function free(
  alone: number,
  path: string,
  is: (file: FileSeen) => boolean = () => true,
): Promise<boolean | undefined> {
  try {
    const handle = await open(path, constants.O_RDWR | alone);
    try {
      return is(await handle.stat({ bigint: true })) ? true : undefined;
    } finally {
      await handle.close();
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "EAGAIN" || code === "EBUSY" ? false : undefined;
  }
}

interface FileSeen {
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
}

/** What tells a file from a copy of it, as a sync service or a backup makes: its number on its disk, and when it was made there. */
const nameOf = ({ ino, birthtimeNs }: FileSeen): string =>
  `${ino} ${birthtimeNs}`;

/**
 * Whether the folder is on a disk of this computer, where a file held alone is known to be: on a shared drive another
 * computer's hold may not be seen. On macOS that is APFS alone. Windows names no kind, but resolves a drive of another
 * computer to a path that begins with two backslashes.
 */
async function onOwnDisk(folder: string): Promise<boolean> {
  if (platform === "win32") return !folder.startsWith("\\\\");
  return (await fileSystemOf(folder)) === "apfs";
}

/**
 * macOS and Windows: the maker holds a file beside the lock alone for as long as it runs, and the system lets go of it
 * when the process ends, killed or cut by a power loss too. The file is there and held before the lock names it.
 */
export const byFile = (
  alone = ALONE,
  own: (folder: string) => Promise<boolean> = onOwnDisk,
): LockSystem => ({
  async shows(folder, name) {
    const file = `${name}.${randomBytes(8).toString("hex")}.alive`;
    const path = join(folder, file);
    await mkdir(folder, { recursive: true });
    if (!(await own(folder))) return NOTHING;
    const handle = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | alone,
    ).catch(() => undefined);
    if (handle === undefined) return NOTHING;
    const end = async (left: boolean) => {
      await handle.close().catch(() => undefined);
      if (!left) await rm(path, { force: true }).catch(() => undefined);
    };
    // A system that lets it be opened again holds nothing, and would have this lock taken for a dead one's.
    if ((await free(alone, path)) !== false) {
      await end(false);
      return NOTHING;
    }
    return {
      maker: { file, is: nameOf(await handle.stat({ bigint: true })) },
      stands: async () => (await free(alone, path)) === false,
      end,
    };
  },
  async seen(folder, maker) {
    if (
      !isObject(maker) ||
      typeof maker.file !== "string" ||
      !/^[\w.-]+\.alive$/.test(maker.file) ||
      !(await own(folder))
    )
      return UNKNOWN;
    const path = join(folder, maker.file);
    const same = (file: FileSeen) => nameOf(file) === maker.is;
    const found = await lstat(path, { bigint: true }).catch(() => undefined);
    if (found === undefined || !same(found)) return UNKNOWN;
    const isFree = await free(alone, path, same);
    return {
      madeOnThisComputer: true,
      makerRunning: isFree === undefined ? null : !isFree,
    };
  },
});

const readable = (path: string): Promise<string | undefined> =>
  readFile(path, "utf8").then(
    (text) => text.trim() || undefined,
    () => undefined,
  );

/** When a process started, by its `/proc/<id>/stat`: ticks since the computer started, the 22nd field, counted after the name, which can hold spaces and brackets. */
export function startInStat(stat: string | undefined): string | undefined {
  const start = stat?.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
  return start !== undefined && /^\d+$/.test(start) ? start : undefined;
}

/**
 * Linux, which has no such hold on a file but says of its processes in `/proc`: the maker's id, when it started, and a
 * digest of what tells this computer, since it started, from every other: what the kernel draws at random then, and the
 * namespace its process ids are of, as a container's are its own. Neither a computer's name nor the identifier its system
 * keeps would do: two can share the first, and two made from one disk image both. So a lock from before a restart is
 * another's too, for it cannot be told from a copy's.
 */
export const byProcess = (
  proc: (path: string) => Promise<string | undefined>,
  exists: (id: number) => boolean,
): LockSystem => {
  const computer = async () => {
    const boot = await proc("sys/kernel/random/boot_id");
    const ids = await proc("self/ns/pid");
    return boot !== undefined &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(boot) &&
      ids !== undefined &&
      /^pid:\[\d+\]$/.test(ids)
      ? createHash("sha256").update(`${boot} ${ids}`).digest("hex")
      : undefined;
  };
  const startOf = async (id: number) => startInStat(await proc(`${id}/stat`));
  return {
    async shows() {
      const [on, started] = await Promise.all([computer(), startOf(pid)]);
      return on === undefined || started === undefined
        ? NOTHING
        : { ...NOTHING, maker: { on, pid, started } };
    },
    async seen(_folder, maker) {
      if (
        !isObject(maker) ||
        typeof maker.started !== "string" ||
        !Number.isSafeInteger(maker.pid) ||
        (maker.pid as number) <= 0 ||
        maker.on !== (await computer())
      )
        return UNKNOWN;
      const id = maker.pid as number;
      const started = exists(id) ? await startOf(id) : "ended";
      return {
        madeOnThisComputer: true,
        makerRunning: started === undefined ? null : started === maker.started,
      };
    },
  };
};

const LINUX = byProcess(
  (path) =>
    path === "self/ns/pid"
      ? readlink(`/proc/${path}`).catch(() => undefined)
      : readable(`/proc/${path}`),
  (id) => {
    try {
      process.kill(id, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
);

const THIS: LockSystem =
  platform === "darwin" || platform === "win32"
    ? byFile()
    : platform === "linux"
      ? LINUX
      : { shows: async () => NOTHING, seen: async () => UNKNOWN };

function holderIn(bytes: Uint8Array | undefined): Partial<Holder> {
  try {
    const held: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isObject(held) ? held : {};
  } catch {
    return {};
  }
}

/** What is known of a lock: its maker is known to have ended only as a fact, and a lock that is only old is never taken for that. */
async function lockSeen(
  folder: string,
  bytes: Uint8Array | undefined,
  system: LockSystem,
): Promise<LockSeen> {
  const { maker, at } = holderIn(bytes);
  return {
    age: Number.isFinite(at)
      ? Math.round((Date.now() - Number(at)) / 1000)
      : null,
    ...(await system.seen(folder, maker)),
  };
}

/** The bytes a process makes its lock and its rights of, and whether one of them could not be removed. */
interface Mine {
  readonly bytes: Uint8Array;
  left: boolean;
}

/** Where a call leaves what it saw of a lock in its way, for the diagnostics of its failure. */
export interface SeesLock {
  lock?: LockSeen;
}

const inProgress = (): Refusal =>
  new Refusal(
    "another change to this pod is under way, or one looks unfinished: this one changed nothing; try again, and if no other app or device is changing the pod, clear its lock",
    { code: "change-in-progress" },
  );

const NAMED = "/<the name of the pod's folder>";

/** Refuses what is in the way of a lock, saying where it is by the folder kept beside the pod's, never by the pod's own name. */
const inTheWay = (what: string, folder: string, rest = "") =>
  new Refusal(
    `something that is no ${what} is at ${basename(dirname(folder))}${rest}, beside the pod's folder and hidden in most file browsers: the pod was not changed; move it away and try again`,
    { code: "unreadable-path" },
  );

/**
 * Whether there is a file where the lock goes. Refuses what is no file there, or no folder where its folder goes: the
 * runtime made none such, and removes none.
 */
async function lockIsFile(folder: string, name: string): Promise<boolean> {
  for (const [at, rest] of [
    [dirname(folder), ""],
    [folder, NAMED],
  ] as const) {
    // A link to nothing is looked at itself.
    const beside = await stat(at).catch(() => lstat(at).catch(() => undefined));
    if (beside !== undefined && !beside.isDirectory())
      throw inTheWay("folder", folder, rest);
  }
  const found = await lstat(join(folder, name)).catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  });
  if (found !== undefined && !found.isFile())
    throw inTheWay("file", folder, `${NAMED}/${name}`);
  return found !== undefined;
}

/** What a system answers of a link on a disk that has none, as one formatted exFAT or FAT32: macOS, Linux and Windows. */
const NO_LINKS = new Set([
  "ENOTSUP",
  "EOPNOTSUPP",
  "ENOSYS",
  "EPERM",
  "EISDIR",
]);

/** The lock's own name, from it or from that of a right to take it over. */
const lockOf = (name: string): string => name.split(".", 2).join(".");

/**
 * Makes the file only where none is; refuses a disk that has no links. A link can fail so for the moment too, as when a
 * virus scanner holds the file, so a link to another name is made first to see: where that works the disk has links, and
 * the file is tried once more, a second failure being its own.
 */
async function made(
  files: FolderFiles,
  name: string,
  bytes: Uint8Array,
): Promise<boolean> {
  try {
    return await files.writeNew(name, bytes);
  } catch (error) {
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (syscall !== "link" || !NO_LINKS.has(code ?? "")) throw error;
    // Named as what a killed process leaves of the lock is, so that one left here is swept too.
    const other = `${lockOf(name)}.${randomBytes(8).toString("hex")}`;
    if (await files.writeNew(other, bytes).catch(() => false)) {
      await rm(join(files.folder, other), { force: true });
      return files.writeNew(name, bytes);
    }
    // Windows says EPERM of a file it will not touch now, and has other words for a disk with no links.
    if (code === "EPERM" && platform === "win32") throw error;
    throw new Refusal(
      "this disk cannot hold the change, as one formatted exFAT or FAT32 cannot: the pod was not changed; copy the pod to the computer's own disk, and change it there",
      { code: "unsupported-disk", cause: error },
    );
  }
}

/**
 * Makes the lock, or refuses at once: nothing waits. One whose maker is known to have ended is taken over. The right to do
 * that is a lock of its own, named by the digest of the one taken over: of the processes that find a lock dead only one
 * ever holds that right, and it looks again before it removes the lock, so that none removes the lock another has just
 * made in its place.
 */
async function taken(
  files: FolderFiles,
  name: string,
  mine: Mine,
  seen: SeesLock,
  system: LockSystem,
): Promise<void> {
  if (!(await lockIsFile(files.folder, name)))
    if (await made(files, name, mine.bytes)) return;
  const there = await files.read(name).catch(() => undefined);
  seen.lock = await lockSeen(files.folder, there, system);
  if (there === undefined || seen.lock.makerRunning !== false)
    throw inProgress();
  const right = `${lockOf(name)}.${createHash("sha256").update(there).digest("hex").slice(0, 16)}`;
  await taken(files, right, mine, seen, system);
  try {
    if (!sameBytes(await files.read(name), there)) throw inProgress();
    await rm(join(files.folder, name), { force: true });
    if (!(await made(files, name, mine.bytes))) throw inProgress();
  } finally {
    await released(files, right, mine);
  }
}

/** How long, in milliseconds, a removal that fails waits before each further try: Windows refuses one while a virus scanner holds the file. */
const TRIES_AGAIN = [20, 50, 100];

/** Removes the lock while it is this one: a person may have cleared it, and another process made its own. One that cannot be removed is `left`, for a later change to take over, on Linux once this process has ended. */
async function released(
  files: FolderFiles,
  name: string,
  mine: Mine,
): Promise<void> {
  for (const wait of [...TRIES_AGAIN, undefined])
    try {
      if (sameBytes(await files.read(name), mine.bytes))
        await rm(join(files.folder, name), { force: true });
      return;
    } catch {
      if (wait !== undefined) await setTimeout(wait);
    }
  // What was changed under it stands.
  mine.left = true;
}

/**
 * Whether a file is what a process killed as it made or took over the lock left: a right to take over, a lock being
 * written, or what showed that it ran. Whoever holds the lock can remove them: a right is to one dead lock, which is there
 * no more.
 */
const leftBy = (name: string) => (file: string) =>
  file.startsWith(`${name}.`) &&
  /^(?:[0-9a-f]{16}(?:\.alive)?|(?:[0-9a-f]{16}\.)?\d+\.\d+\.writing)$/.test(
    file.slice(name.length + 1),
  );

/** Removes what killed processes left of the lock, but what a process that runs still holds; one that cannot be removed is in no one's way. */
async function swept(folder: string, name: string): Promise<void> {
  const held = await readdir(folder).catch(() => []);
  for (const left of held.filter(leftBy(name))) {
    const path = join(folder, left);
    if (left.endsWith(".alive") && (await free(ALONE, path)) !== true) continue;
    await rm(path, { force: true }).catch(() => undefined);
  }
}

const lockFolder = (folder: string) =>
  new FolderFiles(folder, undefined, { refuseLinks: true });

/**
 * Runs `run` while the lock `name`, a file of the folder, is held, so that no other process that takes it runs at once.
 * `run` is given `stands`, to ask just before what can't be undone: false once this process no longer shows that it holds
 * the lock, so that another may have taken it over.
 */
export async function locked<T>(
  folder: string,
  name: string,
  seen: SeesLock,
  run: (stands: () => Promise<boolean>) => Promise<T>,
  system: LockSystem = THIS,
): Promise<T> {
  await lockIsFile(folder, name);
  const { maker, stands, end } = await system.shows(folder, name);
  const holder: Holder = { maker, at: Date.now(), token: randomUUID() };
  const mine: Mine = {
    bytes: new TextEncoder().encode(`${JSON.stringify(holder)}\n`),
    left: false,
  };
  try {
    const files = lockFolder(folder);
    await taken(files, name, mine, seen, system);
    try {
      await swept(folder, name);
      return await run(stands);
    } finally {
      await released(files, name, mine);
    }
  } finally {
    await end(mine.left);
  }
}

/** Removes the lock, whoever made it, and any right to take it over: what a person decides, where nothing can be proved. */
export async function lockCleared(folder: string, name: string): Promise<void> {
  if (await lockIsFile(folder, name))
    await rm(join(folder, name), { force: true });
  await swept(folder, name);
}
