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
/** The folder a 1.3 pod keeps its sealed files in, each under its keyed name, in one of 256 folders by its first two letters. */
const SEALED = "sealed";
/**
 * The folder a 1.3 pod keeps its sealed index in: a whole index, and after it a delta for each commit, each a new file,
 * named by its counter in decimal and made only where none is, so that of two openings that write one pod from the same
 * index only one writes the next.
 */
export const SEALED_INDEX = "sealed/index";
/** The claim an upgrade to 1.3 holds while it runs: sealed as a file of the version it upgrades from, a Turtle comment. */
export const UPGRADE_CLAIM = "upgrading.ttl";
const HEADER_MAX_BYTES = 65536;
const MAX_WRAPS = 16;
const MAX_PASSPHRASE_WRAPS = 6;
/** The most Argon2 work, the sum of `t` times `m` over a header's passphrase wraps, that a header may ask for: eight times a new pod's wrap, or two wraps of the largest cost. */
const MAX_ARGON2_COST = 8 * 3 * 65536;
const SEAL_MAX_BYTES = 256 * 1024 * 1024;
/** How many files `writeMany` seals at once. */
const SEALING_AT_ONCE = 16;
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

/**
 * An encrypted pod that did not open, and why; its `code` is the outcome with hyphens, such as `incorrect-secret`. Its
 * message names a field, never a header's value or the secret.
 */
export class Unopened extends Refusal {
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
  /** The header is of a version before 1.3, or the upgrade from one has not finished: the pod is opened once first. */
  | "earlier-version"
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
 * `1.4` is `1.3` with key wraps: a header holding one is `1.4` and only such a header is, so a runtime that knows only
 * `1.3` refuses it by version. `1.4` still skips a wrap kind it does not know, as `1.3` does, so the next new kind is a
 * new version.
 */
type HeaderVersion = "1.0" | "1.1" | "1.2" | "1.3" | "1.4";

/** A header that validated: its version, and its passphrase wraps and its key wraps, each in order. */
export interface Header {
  readonly version: HeaderVersion;
  readonly passphrases: readonly PassphraseWrap[];
  readonly keys: readonly KeyWrap[];
}

/** Whether a pod of the version keeps its files under keyed names, listed by a sealed index (`resourceFormat` 3). */
const keyedLayout = (version: HeaderVersion): boolean =>
  version === "1.3" || version === "1.4";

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
  readonly version: HeaderVersion;
  readonly header: Uint8Array;
  readonly key: CryptoKey;
  /** HMAC-SHA-256 under HKDF-SHA-256 of the data key, no salt, info `cascade-pod-names`: what a 1.3 pod's files are named by. */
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

function headerOf(value: unknown): Header {
  if (!isObject(value)) return malformed("it is not a JSON object");
  const { version } = value;
  if (typeof version !== "string")
    return malformed("version is missing or not a string");
  if (
    version !== "1.0" &&
    version !== "1.1" &&
    version !== "1.2" &&
    version !== "1.3" &&
    version !== "1.4"
  )
    throw new Unopened(
      "unsupported version",
      "The pod's encryption header has a version this runtime does not know.",
    );
  if (value.algorithm !== "aes-256-gcm")
    malformed("algorithm is not aes-256-gcm");
  const { wraps } = value;
  if (!Array.isArray(wraps)) return malformed("wraps is not an array");
  if (wraps.length === 0) malformed("wraps is empty");
  if (wraps.length > MAX_WRAPS)
    malformed(`it has more than ${MAX_WRAPS} wraps`);
  let shared: ReturnType<typeof kdfParams> | undefined;
  if (version === "1.0") {
    if (!has(value, "kdf")) malformed("a 1.0 header has no kdf");
    if (!has(value, "kdfParams")) malformed("a 1.0 header has no kdfParams");
    if (value.kdf !== "argon2id") malformed("kdf is not argon2id");
    shared = kdfParams(value.kdfParams, "");
  } else {
    if (has(value, "kdf") || has(value, "kdfParams"))
      malformed(`a ${version} header has a top-level kdf or kdfParams`);
    const format = version === "1.2" ? 2 : keyedLayout(version) ? 3 : undefined;
    if (
      format !== undefined &&
      (value.resourceFormat !== format ||
        looseNumbers(value).has("resourceFormat"))
    )
      malformed(`resourceFormat is not ${format}`);
  }
  const passphrases: PassphraseWrap[] = [];
  const keys: KeyWrap[] = [];
  wraps.forEach((wrap: unknown, index) => {
    const at = `wraps[${index}].`;
    if (!isObject(wrap)) return malformed(`wraps[${index}] is not an object`);
    if (typeof wrap.by !== "string" || wrap.by === "")
      return malformed(`${at}by is missing, empty or not a string`);
    if (version !== "1.0")
      for (const name of ["label", "createdAt"])
        if (
          !has(wrap, name) ||
          (wrap[name] !== null && typeof wrap[name] !== "string")
        )
          malformed(`${at}${name} is missing, or neither a string nor null`);
    if (wrap.by === "key") {
      if (version !== "1.4")
        malformed(`${at}by is key, which only a 1.4 header holds`);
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
    let derived = shared;
    if (derived === undefined) {
      if (wrap.kdf !== "argon2id") malformed(`${at}kdf is not argon2id`);
      derived = kdfParams(wrap.kdfParams, at);
    }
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
  if (version === "1.4" && keys.length === 0)
    malformed("a 1.4 header holds a key wrap, and this one holds none");
  if (passphrases.length === 0 && keys.length === 0)
    throw new Unopened(
      "cannot open",
      "The pod's encryption header has no passphrase or key wrap: it is opened some other way.",
    );
  return { version, passphrases, keys };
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
  return { version: found.version, header, ...(await dataKey(raw)) };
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

/** A `1.3` or `1.4` header's bytes holding the wraps: `1.4` when one is a key wrap. */
function headerBytes(wraps: readonly Members[]): Uint8Array<ArrayBuffer> {
  const version = wraps.some(({ by }) => by === "key") ? "1.4" : "1.3";
  return encoded(
    `${JSON.stringify({ version, algorithm: "aes-256-gcm", resourceFormat: 3, wraps }, null, 2)}\n`,
  );
}

/**
 * A new header holding one wrap, labelled "primary", of a new data key under the secret; and that key. A secret that is a
 * string is a passphrase, wrapped under Argon2id in a `1.3` header; a key (`checkedKey`) is wrapped under HKDF in a
 * `1.4` header. Each byte copy of the data key and of the key that wraps it is zeroed after use, as far as JavaScript
 * allows: a string or WebAssembly memory cannot be cleared.
 */
export async function newHeader(
  secret: string | Uint8Array,
  derive: DeriveKey,
): Promise<{ readonly bytes: Uint8Array; readonly key: PodKey }> {
  const raw = random(32);
  const bytes = headerBytes([await wrapOf(raw, secret, derive, "primary")]);
  const { version } = readHeader(bytes);
  return {
    bytes,
    key: { version, header: copied(bytes), ...(await dataKey(raw)) },
  };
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

/** The header's wraps as it states them, the header checked first; refused for a version before `1.3`. */
function statedWraps(bytes: Uint8Array): {
  readonly header: Header;
  readonly document: Members;
  readonly wraps: readonly Members[];
} {
  const header = readHeader(bytes);
  if (!keyedLayout(header.version))
    throw refusedChange(
      "earlier-version",
      `the pod's header is version ${header.version}: open the pod once, which upgrades it, before its unlock methods are read or changed`,
    );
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
  const { header, wraps } = statedWraps(bytes);
  return {
    version: header.version,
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
    if (top === undefined) {
      if ((await files.read(UPGRADE_CLAIM)) !== undefined)
        throw refusedChange(
          "earlier-version",
          "the pod's upgrade to 1.3 has not finished: open the pod once, which finishes it, before its unlock methods are changed",
        );
      throw changed("its sealed index is missing");
    }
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
    const version = next.some(({ by }) => by === "key") ? "1.4" : "1.3";
    const changed = encoded(
      `${JSON.stringify({ ...document, version, wraps: next }, null, 2)}\n`,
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

/**
 * The `1.3` header of a pod whose header is an earlier version: the same wraps of the same data key, each passphrase
 * wrap stating its own `kdf` and `kdfParams` and every wrap its `label` and `createdAt`, as from `1.1` on. Its bytes
 * depend on the earlier header's alone, so two openings that upgrade one pod write the same header. A `1.3` or `1.4`
 * header is returned as it is.
 */
function upgradedHeader(earlier: Uint8Array): Uint8Array {
  const { version } = readHeader(earlier);
  if (keyedLayout(version)) return copied(earlier);
  const value = JSON.parse(new TextDecoder().decode(earlier)) as Members;
  const { kdf, kdfParams, ...rest } = value;
  const wraps = (value.wraps as Members[]).map((wrap) =>
    version !== "1.0"
      ? wrap
      : {
          label: null,
          createdAt: null,
          ...wrap,
          ...(wrap.by === "passphrase" ? { kdf, kdfParams } : {}),
        },
  );
  const bytes = encoded(
    `${JSON.stringify({ ...rest, version: "1.3", resourceFormat: 3, wraps }, null, 2)}\n`,
  );
  readHeader(bytes);
  return bytes;
}

const RESOURCE = encoded("cascade-pod-resource");
/**
 * What a sealed index file is bound to: its own domain, apart from any file's. `4` is the append-only index, a whole
 * index and the deltas written after it; a `3` was one whole index, rewritten by every write, which this runtime does
 * not read.
 */
const INDEX_BOUND = joined(encoded("cascade-pod-index"), [0], encoded("4"));
const EARLIER_INDEX_BOUND = joined(
  encoded("cascade-pod-index"),
  [0],
  encoded("3"),
);
const TIP_BOUND = joined(encoded("cascade-pod-index"), [0], encoded("tip"));

/**
 * What a file is bound to: its path in a `1.2` pod (D-SEAL-1) and in a `1.3` or `1.4` pod, under resource format 2 and
 * 3, its name in an answer cache; nothing in a `1.0` or `1.1` pod. A 1.3 pod's path is the file's own, not the keyed
 * name it is stored under, so a file moved to another's name does not open.
 */
function boundTo(
  kind: "pod" | "answers",
  version: HeaderVersion,
  path: string,
): Uint8Array<ArrayBuffer> | undefined {
  if (kind === "answers")
    return joined(encoded("cascade-runtime-answers"), [0], encoded(path));
  if (version !== "1.2" && !keyedLayout(version)) return undefined;
  return joined(
    RESOURCE,
    [0],
    encoded(version === "1.2" ? "2" : "3"),
    [0],
    encoded(path),
  );
}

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
 * The name a 1.3 pod stores a sealed file under: HMAC-SHA-256 under the names key of the path's UTF-8 bytes, a zero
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
    .map(([path, { name, tag, part }]) => {
      if (part === undefined) return [path, hexOf(name), hex(tag)];
      let pack = packs.get(name);
      if (pack === undefined) packs.set(name, (pack = packs.size));
      return [path, pack, hex(tag), part.offset, part.length];
    });
  return packs.size === 0
    ? { files }
    : { packs: [...packs.keys()].map(hexOf), files };
}

/** A whole sealed index's plaintext: its counter, and each file of the pod. */
function indexBytes(
  counter: number,
  entries: ReadonlyMap<string, Named>,
): Uint8Array {
  return encoded(JSON.stringify({ counter, ...rowsOf(entries) }));
}

/** A delta's plaintext: its counter, and each file written, or written again, since the index of the counter before. */
function deltaBytes(
  counter: number,
  written: ReadonlyMap<string, Named>,
): Uint8Array {
  return encoded(JSON.stringify({ counter, delta: true, ...rowsOf(written) }));
}

/** What a stored index file says: its counter, whether it is a delta, and the files it names. */
interface Stored {
  readonly counter: number;
  readonly delta: boolean;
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
  const { counter, delta, packs = [] } = value;
  if (typeof counter !== "number" || !Number.isSafeInteger(counter))
    return undefined;
  if (delta !== undefined && delta !== true) return undefined;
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
  return apart(parts) ? { counter, delta: delta === true, entries } : undefined;
}

/** What opening a pod's sealed index takes besides the pod: how it waits on an upgrade's claim, and what the pod layout uses. */
interface SealedIndexOptions {
  /** How long a claim holds once it was last renewed, in milliseconds; 30 seconds unless given. */
  readonly claimHolds?: number;
  /** How often a claim is renewed while its upgrade runs, and looked at by an opening waiting on it; 5 seconds and 100 milliseconds unless given. */
  readonly renewEvery?: number;
  readonly lookEvery?: number;
  /** The time now, in milliseconds. */
  readonly now?: () => number;
  /**
   * `files.list("")`, begun before the key was derived so the two overlap; a file the index names that it lacks, or an
   * index it lacks, is looked for in a listing taken again before the pod is refused.
   */
  readonly listing?: Promise<readonly string[]>;
  /**
   * Whether the pod layout uses the path. An upgrade leaves where it is a file that does not open at a path the layout
   * does not use, such as a `.DS_Store`, and refuses the pod as changed outside the runtime for one at a path it uses.
   * Every path, unless given.
   */
  readonly laidOut?: (path: string) => boolean;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The files a pod holds as an earlier version stores them: by their own paths, but its header, its plaintext ones, a claim and a 1.3 pod's sealed folder. */
const isEarlierFile = (path: string) =>
  !PLAINTEXT.has(path) && path !== UPGRADE_CLAIM && !under(SEALED, path);

const AGAIN =
  "the pod was written by another opening since this one opened it; open it again";

/** The refusal of a sealed index with a file that is listed and reads as none, when a second look finds no later index; `unchanged` where nothing the pod holds was. */
const indexUnread = (unchanged = ""): Refusal =>
  new UnreadablePath(
    `the pod's sealed index is there and cannot be read: a file listed in ${SEALED_INDEX} reads as no file, and no other opening wrote a later one. ${unchanged}Open the pod again, since a shared drive can show an old listing; if it happens again, check what is in that folder.`,
  );

/** The refusal of a claim that was not made or taken over at two looks that found the same. */
const notClaimed = (): Refusal =>
  new UnreadablePath(
    `the pod's upgrade to 1.3 could not be claimed, twice; another opening may have stopped. Open the pod again; if it happens again, check what is at ${UPGRADE_CLAIM}.`,
  );

const indexAt = (counter: number): string => `${SEALED_INDEX}/${counter}`;

/** Whether a file is one a pod being made holds before its header: a sealed index, or what `layoutProved` wrote and did not remove. */
export const heldWhileMaking = (path: string): boolean =>
  under(SEALED_INDEX, path) || /^sealed\/probe-[0-9a-f]+\/[^/]+$/.test(path);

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
 * Where a pod on files that write whole keeps the counter of its last commit, sealed, written after the index file the
 * commit made (and so lagging it at most by a commit that stopped between the two). An index that ends before it has
 * lost files deleted from outside, since a commit never removes the highest index file. A pod on other files has none.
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

/** Marks the counter as the last commit's, where the files write whole; a failure leaves the earlier mark, which only lags. */
async function marked(
  files: Files,
  key: PodKey,
  counter: number,
): Promise<void> {
  if (!writtenWhole(files)) return;
  try {
    const bytes = await seal(key.key, encoded(String(counter)), TIP_BOUND);
    const at = await markName(key);
    if (files.writeFlushed !== undefined) await files.writeFlushed(at, bytes);
    else await files.write(at, bytes);
  } catch {
    // The commit stands; the mark of the one before it stays.
  }
}

/** The counter the last mark says; none before the first mark. Throws `changed` when the file there does not open. */
async function markOf(files: Files, key: PodKey): Promise<number | undefined> {
  const bytes = await files.read(await markName(key));
  if (bytes === undefined) return undefined;
  const plain = await opened(key.key, bytes, TIP_BOUND);
  const counter = plain === undefined ? "" : new TextDecoder().decode(plain);
  if (!/^(?:0|[1-9]\d{0,14})$/.test(counter))
    throw changed("the mark of its last commit does not open under its key");
  return Number(counter);
}

/** What writing an index file came to, and the counters stored once it was written. */
interface Put {
  readonly outcome: "written" | "taken" | "unsure";
  readonly counters: readonly number[];
}

/** The most deltas a whole index is followed by before the next commit is a whole index again. */
const MAX_DELTAS = 64;
/** How many index files are read at once when a pod opens. */
const INDEX_READS_AT_ONCE = 16;

/** What the stored index files of a pod hold: the index they make, and where it stands. */
interface Chain {
  readonly entries: Map<string, Named>;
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
}

/** The stored file's index when it opens under the key at the counter; none when it does not authenticate. */
async function storedAs(
  key: Pick<PodKey, "key">,
  bytes: Uint8Array,
  counter: number,
): Promise<Stored | undefined> {
  const plain = await opened(key.key, bytes, INDEX_BOUND);
  if (plain === undefined) {
    if ((await opened(key.key, bytes, EARLIER_INDEX_BOUND)) !== undefined)
      throw new Unopened(
        "unsupported version",
        "The pod's sealed index is in the form an earlier version of the runtime wrote, which this version does not read. Import the pod's records into a new pod again.",
      );
    return undefined;
  }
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
  if (top === undefined) throw changed("its sealed index is missing");
  const atomic = writtenWhole(files);
  const deltas: Stored[] = [];
  let deltaBytes = 0;
  let whole: { read: Stored; bytes: number } | undefined;
  let stored: Uint8Array | undefined;
  let torn = false;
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
      } else if (each.read.delta) {
        deltas.push(each.read);
        deltaBytes += each.bytes.length;
      } else {
        whole = { read: each.read, bytes: each.bytes.length };
        break;
      }
    }
  }
  if (whole === undefined)
    throw changed("its sealed index holds no whole index");
  const end = torn ? top - 1 : top;
  if (
    deltas.length !== end - whole.read.counter ||
    deltas.some((delta, at) => delta.counter !== end - at)
  )
    throw changed("a file of its sealed index is missing");
  const entries = new Map(whole.read.entries);
  for (const delta of deltas.reverse())
    for (const [path, named] of delta.entries) entries.set(path, named);
  return {
    entries,
    counter: top,
    base: whole.read.counter,
    baseBytes: whole.bytes,
    deltas: deltas.length,
    deltaBytes,
    torn,
    stored,
  };
}

/** Whether the bytes are a file an earlier version sealed at the path under the pod's key. */
async function sealedEarlier(
  key: PodKey,
  bytes: Uint8Array,
  path: string,
): Promise<boolean> {
  for (const version of ["1.2", "1.1"] as const)
    if (
      (await opened(key.key, bytes, boundTo("pod", version, path))) !==
      undefined
    )
      return true;
  return false;
}

/**
 * Proves, before any of a pod's own files is changed, that the files can do each kind of write a 1.3 pod's layout needs:
 * a file in a new folder under `sealed/`, and a file written whole or not at all only where none is, as an index is (a
 * hard link, which FAT and exFAT have none of). What it wrote is removed again. Throws a `Refusal` saying so, so that a
 * pod is never left with a 1.3 header it cannot go on to write under; and one for a file at `sealed`, whose folder it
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
 * Makes a new 1.3 pod in the files, with the header and key `newHeader` gave: its empty sealed index, then its header,
 * each only where none is, so that a 1.3 header with no index beside it is never a pod being made. False when another
 * opening made the pod, or is making it. Where a folder holds the sealed index of a pod whose maker stopped before its
 * header, the new index is the next generation after the latest, which is the one a pod opens: none is removed or
 * written over, so that of two openings that make the pod again only one writes the index. Refuses, making nothing,
 * where the files cannot hold a 1.3 pod (`layoutProved`), or something that is no file is where the index or the header
 * goes.
 */
export async function madeNewPod(
  files: Files,
  made: { readonly bytes: Uint8Array; readonly key: PodKey },
): Promise<boolean> {
  await layoutProved(files);
  const [latest] = countersIn(await files.list(SEALED_INDEX));
  const counter = latest === undefined ? 0 : latest + 1;
  await files.checkPath?.(HEADER);
  const empty = await seal(
    made.key.key,
    indexBytes(counter, new Map()),
    INDEX_BOUND,
  );
  if (!(await created(files, indexAt(counter), empty, true))) return false;
  if (await created(files, HEADER, made.bytes, true)) return true;
  await files.remove?.([indexAt(counter)]);
  return false;
}

/**
 * A 1.3 pod's sealed index, read and opened once per open and held: each of its files' path, with the keyed name it is
 * stored under and the GCM tag it was sealed with, and a counter that rises with every commit. The stored index is a
 * whole index and the small deltas committed after it, which opening reads as one; a commit appends a delta naming only
 * the files it wrote, and a whole index is written again after `MAX_DELTAS` deltas, when the deltas have grown to half
 * of it, after a write that stopped, and by `compact`. A file is read only when it is the copy the index names; a commit
 * is one index file, refused when the stored index is no longer the one held.
 *
 * Durability: a commit reports done only once its files are on storage, in this order: each file it wrote (`flush`, and a
 * plaintext one by `writeFlushed`; inside `together` a file's flush begins as the file is written and the commit waits for
 * them all, each file flushed once), then its index file (a `writeNew` that flushes before the file is at its path), then
 * the mark; and only then are the earlier copies removed. A power cut leaves every commit that reported done, and the
 * one it cut whole or not there.
 *
 * What is refused: on files that write an index whole or not at all (`writeNew`), an index file that does not open, a
 * delta missing between the whole index and the end, and an index that ends before the mark of its last commit, all
 * `changed outside the runtime`. What is not: a pod with no mark, which is what a pod written by another implementation
 * is (the known-answer pods hold none), and so deleting the mark, alone or with the last deltas and the files they
 * name, which leaves an older whole commit chain that opens; and putting back a copy of the pod saved earlier. On files with no
 * `writeNew`, which write in place, a last file cut short is a write that stopped, and is left out, with no mark kept.
 */
export class SealedIndex {
  readonly #files: Files;
  #key: PodKey;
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
  /** The file at `#counter` as last read or written; none before the first write of a pod just upgraded. */
  #stored: Uint8Array | undefined;
  #sorted: string[] | undefined;
  #writing: Promise<unknown> = Promise.resolve();
  /** Whether a write of this opening has removed every stored file the index did not name. */
  #swept = false;
  /** The plaintext files the pod holds, but its header: found when it was opened, and each written since. */
  readonly #plaintext: Set<string>;
  /** The plaintext files written since the last flush to storage: the commit that follows flushes them, with the sealed ones. */
  readonly #loose = new Set<string>();
  /** How many `together` calls are running: while any is, a write is staged and its commit is made when the last ends. */
  #holds = 0;
  /**
   * The flushes begun for the commit being gathered, as each batch of its sealed files was written, so that they run
   * while the run goes on with its other work: the names flushed, the flushes, and the first that failed.
   */
  #flight: {
    readonly names: Set<string>;
    readonly flushes: Promise<void>[];
    failure?: { readonly error: unknown };
  } = { names: new Set(), flushes: [] };
  /** The pack last read, whole, where the files can read no part of one. */
  #pack:
    | { readonly name: string; readonly bytes: Promise<Uint8Array | undefined> }
    | undefined;
  /** The commit being gathered: what its writes put in the index, what each replaced, and what each path was before. */
  readonly #staged = new Map<string, Named>();
  readonly #before = new Map<string, Named | undefined>();
  #replaced: string[] = [];
  /** Whether the commit being gathered has looked at the header and the stored index, and what the listing then held under `sealed/`. */
  #looked: { readonly sealed: readonly string[] } | undefined;

  private constructor(
    files: Files,
    key: PodKey,
    chain: Chain,
    listing: readonly string[],
  ) {
    this.#files = files;
    this.#key = key;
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

  /** The 1.3 key the index was opened under. */
  get key(): PodKey {
    return this.#key;
  }

  /**
   * The pod's sealed index, the pod upgraded to 1.3 first when its header is an earlier version. Throws `Unopened`,
   * `changed outside the runtime`, for an index that does not open, a file it names that is missing, a 1.3 header with
   * no index, or an earlier header beside an index. Waits while another opening upgrades the pod, and opens again from
   * the start when another opening writes the pod while it opens. An index file another opening removed always shows at
   * the next look, as a later index: one that cannot be read is looked at once more, and the pod refused when nothing
   * changed. A claim lost to another opening does not, when that one failed and took its claim away between two looks: on
   * files that can say what is at a path (`checkPath`), and say that nothing but a file is, it was there, so the claim is
   * tried again, and this opening meets for itself whatever the other failed on; on others the pod is refused at the
   * second look that finds nothing.
   */
  static async open(
    files: Files,
    key: PodKey,
    options: SealedIndexOptions = {},
  ): Promise<SealedIndex> {
    const now = options.now ?? Date.now;
    const holds = options.claimHolds ?? 30_000;
    const lookEvery = options.lookEvery ?? 100;
    const upgraded = upgradedHeader(key.header);
    let early = options.listing;
    let stopped: { latest?: number; claim?: Uint8Array } | undefined;
    /** Before the pod is looked at again: throws the refusal when the look before stopped at the same index or claim. */
    const lookAgain = (at: NonNullable<typeof stopped>, refusal: Refusal) => {
      if (
        stopped !== undefined &&
        stopped.latest === at.latest &&
        sameBytes(stopped.claim, at.claim)
      )
        throw refusal;
      stopped = at;
    };
    for (;;) {
      const header = await files.read(HEADER);
      let current = key;
      if (header === undefined || !same(header, key.header)) {
        if (header === undefined || !same(header, upgraded))
          throw new Refusal(
            "the pod's header changed since it was opened; open it again",
          );
        current = { ...key, version: "1.3", header: upgraded };
      }
      const begun = await early?.catch(() => undefined);
      early = undefined;
      const [listing, claim] = await Promise.all([
        begun ?? files.list(""),
        files.read(UPGRADE_CLAIM),
      ]);
      const counters = countersIn(listing);
      if (counters.length === 0 && begun !== undefined) continue;
      if (counters.length > 0) {
        if (!keyedLayout(current.version))
          throw changed(
            `its header says version ${current.version} beside a 1.3 sealed index`,
          );
        const index = await SealedIndex.#opened(
          files,
          current,
          counters,
          listing,
        );
        if (index === undefined) {
          lookAgain(
            { latest: counters[0] },
            indexUnread("Nothing was changed. "),
          );
          continue;
        }
        if (claim !== undefined) await index.#upgradeEnded(listing);
        return index;
      }
      if (claim !== undefined) {
        const claimed = await claimOf(current, claim);
        if (claimed === undefined)
          throw changed("its upgrade's claim does not open under its key");
        if (now() - claimed.at < holds) {
          stopped = undefined;
          await sleep(lookEvery);
          continue;
        }
        const taken = await SealedIndex.#upgrade(
          files,
          { ...current, version: claimed.from },
          options,
          { bytes: claim, count: claimed.count },
        );
        if (taken !== undefined) return taken;
        lookAgain({ claim }, notClaimed());
        continue;
      }
      if (keyedLayout(current.version))
        throw changed("its sealed index is missing");
      const upgrading = await SealedIndex.#upgrade(files, current, options);
      if (upgrading !== undefined) return upgrading;
      if (files.checkPath === undefined) lookAgain({}, notClaimed());
      else await files.checkPath(UPGRADE_CLAIM);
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
  ): Promise<SealedIndex | undefined> {
    const chain = await chainOf(files, key, counters);
    if (chain === undefined) return undefined;
    const mark = writtenWhole(files) ? await markOf(files, key) : undefined;
    if (mark !== undefined && mark > chain.counter) {
      if (countersIn(await files.list(SEALED_INDEX))[0] !== chain.counter)
        return undefined;
      throw changed("its sealed index ends before its last commit");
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
      throw changed(`${path} is missing`);
    }
    return new SealedIndex(files, key, chain, listing);
  }

  /**
   * Ends an upgrade that stopped after writing its index: removes each file the earlier version stored at a path the
   * index names, then the claim. A failure leaves both for the next opening.
   */
  async #upgradeEnded(listing: readonly string[]): Promise<void> {
    const earlier: string[] = [];
    for (const path of listing.filter(isEarlierFile))
      if (this.#entries.has(path)) {
        const bytes = await this.#files.read(path);
        if (
          bytes !== undefined &&
          (await sealedEarlier(this.#key, bytes, path))
        )
          earlier.push(path);
      }
    await Promise.resolve(this.#files.remove?.(earlier))
      .then(() => this.#files.remove?.([UPGRADE_CLAIM]))
      .catch(() => undefined);
  }

  /**
   * The pod, held as an earlier version, upgraded in place to 1.3. Claimed, or a claim held too long taken over by
   * replacing its bytes, so that a claim is there until the upgrade ends; every earlier file looked at before the 1.3
   * header is written, and how many open stated in the claim; then each sealed again under its keyed name, the index
   * written, and the earlier files removed, the claim last. None when another opening claimed or finished it first.
   * Refused while the pod is still whole as the earlier version, its claim removed or never made, for a file that does
   * not open at a path the layout uses, for something that is no file where the claim or the index goes, and for files
   * that cannot do the writes the 1.3 layout needs or a file at `sealed` (`layoutProved`, run before the claim); and,
   * once its header says 1.3, for fewer files than the claim states, and for an index that can be neither written nor
   * found.
   */
  static async #upgrade(
    files: Files,
    earlier: PodKey,
    options: SealedIndexOptions,
    stale?: { readonly bytes: Uint8Array; readonly count: number | undefined },
  ): Promise<SealedIndex | undefined> {
    const now = options.now ?? Date.now;
    const laidOut = options.laidOut ?? (() => true);
    const header = upgradedHeader(earlier.header);
    const stated = (await files.read(HEADER)) ?? new Uint8Array();
    const resumed = same(stated, header);
    if (!resumed && !same(stated, earlier.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
    let count = stale?.count;
    /** The claim as last made here, which tells it from one of an opening that took it over since. */
    let mine: Uint8Array | undefined;
    if (resumed && count === undefined)
      throw changed("its sealed index is missing");
    if (!resumed) await layoutProved(files);
    await files.checkPath?.(indexAt(1));
    const claim = async () =>
      (mine = await seal(
        earlier.key,
        encoded(claimText(earlier.version, now(), count)),
        boundTo("pod", earlier.version, UPGRADE_CLAIM),
      ));
    const won =
      stale === undefined
        ? await created(files, UPGRADE_CLAIM, await claim(), true)
        : await replaced(
            files,
            UPGRADE_CLAIM,
            await claim(),
            stale.bytes,
            true,
          );
    if (!won) return undefined;
    /** Writes the file to storage, where the files can: the claim before the header, and the header before what follows, since a 1.3 header with no claim and no index is a pod nothing resumes. */
    const stored = (path: string, bytes: Uint8Array) =>
      files.writeFlushed === undefined
        ? files.write(path, bytes)
        : files.writeFlushed(path, bytes);
    let renewed: Promise<unknown> = Promise.resolve();
    const renewing = setInterval(() => {
      renewed = renewed
        .then(async () => stored(UPGRADE_CLAIM, await claim()))
        .catch(() => undefined);
    }, options.renewEvery ?? 5000);
    (renewing as { unref?: () => void }).unref?.();
    const renewalsStopped = async () => {
      clearInterval(renewing);
      await renewed;
    };
    const indexed = async () =>
      countersIn(await files.list(SEALED_INDEX)).length > 0;
    const openedEarlier = async (path: string) => {
      const bytes = await files.read(path);
      return bytes === undefined
        ? undefined
        : opened(earlier.key, bytes, boundTo("pod", earlier.version, path));
    };
    const written: string[] = [];
    const unseen = () => false;
    /** Whether the index that is there names a file sealed here, as one that landed though its write said it did not; so too where it cannot be read. */
    const named = (key: PodKey) =>
      files
        .list(SEALED_INDEX)
        .then((paths) => chainOf(files, key, countersIn(paths)))
        .then(
          (chain) =>
            chain === undefined ||
            [...chain.entries.values()].some(({ name }) =>
              written.includes(name),
            ),
          () => true,
        );
    try {
      const listing = await files.list("");
      if (countersIn(listing).length > 0) return undefined;
      const paths = listing.filter(isEarlierFile);
      const carried: string[] = [];
      let gone = false;
      for (let at = 0; at < paths.length; at += UPGRADE_BATCH) {
        const looked = await Promise.all(
          paths.slice(at, at + UPGRADE_BATCH).map(async (path) => {
            const bytes = await files.read(path);
            const opens =
              bytes === undefined
                ? undefined
                : (await opened(
                    earlier.key,
                    bytes,
                    boundTo("pod", earlier.version, path),
                  )) !== undefined;
            return [path, opens] as const;
          }),
        );
        for (const [path, opens] of looked)
          if (opens === undefined) gone = true;
          else if (opens) carried.push(path);
          else if (laidOut(path)) {
            if (await indexed()) return undefined;
            throw changed(`${path} does not open under its key`);
          }
      }
      if (gone && (await indexed())) return undefined;
      if (resumed && carried.length < (count ?? 0)) {
        if (await indexed()) return undefined;
        throw changed("its sealed index is missing");
      }
      if (!resumed) {
        count = carried.length;
        const counted = renewed.then(async () =>
          stored(UPGRADE_CLAIM, await claim()),
        );
        renewed = counted.catch(() => undefined);
        await counted;
        // Only over the header it read: another opening may have taken over a claim held too long, finished the upgrade,
        // and had its unlock methods changed since, and the header written again would bring back those it was made with.
        if (!(await replaced(files, HEADER, header, earlier.header, true)))
          return undefined;
      }
      const key: PodKey = { ...earlier, version: "1.3", header };
      const index = new SealedIndex(
        files,
        key,
        {
          entries: new Map(),
          counter: 0,
          base: 0,
          baseBytes: 0,
          deltas: 0,
          deltaBytes: 0,
          torn: false,
          stored: undefined,
        },
        listing,
      );
      const entries = new Map<string, Named>();
      for (let at = 0; at < carried.length; at += UPGRADE_BATCH) {
        const read = await Promise.all(
          carried
            .slice(at, at + UPGRADE_BATCH)
            .map(async (path) => [path, await openedEarlier(path)] as const),
        );
        const lost = read.find(([, plain]) => plain === undefined);
        if (lost !== undefined) {
          if (await indexed()) return undefined;
          throw changed(`${lost[0]} is missing`);
        }
        const sealed = await index.#sealed(
          read.flatMap(([path, plain]) =>
            plain === undefined ? [] : [[path, plain] as const],
          ),
        );
        await writeAll(
          files,
          sealed.map(([, name, bytes]) => [name, bytes] as const),
        );
        for (const [path, name, bytes] of sealed) {
          entries.set(path, { name, tag: tagOf(bytes) });
          written.push(name);
        }
      }
      index.#entries = entries;
      await files.flush?.(written);
      const { outcome: committed } = await index.#commit(true);
      if (committed === "taken" && !(await named(key)))
        await files.remove?.(written).catch(() => undefined);
      written.length = 0;
      if (committed !== "written") {
        if (await indexed()) return undefined;
        throw new UnreadablePath(
          `the pod's upgrade to 1.3 did not finish: its sealed index could not be written at ${indexAt(1)}, and none is there. No record was lost: the pod's header already says 1.3, and opening the pod again carries on. If it happens again, check what is at that path.`,
        );
      }
      await renewalsStopped();
      await Promise.resolve(files.remove?.(carried))
        .then(() => files.remove?.([UPGRADE_CLAIM]))
        .catch(() => undefined);
      return index;
    } catch (error) {
      await renewalsStopped();
      // A step that failed may have landed all the same, so what is taken back is only what the pod is seen to do without:
      // the files sealed again while no index is there to name them, and this opening's own claim while the header is the
      // earlier one. What can't be read is not seen.
      if (await indexed().then((is) => !is, unseen))
        await files.remove?.(written).catch(() => undefined);
      if (
        !resumed &&
        (await files
          .read(HEADER)
          .then((held) => sameBytes(held, earlier.header), unseen)) &&
        (await files
          .read(UPGRADE_CLAIM)
          .then((held) => sameBytes(held, mine), unseen))
      )
        await files.remove?.([UPGRADE_CLAIM]).catch(() => undefined);
      throw error;
    } finally {
      await renewalsStopped();
    }
  }

  /** Each file sealed under the 1.3 key and named by its keyed name: path, keyed name, sealed bytes. */
  async #sealed(
    files: readonly (readonly [string, Uint8Array])[],
  ): Promise<(readonly [string, string, Uint8Array])[]> {
    return Promise.all(
      files.map(async ([path, bytes]) => {
        const sealed = await seal(
          this.#key.key,
          bytes,
          boundTo("pod", "1.3", path),
        );
        return [
          path,
          await keyedName(this.#key.names, path, tagOf(sealed)),
          sealed,
        ] as const;
      }),
    );
  }

  /**
   * Writes the index file at the counter, only where none is: `taken` when one is, another opening's; `unsure` when by
   * the time it is written a later one is there, which another opening may have written from it. With it, the counters
   * stored once it is written.
   */
  async #put(counter: number, bytes: Uint8Array): Promise<Put> {
    if (
      !(await timedAside("files.commit.index", () =>
        created(this.#files, indexAt(counter), bytes, true),
      ))
    )
      return { outcome: "taken", counters: [] };
    const counters = countersIn(await this.#files.list(SEALED_INDEX));
    return {
      outcome: counters[0] === counter ? "written" : "unsure",
      counters,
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
        ? indexBytes(counter, this.#entries)
        : deltaBytes(counter, this.#staged),
      INDEX_BOUND,
    );
    const put = await this.#put(counter, bytes);
    if (put.outcome === "written") {
      this.#counter = counter;
      this.#stored = bytes;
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
    this.#replaced = [];
    this.#looked = undefined;
    this.#flight = { names: new Set(), flushes: [] };
  }

  /** Holds each file as it was before what was staged, and drops what was staged. */
  #unstaged(): void {
    for (const [path, was] of this.#before)
      if (was === undefined) this.#entries.delete(path);
      else this.#entries.set(path, was);
    this.#sorted = undefined;
    this.#forgotten();
  }

  /**
   * Whether the latest stored index names, by its tag, every file of a commit whose own index a later one overtook;
   * if it does, it is held as the pod's index, which holds the commit. A file is this commit's by its sealing's tag, so
   * another writer's later rewrite of a path, though identical, is not.
   */
  async #survived(): Promise<boolean> {
    let chain: Chain | undefined;
    try {
      chain = await chainOf(
        this.#files,
        this.#key,
        countersIn(await this.#files.list(SEALED_INDEX)),
      );
    } catch (error) {
      if (error instanceof Unopened) return false;
      throw error;
    }
    if (chain === undefined) return false;
    for (const [path, { tag }] of this.#staged) {
      const held = chain.entries.get(path);
      if (held === undefined || !same(held.tag, tag)) return false;
    }
    this.#adopt(chain);
    return true;
  }

  /**
   * What a commit leaves with no file of the pod in it: the earlier copies it replaced, a pack only once every file in it
   * was written again, and each file of the listing under `sealed/`, the index's own and the mark aside.
   */
  async #unnamed(
    replaced: readonly string[],
    listing: readonly string[],
  ): Promise<string[]> {
    if (replaced.length === 0 && listing.length === 0) return [];
    const named = new Set<string>();
    for (const { name } of this.#entries.values()) named.add(name);
    const mark = await markName(this.#key);
    const swept = listing.filter(
      (path) =>
        under(SEALED, path) && !under(SEALED_INDEX, path) && path !== mark,
    );
    return [...new Set([...replaced, ...swept])].filter(
      (path) => !named.has(path),
    );
  }

  /**
   * Why a named file did not read: the header or the stored index changed since the pod was opened, which another
   * opening's write explains, or else the pod was changed outside the runtime.
   */
  async #notRead(what: string): Promise<never> {
    const header = await this.#files.read(HEADER);
    if (header === undefined || !same(header, this.#key.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
    await this.#storedUnchanged();
    throw changed(what);
  }

  /**
   * Once the latest stored index file is the one held; refused when it is not, a later one being another opening's write
   * and any other a change from outside.
   */
  async #storedUnchanged(lookedBefore = false): Promise<void> {
    const [latest] = countersIn(await this.#files.list(SEALED_INDEX));
    if (latest !== undefined && latest > this.#counter)
      throw new Refusal(AGAIN);
    if (latest === undefined) throw changed("its sealed index is missing");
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

  /** The stored bytes where the index names a file to be: a part of a pack read alone where the files can. */
  async #sealing({ name, part }: Named): Promise<Uint8Array | undefined> {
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
    if (bytes === undefined) return this.#notRead(`${path} is missing`);
    if (
      bytes.length < NONCE + TAG ||
      (named.part !== undefined && bytes.length !== named.part.length) ||
      !same(tagOf(bytes), named.tag)
    )
      return this.#notRead(`${path} is not the copy the pod last wrote`);
    const plain = await opened(
      this.#key.key,
      bytes,
      boundTo("pod", "1.3", path),
    );
    return plain ?? this.#notRead(`${path} does not open under its key`);
  }

  /**
   * Seals and writes the files, the plaintext ones as they are, then commits the index naming them, one commit for all;
   * inside `together`, the commit is made when it ends, for what every write in it wrote. A commit then removes the
   * earlier indexes a whole one replaced, the earlier copy of each file written again, and, at an opening's first
   * commit, every file under `sealed/` the index does not name. Refuses when the header or the stored index changed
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
   * what is written is read and listed as written meanwhile, and no other opening sees it before the commit. A stop
   * before the commit leaves the pod as it was, the files written unnamed and removed at the next opening's first
   * commit; a stop after it leaves the whole of what was written.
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

  /**
   * Drops what a run staged, with no commit: the index is as it was and the sealed files the run wrote, which it names
   * no more, are removed unless the index named them already.
   */
  #abandoned(): Promise<void> {
    const dropping = this.#writing.then(async () => {
      await Promise.all(this.#flight.flushes);
      const kept = new Set(
        [...this.#before.values()].flatMap((was) =>
          was === undefined ? [] : [was.name],
        ),
      );
      const written = [...this.#staged.values()]
        .map(({ name }) => name)
        .filter((name) => !kept.has(name));
      this.#unstaged();
      await this.#files.remove?.(written).catch(() => undefined);
    });
    this.#writing = dropping.catch(() => undefined);
    return dropping.catch(() => undefined);
  }

  #ended(): Promise<void> {
    const ending = this.#writing.then(async () => {
      if (this.#looked === undefined) return;
      try {
        const header = await this.#files.read(HEADER);
        if (header === undefined || !same(header, this.#key.header))
          throw new Refusal(
            "the pod's header changed since it was opened; open it again",
          );
      } catch (error) {
        this.#unstaged();
        throw error;
      }
      await this.#flush();
    });
    this.#writing = ending.catch(() => undefined);
    return ending;
  }

  /**
   * Writes the whole index in place of the stored deltas, so that the next opening reads one file; at the end of a
   * session. Nothing changes when there are no deltas, or when another opening wrote since, or the files cannot be
   * written: the pod holds the deltas it has.
   */
  compact(): Promise<void> {
    const compacting = this.#writing.then(async () => {
      if (this.#holds > 0 || (this.#deltas === 0 && !this.#torn)) return;
      try {
        await this.#storedUnchanged();
        const { outcome, counters } = await this.#commit(true);
        if (outcome === "written") {
          await marked(this.#files, this.#key, this.#counter);
          await this.#files.remove?.(
            counters.filter((counter) => counter < this.#base).map(indexAt),
          );
        }
      } catch {
        // The deltas stand.
      }
    });
    this.#writing = compacting;
    return compacting;
  }

  /** Looks at the header, the stored index and where the next one goes, before a commit's first file is written, and at what `sealed/` holds. */
  async #look(): Promise<void> {
    const header = await this.#files.read(HEADER);
    if (header === undefined || !same(header, this.#key.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
    await this.#storedUnchanged();
    await this.#files.checkPath?.(indexAt(this.#counter + 1));
    this.#looked = {
      sealed: this.#swept ? [] : await this.#files.list(SEALED),
    };
  }

  async #write(
    files: readonly (readonly [string, Uint8Array])[],
  ): Promise<void> {
    if (files.length === 0) return;
    try {
      if (this.#looked === undefined) await this.#look();
      const plain = files.filter(([path]) => PLAINTEXT.has(path));
      const sealed = await this.#sealed(
        files.filter(([path]) => !PLAINTEXT.has(path)),
      );
      const flushed = this.#files.writeFlushed;
      await writeEach(this.#files, [
        ...sealed.map(([, name, bytes]) => [name, bytes] as const),
        ...(flushed === undefined ? plain : []),
      ]);
      if (flushed !== undefined) {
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
      this.#flushedAsWritten(sealed.map(([, name]) => name));
      for (const [path, name, bytes] of sealed) {
        const was = this.#entries.get(path);
        if (!this.#before.has(path)) this.#before.set(path, was);
        if (was !== undefined && was.name !== name)
          this.#replaced.push(was.name);
        const named = { name, tag: tagOf(bytes) };
        this.#entries.set(path, named);
        this.#staged.set(path, named);
      }
      for (const [path] of plain) {
        this.#plaintext.add(path);
        if (flushed === undefined) this.#loose.add(path);
      }
      this.#sorted = undefined;
    } catch (error) {
      if (this.#holds === 0) this.#unstaged();
      throw error;
    }
    if (this.#holds === 0) await this.#flush();
  }

  /**
   * Begins the flush of sealed files just written inside a run, which runs on while the run does its other work; the
   * commit that follows waits for it. Outside a run the commit is made at once, and flushes them itself.
   */
  #flushedAsWritten(names: readonly string[]): void {
    const flush = this.#files.flush;
    if (flush === undefined || this.#holds === 0 || names.length === 0) return;
    const flight = this.#flight;
    for (const name of names) flight.names.add(name);
    flight.flushes.push(
      flush.call(this.#files, names).catch((error: unknown) => {
        flight.failure ??= { error };
      }),
    );
  }

  /** Flushes to storage the sealed files a commit names and the plaintext ones written since, before anything that depends on them is made. */
  async #flushLoose(named: readonly string[]): Promise<void> {
    const flight = this.#flight;
    const paths = [
      ...named.filter((name) => !flight.names.has(name)),
      ...this.#loose,
    ];
    this.#loose.clear();
    if (paths.length > 0 && this.#files.flush !== undefined)
      flight.flushes.push(
        this.#files.flush(paths).catch((error: unknown) => {
          flight.failure ??= { error };
        }),
      );
    await Promise.all(flight.flushes);
    if (flight.failure !== undefined) throw flight.failure.error;
  }

  /** Makes the commit of what is staged, a delta or, where it is time, a whole index, and the removals it allows. */
  async #flush(): Promise<void> {
    const looked = this.#looked;
    if (looked === undefined) return;
    if (this.#staged.size === 0) {
      await this.#flushLoose([]);
      this.#forgotten();
      return;
    }
    const whole =
      this.#torn ||
      this.#deltas >= MAX_DELTAS ||
      this.#deltaBytes * 2 >= this.#baseBytes ||
      this.#staged.size * 2 >= this.#entries.size;
    const staged = [...this.#staged.values()].map(({ name }) => name);
    const priors = new Set(
      [...this.#before.values()].flatMap((was) =>
        was === undefined ? [] : [was.name],
      ),
    );
    const orphaned = [
      ...staged,
      ...this.#replaced.filter((name) => !priors.has(name)),
    ];
    const replaced = this.#replaced;
    let committed: Put;
    try {
      await this.#flushLoose(staged);
      committed = await this.#commit(whole);
    } catch (error) {
      // A name that fails to flush after its link throws with the commit landed: the index then held is the pod's as it
      // stored it, not as it was, and the write is still reported failed. A refusal is not that.
      if (
        !(error instanceof Refusal) &&
        (await this.#survived().catch(() => false))
      )
        throw error;
      this.#unstaged();
      throw error;
    }
    if (committed.outcome === "unsure") {
      if (await this.#survived()) return;
      this.#unstaged();
      throw new Refusal(AGAIN);
    }
    if (committed.outcome !== "written") {
      this.#unstaged();
      await this.#files.remove?.(orphaned).catch(() => undefined);
      throw new Refusal(AGAIN);
    }
    this.#forgotten();
    this.#swept = true;
    await marked(this.#files, this.#key, this.#counter);
    await this.#files
      .remove?.([
        ...committed.counters
          .filter((counter) => counter < this.#base)
          .map(indexAt),
        ...(await this.#unnamed(replaced, looked.sealed)),
      ])
      .catch(() => undefined);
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

const UPGRADE_BATCH = 64;

/** A claim's text: the upgrade, when it was claimed, and, once its files are looked at, how many it carries over. */
const claimText = (
  from: HeaderVersion,
  at: number,
  count: number | undefined,
): string =>
  `# cascade-runtime upgrades this pod from ${from} to 1.3; claimed ${at}${count === undefined ? "" : `; ${count} files`}\n`;

/** The upgrade a claim's bytes state, from the version they are sealed as: when it was claimed, from which version, and how many files it carries over. */
async function claimOf(
  key: PodKey,
  bytes: Uint8Array,
): Promise<
  | {
      readonly from: HeaderVersion;
      readonly at: number;
      readonly count: number | undefined;
    }
  | undefined
> {
  for (const from of ["1.2", "1.1"] as const) {
    const plain = await opened(
      key.key,
      bytes,
      boundTo("pod", from, UPGRADE_CLAIM),
    );
    if (plain === undefined) continue;
    const stated =
      /^# cascade-runtime upgrades this pod from (1\.[0-2]) to 1\.3; claimed (\d+)(?:; (\d+) files)?\n$/.exec(
        new TextDecoder().decode(plain),
      );
    if (stated === null) return undefined;
    const version = stated[1] as HeaderVersion;
    if ((version === "1.2") !== (from === "1.2")) return undefined;
    return {
      from: version,
      at: Number(stated[2]),
      count: stated[3] === undefined ? undefined : Number(stated[3]),
    };
  }
  return undefined;
}

export interface EncryptedFilesOptions {
  /** The largest file sealed, in bytes; 256 MiB unless given. */
  readonly maxBytes?: number;
  /** A pod's files, or its answer cache's, which has no plaintext files and no header. */
  readonly kind?: "pod" | "answers";
  /** A 1.3 pod's sealed index (`SealedIndex.open`), which a 1.3 pod's files are read, written and listed through. */
  readonly index?: SealedIndex;
}

/**
 * The files beneath, each sealed on write and opened on read under the pod's key, but a pod's plaintext ones; a pod's
 * header is never listed. A pod's file that does not open is refused, naming its path, and never read as plaintext; an
 * answer cache's reads as absent. A 1.3 pod's files are its index's: stored under keyed names, read only as the copy
 * the index names, listed from it, written with one write of it for each `writeAll`.
 */
export class EncryptedFiles implements Files {
  readonly #files: Files;
  readonly #key: PodKey;
  readonly #maxBytes: number;
  readonly #kind: "pod" | "answers";
  readonly #index: SealedIndex | undefined;
  /** Seals the files, then has the files beneath write them several at once; there only where they can, and with no index. */
  readonly writeMany?: (
    files: Iterable<readonly [string, Uint8Array]>,
  ) => Promise<void>;

  constructor(files: Files, key: PodKey, options: EncryptedFilesOptions = {}) {
    this.#files = files;
    this.#maxBytes = options.maxBytes ?? SEAL_MAX_BYTES;
    this.#kind = options.kind ?? "pod";
    this.#index = this.#kind === "pod" ? options.index : undefined;
    this.#key = this.#index?.key ?? key;
    if (
      this.#kind === "pod" &&
      keyedLayout(this.#key.version) &&
      this.#index === undefined
    )
      throw new Error(
        "a 1.3 pod's files are read through its sealed index: open it with SealedIndex.open",
      );
    if (files.writeMany !== undefined && this.#index === undefined)
      this.writeMany = (written) => this.#writeSealed(written);
    const index = this.#index;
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

  #plain(path: string): boolean {
    return this.#kind === "pod" && PLAINTEXT.has(path);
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
    if (this.#index !== undefined && !this.#plain(path))
      return this.#index.read(path);
    const bytes = await this.#files.read(path);
    if (bytes === undefined || this.#plain(path)) return bytes;
    const plain = await opened(
      this.#key.key,
      bytes,
      boundTo(this.#kind, this.#key.version, path),
    );
    if (plain !== undefined || this.#kind === "answers") return plain;
    await this.#headerUnchanged();
    throw new Refusal(
      `${path} does not open under the pod's key: it was changed, moved from another path or sealed under another key`,
    );
  }

  write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    return this.writeAll([[pathOrIri, bytes]]);
  }

  /** Refuses when a pod's header on disk is not the one the key was opened from; an answer cache has none. */
  async #headerUnchanged(): Promise<void> {
    if (this.#kind !== "pod") return;
    const header = await this.#files.read(HEADER);
    if (header === undefined || !same(header, this.#key.header))
      throw new Refusal(
        "the pod's header changed since it was opened; open it again",
      );
  }

  /** The files' canonical paths, each refused where a pod's own files are, or too large to seal. */
  #given(
    files: Iterable<readonly [string, Uint8Array]>,
  ): (readonly [string, Uint8Array])[] {
    const given: (readonly [string, Uint8Array])[] = [];
    for (const [pathOrIri, bytes] of files) {
      const path = this.#path(pathOrIri);
      const lower = path.toLowerCase();
      if (this.#kind === "pod" && lower === HEADER.toLowerCase())
        throw new Refusal(
          `${HEADER} is written only when the pod's encryption is made`,
        );
      if (
        this.#kind === "pod" &&
        (lower === UPGRADE_CLAIM || lower === SEALED || under(SEALED, lower))
      )
        throw new Refusal(
          `${path} is where a pod's own sealed files and claims are stored: no file of the pod is written there`,
        );
      if (!this.#plain(path) && bytes.length > this.#maxBytes)
        throw new Refusal(
          `${path} is too large to seal as one file: ${bytes.length} bytes, over ${this.#maxBytes}`,
        );
      given.push([path, bytes]);
    }
    return given;
  }

  #sealed(path: string, bytes: Uint8Array): Promise<Uint8Array> | Uint8Array {
    return this.#plain(path)
      ? bytes
      : seal(
          this.#key.key,
          bytes,
          boundTo(this.#kind, this.#key.version, path),
        );
  }

  /** Seals every file, then writes them in one `writeAll` beneath, once the header is the one the key was opened from. */
  async writeAll(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    const given = this.#given(files);
    if (this.#index !== undefined) return this.#index.write(given);
    if (this.#kind === "pod") await this.#headerUnchanged();
    const sealed: (readonly [string, Uint8Array])[] = [];
    for (const [path, bytes] of given)
      sealed.push([path, await this.#sealed(path, bytes)]);
    await writeAll(this.#files, sealed);
  }

  /** As `writeAll`, but the files are sealed, and then written beneath, several at once. */
  async #writeSealed(
    files: Iterable<readonly [string, Uint8Array]>,
  ): Promise<void> {
    const given = this.#given(files);
    if (this.#kind === "pod") await this.#headerUnchanged();
    const sealed: (readonly [string, Uint8Array])[] = [];
    for (let from = 0; from < given.length; from += SEALING_AT_ONCE)
      sealed.push(
        ...(await Promise.all(
          given
            .slice(from, from + SEALING_AT_ONCE)
            .map(
              async ([path, bytes]) =>
                [path, await this.#sealed(path, bytes)] as const,
            ),
        )),
      );
    await writeEach(this.#files, sealed);
  }

  /** Every path beneath, but a pod's header: above the sealing, a pod holds only its own files. */
  async list(folder: string): Promise<string[]> {
    if (this.#index !== undefined)
      return this.#index.list(relative(this, folder));
    const paths = await this.#files.list(folder);
    return this.#kind === "pod"
      ? paths.filter((path) => path !== HEADER)
      : paths;
  }
}
