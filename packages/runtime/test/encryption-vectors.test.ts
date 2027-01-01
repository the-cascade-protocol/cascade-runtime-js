import assert from "node:assert/strict";
import { createHmac, hkdfSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ARGON2_PARAMS,
  type Argon2Params,
  type DeriveKey,
  EncryptedFiles,
  HEADER,
  madeNewPod,
  newHeader,
  openHeader,
  SEALED_INDEX,
  SealedIndex,
  storeKey,
  Unopened,
} from "../src/encryption.js";
import { MemoryFiles } from "../src/files.js";
import { argon2idOnce, type Positive } from "./pod-encryption.js";

const VECTORS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "test",
  "vectors",
  "pod-encryption-1.5.json",
);

const SECRET = "tide ember lantern quartz meadow violet";
const encoded = (text: string) => new TextEncoder().encode(text);
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const bytesOf = (base64: string) =>
  new Uint8Array(Buffer.from(base64, "base64"));

/** A stand-in for Argon2id with a key it makes up from the salt, keeping what each call was given. */
function recordingDerive() {
  const calls: {
    secret: Uint8Array;
    salt: Uint8Array;
    params: Argon2Params;
  }[] = [];
  const derive: DeriveKey = async (secret, salt, params) => {
    calls.push({
      secret: new Uint8Array(secret),
      salt: new Uint8Array(salt),
      params: { ...params },
    });
    return new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(salt)),
    );
  };
  return { derive, calls };
}

const aesKey = (raw: Uint8Array) =>
  crypto.subtle.importKey(
    "raw",
    new Uint8Array(raw),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );

/** What `nonce || ciphertext || tag` decrypts to under the key and additional data, by WebCrypto alone. */
async function decrypted(
  key: CryptoKey,
  sealed: Uint8Array,
  additionalData?: Uint8Array,
): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(sealed.subarray(0, 12)),
        tagLength: 128,
        ...(additionalData === undefined
          ? {}
          : { additionalData: new Uint8Array(additionalData) }),
      },
      key,
      new Uint8Array(sealed.subarray(12)),
    ),
  );
}

const headerOf = (bytes: Uint8Array) =>
  JSON.parse(text(bytes)) as {
    wraps: { kdfParams: Record<string, unknown>; wrappedDek: string }[];
  };

/** What `newHeader()` writes, taken apart here with WebCrypto, so that a fault on both sides of a round trip is no pass. */
describe("Wrapping a pod's data key · newHeader()", () => {
  describe("newHeader(secret, derive)", () => {
    it("asks derive for the secret's UTF-8 bytes under a 16-byte salt and t=3, m=65536, p=1, and states the salt and those numbers in the header", async () => {
      const { derive, calls } = recordingDerive();
      const { bytes } = await newHeader("pässwörd ✓", derive);
      assert.equal(calls.length, 1);
      const [call] = calls;
      assert.deepEqual([...(call?.secret ?? [])], [...encoded("pässwörd ✓")]);
      assert.equal(call?.salt.length, 16);
      assert.deepEqual(call?.params, { t: 3, m: 65536, p: 1 });
      assert.deepEqual(ARGON2_PARAMS, { t: 3, m: 65536, p: 1 });
      const [wrap] = headerOf(bytes).wraps;
      assert.deepEqual(wrap?.kdfParams, {
        salt: Buffer.from(call?.salt ?? []).toString("base64"),
        t: 3,
        m: 65536,
        p: 1,
      });
    });

    it("wraps a 32-byte data key under the key derive returned, with a nonce that is not another header's", async () => {
      const wraps: Uint8Array[] = [];
      for (let made = 0; made < 2; made++) {
        const { derive } = recordingDerive();
        const { bytes } = await newHeader(SECRET, derive);
        const [wrap] = headerOf(bytes).wraps;
        const wrapped = bytesOf(wrap?.wrappedDek ?? "");
        assert.equal(wrapped.length, 60);
        wraps.push(wrapped);
        const salt = bytesOf(String(wrap?.kdfParams["salt"]));
        const kek = new Uint8Array(await crypto.subtle.digest("SHA-256", salt));
        const dek = await decrypted(await aesKey(kek), wrapped);
        assert.equal(dek.length, 32);
      }
      assert.notDeepEqual(
        [...(wraps[0]?.subarray(0, 12) ?? [])],
        [...(wraps[1]?.subarray(0, 12) ?? [])],
      );
    });
  });

  describe("newHeader(key, derive)", () => {
    it("wraps a 32-byte data key under HKDF-SHA-256 of the key, the wrap's 16-byte salt and `cascade-pod-key-wrap`, and seals the pod's kept store under HKDF-SHA-256 of the data key, no salt and `cascade-pod-store`", async () => {
      const key = new Uint8Array(32).map((_, at) => (at * 151 + 7) % 256);
      const { bytes, key: opened } = await newHeader(
        key,
        recordingDerive().derive,
      );
      const [wrap] = headerOf(bytes).wraps;
      const salt = bytesOf(String(wrap?.kdfParams["salt"]));
      assert.equal(salt.length, 16);
      const kek = Buffer.from(
        hkdfSync("sha256", key, salt, "cascade-pod-key-wrap", 32),
      );
      const raw = await decrypted(
        await aesKey(kek),
        bytesOf(wrap?.wrappedDek ?? ""),
      );
      assert.equal(raw.length, 32);
      const store = await storeKey(opened);
      assert.deepEqual(
        Buffer.from(store),
        Buffer.from(
          hkdfSync("sha256", raw, new Uint8Array(), "cascade-pod-store", 32),
        ),
      );
      assert.notDeepEqual(Buffer.from(store), Buffer.from(raw));
    });
  });
});

interface KnownAnswer extends Omit<Positive, "passphrases"> {
  readonly passphrases?: readonly string[];
  /** In base64. */
  readonly keys?: readonly string[];
  readonly mustNotOpenWith: readonly string[];
  readonly header: string;
  /** Every sealed file but the index's: one resource's sealing, or a pack of them. */
  readonly stored: readonly {
    readonly path: string;
    readonly sealed: string;
  }[];
  /** A whole index, and the deltas after it. */
  readonly index: readonly {
    readonly path: string;
    readonly plaintext: string;
    readonly sealed: string;
  }[];
  /** The mark of the last commit. */
  readonly mark: { readonly path: string; readonly sealed: string };
  readonly files: readonly {
    readonly path: string;
    readonly plaintext: string;
  }[];
}

async function knownAnswers(): Promise<readonly KnownAnswer[]> {
  const read = JSON.parse(await readFile(VECTORS, "utf8")) as {
    positive: KnownAnswer[];
  };
  return read.positive;
}

/** A pod as a second implementation stored it. */
async function podOf(vector: KnownAnswer) {
  const memory = new MemoryFiles("urn:test:pod/");
  await memory.write(HEADER, encoded(vector.header));
  for (const { path, sealed } of [
    ...vector.stored,
    ...vector.index,
    vector.mark,
  ])
    await memory.write(path, bytesOf(sealed));
  return memory;
}

/** The additional data of a pod's file, by hand: `cascade-pod-resource`, `4`, the path, each but the last followed by a zero byte. */
const boundToPath = (path: string) =>
  new Uint8Array([
    ...encoded("cascade-pod-resource"),
    0,
    ...encoded("4"),
    0,
    ...encoded(path),
  ]);

/**
 * The sealing of a pod, checked against what other code computed: known-answer pods whose resources are stored
 * alone and in packs and listed by a sealed index, and what `EncryptedFiles` writes, taken apart with WebCrypto and
 * Node's own HKDF and HMAC.
 */
describe("Matching a pod's sealing against known answers · SealedIndex.open(), EncryptedFiles", () => {
  /** `test/vectors/pod-encryption-1.5.json`: pods computed with libargon2 (argon2-cffi) and `cryptography`, as plain JSON. */
  describe("given the known-answer pods (`pod-encryption-1.5.json`)", () => {
    it("lists, and reads with each secret or key of each pod, the plaintext each sealed resource holds, alone or in a pack, and refuses the one it must not open with", async () => {
      const vectors = await knownAnswers();
      assert.equal(vectors.length, 3);
      for (const vector of vectors) {
        const memory = await podOf(vector);
        const given = (secret: string) =>
          vector.keys === undefined ? secret : bytesOf(secret);
        const secrets = vector.keys ?? vector.passphrases ?? [];
        assert.ok(secrets.length > 0, vector.id);
        for (const secret of secrets) {
          const key = await openHeader(
            encoded(vector.header),
            given(secret),
            argon2idOnce,
          );
          const files = new EncryptedFiles(memory, key, {
            index: await SealedIndex.open(memory, key),
          });
          assert.deepEqual(
            await files.list(""),
            vector.files.map(({ path }) => path),
            vector.id,
          );
          for (const { path, plaintext } of vector.files)
            assert.equal(
              text(await files.read(path)),
              plaintext,
              `${vector.id} ${path} with ${secret}`,
            );
        }
        assert.equal(vector.mustNotOpenWith.length, 1, vector.id);
        for (const wrong of vector.mustNotOpenWith)
          await assert.rejects(
            openHeader(encoded(vector.header), given(wrong), argon2idOnce),
            (error: unknown) =>
              error instanceof Unopened && error.outcome === "incorrect secret",
            vector.id,
          );
      }
    });
  });

  describe("given EncryptedFiles over a new header's sealed index", () => {
    it("stores a write's files in one pack, or, where no part of a file can be read, each at `sealed/` and the hex HMAC, under HKDF of the data key, of its path, a zero byte and its tag; each sealed bound to `cascade-pod-resource`, `4` and its path; named by an index bound to `cascade-pod-index`, `5`", async () => {
      for (const packs of [true, false]) {
        const { derive } = recordingDerive();
        const made = await newHeader(SECRET, derive);
        const { bytes, key } = made;
        const memory = new MemoryFiles("urn:test:pod/");
        if (!packs)
          Object.defineProperty(memory, "readRange", { value: undefined });
        assert.ok(await madeNewPod(memory, made));
        const files = new EncryptedFiles(memory, key, {
          index: await SealedIndex.open(memory, key),
        });
        const same = encoded("<#a> <#b> <#c> .\n");
        await files.writeAll([
          ["a/one.ttl", same],
          ["b/two.ttl", same],
        ]);
        const [wrap] = headerOf(bytes).wraps;
        const salt = bytesOf(String(wrap?.kdfParams["salt"]));
        const kek = new Uint8Array(await crypto.subtle.digest("SHA-256", salt));
        const raw = await decrypted(
          await aesKey(kek),
          bytesOf(wrap?.wrappedDek ?? ""),
        );
        const dek = await aesKey(raw);
        const names = Buffer.from(
          hkdfSync("sha256", raw, new Uint8Array(), "cascade-pod-names", 32),
        );
        const index = JSON.parse(
          text(
            await decrypted(
              dek,
              (await memory.read(`${SEALED_INDEX}/1`)) ?? new Uint8Array(),
              new Uint8Array([
                ...encoded("cascade-pod-index"),
                0,
                ...encoded("5"),
              ]),
            ),
          ),
        ) as {
          counter: number;
          packs?: string[];
          files: (readonly [string, string | number, string, number, number])[];
        };
        assert.equal(index.counter, 1);
        assert.deepEqual(
          index.files.map(([path]) => path),
          ["a/one.ttl", "b/two.ttl"],
        );
        const at = (name: string) =>
          `sealed/${name.slice(0, 2)}/${name.slice(2)}`;
        const stored = new Set<string>();
        let end = 0;
        assert.equal(index.packs?.length, packs ? 1 : undefined);
        for (const [path, place, tag, offset, length] of index.files) {
          const name =
            typeof place === "number" ? (index.packs?.[place] ?? "") : place;
          stored.add(at(name));
          const file = (await memory.read(at(name))) ?? new Uint8Array();
          const sealed = packs ? file.subarray(offset, offset + length) : file;
          if (packs) {
            assert.equal(offset, end, "end to end, in the order written");
            end += length;
            assert.ok(path !== "b/two.ttl" || end === file.length);
          }
          assert.equal(Buffer.from(sealed.subarray(-16)).toString("hex"), tag);
          if (!packs)
            assert.equal(
              createHmac("sha256", names)
                .update(
                  Buffer.concat([
                    encoded(path),
                    Buffer.from([0]),
                    sealed.subarray(-16),
                  ]),
                )
                .digest("hex"),
              name,
              path,
            );
          assert.deepEqual(
            [...(await decrypted(dek, sealed, boundToPath(path)))],
            [...same],
            path,
          );
          await assert.rejects(
            decrypted(dek, sealed, boundToPath(`${path}x`)),
            `${path} bound to another path`,
          );
        }
        const mark = createHmac("sha256", names)
          .update(
            Buffer.concat([
              encoded("cascade-pod-index"),
              Buffer.from([0]),
              encoded("tip"),
            ]),
          )
          .digest("hex");
        assert.deepEqual(
          await memory.list("sealed"),
          [
            ...stored,
            `${SEALED_INDEX}/1`,
            `sealed/${mark.slice(0, 2)}/${mark.slice(2)}`,
          ].sort(),
        );
      }
    });
  });
});
