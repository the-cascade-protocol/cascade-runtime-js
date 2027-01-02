import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type DeriveKey,
  EncryptedFiles,
  madeNewPod,
  markName,
  newHeader,
  type PodKey,
  SealedIndex,
} from "../src/encryption.js";
import { type Files, MemoryFiles } from "../src/files.js";

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const encoded = (value: string) => new TextEncoder().encode(value);

const derive: DeriveKey = async (secret, salt) =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array([...secret, ...salt])),
  );

const VIEW = "views/medications.ttl";
const AGAIN = /open it again/;

/** One program's files: each call on the files it shares with another waits for its turn. */
class Turns implements Files {
  readonly iri = "urn:test:pod/";
  readonly waiting: (() => void)[] = [];
  readonly readRange?: Files["readRange"];
  /** Whether its calls wait for their turn yet. */
  inTurn = false;
  done = false;
  stopped = false;
  steps = 0;

  constructor(
    readonly memory: MemoryFiles,
    packs = true,
  ) {
    if (packs)
      this.readRange = async (path, start, length) => {
        await this.#turn();
        return memory.readRange(path, start, length);
      };
  }

  #turn(): Promise<void> {
    if (!this.inTurn) return Promise.resolve();
    return new Promise((go) => this.waiting.push(go));
  }

  /** Lets the program make the next of its calls. */
  step(): void {
    this.steps += 1;
    this.waiting.shift()?.();
  }

  async read(path: string) {
    await this.#turn();
    return this.memory.read(path);
  }

  async write(path: string, bytes: Uint8Array) {
    await this.#turn();
    return this.memory.write(path, bytes);
  }

  async writeNew(path: string, bytes: Uint8Array) {
    await this.#turn();
    return this.memory.writeNew(path, bytes);
  }

  async replace(
    path: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ) {
    await this.#turn();
    return this.memory.replace(path, bytes, holds);
  }

  async remove(paths: readonly string[]) {
    for (const path of paths) {
      await this.#turn();
      await this.memory.remove([path]);
    }
  }

  async list(folder: string) {
    await this.#turn();
    return this.memory.list(folder);
  }
}

/** Runs the programs one call at a time: `next` names, of those that still run, the one whose turn it is, or stops one. */
async function interleaved(
  programs: readonly (readonly [Turns, () => Promise<unknown>])[],
  next: (running: readonly Turns[]) => Turns | undefined,
): Promise<void> {
  const ran = programs.map(([files, run]) =>
    run().finally(() => (files.done = true)),
  );
  // A program that stopped never settles.
  for (const one of ran) one.catch(() => undefined);
  for (;;) {
    const running = programs
      .map(([files]) => files)
      .filter(({ done, stopped }) => !done && !stopped);
    if (running.length === 0) break;
    if (running.some(({ waiting }) => waiting.length === 0)) {
      await new Promise((resolve) => setImmediate(resolve));
      continue;
    }
    next(running)?.step();
    await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  }
  await Promise.all(ran.filter((_, at) => !programs[at]?.[0].stopped));
}

const opened = async (files: Files, key: PodKey) =>
  new EncryptedFiles(files, key, { index: await SealedIndex.open(files, key) });

/** A new pod of a view and as many records as told; the fewer, the sooner a commit writes its index whole. */
async function podOf(records: number) {
  const memory = new MemoryFiles("urn:test:pod/");
  const made = await newHeader("a secret of some words", derive);
  assert.ok(await madeNewPod(memory, made));
  const pod = await opened(memory, made.key);
  await pod.writeAll([
    [VIEW, encoded("first")],
    ...Array.from(
      { length: records },
      (_, n) => [`records/${n}.ttl`, encoded(`<#r${n}> .`)] as const,
    ),
  ]);
  return { memory, key: made.key };
}

/** What a program writes in a pod it opened: a file of its own and the view, `times` over, then it closes the pod. */
function writing(
  me: string,
  times: number,
  told: Map<string, string>,
): (pod: EncryptedFiles) => Promise<void> {
  return async (pod) => {
    for (let n = 0; n < times; n++) {
      const [path, body] = [`notes/${me}-${n}.ttl`, `<#${me}> ${n} .`];
      try {
        await pod.writeAll([
          [path, encoded(body)],
          [VIEW, encoded(`${me} ${n}`)],
        ]);
        told.set(path, body);
      } catch (error) {
        assert.match((error as Error).message, AGAIN);
      }
    }
    await pod.settle();
  };
}

/** The pod's stored files that its one index file, a whole one, its mark and its header do not explain. */
async function unexplained(
  memory: MemoryFiles,
  key: PodKey,
): Promise<string[]> {
  const listing = await memory.list("sealed");
  const indexes = listing
    .filter((path) => /^sealed\/index\/\d+$/.test(path))
    .sort((a, b) => Number(b.split("/")[2]) - Number(a.split("/")[2]));
  const [last = ""] = indexes;
  const bytes = (await memory.read(last)) ?? new Uint8Array();
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(bytes.subarray(0, 12)),
      additionalData: new Uint8Array([
        ...encoded("cascade-pod-index"),
        0,
        ...encoded("5"),
      ]),
    },
    key.key,
    new Uint8Array(bytes.subarray(12)),
  );
  const { delta, packs, files } = JSON.parse(text(new Uint8Array(plain))) as {
    delta?: true;
    packs?: string[];
    files: [string, string | number][];
  };
  assert.equal(delta, undefined, "the last index file is a whole one");
  const names = new Set([
    last,
    await markName(key),
    ...files.map(([, place]) => {
      const name = typeof place === "number" ? packs![place]! : place;
      return `sealed/${name.slice(0, 2)}/${name.slice(2)}`;
    }),
  ]);
  return listing.filter((path) => !names.has(path));
}

/** Two sessions more, as the pod is used on; then what no index names, every write a program was told was made being there. */
async function leftAfter(
  memory: MemoryFiles,
  key: PodKey,
  records: number,
  told: ReadonlyMap<string, string>,
  where: string,
): Promise<string[]> {
  for (const n of [1, 2]) {
    const pod = await opened(memory, key);
    await pod.write(VIEW, encoded(`later ${n}`));
    await pod.settle();
  }
  const pod = await opened(memory, key);
  for (let n = 0; n < records; n++)
    assert.equal(
      text(await pod.read(`records/${n}.ttl`)),
      `<#r${n}> .`,
      `${where}: a record there before`,
    );
  for (const [path, body] of told)
    assert.equal(text(await pod.read(path)), body, `${where}: ${path}`);
  for (const path of await pod.list("notes"))
    assert.ok((await pod.read(path)) !== undefined, `${where}: ${path}`);
  return unexplained(memory, key);
}

/** Numbers from a seed, each from 0 to below `below`, the same in every run. */
function drawn(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** How many pods the random orders are tried on; a wider run asks for more by `TWO_WRITERS=<from>-<to>`. */
const [FROM, TO] = (process.env["TWO_WRITERS"] ?? "0-400")
  .split("-")
  .map(Number) as [number, number];

/** Each program writes what it is about to store down for itself, so that neither takes away what explains the other's files. */
describe("Two programs saving one encrypted pod at the same moment · SealedIndex", () => {
  it("leave, two sessions on, only the files the last index names, and every write they were told was made, wherever one's save falls in the other's and whichever of them stops there", async () => {
    const left: string[] = [];
    let pods = 0;
    for (const records of [1, 12]) {
      const ran = async (first: number, second: number, stops: string) => {
        const { memory, key } = await podOf(records);
        const told = new Map<string, string>();
        const [a, b] = [new Turns(memory), new Turns(memory)];
        // Both open the pod before either saves.
        const [one, other] = [await opened(a, key), await opened(b, key)];
        a.inTurn = b.inTurn = true;
        await interleaved(
          [
            [a, () => writing("a", 1, told)(one)],
            [b, () => writing("b", 1, told)(other)],
          ],
          (running) => {
            const has = (files: Turns) => running.includes(files);
            if (has(a) && a.steps < first) return a;
            if (has(b) && b.steps < second) return b;
            if (stops.includes("a") && has(a)) a.stopped = true;
            else if (stops.includes("b") && has(b)) b.stopped = true;
            else return running[0];
            return undefined;
          },
        );
        return { memory, key, told, steps: [a.steps, b.steps] };
      };
      const { steps } = await ran(Infinity, Infinity, "");
      const most = Math.max(...steps);
      for (const stops of ["", "a", "b", "ab"])
        for (let first = 1; first <= most; first++)
          for (
            let second = 1 + (first % 5);
            second <= most + 4;
            second += process.env["TWO_WRITERS"] ? 1 : 5
          ) {
            const where = `${records} records, ${first} then ${second} steps, stops: ${stops}`;
            const { memory, key, told } = await ran(first, second, stops);
            pods += 1;
            const found = await leftAfter(memory, key, records, told, where);
            if (found.length > 0) left.push(`${where}: ${found.join(" ")}`);
          }
    }
    assert.ok(pods >= 400, `${pods} pods`);
    assert.equal(
      left.length,
      0,
      `${left.length} of ${pods} pods: ${left.slice(0, 5).join("\n")}`,
    );
  });

  it("leave the same, in random orders, with opening the pod, several saves and stops among them, on files that hold packs and on those that hold none", async () => {
    const left: string[] = [];
    for (let seed = FROM; seed < TO; seed++) {
      const draw = drawn(seed);
      const records = draw(2) === 0 ? 1 : 12;
      const { memory, key } = await podOf(records);
      const told = new Map<string, string>();
      const packs = draw(4) !== 0;
      const programs = ["a", "b"].map((me) => {
        const files = new Turns(memory, packs);
        files.inTurn = true;
        const write = writing(me, 1 + draw(3), told);
        return [
          files,
          async () => {
            const pod = await opened(files, key);
            await write(pod);
          },
        ] as const;
      });
      // None, one or both of them stop, each at a step of its own.
      const stopAt = programs.map(() =>
        draw(2) === 0 ? Infinity : 1 + draw(60),
      );
      let [turn, turns] = [0, 0];
      await interleaved(programs, (running) => {
        for (const [at, [files]] of programs.entries())
          if (running.includes(files) && files.steps >= stopAt[at]!) {
            files.stopped = true;
            return undefined;
          }
        if (turns-- <= 0) [turn, turns] = [draw(2), draw(12)];
        return running[turn % running.length];
      });
      const where = `seed ${seed}`;
      const found = await leftAfter(memory, key, records, told, where);
      if (found.length > 0) left.push(`${where}: ${found.join(" ")}`);
    }
    assert.equal(
      left.length,
      0,
      `${left.length} of ${TO - FROM} pods: ${left.slice(0, 5).join("\n")}`,
    );
  });

  /** Starts a save of a program that opened the pod, and lets it go on until `stored` says it stored what it was to. */
  const goesOnUntil = async (
    files: Turns,
    pod: EncryptedFiles,
    path: string,
    stored: (written: readonly string[]) => boolean,
  ) => {
    const before = new Set(await files.memory.list("sealed"));
    files.inTurn = true;
    const saving = pod.write(path, encoded(path));
    saving.catch(() => undefined);
    for (;;) {
      const now = await files.memory.list("sealed");
      if (stored(now.filter((at) => !before.has(at)))) return { saving };
      if (files.waiting.length > 0) files.step();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  /** The program goes on with nothing in its way, until its save is made or refused. */
  const finished = async (files: Turns, saving: Promise<void>) => {
    files.inTurn = false;
    while (files.waiting.length > 0) files.step();
    return saving.then(
      () => "saved",
      (error: Error) => error.message,
    );
  };

  it("keep the files of a program that opened the pod from the other's save, and stored its own, before the other has cleaned up after that save", async () => {
    const { memory, key } = await podOf(1);
    const b = new Turns(memory);
    let started: Awaited<ReturnType<typeof goesOnUntil>> | undefined;
    class Watched extends Turns {
      override async writeNew(path: string, bytes: Uint8Array) {
        const wrote = await super.writeNew(path, bytes);
        // The index file is there, and the program that wrote it has not looked at the folder again.
        const pod = await opened(b, key);
        started = await goesOnUntil(
          b,
          pod,
          "notes/b.ttl",
          (written) => written.length === 2,
        );
        return wrote;
      }
    }
    const a = await opened(new Watched(memory), key);
    await a.write("notes/a.ttl", encoded("a"));
    assert.ok(started !== undefined);
    assert.equal(await finished(b, started.saving), "saved");
    const pod = await opened(memory, key);
    assert.equal(text(await pod.read("notes/a.ttl")), "a");
    assert.equal(text(await pod.read("notes/b.ttl")), "notes/b.ttl");
  });

  const keptIn = async (memory: MemoryFiles) =>
    (await memory.list("sealed")).filter(
      (path) => !path.startsWith("sealed/index/"),
    );

  /** A program that has said what it is about to store, seen that no other saved, and is about to store it. */
  const aboutToStore = async (memory: MemoryFiles, key: PodKey) => {
    const files = new Turns(memory);
    const { saving } = await goesOnUntil(
      files,
      await opened(files, key),
      "notes/b.ttl",
      (written) => written.length === 1,
    );
    while (files.waiting.length === 0)
      await new Promise((resolve) => setImmediate(resolve));
    files.step();
    return {
      files,
      saving,
      /** Lets it store its file, and no more. */
      stores: async () => {
        const before = (await keptIn(memory)).length;
        while ((await keptIn(memory)).length === before) {
          if (files.waiting.length > 0) files.step();
          await new Promise((resolve) => setImmediate(resolve));
        }
      },
    };
  };

  it("leave nothing, two sessions on, of a program that stored its file, and stopped, only after the other had saved, saved again or closed the pod", async () => {
    // The first save in a pod of one record writes the index whole, and in one of 12 a part that closing makes whole.
    for (const [records, saves] of [
      [1, 2],
      [12, 1],
    ] as const) {
      const { memory, key } = await podOf(records);
      const a = await opened(memory, key);
      const b = await aboutToStore(memory, key);
      for (let n = 0; n < saves; n++)
        await a.write(`notes/a-${n}.ttl`, encoded("a"));
      await a.settle();
      await b.stores();
      const where = `${records} records`;
      assert.deepEqual(
        await leftAfter(memory, key, records, new Map(), where),
        [],
        where,
      );
    }
  });

  it("leave nothing of a program so slow that others opened the pod and saved before it stored its file, once it has found its save refused", async () => {
    const { memory, key } = await podOf(1);
    const a = await opened(memory, key);
    const b = await aboutToStore(memory, key);
    await a.write(VIEW, encoded("a"));
    await (await opened(memory, key)).write(VIEW, encoded("c"));
    await b.stores();
    const d = await opened(memory, key);
    await d.write(VIEW, encoded("d"));
    assert.match(await finished(b.files, b.saving), AGAIN);
    await d.write(VIEW, encoded("d again"));
    await d.settle();
    assert.deepEqual(await unexplained(memory, key), []);
  });

  it("leave nothing when a program takes back what it stored while the other looks at what the pod's folder holds", async () => {
    const { memory, key } = await podOf(1);
    const a = await opened(memory, key);
    const b = await aboutToStore(memory, key);
    await a.write(VIEW, encoded("a"));
    await b.stores();
    let refused: string | undefined;
    class Watched extends Turns {
      override async list(folder: string) {
        const listing = await super.list(folder);
        if (folder === "sealed") refused ??= await finished(b.files, b.saving);
        return listing;
      }
    }
    await (await opened(new Watched(memory), key)).write(VIEW, encoded("c"));
    assert.match(refused ?? "", AGAIN);
    assert.deepEqual(await unexplained(memory, key), []);
  });

  it("keep what a program that stopped said it was about to store for 64 saves more, and then, in the same session, take it away", async () => {
    const { memory, key } = await podOf(1);
    const a = await opened(memory, key);
    const b = new Turns(memory);
    await goesOnUntil(
      b,
      await opened(b, key),
      "notes/b.ttl",
      (written) => written.length === 1,
    );
    const notes = async () =>
      (await memory.list("sealed/index")).filter((path) =>
        path.includes("next"),
      ).length;
    const stored: number[] = [];
    for (let n = 0; n < 66; n++) {
      await a.write(VIEW, encoded(`${n}`));
      stored.push(await notes());
    }
    assert.deepEqual(stored, [
      ...Array<number>(64).fill(1),
      ...Array<number>(2).fill(0),
    ]);
    await a.settle();
    assert.deepEqual(await unexplained(memory, key), []);
  });

  it("keep every file of a save whose index file the folder does not show yet, so that the pod still opens", async () => {
    for (const lag of [2, 3, Infinity]) {
      const { memory, key } = await podOf(12);
      const hidden = new Map<string, number>();
      let late = false;
      class Late extends Turns {
        override async writeNew(path: string, bytes: Uint8Array) {
          const wrote = await super.writeNew(path, bytes);
          if (late && /index\/\d+$/.test(path)) hidden.set(path, lag);
          return wrote;
        }
        override async list(folder: string) {
          return (await super.list(folder)).filter((path) => {
            const more = hidden.get(path) ?? 0;
            hidden.set(path, more - 1);
            return more <= 0;
          });
        }
      }
      const a = await opened(new Late(memory), key);
      late = true;
      for (const path of ["notes/1.ttl", "notes/2.ttl"])
        await a
          .write(path, encoded(path))
          .catch(({ message }: Error) => assert.match(message, AGAIN));
      const pod = await opened(memory, key);
      for (const path of await pod.list(""))
        assert.ok((await pod.read(path)) !== undefined, path);
      assert.equal(text(await pod.read("notes/1.ttl")), "notes/1.ttl");
    }
  });

  it("keep, in a folder a sync holds in step with another computer's, the file of a save the other computer is in the middle of, which it makes there", async () => {
    const { memory: here, key } = await podOf(12);
    const there = new MemoryFiles(here.iri);
    const synced = async (from: MemoryFiles, to: MemoryFiles) => {
      const paths = await from.list("");
      for (const path of paths) await to.write(path, (await from.read(path))!);
      const gone = (await to.list("")).filter((path) => !paths.includes(path));
      await to.remove(gone);
    };
    await synced(here, there);
    const a = await opened(here, key);
    const b = new Turns(there);
    const { saving } = await goesOnUntil(
      b,
      await opened(b, key),
      "notes/b.ttl",
      (written) => written.length === 2,
    );
    await synced(there, here);
    const sent = await there.list("sealed");
    await a.write("notes/a.ttl", encoded("a"));
    // What was removed here is removed there, before this computer's index file arrives.
    const held = new Set(await here.list("sealed"));
    await there.remove(sent.filter((path) => !held.has(path)));
    assert.equal(await finished(b, saving), "saved");
    const pod = await opened(there, key);
    assert.equal(text(await pod.read("notes/b.ttl")), "notes/b.ttl");
  });

  it("leave nothing of a save that stopped after it stored its file while the other had the pod open, once the pod is opened again", async () => {
    const { memory, key } = await podOf(12);
    const a = await opened(memory, key);
    const b = new Turns(memory);
    await goesOnUntil(
      b,
      await opened(b, key),
      "notes/b.ttl",
      (written) => written.length === 2,
    );
    for (let n = 0; n < 20; n++) await a.write(VIEW, encoded(`${n}`));
    await a.settle();
    assert.deepEqual(
      await leftAfter(memory, key, 12, new Map(), "stopped"),
      [],
    );
  });
});
