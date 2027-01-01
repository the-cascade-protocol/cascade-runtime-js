import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { appleHealthExport } from "@cascade-runtime/apple-health";
import { archivedFiles } from "../src/archives.js";
import { CorePod, type CorePodOptions, podRevision } from "../src/core-pod.js";
import {
  type DeriveKey,
  EncryptedFiles,
  madeNewPod,
  newHeader,
  SEALED_INDEX,
  SealedIndex,
} from "../src/encryption.js";
import { Abandoned, type Files, MemoryFiles } from "../src/files.js";
import { parseGraph } from "../src/graph.js";
import { randomId } from "../src/ids.js";
import type { Layout } from "../src/layout.js";
import { storeKept } from "../src/node/store-kept.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { StepWrites } from "../src/pod.js";
import { PowerCut } from "./power-cut.js";
import { Refusal } from "../src/refusal.js";
import type { Triple } from "../src/rdf.js";
import { References } from "../src/references.js";
import {
  layout,
  replayed,
  RUNTIME,
  storyFrom,
  vocabulary,
} from "./vocabulary.js";
import { archived, zipOf } from "./zip.js";

const ADDRESS = "https://pod.example/";
const SUBJECT = "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const NOW = "2026-02-01T08:00:00Z";
const newStore = (): OxigraphStore => new OxigraphStore();
const body = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A pod over the files that imports nothing and reads no reference table. */
async function options(pod: Files, laidOut?: Layout): Promise<CorePodOptions> {
  return {
    runtime: RUNTIME,
    pod,
    address: ADDRESS,
    subject: SUBJECT,
    title: "",
    vocabulary: await vocabulary(),
    layout: laidOut ?? (await layout()),
    newStore,
    time: { newId: randomId, now: () => NOW },
    importers: [],
    references: () => Promise.reject(new Error("no tables")),
    keptStore: await storeKept(),
  };
}

/** Each start and each end of the write of a file, in the order they happened. */
interface Event {
  readonly path: string;
  readonly at: "start" | "end";
}

/** Files that take several writes at once, each taking a few milliseconds, and log every start and end. */
class Overlapping extends MemoryFiles {
  readonly log: Event[] = [];

  async #put(path: string, bytes: Uint8Array): Promise<void> {
    this.log.push({ path, at: "start" });
    await new Promise((resolve) => setTimeout(resolve, 3));
    await super.write(path, bytes);
    this.log.push({ path, at: "end" });
  }

  override write(path: string, bytes: Uint8Array): Promise<void> {
    return this.#put(path, bytes);
  }

  async writeMany(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    await Promise.all(
      [...files].map(([path, bytes]) => this.#put(path, bytes)),
    );
  }
}

/** Files that take several writes at once and log the path of each read, with whether it found a file. */
class Reading extends Overlapping {
  readonly reads: { path: string; found: boolean }[] = [];
  lists = 0;

  override list(folder: string): Promise<string[]> {
    this.lists += 1;
    return super.list(folder);
  }

  override async read(path: string): Promise<Uint8Array | undefined> {
    const bytes = await super.read(path);
    this.reads.push({ path, found: bytes !== undefined });
    return bytes;
  }
}

/** The log positions of the first start and the last end among the writes of the paths. */
function within(
  log: readonly Event[],
  paths: readonly string[],
): { first: number; last: number } {
  const at = (kind: Event["at"]): number[] =>
    log.flatMap((event, n) =>
      event.at === kind && paths.includes(event.path) ? [n] : [],
    );
  if (at("start").length === 0) throw new Error(`${paths} were never written`);
  return { first: Math.min(...at("start")), last: Math.max(...at("end")) };
}

/** Whether the write of one of the paths started while another of them was being written. */
function overlaps(log: readonly Event[], paths: readonly string[]): boolean {
  let open = 0;
  for (const event of log) {
    if (!paths.includes(event.path)) continue;
    if (event.at === "end") open -= 1;
    else if ((open += 1) > 1) return true;
  }
  return false;
}

/**
 * A step writes its files in an order that leaves the pod readable if the step stops part way: the file describing
 * the act goes last, so no pod names an act whose files are missing.
 * @rule runtime/write-order.feature W1
 */
describe("Writing a step's files in order · CorePod.import(), StepWrites.commit()", () => {
  describe("given files that take several writes at once, CorePod.import()", () => {
    let ranked: { path: string; rank: number }[];
    let log: readonly Event[];

    before(async () => {
      let files: Overlapping | undefined;
      const { pod, steps } = await replayed(
        "runtime/arrivals.feature",
        "each record's first arrival is its first version and a revision that follows none",
        {
          importers: [appleHealthExport],
          pod: (address) => (files = new Overlapping(address)),
        },
      );
      log = files?.log ?? [];
      ranked = [];
      for (const path of steps[1]?.wrote ?? []) {
        if (!(await layout()).isRdf(path)) {
          ranked.push({ path, rank: 0 });
          continue;
        }
        const { triples } = await parseGraph(
          (await pod.read(path)) ?? new Uint8Array(),
          pod.iri + path,
          newStore,
        );
        const said = (term: string): boolean =>
          triples.some(([, p, o]) => p.value === term || o.value === term);
        ranked.push({
          path,
          rank: said(`${PROV}used`) ? 2 : said(`${CASCADE}Revision`) ? 1 : 0,
        });
      }
    });

    it("starts none of its revisions before every content-addressed file is written, and its description before every revision is", () => {
      const of = (rank: number): string[] =>
        ranked.filter((file) => file.rank === rank).map(({ path }) => path);
      for (const [earlier, later] of [
        [0, 1],
        [1, 2],
      ] as const)
        assert.ok(
          within(log, of(earlier)).last < within(log, of(later)).first,
          `a file of rank ${later} was started before every file of rank ${earlier} was written`,
        );
    });
  });

  describe("given an open that adopts versions 2 and 3 of a table and files one matcher judgment, CorePod.open()", () => {
    let kinds: string[];

    before(async () => {
      const { pod, steps } = await replayed(
        "runtime/opening.feature",
        "adopting files no Same the adopted rows still join, and a Same of each pair only they join",
      );
      kinds = [];
      for (const path of steps.at(-1)?.wrote ?? []) {
        const { triples } = await parseGraph(
          (await pod.read(path)) ?? new Uint8Array(),
          pod.iri + path,
          newStore,
        );
        const version = triples.find(
          ([, predicate]) => predicate.value === "http://purl.org/pav/version",
        );
        const states = (term: string): boolean =>
          triples.some(([, , object]) => object.value === term);
        kinds.push(
          states(`${CASCADE}MatcherRun`)
            ? "run"
            : states(`${CASCADE}Judgment`)
              ? "judgment"
              : states(`${CASCADE}MatcherJudgmentAssertion`)
                ? "assertion"
                : `version ${version?.[2].value ?? "?"}`,
        );
      }
    });

    it("writes its judgment first, then the description of each version it adopts, oldest first, and the file of its matcher run last", () => {
      assert.deepEqual(kinds, [
        "judgment",
        "assertion",
        "version 2",
        "version 3",
        "run",
      ]);
    });
  });

  describe("StepWrites.commit()", () => {
    const waved = (
      waves: readonly (number | undefined)[],
    ): { writes: StepWrites; paths: string[] } => {
      const writes = new StepWrites();
      const paths = waves.map((_, n) => `files/${n}`);
      waves.forEach((wave, n) =>
        writes.add(paths[n] ?? "", body(`${n}`), wave),
      );
      return { writes, paths };
    };

    it("writes the files of one wave several at once", async () => {
      const { writes, paths } = waved([1, 1, 1, 1]);
      const pod = new Overlapping(ADDRESS);
      await writes.commit(pod);
      assert.ok(overlaps(pod.log, paths), "the wave was written one at a time");
    });

    it("starts no file of a wave before every file of the wave before it is written, and its act's file after all", async () => {
      const { writes, paths } = waved([1, 1, 2, 2, 3]);
      writes.act({ name: "urn:act", path: "acts/a", triples: [] });
      const pod = new Overlapping(ADDRESS);
      const committed = await writes.commit(pod);
      const waves = [
        paths.slice(0, 2),
        paths.slice(2, 4),
        paths.slice(4),
        ["acts/a"],
      ];
      for (const [n, wave] of waves.slice(1).entries())
        assert.ok(
          within(pod.log, waves[n] ?? []).last < within(pod.log, wave).first,
          `${wave} started before ${waves[n]} was written`,
        );
      assert.deepEqual(committed, [...paths, "acts/a"]);
    });

    it("writes a file with no wave alone, in its place, splitting the wave around it in two", async () => {
      const { writes, paths } = waved([1, 1, undefined, 1, 1]);
      const pod = new Overlapping(ADDRESS);
      await writes.commit(pod);
      const [one, two, alone, three, four] = paths as [
        string,
        string,
        string,
        string,
        string,
      ];
      assert.ok(
        within(pod.log, [one, two]).last < within(pod.log, [alone]).first,
      );
      assert.ok(
        within(pod.log, [alone]).last < within(pod.log, [three, four]).first,
      );
    });

    it("writes every file in one `writeAll` where the files write none several at once, whatever the waves", async () => {
      const { writes, paths } = waved([1, 1, 2, 3]);
      writes.act({ name: "urn:act", path: "acts/a", triples: [] });
      const files = new MemoryFiles(ADDRESS);
      const batches: string[][] = [];
      await writes.commit({
        iri: ADDRESS,
        read: (path) => files.read(path),
        list: (folder) => files.list(folder),
        write: (path) => Promise.reject(new Error(`${path} written alone`)),
        writeAll: async (written) => {
          batches.push([...written].map(([path]) => path));
        },
      });
      assert.deepEqual(batches, [[...paths, "acts/a"]]);
    });

    it("rejects with the failure of a wave, and starts no file of a later wave and not its act's file", async () => {
      const { writes } = waved([1, 1, 2, 3]);
      writes.act({ name: "urn:act", path: "acts/a", triples: [] });
      const files = new MemoryFiles(ADDRESS);
      const started: string[] = [];
      const failure = new Error("the first wave fails");
      await assert.rejects(
        writes.commit({
          iri: ADDRESS,
          read: (path) => files.read(path),
          list: (folder) => files.list(folder),
          write: async (path) => {
            started.push(path);
          },
          writeMany: async (written) => {
            started.push(...[...written].map(([path]) => path));
            throw failure;
          },
        }),
        failure,
      );
      assert.deepEqual(started, ["files/0", "files/1"]);
    });
  });
});

/**
 * The pod's files as a step writes them, `CorePod.files`, hold the pod's listing: a file whose name fixes its bytes
 * that the listing lacks is not read before it is written, and any other is read, so a step never writes over a file
 * another session wrote with other bytes.
 */
describe("Checking the pod for a step's files before writing them · CorePod.files, StepWrites.commit()", () => {
  const FRESH = ["files/0", "files/1", "files/2", "files/3"];

  /** A created pod over files that log their reads, and the files, the log emptied. */
  async function listed(): Promise<{ files: Reading; pod: CorePod }> {
    const files = new Reading(ADDRESS);
    const pod = new CorePod(await options(files));
    await pod.create();
    files.reads.length = 0;
    files.log.length = 0;
    return { files, pod };
  }

  /** Four files whose names fix their bytes, in two waves, and an act. */
  const waved = (): StepWrites => {
    const writes = new StepWrites();
    FRESH.forEach((path, n) =>
      writes.add(path, body(path), n < 2 ? 1 : 2, "version"),
    );
    writes.act({ name: "urn:act", path: "acts/a", triples: [] });
    return writes;
  };

  it("reads no file whose name fixes its bytes and the listing lacks, and reads the act's file", async () => {
    const { files, pod } = await listed();
    await waved().commit(pod.files);
    assert.deepEqual(files.reads, [{ path: "acts/a", found: false }]);
    for (const path of [...FRESH, "acts/a"])
      assert.ok(await files.read(path), `${path} was not written`);
  });

  it("does not write again a file the listing holds with the same bytes", async () => {
    const { files, pod } = await listed();
    await pod.files.write("files/0", body("files/0"));
    files.log.length = 0;
    const same = new StepWrites();
    same.add("files/0", body("files/0"));
    same.add("files/1", body("files/1"));
    await same.commit(pod.files);
    assert.deepEqual(
      files.log.filter(({ at }) => at === "start").map(({ path }) => path),
      ["files/1"],
    );
  });

  it("refuses a file the listing holds with other bytes", async () => {
    const { pod } = await listed();
    await pod.files.write("files/0", body("files/0"));
    const other = new StepWrites();
    other.add("files/0", body("other bytes"));
    await assert.rejects(other.commit(pod.files), {
      message: "files/0 is in the pod already, holding other bytes",
    });
  });

  it("writes on a retry after a failed wave only what that wave left unwritten", async () => {
    const files = new Reading(ADDRESS);
    let failing = true;
    files.writeMany = async (written) => {
      const [first] = [...written];
      if (!failing) return Overlapping.prototype.writeMany.call(files, written);
      if (first !== undefined) await files.write(first[0], first[1]);
      throw new Error("the first wave fails");
    };
    const pod = new CorePod(await options(files));
    await pod.create();
    await assert.rejects(waved().commit(pod.files), /the first wave fails/);
    failing = false;
    assert.deepEqual(await waved().commit(pod.files), [
      ...FRESH.slice(1),
      "acts/a",
    ]);
  });

  it("writes over a file whose name fixes its bytes that reached the pod after the listing, with the bytes it holds", async () => {
    const { files, pod } = await listed();
    await files.write("files/0", body("files/0"));
    const writes = new StepWrites();
    writes.add("files/0", body("files/0"), undefined, "version");
    await writes.commit(pod.files);
    assert.equal(
      new TextDecoder().decode(await files.read("files/0")),
      "files/0",
    );
  });

  it("refuses a file whose name does not fix its bytes that another session wrote after the listing with other bytes, and leaves it", async () => {
    const files = new Reading(ADDRESS);
    const shared = await options(files);
    const mine = new CorePod(shared);
    await mine.create();
    await new CorePod(shared).files.write(
      "judgments/x.ttl",
      body("the other session's"),
    );
    const writes = new StepWrites();
    writes.add("judgments/x.ttl", body("this session's"));
    await assert.rejects(writes.commit(mine.files), {
      message: "judgments/x.ttl is in the pod already, holding other bytes",
    });
    assert.equal(
      new TextDecoder().decode(await files.read("judgments/x.ttl")),
      "the other session's",
    );
  });

  it("lists nothing for a commit of no file and no act", async () => {
    const files = new Reading(ADDRESS);
    const pod = new CorePod(await options(files));
    await new StepWrites().commit(pod.files);
    assert.equal(files.lists, 0);
  });

  it("takes a file an archive holds as in the pod, and does not write it loose", async () => {
    const held =
      "records/conditions/bb/bb000000-0000-4000-8000-000000000002.ttl";
    const host = new Reading(ADDRESS);
    const turtle = body("<urn:x:h> <urn:x:is> <urn:x:held> .\n");
    await archived(host, zipOf([{ path: held, bytes: turtle }]));
    const laidOut = await layout();
    const pod = new CorePod(
      await options(archivedFiles(host, laidOut), laidOut),
    );
    await pod.create();
    const writes = new StepWrites();
    writes.add(held, turtle, undefined, "version");
    assert.deepEqual(await writes.commit(pod.files), []);
    assert.equal(await host.read(held), undefined);
  });

  it("refuses an act whose file is in the pod already, and writes none of the step's files", async () => {
    const { files, pod } = await listed();
    await files.write("acts/a", body("an earlier act"));
    await assert.rejects(waved().commit(pod.files), {
      message: "acts/a is in the pod already",
    });
    assert.equal(await files.read(FRESH[0]!), undefined);
  });
});

/** Files whose writes fail while `failing` is set, as a Solid server's 5xx or a dropped connection fails them. */
class Unwritable extends MemoryFiles {
  failing = false;

  #check(): void {
    if (this.failing) throw new Error("the server is down");
  }

  override async write(path: string, bytes: Uint8Array): Promise<void> {
    this.#check();
    return super.write(path, bytes);
  }

  override async writeNew(path: string, bytes: Uint8Array): Promise<boolean> {
    this.#check();
    return super.writeNew(path, bytes);
  }

  override async replace(
    path: string,
    bytes: Uint8Array,
    holds: Uint8Array | undefined,
  ): Promise<boolean> {
    this.#check();
    return super.replace(path, bytes, holds);
  }
}

/**
 * A matcher run whose files the pod fails to take leaves the store as it was: the run made again files what the rule
 * gives, as though the first had never run.
 * @rule runtime/matcher.feature M3
 */
describe("Running the matcher again after a run the pod failed to write · CorePod.match(), CorePod.matchWithTheOwed()", () => {
  // Cleo's entry brings Aspirin, Bayer aspirin and Ecotrin, all RxNorm 1191: two Sames by code (M3's example).
  it("files the run's Sames in the pod", async () => {
    const files = await vocabulary();
    const { story, folder } = await storyFrom(
      "runtime/matcher.feature",
      "three records of one code are two judgments, each record compared with those taken before it",
    );
    const pod = new Unwritable(story.address);
    const core = new CorePod({
      ...(await options(pod)),
      address: story.address,
      subject: story.subject,
      references: () =>
        References.of(files, `${folder}/references/`, newStore, files),
    });
    assert.equal((await core.create()).refused, undefined);
    const path = "runtime/scripted-input/cleo/entries/entry.ttl";
    const entered = await core.enter({
      bytes: (await files.read(path)) ?? new Uint8Array(),
      base: files.iri + path,
      name: path,
    });
    assert.equal(entered.refused, undefined);
    pod.failing = true;
    await assert.rejects(core.match(entered.activity), /the server is down/);
    pod.failing = false;
    assert.equal((await core.matchWithTheOwed()).refused, undefined);

    const triples: Triple[] = [];
    for (const at of await pod.list(""))
      if (at.endsWith(".ttl"))
        triples.push(
          ...(
            await parseGraph(
              (await pod.read(at)) ?? new Uint8Array(),
              story.address + at,
              newStore,
            )
          ).triples,
        );
    const objects = (subject: string, property: string) =>
      triples
        .filter(([s, p]) => s.value === subject && p.value === property)
        .map(([, , o]) => o.value);
    const name = new Map(
      triples
        .filter(([, p]) => p.value === `${CASCADE}allergenName`)
        .flatMap(([version, , named]) =>
          objects(version.value, `${PROV}specializationOf`).map(
            (record) => [record, named.value] as const,
          ),
        ),
    );
    const aspirins = new Set(["Aspirin", "Bayer aspirin", "Ecotrin"]);
    const sames = triples
      .filter(
        ([, p, o]) =>
          p.value === `${CASCADE}verdict` && o.value === `${CASCADE}Same`,
      )
      .map(([same]) =>
        objects(same.value, `${PROV}hadMember`)
          .map((member) => name.get(member) ?? member)
          .sort(),
      )
      .filter((members) => members.every((member) => aspirins.has(member)))
      .sort();
    assert.deepEqual(sames, [
      ["Aspirin", "Bayer aspirin"],
      ["Bayer aspirin", "Ecotrin"],
    ]);
  });
});

/** What a person states is filed where the layout places it, and recorded by whoever runs the pod (N10). */
describe("Keeping the store after a step · CorePod.create()", () => {
  // A browser's shelf can refuse to save (its quota is full) once the step's files are written: the step stands, and
  // the failed keep is said beside it.
  it("gives the step as done, its files written, and says why the store was not kept", async () => {
    const kept = await storeKept();
    const files = new MemoryFiles(ADDRESS);
    const pod = new CorePod({
      ...(await options(files)),
      keptStore: async (...args) => ({
        ...(await kept(...args)),
        keep: () => Promise.reject(new Error("the shelf is full")),
      }),
    });
    const created = await pod.create();
    assert.equal(created.refused, undefined);
    assert.ok(created.wrote.length > 0);
    assert.deepEqual(
      (await files.list(""))
        .filter((path) => created.wrote.includes(path))
        .sort(),
      [...created.wrote].sort(),
    );
    assert.equal(created.notKept, "the shelf is full");
  });

  // The store can fail to take a step's files (a SQLite error) once the act is in the pod: the writer's next act still
  // chains from that act's snapshot, so the pod's history does not branch.
  it("chains the writer's next act from an act whose files the store failed to take", async () => {
    const kept = await storeKept();
    const files = new MemoryFiles(ADDRESS);
    let fail = false;
    const pod = new CorePod({
      ...(await options(files)),
      keptStore: async (...args) => {
        const store = await kept(...args);
        return {
          ...store,
          written: (written) =>
            fail
              ? Promise.reject(new Error("the store failed"))
              : store.written(written),
        };
      },
    });
    const entry = async (name: string) => {
      const source = await vocabulary();
      const path = `runtime/scripted-input/cleo/entries/${name}.ttl`;
      return {
        bytes: (await source.read(path)) ?? new Uint8Array(),
        base: source.iri + path,
        name: path,
      };
    };
    assert.equal((await pod.create()).refused, undefined);
    assert.equal((await pod.enter(await entry("entry"))).refused, undefined);
    fail = true;
    await assert.rejects(
      pod.enter(await entry("second-entry")),
      /the store failed/,
    );
    fail = false;
    assert.equal(
      (await pod.enter(await entry("third-entry"))).refused,
      undefined,
    );

    const snapshots = new Set<string>();
    const parents = new Set<string>();
    for (const path of await files.list(""))
      if (path.endsWith(".ttl")) {
        const { triples } = await parseGraph(
          (await files.read(path)) ?? new Uint8Array(),
          ADDRESS + path,
          newStore,
        );
        for (const [s, p, o] of triples) {
          if (p.value === RDF_TYPE && o.value === `${CASCADE}Snapshot`)
            snapshots.add(s.value);
          if (
            p.value === `${CASCADE}firstParentSnapshot` ||
            p.value === `${CASCADE}mergedParentSnapshot`
          )
            parents.add(o.value);
        }
      }
    assert.equal(snapshots.size, 3);
    assert.deepEqual(
      [...snapshots].filter((snapshot) => !parents.has(snapshot)),
      [pod.head?.snapshot],
    );
  });
});

/** Files whose commit at the end of the outermost `together` is refused, as another opening's write refuses it: what the call wrote is gone. */
class RefusingCommit extends MemoryFiles {
  refuse = false;
  #depth = 0;

  async together<T>(run: () => Promise<T>): Promise<T> {
    this.#depth += 1;
    const held = new Map<string, Uint8Array>();
    if (this.#depth === 1 && this.refuse)
      for (const path of await this.list(""))
        held.set(path, (await this.read(path)) ?? new Uint8Array());
    try {
      const result = await run();
      if (this.#depth === 1 && this.refuse) {
        await this.remove(await this.list(""));
        for (const [path, bytes] of held) await this.write(path, bytes);
        throw new Refusal("the pod was written by another opening");
      }
      return result;
    } finally {
      this.#depth -= 1;
    }
  }
}

/**
 * Files that count what a write call writes inside its `together`, and throw at the write after `failAfter` of them, as a
 * disk that fills does. Its commit then stands, or, when `refuse` is set, is refused as another opening's write refuses
 * it, and what the call wrote is gone.
 */
class FailingCall extends MemoryFiles {
  refuse = false;
  failAfter = Infinity;
  writes = 0;
  #depth = 0;

  #counted(): void {
    if (this.#depth === 0) return;
    this.writes += 1;
    if (this.writes > this.failAfter) throw new Error("the disk is full");
  }

  override async write(path: string, bytes: Uint8Array): Promise<void> {
    this.#counted();
    return super.write(path, bytes);
  }

  override async writeNew(path: string, bytes: Uint8Array): Promise<boolean> {
    this.#counted();
    return super.writeNew(path, bytes);
  }

  async together<T>(run: () => Promise<T>): Promise<T> {
    this.#depth += 1;
    if (this.#depth === 1) this.writes = 0;
    const held = new Map<string, Uint8Array>();
    if (this.#depth === 1 && this.refuse)
      for (const path of await this.list(""))
        held.set(path, (await this.read(path)) ?? new Uint8Array());
    try {
      return await run();
    } catch (error) {
      if (this.#depth === 1 && this.refuse) {
        const limit = this.failAfter;
        this.failAfter = Infinity;
        await this.remove(await this.list(""));
        for (const [path, bytes] of held) await this.write(path, bytes);
        this.failAfter = limit;
      }
      throw error;
    } finally {
      this.#depth -= 1;
    }
  }
}

/**
 * Files whose commit lands and then throws, as a flush of a name does that fails after the link: everything the call wrote
 * stays, and the call still fails with an error that is no refusal.
 */
class LandingThenThrowing extends MemoryFiles {
  throws = false;
  #depth = 0;

  async together<T>(run: () => Promise<T>): Promise<T> {
    this.#depth += 1;
    try {
      const result = await run();
      if (this.#depth === 1 && this.throws)
        throw new Error("the name could not be flushed");
      return result;
    } finally {
      this.#depth -= 1;
    }
  }
}

describe("A write call that throws, or whose commit is refused · CorePod", () => {
  const entry = async (name: string) => {
    const source = await vocabulary();
    const path = `runtime/scripted-input/cleo/entries/${name}.ttl`;
    return {
      bytes: (await source.read(path)) ?? new Uint8Array(),
      base: source.iri + path,
      name: path,
    };
  };

  /** The acts the pod holds make one chain: one head, and no act naming a parent the pod does not hold. */
  async function assertChained(files: Files, pod: CorePod, count: number) {
    const snapshots = new Set<string>();
    const parents = new Set<string>();
    for (const path of await files.list(""))
      if (path.endsWith(".ttl")) {
        const { triples } = await parseGraph(
          (await files.read(path)) ?? new Uint8Array(),
          ADDRESS + path,
          newStore,
        );
        for (const [s, p, o] of triples) {
          if (p.value === RDF_TYPE && o.value === `${CASCADE}Snapshot`)
            snapshots.add(s.value);
          if (
            p.value === `${CASCADE}firstParentSnapshot` ||
            p.value === `${CASCADE}mergedParentSnapshot`
          )
            parents.add(o.value);
        }
      }
    assert.equal(snapshots.size, count);
    assert.deepEqual(
      [...snapshots].filter((snapshot) => !parents.has(snapshot)),
      [pod.head?.snapshot],
    );
    assert.deepEqual(
      [...parents].filter((parent) => !snapshots.has(parent)),
      [],
    );
  }

  it("leaves the writer's head and the acts it chains from as they were when the commit is refused, so that the next act chains from the last act the pod holds", async () => {
    const files = new RefusingCommit(ADDRESS);
    const pod = new CorePod(await options(files));
    assert.equal((await pod.create()).refused, undefined);
    assert.equal((await pod.enter(await entry("entry"))).refused, undefined);
    const held = pod.head?.snapshot;
    files.refuse = true;
    await assert.rejects(
      pod.enter(await entry("second-entry")),
      /written by another opening/,
    );
    files.refuse = false;
    assert.equal(pod.head?.snapshot, held);
    assert.equal(
      (await pod.enter(await entry("third-entry"))).refused,
      undefined,
    );
    await assertChained(files, pod, 2);
  });

  it("chains the next act from what the pod holds when a commit lands and still throws, so that one chain holds every write", async () => {
    const files = new LandingThenThrowing(ADDRESS);
    const pod = new CorePod(await options(files));
    await pod.create();
    await pod.enter(await entry("entry"));
    files.throws = true;
    await assert.rejects(
      pod.enter(await entry("second-entry")),
      /could not be flushed/,
    );
    files.throws = false;
    assert.equal(
      (await pod.enter(await entry("third-entry"))).refused,
      undefined,
    );
    await assertChained(files, pod, 3);
  });

  /** A sealed pod, whose commit of its index is made and then fails to flush the name of the file, as the fsync of a folder does after a link. */
  it("chains the next act from the acts the pod holds when the pod's index lands and its name then fails to flush, and a pod opened again holds one chain with every write", async () => {
    const derive: DeriveKey = async (secret, salt) =>
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new Uint8Array([...secret, ...salt]),
        ),
      );
    const SECRET = "abacus abdomen abdominal abide abiding zoom";
    class FlushFailing extends MemoryFiles {
      failing = false;
      override async writeNew(
        path: string,
        bytes: Uint8Array,
        flushed?: boolean,
      ): Promise<boolean> {
        const made = await super.writeNew(path, bytes);
        if (this.failing && made && path.startsWith(`${SEALED_INDEX}/`)) {
          this.failing = false;
          throw Object.assign(new Error("EIO: the folder did not flush"), {
            code: "EIO",
          });
        }
        void flushed;
        return made;
      }
    }
    const raw = new FlushFailing(ADDRESS);
    const made = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(raw, made));
    const opened = async () => {
      const index = await SealedIndex.open(raw, made.key);
      return new EncryptedFiles(raw, index.key, { index });
    };
    const files = await opened();
    const pod = new CorePod(await options(files));
    await pod.create();
    await pod.enter(await entry("entry"));
    raw.failing = true;
    await assert.rejects(
      pod.enter(await entry("second-entry")),
      /did not flush/,
    );
    const third = await pod.enter(await entry("third-entry"));
    assert.equal(third.refused, undefined);
    await assertChained(files, pod, 3);

    await assertChained(await opened(), pod, 3);
  });

  /**
   * The call's last write throws, after its act is written and the head has moved to it: the pod's commit, which the call
   * does not see, makes the act or, when another opening's write refuses it, drops it. The next act chains from what the
   * pod holds either way.
   */
  for (const refused of [true, false])
    it(`chains the next act from the last act the pod holds when a call throws after writing its act and its commit is ${refused ? "refused" : "made"}`, async () => {
      const counting = new FailingCall(ADDRESS);
      const counted = new CorePod(await options(counting));
      await counted.create();
      await counted.enter(await entry("entry"));
      await counted.enter(await entry("second-entry"));
      const total = counting.writes;
      assert.ok(total > 1, `${total} writes`);

      const files = new FailingCall(ADDRESS);
      const pod = new CorePod(await options(files));
      await pod.create();
      await pod.enter(await entry("entry"));
      files.refuse = refused;
      files.failAfter = total - 1;
      await assert.rejects(
        pod.enter(await entry("second-entry")),
        /the disk is full/,
      );
      files.failAfter = Infinity;
      files.refuse = false;
      assert.equal(
        (await pod.enter(await entry("third-entry"))).refused,
        undefined,
      );
      await assertChained(files, pod, refused ? 2 : 3);
    });
});

describe("Filing what a person states · CorePod.judge()", () => {
  const SALLY = "urn:uuid:143730b3-312d-8238-842b-750e73ed9da6";
  const ENTERER = `${CASCADE}EntererRole`;
  const PREFIXES = `@prefix cascade: <${CASCADE}> .
@prefix oa: <http://www.w3.org/ns/oa#> .
@prefix prov: <${PROV}> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
`;
  const RECORD = "urn:uuid:0f6c2a9e-4d71-4b38-9e05-c8a3f2d61b7e";
  const AGREED = `<urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15> a cascade:Judgment ; cascade:verdict cascade:Agreed ;
  prov:hadMember <${RECORD}> ;
  prov:wasAttributedTo <${SALLY}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${SALLY}> ; prov:hadRole cascade:RelatedPersonRole ] ] ;
  prov:generatedAtTime "2026-03-04T07:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
`;
  const NOTE_ID = "0b664034-d65f-4afe-bfba-06def43af1a6";
  const NOTE = `<urn:uuid:${NOTE_ID}> a oa:Annotation ; oa:motivatedBy oa:questioning ;
  oa:hasTarget <${RECORD}> ;
  oa:hasBody [ a oa:TextualBody ; rdf:value "Is it safe?" ] ;
  prov:wasAttributedTo <${SUBJECT}> ;
  prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${SUBJECT}> ; prov:hadRole cascade:PatientRole ] ] ;
  prov:generatedAtTime "2026-03-04T07:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
`;
  const WITHDRAWN = `<urn:uuid:2a2356dc-7edd-4d2a-b6ee-24afdfda38cd> a prov:Activity ;
  prov:invalidated <urn:uuid:${NOTE_ID}> ;
  prov:wasAssociatedWith <${SUBJECT}> ;
  prov:startedAtTime "2026-03-04T09:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
`;

  const newPod = async (): Promise<CorePod> =>
    new CorePod(await options(new MemoryFiles(ADDRESS)));
  const file = (turtle: string) => ({
    name: "it.ttl",
    base: ADDRESS,
    bytes: body(PREFIXES + turtle),
  });

  /** Files `turtle` and says where it went and who is recorded as having written it down. */
  async function filed(
    turtle: string,
    recorder?: string,
  ): Promise<{ path: string; recorders: string[] }> {
    const pod = await newPod();
    const { wrote, refused } = await pod.judge(file(turtle), recorder);
    assert.equal(refused, undefined);
    const [path = ""] = wrote;
    const { triples } = await parseGraph(
      (await pod.files.read(path)) ?? new Uint8Array(),
      ADDRESS + path,
      newStore,
    );
    const of = (s: string, p: string) =>
      triples.filter((t) => t[0].value === s && t[1].value === p);
    const recorders = triples.flatMap(([, p, association]) =>
      p.value === `${PROV}qualifiedAssociation` &&
      of(association.value, `${PROV}hadRole`).some(
        (t) => t[2].value === ENTERER,
      )
        ? of(association.value, `${PROV}agent`).map((t) => t[2].value)
        : [],
    );
    return { path, recorders };
  }

  it("files a retraction that states `prov:used` with the retractions, not with the imports", async () => {
    const laidOut = await layout();
    const name = "urn:uuid:3b9e2d47-8c15-4f6a-a0d2-7e5c1b9f4a63";
    const { wrote } = await (
      await newPod()
    ).judge(
      file(`<${name}> a prov:Activity ;
  prov:invalidated <${RECORD}> ;
  prov:used <urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48> ;
  prov:wasAssociatedWith <${SUBJECT}> .
`),
    );
    assert.deepEqual(wrote, [
      laidOut.place(`${PROV}Activity`, [`${PROV}invalidated`]).path(name),
    ]);
  });

  it("keeps a Same of records the pod does not hold, and writes nothing for it again at another time", async () => {
    const pod = await newPod();
    const same = (time: string) =>
      file(`<urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15> a cascade:Judgment ; cascade:verdict cascade:Same ;
  prov:hadMember <${RECORD}>, <urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48> ;
  prov:generatedAtTime "${time}"^^<http://www.w3.org/2001/XMLSchema#dateTime> ;
  prov:wasAttributedTo <${SUBJECT}> .
`);
    const first = await pod.judge(same("2026-03-04T07:00:00Z"));
    const revision = await pod.revision();
    const retry = await pod.judge(same("2026-03-04T09:00:00Z"));
    assert.deepEqual([first.refused, first.wrote.length], [undefined, 1]);
    assert.deepEqual([retry.refused, retry.wrote], [undefined, []]);
    assert.equal(await pod.revision(), revision);
  });

  it("records a judgment that names no recorder by whoever runs the pod", async () => {
    assert.deepEqual((await filed(AGREED, SALLY)).recorders, [SALLY]);
  });

  it("records it by the subject when the pod is not told who runs it", async () => {
    assert.deepEqual((await filed(AGREED)).recorders, [SUBJECT]);
  });

  it("keeps the recorder a judgment names, and adds no second", async () => {
    const named = AGREED.replace(
      `prov:hadRole cascade:RelatedPersonRole ] ]`,
      `prov:hadRole cascade:RelatedPersonRole ] , [ prov:agent <${SUBJECT}> ; prov:hadRole cascade:EntererRole ] ]`,
    );
    assert.deepEqual((await filed(named, SALLY)).recorders, [SUBJECT]);
  });

  it("files a note under its own name in the folder the layout gives what states oa:motivatedBy, recorded as a judgment is", async () => {
    const laidOut = await layout();
    const { path, recorders } = await filed(NOTE, SALLY);
    assert.equal(
      path,
      laidOut
        .place("http://www.w3.org/ns/oa#Annotation", [
          "http://www.w3.org/ns/oa#motivatedBy",
        ])
        .path(`urn:uuid:${NOTE_ID}`),
    );
    assert.deepEqual(recorders, [SALLY]);
  });

  it("files a retraction of a note with the retractions, naming its recorder on its own association", async () => {
    const laidOut = await layout();
    const { path, recorders } = await filed(WITHDRAWN, SALLY);
    assert.equal(
      path,
      laidOut
        .place(`${PROV}Activity`, [`${PROV}invalidated`])
        .path("urn:uuid:2a2356dc-7edd-4d2a-b6ee-24afdfda38cd"),
    );
    assert.deepEqual(recorders, [SALLY]);
  });

  it("refuses a recorder that is no IRI, naming the option, and writes nothing", async () => {
    const refused = await (await newPod()).judge(file(AGREED), "not an iri");
    assert.match(refused.refused ?? "", /the option recorder/);
    assert.deepEqual(refused.wrote, []);
  });

  it("refuses a file that holds a judgment and a note", async () => {
    const both = await (await newPod()).judge(file(AGREED + NOTE));
    assert.match(both.refused ?? "", /1 judgments, 1 notes/);
    assert.deepEqual(both.wrote, []);
  });

  it("refuses an annotation that states no motivation", async () => {
    const unmotivated = await (
      await newPod()
    ).judge(file(NOTE.replace("oa:motivatedBy oa:questioning ;", "")));
    assert.match(unmotivated.refused ?? "", /0 notes/);
    assert.deepEqual(unmotivated.wrote, []);
  });

  it("writes nothing, and refuses nothing, for a note it is given again whose file types its recorder", async () => {
    const pod = await newPod();
    const typed = file(`${NOTE}<${SALLY}> a prov:Person .\n`);
    assert.equal((await pod.judge(typed, SALLY)).wrote.length, 1);
    const again = await pod.judge(typed, SALLY);
    assert.deepEqual([again.refused, again.wrote], [undefined, []]);
  });

  it("writes nothing, and refuses nothing, for a note it is given again whose file does not type its recorder", async () => {
    const pod = await newPod();
    assert.equal((await pod.judge(file(NOTE), SALLY)).wrote.length, 1);
    const again = await pod.judge(file(NOTE), SALLY);
    assert.deepEqual([again.refused, again.wrote], [undefined, []]);
  });

  it("refuses a note under the name of a note it holds stating something else", async () => {
    const pod = await newPod();
    await pod.judge(file(NOTE), SALLY);
    const other = await pod.judge(
      file(NOTE.replace("Is it safe?", "Is it fine?")),
      SALLY,
    );
    assert.match(other.refused ?? "", /states something else/);
    assert.deepEqual(other.wrote, []);
  });

  it("refuses a note under the name of a judgment the pod holds, and writes nothing", async () => {
    const pod = await newPod();
    await pod.judge(file(AGREED), SALLY);
    const note = await pod.judge(
      file(
        NOTE.replace(
          `urn:uuid:${NOTE_ID}`,
          "urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15",
        ),
      ),
      SALLY,
    );
    assert.match(note.refused ?? "", /name of something else/);
    assert.deepEqual(note.wrote, []);
  });

  it("refuses a note given again under another recorder, naming both", async () => {
    const pod = await newPod();
    await pod.judge(file(NOTE), SALLY);
    const other = await pod.judge(file(NOTE), SUBJECT);
    assert.match(other.refused ?? "", /recorded by/);
    assert.ok(other.refused?.includes(SALLY), other.refused);
    assert.ok(other.refused?.includes(SUBJECT), other.refused);
  });
});

describe("Retitling a pod · CorePod.retitle(), CorePod.revision()", () => {
  for (const title of ["sep after", "para x", "  ", "a\nb"])
    it(`leaves the revision as it was for the title ${JSON.stringify(title)}`, async () => {
      const pod = new CorePod(await options(new MemoryFiles(ADDRESS)));
      await pod.create();
      await pod.retitle("plain");
      const titled = await pod.revision();
      await pod.retitle(title);
      assert.equal(await pod.revision(), titled);
    });
});

describe("The pod's revision · podRevision()", () => {
  it("changes with a file the pod loads, and not with one it does not, as a browser's pod.json", async () => {
    const pod = new MemoryFiles(ADDRESS);
    const laidOut = await layout();
    await pod.write("records/a.ttl", body("<urn:x:a> <urn:x:b> <urn:x:c> ."));
    const first = await podRevision(pod, laidOut, ADDRESS);
    await pod.write("pod.json", body("{}"));
    assert.equal(await podRevision(pod, laidOut, ADDRESS), first);
    await pod.write("records/b.ttl", body("<urn:x:a> <urn:x:b> <urn:x:d> ."));
    assert.notEqual(await podRevision(pod, laidOut, ADDRESS), first);
  });
});

describe("Reading what a pod's first write reads as it opens · CorePod.warm()", () => {
  it("reads the vocabulary's shapes and the tables' versions, so that the first entry reads none of them again, and never rejects", async () => {
    const files = await vocabulary();
    const { story, folder } = await storyFrom(
      "runtime/matcher.feature",
      "three records of one code are two judgments, each record compared with those taken before it",
    );
    const reads: string[] = [];
    const counting: Files = {
      iri: files.iri,
      read: (path) => {
        reads.push(path);
        return files.read(path);
      },
      write: (path, bytes) => files.write(path, bytes),
      list: (path) => files.list(path),
    };
    const core = new CorePod({
      ...(await options(new MemoryFiles(story.address))),
      address: story.address,
      subject: story.subject,
      vocabulary: counting,
      references: () =>
        References.of(files, `${folder}/references/`, newStore, files),
    });
    await core.warm();
    const warmed = reads.length;
    assert.ok(warmed > 0, "nothing was read");
    assert.equal((await core.create()).refused, undefined);
    const path = "runtime/scripted-input/cleo/entries/entry.ttl";
    const entered = await core.enter({
      bytes: (await files.read(path)) ?? new Uint8Array(),
      base: files.iri + path,
      name: path,
    });
    assert.equal(entered.refused, undefined, entered.refused);
    assert.deepEqual(reads.slice(warmed), []);
    const broken = new CorePod(await options(new MemoryFiles(ADDRESS)));
    await broken.warm();
  });
});

/** Files that take everything a write call writes in one commit, as an encrypted pod's index does, and count each path written. */
class Committing extends MemoryFiles {
  readonly written = new Map<string, number>();

  override async write(path: string, bytes: Uint8Array): Promise<void> {
    this.written.set(path, (this.written.get(path) ?? 0) + 1);
    return super.write(path, bytes);
  }

  together<T>(run: () => Promise<T>): Promise<T> {
    return run();
  }
}

describe("What a write call reads and rewrites besides its files · CorePod.judge(), CorePod.enter()", () => {
  const SALLY = "urn:uuid:143730b3-312d-8238-842b-750e73ed9da6";
  const RECORD = "urn:uuid:0f6c2a9e-4d71-4b38-9e05-c8a3f2d61b7e";
  const CALL = {
    requestingPerson: SUBJECT,
    app: "cascade-workbench",
    action: "judge" as const,
    callId: "urn:uuid:5b1c0f6e-7a24-4d93-8e1b-3c9a2f7d4e68",
    body: "{}",
  };
  const AGREED = `@prefix cascade: <${CASCADE}> .
@prefix prov: <${PROV}> .
<urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15> a cascade:Judgment ; cascade:verdict cascade:Agreed ;
  prov:hadMember <${RECORD}> , <urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48> ;
  prov:wasAttributedTo <${SALLY}> ;
  prov:generatedAtTime "2026-03-04T07:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
`;

  it("asks what the pod states of a judgment's name, members and recorder in one read of its store, for the checks before the step and the step's own", async () => {
    let reads = 0;
    const kept = await storeKept();
    const pod = new CorePod({
      ...(await options(new MemoryFiles(ADDRESS))),
      keptStore: async (...made) => {
        const store = await kept(...made);
        return {
          ...store,
          held: new Proxy(store.held, {
            get: (held, key) => {
              const member = Reflect.get(held, key) as unknown;
              if (key !== "statedOf")
                return typeof member === "function"
                  ? member.bind(held)
                  : member;
              return (subjects: readonly string[]) => {
                reads += 1;
                return held.statedOf(subjects);
              };
            },
          }),
        };
      },
    });
    await pod.create();
    reads = 0;
    const done = await pod.judge({
      name: "it.ttl",
      base: ADDRESS,
      bytes: body(AGREED),
    });
    assert.equal(done.refused, undefined);
    assert.equal(reads, 1);
  });

  it("writes the manifest once for a write call, not after each step it takes", async () => {
    const files = new Committing(ADDRESS);
    const laidOut = await layout();
    // A clock that moves on, so that the manifest of each step says something its last did not.
    let seconds = 0;
    const pod = new CorePod({
      ...(await options(files)),
      time: {
        newId: randomId,
        now: () =>
          new Date(Date.UTC(2026, 1, 1, 8, 0, seconds++)).toISOString(),
      },
    });
    await pod.create();
    files.written.clear();
    const done = await pod.judge(
      {
        name: "it.ttl",
        base: ADDRESS,
        bytes: body(AGREED),
      },
      undefined,
      CALL,
    );
    assert.equal(done.refused, undefined);
    assert.ok(done.audited !== undefined, "the call left its audit record");
    assert.equal(files.written.get(laidOut.manifest), 1);
  });
});

describe("Losing power part way through a write call, its audit record and manifest included · CorePod.judge()", () => {
  const SECRET = "abacus abdomen abdominal abide abiding zoom";
  const SALLY = "urn:uuid:143730b3-312d-8238-842b-750e73ed9da6";
  const RECORD = "urn:uuid:0f6c2a9e-4d71-4b38-9e05-c8a3f2d61b7e";
  const derive: DeriveKey = async (secret, salt) =>
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array([...secret, ...salt]),
      ),
    );
  const text = (bytes: Uint8Array | undefined) =>
    new TextDecoder().decode(bytes);
  const judgmentId = (k: number) =>
    `urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b1${k}`;
  const callId = (k: number) =>
    `urn:uuid:5b1c0f6e-7a24-4d93-8e1b-3c9a2f7d4e6${k}`;
  const judgment = (k: number) => ({
    name: `it-${k}.ttl`,
    base: ADDRESS,
    bytes: body(`@prefix cascade: <${CASCADE}> .
@prefix prov: <${PROV}> .
<${judgmentId(k)}> a cascade:Judgment ; cascade:verdict cascade:Agreed ;
  prov:hadMember <${RECORD}> , <urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48> ;
  prov:wasAttributedTo <${SALLY}> ;
  prov:generatedAtTime "2026-03-04T07:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
`),
  });
  const call = (k: number) => ({
    requestingPerson: SUBJECT,
    app: "cascade-workbench",
    action: "judge" as const,
    callId: callId(k),
    body: "{}",
  });
  const CALLS = 2;

  /** A pod made and opened over files that lose power at step `cutAt` of the calls, and the pod after the cut. */
  async function worked(cutAt: number, together = false) {
    const raw = new PowerCut();
    const made = await newHeader(SECRET, derive);
    assert.ok(await madeNewPod(raw, made));
    const open = async (files: Files) => {
      const index = await SealedIndex.open(files, made.key);
      return new EncryptedFiles(files, index.key, { index });
    };
    // A clock that moves on, so that the manifest of each step says something its last did not.
    let seconds = 0;
    const pod = async (files: Files) =>
      new CorePod({
        ...(await options(await open(files))),
        time: {
          newId: randomId,
          now: () =>
            new Date(Date.UTC(2026, 1, 1, 8, 0, seconds++)).toISOString(),
        },
      });
    const first = await pod(raw);
    await first.create();
    raw.arm();
    raw.cutAt = cutAt;
    let finished = 0;
    if (together) {
      try {
        await first.atomically(async () => {
          for (let k = 1; k <= CALLS; k++) {
            const done = await first.judge(judgment(k), undefined, call(k));
            assert.equal(done.refused, undefined);
          }
        });
        finished = raw.cut ? 0 : CALLS;
      } catch {
        // Cut: what the disk holds says how far it got.
      }
      return { raw, finished, pod };
    }
    for (; finished < CALLS; finished++) {
      try {
        const done = await first.judge(
          judgment(finished + 1),
          undefined,
          call(finished + 1),
        );
        assert.equal(done.refused, undefined);
        assert.ok(done.audited !== undefined);
      } catch {
        break;
      }
      if (raw.cut) break;
    }
    return { raw, finished, pod };
  }

  /** Whether the pod's files hold a judgment, and whether they hold the audit record of its call. */
  async function held(files: Files, k: number) {
    let judged = false;
    let audited = false;
    for (const path of await files.list(""))
      if (path.endsWith(".ttl")) {
        const turtle = text(await files.read(path));
        judged ||= turtle.includes(judgmentId(k));
        audited ||= turtle.includes(callId(k));
      }
    return { judged, audited };
  }

  it("opens, whatever step of a write call, its audit record and manifest the power is lost at, with every call that finished whole and the call that did not whole or not there, and writes on", async () => {
    const { raw: whole, finished } = await worked(Infinity);
    assert.equal(finished, CALLS);
    const steps = whole.steps;
    // Each commit writes its pack, its index and the mark, and removes what it replaced.
    assert.ok(steps >= CALLS * 4, `${steps} steps`);
    for (const loose of ["absent", "empty"] as const)
      for (let cutAt = 1; cutAt <= steps; cutAt++) {
        const { raw, finished: done, pod } = await worked(cutAt);
        const where = `${loose}, cut at step ${cutAt}`;
        const disk = await raw.crashed(loose);
        const again = await pod(disk);
        for (let k = 1; k <= CALLS; k++) {
          const { judged, audited } = await held(again.files, k);
          // A call is whole or not there: its judgment and its audit record are written in one commit.
          assert.equal(
            judged,
            audited,
            `${where}: call ${k} judged ${judged}, audited ${audited}`,
          );
          if (k <= done)
            assert.ok(judged, `${where}: call ${k} was finished and is gone`);
          if (k > done + 1)
            assert.ok(!judged, `${where}: call ${k} was never made`);
        }
        const next = await again.judge(
          judgment(CALLS + 1),
          undefined,
          call(CALLS + 1),
        );
        assert.equal(next.refused, undefined, where);
        assert.ok(next.audited !== undefined, where);
        const reopened = await pod(disk);
        assert.ok((await held(reopened.files, CALLS + 1)).judged, where);
      }
  });

  it("opens, whatever step the power is lost at, holding all of the calls of one atomically or none of them, and writes on", async () => {
    const { raw: whole, finished } = await worked(Infinity, true);
    assert.equal(finished, CALLS);
    const steps = whole.steps;
    assert.ok(steps >= 4, `${steps} steps`);
    let some = 0;
    let all = 0;
    for (const loose of ["absent", "empty"] as const)
      for (let cutAt = 1; cutAt <= steps; cutAt++) {
        const { raw, pod } = await worked(cutAt, true);
        const where = `${loose}, cut at step ${cutAt}`;
        const disk = await raw.crashed(loose);
        const again = await pod(disk);
        const found = await Promise.all(
          Array.from({ length: CALLS }, (_, k) => held(again.files, k + 1)),
        );
        const states = new Set(
          found.flatMap(({ judged, audited }) => [judged, audited]),
        );
        assert.equal(states.size, 1, `${where}: ${JSON.stringify(found)}`);
        if (states.has(true)) all += 1;
        else some += 1;
        const next = await again.judge(
          judgment(CALLS + 1),
          undefined,
          call(CALLS + 1),
        );
        assert.equal(next.refused, undefined, where);
        assert.ok(
          (await held((await pod(disk)).files, CALLS + 1)).judged,
          where,
        );
      }
    assert.ok(all > 0 && some > 0, `${all} whole, ${some} none`);
  });

  for (const thrown of [new Abandoned("no"), new Error("the disk is full")])
    it(`leaves the pod as it was when the run throws ${thrown.name}, its files, its store and its next write included, and throws it as it was`, async () => {
      const { raw, pod } = await worked(Infinity, true);
      const disk = await raw.crashed("absent");
      const again = await pod(disk);
      const before = (await again.files.list("")).join("\n");
      await assert.rejects(
        again.atomically(async () => {
          for (let k = CALLS + 1; k <= CALLS + 2; k++)
            assert.equal(
              (await again.judge(judgment(k), undefined, call(k))).refused,
              undefined,
            );
          throw thrown;
        }),
        (error) => error === thrown,
      );
      assert.equal((await again.files.list("")).join("\n"), before);
      for (let k = CALLS + 1; k <= CALLS + 2; k++)
        assert.deepEqual(await held(again.files, k), {
          judged: false,
          audited: false,
        });
      const next = await again.judge(
        judgment(CALLS + 1),
        undefined,
        call(CALLS + 1),
      );
      assert.equal(next.refused, undefined);
      assert.deepEqual(await held(again.files, CALLS + 1), {
        judged: true,
        audited: true,
      });
      const reopened = await pod(disk);
      assert.deepEqual(await held(reopened.files, CALLS + 1), {
        judged: true,
        audited: true,
      });
      for (const k of [CALLS + 2])
        assert.deepEqual(await held(reopened.files, k), {
          judged: false,
          audited: false,
        });
    });
});

describe("Receiving a document that replaces another · CorePod.receive()", () => {
  const MATCHERS = "urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15";
  const DOCUMENT = "urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48";
  const PREFIXES = `@prefix cascade: <${CASCADE}> .
@prefix prov: <${PROV}> .
@prefix dct: <http://purl.org/dc/terms/> .
`;

  it("takes it as a document's statement, which replaces no judgment, a matcher's included: only a cascade:Judgment's dct:replaces does (N16)", async () => {
    const places = await layout();
    const folder = places.place(`${CASCADE}Judgment`);
    const pod = new CorePod(await options(new MemoryFiles(ADDRESS)));
    await pod.create();
    const other = new MemoryFiles(ADDRESS);
    await other.write(
      folder.path(MATCHERS),
      body(
        `${PREFIXES}<${MATCHERS}> a cascade:Judgment ; cascade:matcherRule cascade:SameCodeRule .`,
      ),
    );
    await other.write(
      folder.path(DOCUMENT),
      body(
        `${PREFIXES}<${DOCUMENT}> a cascade:ClinicalNoteOrDocument ; dct:replaces <${MATCHERS}> .`,
      ),
    );
    const done = await pod.receive(other);
    assert.equal(done.refused, undefined);
  });
});
