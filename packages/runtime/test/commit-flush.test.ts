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
  /** What the path of a flushed write that fails starts with. */
  failWriteOf: string | undefined;

  read(path: string) {
    return this.memory.read(path);
  }
  readRange(path: string, start: number, length: number) {
    return this.memory.readRange(path, start, length);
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
    if (this.failWriteOf !== undefined && path.startsWith(this.failWriteOf))
      throw new Error("the disk will not write");
    await this.memory.write(path, bytes);
    this.events.push(`writeFlushed ${path} done`);
  }
  async flush(paths: readonly string[]) {
    for (const path of paths) this.events.push(`flush ${path}`);
    await later();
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

/** A document large enough to be stored alone. */
const SCAN = ["documents/scan", new Uint8Array(4 * 1024 * 1024)] as const;

describe("A commit flushes each file once and the index only after them · SealedIndex", () => {
  it("writes a run's files at its end as one flushed pack, flushes once a document stored alone, and only then writes its index, and then its mark, what it is about to write being on storage before all of them", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    files.events.length = 0;
    await pod.together(async () => {
      await pod.write(...note(0));
      await pod.write(...SCAN);
      await pod.write(...note(1));
      await pod.write(...note(2));
    });
    const told = files.events.map((event) =>
      event
        .replace(/sealed\/[0-9a-f]{2}\/[0-9a-f]{62}/, "a stored file")
        .replace(/next-[0-9a-f]{32}/, "next"),
    );
    assert.deepEqual(told, [
      `writeFlushed ${SEALED_INDEX}/next`,
      `writeFlushed ${SEALED_INDEX}/next done`,
      "write a stored file",
      "writeFlushed a stored file",
      "writeFlushed a stored file done",
      "flush a stored file",
      "flush a stored file done",
      `writeNew ${SEALED_INDEX}/1`,
      "writeFlushed a stored file",
      "writeFlushed a stored file done",
    ]);
    assert.equal(
      files.events[5],
      files.events[2]?.replace("write", "flush"),
      "the document",
    );
  });

  it("writes no index, and leaves the pod as it was and nothing more stored, when its pack is not written or a document not flushed", async () => {
    const files = new Recording();
    const pod = await openPod(files);
    await pod.write(...note(0));
    const held = await files.list("");
    for (const failing of ["pack", "document"]) {
      files.failFlush = failing === "document";
      files.failWriteOf = failing === "pack" ? "sealed/" : undefined;
      await assert.rejects(
        pod.together(async () => {
          await pod.write(...note(1));
          await pod.write(...SCAN);
        }),
        /will not (flush|write)/,
      );
      assert.deepEqual(await pod.list(""), [note(0)[0]], failing);
      assert.deepEqual(await files.list(""), held, failing);
    }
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
});
