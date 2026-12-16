import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type DeriveKey,
  EncryptedFiles,
  madeNewPod,
  newHeader,
  SEALED_INDEX,
  SealedIndex,
} from "../src/encryption.js";
import { type Files, MemoryFiles } from "../src/files.js";

const SECRET = "abacus abdomen abdominal abide abiding zoom";
const encoded = (value: string) => new TextEncoder().encode(value);
const derive: DeriveKey = async (secret, salt) =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", new Uint8Array([...secret, ...salt])),
  );
const note = (n: number) =>
  [`notes/${n}.ttl`, encoded(`<#n${n}> <#b> <#c> .`)] as const;
const later = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Files in memory that record when each flush and each flushed write begins and ends, each taking a turn of the event
 * loop, so that what runs meanwhile shows in the order of the record.
 */
class Recording implements Files {
  readonly iri = "urn:test:pod/";
  readonly events: string[] = [];
  readonly memory = new MemoryFiles(this.iri);
  failFlush = false;
  /** A paths whose flushed write fails, and a flush that does not end until released. */
  failWriteOf: string | undefined;
  releaseFlush: Promise<void> | undefined;
  /** Settles when a flush begins after `hold`, so a test waits for the flush itself and not for a count of turns. */
  flushBegan: Promise<void> | undefined;
  private beganFlush: () => void = () => undefined;

  /** Holds every flush from now on open until the returned function is called. */
  hold(): () => void {
    let release!: () => void;
    this.releaseFlush = new Promise((resolve) => {
      release = resolve;
    });
    this.flushBegan = new Promise((resolve) => {
      this.beganFlush = resolve;
    });
    return release;
  }

  read(path: string) {
    return this.memory.read(path);
  }
  list(folder: string) {
    return this.memory.list(folder);
  }
  async write(path: string, bytes: Uint8Array) {
    this.events.push(`write ${path}`);
    await this.memory.write(path, bytes);
  }
  async writeNew(path: string, bytes: Uint8Array) {
    this.events.push(`writeNew ${path}`);
    return this.memory.writeNew(path, bytes);
  }
  async writeFlushed(path: string, bytes: Uint8Array) {
    this.events.push(`writeFlushed ${path}`);
    await later();
    if (path === this.failWriteOf) throw new Error("the disk will not write");
    await this.memory.write(path, bytes);
    this.events.push(`writeFlushed ${path} done`);
  }
  async flush(paths: readonly string[]) {
    for (const path of paths) this.events.push(`flush ${path}`);
    this.beganFlush();
    await later();
    await this.releaseFlush;
    if (this.failFlush) throw new Error("the disk will not flush");
    for (const path of paths) this.events.push(`flush ${path} done`);
  }
  async remove(paths: readonly string[]) {
    await this.memory.remove(paths);
  }
}

async function openPod(files: Files) {
  const made = await newHeader(SECRET, derive);
  assert.ok(await madeNewPod(files, made));
  const index = await SealedIndex.open(files, made.key);
  return new EncryptedFiles(files, made.key, { index });
}

const sealedFile = (event: string) =>
  /^write (sealed\/(?!index\/)[^ ]+)$/.exec(event)?.[1];

describe("A commit flushes each file once and the index only after them · SealedIndex", () => {
  it("flushes each sealed file once, as it is written and not when the run ends, and its index and mark only after every flush is done", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    files.events.length = 0;
    await pod.together(async () => {
      await pod.write(...note(0));
      await pod.write(...note(1));
      await pod.write(...note(2));
    });
    const { events } = files;
    const written = events.flatMap((event) => sealedFile(event) ?? []);
    assert.equal(written.length, 3, events.join("\n"));
    for (const [at, path] of written.entries()) {
      assert.equal(
        events.filter((event) => event === `flush ${path}`).length,
        1,
        `${path} is flushed once`,
      );
      const next = written[at + 1];
      if (next !== undefined)
        assert.ok(
          events.indexOf(`flush ${path}`) < events.indexOf(`write ${next}`),
          `${path} is flushed before the next file is written:\n${events.join("\n")}`,
        );
    }
    const index = events.findIndex((event) =>
      event.startsWith(`writeNew ${SEALED_INDEX}/`),
    );
    assert.ok(index > 0, events.join("\n"));
    for (const path of written)
      assert.ok(
        events.indexOf(`flush ${path} done`) < index,
        `${path} is flushed before the index names it`,
      );
    const mark = events.findIndex((event) =>
      event.startsWith("writeFlushed sealed/"),
    );
    assert.ok(mark > index, events.join("\n"));
  });

  it("writes no index, and leaves the pod as it was, when a flush fails while the run is still writing", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    await pod.write(...note(0));
    files.failFlush = true;
    await assert.rejects(
      pod.together(async () => {
        await pod.write(...note(1));
        await pod.write(...note(2));
      }),
      /will not flush/,
    );
    assert.deepEqual(await pod.list("notes"), [note(0)[0]]);
    files.failFlush = false;
    await pod.write(...note(3));
    assert.deepEqual(await pod.list("notes"), [note(0)[0], note(3)[0]]);
  });

  it("flushes the plaintext files of a commit together, not one after another", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    files.events.length = 0;
    await pod.together(async () => {
      await pod.writeAll([
        ["README.md", encoded("A pod.\n")],
        ["provenance/egress-log.jsonl", encoded("{}\n")],
      ]);
    });
    const starts = files.events.flatMap((event, at) =>
      /^writeFlushed (README\.md|provenance\/)/.test(event) &&
      !event.endsWith(" done")
        ? [at]
        : [],
    );
    const firstDone = files.events.findIndex(
      (event) => event.startsWith("writeFlushed ") && event.endsWith(" done"),
    );
    assert.equal(starts.length, 2, files.events.join("\n"));
    assert.ok(
      starts.every((at) => at < firstDone),
      files.events.join("\n"),
    );
  });

  it("keeps the last of a plaintext path named twice by one write", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    await pod.together(async () => {
      await pod.writeAll([
        ["README.md", encoded("first\n")],
        ["README.md", encoded("second\n")],
      ]);
    });
    assert.equal(
      new TextDecoder().decode(await files.memory.read("README.md")),
      "second\n",
    );
  });

  it("lets every plaintext write settle before it reports that one failed", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    files.events.length = 0;
    files.failWriteOf = "README.md";
    await assert.rejects(
      pod.together(async () => {
        await pod.writeAll([
          ["README.md", encoded("A pod.\n")],
          ["provenance/egress-log.jsonl", encoded("{}\n")],
        ]);
      }),
      /will not write/,
    );
    assert.ok(
      files.events.includes("writeFlushed provenance/egress-log.jsonl done"),
      files.events.join("\n"),
    );
  });

  it("removes what an abandoned run wrote only after its flushes in flight have ended", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    const release = files.hold();
    files.events.length = 0;
    const removed: string[] = [];
    const remove = files.remove.bind(files);
    files.remove = async (paths) => {
      files.events.push("remove");
      removed.push(...paths);
      await remove(paths);
    };
    const run = pod
      .together(async () => {
        await pod.write(...note(0));
        await files.flushBegan;
        throw new Error("the run gives up");
      })
      .catch(() => undefined);
    await files.flushBegan;
    assert.ok(
      files.events.some((event) => event.startsWith("flush ")),
      files.events.join("\n"),
    );
    // The flush is held open until released, so the abandoned run cannot have removed anything before this line:
    // "remove" is recorded only after "flush ... done", which only the release lets happen.
    release();
    await run;
    assert.ok(files.events.includes("remove"), files.events.join("\n"));
    assert.ok(
      files.events.findIndex(
        (event) => event.endsWith(" done") && event.startsWith("flush "),
      ) < files.events.indexOf("remove"),
      files.events.join("\n"),
    );
  });
});
