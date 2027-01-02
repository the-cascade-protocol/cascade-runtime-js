import {
  Abandoned,
  type Files,
  relative,
  replaced,
  sameBytes,
  under,
  writeAll,
  writeEach,
} from "./files.js";
import { same } from "./pod.js";
import { timedAside } from "./probe.js";
import {
  type Diagnostics,
  type RefusalCode,
  UnreadablePath,
} from "./refusal.js";
import { Refusal } from "./step.js";
import { looseNumbers, parseStrictJson } from "./strict-json.js";

/** The encryption header's path in a pod: plaintext, and present only in an encrypted pod. */
export const HEADER = "settings/encryption.json";
/** The pod's files that stay plaintext in an encrypted pod (`pod-encryption.md` §3.2). */
const PLAINTEXT = new Set([HEADER, "README.md", "provenance/egress-log.jsonl"]);
/** The folder a pod keeps its sealed files in, each in one of 256 folders by the first two letters of its name. */
const SEALED = "sealed";
/**
 * The folder a pod keeps its sealed index in: a whole index, and after it a delta for each commit, each a new file,
 * named by its counter in decimal and made only where none is, so that of two openings that write one pod from the same
 * index only one writes the next.
 */
export const SEALED_INDEX = "sealed/index";
/**
 * Where a write says, sealed, which stored files it is about to make and which its commit replaces: there from before the
 * first of them is written until the last replaced one is removed, so that what a stop leaves is known by name. Each
 * commit's is at a path of its own, `next-` and 32 random hex digits, so that of two openings that write at once neither
 * takes the other's away; `next` alone is where earlier builds kept the one there was. It is kept among the index files so
 * that index files put back in place of all there are take it away with them.
 */
const NOTE = `${SEALED_INDEX}/next`;
const isNote = (path: string): boolean =>
  path === NOTE || path.startsWith(`${NOTE}-`);
const HEADER_MAX_BYTES = 65536;
const MAX_WRAPS = 16;
const MAX_PASSPHRASE_WRAPS = 6;
/** The most Argon2 work, the sum of `t` times `m` over a header's passphrase wraps, that a header may ask for: eight times a new pod's wrap, or two wraps of the largest cost. */
const MAX_ARGON2_COST = 8 * 3 * 65536;
const SEAL_MAX_BYTES = 256 * 1024 * 1024;
/** How many of an answer cache's files are sealed at once. */
const SEALING_AT_ONCE = 16;
/** A sealing of this many bytes or more, a stored document's, is stored alone, not in a pack. */
const ALONE_BYTES = 4 * 1024 * 1024;
/** The most bytes a pack holds; a commit of more writes several. */
const PACK_BYTES = 64 * 1024 * 1024;
const NONCE = 12;
const TAG = 16;

export interface Argon2Params {
  readonly t: number;
  readonly m: number;
  readonly p: number;
}

/** What a new passphrase wrap derives its key with. */
export const ARGON2_PARAMS: Argon2Params = { t: 3, m: 65536, p: 1 };

/**
 * Argon2id (version 0x13, a 32-byte output, no secret value or associated data) of the secret's UTF-8 bytes: the key
 * that wraps a pod's data key. Handed in, as a store factory is, so the core runs none itself.
 */
export type DeriveKey = (
  secret: Uint8Array,
  salt: Uint8Array,
  params: Argon2Params,
) => Promise<Uint8Array>;

/** Why an encrypted pod did not open: `pod-encryption.md` §5.4's outcomes, and two of the package's own. */
export type UnopenedOutcome =
  | "malformed"
  | "unsupported version"
  | "cannot open"
  | "incorrect secret"
  | "secret needed"
  | "not encrypted"
  | "changed outside the runtime";

/** A file of an encrypted pod that is not as the pod last wrote it. It says nothing of what the file held. */
export interface HarmedFile {
  /** The file's path in the pod; for the sealed index and the mark, which have none, the path they are stored at. */
  readonly path: string;
  /**
   * A `file` of the pod; a file of its `sealed index`, without which the harmed files of the pod cannot be told; or the
   * `mark` of its last commit, without which changes may have been taken away unseen.
   */
  readonly kind: "file" | "sealed index" | "mark";
  /** `changed`: it does not open under the pod's key, or is not the copy the pod last wrote. `unreadable`: the system could not read it. */
  readonly why: "missing" | "changed" | "unreadable";
}

/**
 * An encrypted pod that did not open, and why; its `code` is the outcome with hyphens, such as `incorrect-secret`. Its
 * message names a field, never a header's value or the secret.
 */
export class Unopened extends Refusal {
  /** Each harmed file, where an opening was refused for a pod changed outside the runtime, as `harmedFiles` tells them. */
  declare readonly harmed?: readonly HarmedFile[];

  constructor(
    readonly outcome: UnopenedOutcome,
    message: string,
  ) {
    super(message, { code: outcome.replaceAll(" ", "-") as RefusalCode });
  }
}

/**
 * That a change to how a pod opens was written and could not be shown to stand: the pod may open as before the change or
 * as after it, and the same call made again settles it. Its message says what was found. Any other error of such a change
 * leaves it out of the pod.
 */
export class Unconfirmed extends Error {
  override readonly name = "Unconfirmed";
  readonly code = "unconfirmed";
  declare readonly diagnostics?: Diagnostics;
}

/** Why a change to a pod's unlock methods was refused, beside `Unopened`'s outcomes and `unconfirmed`: each a `code`. */
export type UnlockRefusal =
  /** Another change to the pod is under way, or one that stopped left its lock. */
  | "change-in-progress"
  /** The header is not the one the change was made from. */
  | "header-changed"
  /** The write did not land: the header is as it was. */
  | "not-written"
  | "last-method"
  /** What was given opens no method that would stay once the one named is removed. */
  | "opened-by-the-removed"
  | "unknown-method"
  /** Two methods have the id. */
  | "ambiguous-method"
  | "too-many-methods"
  /** The pod's methods hold different data keys, as a header edited by hand can. */
  | "different-keys"
  /** What is asked for is no change, or a secret or a label no method can have. */
  | "invalid-change"
  /** A file is there and cannot be read, or something that is no file is in its place. */
  | "unreadable-path"
  /** The disk has no hard links, as one formatted exFAT or FAT32 has none: the pod is copied to another disk first. */
  | "unsupported-disk"
  /** The system refused a read or a write; `diagnostics.systemCode` is what it said. */
  | "storage-failed"
  /** Nothing the runtime expected. */
  | "unexpected";

export const refusedChange = (code: UnlockRefusal, why: string): Refusal =>
  new Refusal(why, { code });

/** Where a change to a pod's unlock methods is, kept as it runs, for the diagnostics of a failure. */
export interface ChangeSeen {
  step:
    | "read"
    | "lock"
    | "check the opener"
    | "make the new wrap"
    | "write"
    | "read back";
  /** The header the change was made from, and the one it writes. */
  before?: Uint8Array;
  after?: Uint8Array;
}

interface PassphraseWrap {
  /** Its place among the header's wraps. */
  readonly at: number;
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly params: Argon2Params;
  readonly wrapped: Uint8Array<ArrayBuffer>;
}

/** A wrap of the data key under HKDF-SHA-256 of a 32-byte key, the wrap's salt and `cascade-pod-key-wrap`. */
interface KeyWrap {
  /** Its place among the header's wraps. */
  readonly at: number;
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly wrapped: Uint8Array<ArrayBuffer>;
}

/**
 * The one version of a header this runtime writes and reads, and the format of the files under it. A wrap of a kind it does
 * not know is skipped, so the next new kind is a new version.
 */
const VERSION = "1.5";
const RESOURCE_FORMAT = 4;

/** A header that validated: its passphrase wraps and its key wraps, each in order. */
export interface Header {
  readonly passphrases: readonly PassphraseWrap[];
  readonly keys: readonly KeyWrap[];
}

const KEY_BYTES = 32;

/**
 * The key as given, when it is a `Uint8Array` of 32 bytes that do not decode as UTF-8 and take at least 16 distinct
 * values, as 32 random bytes do but for a chance of about 1 in 100 million that they decode; throws a TypeError
 * otherwise, naming why. A passphrase is a `string`, given as a secret, so its Argon2id stretch is never skipped by
 * mistake, and its UTF-8 bytes are refused as a key.
 */
export function checkedKey(key: unknown): Uint8Array {
  const refused = (why: string): never => {
    throw new TypeError(
      `A key is 32 random bytes in a Uint8Array, as crypto.getRandomValues(new Uint8Array(32)) makes; this one ${why}. Give a passphrase or words a person types as the secret instead.`,
    );
  };
  if (!isUint8Array(key))
    return refused(
      typeof key === "string" ? "is a string" : "is not a Uint8Array",
    );
  if (key.length !== KEY_BYTES) return refused(`is ${key.length} bytes`);
  if (decodesAsText(key)) return refused("decodes as UTF-8 text");
  if (new Set(key).size < 16) return refused("repeats too few byte values");
  return key;
}

/** A `Uint8Array` of any realm (a Node `vm` context, jsdom), which `instanceof` refuses. */
function isUint8Array(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

/**
 * A new key for a pod: 32 random bytes from `crypto.getRandomValues`, drawn again until `checkedKey` accepts them, as
 * about 1 in 100 million are not, so that a key stored before the pod's first opening is never refused then.
 */
export function newPodKey(
  random: (bytes: Uint8Array<ArrayBuffer>) => void = (bytes) =>
    void globalThis.crypto.getRandomValues(bytes),
): Uint8Array {
  for (;;) {
    const key = new Uint8Array(KEY_BYTES);
    random(key);
    try {
      return checkedKey(key);
    } catch {
      // drawn again
    }
  }
}

function decodesAsText(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** An encrypted pod's data key, opened from the header bytes it was opened with. */
export interface PodKey {
  readonly header: Uint8Array;
  readonly key: CryptoKey;
  /** HMAC-SHA-256 under HKDF-SHA-256 of the data key, no salt, info `cascade-pod-names`: what a pod's files stored alone are named by. */
  readonly names: CryptoKey;
  /**
   * HKDF-SHA-256 of the data key, no salt, info `cascade-pod-store`: what the store kept beside the pod is sealed under,
   * which `storeKey` gives as bytes. It opens nothing of the pod's own.
   */
  readonly store: CryptoKey;
}

/** The 32 bytes the store kept beside the pod is sealed under: a new copy at each call, for the caller to zero. */
export async function storeKey(key: PodKey): Promise<Uint8Array> {
  return new Uint8Array(
    await globalThis.crypto.subtle.exportKey("raw", key.store),
  );
}

const changed = (what: string): Unopened =>
  new Unopened(
    "changed outside the runtime",
    `The pod was changed outside the runtime: ${what}. Restore it from a copy.`,
  );

/** As `changed`, for a file that is not there, which a folder a service keeps in step with another may still be waiting for. */
const missing = (what: string): Unopened =>
  new Unopened(
    "changed outside the runtime",
    `The pod was changed outside the runtime, or not all of it is here yet: ${what}. In a folder that is synced, the file may not have arrived yet: let the folder finish syncing, then open the pod again. Otherwise restore it from a copy.`,
  );

const encoded = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(new TextEncoder().encode(text));

function copied(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

function joined(...parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const random = (length: number): Uint8Array<ArrayBuffer> =>
  globalThis.crypto.getRandomValues(new Uint8Array(length));

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Canonical padded base64's bytes, or none: decoding and encoding again must give the same text. */
function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!BASE64.test(text)) return undefined;
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return base64(bytes) === text ? bytes : undefined;
}

const malformed = (what: string): never => {
  throw new Unopened(
    "malformed",
    `The pod's encryption header is malformed: ${what}.`,
  );
};

type Members = Record<string, unknown>;
const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const has = (object: Members, name: string) =>
  Object.prototype.hasOwnProperty.call(object, name);

function binary(
  value: unknown,
  what: string,
  length: number,
): Uint8Array<ArrayBuffer> {
  const bytes = typeof value === "string" ? fromBase64(value) : undefined;
  if (bytes === undefined) return malformed(`${what} is not canonical base64`);
  if (bytes.length !== length)
    return malformed(`${what} is not ${length} bytes`);
  return bytes;
}

function digits(object: Members, name: string, what: string): number {
  const value = object[name];
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    looseNumbers(object).has(name)
  )
    return malformed(`${what} is not written as plain decimal digits`);
  return value;
}

function kdfParams(
  value: unknown,
  at: string,
): { salt: Uint8Array<ArrayBuffer>; params: Argon2Params } {
  if (!isObject(value)) return malformed(`${at}kdfParams is not an object`);
  const salt = binary(value.salt, `${at}kdfParams.salt`, 16);
  const t = digits(value, "t", `${at}kdfParams.t`);
  const m = digits(value, "m", `${at}kdfParams.m`);
  const p = digits(value, "p", `${at}kdfParams.p`);
  if (t < 1 || t > 6) malformed(`${at}kdfParams.t is outside 1 to 6`);
  if (p < 1 || p > 4) malformed(`${at}kdfParams.p is outside 1 to 4`);
  if (m < 8 * p || m > 131072)
    malformed(`${at}kdfParams.m is outside 8p to 131072`);
  return { salt, params: { t, m, p } };
}

/** The versions earlier runtimes wrote. */
const EARLIER: ReadonlySet<string> = new Set([
  "1.0",
  "1.1",
  "1.2",
  "1.3",
  "1.4",
]);

function headerOf(value: unknown): Header {
  if (!isObject(value)) return malformed("it is not a JSON object");
  const { version } = value;
  if (typeof version !== "string")
    return malformed("version is missing or not a string");
  if (version !== VERSION)
    throw new Unopened(
      "unsupported version",
      EARLIER.has(version)
        ? "The pod was made by an earlier version of the runtime, in a form this version does not read. Import its records into a new pod again."
        : "The pod's encryption header has a version this runtime does not know.",
    );
  if (value.algorithm !== "aes-256-gcm")
    malformed("algorithm is not aes-256-gcm");
  const { wraps } = value;
  if (!Array.isArray(wraps)) return malformed("wraps is not an array");
  if (wraps.length === 0) malformed("wraps is empty");
  if (wraps.length > MAX_WRAPS)
    malformed(`it has more than ${MAX_WRAPS} wraps`);
  if (has(value, "kdf") || has(value, "kdfParams"))
    malformed("it has a top-level kdf or kdfParams");
  if (
    value.resourceFormat !== RESOURCE_FORMAT ||
    looseNumbers(value).has("resourceFormat")
  )
    malformed(`resourceFormat is not ${RESOURCE_FORMAT}`);
  const passphrases: PassphraseWrap[] = [];
  const keys: KeyWrap[] = [];
  wraps.forEach((wrap: unknown, index) => {
    const at = `wraps[${index}].`;
    if (!isObject(wrap)) return malformed(`wraps[${index}] is not an object`);
    if (typeof wrap.by !== "string" || wrap.by === "")
      return malformed(`${at}by is missing, empty or not a string`);
    for (const name of ["label", "createdAt"])
      if (
        !has(wrap, name) ||
        (wrap[name] !== null && typeof wrap[name] !== "string")
      )
        malformed(`${at}${name} is missing, or neither a string nor null`);
    if (wrap.by === "key") {
      if (wrap.kdf !== "hkdf-sha256") malformed(`${at}kdf is not hkdf-sha256`);
      if (!isObject(wrap.kdfParams))
        return malformed(`${at}kdfParams is not an object`);
      keys.push({
        at: index,
        salt: binary(wrap.kdfParams.salt, `${at}kdfParams.salt`, 16),
        wrapped: binary(wrap.wrappedDek, `${at}wrappedDek`, 60),
      });
      return undefined;
    }
    if (wrap.by !== "passphrase") return undefined;
    if (wrap.kdf !== "argon2id") malformed(`${at}kdf is not argon2id`);
    const derived = kdfParams(wrap.kdfParams, at);
    const wrapped = binary(wrap.wrappedDek, `${at}wrappedDek`, 60);
    passphrases.push({ at: index, ...derived, wrapped });
    return undefined;
  });
  if (passphrases.length > MAX_PASSPHRASE_WRAPS)
    malformed(`it has more than ${MAX_PASSPHRASE_WRAPS} passphrase wraps`);
  const cost = passphrases.reduce(
    (sum, { params }) => sum + params.t * params.m,
    0,
  );
  if (cost > MAX_ARGON2_COST)
    malformed(
      `its passphrase wraps ask for more than ${MAX_ARGON2_COST} of t times m in all`,
    );
  if (passphrases.length === 0 && keys.length === 0)
    throw new Unopened(
      "cannot open",
      "The pod's encryption header has no passphrase or key wrap: it is opened some other way.",
    );
  return { passphrases, keys };
}

/** The header in the bytes, every rule and limit checked before anything is derived; throws `Unopened` otherwise. */
export function readHeader(bytes: Uint8Array): Header {
  if (bytes.length > HEADER_MAX_BYTES)
    malformed(`it is over ${HEADER_MAX_BYTES} bytes`);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    malformed("it begins with a byte order mark");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return malformed("it is not UTF-8");
  }
  let parsed: unknown;
  try {
    parsed = parseStrictJson(text);
  } catch (error) {
    return malformed(`it is not strict JSON: ${(error as Error).message}`);
  }
  return headerOf(parsed);
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  const bytes = copied(raw);
  try {
    return await globalThis.crypto.subtle.importKey(
      "raw",
      bytes,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    bytes.fill(0);
  }
}

/** `nonce(12) || ciphertext || tag(16)`, under a fresh nonce. */
async function seal(
  key: CryptoKey,
  plain: Uint8Array,
  aad?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = random(NONCE);
  const bytes = copied(plain);
  try {
    const sealed = await timedAside("files.encrypt", () =>
      globalThis.crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          tagLength: TAG * 8,
          ...(aad === undefined ? {} : { additionalData: aad }),
        },
        key,
        bytes,
      ),
    );
    return joined(iv, new Uint8Array(sealed));
  } finally {
    bytes.fill(0);
  }
}

/** The plaintext of a sealed file, or none when it does not authenticate. */
async function opened(
  key: CryptoKey,
  sealed: Uint8Array,
  aad?: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array | undefined> {
  if (sealed.length < NONCE + TAG) return undefined;
  const bytes = copied(sealed);
  try {
    return new Uint8Array(
      await timedAside("files.decrypt", () =>
        globalThis.crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: bytes.subarray(0, NONCE),
            tagLength: TAG * 8,
            ...(aad === undefined ? {} : { additionalData: aad }),
          },
          key,
          bytes.subarray(NONCE),
        ),
      ),
    );
  } catch (error) {
    if ((error as Error).name === "OperationError") return undefined;
    throw error;
  }
}

/**
 * A 32-byte key HKDF-SHA-256 derives from the data key, no salt, under `info`. Only the store's is extractable: the
 * store kept beside the pod is sealed under its bytes.
 */
async function hkdfOf(
  raw: Uint8Array,
  info: string,
  extractable: boolean,
): Promise<CryptoKey> {
  const bytes = copied(raw);
  try {
    const base = await globalThis.crypto.subtle.importKey(
      "raw",
      bytes,
      "HKDF",
      false,
      ["deriveKey"],
    );
    return await globalThis.crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: encoded(info),
      },
      base,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      extractable,
      ["sign"],
    );
  } finally {
    bytes.fill(0);
  }
}

/** The data key, the key its files are named by and its store's, derived before its raw bytes are zeroed. */
async function dataKey(raw: Uint8Array): Promise<{
  readonly key: CryptoKey;
  readonly names: CryptoKey;
  readonly store: CryptoKey;
}> {
  try {
    const [key, names, store] = await Promise.all([
      aesKey(raw),
      hkdfOf(raw, "cascade-pod-names", false),
      hkdfOf(raw, "cascade-pod-store", true),
    ]);
    return { key, names, store };
  } finally {
    raw.fill(0);
  }
}

const KEY_WRAP = encoded("cascade-pod-key-wrap");

/** The AES-256-GCM key a key wrap is sealed under: HKDF-SHA-256 of the 32-byte key, the wrap's salt and `cascade-pod-key-wrap`. */
async function keyWrapKey(
  key: Uint8Array,
  salt: Uint8Array<ArrayBuffer>,
): Promise<CryptoKey> {
  const bytes = copied(key);
  try {
    const base = await globalThis.crypto.subtle.importKey(
      "raw",
      bytes,
      "HKDF",
      false,
      ["deriveKey"],
    );
    return await globalThis.crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: KEY_WRAP },
      base,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  } finally {
    bytes.fill(0);
  }
}

/** The data key a wrap holds, when its key opens it and it is 32 bytes; none otherwise. */
async function unwrapped(
  kek: CryptoKey,
  wrapped: Uint8Array,
): Promise<Uint8Array | undefined> {
  const raw = await opened(kek, wrapped);
  if (raw === undefined || raw.length === 32) return raw;
  raw.fill(0);
  return undefined;
}

/**
 * The pod's key: the header read (`readHeader`), then, for a secret that is a string, each passphrase wrap tried in
 * order with its UTF-8 bytes exactly as given, and for a key (`checkedKey`), each key wrap, with no Argon2id. Throws
 * `Unopened` with "incorrect secret" when none opens, a TypeError for a key that is not one.
 */
export async function openHeader(
  bytes: Uint8Array,
  secret: string | Uint8Array,
  derive: DeriveKey,
): Promise<PodKey> {
  if (typeof secret !== "string") checkedKey(secret);
  const found = readHeader(bytes);
  const header = copied(bytes);
  const raw = await unwrappedBy(found, secret, derive);
  if (raw === undefined) throw incorrect(found, secret);
  return { header, ...(await dataKey(raw)) };
}

/**
 * The data key, from the first of the header's wraps the secret opens, for the caller to zero: a string tries the
 * passphrase wraps, a key the key wraps, those at the places `tried` says alone. None when it opens none of them.
 */
async function unwrappedBy(
  { passphrases, keys }: Header,
  secret: string | Uint8Array,
  derive: DeriveKey,
  tried: (at: number) => boolean = () => true,
): Promise<Uint8Array | undefined> {
  if (typeof secret !== "string") {
    const key = checkedKey(secret);
    for (const wrap of keys.filter(({ at }) => tried(at))) {
      const raw = await unwrapped(
        await keyWrapKey(key, wrap.salt),
        wrap.wrapped,
      );
      if (raw !== undefined) return raw;
    }
    return undefined;
  }
  const secretBytes = encoded(secret);
  try {
    for (const wrap of passphrases.filter(({ at }) => tried(at))) {
      const kek = await derive(secretBytes, wrap.salt, wrap.params);
      try {
        const raw = await unwrapped(await aesKey(kek), wrap.wrapped);
        if (raw !== undefined) return raw;
      } finally {
        kek.fill(0);
      }
    }
    return undefined;
  } finally {
    secretBytes.fill(0);
  }
}

/** That the secret opens none of the header's wraps, and whether the pod opens with the other kind. */
function incorrect(
  { passphrases, keys }: Header,
  secret: string | Uint8Array,
): Unopened {
  const why =
    typeof secret === "string"
      ? passphrases.length === 0
        ? "The pod opens with a key, not a passphrase."
        : "The secret opens none of the pod's passphrase wraps."
      : keys.length === 0
        ? "The pod opens with a passphrase, not a key."
        : "The key opens none of the pod's key wraps.";
  return new Unopened("incorrect secret", why);
}

/**
 * A wrap of the data key under the secret, as a header writes it, with a new salt: a string's under Argon2id, a key's
 * (`checkedKey`) under HKDF. The key that wraps it is zeroed after use; the data key is the caller's to zero.
 */
async function wrapOf(
  raw: Uint8Array,
  secret: string | Uint8Array,
  derive: DeriveKey,
  label: string | null,
): Promise<Members> {
  const salt = random(16);
  const stated = { label, createdAt: new Date().toISOString() };
  if (typeof secret !== "string") {
    const wrapped = await seal(await keyWrapKey(checkedKey(secret), salt), raw);
    return {
      by: "key",
      ...stated,
      kdf: "hkdf-sha256",
      kdfParams: { salt: base64(salt) },
      wrappedDek: base64(wrapped),
    };
  }
  const secretBytes = encoded(secret);
  let kek: Uint8Array;
  try {
    kek = await derive(secretBytes, salt, ARGON2_PARAMS);
  } finally {
    secretBytes.fill(0);
  }
  try {
    return {
      by: "passphrase",
      ...stated,
      kdf: "argon2id",
      kdfParams: { salt: base64(salt), ...ARGON2_PARAMS },
      wrappedDek: base64(await seal(await aesKey(kek), raw)),
    };
  } finally {
    kek.fill(0);
  }
}

/** A header's bytes holding the wraps. */
function headerBytes(wraps: readonly Members[]): Uint8Array<ArrayBuffer> {
  return encoded(
    `${JSON.stringify({ version: VERSION, algorithm: "aes-256-gcm", resourceFormat: RESOURCE_FORMAT, wraps }, null, 2)}\n`,
  );
}

/**
 * A new header holding one wrap, labelled "primary", of a new data key under the secret; and that key. A secret that is a
 * string is a passphrase, wrapped under Argon2id; a key (`checkedKey`) is wrapped under HKDF. Each byte copy of the data key and of the key that wraps it is zeroed after use, as far as JavaScript
 * allows: a string or WebAssembly memory cannot be cleared.
 */
export async function newHeader(
  secret: string | Uint8Array,
  derive: DeriveKey,
): Promise<{ readonly bytes: Uint8Array; readonly key: PodKey }> {
  const raw = random(32);
  const bytes = headerBytes([await wrapOf(raw, secret, derive, "primary")]);
  readHeader(bytes);
  return { bytes, key: { header: copied(bytes), ...(await dataKey(raw)) } };
}

/** One way a pod opens: a wrap of its data key, as its header states it in the clear. */
export interface UnlockMethod {
  /** What the wrap is called, its salt, until it is replaced; none for a kind this runtime does not know. */
  readonly id: string | undefined;
  /** `passphrase`, `key`, or a kind this runtime does not know. */
  readonly by: string;
  readonly label: string | null;
  readonly createdAt: string | null;
}

/** What to change about how a pod opens: one of the three. */
export type UnlockChange =
  | { readonly add: string | Uint8Array; readonly label?: string }
  | {
      readonly replace: string;
      readonly with: string | Uint8Array;
      readonly label?: string;
    }
  | { readonly remove: string };

/** The longest label a method is given, in characters. */
const MAX_LABEL = 100;

const KNOWN_WRAPS = new Set(["passphrase", "key"]);

/** The header's wraps as it states them, the header checked first. */
function statedWraps(bytes: Uint8Array): {
  readonly header: Header;
  readonly document: Members;
  readonly wraps: readonly Members[];
} {
  const header = readHeader(bytes);
  const document = JSON.parse(new TextDecoder().decode(bytes)) as Members;
  return { header, document, wraps: document.wraps as Members[] };
}

const methodOf = (wrap: Members): UnlockMethod => ({
  id: KNOWN_WRAPS.has(wrap.by as string)
    ? ((wrap.kdfParams as Members).salt as string)
    : undefined,
  by: wrap.by as string,
  label: wrap.label as string | null,
  createdAt: wrap.createdAt as string | null,
});

/** What an unlock method's id is, a wrap's salt, so that a method taken away is told from an id that never was one. */
const isMethodId = (id: string): boolean => fromBase64(id)?.length === 16;

/** The header's version and its wraps as diagnostics state them: kinds the runtime knows, and whether a label is there, never a word of it but the runtime's own. */
export function headerSeen(bytes: Uint8Array): {
  readonly version: string;
  readonly wraps: readonly { readonly by: string; readonly label: string }[];
} {
  const { wraps } = statedWraps(bytes);
  return {
    version: VERSION,
    wraps: wraps.map(({ by, label }) => ({
      by: KNOWN_WRAPS.has(by as string) ? (by as string) : "another kind",
      label:
        label === null ? "none" : label === "primary" ? "primary" : "given",
    })),
  };
}

/** The id of the method a change replaces or removes, the secret it adds or puts in place, and its label; refused unless it asks for one change, whole. */
function askedOf(change: UnlockChange): {
  readonly id: string | undefined;
  readonly secret: string | Uint8Array | undefined;
  readonly label: string | undefined;
} {
  const asked = change as Members;
  const [what, another] = ["add", "replace", "remove"].filter((name) =>
    has(asked, name),
  );
  const secret = what === "add" ? asked.add : asked.with;
  if (
    what === undefined ||
    another !== undefined ||
    (what === "add" && has(asked, "with")) ||
    (secret === undefined) !== (what === "remove")
  )
    throw refusedChange(
      "invalid-change",
      "a change to a pod's unlock methods is one of { add }, { replace, with } and { remove }: nothing was changed",
    );
  const id = what === "add" ? undefined : asked[what];
  if (what !== "add" && (typeof id !== "string" || id === ""))
    throw refusedChange(
      "invalid-change",
      "an unlock method is replaced or removed by its id, which is text; one with no id is of a kind this runtime does not know, and cannot be: nothing was changed",
    );
  if (typeof secret === "string" && secret.trim() === "")
    throw refusedChange(
      "invalid-change",
      "an unlock method's secret is never blank",
    );
  const { label } = asked;
  if (
    label !== undefined &&
    (typeof label !== "string" ||
      label.trim() === "" ||
      label.length > MAX_LABEL)
  )
    throw refusedChange(
      "invalid-change",
      `an unlock method's label is text of 1 to ${MAX_LABEL} characters`,
    );
  return {
    id: id as string | undefined,
    secret: secret as string | Uint8Array | undefined,
    label,
  };
}

/**
 * Refuses a data key that does not open the pod's sealed index, of which every pod has one from when it is made, so that
 * a header is changed only by what opens the pod's files. One file is read, the latest; on files that write in place, the
 * one before it too, when a stop cut the latest short. An index listed and gone when it is read is looked at once more,
 * and refused when no later one, which an opening that removes one writes first, is there.
 */
async function openingFiles(files: Files, raw: Uint8Array): Promise<void> {
  const key = await aesKey(raw);
  const latest = writtenWhole(files) ? 1 : 2;
  let gone: number | undefined;
  look: for (;;) {
    const counters = countersIn(await files.list(SEALED_INDEX));
    const [top] = counters;
    if (top === undefined) throw missing("its sealed index is missing");
    for (const counter of counters.slice(0, latest)) {
      const bytes = await files.read(indexAt(counter));
      if (bytes === undefined) {
        if (gone === top)
          throw refusedChange(
            "unreadable-path",
            `the pod's sealed index is there and cannot be read: a file listed in ${SEALED_INDEX} reads as no file, and no other opening wrote a later one. Nothing was changed. Open the pod again, since a shared drive can show an old listing; if it happens again, check what is in that folder.`,
          );
        gone = top;
        continue look;
      }
      if ((await storedAs({ key }, bytes, counter)) !== undefined) return;
    }
    throw new Unopened(
      "changed outside the runtime",
      "The secret or key given opens the pod's header and not its sealed files. Its unlock methods were not changed: open it with another of them.",
    );
  }
}

/** The first of the header's wraps the secret opens, by its place, and the data key it holds, for the caller to zero. */
async function wrapOpenedBy(
  header: Header,
  wraps: readonly Members[],
  secret: string | Uint8Array,
  derive: DeriveKey,
): Promise<{ readonly at: number; readonly raw: Uint8Array } | undefined> {
  for (const at of wraps.keys()) {
    const raw = await unwrappedBy(header, secret, derive, (one) => one === at);
    if (raw !== undefined) return { at, raw };
  }
  return undefined;
}

/** Refuses a secret or a key that does not open the pod now, its files as well as its header, as a change's `opening` must. */
export async function openerChecked(
  files: Files,
  bytes: Uint8Array,
  opening: string | Uint8Array,
  derive: DeriveKey,
): Promise<void> {
  const { header } = statedWraps(bytes);
  const raw = await unwrappedBy(header, opening, derive);
  if (raw === undefined) throw incorrect(header, opening);
  try {
    await openingFiles(files, raw);
  } finally {
    raw.fill(0);
  }
}

const DIFFERENT_KEYS =
  "the pod's unlock methods hold different keys: nothing was changed";

/** The ways a pod opens, in its header's order. Asks for no secret and derives no key. */
export const unlockMethods = (header: Uint8Array): UnlockMethod[] =>
  statedWraps(header).wraps.map(methodOf);

/**
 * The header with one wrap added, replaced or removed, and the method added or put in place; the same data key, so no
 * sealed file changes. `opening` is a secret or a key that opens the pod now, its files as well as its header
 * (`openingFiles`). The bytes are given only once they are read again and opened: with the secret just wrapped, and, for
 * a removal, with `opening`, which must open a wrap that stays, so that a pod is never left with ways in that nobody has
 * shown to work. Every other wrap keeps its members as JSON values: a number JavaScript cannot hold is rounded.
 *
 * A change that is in the header already changes nothing, so that the same call can be made again after one that stopped:
 * a secret added opens the pod; the method to remove is not there; or the method to replace is not there and what was to
 * replace it opens the pod, which `opening`, what it replaced, then need not. Throws `Unopened` when `opening` does not
 * open the pod; refuses a change that is not one, a method the header never held or holds twice, and more wraps than a
 * header may.
 */
export async function changedHeader(
  files: Files,
  bytes: Uint8Array,
  opening: string | Uint8Array,
  change: UnlockChange,
  derive: DeriveKey,
  seen: ChangeSeen = { step: "read" },
): Promise<{
  readonly bytes: Uint8Array;
  readonly method: UnlockMethod | undefined;
}> {
  seen.step = "check the opener";
  const { id, secret, label } = askedOf(change);
  const { header, document, wraps } = statedWraps(bytes);
  const places = wraps.flatMap((wrap, at) =>
    id !== undefined && methodOf(wrap).id === id ? [at] : [],
  );
  const [place] = places;
  const asItIs = (method?: UnlockMethod) => ({ bytes: copied(bytes), method });
  const raw = await unwrappedBy(header, opening, derive);
  if (raw === undefined) {
    const made =
      id !== undefined &&
      isMethodId(id) &&
      place === undefined &&
      secret !== undefined
        ? await wrapOpenedBy(header, wraps, secret, derive)
        : undefined;
    if (made === undefined) throw incorrect(header, opening);
    try {
      await openingFiles(files, made.raw);
    } finally {
      made.raw.fill(0);
    }
    return asItIs(methodOf(wraps[made.at]!));
  }
  try {
    await openingFiles(files, raw);
    seen.step = "make the new wrap";
    if (
      secret !== undefined &&
      place === undefined &&
      (id === undefined || isMethodId(id))
    ) {
      const held = await wrapOpenedBy(header, wraps, secret, derive);
      if (held !== undefined) {
        const opens = same(held.raw, raw);
        held.raw.fill(0);
        if (!opens) throw refusedChange("different-keys", DIFFERENT_KEYS);
        return asItIs(methodOf(wraps[held.at]!));
      }
    }
    if (id !== undefined && place === undefined) {
      if (secret === undefined && isMethodId(id)) return asItIs();
      throw refusedChange(
        "unknown-method",
        "the pod has no unlock method of that id: read its unlock methods again",
      );
    }
    if (places.length > 1)
      throw refusedChange(
        "ambiguous-method",
        "the pod holds more than one unlock method of that id, as a copy made by hand leaves it: none of them can be replaced or removed",
      );
    let next: Members[];
    let at: number | undefined;
    if (secret === undefined) next = wraps.filter((_, each) => each !== place);
    else {
      const kept =
        place === undefined ? null : (wraps[place]?.label as string | null);
      const wrap = await wrapOf(raw, secret, derive, label ?? kept);
      at = place ?? wraps.length;
      next = [...wraps.slice(0, at), wrap, ...wraps.slice(at + 1)];
    }
    if (!next.some(({ by }) => KNOWN_WRAPS.has(by as string)))
      throw refusedChange(
        "last-method",
        "this is the pod's last unlock method: add another before removing it",
      );
    const changed = encoded(
      `${JSON.stringify({ ...document, wraps: next }, null, 2)}\n`,
    );
    let read: Header;
    try {
      read = readHeader(changed);
    } catch (error) {
      throw refusedChange(
        "too-many-methods",
        `the pod cannot hold this unlock method: ${(error as Error).message}`,
      );
    }
    const again = await unwrappedBy(read, secret ?? opening, derive, (each) =>
      at === undefined ? true : each === at,
    );
    if (again === undefined)
      throw refusedChange(
        secret === undefined ? "opened-by-the-removed" : "unexpected",
        secret === undefined
          ? "a method is removed only by opening the pod with another: the secret given opens no unlock method that would stay"
          : "the new unlock method did not open the pod's key: nothing was changed",
      );
    const opens = same(again, raw);
    again.fill(0);
    if (!opens) throw refusedChange("different-keys", DIFFERENT_KEYS);
    const method = at === undefined ? undefined : next[at];
    return {
      bytes: changed,
      method: method === undefined ? undefined : methodOf(method),
    };
  } finally {
    raw.fill(0);
  }
}

/**
 * Shows that a change found in the header already would outlast a power cut, as one whose own storage did not confirm it
 * may not: throws `Unconfirmed` when it cannot. Files with no flush have nothing to show.
 */
export async function headerKept(
  files: Files,
  seen: ChangeSeen = { step: "read back" },
): Promise<void> {
  if (files.flush === undefined) return;
  seen.step = "read back";
  const flushed = await settled(files.flush([HEADER]));
  if ("error" in flushed)
    throw unconfirmed(
      "the change is there, and storage did not confirm it, so a power cut could bring the earlier header back",
      flushed,
    );
}

/** What a call gave, or the error it threw. */
type Settled<T> =
  | { readonly value: T }
  | { readonly value?: undefined; readonly error: unknown };

const settled = <T>(call: Promise<T>): Promise<Settled<T>> =>
  call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** What is at the header's path. */
async function headerThere(
  files: Files,
): Promise<Settled<Uint8Array | "none">> {
  const read = await settled(files.read(HEADER));
  return "error" in read ? read : { value: read.value ?? "none" };
}

/** Whether the bytes are no whole header of any version, so that what is there was damaged and not another writer's. */
function damaged(bytes: Uint8Array): boolean {
  try {
    readHeader(bytes);
    return false;
  } catch (error) {
    return error instanceof Unopened && error.outcome === "malformed";
  }
}

/**
 * Writes a changed header over the one it was made from: whole or not at all, its bytes on storage before they are at
 * its path, so that a stop or a power cut leaves the one or the other. Returns only when the new header is read back
 * there. A failure on the way is not taken for what the pod holds: the path is read again, and what it holds decides.
 *
 * - Throws `Unconfirmed` when the change may be in the pod or not: the path cannot be read, it holds a third header, which
 *   another writer made of this one or of the earlier one, the new header is there and storage did not confirm it, or a
 *   damaged header is there and the earlier one could not be put back.
 * - Throws anything else with the earlier header there, or, when it changed since it was read, the one another wrote:
 *   a `Refusal`, or the failure of a write that did not land.
 */
export async function replaceHeader(
  files: Files,
  held: Uint8Array,
  bytes: Uint8Array,
  seen: ChangeSeen = { step: "write" },
): Promise<void> {
  seen.step = "write";
  const wrote = await settled(replaced(files, HEADER, bytes, held, true));
  const is = (found: Settled<Uint8Array | "none">, header: Uint8Array) =>
    found.value !== undefined &&
    found.value !== "none" &&
    same(found.value, header);
  // A write tried again by the files, once its first try landed, finds the new header and says that it wrote nothing.
  if (wrote.value === false && !is(await headerThere(files), bytes))
    throw refusedChange(
      "header-changed",
      "the pod's header changed since it was read, and nothing was written: make the same call again",
    );
  seen.step = "read back";
  /** Whether what is at the path would outlast a power cut: so when the write that put it there ended well, or a flush now does; files with no flush cannot show it. */
  const kept = async (put: Settled<unknown>) =>
    !("error" in put) ||
    (files.flush !== undefined &&
      !("error" in (await settled(files.flush([HEADER])))));
  const there = await headerThere(files);
  if (is(there, bytes)) {
    if (await kept(wrote)) return;
    throw unconfirmed(
      "the new header is there, and storage did not confirm it, so a power cut could bring the earlier one back",
      wrote,
    );
  }
  if (is(there, held)) {
    if ("error" in wrote) {
      seen.step = "write";
      throw wrote.error;
    }
    throw refusedChange(
      "not-written",
      "the pod's new header did not read back: the earlier one is still there",
    );
  }
  let found = there;
  if (
    there.value === "none" ||
    (there.value !== undefined && damaged(there.value))
  ) {
    const before = there.value === "none" ? undefined : there.value;
    const back = await settled(replaced(files, HEADER, held, before, true));
    found = await headerThere(files);
    if (is(found, held) && (await kept(back)))
      throw refusedChange(
        "not-written",
        "the pod's new header did not read back as written: the earlier one was put back",
      );
  }
  const { value } = found;
  throw unconfirmed(
    value === undefined
      ? "its header could not be read after the write"
      : value === "none" || damaged(value)
        ? "its header is damaged, and the earlier one could not be put back: put settings/encryption.json back from a copy"
        : is(found, held)
          ? "the earlier header was put back, and storage did not confirm it"
          : "another writer changed its header at the same time",
    found,
  );
}

function unconfirmed(why: string, after: Settled<unknown>): Unconfirmed {
  return new Unconfirmed(
    `The change to the pod's unlock methods may be in it or not: ${why}. Keep what opened it before and make the same call again.`,
    "error" in after ? { cause: after.error } : undefined,
  );
}

const RESOURCE = encoded("cascade-pod-resource");
/**
 * What a sealed index file is bound to: its own domain, apart from any file's. `5` is the append-only index, a whole
 * index and the deltas written after it, whose rows name files stored alone and in packs.
 */
const INDEX_BOUND = joined(encoded("cascade-pod-index"), [0], encoded("5"));
const TIP_BOUND = joined(encoded("cascade-pod-index"), [0], encoded("tip"));
const NOTE_BOUND = joined(encoded("cascade-pod-index"), [0], encoded("next"));

/**
 * What a file is bound to: its path in a pod (D-SEAL-1), under the resource format, its name in an answer cache. A pod's
 * path is the file's own, not where it is stored, so a file moved to another's place does not open.
 */
const boundTo = (
  kind: "pod" | "answers",
  path: string,
): Uint8Array<ArrayBuffer> =>
  kind === "answers"
    ? joined(encoded("cascade-runtime-answers"), [0], encoded(path))
    : joined(
        RESOURCE,
        [0],
        encoded(String(RESOURCE_FORMAT)),
        [0],
        encoded(path),
      );

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

const HEX = /^(?:[0-9a-f]{2})+$/;

function fromHex(text: string, length: number): Uint8Array | undefined {
  if (text.length !== length * 2 || !HEX.test(text)) return undefined;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++)
    bytes[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * The name a pod stores a sealed file alone under: HMAC-SHA-256 under the names key of the path's UTF-8 bytes, a zero
 * byte and the file's GCM tag, in lower-case hex, in the folder its first two letters name. The tag makes each sealing
 * of a path a file of its own, so a write never replaces a file the stored index names.
 */
async function keyedName(
  names: CryptoKey,
  path: string,
  tag: Uint8Array,
): Promise<string> {
  const mac = hex(
    new Uint8Array(
      await globalThis.crypto.subtle.sign(
        "HMAC",
        names,
        joined(encoded(path), [0], tag),
      ),
    ),
  );
  return sealedAt(mac);
}

const tagOf = (sealed: Uint8Array): Uint8Array =>
  sealed.subarray(sealed.length - TAG);

/**
 * Where a pod's sealed index names a file to be, and the GCM tag of its sealing: the whole of the stored file at its keyed
 * name, or a part of a pack, a stored file of many sealings end to end.
 */
interface Named {
  readonly name: string;
  readonly tag: Uint8Array;
  readonly part?: Part;
  /** The sealing, while it waits in memory for the commit that writes it; `name` is then empty, but for one stored alone. */
  readonly waiting?: Uint8Array;
}

interface Part {
  readonly offset: number;
  readonly length: number;
}

/** A stored file's path from its name in hex, and the name from the path. */
const sealedAt = (name: string): string =>
  `${SEALED}/${name.slice(0, 2)}/${name.slice(2)}`;
const hexOf = (at: string): string =>
  at.slice(SEALED.length + 1).replace("/", "");

/**
 * The packs the files are in, and a row for each file, sorted by path: its path, its keyed name and its tag, for a file
 * stored alone; its path, its pack's place among the packs, its tag, and where in the pack it starts and its length.
 */
function rowsOf(entries: ReadonlyMap<string, Named>): {
  readonly packs?: readonly string[];
  readonly files: readonly (readonly (string | number)[])[];
} {
  const packs = new Map<string, number>();
  const files = [...entries]
    .sort(([one], [other]) => (one < other ? -1 : one > other ? 1 : 0))
    .map(([path, { name, tag, part, waiting }]) => {
      if (waiting !== undefined)
        throw new Error(`${path} is in no stored file yet`);
      if (part === undefined) return [path, hexOf(name), hex(tag)];
      let pack = packs.get(name);
      if (pack === undefined) packs.set(name, (pack = packs.size));
      return [path, pack, hex(tag), part.offset, part.length];
    });
  return packs.size === 0
    ? { files }
    : { packs: [...packs.keys()].map(hexOf), files };
}

/** A whole sealed index's plaintext: its counter, the tag of the index file it was made after, and each file of the pod. */
function indexBytes(
  counter: number,
  entries: ReadonlyMap<string, Named>,
  after?: string,
): Uint8Array {
  return encoded(JSON.stringify({ counter, after, ...rowsOf(entries) }));
}

/** A delta's plaintext: its counter, the tag of the index file before it, and each file written, or written again, since. */
function deltaBytes(
  counter: number,
  written: ReadonlyMap<string, Named>,
  after: string,
): Uint8Array {
  return encoded(
    JSON.stringify({ counter, delta: true, after, ...rowsOf(written) }),
  );
}

/** What a stored index file says: its counter, whether it is a delta, the tag of the one it was made after, and the files it names. */
interface Stored {
  readonly counter: number;
  readonly delta: boolean;
  readonly after: string | undefined;
  readonly entries: Map<string, Named>;
}

/** A number JSON does not write as plain digits; found in a string too, so looked for again with the strings taken out. */
const LOOSE_NUMBER = /[[,:]\s*(?:-|\d+[.eE])/;

const plainDigits = (text: string): boolean =>
  !LOOSE_NUMBER.test(text) ||
  !LOOSE_NUMBER.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'));

/** Whether no two of the parts, each in the pack it is listed under, share a byte. */
function apart(parts: ReadonlyMap<string, Part[]>): boolean {
  for (const each of parts.values()) {
    let end = 0;
    for (const { offset, length } of each.sort((a, b) => a.offset - b.offset)) {
      if (offset < end) return false;
      end = offset + length;
    }
  }
  return true;
}

/** What an index file's plaintext says; none when a row is of no shape `rowsOf` writes, or two parts of a pack overlap. */
function indexOf(plain: Uint8Array): Stored | undefined {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(plain);
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(value) || !Array.isArray(value.files) || !plainDigits(text))
    return undefined;
  const { counter, delta, after, packs = [] } = value;
  if (typeof counter !== "number" || !Number.isSafeInteger(counter))
    return undefined;
  if (delta !== undefined && delta !== true) return undefined;
  if (after !== undefined && typeof after !== "string") return undefined;
  const nameOf = (name: unknown): string | undefined =>
    typeof name === "string" && fromHex(name, 32) !== undefined
      ? sealedAt(name)
      : undefined;
  if (!Array.isArray(packs) || new Set(packs).size !== packs.length)
    return undefined;
  const packNames = (packs as unknown[]).map(nameOf);
  const entries = new Map<string, Named>();
  const parts = new Map<string, Part[]>();
  for (const entry of value.files as unknown[]) {
    if (!Array.isArray(entry) || (entry.length !== 3 && entry.length !== 5))
      return undefined;
    const [path, place, tag, offset, length] = entry as unknown[];
    const packed = entry.length === 5;
    const name = !packed
      ? nameOf(place)
      : typeof place === "number"
        ? packNames[place]
        : undefined;
    const tagBytes = typeof tag === "string" ? fromHex(tag, TAG) : undefined;
    if (typeof path !== "string" || entries.has(path)) return undefined;
    if (name === undefined || tagBytes === undefined) return undefined;
    if (!packed) {
      entries.set(path, { name, tag: tagBytes });
      continue;
    }
    if (
      typeof offset !== "number" ||
      typeof length !== "number" ||
      length < NONCE + TAG ||
      !Number.isSafeInteger(length) ||
      !Number.isSafeInteger(offset + length)
    )
      return undefined;
    const part = { offset, length };
    entries.set(path, { name, tag: tagBytes, part });
    const held = parts.get(name);
    if (held === undefined) parts.set(name, [part]);
    else held.push(part);
  }
  return apart(parts)
    ? { counter, delta: delta === true, after, entries }
    : undefined;
}

/** What opening a pod's sealed index may be given besides the pod. */
interface SealedIndexOptions {
  /**
   * `files.list("")`, begun before the key was derived so the two overlap; a file the index names that it lacks, or an
   * index it lacks, is looked for in a listing taken again before the pod is refused.
   */
  readonly listing?: Promise<readonly string[]>;
  /**
   * Opens a pod whose mark is missing and nothing else of it harmed: the newest changes may be missing
   * (`newestMayBeMissing`), which the person is told first. The mark stays missing until `markAccepted`, which the opener
   * calls once the pod is open. A mark that is ahead of the index, or does not open, is refused as without it.
   */
  readonly acceptMissingMark?: boolean;
}

const AGAIN =
  "the pod was written by another opening since this one opened it; open it again";

/** The refusal of a sealed index with a file that is listed and reads as none, when a second look finds no later index; `unchanged` where nothing the pod holds was. */
const indexUnread = (unchanged = ""): Refusal =>
  new UnreadablePath(
    `the pod's sealed index is there and cannot be read: a file listed in ${SEALED_INDEX} reads as no file, and no other opening wrote a later one. ${unchanged}Open the pod again, since a shared drive can show an old listing; if it happens again, check what is in that folder.`,
  );

const indexAt = (counter: number): string => `${SEALED_INDEX}/${counter}`;

/**
 * Whether what the files hold is only what a pod being made holds before its header: an empty sealed index, its mark, and
 * what `layoutProved` wrote and did not remove, of one maker or of several that stopped. An index that names a file is
 * longer than an empty one, so a pod that lost its header is none of these.
 */
export async function heldWhileMaking(
  files: Files,
  listing: readonly string[],
): Promise<boolean> {
  const indexes = listing.filter((path) => under(SEALED_INDEX, path));
  const others = listing.filter(
    (path) =>
      !under(SEALED_INDEX, path) &&
      !/^sealed\/probe-[0-9a-f]+\/[^/]+$/.test(path),
  );
  if (!others.every((path) => /^sealed\/[0-9a-f]{2}\/[0-9a-f]{62}$/.test(path)))
    return false;
  const most = 999_999_999_999_999;
  const sealing = NONCE + TAG;
  for (const [paths, bytes] of [
    [indexes, sealing + indexBytes(most, new Map()).length],
    [others, sealing + String(most).length],
  ] as const)
    for (const path of paths)
      if (((await files.read(path))?.length ?? 0) > bytes) return false;
  return true;
}

/** The counters of the stored indexes among the paths, highest first. */
function countersIn(paths: readonly string[]): number[] {
  const counters: number[] = [];
  for (const path of paths) {
    if (!under(SEALED_INDEX, path)) continue;
    const counter = path.slice(SEALED_INDEX.length + 1);
    if (/^(?:0|[1-9]\d{0,14})$/.test(counter)) counters.push(Number(counter));
  }
  return counters.sort((one, other) => other - one);
}

/**
 * Writes the file only where none is: `writeNew`, flushed when asked, or, where the files have none, a `replace` of no
 * file.
 */
const created = (
  files: Files,
  path: string,
  bytes: Uint8Array,
  flushed = false,
): Promise<boolean> =>
  files.writeNew
    ? files.writeNew(path, bytes, flushed)
    : replaced(files, path, bytes, undefined);

/**
 * Whether an index file is written whole or not at all, as `writeNew` does it: a file there that does not open is then
 * not a write that stopped but a file changed outside the runtime. Files with no `writeNew` write in place, and a stop can
 * leave a file cut short.
 */
const writtenWhole = (files: Files): boolean => files.writeNew !== undefined;

const markNames = new WeakMap<CryptoKey, Promise<string>>();

/**
 * Where a pod keeps the counter of its last commit, sealed: written as the pod is made, before its header, and on files
 * that write whole after the index file each commit made (and so behind it by a commit that stopped between the two, or
 * whose mark could not be written). An index that ends before it has lost files deleted from outside, since a commit
 * never removes the highest index file. On other files it stays as the pod was made with it.
 * The name is keyed as a sealed file's is, HMAC-SHA-256 under the names key of the mark's own domain, so that nothing in
 * the pod but its sealed index's counters has a name that is readable.
 */
export function markName(key: PodKey): Promise<string> {
  let name = markNames.get(key.names);
  if (name === undefined) {
    name = globalThis.crypto.subtle
      .sign("HMAC", key.names, TIP_BOUND)
      .then((mac) => sealedAt(hex(new Uint8Array(mac))));
    markNames.set(key.names, name);
  }
  return name;
}

const markBytes = (key: PodKey, counter: number): Promise<Uint8Array> =>
  seal(key.key, encoded(String(counter)), TIP_BOUND);

/** Marks the counter as the last commit's, where the files write whole; a failure leaves the earlier mark, which only lags. */
async function marked(
  files: Files,
  key: PodKey,
  counter: number,
): Promise<void> {
  if (!writtenWhole(files)) return;
  try {
    const bytes = await markBytes(key, counter);
    const at = await markName(key);
    if (files.writeFlushed !== undefined) await files.writeFlushed(at, bytes);
    else await files.write(at, bytes);
  } catch {
    // The commit stands; the mark of the one before it stays.
  }
}

/** The counter the last mark says; none when no file is there, which is no pod's. Throws `changed` when the file there does not open. */
async function markOf(files: Files, key: PodKey): Promise<number | undefined> {
  const bytes = await files.read(await markName(key));
  if (bytes === undefined) return undefined;
  const counter = await markedIn(key, bytes);
  if (counter === undefined)
    throw changed("the mark of its last commit does not open under its key");
  return counter;
}

/** The counter the mark's bytes say; none when they do not open. */
async function markedIn(
  key: PodKey,
  bytes: Uint8Array,
): Promise<number | undefined> {
  const plain = await opened(key.key, bytes, TIP_BOUND);
  const counter = plain === undefined ? "" : new TextDecoder().decode(plain);
  return /^(?:0|[1-9]\d{0,14})$/.test(counter) ? Number(counter) : undefined;
}

/** Whether the bytes are of the length and the tag of the copy the index names; whether they open is another look. */
const isCopy = (
  bytes: Uint8Array,
  { tag, part }: Pick<Named, "tag"> & { readonly part: Part | undefined },
): boolean =>
  bytes.length >= NONCE + TAG &&
  (part === undefined || bytes.length === part.length) &&
  same(tagOf(bytes), tag);

/** What writing an index file came to, and what the index's folder held once it was written. */
interface Put {
  readonly outcome: "written" | "taken" | "unsure";
  readonly listing: readonly string[];
}

/** What a stored note says: the tag of the index file its write began from, the files it makes, and those and the ones it leaves with no file of the pod. */
interface Noted {
  readonly after: string;
  readonly makes: readonly string[];
  readonly files: readonly string[];
}

/** The most deltas a whole index is followed by before the next commit is a whole index again. */
const MAX_DELTAS = 64;
/** How many index files are read at once when a pod opens. */
const INDEX_READS_AT_ONCE = 16;

/** What the stored index files of a pod hold: the index they make, and where it stands. */
interface Chain {
  readonly entries: Map<string, Named>;
  /** Every stored file those index files name, one whose files a later delta names elsewhere too. */
  readonly names: ReadonlySet<string>;
  /** The highest counter stored, whether or not its file opens. */
  readonly counter: number;
  /** The counter of the whole index the deltas follow, its size in bytes, and the deltas' number and bytes. */
  readonly base: number;
  readonly baseBytes: number;
  readonly deltas: number;
  readonly deltaBytes: number;
  /** Whether the file at the highest counter was cut short and is not part of the index. */
  readonly torn: boolean;
  /** The file at the highest counter, as stored. */
  readonly stored: Uint8Array | undefined;
  /** The tag of the last index file that opens, that of each of them, and that of the one the whole index was made after. */
  readonly tag: string;
  readonly tags: ReadonlySet<string | undefined>;
  /** Whether each delta was made after the file before it: index files of two days, one copied over the other, were not. */
  readonly linked: boolean;
}

/** The stored file's index when it opens under the key at the counter; none when it does not authenticate. */
async function storedAs(
  key: Pick<PodKey, "key">,
  bytes: Uint8Array,
  counter: number,
): Promise<Stored | undefined> {
  const plain = await opened(key.key, bytes, INDEX_BOUND);
  if (plain === undefined) return undefined;
  const read = indexOf(plain);
  if (read === undefined || read.counter !== counter)
    throw changed("its sealed index does not open under its key");
  return read;
}

/**
 * The index the stored files make: the latest whole index and each delta after it, applied in order. On files with no
 * `writeNew`, which write in place, the file at the highest counter, when it does not authenticate, is a write a stop cut
 * short: it is left out, and the index is the one before it, which a later commit writes whole. Any other file that does
 * not open, on files that write whole any at all, a delta missing between the whole index and the end, or no whole
 * index, is a pod changed outside the runtime. None when a file listed is gone by the time it is read, another opening
 * having written a later whole index and removed it.
 */
async function chainOf(
  files: Files,
  key: PodKey,
  counters: readonly number[],
): Promise<Chain | undefined> {
  const [top] = counters;
  if (top === undefined) throw missing("its sealed index is missing");
  const atomic = writtenWhole(files);
  const deltas: Stored[] = [];
  let deltaBytes = 0;
  let whole: { read: Stored; bytes: number } | undefined;
  let stored: Uint8Array | undefined;
  let torn = false;
  const tags: (string | undefined)[] = [];
  let linked = true;
  for (
    let at = 0;
    whole === undefined && at < counters.length;
    at += INDEX_READS_AT_ONCE
  ) {
    const looked = await Promise.all(
      counters.slice(at, at + INDEX_READS_AT_ONCE).map(async (counter) => {
        const bytes = await files.read(indexAt(counter));
        return bytes === undefined
          ? undefined
          : { counter, bytes, read: await storedAs(key, bytes, counter) };
      }),
    );
    for (const each of looked) {
      if (each === undefined) return undefined;
      if (each.counter === top) stored = each.bytes;
      if (each.read === undefined) {
        if (atomic || each.counter !== top)
          throw changed("its sealed index does not open under its key");
        torn = true;
        continue;
      }
      const tag = hex(tagOf(each.bytes));
      if (tags.length > 0 && tags.at(-1) !== tag) linked = false;
      tags.splice(-1, 1, tag, each.read.after);
      if (each.read.delta) {
        deltas.push(each.read);
        deltaBytes += each.bytes.length;
      } else {
        whole = { read: each.read, bytes: each.bytes.length };
        break;
      }
    }
  }
  if (whole === undefined)
    throw missing("its sealed index holds no whole index");
  const end = torn ? top - 1 : top;
  if (
    deltas.length !== end - whole.read.counter ||
    deltas.some((delta, at) => delta.counter !== end - at)
  )
    throw missing("a file of its sealed index is missing");
  const entries = new Map(whole.read.entries);
  const names = new Set<string>();
  for (const { name } of entries.values()) names.add(name);
  for (const delta of deltas.reverse())
    for (const [path, named] of delta.entries) {
      entries.set(path, named);
      names.add(named.name);
    }
  return {
    entries,
    names,
    counter: top,
    base: whole.read.counter,
    baseBytes: whole.bytes,
    deltas: deltas.length,
    deltaBytes,
    torn,
    stored,
    tag: tags[0] ?? "",
    tags: new Set(tags),
    linked,
  };
}

/**
 * Proves, before a pod is made, that the files can do each kind of write its layout needs:
 * a file in a new folder under `sealed/`, and a file written whole or not at all only where none is, as an index is (a
 * hard link, which FAT and exFAT have none of). What it wrote is removed again. Throws a `Refusal` saying so, so that a
 * pod is never left with a header it cannot go on to write under; and one for a file at `sealed`, whose folder it
 * would be.
 */
async function layoutProved(files: Files): Promise<void> {
  if ((await files.read(SEALED)) !== undefined)
    throw new Refusal(
      `The pod holds a file at ${SEALED}, the path an encrypted pod of this version keeps its sealed files under. Nothing was changed.`,
    );
  const folder = `${SEALED}/probe-${hex(random(6))}`;
  const [written, claimed] = [`${folder}/file`, `${folder}/new`];
  let step = "a file in a new folder";
  try {
    await files.write(written, random(16));
    step = "a file written whole or not at all, where none is";
    if (!(await created(files, claimed, random(16))))
      throw new Error("it was refused as already there");
  } catch (error) {
    throw new Refusal(
      `The folder's file system cannot hold an encrypted pod: it did not take ${step} (${(error as Error).message}). Nothing was changed; use a folder on another file system.`,
    );
  } finally {
    await files.remove?.([written, claimed]).catch(() => undefined);
  }
}

/**
 * Makes a new pod in the files, with the header and key `newHeader` gave: its empty sealed index, the mark of it, then
 * its header, each on storage before the next and only where none is, so that a header with no index or no mark beside it
 * is never a pod being made, nor one whose maker stopped. False when another
 * opening made the pod, or is making it. Where a folder holds the sealed index of a pod whose maker stopped before its
 * header, the new index is the next generation after the latest, which is the one a pod opens: none is removed or
 * written over, so that of two openings that make the pod again only one writes the index. Once the header is there, the
 * mark and the probes of a maker that stopped are removed: those of `found`, the listing the caller checked
 * (`heldWhileMaking`), and nothing that came since.
 * Refuses, making nothing,
 * where the files cannot hold a pod (`layoutProved`), or something that is no file is where the index or the header
 * goes.
 */
export async function madeNewPod(
  files: Files,
  made: { readonly bytes: Uint8Array; readonly key: PodKey },
  found: readonly string[] = [],
): Promise<boolean> {
  await layoutProved(files);
  const [latest] = countersIn(await files.list(SEALED));
  const counter = latest === undefined ? 0 : latest + 1;
  await files.checkPath?.(indexAt(counter));
  await files.checkPath?.(HEADER);
  const empty = await seal(
    made.key.key,
    indexBytes(counter, new Map()),
    INDEX_BOUND,
  );
  if (!(await created(files, indexAt(counter), empty, true))) return false;
  const mark = await markName(made.key);
  await created(files, mark, await markBytes(made.key, counter), true);
  if (!(await created(files, HEADER, made.bytes, true))) {
    // A host whose reply was lost says a header is there: when it is this one, salt and all, the pod was made.
    const there = await files.read(HEADER);
    if (there === undefined || !sameBytes(there, made.bytes)) {
      await files.remove?.([indexAt(counter), mark]);
      return false;
    }
  }
  const left = found.filter(
    (path) => under(SEALED, path) && !under(SEALED_INDEX, path),
  );
  if (left.length > 0) await files.remove?.(left).catch(() => undefined);
  return true;
}

/**
 * A pod's sealed index, read and opened once per open and held: each of its files' path, with the keyed name it is
 * stored under and the GCM tag it was sealed with, and a counter that rises with every commit. The stored index is a
 * whole index and the small deltas committed after it, which opening reads as one; a commit appends a delta naming only
 * the files it wrote, and a whole index is written again after `MAX_DELTAS` deltas, when the deltas have grown to half
 * of it, after a write that stopped, and by `compact`. A file is read only when it is the copy the index names; a commit
 * is one index file, refused when the stored index is no longer the one held.
 *
 * Durability: a commit reports done only once its files are on storage, in this order: what it is about to store (`NOTE`),
 * each file it wrote (`flush`, or `writeFlushed`; inside `together` a plaintext file is written as it is given, and the
 * others wait in memory for the commit, each flushed once), then its index file (a `writeNew` that flushes before the file is at its path), then
 * the mark; and only then are the earlier copies removed. A power cut leaves every commit that reported done, and the
 * one it cut whole or not there.
 *
 * What is removed: a stored file that no file of the pod is in any more, when the index files that make the index, this
 * opening itself, or the note of a write that stopped (`NOTE`) say what it was. An earlier index file says nothing of it:
 * it may be a newer day's, copied over an older one that was written on. A note counts only where the index it was written
 * on, by its tag, is one the pod's index was made from or is, and its write is known to be over only by the counter: once
 * another commit followed that index, it can make none (`#othersOver`). While there is a stored file none of these explain, or the
 * deltas are of two days (`Chain.linked`), a newer index that is not there, or is an earlier one, may name any of them:
 * then only what this opening wrote is removed, and the index files it did not open with are left, so that index files put
 * back with their mark open the pod as it was.
 *
 * What is refused: on files that write an index whole or not at all (`writeNew`), an index file that does not open, a
 * delta missing between the whole index and the end, an index that ends before the mark of its last commit, and a pod
 * with no mark (but by `acceptMissingMark`), all `changed outside the runtime`. A mark is written before a pod's header and only ever replaced whole,
 * so no stop leaves a pod without one, and deleting files alone never opens an earlier commit but where the
 * mark is behind: when a commit stopped before its mark or could not write it, or another opening wrote an older mark
 * over it. What is not refused: putting back a copy of the pod, or of its mark alone, saved earlier. On files with no
 * `writeNew`, which write in place, a last file cut short is a write that stopped, and is left out, and no mark is looked for.
 */
export class SealedIndex {
  readonly #files: Files;
  readonly #key: PodKey;
  /** The files the index names, and those written by a commit that is not yet made. */
  #entries: Map<string, Named>;
  /** The highest counter stored, and what the stored files hold up to it. */
  #counter: number;
  #base: number;
  #baseBytes: number;
  #deltas: number;
  #deltaBytes: number;
  /** Whether the file at `#counter` was cut short, so that the next commit is a whole index at the counter after it. */
  #torn: boolean;
  /** The file at `#counter` as last read or written. */
  #stored: Uint8Array | undefined;
  #sorted: string[] | undefined;
  #writing: Promise<unknown> = Promise.resolve();
  /** Every stored file the index files read name, until `#account` has told those no file of the pod is in any more. */
  #names: ReadonlySet<string>;
  /** Whether `#account` has looked at what `sealed/` holds since the stored index was last read. */
  #accounted = false;
  /**
   * Whether `sealed/` then held a file nothing explains: a newer index may name it, and what the one opened named. Looked at
   * again before each commit while it does, since another opening at work may take the file away.
   */
  #unaccounted = false;
  /** Where the commit being gathered has its note, once it is stored, and each note of this opening still stored. */
  #note: string | undefined;
  readonly #notes = new Set<string>();
  /** The notes there when the pod was opened: a write one of them is of began before. */
  readonly #foundNotes: ReadonlySet<string>;
  /** The notes kept for a later opening (`#othersOver`), each with the counter of the commit that first found it so. */
  readonly #awaited = new Map<string, number>();
  /** The tag of the last index file that opens, and what `#account` asks of the index files read. */
  #tag: string;
  #chain: Pick<Chain, "linked" | "base">;
  /** The tag of each index file this opening knows the pod's index to be made from, its own commits' among them; and of those the pod was opened with, all but the last. */
  readonly #tags: Set<string | undefined>;
  readonly #passed: ReadonlySet<string | undefined>;
  /** The stored files known to hold no file of the pod any more, until they are removed. */
  readonly #spent = new Set<string>();
  /** The stored files this opening wrote, which no index put back from before or beside it names. */
  readonly #own = new Set<string>();
  /** The plaintext files the pod holds, but its header: found when it was opened, and each written since. */
  readonly #plaintext: Set<string>;
  /** The plaintext files written since the last flush to storage: the commit that follows flushes them, with the sealed ones. */
  readonly #loose = new Set<string>();
  /** How many `together` calls are running: while any is, a write is staged and its commit is made when the last ends. */
  #holds = 0;
  /** The pack last read, whole, where the files can read no part of one. */
  #pack:
    | { readonly name: string; readonly bytes: Promise<Uint8Array | undefined> }
    | undefined;
  /** The commit being gathered: what its writes put in the index, and what each path was before. */
  readonly #staged = new Map<string, Named>();
  readonly #before = new Map<string, Named | undefined>();
  /** The stored files written for that commit, which no stored index names before it. */
  readonly #written = new Set<string>();
  /** The bytes sealed for it since its last pack. */
  #waiting = 0;
  /** Whether the commit being gathered has looked at the header and the stored index. */
  #looked = false;
  /** Whether the mark is missing until `markAccepted`: no commit writes it before then. */
  #unmarked: boolean;

  private constructor(
    files: Files,
    key: PodKey,
    chain: Chain,
    listing: readonly string[],
    /** Whether the mark was missing and the pod opened by `acceptMissingMark`. */
    readonly newestMayBeMissing: boolean,
    /**
     * Whether `sealed/` then held a file that no index read names: one of a newer change whose index is gone, or what a
     * write that stopped left. False for any other opening.
     */
    readonly newerFilesFound: boolean,
  ) {
    this.#unmarked = newestMayBeMissing;
    this.#files = files;
    this.#key = key;
    this.#names = chain.names;
    this.#tag = chain.tag;
    this.#chain = chain;
    this.#tags = new Set(chain.tags);
    this.#passed = new Set(
      [...chain.tags].filter((tag) => tag !== undefined && tag !== chain.tag),
    );
    this.#foundNotes = new Set(listing.filter(isNote));
    this.#entries = chain.entries;
    this.#counter = chain.counter;
    this.#base = chain.base;
    this.#baseBytes = chain.baseBytes;
    this.#deltas = chain.deltas;
    this.#deltaBytes = chain.deltaBytes;
    this.#torn = chain.torn;
    this.#stored = chain.stored;
    this.#plaintext = new Set(
      listing.filter((path) => PLAINTEXT.has(path) && path !== HEADER),
    );
  }

  /** The key the index was opened under. */
  get key(): PodKey {
    return this.#key;
  }

  /**
   * The pod's sealed index. Throws `Unopened`, `changed outside the runtime`, for an index that does not open, a file it
   * names that is missing, or a header with no index. Opens again from the start when another opening writes the pod while
   * it opens: an index file another opening removed always shows at the next look, as a later index, so one that cannot be
   * read is looked at once more, and the pod refused when nothing changed.
   */
  static async open(
    files: Files,
    key: PodKey,
    options: SealedIndexOptions = {},
  ): Promise<SealedIndex> {
    let early = options.listing;
    let unread: number | undefined;
    for (;;) {
      const header = await files.read(HEADER);
      if (header === undefined || !same(header, key.header))
        throw new Refusal(
          "the pod's header changed since it was opened; open it again",
        );
      const begun = await early?.catch(() => undefined);
      early = undefined;
      const listing = begun ?? (await files.list(""));
      const counters = countersIn(listing);
      const [latest] = counters;
      if (latest === undefined) {
        if (begun !== undefined) continue;
        throw missing("its sealed index is missing");
      }
      const index = await SealedIndex.#opened(
        files,
        key,
        counters,
        listing,
        options.acceptMissingMark === true,
      );
      if (index !== undefined) return index;
      if (unread === latest) throw indexUnread("Nothing was changed. ");
      unread = latest;
    }
  }

  /**
   * The index the stored files make, each file it names found in the listing or in one taken again; none when another
   * opening wrote a later index since the listing, so that the pod is opened again.
   */
  static async #opened(
    files: Files,
    key: PodKey,
    counters: readonly number[],
    listing: readonly string[],
    acceptMissingMark: boolean,
  ): Promise<SealedIndex | undefined> {
    const chain = await chainOf(files, key, counters);
    if (chain === undefined) return undefined;
    const mark = writtenWhole(files) ? await markOf(files, key) : 0;
    const accepted = mark === undefined && acceptMissingMark;
    if (!accepted && (mark === undefined || mark > chain.counter)) {
      if (countersIn(await files.list(SEALED_INDEX))[0] !== chain.counter)
        return undefined;
      throw missing(
        mark === undefined
          ? "the mark of its last commit is missing"
          : "its sealed index ends before its last commit",
      );
    }
    let held = new Set(listing);
    let listedAgain = false;
    for (const [path, { name }] of chain.entries) {
      if (held.has(name)) continue;
      if (!listedAgain) {
        listedAgain = true;
        held = new Set((listing = await files.list("")));
        if (held.has(name)) continue;
      }
      if (countersIn(await files.list(SEALED_INDEX))[0] !== chain.counter)
        return undefined;
      throw missing(`${path} is missing`);
    }
    if (accepted) await SealedIndex.#onlyMarkMissing(files, key);
    const missingMark = accepted ? await markName(key) : "";
    const unnamed =
      accepted &&
      listing.some(
        (path) =>
          under(SEALED, path) &&
          !under(SEALED_INDEX, path) &&
          path !== missingMark &&
          !chain.names.has(path),
      );
    return new SealedIndex(files, key, chain, listing, accepted, unnamed);
  }

  /** Reads every file of the pod, and refuses it when anything but the mark is harmed. */
  static async #onlyMarkMissing(files: Files, key: PodKey): Promise<void> {
    const other = (await harmedFiles(files, key)).find(
      ({ kind }) => kind !== "mark",
    );
    if (other?.why === "missing") throw missing(`${other.path} is missing`);
    if (other !== undefined)
      throw changed(
        other.why === "changed"
          ? `${other.path} does not open under its key`
          : `${other.path} could not be read`,
      );
  }

  /**
   * Writes the mark an opening by `acceptMissingMark` found missing, and nothing for any other. Called once the pod is open
   * and before an app can write to it: with the mark there no later opening warns, so one that failed or stopped on its
   * way leaves it missing. A mark that came meanwhile, as a sync or another opening brings one, stays; one ahead of the
   * last index file is refused as it is when a pod opens.
   */
  async markAccepted(): Promise<void> {
    if (!this.#unmarked) return;
    const wrote = await created(
      this.#files,
      await markName(this.#key),
      await markBytes(this.#key, this.#counter),
      true,
    );
    if (!wrote) {
      const mark = (await markOf(this.#files, this.#key)) ?? 0;
      const [latest = 0] = countersIn(await this.#files.list(SEALED_INDEX));
      if (mark > latest)
        throw missing("its sealed index ends before its last commit");
    }
    this.#unmarked = false;
  }

  /** Marks the commit just made, but while the mark found missing is not written again. */
  async #mark(): Promise<void> {
    if (!this.#unmarked) await marked(this.#files, this.#key, this.#counter);
  }

  /**
   * Each file sealed under the pod's key, to wait in memory for its commit: for its pack, or, for a large one and on files
   * that can read no part of a file, to be stored alone under its keyed name.
   */
  async #sealed(
    files: readonly (readonly [string, Uint8Array])[],
  ): Promise<{ path: string; named: Named }[]> {
    const packs = this.#files.readRange !== undefined;
    return Promise.all(
      files.map(async ([path, bytes]) => {
        const sealing = await seal(this.#key.key, bytes, boundTo("pod", path));
        const tag = tagOf(sealing).slice();
        const name =
          packs && sealing.length < ALONE_BYTES
            ? ""
            : await keyedName(this.#key.names, path, tag);
        return { path, named: { name, tag, waiting: sealing } };
      }),
    );
  }

  /**
   * Says, sealed and on storage before this returns, what the commit being gathered stores and which stored files it leaves
   * with no file of the pod, those left from before it too: once for a commit, and once more for each pack it stores early.
   */
  async #told(): Promise<void> {
    const named = this.#namedNow();
    const names = new Set(this.#written);
    const makes = names.size;
    for (const name of [
      ...this.#spent,
      ...[...this.#before.values()].map((was) => was?.name ?? ""),
    ])
      if (name !== "" && !named.has(name) && this.#removable(name))
        names.add(name);
    if (names.size === 0) return;
    const bytes = await seal(
      this.#key.key,
      encoded(
        JSON.stringify({
          after: this.#tag,
          files: [...names].map(hexOf),
          makes,
        }),
      ),
      NOTE_BOUND,
    );
    this.#note ??= `${NOTE}-${hex(random(16))}`;
    this.#notes.add(this.#note);
    await this.#storedFlushed(this.#note, bytes);
  }

  /** Every stored file a file of the pod is in. */
  #namedNow(): Set<string> {
    const named = new Set<string>();
    for (const { name } of this.#entries.values()) named.add(name);
    return named;
  }

  /** What the note stored there says; none when none is there any more, and no file of one that does not open. */
  async #noted(path: string): Promise<Noted | undefined> {
    const bytes = await this.#files.read(path);
    if (bytes === undefined) return undefined;
    const plain = await opened(this.#key.key, bytes, NOTE_BOUND);
    if (plain === undefined) return { after: "", makes: [], files: [] };
    const { after, files, makes } = JSON.parse(
      new TextDecoder().decode(plain),
    ) as { after: string; files: string[]; makes?: number };
    const names = files.map(sealedAt);
    // An earlier build's does not say which of them it makes.
    return { after, makes: names.slice(0, makes), files: names };
  }

  /** Takes away this opening's notes, once nothing it stored is left for one to explain. */
  async #untold(): Promise<void> {
    for (const name of this.#spent) if (this.#own.has(name)) return;
    if (this.#notes.size === 0) return;
    await this.#files.remove?.([...this.#notes]);
    this.#notes.clear();
  }

  async #storedFlushed(path: string, bytes: Uint8Array): Promise<void> {
    if (this.#files.writeFlushed !== undefined)
      return this.#files.writeFlushed(path, bytes);
    await this.#files.write(path, bytes);
    await this.#files.flush?.([path]);
  }

  /** Whether a stored file that no file of the pod is in may be removed: any, or, with one unaccounted for, this opening's own. */
  #removable(name: string): boolean {
    return !this.#unaccounted || this.#own.has(name);
  }

  /**
   * Writes the sealings that wait in memory, once it is said which files they make (`#told`), and only while no other opening
   * has written the next index since: those stored alone, then the
   * others end to end, in the order their files were written, as one pack or as many as their bytes take. Each pack is under a new random name, whole and on storage before this returns, and never written again.
   * `early`, before the commit, the last, which more may join, still waits.
   */
  async #packed(early = false): Promise<void> {
    const packs: { files: [string, Named, Uint8Array][]; bytes: number }[] = [];
    const alone: [string, Named, Uint8Array][] = [];
    for (const [path, named] of this.#staged) {
      const { waiting } = named;
      if (waiting === undefined) continue;
      if (named.name !== "") {
        alone.push([path, named, waiting]);
        continue;
      }
      let pack = packs.at(-1);
      if (pack === undefined || pack.bytes + waiting.length > PACK_BYTES)
        packs.push((pack = { files: [], bytes: 0 }));
      pack.files.push([path, named, waiting]);
      pack.bytes += waiting.length;
    }
    this.#waiting = early ? (packs.pop()?.bytes ?? 0) : 0;
    const names = packs.map(() => sealedAt(hex(random(32))));
    for (const name of [...alone.map(([, { name }]) => name), ...names]) {
      this.#written.add(name);
      this.#own.add(name);
    }
    await this.#told();
    // Another's commit may have been made, and its removals too, before what this one makes was said.
    const [latest = 0] = countersIn(await this.#files.list(SEALED_INDEX));
    if (latest > this.#counter) throw new Refusal(AGAIN);
    if (alone.length > 0)
      await writeEach(
        this.#files,
        alone.map(([, { name }, sealing]) => [name, sealing] as const),
      );
    for (const [path, { name, tag }] of alone) {
      this.#staged.set(path, { name, tag });
      this.#entries.set(path, { name, tag });
    }
    for (const [at, { files, bytes }] of packs.entries()) {
      const name = names[at]!;
      const pack = new Uint8Array(bytes);
      const placed: [string, Named][] = [];
      let offset = 0;
      for (const [path, { tag }, sealing] of files) {
        pack.set(sealing, offset);
        const { length } = sealing;
        placed.push([path, { name, tag, part: { offset, length } }]);
        offset += length;
      }
      await this.#storedFlushed(name, pack);
      for (const [path, named] of placed) {
        this.#staged.set(path, named);
        this.#entries.set(path, named);
      }
    }
  }

  /**
   * Writes the index file at the counter, only where none is: `taken` when one is, another opening's; `unsure` when by
   * the time it is written a later one is there, which another opening may have written from it. With it, what the
   * index's folder holds once it is written.
   */
  async #put(counter: number, bytes: Uint8Array): Promise<Put> {
    if (
      !(await timedAside("files.commit.index", () =>
        created(this.#files, indexAt(counter), bytes, true),
      ))
    )
      return { outcome: "taken", listing: [] };
    const listing = await this.#files.list(SEALED_INDEX);
    return {
      outcome: countersIn(listing)[0] === counter ? "written" : "unsure",
      listing,
    };
  }

  /**
   * Commits the index as it is held at the counter after the stored one: a delta naming the files staged, or, when it is
   * `whole`, every file. Held as the pod's index only when `written`.
   */
  async #commit(whole: boolean): Promise<Put> {
    const counter = this.#counter + 1;
    const bytes = await seal(
      this.#key.key,
      whole
        ? indexBytes(counter, this.#entries, this.#tag)
        : deltaBytes(counter, this.#staged, this.#tag),
      INDEX_BOUND,
    );
    const put = await this.#put(counter, bytes);
    if (put.outcome === "written") {
      this.#counter = counter;
      this.#stored = bytes;
      this.#tag = hex(tagOf(bytes));
      this.#tags.add(this.#tag);
      this.#torn = false;
      if (whole) {
        this.#base = counter;
        this.#baseBytes = bytes.length;
        this.#deltas = 0;
        this.#deltaBytes = 0;
      } else {
        this.#deltas += 1;
        this.#deltaBytes += bytes.length;
      }
      this.#sorted = undefined;
    }
    return put;
  }

  /** Holds the index the stored files make, and drops what was staged. */
  #adopt(chain: Chain): void {
    this.#names = chain.names;
    this.#tag = chain.tag;
    this.#chain = chain;
    for (const tag of chain.tags) this.#tags.add(tag);
    this.#accounted = false;
    this.#entries = chain.entries;
    this.#counter = chain.counter;
    this.#base = chain.base;
    this.#baseBytes = chain.baseBytes;
    this.#deltas = chain.deltas;
    this.#deltaBytes = chain.deltaBytes;
    this.#torn = chain.torn;
    this.#stored = chain.stored;
    this.#sorted = undefined;
    this.#forgotten();
  }

  /** Drops what was staged, the index as it is held being the one it was made for. */
  #forgotten(): void {
    this.#staged.clear();
    this.#before.clear();
    this.#written.clear();
    this.#note = undefined;
    this.#waiting = 0;
    this.#looked = false;
  }

  /**
   * Holds each file as it was before what was staged, and drops what was staged. What was written for it is spent should a
   * later commit of this opening be made, which is refused when an index that may name it was stored.
   */
  #unstaged(): void {
    for (const name of this.#written) this.#spent.add(name);
    for (const [path, was] of this.#before)
      if (was === undefined) this.#entries.delete(path);
      else this.#entries.set(path, was);
    this.#sorted = undefined;
    this.#forgotten();
  }

  /**
   * As `#unstaged`, and removes what was written for the commit but the files `kept`, which a stored index names; then the
   * note of it, unless that explains another file still.
   */
  async #undone(kept?: ReadonlySet<string>): Promise<void> {
    const written = [...this.#written].filter((name) => !kept?.has(name));
    this.#unstaged();
    for (const name of kept ?? []) this.#spent.delete(name);
    try {
      if (written.length > 0) await this.#removed(written);
      await this.#untold();
    } catch {
      // The note names what is left.
    }
  }

  /** Removes the stored files, none of them spent any more once they are gone. */
  async #removed(names: readonly string[]): Promise<void> {
    await this.#files.remove?.(names);
    for (const name of names) {
      this.#spent.delete(name);
      this.#own.delete(name);
    }
  }

  /**
   * Whether the latest stored index names, by its tag, every file of a commit whose own index a later one overtook;
   * if it does, it is held as the pod's index, which holds the commit. A file is this commit's by its sealing's tag, so
   * another writer's later rewrite of a path, though identical, is not. If it does not, the stored files it names, this
   * commit's among them when it landed and a later one wrote some of its paths again. Undefined when no index at this
   * commit's counter or past it could be read.
   */
  async #survived(): Promise<true | ReadonlySet<string> | undefined> {
    let chain: Chain | undefined;
    try {
      chain = await chainOf(
        this.#files,
        this.#key,
        countersIn(await this.#files.list(SEALED_INDEX)),
      );
    } catch (error) {
      if (error instanceof Unopened) return undefined;
      throw error;
    }
    // One before this commit's own says nothing of it: the folder may not show its index file yet.
    if (chain === undefined || chain.counter <= this.#counter) return undefined;
    for (const [path, { tag }] of this.#staged) {
      const held = chain.entries.get(path);
      if (held === undefined || !same(held.tag, tag))
        return new Set([...chain.entries.values()].map(({ name }) => name));
    }
    this.#adopt(chain);
    return true;
  }

  /**
   * Tells what `sealed/` holds apart, once for the stored index read: a file that the index files read name, or a note does
   * of a write that began from one of them, or this opening wrote, is spent once the pod has no file in it; any other is
   * `#unaccounted`. Another opening at work stores and removes files meanwhile, so a file nothing explains is looked for
   * again, and the notes with it, before it is taken for one.
   */
  async #account(): Promise<void> {
    if (this.#accounted && !(this.#unaccounted && this.#chain.linked)) return;
    const mark = await markName(this.#key);
    const names = new Set([
      ...this.#names,
      ...this.#own,
      ...this.#spent,
      ...this.#namedNow(),
    ]);
    /** What only notes that came since the opening explain, which stays (`#othersOver`). */
    const theirs = new Set<string>();
    let unexplained: ReadonlySet<string> | undefined;
    for (;;) {
      const listing = await this.#files.list(SEALED);
      for (const path of listing.filter(isNote)) {
        const noted = await this.#noted(path);
        if (noted === undefined || !this.#tags.has(noted.after)) continue;
        for (const name of noted.files)
          (this.#foundNotes.has(path) ? names : theirs).add(name);
      }
      const held = listing.filter(
        (path) => !under(SEALED_INDEX, path) && path !== mark,
      );
      for (const path of held) if (names.has(path)) this.#spent.add(path);
      const now = new Set(
        held.filter((path) => !names.has(path) && !theirs.has(path)),
      );
      const before = unexplained;
      unexplained = now;
      if (now.size === 0 || [...now].some((path) => before?.has(path))) break;
    }
    this.#unaccounted = !this.#chain.linked || unexplained.size > 0;
    this.#names = new Set();
    this.#accounted = true;
  }

  /**
   * Removes the spent stored files that no file of the pod is in, of them only those this opening wrote while there is a
   * file unaccounted for; then the index files before the latest whole one, but, while there is, those this opening's index
   * was not made from; and the notes that explain nothing more. In that order, since after a stop a note alone says what the
   * others held. `listing` is the index's folder as it was once this opening's commit was made.
   */
  async #cleaned(listing: readonly string[]): Promise<void> {
    const named = this.#namedNow();
    const over = await this.#othersOver(listing, named);
    const gone: string[] = [];
    for (const name of this.#spent)
      if (named.has(name)) this.#spent.delete(name);
      else if (this.#removable(name)) gone.push(name);
    if (gone.length > 0) await this.#removed(gone);
    const from = this.#unaccounted ? this.#chain.base : 0;
    const last = countersIn(listing)
      .filter((counter) => counter >= from && counter < this.#base)
      .map(indexAt);
    last.push(...over, ...this.#notes);
    if (last.length > 0) await this.#files.remove?.(last);
    this.#notes.clear();
  }

  /**
   * The other openings' notes that may go, with what those there when the pod was opened name, which is spent from here on.
   * This opening's commit is made, so in this folder a write that began from any index file before it makes no commit any
   * more: the one index file it could write is there. In another copy of the folder, which a sync holds in step with this
   * one, it still can, so what a note that came since the opening names is never removed: a file left over is a nuisance, a
   * pod that names a missing one does not open. Such a note stays while a file it names is left, and while its write may be
   * about to store one that is not there; no file it says later, since it looks at the index first (`#packed`). With it stay
   * the index files that show what it began from (`#waits`), for an opening made since to find, or until this one made
   * `MAX_DELTAS` commits more. No clock is asked. A note of no index file known stays while a file it names is there.
   */
  async #othersOver(
    listing: readonly string[],
    named: ReadonlySet<string>,
  ): Promise<string[]> {
    const notes: [string, Noted][] = [];
    for (const path of listing) {
      if (!isNote(path) || this.#notes.has(path)) continue;
      const noted = await this.#noted(path);
      // One that began from this very commit may make the next.
      if (noted !== undefined && noted.after !== this.#tag)
        notes.push([path, noted]);
    }
    const before = new Map(this.#awaited);
    this.#awaited.clear();
    if (notes.length === 0) return [];
    // Listed after the notes are read: a file there now is one its write will not store again.
    const held = new Set(await this.#files.list(SEALED));
    const over: string[] = [];
    for (const [path, { after, makes, files }] of notes) {
      const left = files.filter((name) => held.has(name) && !named.has(name));
      const began = this.#tags.has(after);
      const found = this.#foundNotes.has(path);
      const since = before.get(path) ?? this.#counter;
      if (began && found) for (const name of left) this.#spent.add(name);
      if (left.some((name) => !began || !found || !this.#removable(name))) {
        if (began && !found) this.#awaited.set(path, since);
        continue;
      }
      const stopped = began
        ? this.#passed.has(after) || this.#counter - since >= MAX_DELTAS
        : found;
      if (stopped || (began && makes.every((name) => held.has(name))))
        over.push(path);
      else if (began) this.#awaited.set(path, since);
    }
    return over;
  }

  /** Whether a note is awaited, and the index files before the latest whole one stay for it. */
  #waits(): boolean {
    for (const since of this.#awaited.values())
      if (this.#counter - since < MAX_DELTAS) return true;
    return false;
  }

  /**
   * Why a named file did not read: the header or the stored index changed since the pod was opened, which another
   * opening's write explains, or else the pod was changed outside the runtime.
   */
  async #notRead(why: Unopened): Promise<never> {
    const header = await this.#files.read(HEADER);
    if (header === undefined || !same(header, this.#key.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
    await this.#storedUnchanged();
    throw why;
  }

  /**
   * Once the latest stored index file is the one held; refused when it is not, a later one being another opening's write
   * and any other a change from outside.
   */
  async #storedUnchanged(lookedBefore = false): Promise<void> {
    const [latest] = countersIn(await this.#files.list(SEALED_INDEX));
    if (latest !== undefined && latest > this.#counter)
      throw new Refusal(AGAIN);
    if (latest === undefined) throw missing("its sealed index is missing");
    if (latest < this.#counter)
      throw changed(
        "its sealed index is older than the one it was opened with",
      );
    const stored = await this.#files.read(indexAt(latest));
    if (stored === undefined) {
      if (lookedBefore) throw indexUnread();
      return this.#storedUnchanged(true);
    }
    if (sameBytes(stored, this.#stored)) return;
    const plain = await opened(this.#key.key, stored, INDEX_BOUND);
    const read = plain === undefined ? undefined : indexOf(plain);
    throw changed(
      read === undefined
        ? "its sealed index does not open under its key"
        : read.counter < this.#counter
          ? "its sealed index is older than the one it was opened with"
          : "its sealed index is not the copy the pod last wrote",
    );
  }

  /** The sealing where the index names it to be, or as it waits to be written: a part of a pack read alone where the files can. */
  async #sealing({
    name,
    part,
    waiting,
  }: Named): Promise<Uint8Array | undefined> {
    if (waiting !== undefined) return waiting;
    if (part === undefined) return this.#files.read(name);
    const { offset, length } = part;
    if (this.#files.readRange !== undefined)
      return this.#files.readRange(name, offset, length);
    let pack = this.#pack;
    if (pack?.name !== name) {
      const reading = { name, bytes: this.#files.read(name) };
      const forgotten = () => {
        if (this.#pack === reading) this.#pack = undefined;
      };
      reading.bytes.then(
        (bytes) => (bytes === undefined ? forgotten() : undefined),
        forgotten,
      );
      this.#pack = pack = reading;
    }
    return (await pack.bytes)?.subarray(offset, offset + length);
  }

  /** The file's plaintext, when the index names it and it is the copy the index names; else undefined, or refused. */
  async read(path: string): Promise<Uint8Array | undefined> {
    const named = this.#entries.get(path);
    if (named === undefined) return undefined;
    const bytes = await this.#sealing(named);
    if (bytes === undefined)
      return this.#notRead(missing(`${path} is missing`));
    if (!isCopy(bytes, { tag: named.tag, part: named.part }))
      return this.#notRead(
        changed(`${path} is not the copy the pod last wrote`),
      );
    const plain = await opened(this.#key.key, bytes, boundTo("pod", path));
    return (
      plain ?? this.#notRead(changed(`${path} does not open under its key`))
    );
  }

  /**
   * Seals the files, writes the plaintext ones as they are, then commits the index naming them, one commit for all; inside
   * `together`, the commit is made when it ends, for what every write in it wrote. A commit says what it is about to store,
   * then writes its sealings, as a pack but for those stored alone. It then removes each stored file known to hold no file of the pod any more,
   * and the earlier indexes a whole one replaced (`#cleaned`). Refuses when the header or the stored index changed
   * since the pod was opened, writing no index, or another opening wrote an index of the same counter first, and when a
   * later index overtook this one without naming every file written (`#survived`); an overtaking one that names them
   * all is the commit done, held as the pod's index, and the removals left for a later one.
   */
  write(files: readonly (readonly [string, Uint8Array])[]): Promise<void> {
    const writing = this.#writing.then(() => this.#write(files));
    this.#writing = writing.catch(() => undefined);
    return writing;
  }

  /**
   * Runs `run`, and makes one commit of the index for every file written while it runs, once it returns or throws;
   * what is written is read and listed as written meanwhile, from memory until the commit, and no other opening sees it
   * before. A stop before the commit leaves the pod as it was, and what was stored for the next write to remove; a stop
   * after it leaves the whole of what was written.
   */
  async together<T>(run: () => Promise<T>): Promise<T> {
    this.#holds += 1;
    let result: T;
    try {
      result = await run();
    } catch (error) {
      this.#holds -= 1;
      if (this.#holds === 0) {
        if (error instanceof Abandoned) await this.#abandoned();
        else await this.#ended().catch(() => undefined);
      }
      throw error;
    }
    this.#holds -= 1;
    if (this.#holds === 0) await this.#ended();
    return result;
  }

  /** Drops what a run staged, with no commit: the index is as it was and the stored files the run wrote are removed. */
  #abandoned(): Promise<void> {
    const dropping = this.#writing.then(() => this.#undone());
    this.#writing = dropping;
    return dropping;
  }

  #ended(): Promise<void> {
    const ending = this.#writing.then(async () => {
      if (!this.#looked) return;
      try {
        const header = await this.#files.read(HEADER);
        if (header === undefined || !same(header, this.#key.header))
          throw new Refusal(
            "the pod's header changed since it was opened; open it again",
          );
      } catch (error) {
        await this.#undone();
        throw error;
      }
      await this.#flush();
    });
    this.#writing = ending.catch(() => undefined);
    return ending;
  }

  /**
   * Writes the whole index in place of the stored deltas, so that the next opening reads one file; at the end of a
   * session. Nothing changes when there are no deltas, or another opening's note is awaited (`#othersOver`), or another
   * opening wrote since, or the files cannot be written: the pod holds the deltas it has.
   */
  compact(): Promise<void> {
    const compacting = this.#writing.then(async () => {
      if (this.#holds > 0 || (this.#deltas === 0 && !this.#torn)) return;
      if (this.#waits()) return;
      try {
        await this.#storedUnchanged();
        await this.#account();
        await this.#told();
        const { outcome, listing } = await this.#commit(true);
        this.#note = undefined;
        if (outcome === "written") {
          await this.#mark();
          await this.#cleaned(listing);
        }
      } catch {
        // The deltas stand.
      }
    });
    this.#writing = compacting;
    return compacting;
  }

  /** Looks at the header, the stored index and where the next one goes, before a commit's first file is written, and, once, at what `sealed/` holds. */
  async #look(): Promise<void> {
    const header = await this.#files.read(HEADER);
    if (header === undefined || !same(header, this.#key.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
    await this.#storedUnchanged();
    await this.#files.checkPath?.(indexAt(this.#counter + 1));
    await this.#account();
    this.#looked = true;
  }

  async #write(
    files: readonly (readonly [string, Uint8Array])[],
  ): Promise<void> {
    if (files.length === 0) return;
    const earlier = new Map<string, [Named | undefined, Named | undefined]>();
    try {
      if (!this.#looked) await this.#look();
      const plain = files.filter(([path]) => PLAINTEXT.has(path));
      const sealed = await this.#sealed(
        files.filter(([path]) => !PLAINTEXT.has(path)),
      );
      const flushed = this.#files.writeFlushed;
      if (flushed === undefined) {
        if (plain.length > 0) await writeEach(this.#files, plain);
      } else {
        // One call per path, the last bytes named for it, as written one after another it would end; and every call
        // settles before a failure is reported, so that none runs on after the write is said to have failed.
        const settled = await Promise.allSettled(
          [...new Map(plain)].map(([path, bytes]) =>
            flushed.call(this.#files, path, bytes),
          ),
        );
        const failed = settled.find((one) => one.status === "rejected");
        if (failed !== undefined) throw failed.reason;
      }
      for (const { path, named } of sealed) {
        if (!earlier.has(path))
          earlier.set(path, [this.#entries.get(path), this.#staged.get(path)]);
        if (!this.#before.has(path))
          this.#before.set(path, this.#entries.get(path));
        this.#entries.set(path, named);
        // Taken out first, so that a file written twice is in its pack where its last write puts it.
        this.#staged.delete(path);
        this.#staged.set(path, named);
        this.#waiting += named.waiting?.length ?? 0;
      }
      for (const [path] of plain) {
        this.#plaintext.add(path);
        if (flushed === undefined) this.#loose.add(path);
      }
      this.#sorted = undefined;
      // A long run holds no more than a pack's bytes in memory: they are stored early, unnamed by the index until the commit.
      if (this.#holds > 0 && this.#waiting > PACK_BYTES)
        await this.#packed(true);
    } catch (error) {
      if (this.#holds === 0) await this.#undone();
      else this.#takenBack(earlier);
      throw error;
    }
    if (this.#holds === 0) await this.#flush();
  }

  /** Holds each file of a write that failed as it was before that write, so that the run's commit has none of it; what the run wrote before stays staged. */
  #takenBack(
    earlier: ReadonlyMap<
      string,
      readonly [Named | undefined, Named | undefined]
    >,
  ): void {
    for (const [path, [entry, staged]] of earlier) {
      if (entry === undefined) this.#entries.delete(path);
      else this.#entries.set(path, entry);
      if (staged === undefined) this.#staged.delete(path);
      else this.#staged.set(path, staged);
    }
    this.#sorted = undefined;
    this.#waiting = 0;
    for (const { waiting } of this.#staged.values())
      this.#waiting += waiting?.length ?? 0;
  }

  /** Flushes to storage the files stored alone that a commit names and the plaintext ones written since, before anything that depends on them is made. */
  async #flushLoose(): Promise<void> {
    const paths = [...this.#loose];
    for (const { name, part } of this.#staged.values())
      if (part === undefined) paths.push(name);
    this.#loose.clear();
    if (paths.length > 0) await this.#files.flush?.(paths);
  }

  /** Makes the commit of what is staged, a delta or, where it is time, a whole index, and the removals it allows. */
  async #flush(): Promise<void> {
    if (!this.#looked) return;
    if (this.#staged.size === 0) {
      await this.#flushLoose();
      await this.#undone();
      return;
    }
    // A whole index would take away the index files that show what an awaited note's write began from.
    const whole =
      this.#torn ||
      (!this.#waits() &&
        (this.#deltas >= MAX_DELTAS ||
          this.#deltaBytes * 2 >= this.#baseBytes ||
          this.#staged.size * 2 >= this.#entries.size));
    try {
      await this.#packed();
      await this.#flushLoose();
    } catch (error) {
      await this.#undone();
      throw error;
    }
    let committed: Put;
    try {
      committed = await this.#commit(whole);
    } catch (error) {
      // A name that fails to flush after its link throws with the commit landed: the index then held is the pod's as it
      // stored it, not as it was, and the write is still reported failed. A refusal is not that.
      if (
        !(error instanceof Refusal) &&
        (await this.#survived().catch(() => undefined)) === true
      )
        throw error;
      this.#unstaged();
      throw error;
    }
    if (committed.outcome !== "written") {
      let survived: true | ReadonlySet<string> | undefined;
      try {
        survived = await this.#survived();
      } catch (error) {
        this.#unstaged();
        throw error;
      }
      if (survived === true) return;
      // Removed only when the stored index was read, and never what it names: a host can say `taken` of a commit that landed,
      // and one a later commit overtook may have been part of it. What an index at its counter or past it does not name, no later one will.
      if (survived !== undefined) await this.#undone(survived);
      else this.#unstaged();
      throw new Refusal(AGAIN);
    }
    for (const name of this.#written) this.#spent.add(name);
    for (const was of this.#before.values())
      if (was !== undefined) this.#spent.add(was.name);
    this.#forgotten();
    await this.#mark();
    await this.#cleaned(committed.listing).catch(() => undefined);
  }

  /** Each of the paths the index names, with the tag of its sealing: another sealing of the path has another, wherever it is stored. */
  identities(paths: readonly string[]): ReadonlyMap<string, string> {
    const found = new Map<string, string>();
    for (const path of paths) {
      const named = this.#entries.get(path);
      if (named !== undefined) found.set(path, hex(named.tag));
    }
    return found;
  }

  /** Each path the index names under the folder, and each plaintext file there is, sorted; nothing is read. */
  async list(folder: string): Promise<string[]> {
    this.#sorted ??= [...this.#entries.keys(), ...this.#plaintext].sort();
    return this.#sorted.filter((path) => under(folder, path));
  }
}

/** How many times a check starts again because another opening wrote the pod while it was read. */
const CHECK_LOOKS = 5;

/**
 * Each harmed file of the pod: the files of its sealed index, the mark, then the files the index names, by path. Every
 * one is read, and nothing is written. Where the sealed index is harmed, only its files and the mark are told: an index
 * with a part missing names files a later commit replaced. Starts again when another opening wrote the pod meanwhile,
 * which removes files the index read first names; refused when that goes on.
 */
export async function harmedFiles(
  files: Files,
  key: PodKey,
): Promise<readonly HarmedFile[]> {
  for (let look = 0; look < CHECK_LOOKS; look++) {
    const counters = countersIn(await files.list(SEALED_INDEX));
    const harmed = await harmedOf(files, key, counters);
    if (harmed?.length === 0) return harmed;
    const [latest] = countersIn(await files.list(SEALED_INDEX));
    if (harmed !== undefined && latest === counters[0]) return harmed;
  }
  throw new Refusal(
    "the pod was written by another opening each time it was checked; check it again once that is done",
  );
}

/** The harmed files of the pod whose index files have the counters; none told when the index changed while it was read. */
async function harmedOf(
  files: Files,
  key: PodKey,
  counters: readonly number[],
): Promise<HarmedFile[] | undefined> {
  const harmed = await indexHarmed(files, key, counters);
  const indexWhole = harmed.length === 0;
  const [top] = counters;
  if (writtenWhole(files)) {
    const path = await markName(key);
    const bytes = await readOr(files, path);
    const counter =
      bytes instanceof Uint8Array ? await markedIn(key, bytes) : undefined;
    if (!(bytes instanceof Uint8Array))
      harmed.push({ path, kind: "mark", why: bytes });
    else if (counter === undefined)
      harmed.push({ path, kind: "mark", why: "changed" });
    else if (top !== undefined && counter > top)
      // A commit never removes the highest index file, so the one the mark names was there.
      return [
        { path: indexAt(counter), kind: "sealed index", why: "missing" },
        ...harmed,
      ];
  }
  if (!indexWhole) return harmed;
  let chain: Chain | undefined;
  try {
    chain = await chainOf(files, key, counters);
  } catch (error) {
    if (error instanceof Unopened) return undefined;
    throw error;
  }
  if (chain === undefined) return undefined;
  const stored = new Map<string, [string, Named][]>();
  for (const each of chain.entries) {
    const held = stored.get(each[1].name);
    if (held === undefined) stored.set(each[1].name, [each]);
    else held.push(each);
  }
  const found: HarmedFile[] = [];
  for (const [name, held] of stored) {
    const bytes = await readOr(files, name);
    for (let from = 0; from < held.length; from += SEALING_AT_ONCE)
      await Promise.all(
        held.slice(from, from + SEALING_AT_ONCE).map(async ([path, named]) => {
          const why =
            bytes instanceof Uint8Array
              ? await changedIn(key, path, named, bytes)
              : bytes;
          if (why !== undefined) found.push({ path, kind: "file", why });
        }),
      );
  }
  return [
    ...harmed,
    ...found.sort(({ path: one }, { path: other }) =>
      one < other ? -1 : one > other ? 1 : 0,
    ),
  ];
}

/** The file's bytes, or why there are none. A refusal, as of a link where a file should be, is thrown. */
async function readOr(
  files: Files,
  path: string,
): Promise<Uint8Array | "missing" | "unreadable"> {
  try {
    return (await files.read(path)) ?? "missing";
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return "unreadable";
  }
}

/** Whether the file is not in the stored file's bytes as the index names it. */
async function changedIn(
  key: PodKey,
  path: string,
  { tag, part }: Named,
  stored: Uint8Array,
): Promise<"changed" | undefined> {
  const bytes =
    part === undefined
      ? stored
      : stored.subarray(part.offset, part.offset + part.length);
  const whole =
    isCopy(bytes, { tag, part }) &&
    (await opened(key.key, bytes, boundTo("pod", path))) !== undefined;
  return whole ? undefined : "changed";
}

/**
 * The harmed files among the index files a pod opens by: the latest and each before it, down to the latest whole one. A
 * delta that opens shows that the file before it was there; below one that does not open, which may have been a whole
 * index, nothing missing is told.
 */
async function indexHarmed(
  files: Files,
  key: PodKey,
  counters: readonly number[],
): Promise<HarmedFile[]> {
  const harmed: HarmedFile[] = [];
  const harm = (path: string, why: HarmedFile["why"]) =>
    harmed.push({ path, kind: "sealed index", why });
  if (counters.length === 0) harm(SEALED_INDEX, "missing");
  /** The counter a delta that opens says a file is at. */
  let due: number | undefined;
  for (const [at, counter] of counters.entries()) {
    if (due !== undefined)
      for (; due > counter; due--) harm(indexAt(due), "missing");
    due = undefined;
    const bytes = await readOr(files, indexAt(counter));
    if (!(bytes instanceof Uint8Array)) {
      harm(indexAt(counter), bytes);
      continue;
    }
    const plain = await opened(key.key, bytes, INDEX_BOUND);
    const read = plain === undefined ? undefined : indexOf(plain);
    if (read === undefined || read.counter !== counter) {
      // On files that write in place, a last file that does not open is a write that stopped.
      if (plain !== undefined || writtenWhole(files) || at > 0)
        harm(indexAt(counter), "changed");
      else due = counter - 1;
    } else if (read.delta) due = counter - 1;
    else return harmed;
  }
  if (due !== undefined) harm(due < 0 ? SEALED_INDEX : indexAt(due), "missing");
  return harmed;
}

export interface EncryptedFilesOptions {
  /** The largest file sealed, in bytes; 256 MiB unless given. */
  readonly maxBytes?: number;
  /** A pod's files, or its answer cache's, which has no plaintext files and no header. */
  readonly kind?: "pod" | "answers";
  /** A pod's sealed index (`SealedIndex.open`), which its files are read, written and listed through. */
  readonly index?: SealedIndex;
}

/**
 * The files beneath, each sealed on write and opened on read under the pod's key, but a pod's plaintext ones; a pod's
 * header is never listed. A pod's file that does not open is refused, naming its path, and never read as plaintext; an
 * answer cache's reads as absent. A pod's files are its index's: read only as the copy the index names, listed from it,
 * written with one commit of it for each `writeAll`. An answer cache's are each sealed at their own paths.
 */
export class EncryptedFiles implements Files {
  readonly #files: Files;
  readonly #key: PodKey;
  readonly #maxBytes: number;
  readonly #index: SealedIndex | undefined;
  /** Seals the files, then has the files beneath write them several at once; there only where they can, and with no index. */
  readonly writeMany?: (
    files: Iterable<readonly [string, Uint8Array]>,
  ) => Promise<void>;

  constructor(files: Files, key: PodKey, options: EncryptedFilesOptions = {}) {
    this.#files = files;
    this.#maxBytes = options.maxBytes ?? SEAL_MAX_BYTES;
    this.#key = key;
    const index = options.kind === "answers" ? undefined : options.index;
    this.#index = index;
    if (options.kind !== "answers" && index === undefined)
      throw new Error(
        "a pod's files are read through its sealed index: open it with SealedIndex.open",
      );
    if (files.writeMany !== undefined && index === undefined)
      this.writeMany = async (written) =>
        writeEach(files, await this.#sealed(written));
    if (index !== undefined)
      this.identities = async (paths) =>
        index.identities(paths.map((path) => this.#path(path)));
  }

  /** What names each file's sealing, from the pod's sealed index; there only with one. */
  readonly identities?: (
    paths: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;

  get iri(): string {
    return this.#files.iri;
  }

  /** Runs `run`, and commits the pod's sealed index once for everything it writes; with no index, just runs it. */
  together<T>(run: () => Promise<T>): Promise<T> {
    return this.#index === undefined ? run() : this.#index.together(run);
  }

  /** Writes the sealed index whole, in place of the deltas written since it was; nothing with no index. */
  async settle(): Promise<void> {
    await this.#index?.compact();
  }

  /** The canonical path, which is what is stored and what a file is bound to; any other spelling of one is refused. */
  #path(pathOrIri: string): string {
    const path = pathOrIri.startsWith(this.iri)
      ? pathOrIri.slice(this.iri.length)
      : pathOrIri;
    if (
      path === "" ||
      path.includes("\\") ||
      path
        .split("/")
        .some((part) => part === "" || part === "." || part === "..")
    )
      throw new Refusal(
        `${path} is not a canonical path: it has a leading or doubled slash, a . or .. segment, or a backslash`,
      );
    return relative(this, path);
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const path = this.#path(pathOrIri);
    if (this.#index !== undefined)
      return PLAINTEXT.has(path)
        ? this.#files.read(path)
        : this.#index.read(path);
    const bytes = await this.#files.read(path);
    return bytes === undefined
      ? undefined
      : opened(this.#key.key, bytes, boundTo("answers", path));
  }

  write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    return this.writeAll([[pathOrIri, bytes]]);
  }

  /** The files' canonical paths, each refused where a pod's own files are, or too large to seal. */
  #given(
    files: Iterable<readonly [string, Uint8Array]>,
  ): (readonly [string, Uint8Array])[] {
    const given: (readonly [string, Uint8Array])[] = [];
    const pod = this.#index !== undefined;
    for (const [pathOrIri, bytes] of files) {
      const path = this.#path(pathOrIri);
      const lower = path.toLowerCase();
      if (pod && lower === HEADER.toLowerCase())
        throw new Refusal(
          `${HEADER} is written only when the pod's encryption is made`,
        );
      if (pod && (lower === SEALED || under(SEALED, lower)))
        throw new Refusal(
          `${path} is where a pod's own sealed files are stored: no file of the pod is written there`,
        );
      if (!(pod && PLAINTEXT.has(path)) && bytes.length > this.#maxBytes)
        throw new Refusal(
          `${path} is too large to seal as one file: ${bytes.length} bytes, over ${this.#maxBytes}`,
        );
      given.push([path, bytes]);
    }
    return given;
  }

  /** An answer cache's files, each sealed at its own path, several at once. */
  async #sealed(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<(readonly [string, Uint8Array])[]> {
    const given = this.#given(files);
    const sealed: (readonly [string, Uint8Array])[] = [];
    for (let from = 0; from < given.length; from += SEALING_AT_ONCE)
      sealed.push(
        ...(await Promise.all(
          given
            .slice(from, from + SEALING_AT_ONCE)
            .map(
              async ([path, bytes]) =>
                [
                  path,
                  await seal(this.#key.key, bytes, boundTo("answers", path)),
                ] as const,
            ),
        )),
      );
    return sealed;
  }

  /** Seals every file, then writes them: a pod's as one commit of its index, an answer cache's in one `writeAll` beneath. */
  async writeAll(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    if (this.#index !== undefined) return this.#index.write(this.#given(files));
    await writeAll(this.#files, await this.#sealed(files));
  }

  /** Every path of the pod but its header, or every path beneath an answer cache's. */
  async list(folder: string): Promise<string[]> {
    return this.#index === undefined
      ? this.#files.list(folder)
      : this.#index.list(relative(this, folder));
  }
}
