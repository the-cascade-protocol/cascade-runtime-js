import assert from "node:assert/strict";
import { type FileHandle, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { CorePod } from "../src/core-pod.js";
import {
  changedHeader,
  checkedKey,
  type DeriveKey,
  EncryptedFiles,
  type EncryptedFilesOptions,
  HEADER,
  madeNewPod,
  markName,
  newHeader,
  newPodKey,
  openHeader,
  type PodKey,
  SEALED_INDEX,
  replaceHeader,
  SealedIndex,
  Unconfirmed,
  type UnlockChange,
  unlockMethods,
  Unopened,
} from "../src/encryption.js";
import { type Files, MemoryFiles, relative } from "../src/files.js";
import { randomId } from "../src/ids.js";
import { FolderFiles } from "../src/node/folder-files.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { Refusal } from "../src/step.js";
import { storeKept } from "../src/node/store-kept.js";
import { argon2idOnce, podEncryptionVectors } from "./pod-encryption.js";
import { layout, RUNTIME } from "./vocabulary.js";

const SECRET = "abacus abdomen abdominal abide abiding zoom";
const KEY = new Uint8Array(32).map((_, at) => (at * 73 + 41) % 256);
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const encoded = (value: string) => new TextEncoder().encode(value);

/** A stand-in for Argon2id, a hash of what it is given, counting its calls. */
function fastDerive(): DeriveKey & { calls: number } {
  const derive = async (
    secret: Uint8Array,
    salt: Uint8Array,
    params: { t: number; m: number; p: number },
  ) => {
    derive.calls += 1;
    const input = new Uint8Array([
      ...secret,
      ...salt,
      params.t,
      params.m,
      params.p,
    ]);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  };
  derive.calls = 0;
  return derive;
}

/** The outcome an `Unopened` gives, or "opened". */
async function outcomeOf(opening: Promise<unknown>): Promise<string> {
  try {
    await opening;
    return "opened";
  } catch (error) {
    if (error instanceof Unopened) return error.outcome;
    throw error;
  }
}

/** Files that write several at once (`writeMany`), keeping each batch of paths they were given. */
class Concurrent extends MemoryFiles {
  readonly batches: string[][] = [];

  async writeMany(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    const given = [...files];
    this.batches.push(given.map(([path]) => path));
    await Promise.all(given.map(([path, bytes]) => super.write(path, bytes)));
  }
}

async function sealedPod(options?: EncryptedFilesOptions) {
  const memory = new MemoryFiles("urn:test:pod/");
  const derive = fastDerive();
  const made = await newHeader(SECRET, derive);
  const { bytes, key } = made;
  assert.ok(await madeNewPod(memory, made));
  const index = await SealedIndex.open(memory, key);
  return {
    memory,
    derive,
    key,
    header: bytes,
    files: new EncryptedFiles(memory, key, { ...options, index }),
  };
}

/** The sealed files a pod stores, by their keyed names: all but its header, its index and the mark of its last commit. */
const keyedFiles = async (memory: Files, key: PodKey) => {
  const mark = await markName(key);
  return (await memory.list("sealed")).filter(
    (path) => !path.startsWith(`${SEALED_INDEX}/`) && path !== mark,
  );
};

/** A sealed pod holding `a.ttl` and `b/c.ttl`, read through files that record the path of each read made of them once opened. */
async function countingPod() {
  const { memory, files } = await sealedPod();
  await files.writeAll([
    ["a.ttl", encoded("a")],
    ["b/c.ttl", encoded("c")],
  ]);
  const reads: string[] = [];
  const counted: Files = {
    iri: memory.iri,
    read: (path) => {
      reads.push(relative(memory, path));
      return memory.read(path);
    },
    write: (path, bytes) => memory.write(path, bytes),
    list: (folder) => memory.list(folder),
  };
  const key = await openHeader(
    (await memory.read(HEADER)) ?? new Uint8Array(),
    SECRET,
    fastDerive(),
  );
  const pod = new EncryptedFiles(counted, key, {
    index: await SealedIndex.open(counted, key),
  });
  reads.length = 0;
  return { pod, reads, memory };
}

/** The pod's negative vectors, each opened with `derive`, by the outcome it gave. */
async function negativeOutcomes(derive: DeriveKey) {
  const { folder, vectors } = await podEncryptionVectors();
  const negative = vectors.filter(({ id }) => id.startsWith("N-"));
  assert.equal(negative.length, 70);
  const outcomes = await Promise.all(
    negative.map(async ({ id, header, tryWith, expect }) => ({
      id,
      expected: expect.replace("-", " "),
      outcome: await outcomeOf(
        openHeader(await readFile(join(folder, header)), tryWith, derive),
      ),
    })),
  );
  return outcomes;
}

/**
 * A sealed pod keeps every file encrypted under a key derived from its owner's secret; only its header,
 * `settings/encryption.json`, stays readable, and says how the key is derived. `openHeader()` gives the key for a header
 * and a secret or throws `Unopened` with the reason, and `EncryptedFiles` reads and writes the pod's files under that
 * key.
 */
describe("Sealing a pod's files · newHeader(), openHeader(), EncryptedFiles", () => {
  /**
   * The pod encryption vectors of the conformance repository, `pod-encryption/vectors.json` (`test/pod-encryption.ts`):
   * headers other implementations wrote that must open or be refused with an outcome, and fixtures, whole pods and
   * envelopes sealed elsewhere together with the secrets that open them. Key derivation is the real Argon2id where a
   * vector must open, and a stand-in where it must not.
   */
  describe("given the pod encryption vectors (`pod-encryption/vectors.json`)", () => {
    it("throws Unopened with the outcome each of the vectors to refuse states", async () => {
      const outcomes = await negativeOutcomes(fastDerive());
      for (const { id, expected, outcome } of outcomes)
        assert.equal(outcome, expected, id);
    });

    it("derives no key for a header it refuses", async () => {
      const derive = fastDerive();
      await negativeOutcomes(derive);
      assert.equal(derive.calls, 0);
    });

    it("returns a 256-bit key for each of the vectors to accept", async () => {
      const { folder, vectors } = await podEncryptionVectors();
      const accept = vectors.filter(({ id }) => id.startsWith("A-"));
      assert.equal(accept.length, 14);
      for (const { id, header, tryWith } of accept) {
        const { key } = await openHeader(
          await readFile(join(folder, header)),
          tryWith,
          argon2idOnce,
        );
        assert.equal((key.algorithm as AesKeyAlgorithm).length, 256, id);
      }
    });

    it("reads, with each secret of each fixture sealed by another implementation, the files that fixture holds", async () => {
      const { folder, positive } = await podEncryptionVectors();
      assert.equal(positive.length, 5);
      for (const fixture of positive) {
        const at = join(folder, ...fixture.path.split("/"));
        const files = new FolderFiles(at);
        if (fixture.layout === "envelope") {
          const header = await readFile(join(at, "encryption.json"));
          assert.ok(fixture.passphrases.length > 0, fixture.id);
          for (const secret of fixture.passphrases) {
            const key = await openHeader(header, secret, argon2idOnce);
            assert.equal(
              text(await new EncryptedFiles(files, key).read("resource.bin")),
              await readFile(join(at, "plaintext.txt"), "utf8"),
              `${fixture.id} with ${secret}`,
            );
          }
          continue;
        }
        const header = await readFile(join(at, ...HEADER.split("/")));
        const [secret = ""] = fixture.passphrases;
        const pod = new EncryptedFiles(
          files,
          await openHeader(header, secret, argon2idOnce),
        );
        const sealed = (await files.list("")).filter(
          (path) => path !== HEADER && path !== "README.md",
        );
        assert.ok(sealed.length > 0, `${fixture.id} holds no sealed file`);
        for (const path of sealed)
          assert.ok(
            (await pod.read(path)) !== undefined,
            `${fixture.id}: ${path}`,
          );
      }
    });

    it("throws Unopened, `incorrect secret`, for a secret a fixture must not open with", async () => {
      const { folder, positive } = await podEncryptionVectors();
      let tried = 0;
      for (const fixture of positive)
        for (const wrong of fixture.mustNotOpenWith ?? []) {
          tried += 1;
          const header = await readFile(
            join(folder, ...fixture.path.split("/"), ...HEADER.split("/")),
          );
          assert.equal(
            await outcomeOf(openHeader(header, wrong, argon2idOnce)),
            "incorrect secret",
            `${fixture.id} with ${wrong}`,
          );
        }
      assert.ok(tried > 0, "no fixture names a secret it must not open with");
    });
  });

  describe("newHeader(secret, derive)", () => {
    it("writes a header of version 1.3 that states `resourceFormat` 3", async () => {
      const { header } = await sealedPod();
      const stated = JSON.parse(text(header)) as Record<string, unknown>;
      assert.equal(stated.version, "1.3");
      assert.equal(stated.resourceFormat, 3);
    });
  });

  /** A key is 32 random bytes an app holds, so its wrap derives the wrapping key with HKDF, not Argon2id. */
  describe("given a 32-byte key in place of a passphrase", () => {
    it("writes a 1.4 header whose one wrap is a key wrap, and opens the pod with the key, deriving nothing with Argon2id", async () => {
      const derive = fastDerive();
      const made = await newHeader(KEY, derive);
      const stated = JSON.parse(text(made.bytes)) as {
        version: string;
        resourceFormat: number;
        wraps: Record<string, unknown>[];
      };
      assert.equal(stated.version, "1.4");
      assert.equal(stated.resourceFormat, 3);
      assert.deepEqual(
        stated.wraps.map(({ by, kdf }) => [by, kdf]),
        [["key", "hkdf-sha256"]],
      );
      const memory = new MemoryFiles("urn:test:pod/");
      assert.ok(await madeNewPod(memory, made));
      await new EncryptedFiles(memory, made.key, {
        index: await SealedIndex.open(memory, made.key),
      }).writeAll([["a.ttl", encoded("a")]]);
      const key = await openHeader(made.bytes, KEY, derive);
      const files = new EncryptedFiles(memory, key, {
        index: await SealedIndex.open(memory, key),
      });
      assert.equal(text(await files.read("a.ttl")), "a");
      assert.equal(derive.calls, 0);
    });

    it("throws Unopened, `incorrect secret`, deriving nothing, for another key, for a passphrase, and for a key given a passphrase's pod", async () => {
      const derive = fastDerive();
      const { bytes } = await newHeader(KEY, derive);
      const other = KEY.map((byte, at) => (at === 0 ? byte ^ 1 : byte));
      const { header: words } = await sealedPod();
      for (const [name, header, secret] of [
        ["another key", bytes, other],
        ["a passphrase", bytes, SECRET],
        ["a key given a passphrase's pod", words, KEY],
      ] as const)
        assert.equal(
          await outcomeOf(openHeader(header, secret, derive)),
          "incorrect secret",
          name,
        );
      assert.equal(derive.calls, 0);
    });

    it("throws Unopened, `malformed`, deriving nothing, for a key wrap in a header of version 1.3, alone or beside a passphrase wrap, and for one whose kdf is not hkdf-sha256", async () => {
      const derive = fastDerive();
      const { bytes } = await newHeader(KEY, derive);
      const keyed = JSON.parse(text(bytes)) as {
        wraps: Record<string, unknown>[];
      };
      const { header: words } = await sealedPod();
      const [passphrase] = (JSON.parse(text(words)) as { wraps: unknown[] })
        .wraps;
      for (const [name, version, wraps] of [
        ["1.3, alone", "1.3", keyed.wraps],
        ["1.3, beside a passphrase wrap", "1.3", [passphrase, ...keyed.wraps]],
        [
          "1.4, its kdf argon2id",
          "1.4",
          keyed.wraps.map((wrap) => ({ ...wrap, kdf: "argon2id" })),
        ],
      ] as const)
        for (const secret of [KEY, SECRET])
          assert.equal(
            await outcomeOf(
              openHeader(
                encoded(JSON.stringify({ ...keyed, version, wraps })),
                secret,
                derive,
              ),
            ),
            "malformed",
            name,
          );
      assert.equal(derive.calls, 0);
    });

    it("throws a TypeError, deriving nothing, for a key that is not 32 random bytes", async () => {
      const derive = fastDerive();
      const { bytes } = await newHeader(KEY, derive);
      for (const [name, key] of [
        ["31 bytes", KEY.subarray(1)],
        ["33 bytes", new Uint8Array([...KEY, 1])],
        ["a passphrase's UTF-8 bytes", encoded(SECRET.slice(0, 32))],
        [
          "a passphrase's UTF-8 bytes, a newline among them",
          encoded("Correct horse battery staple 42\n"),
        ],
        [
          "a non-ASCII passphrase's UTF-8 bytes",
          encoded("née café crème brûlée okay!"),
        ],
        ["all zeros", new Uint8Array(32)],
        ["four bytes repeated", new Uint8Array(32).map((_, at) => at % 4)],
        ["an array of numbers", [...KEY]],
      ] as const) {
        await assert.rejects(
          newHeader(key as Uint8Array, derive),
          TypeError,
          `newHeader: ${name}`,
        );
        await assert.rejects(
          openHeader(bytes, key as Uint8Array, derive),
          TypeError,
          `openHeader: ${name}`,
        );
      }
      assert.equal(derive.calls, 0);
    });

    it("accepts a key made in another realm, a Node `vm` context, as one it opens the pod with", async () => {
      const derive = fastDerive();
      const foreign = vm.runInNewContext("new Uint8Array(32)") as Uint8Array;
      foreign.set(KEY);
      assert.ok(!(foreign instanceof Uint8Array));
      const { bytes } = await newHeader(foreign, derive);
      assert.equal(derive.calls, 0);
      await openHeader(bytes, KEY, derive);
      await openHeader((await newHeader(KEY, derive)).bytes, foreign, derive);
    });

    it("throws Unopened, `malformed`, deriving nothing, for a 1.4 header that holds no key wrap, with a passphrase wrap or only a wrap of a kind it does not know", async () => {
      const derive = fastDerive();
      const { bytes } = await newHeader(KEY, derive);
      const keyed = JSON.parse(text(bytes)) as {
        wraps: Record<string, unknown>[];
      };
      const { header: words } = await sealedPod();
      const [passphrase] = (JSON.parse(text(words)) as { wraps: unknown[] })
        .wraps;
      const [wrap] = keyed.wraps;
      for (const [name, wraps] of [
        ["a passphrase wrap", [passphrase]],
        ["an unknown kind", [{ ...wrap, by: "device-keychain" }]],
      ] as const)
        for (const secret of [KEY, SECRET])
          assert.equal(
            await outcomeOf(
              openHeader(
                encoded(JSON.stringify({ ...keyed, version: "1.4", wraps })),
                secret,
                derive,
              ),
            ),
            "malformed",
            name,
          );
      assert.equal(derive.calls, 0);
    });
  });

  describe("changedHeader(header, opening, change, derive)", () => {
    const parsed = (bytes: Uint8Array) =>
      JSON.parse(text(bytes)) as {
        version: string;
        wraps: Record<string, unknown>[];
      };

    /** A header stating the wraps of the headers given, as one edited by hand can. */
    const holding = (...headers: Uint8Array[]) => {
      const wraps = headers.flatMap((header) => parsed(header).wraps);
      const version = wraps.some(({ by }) => by === "key") ? "1.4" : "1.3";
      return encoded(
        JSON.stringify({ ...parsed(headers[0]!), version, wraps }),
      );
    };
    const idOf = (header: Uint8Array) => unlockMethods(header)[0]!.id!;

    it("states version 1.4 while the header holds a key wrap and 1.3 once it holds none, and keeps a wrap of a kind it does not know with all its members", async () => {
      const { memory, derive, header: bytes } = await sealedPod();
      const unknown = {
        by: "from-later",
        label: null,
        createdAt: null,
        more: { than: ["this"] },
      };
      const { wraps, ...rest } = parsed(bytes);
      const held = encoded(
        JSON.stringify({ ...rest, wraps: [unknown, ...wraps] }),
      );
      const added = await changedHeader(
        memory,
        held,
        SECRET,
        { add: KEY },
        derive,
      );
      assert.equal(parsed(added.bytes).version, "1.4");
      assert.deepEqual(parsed(added.bytes).wraps[0], unknown);
      const id = added.method?.id;
      assert.ok(id !== undefined);
      const removed = await changedHeader(
        memory,
        added.bytes,
        SECRET,
        { remove: id },
        derive,
      );
      assert.equal(parsed(removed.bytes).version, "1.3");
      assert.deepEqual(parsed(removed.bytes).wraps, [unknown, ...wraps]);
    });

    it("refuses a seventh passphrase, and a header of a version before 1.3", async () => {
      const { memory, derive, header } = await sealedPod();
      let bytes = header;
      for (let more = 1; more < 6; more++)
        ({ bytes } = await changedHeader(
          memory,
          bytes,
          SECRET,
          { add: `${SECRET} ${more}` },
          derive,
        ));
      await assert.rejects(
        changedHeader(memory, bytes, SECRET, { add: "a seventh" }, derive),
        (error) =>
          error instanceof Refusal && /more than 6/.test(error.message),
      );
      const { wraps } = parsed(bytes);
      const earlier = encoded(
        JSON.stringify({ version: "1.1", algorithm: "aes-256-gcm", wraps }),
      );
      await assert.rejects(
        changedHeader(memory, earlier, SECRET, { add: KEY }, derive),
        (error) =>
          error instanceof Refusal && /open the pod once/.test(error.message),
      );
    });

    it("changes nothing when the change is in the header already: a method removed, or one replaced, though opened with what it replaced", async () => {
      const { memory, derive, header } = await sealedPod();
      const id = idOf(header);
      const change = async (
        held: Uint8Array,
        opening: string | Uint8Array,
        asked: UnlockChange,
      ) => {
        const { bytes, method } = await changedHeader(
          memory,
          held,
          opening,
          asked,
          derive,
        );
        return { bytes, method };
      };
      const replace = { replace: id, with: KEY } as const;
      const replaced = await change(header, SECRET, replace);
      assert.deepEqual(await change(replaced.bytes, SECRET, replace), replaced);
      assert.deepEqual(await change(replaced.bytes, KEY, replace), replaced);
      const gone = { bytes: replaced.bytes, method: undefined };
      assert.deepEqual(await change(replaced.bytes, KEY, { remove: id }), gone);
      for (const [opening, asked, code] of [
        [KEY, { remove: "none" }, "unknown-method"],
        [KEY, { replace: "none", with: KEY }, "unknown-method"],
        [KEY, { replace: id, with: "other words" }, "unknown-method"],
        [SECRET, { replace: id, with: "other words" }, "incorrect-secret"],
        [SECRET, { remove: id }, "incorrect-secret"],
      ] as const)
        await assert.rejects(
          change(replaced.bytes, opening, asked),
          { code },
          JSON.stringify(asked),
        );
    });

    it("gives a method the label asked for, and refuses one that is blank, too long or no text", async () => {
      const { memory, derive, header } = await sealedPod();
      const labelled = async (asked: UnlockChange) =>
        (await changedHeader(memory, header, SECRET, asked, derive)).method
          ?.label;
      assert.equal(await labelled({ add: KEY, label: "passkey" }), "passkey");
      assert.equal(
        await labelled({ replace: idOf(header), with: KEY, label: "keyring" }),
        "keyring",
      );
      for (const label of [" ", "x".repeat(101), 7 as unknown as string])
        await assert.rejects(labelled({ add: KEY, label }), {
          code: "invalid-change",
        });
    });

    it("gives a method put in place of another its label, none when it had none", async () => {
      const { memory, derive, header } = await sealedPod();
      const [wrap] = parsed(header).wraps;
      for (const label of [null, "on paper"]) {
        const held = encoded(
          JSON.stringify({ ...parsed(header), wraps: [{ ...wrap, label }] }),
        );
        const { method } = await changedHeader(
          memory,
          held,
          SECRET,
          { replace: idOf(held), with: KEY },
          derive,
        );
        assert.equal(method?.label, label);
      }
    });

    it("refuses what is not one change, whole, and an id that is not text or that two methods have", async () => {
      const { memory, derive, header } = await sealedPod();
      const id = idOf(header);
      const more = "more words";
      for (const [asked, why] of [
        [{}, /one of/],
        [{ remove: undefined }, /by its id/],
        [{ add: more, remove: id }, /one of/],
        [{ add: undefined }, /one of/],
        [{ replace: id }, /one of/],
        [{ replace: undefined, with: more }, /by its id/],
        [{ remove: id, with: more }, /one of/],
        [{ remove: 7 }, /by its id/],
        [{ replace: "", with: more }, /by its id/],
      ] as const)
        await assert.rejects(
          changedHeader(memory, header, SECRET, asked as UnlockChange, derive),
          (error) => error instanceof Refusal && why.test(error.message),
          JSON.stringify(asked),
        );
      await assert.rejects(
        changedHeader(
          memory,
          holding(header, header),
          SECRET,
          { remove: id },
          derive,
        ),
        /more than one/,
      );
    });

    it("changes nothing with a method that opens the header and not the pod's files, and lets one that opens both remove it", async () => {
      const { memory, derive, header } = await sealedPod();
      const { bytes: stray } = await newHeader(KEY, derive);
      const mixed = holding(header, stray);
      for (const change of [
        { remove: idOf(header) },
        { add: "more words" },
        { add: SECRET },
        { replace: idOf(header), with: "more words" },
      ])
        assert.equal(
          await outcomeOf(changedHeader(memory, mixed, KEY, change, derive)),
          "changed outside the runtime",
        );
      const absent = "AAAAAAAAAAAAAAAAAAAAAA==";
      assert.equal(
        await outcomeOf(
          changedHeader(
            memory,
            mixed,
            "words replaced before",
            { replace: absent, with: KEY },
            derive,
          ),
        ),
        "changed outside the runtime",
        "replaced already, by what opens no file",
      );
      await assert.rejects(
        changedHeader(memory, mixed, SECRET, { add: KEY }, derive),
        /hold different keys/,
        "added already, by a wrap of another key",
      );
      const { bytes } = await changedHeader(
        memory,
        mixed,
        SECRET,
        { remove: idOf(stray) },
        derive,
      );
      assert.deepEqual(parsed(bytes), parsed(header));
    });

    it("shows that the key opens the pod's files by its latest index, the one before it when a stop cut that short, and refuses a pod with none", async () => {
      const { memory, derive, header } = await sealedPod();
      const change = (files: Files) =>
        outcomeOf(changedHeader(files, header, SECRET, { add: KEY }, derive));
      assert.equal(await change(memory), "opened");
      const inPlace: Files = {
        iri: memory.iri,
        read: (path) => memory.read(path),
        write: (path, bytes) => memory.write(path, bytes),
        list: (folder) => memory.list(folder),
      };
      await memory.write(`${SEALED_INDEX}/1`, encoded("cut short"));
      assert.equal(await change(inPlace), "opened");
      assert.equal(await change(memory), "changed outside the runtime");
      await memory.remove([`${SEALED_INDEX}/1`]);
      /** Files whose index is gone at the first `times` reads, though listed, as when another opening removes it between. */
      const gone = (times: number): Files => {
        let left = times;
        return {
          ...inPlace,
          read: async (path) =>
            path.startsWith(SEALED_INDEX) && left-- > 0
              ? undefined
              : memory.read(path),
        };
      };
      assert.equal(await change(gone(1)), "opened");
      await assert.rejects(
        change(gone(Infinity)),
        (error) => error instanceof Refusal && error.code === "unreadable-path",
      );
      await memory.remove([`${SEALED_INDEX}/0`]);
      assert.equal(await change(memory), "changed outside the runtime");
    });
  });

  describe("replaceHeader(files, held, bytes)", () => {
    async function headers() {
      const { memory, derive, header: held } = await sealedPod();
      const { bytes } = await changedHeader(
        memory,
        held,
        SECRET,
        { add: KEY },
        derive,
      );
      return { held, bytes };
    }

    it("writes nothing over a header that is no longer the one the change was made from", async () => {
      const { held, bytes } = await headers();
      const { bytes: other } = await newHeader(SECRET, fastDerive());
      const files = new MemoryFiles("urn:test:pod/");
      await files.write(HEADER, other);
      await assert.rejects(replaceHeader(files, held, bytes), Refusal);
      assert.equal(text(await files.read(HEADER)), text(other));
    });

    it("puts the earlier header back when the new one does not read back as written", async () => {
      const { held, bytes } = await headers();
      class CutShort extends MemoryFiles {
        cut = true;
        override async replace(
          path: string,
          written: Uint8Array,
          holds: Uint8Array | undefined,
        ) {
          const whole = this.cut ? written.subarray(0, 40) : written;
          this.cut = false;
          return super.replace(path, whole, holds);
        }
      }
      const files = new CutShort("urn:test:pod/");
      await files.write(HEADER, held);
      await assert.rejects(replaceHeader(files, held, bytes), /put back/);
      assert.equal(text(await files.read(HEADER)), text(held));
    });

    it("says what the pod holds after a failure, reading its header again: the new one, the earlier one, or that it is not known", async () => {
      const { held, bytes } = await headers();
      const { bytes: third } = await newHeader(SECRET, fastDerive());
      const later = encoded(
        text(third).replace('"version": "1.3"', '"version": "9.9"'),
      );
      const cut = bytes.subarray(0, 40);
      const failed = new Error("the disk failed");
      /** Files whose first replace puts `lands` at the path, and may throw then; and whose next reads, flush and next replace may fail. */
      class Failing extends MemoryFiles {
        replaces = 0;
        constructor(
          readonly fails: {
            readonly lands?: Uint8Array;
            readonly throws?: boolean;
            readonly denies?: boolean;
            readonly reads?: number;
            readonly flush?: boolean | "none";
            readonly back?: boolean;
          },
        ) {
          super("urn:test:pod/");
        }
        left = 0;
        override async read(path: string) {
          if (this.left > 0) {
            this.left -= 1;
            throw failed;
          }
          return super.read(path);
        }
        flush?: Files["flush"] = async () => {
          if (this.fails.flush === true) throw failed;
        };
        override async replace(
          path: string,
          written: Uint8Array,
          holds: Uint8Array | undefined,
        ) {
          this.replaces += 1;
          if (this.replaces > 1) {
            if (this.fails.back === true) throw failed;
            return super.replace(path, written, holds);
          }
          const { lands, throws, reads } = this.fails;
          if (lands !== undefined) await super.replace(path, lands, holds);
          this.left = reads ?? 0;
          if (throws === true) throw failed;
          return this.fails.denies !== true;
        }
      }
      const cases: readonly (readonly [
        string,
        Failing["fails"],
        "returns" | "throws it" | typeof Refusal | typeof Unconfirmed,
        RegExp,
        Uint8Array,
      ])[] = [
        [
          "one read back fails",
          { lands: bytes, reads: 1 },
          Unconfirmed,
          /could not be read/,
          bytes,
        ],
        [
          "lands, and says it did not",
          { lands: bytes, denies: true },
          "returns",
          /^$/,
          bytes,
        ],
        [
          "lands, then throws",
          { lands: bytes, throws: true },
          "returns",
          /^$/,
          bytes,
        ],
        [
          "lands, throws, and is not flushed",
          { lands: bytes, throws: true, flush: true },
          Unconfirmed,
          /power cut/,
          bytes,
        ],
        [
          "lands, throws, on files with no flush",
          { lands: bytes, throws: true, flush: "none" },
          Unconfirmed,
          /power cut/,
          bytes,
        ],
        [
          "throws before it lands",
          { throws: true },
          "throws it",
          /the disk failed/,
          held,
        ],
        ["writes nothing, saying it did", {}, Refusal, /still there/, held],
        ["is cut short", { lands: cut }, Refusal, /was put back/, held],
        [
          "is cut short and cannot be put back",
          { lands: cut, back: true },
          Unconfirmed,
          /could not be put back/,
          cut,
        ],
        [
          "another writes a header",
          { lands: third },
          Unconfirmed,
          /another writer/,
          third,
        ],
        [
          "a later version writes a header",
          { lands: later },
          Unconfirmed,
          /another writer/,
          later,
        ],
      ];
      for (const [what, fails, gives, why, holds] of cases) {
        const files = new Failing(fails);
        if (fails.flush === "none") files.flush = undefined;
        await files.write(HEADER, held);
        const gave = await replaceHeader(files, held, bytes).then(
          () => undefined,
          (error: unknown) => error as Error,
        );
        if (gives === "returns") assert.equal(gave, undefined, what);
        else if (gives === "throws it") assert.equal(gave, failed, what);
        else assert.ok(gave instanceof gives, `${what}: ${gave?.message}`);
        assert.match(gave?.message ?? "", why, what);
        files.left = 0;
        assert.equal(text(await files.read(HEADER)), text(holds), what);
      }
    });

    it("has the folder flush the new header's bytes before they are at its path", async () => {
      const { held, bytes } = await headers();
      const folder = await mkdtemp(join(tmpdir(), "replace-header-"));
      try {
        const flushed: string[] = [];
        // Windows can flush no folder, so the handle stands in for one.
        const unflushed = async () =>
          ({
            sync: async () => undefined,
            close: async () => undefined,
          }) as FileHandle;
        const files = new FolderFiles(folder, undefined, {
          platform: "linux",
          fs: {
            openFolder: (path) => {
              flushed.push(path);
              return unflushed();
            },
          },
        });
        await files.write(HEADER, held);
        await replaceHeader(files, held, bytes);
        assert.deepEqual(flushed, [join(folder, "settings")]);
        assert.equal(text(await files.read(HEADER)), text(bytes));
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    });
  });

  describe("newPodKey()", () => {
    it("returns 32 bytes `checkedKey` accepts, a different key each time", () => {
      const key = newPodKey();
      assert.equal(key.length, 32);
      assert.equal(checkedKey(key), key);
      assert.notDeepEqual(newPodKey(), key);
    });

    it("draws again when the bytes it drew are refused, and returns the first it draws that is accepted", () => {
      const draws = [new Uint8Array(32), encoded("a".repeat(32)), KEY];
      let drawn = 0;
      const key = newPodKey((bytes) => bytes.set(draws[drawn++] as Uint8Array));
      assert.deepEqual(key, KEY);
      assert.equal(drawn, 3);
    });
  });

  describe("given a 1.3 header whose `resourceFormat` was edited", () => {
    it("throws Unopened, `malformed`, with no key derived, when it is missing, a string, written `3.0`, or 2", async () => {
      const { header } = await sealedPod();
      const written = text(header);
      const stated = JSON.parse(written) as Record<string, unknown>;
      const derive = fastDerive();
      for (const [edit, edited] of [
        ["missing", JSON.stringify({ ...stated, resourceFormat: undefined })],
        [
          "a string",
          written.replace('"resourceFormat": 3', '"resourceFormat": "3"'),
        ],
        [
          "written 3.0",
          written.replace('"resourceFormat": 3', '"resourceFormat": 3.0'),
        ],
        [
          "2, a 1.2 pod's",
          written.replace('"resourceFormat": 3', '"resourceFormat": 2'),
        ],
      ] as const) {
        assert.notEqual(edited, written, `${edit}: the header was not edited`);
        assert.equal(
          await outcomeOf(openHeader(encoded(edited), SECRET, derive)),
          "malformed",
          edit,
        );
      }
      assert.equal(derive.calls, 0);
    });
  });

  /** Each leaf seals its own pod in memory, under a header made with a stand-in for Argon2id. */
  describe("EncryptedFiles", () => {
    it("reads back what `writeAll()` sealed", async () => {
      const { files } = await sealedPod();
      await files.writeAll([
        ["a.ttl", encoded("<#a> <#b> <#c> .")],
        ["b.ttl", encoded("<#d> <#e> <#f> .")],
      ]);
      assert.equal(text(await files.read("a.ttl")), "<#a> <#b> <#c> .");
      assert.equal(text(await files.read("b.ttl")), "<#d> <#e> <#f> .");
    });

    it("throws Unopened, `changed outside the runtime`, naming the path, for two sealed files swapped", async () => {
      const { memory, files, key } = await sealedPod();
      await files.writeAll([
        ["a.ttl", encoded("<#a> <#b> <#c> .")],
        ["b.ttl", encoded("<#d> <#e> <#f> .")],
      ]);
      const [one = "", other = ""] = await keyedFiles(memory, key);
      const [first, second] = [
        await memory.read(one),
        await memory.read(other),
      ];
      await memory.write(one, second ?? new Uint8Array());
      await memory.write(other, first ?? new Uint8Array());
      for (const path of ["a.ttl", "b.ttl"])
        await assert.rejects(files.read(path), (error) => {
          assert.ok(error instanceof Unopened, path);
          assert.equal(error.outcome, "changed outside the runtime");
          assert.match(
            error.message,
            new RegExp(`: ${path.replace(".", "\\.")} `),
          );
          return true;
        });
    });

    it("throws Refusal for a 1.2 pod's file read under the same header restated as version 1.1", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      const { bytes, key } = await newHeader(SECRET, fastDerive());
      await memory.write(HEADER, bytes);
      await new EncryptedFiles(memory, { ...key, version: "1.2" }).write(
        "a.ttl",
        encoded("<#a> <#b> <#c> ."),
      );
      await assert.rejects(
        new EncryptedFiles(memory, { ...key, version: "1.1" }).read("a.ttl"),
        Refusal,
      );
    });

    it("lists the pod's files without its header, and reads none of them to do so", async () => {
      const { pod, reads } = await countingPod();
      assert.deepEqual(await pod.list(""), ["a.ttl", "b/c.ttl"]);
      assert.deepEqual(reads, []);
    });

    it("reads from the pod only the file whose path it is asked for", async () => {
      const { pod, reads } = await countingPod();
      assert.equal(text(await pod.read("b/c.ttl")), "c");
      assert.equal(reads.length, 1);
      assert.match(reads[0] ?? "", /^sealed\/[0-9a-f]{2}\/[0-9a-f]{62}$/);
    });

    it("rejects a write to the header, as its path is spelled and in another letter case", async () => {
      const { files } = await sealedPod();
      await assert.rejects(
        files.write(HEADER, encoded("{}")),
        /is written only when the pod's encryption is made/,
        HEADER,
      );
      await assert.rejects(
        files.write("Settings/Encryption.json", encoded("{}")),
        /is written only when/,
        "Settings/Encryption.json",
      );
    });

    it("rejects a write and a read of a path that is not canonical", async () => {
      const { files } = await sealedPod();
      for (const path of [
        "./a.ttl",
        "settings//encryption.json",
        "a/./b.ttl",
        "a/../b.ttl",
        "/a.ttl",
        "settings\\encryption.json",
      ]) {
        await assert.rejects(
          files.write(path, encoded("{}")),
          /not a canonical path/,
          `write ${path}`,
        );
        await assert.rejects(
          files.read(path),
          /not a canonical path/,
          `read ${path}`,
        );
      }
    });

    it("seals nothing for a write it rejects", async () => {
      const { memory, files } = await sealedPod();
      await files.write("a.ttl", encoded("a"));
      const held = await memory.list("");
      for (const path of [
        HEADER,
        "Settings/Encryption.json",
        "./a.ttl",
        "a/../b.ttl",
        "/a.ttl",
      ])
        await assert.rejects(files.write(path, encoded("{}")), Error, path);
      assert.deepEqual(await memory.list(""), held);
    });

    it("rejects a read of a file whose bytes changed after it was sealed", async () => {
      const { memory, files, key } = await sealedPod();
      await files.write("a.ttl", encoded("a"));
      const [stored = ""] = await keyedFiles(memory, key);
      await memory.write(stored, encoded("tampered"));
      await assert.rejects(files.read("a.ttl"), /changed outside the runtime/);
    });

    it("rejects a write, and a read of a file that no longer opens, once the header in the pod has changed, saying to open the pod again", async () => {
      const { memory, files, header, key } = await sealedPod();
      await files.write("a.ttl", encoded("a"));
      const [stored = ""] = await keyedFiles(memory, key);
      await memory.write(stored, encoded("tampered"));
      await memory.write(HEADER, new Uint8Array([...header, 0x0a]));
      const held = await memory.list("");
      const changed =
        /the pod's header changed since it was opened; open it again/;
      await assert.rejects(
        files.write("b.ttl", encoded("b")),
        changed,
        "write",
      );
      await assert.rejects(files.read("a.ttl"), changed, "read");
      assert.deepEqual(await memory.list(""), held);
    });
  });

  describe("given files beneath that write several at once (`Files.writeMany`)", () => {
    it("has the sealed index write the files it names in one `writeMany`, and reads each back", async () => {
      const memory = new Concurrent("urn:test:pod/");
      const made = await newHeader(SECRET, fastDerive());
      assert.ok(await madeNewPod(memory, made));
      const files = new EncryptedFiles(memory, made.key, {
        index: await SealedIndex.open(memory, made.key),
      });
      assert.equal(files.writeMany, undefined);
      await files.writeAll(
        ["a", "b", "c"].map((name) => [`${name}.ttl`, encoded(name)]),
      );
      const [batch = []] = memory.batches;
      assert.equal(memory.batches.length, 1);
      assert.equal(batch.length, 3);
      assert.ok(batch.every((path) => path.startsWith("sealed/")));
      for (const name of ["a", "b", "c"])
        assert.equal(text(await files.read(`${name}.ttl`)), name);
    });

    it("seals the files of a pod with no index and gives them to `writeMany` beneath, each read back, and none for a path refused", async () => {
      const memory = new Concurrent("urn:test:pod/");
      const { bytes, key } = await newHeader(SECRET, fastDerive());
      await memory.write(HEADER, bytes);
      const files = new EncryptedFiles(memory, { ...key, version: "1.2" });
      assert.ok(files.writeMany !== undefined);
      await assert.rejects(
        files.writeMany?.([
          ["a.ttl", encoded("a")],
          [HEADER, encoded("{}")],
        ]) ?? Promise.resolve(),
        Refusal,
      );
      assert.equal(memory.batches.length, 0);
      const names = Array.from({ length: 40 }, (_, n) => `f/${n}.ttl`);
      await files.writeMany?.(names.map((name) => [name, encoded(name)]));
      assert.equal(memory.batches.length, 1);
      assert.equal(memory.batches[0]?.length, 40);
      for (const name of names) {
        assert.equal(text(await files.read(name)), name);
        assert.notEqual(text(await memory.read(name)), name, "not sealed");
      }
    });

    it("has no `writeMany` of its own where the files beneath have none", async () => {
      const memory = new MemoryFiles("urn:test:pod/");
      const { key } = await newHeader(SECRET, fastDerive());
      assert.equal(
        new EncryptedFiles(memory, { ...key, version: "1.2" }).writeMany,
        undefined,
      );
    });
  });

  /** `CorePod.create()` writes the pod's first files; a file over `maxBytes` cannot be sealed as one file. */
  describe("given a step that writes a file larger than the sealing limit (`maxBytes`)", () => {
    it("returns the reason in `refused`, and leaves the pod holding its header and its empty index alone", async () => {
      const { memory, files } = await sealedPod({ maxBytes: 64 });
      const pod = new CorePod({
        runtime: RUNTIME,
        pod: files,
        address: "https://pod.example/",
        subject: "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53",
        title: "",
        vocabulary: new MemoryFiles("https://vocabulary.example/"),
        layout: await layout(),
        newStore: () => new OxigraphStore(),
        time: { newId: randomId, now: () => "2026-02-01T08:00:00Z" },
        importers: [],
        references: () => Promise.reject(new Error("no tables")),
        keptStore: await storeKept(),
      });
      const created = await pod.create();
      assert.match(created.refused ?? "", /too large to seal as one file/);
      assert.deepEqual(await memory.list(""), [`${SEALED_INDEX}/0`, HEADER]);
    });
  });
});
