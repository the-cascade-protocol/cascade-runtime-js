import { createSHA256, type IHasher } from "hash-wasm";
import { canonize } from "rdf-canonize";
import { blank, iri, type NamedNode, type Term, type Triple } from "./rdf.js";
import { timedAside } from "./probe.js";
import { Refusal } from "./refusal.js";

const NI = "ni:///sha-256;";
const UUID = "urn:uuid:";
const RECORD_NAMESPACE = "90c60849-c5ef-4ca6-bfb8-8662bd07d2b5";

export const THIS_VERSION = "urn:cascade:this-version";
export const THIS_REVISION = "urn:cascade:this-revision";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await timedAside("files.hash.sha256", () =>
      globalThis.crypto.subtle.digest(
        "SHA-256",
        bytes as Uint8Array<ArrayBuffer>,
      ),
    ),
  );
}

/** A document's name from its bytes (runtime/rules.md, N5). */
export async function documentName(bytes: Uint8Array): Promise<string> {
  return NI + base64url(await sha256(bytes));
}

const QUERY_TOKEN =
  // eslint-disable-next-line no-control-regex
  /("""|''')(?:\\.|(?!\1).)*(?:\1|$)|(["'])(?:\\.|(?!\2).)*(?:\2|$)|<[^\x00-\x20<>"{}|^`\\]*>|\\.|((?:[ \t\r\n]|#[^\r\n]*)+)|./gs;

/** A query's text with each run of white space and comments one space and none at either end; strings, IRIs and a
 * backslash with the character after it copied as they are (N5). */
export function cleanedQuery(text: string): string {
  const tokens = [...text.matchAll(QUERY_TOKEN)];
  if (tokens.length > 0 && tokens[tokens.length - 1]![3] !== undefined) {
    tokens.pop();
  }
  if (tokens.length > 0 && tokens[0]![3] !== undefined) tokens.shift();
  return tokens
    .map((token) => (token[3] === undefined ? token[0] : " "))
    .join("");
}

/** A rule list row's cascade:queryHash: the name of its query's cleaned text (N5). */
export function queryFingerprint(bytes: Uint8Array): Promise<string> {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  return documentName(new TextEncoder().encode(cleanedQuery(text)));
}

/** A C-CDA entry's key or members fingerprint, as the C-CDA adapter computes it: no order or repeat of the strings enters it. */
export async function fingerprint(strings: Iterable<string>): Promise<string> {
  let sum = 0n;
  for (const text of new Set(strings)) {
    const digest = await sha256(new TextEncoder().encode(text));
    const hex = [...digest.slice(0, 6)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    sum += BigInt(`0x${hex}`);
  }
  return sum.toString();
}

/** The triples' canonical N-Quads by RDFC-1.0: two sets of triples have the same exactly when they are one graph. */
export async function canonical(triples: Iterable<Triple>): Promise<string> {
  const quads = [...triples].map(([subject, predicate, object]) => ({
    subject,
    predicate,
    object:
      object.termType === "Literal" && object.language !== ""
        ? { ...object, language: object.language.toLowerCase() }
        : object,
    graph: { termType: "DefaultGraph", value: "" },
  }));
  const lines = new Set(
    (await canonize(quads, { algorithm: "RDFC-1.0" }))
      .split("\n")
      .filter((line) => line !== ""),
  );
  return lines.size === 0 ? "" : `${[...lines].sort(byCodePoint).join("\n")}\n`;
}

/**
 * A version's name from its triples about `urn:cascade:this-version`, or a revision's from its triples about
 * `urn:cascade:this-revision` (runtime/rules.md, N3 and N4).
 */
export async function contentName(triples: Iterable<Triple>): Promise<string> {
  const content = [...triples];
  if (content.some((triple) => triple.some((t) => t.termType === "BlankNode")))
    throw new Error("content to be named holds a blank node");
  return documentName(new TextEncoder().encode(await canonical(content)));
}

const DATE_TIME =
  /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/;

/**
 * An `xsd:dateTime`'s lexical form moved to UTC, written `YYYY-MM-DDThh:mm:ssZ` with any fraction of a second kept
 * less its trailing zeros (runtime/rules.md, N2).
 */
export function inUtc(dateTime: string): string {
  const parts = DATE_TIME.exec(dateTime);
  if (parts === null) throw new Error(`${dateTime} is not an xsd:dateTime`);
  const zone = parts[8];
  if (zone === undefined) throw new Error(`${dateTime} has no time zone`);
  const fraction = (parts[7] ?? "").replace(/0+$/, "");
  const [year, month, day, hour, minute, second] = parts
    .slice(1, 7)
    .map(Number) as [number, number, number, number, number, number];
  const endOfDay = hour === 24 && minute === 0 && second === 0;
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(endOfDay ? 0 : hour, minute, second);
  if (
    (endOfDay && fraction !== "") ||
    local.getUTCFullYear() !== year ||
    local.getUTCMonth() !== month - 1 ||
    local.getUTCDate() !== day ||
    local.getUTCHours() !== (endOfDay ? 0 : hour) ||
    local.getUTCMinutes() !== minute ||
    local.getUTCSeconds() !== second
  ) {
    throw new Error(`${dateTime} is not an xsd:dateTime`);
  }
  const offset =
    zone === "Z"
      ? 0
      : (zone.startsWith("-") ? -1 : 1) *
        (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  const moment = new Date(
    local.getTime() + (endOfDay ? 86_400_000 : 0) - offset * 60_000,
  );
  const utcYear = moment.getUTCFullYear();
  if (utcYear < 1 || utcYear > 9999)
    throw new Error(
      `${dateTime} falls outside the years a name can be given in`,
    );
  return `${moment.toISOString().slice(0, 19)}${fraction === "" ? "" : `.${fraction}`}Z`;
}

/** Whether the first `xsd:dateTime` is an instant before the second. */
export function earlierInUtc(first: string, second: string): boolean {
  const [[firstWhole, firstFraction], [secondWhole, secondFraction]] = [
    first,
    second,
  ].map((dateTime) => {
    const [whole = "", fraction = ""] = inUtc(dateTime).slice(0, -1).split(".");
    return [whole, fraction];
  }) as [[string, string], [string, string]];
  if (firstWhole !== secondWhole) return firstWhole < secondWhole;
  const width = Math.max(firstFraction.length, secondFraction.length);
  return firstFraction.padEnd(width, "0") < secondFraction.padEnd(width, "0");
}

/** The name a file holding the named thing takes, before its folder and suffix (runtime/rules.md, N9). */
export function fileStem(name: string): string {
  if (name.startsWith(UUID)) return name.slice(UUID.length);
  if (name.startsWith(NI)) {
    const encoded = name.slice(NI.length).replace(/-/g, "+").replace(/_/g, "/");
    return [...atob(encoded)]
      .map((char) => char.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("");
  }
  throw new Error(`${name} names no file`);
}

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

/** The IRI of each naming rule, by the rule term's local name less `NamingRule`. */
const NAMING_RULES = Object.freeze({
  RecordFromServer: `${CASCADE}RecordFromServerNamingRule`,
  RecordFromDocument: `${CASCADE}RecordFromDocumentNamingRule`,
  RecordFromCcda: `${CASCADE}RecordFromCcdaNamingRule`,
  RecordFromCcdaWithoutId: `${CASCADE}RecordFromCcdaWithoutIdNamingRule`,
  ContainedRecord: `${CASCADE}ContainedRecordNamingRule`,
  EnteredRecord: `${CASCADE}EnteredRecordNamingRule`,
  Version: `${CASCADE}VersionNamingRule`,
  Revision: `${CASCADE}RevisionNamingRule`,
  Document: `${CASCADE}DocumentNamingRule`,
  Finding: `${CASCADE}FindingNamingRule`,
  TableRow: `${CASCADE}TableRowNamingRule`,
  TableVersion: `${CASCADE}TableVersionNamingRule`,
  Snapshot: `${CASCADE}SnapshotNamingRule`,
  Server: `${CASCADE}ServerNamingRule`,
  Organization: `${CASCADE}OrganizationNamingRule`,
  Practitioner: `${CASCADE}PractitionerNamingRule`,
  MatcherJudgment: `${CASCADE}MatcherJudgmentNamingRule`,
  MatcherJudgmentAssertion: `${CASCADE}MatcherJudgmentAssertionNamingRule`,
  ReleaseRetraction: `${CASCADE}ReleaseRetractionNamingRule`,
  WriteAuditRecord: `${CASCADE}WriteAuditRecordNamingRule`,
});

/** Orders strings by their Unicode code points, where `<` orders UTF-16 code units. */
export function byCodePoint(first: string, second: string): number {
  const a = [...first];
  const b = [...second];
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference =
      (a[index]?.codePointAt(0) ?? 0) - (b[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** A set of names as name inputs: its count, then its distinct items in code point order. */
function counted(names: Iterable<string>): string[] {
  const distinct = [...new Set(names)].sort(byCodePoint);
  return [String(distinct.length), ...distinct];
}

function escaped(input: string): string {
  return input.replace(/%/g, "%25").replace(/\|/g, "%7C");
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A UUIDv8 name (RFC 9562 §5.8): the first 128 bits of the SHA-256 of the namespace, the rule's IRI and the inputs,
 * each escaped and joined by `|`, with the version and variant bits set.
 */
async function derivedName(
  rule: string,
  inputs: readonly string[],
): Promise<string> {
  const digest = await sha256(
    new TextEncoder().encode(
      [RECORD_NAMESPACE, rule, ...inputs].map(escaped).join("|"),
    ),
  );
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x80;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const text = hex(digest.slice(0, 16));
  return `${UUID}${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** RFC 3986 §6.2.2.1 and §6.2.2.2: an unreserved character's triplet decoded, every other's hex in upper case. */
function percentNormalised(text: string): string {
  return text.replace(/%([0-9A-Fa-f]{2})/g, (_, digits: string) => {
    const character = String.fromCharCode(parseInt(digits, 16));
    return UNRESERVED.test(character) ? character : `%${digits.toUpperCase()}`;
  });
}

/** RFC 3986 §5.2.4. */
function withoutDotSegments(path: string): string {
  let input = path;
  let output = "";
  while (input !== "") {
    if (input.startsWith("../")) input = input.slice(3);
    else if (input.startsWith("./") || input.startsWith("/./"))
      input = input.slice(2);
    else if (input === "/.") input = "/";
    else if (input.startsWith("/../") || input === "/..") {
      input = `/${input.slice(input === "/.." ? 3 : 4)}`;
      output = output.slice(0, Math.max(output.lastIndexOf("/"), 0));
    } else if (input === "." || input === "..") input = "";
    else {
      const end = input.indexOf("/", 1);
      const segment = end === -1 ? input : input.slice(0, end);
      output += segment;
      input = input.slice(segment.length);
    }
  }
  return output;
}

const DEFAULT_PORTS: Readonly<Record<string, string>> = {
  http: "80",
  https: "443",
};

const URL_PARTS =
  /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/;

const REG_NAME = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=]|%[0-9A-Fa-f]{2})+$/;
const H16 = /^[0-9A-Fa-f]{1,4}$/;
const DEC_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;
const IPV_FUTURE = /^v[0-9a-f]+\.[A-Za-z0-9\-._~!$&'()*+,;=:]+$/i;

function ipv4(text: string): boolean {
  const octets = text.split(".");
  return (
    octets.length === 4 &&
    octets.every((octet) => DEC_OCTET.test(octet) && Number(octet) <= 255)
  );
}

/** RFC 3986 §3.2.2's IPv6address. */
function ipv6(text: string): boolean {
  const halves = text.split("::");
  if (halves.length > 2) return false;
  let groups = 0;
  for (const [index, half] of halves.entries()) {
    if (half === "") continue;
    const pieces = half.split(":");
    for (const [at, piece] of pieces.entries()) {
      if (H16.test(piece)) groups += 1;
      else if (
        index === halves.length - 1 &&
        at === pieces.length - 1 &&
        ipv4(piece)
      )
        groups += 2;
      else return false;
    }
  }
  return halves.length === 2 ? groups <= 7 : groups === 8;
}

/** A bracketed host: an IPv6 address or an IPvFuture, lower-cased and otherwise as written. */
function ipLiteral(bracketed: string): string {
  const inner = bracketed.slice(1, -1);
  if (!ipv6(inner) && !IPV_FUTURE.test(inner))
    throw new Refusal(
      "a base URL's bracketed host is an IPv6 address or an IPvFuture, with no zone id",
    );
  return bracketed.toLowerCase();
}

/** An ASCII reg-name, normalised as RFC 3986 §6.2.2.1 says: unreserved triplets decoded, hex digits in upper case. */
function regName(host: string): string {
  if (!REG_NAME.test(host))
    throw new Refusal(
      "a base URL's host is an ASCII reg-name of unreserved characters, sub-delims and percent-encodings",
    );
  return percentNormalised(host.toLowerCase())
    .toLowerCase()
    .replace(/%[0-9a-f]{2}/g, (triplet) => triplet.toUpperCase());
}

/**
 * The base URL a client used, as the server and record rules take it: RFC 3986 §6.2.2 and §6.2.3 (case,
 * percent-encoding, dot segments, a default or empty port, a port's leading zeros), then every trailing `/` of the
 * path removed. Refused, with a reason that never holds the URL: userinfo (a credential must never be a name input),
 * no scheme or host, a control character or a space, a query or fragment even if empty, a host that is not an ASCII
 * reg-name or a bracketed IPv6 address or IPvFuture, and a port that is not ASCII digits or exceeds 65535.
 */
export function normalisedBaseUrl(url: string): string {
  if ([...url].some((c) => (c.codePointAt(0) ?? 0) <= 0x20 || c === "\x7f"))
    throw new Refusal(
      "a base URL holding a control character or a space names nothing",
    );
  if (/[?#]/.test(url))
    throw new Refusal(
      "a base URL carrying a query or a fragment names nothing: a credential is never a name input",
    );
  const parts = URL_PARTS.exec(url);
  if (parts === null)
    throw new Refusal("a base URL is an absolute URL with an authority");
  const [, scheme = "", authority = "", path = ""] = parts;
  if (authority === "" || authority.startsWith(":"))
    throw new Refusal("a base URL has no host");
  if (authority.includes("@"))
    throw new Refusal(
      `a base URL carrying userinfo names nothing: a credential is never a name input`,
    );
  const lowerScheme = scheme.toLowerCase();
  const bracketed = authority.startsWith("[");
  const close = authority.indexOf("]");
  if (bracketed ? close === -1 : close !== -1)
    throw new Refusal("a base URL's host has unbalanced brackets");
  const colon = authority.indexOf(":", bracketed ? close : 0);
  const written = bracketed
    ? authority.slice(0, close + 1)
    : colon === -1
      ? authority
      : authority.slice(0, colon);
  const tail = authority.slice(written.length);
  if (tail !== "" && !tail.startsWith(":"))
    throw new Refusal("a base URL's bracketed host is followed by a port only");
  const port = tail.slice(1);
  if (!/^[0-9]*$/.test(port))
    throw new Refusal("a base URL's port is ASCII digits");
  const number = port === "" ? "" : port.replace(/^0+(?=.)/, "");
  if (number.length > 5 || Number(number) > 65535)
    throw new Refusal("a base URL's port is at most 65535");
  const host = bracketed ? ipLiteral(written) : regName(written);
  const keptPort =
    number === "" || number === DEFAULT_PORTS[lowerScheme] ? "" : `:${number}`;
  const kept = withoutDotSegments(percentNormalised(path)).replace(/\/+$/, "");
  return `${lowerScheme}://${host}${keptPort}${kept}`;
}

/** A record read from a server: the base URL the client used, normalised, then the resource's type and id. */
export function recordFromServerName(
  baseUrl: string,
  type: string,
  id: string,
): Promise<string> {
  return derivedName(NAMING_RULES.RecordFromServer, [
    normalisedBaseUrl(baseUrl),
    type,
    id,
  ]);
}

/** A record from a document: the document's name, then its selector's `rdf:value`. */
export function recordFromDocumentName(
  document: string,
  selector: string,
): Promise<string> {
  return derivedName(NAMING_RULES.RecordFromDocument, [document, selector]);
}

/** A CDA `id`: its root, and its extension where it has one. */
export interface CdaId {
  readonly root: string;
  readonly extension?: string;
}

/** A record from a C-CDA entry: the custodian's id, the patient's id, then the entry's id. */
export function recordFromCcdaName(ids: {
  readonly custodian: CdaId;
  readonly patient: CdaId;
  readonly entry: CdaId;
}): Promise<string> {
  return derivedName(
    NAMING_RULES.RecordFromCcda,
    [ids.custodian, ids.patient, ids.entry].flatMap(({ root, extension }) => [
      root,
      extension ?? "",
    ]),
  );
}

/**
 * A record from a C-CDA entry with no id: the custodian's id, the patient's id, the entry's class IRI, its key
 * fingerprint, then its members fingerprint where it has no key fingerprint; each absent one the empty string.
 */
export function recordFromCcdaWithoutIdName(entry: {
  readonly custodian: CdaId;
  readonly patient: CdaId;
  readonly entryClass: string;
  readonly keyFingerprint?: string;
  readonly membersFingerprint?: string;
}): Promise<string> {
  const keyFingerprint = entry.keyFingerprint ?? "";
  return derivedName(NAMING_RULES.RecordFromCcdaWithoutId, [
    ...[entry.custodian, entry.patient].flatMap(({ root, extension }) => [
      root,
      extension ?? "",
    ]),
    entry.entryClass,
    keyFingerprint,
    keyFingerprint === "" ? (entry.membersFingerprint ?? "") : "",
  ]);
}

/**
 * A contained resource: its container's record name, the version the source gives the container (its version id,
 * else its last-updated time, else the empty string), then its own id.
 */
export function containedRecordName(
  container: string,
  containerSource: {
    readonly versionId?: string;
    readonly lastUpdated?: string;
  },
  id: string,
): Promise<string> {
  return derivedName(NAMING_RULES.ContainedRecord, [
    container,
    (containerSource.versionId === ""
      ? undefined
      : containerSource.versionId) ??
      containerSource.lastUpdated ??
      "",
    id,
  ]);
}

/** A record an entry session wrote: the session's IRI, then the draft's position. */
export function enteredRecordName(
  session: string,
  position: number,
): Promise<string> {
  if (!Number.isSafeInteger(position) || position < 0)
    throw new Error(`${position} is no draft's position`);
  return derivedName(NAMING_RULES.EnteredRecord, [session, String(position)]);
}

/** A server: the base URL the client used, normalised. */
export function serverName(baseUrl: string): Promise<string> {
  return derivedName(NAMING_RULES.Server, [normalisedBaseUrl(baseUrl)]);
}

/**
 * A practitioner a document names, by an identifier as its version's `dct:identifier` states it: the literal's datatype
 * IRI and its lexical form. One from a server is named as any record of it is.
 */
export function practitionerName(identifier: {
  readonly system: string;
  readonly value: string;
}): Promise<string> {
  return derivedName(NAMING_RULES.Practitioner, [
    identifier.system,
    identifier.value,
  ]);
}

/**
 * An organization: from a server, by the server's base URL and its `Organization` resource's id; from a document, by
 * the identifier as its version's `org:identifier` states it: the literal's datatype IRI and its lexical form.
 */
export function organizationName(
  from:
    | { readonly server: string; readonly id: string }
    | { readonly system: string; readonly value: string },
): Promise<string> {
  return derivedName(
    NAMING_RULES.Organization,
    "server" in from
      ? [normalisedBaseUrl(from.server), "Organization", from.id]
      : [from.system, from.value],
  );
}

/** A matcher judgment: its maker, the matcher rule, the justification, its members, and the versions used. */
export function matcherJudgmentName(matcherJudgment: {
  readonly maker: string;
  readonly rule: string;
  readonly justification: string;
  readonly members: Iterable<string>;
  readonly used: Iterable<string>;
}): Promise<string> {
  return derivedName(NAMING_RULES.MatcherJudgment, [
    matcherJudgment.maker,
    matcherJudgment.rule,
    matcherJudgment.justification,
    ...counted(matcherJudgment.members),
    ...counted(matcherJudgment.used),
  ]);
}

/** A matcher judgment's assertion under a rule list version. */
export function matcherJudgmentAssertionName(
  ruleListVersion: string,
  matcherJudgment: string,
): Promise<string> {
  return derivedName(NAMING_RULES.MatcherJudgmentAssertion, [
    ruleListVersion,
    matcherJudgment,
  ]);
}

/** A release's retraction of an assertion of a matcher judgment made by the matcher rule it declares wrong. */
export function releaseRetractionName(
  release: string,
  assertion: string,
  rule: string,
): Promise<string> {
  return derivedName(NAMING_RULES.ReleaseRetraction, [
    release,
    assertion,
    rule,
  ]);
}

/**
 * A write call's audit record (N17), from what it states: the id the call carried, or "" for none; its time, as the
 * lexical form it is written in; the call and its outcome; the requesting person, or "" for none; the app, the runtime
 * that observed it and the digest of the call's body.
 */
export function writeAuditRecordName(record: {
  readonly callId: string | undefined;
  readonly recorded: string;
  readonly action: string;
  readonly outcome: string;
  readonly requestingPerson: string | undefined;
  readonly app: string;
  readonly observer: string;
  readonly requestBodyDigest: string;
}): Promise<string> {
  return derivedName(NAMING_RULES.WriteAuditRecord, [
    record.callId ?? "",
    record.recorded,
    record.action,
    record.outcome,
    record.requestingPerson ?? "",
    record.app,
    record.observer,
    record.requestBodyDigest,
  ]);
}

/**
 * A mapping row: its `owl:annotatedSource`, `owl:annotatedProperty` and `owl:annotatedTarget`, and for a panel
 * member its `panelSequence` in its canonical lexical form.
 */
export function tableRowName(
  row: {
    readonly source: string;
    readonly property: string;
    readonly target: string;
  },
  panelSequence?: string | number,
): Promise<string> {
  const inputs = [row.source, row.property, row.target];
  if (panelSequence !== undefined) {
    const digits = /^\+?([0-9]+)$/.exec(String(panelSequence))?.[1];
    if (digits === undefined)
      throw new Error(`${panelSequence} is no panel sequence`);
    inputs.push(digits.replace(/^0+(?=.)/, ""));
  }
  return derivedName(NAMING_RULES.TableRow, inputs);
}

const MUHASH_BITS = 3072n;
const MUHASH_BYTES = 384;
const MUHASH_DIFFERENCE = 1103717n;
const MUHASH_MODULUS = (1n << MUHASH_BITS) - MUHASH_DIFFERENCE;
const MUHASH_LOW = (1n << MUHASH_BITS) - 1n;
const CHACHA20_CONSTANTS = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];

let hashing: Promise<IHasher> | undefined;

/** A synchronous SHA-256, for the many small inputs a set hash takes, which WebCrypto answers one task at a time. */
function sha256Hasher(): Promise<IHasher> {
  hashing ??= createSHA256();
  return hashing;
}

/** ChaCha20's quarter round on the words at a, b, c and d. */
function quarter(
  x: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
): void {
  let va = x[a] ?? 0;
  let vb = x[b] ?? 0;
  let vc = x[c] ?? 0;
  let vd = x[d] ?? 0;
  va = (va + vb) | 0;
  vd ^= va;
  vd = (vd << 16) | (vd >>> 16);
  vc = (vc + vd) | 0;
  vb ^= vc;
  vb = (vb << 12) | (vb >>> 20);
  va = (va + vb) | 0;
  vd ^= va;
  vd = (vd << 8) | (vd >>> 24);
  vc = (vc + vd) | 0;
  vb ^= vc;
  vb = (vb << 7) | (vb >>> 25);
  x[a] = va;
  x[b] = vb;
  x[c] = vc;
  x[d] = vd;
}

/**
 * RFC 8439's ChaCha20 keystream under the 32-byte key, its nonce zero, as Bitcoin Core's ChaCha20Aligned gives it,
 * read as one little-endian number.
 */
function chacha20Number(key: Uint8Array, blocks: number): bigint {
  const keyWords = new DataView(key.buffer, key.byteOffset, 32);
  const state = new Uint32Array(16);
  CHACHA20_CONSTANTS.forEach((word, index) => (state[index] = word));
  for (let index = 0; index < 8; index++)
    state[4 + index] = keyWords.getUint32(index * 4, true);
  const stream = new DataView(new ArrayBuffer(blocks * 64));
  const x = new Uint32Array(16);
  for (let block = 0; block < blocks; block++) {
    state[12] = block;
    x.set(state);
    for (let round = 0; round < 10; round++) {
      quarter(x, 0, 4, 8, 12);
      quarter(x, 1, 5, 9, 13);
      quarter(x, 2, 6, 10, 14);
      quarter(x, 3, 7, 11, 15);
      quarter(x, 0, 5, 10, 15);
      quarter(x, 1, 6, 11, 12);
      quarter(x, 2, 7, 8, 13);
      quarter(x, 3, 4, 9, 14);
    }
    for (let index = 0; index < 16; index++)
      stream.setUint32(
        (block * 16 + index) * 4,
        (x[index] ?? 0) + (state[index] ?? 0),
        true,
      );
  }
  let number = 0n;
  for (let offset = stream.byteLength - 8; offset >= 0; offset -= 8)
    number = (number << 64n) | stream.getBigUint64(offset, true);
  return number;
}

function toLittleEndian(value: bigint, length: number): Uint8Array {
  const text = value.toString(16).padStart(length * 2, "0");
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index++)
    out[index] = parseInt(
      text.slice(text.length - 2 * (index + 1), text.length - 2 * index),
      16,
    );
  return out;
}

/** The product reduced modulo 2^3072 - 1103717. */
function reduced(value: bigint): bigint {
  let left = value;
  while (left > MUHASH_LOW)
    left = (left & MUHASH_LOW) + (left >> MUHASH_BITS) * MUHASH_DIFFERENCE;
  return left >= MUHASH_MODULUS ? left - MUHASH_MODULUS : left;
}

/** The number a member multiplies into a MuHash3072 product: its SHA-256's ChaCha20 keystream. */
function memberNumber(hasher: IHasher, member: Uint8Array): bigint {
  hasher.init();
  hasher.update(member);
  return chacha20Number(hasher.digest("binary"), MUHASH_BYTES / 64);
}

/**
 * Bitcoin Core's MuHash3072 over the byte strings, each inserted once: the SHA-256 of the product, modulo
 * 2^3072 - 1103717, of each one's ChaCha20 keystream under its SHA-256 read as a 384-byte little-endian number, the
 * product written as 384 bytes little-endian. Bitcoin Core writes the digest byte-reversed.
 */
export async function muhash3072(
  members: Iterable<Uint8Array>,
): Promise<Uint8Array> {
  const hasher = await sha256Hasher();
  let product = 1n;
  for (const member of members)
    product = reduced(product * memberNumber(hasher, member));
  return sha256(toLittleEndian(product, MUHASH_BYTES));
}

/** A set hash's member: the file's path in UTF-8, a 0x00 byte and the SHA-256 of its bytes. */
function setMember(path: string, digest: Uint8Array): Uint8Array {
  const encoded = new TextEncoder().encode(path);
  const member = new Uint8Array(encoded.length + 1 + digest.length);
  member.set(encoded);
  member.set(digest, encoded.length + 1);
  return member;
}

/**
 * The MuHash3072 product of a set hash's members, so that a file added to the set is one multiplication: whatever
 * order the files are added in, its set hash is `setHash`'s of the same files. Each file is added once.
 */
export class SetHashProduct {
  #product: bigint;

  private constructor(product: bigint) {
    this.#product = product;
  }

  /** The product of no member. */
  static empty(): SetHashProduct {
    return new SetHashProduct(1n);
  }

  /** The product `bytes()` wrote; undefined for bytes no product writes. */
  static read(bytes: Uint8Array): SetHashProduct | undefined {
    if (bytes.length !== MUHASH_BYTES) return undefined;
    let text = "0x";
    for (let index = bytes.length - 1; index >= 0; index--)
      text += (bytes[index] ?? 0).toString(16).padStart(2, "0");
    const product = BigInt(text);
    return product === 0n || product >= MUHASH_MODULUS
      ? undefined
      : new SetHashProduct(product);
  }

  copy(): SetHashProduct {
    return new SetHashProduct(this.#product);
  }

  /** Multiplies in each file, given by its path and the SHA-256 of its bytes. */
  async add(
    files: Iterable<readonly [path: string, sha256: Uint8Array]>,
  ): Promise<void> {
    const hasher = await sha256Hasher();
    for (const [path, digest] of files)
      this.#product = reduced(
        this.#product * memberNumber(hasher, setMember(path, digest)),
      );
  }

  /** The product as 384 bytes little-endian. */
  bytes(): Uint8Array {
    return toLittleEndian(this.#product, MUHASH_BYTES);
  }

  async setHash(): Promise<string> {
    return hex(await sha256(this.bytes()));
  }
}

/**
 * The set hash (cascade:setHash): MuHash3072 over one member per file, its path relative to the pod in UTF-8, a 0x00
 * byte and the SHA-256 of its bytes, in 64 lower-case hex digits. Each file is given by its path and that SHA-256.
 */
export async function setHash(
  files: Iterable<readonly [path: string, sha256: Uint8Array]>,
): Promise<string> {
  const product = SetHashProduct.empty();
  await product.add(new Map(files));
  return product.setHash();
}

/** The SHA-256 of the bytes, as `setHash` takes a file's. */
export async function fileDigest(bytes: Uint8Array): Promise<Uint8Array> {
  const hasher = await sha256Hasher();
  hasher.init();
  hasher.update(bytes);
  return hasher.digest("binary");
}

/** The lower-case hex SHA-256 of the IRI's UTF-8, as SPARQL's SHA256 gives it: the hash an entry's placeholder carries. */
export async function entryHash(least: string): Promise<string> {
  return hex(await fileDigest(new TextEncoder().encode(least)));
}

/**
 * An act's description, every triple of its file but its snapshot's, named as a version is named but with its blank
 * nodes labelled by RDFC-1.0 (cascade:SnapshotNamingRule).
 */
export async function actDescriptionName(
  triples: Iterable<Triple>,
): Promise<string> {
  return documentName(new TextEncoder().encode(await canonical(triples)));
}

/**
 * An act's snapshot: the act, its description's name, the writer's previous snapshot where it has one, the heads it
 * merged, and its set hash.
 */
export function snapshotName(snapshot: {
  readonly act: string;
  readonly description: string;
  readonly firstParent?: string;
  readonly mergedParents: Iterable<string>;
  readonly setHash: string;
}): Promise<string> {
  return derivedName(NAMING_RULES.Snapshot, [
    snapshot.act,
    snapshot.description,
    ...counted(
      snapshot.firstParent === undefined ? [] : [snapshot.firstParent],
    ),
    ...counted(snapshot.mergedParents),
    snapshot.setHash,
  ]);
}

/** A version, from its triples about `urn:cascade:this-version`. */
export function versionName(triples: Iterable<Triple>): Promise<string> {
  return contentName(triples);
}

/** A revision, from its triples about `urn:cascade:this-revision`. */
export function revisionName(triples: Iterable<Triple>): Promise<string> {
  return contentName(triples);
}

/** A finding, from its triples about `urn:cascade:this-finding`. */
export function findingName(triples: Iterable<Triple>): Promise<string> {
  return contentName(triples);
}

/** A table version, from its triples about `urn:cascade:this-version`: its series, what it revises, and its rows. */
export function tableVersionName(triples: Iterable<Triple>): Promise<string> {
  return contentName(triples);
}

const PADDED_DATE_TIME = `${CASCADE}paddedDateTime`;
const PADDED_DATE_TIME_PROPERTY = `${CASCADE}paddedDateTimeProperty`;
const VALUE_ABSENT_FOR_REASON = `${CASCADE}valueAbsentForReason`;
const ABSENT_VALUE_PROPERTY = `${CASCADE}absentValueProperty`;
const NODE_HASH_LENGTH = 16;

/** A node's place in what is being written: "" is the node itself, and each step down adds "-" and the step. */
interface At {
  readonly path: string;
}

type Written = Term | At;
type Row = readonly [Written, NamedNode, Written];

const isAt = (term: Written): term is At => !("termType" in term);

/** A link's local name in kebab case: a hyphen before each letter A to Z but a first one, every letter A to Z in lower case. */
function kebab(local: string): string {
  return local.replace(
    /[A-Z]/g,
    (letter, index: number) =>
      `${index === 0 ? "" : "-"}${letter.toLowerCase()}`,
  );
}

function localName(iriValue: string): string {
  return iriValue.slice(
    Math.max(iriValue.lastIndexOf("#"), iriValue.lastIndexOf("/")) + 1,
  );
}

/** The rows as triples, each place written as `at` writes it. */
function written(rows: readonly Row[], at: (path: string) => string): Triple[] {
  const term = (value: Written): Term =>
    isAt(value) ? iri(at(value.path)) : (value as Term);
  return rows.map(([subject, predicate, object]) => [
    term(subject) as Triple[0],
    predicate,
    term(object),
  ]);
}

const inNodeFrame = (rows: readonly Row[]): Promise<string> =>
  canonical(written(rows, (path) => `urn:cascade:this-node${path}`));

/**
 * A node merged into an earlier sibling of one name (the converter's `Merge`): the link it hangs from, the blank node that
 * was kept and the one merged away, and the kept node's name from the version, the steps of `namedNodes`' names after `#`.
 */
export interface NodeMerge {
  readonly link: string;
  readonly kept: string;
  readonly merged: string;
  readonly name: string;
}

/**
 * The triples of a version whose nested nodes are blank nodes, the version written `urn:cascade:this-version`, with
 * each node named by cascade:NestedNodeNamingRule (runtime/naming.feature N3): `urn:cascade:this-version#`, then the
 * steps from the version, a hyphen between each. A node's step is `padded-` or `absent-` and the local name of the
 * property it stands for (a padded time, a value absent for a reason), else its link's local name in kebab case, a
 * hyphen and the first 16 characters of the unpadded base64url SHA-256 of its lines and those of every node under it
 * (RDFC-1.0 canonical N-Quads, each ending in a line feed, the node written `urn:cascade:this-node`). Children are named
 * first; two siblings of one name are one node and their lines are written once. A triple that holds no node is
 * returned as it came, so the name of the result is `versionName`'s.
 */
export async function namedNodes(triples: Iterable<Triple>): Promise<Triple[]> {
  return (await nodeNames(triples)).triples;
}

/**
 * `namedNodes`, and each node it merged into an earlier sibling, outermost first, as the converter says them: the merge
 * of two nodes never happens unsaid, though what the caller does with it is the caller's. A node merged away has the
 * merges inside it dropped with it. Input no version can name is a `Refusal`.
 */
export async function nodeNames(
  triples: Iterable<Triple>,
): Promise<{ triples: Triple[]; merged: NodeMerge[] }> {
  const bySubject = new Map<string, Triple[]>();
  const blanks = new Set<string>();
  const parent = new Map<string, string>();
  const subjects: Triple[0][] = [];
  const key = (term: { termType: string; value: string }): string =>
    `${term.termType}:${term.value}`;
  const lines = new Set<string>();
  for (const triple of triples) {
    const [subject, predicate, object] = triple;
    // A repeated identical line is one line (RDFC-1.0 de-duplicates), so its node is linked from one place.
    const line = JSON.stringify([subject, predicate.value, object]);
    if (lines.has(line)) continue;
    lines.add(line);
    const subjectKey = key(subject);
    if (!bySubject.has(subjectKey)) {
      bySubject.set(subjectKey, []);
      if (subject.termType === "BlankNode") blanks.add(subject.value);
      else subjects.push(subject);
    }
    bySubject.get(subjectKey)?.push(triple);
    if (object.termType === "BlankNode") {
      if (parent.has(object.value))
        throw new Refusal(
          "a blank node linked from two places: no two parents share a node",
        );
      if (subject.termType !== "BlankNode" && subject.value !== THIS_VERSION)
        throw new Refusal(
          "a node is linked from the version or from another node",
        );
      parent.set(object.value, subjectKey);
    }
  }
  const reached = new Set<string>();
  const down = (term: Written, step: string): Written =>
    isAt(term) ? { path: `-${step}${term.path}` } : term;

  /** The merges of a subject's nodes: each kept node's name is `at`, its path from the subject, `-` and the step. */
  interface Merges {
    readonly link: string;
    readonly kept: string;
    readonly merged: string;
    readonly at: string;
  }

  /** The rows of one subject, written as `self`, with the rows of each node under it, each moved down by its step. */
  async function gather(
    subject: Triple[0],
    self: Written,
  ): Promise<[readonly Row[], Merges[]]> {
    const rows: Row[] = [];
    const merges: Merges[] = [];
    const children = new Map<
      string,
      { below: readonly Row[]; label: string; inside: Merges[] }
    >();
    for (const [, predicate, object] of bySubject.get(key(subject)) ?? []) {
      if (object.termType === "BlankNode") {
        const [step, below, inside] = await settle(
          object.value,
          predicate.value,
        );
        const kept = children.get(step);
        if (kept === undefined)
          children.set(step, { below, label: object.value, inside });
        else {
          if ((await inNodeFrame(kept.below)) !== (await inNodeFrame(below)))
            throw new Refusal(`two nodes of one name, ${step}, that differ`);
          merges.push({
            link: predicate.value,
            kept: kept.label,
            merged: object.value,
            at: `-${step}`,
          });
        }
        rows.push([self, predicate, { path: `-${step}` }]);
      } else rows.push([self, predicate, object]);
    }
    for (const [step, { below, inside }] of children) {
      for (const [s, p, o] of below)
        rows.push([down(s, step), p, down(o, step)]);
      merges.push(
        ...inside.map((each) => ({ ...each, at: `-${step}${each.at}` })),
      );
    }
    return [rows, merges];
  }

  /** The node's step and its rows, itself written at "" and each node under it by its path, and the merges under it. */
  async function settle(
    node: string,
    link: string,
  ): Promise<[string, readonly Row[], Merges[]]> {
    reached.add(`BlankNode:${node}`);
    const [rows, merges] = await gather(blank(node), { path: "" });
    if (link === PADDED_DATE_TIME || link === VALUE_ABSENT_FOR_REASON) {
      const padded = link === PADDED_DATE_TIME;
      const props = (bySubject.get(`BlankNode:${node}`) ?? [])
        .filter(
          ([, p]) =>
            p.value ===
            (padded ? PADDED_DATE_TIME_PROPERTY : ABSENT_VALUE_PROPERTY),
        )
        .map(([, , o]) => o);
      const [only] = props;
      if (props.length !== 1 || only?.termType !== "NamedNode")
        throw new Refusal(
          "a padded time or an absent value that names no one property has no name",
        );
      return [
        `${padded ? "padded-" : "absent-"}${localName(only.value)}`,
        rows,
        merges,
      ];
    }
    const text = new TextEncoder().encode(await inNodeFrame(rows));
    const hash = base64url(await sha256(text)).slice(0, NODE_HASH_LENGTH);
    return [`${kebab(localName(link))}-${hash}`, rows, merges];
  }

  const rows: Row[] = [];
  const merges: Merges[] = [];
  for (const subject of subjects) {
    const [more, said] = await gather(subject, subject);
    rows.push(...more);
    merges.push(...said);
  }
  for (const node of blanks)
    if (!reached.has(`BlankNode:${node}`))
      throw new Refusal("a node that no version links");
  const named = written(rows, (path) => `${THIS_VERSION}#${path.slice(1)}`);
  const seen = new Set<string>();
  return {
    triples: named.filter(([subject, predicate, object]) => {
      const line = JSON.stringify([subject, predicate.value, object]);
      return !seen.has(line) && seen.add(line);
    }),
    merged: merges.map(({ at, ...merge }) => ({ ...merge, name: at.slice(1) })),
  };
}
