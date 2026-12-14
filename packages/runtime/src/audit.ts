// A write call's audit record (runtime/audit.feature, U1; N17): what the runtime records of each enter, judge, annotate,
// retract, import and connect, filled in by itself and kept apart from what the write says of who said it.
import type { Files } from "./files.js";
import { Graph } from "./graph.js";
import { documentName, writeAuditRecordName } from "./names.js";
import { iri, literal, RDF, type Triple, XSD } from "./rdf.js";
import type { StoreFactory } from "./store.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const OA = "http://www.w3.org/ns/oa#";
const TYPE = `${RDF}type`;

export const WRITE_AUDIT_RECORD = `${CASCADE}WriteAuditRecord`;

export type WriteAction =
  "enter" | "judge" | "annotate" | "retract" | "import" | "connect";

const ACTIONS: Readonly<Record<WriteAction, string>> = {
  enter: `${CASCADE}EnterWriteCall`,
  judge: `${CASCADE}JudgeWriteCall`,
  annotate: `${CASCADE}AnnotateWriteCall`,
  retract: `${CASCADE}RetractWriteCall`,
  import: `${CASCADE}ImportWriteCall`,
  connect: `${CASCADE}ConnectWriteCall`,
};
const SUCCEEDED = `${CASCADE}WriteCallSucceeded`;
const REFUSED = `${CASCADE}WriteCallRefused`;

/**
 * Who a write call is made for and through which app, as a session holds them: the requesting person's IRI, or null for
 * a call made for no one, and the app's package URL. Nothing of either is authenticated.
 */
export interface WriteSession {
  readonly requestingPerson: string | null;
  readonly app: string;
}

/** A write call as it was made: on a session, the call, the `urn:uuid:` id it carried, if any, and its body. */
export interface WriteCall extends WriteSession {
  readonly action: WriteAction;
  readonly callId: string | undefined;
  /** The body as given: a string's UTF-8 bytes, or the bytes given, are digested; none is the empty bytes. */
  readonly body: string | Uint8Array | undefined;
}

/** What the call came to: the call as it filed, why it was refused when it was, and each thing it wrote. */
export interface WriteOutcome {
  readonly action: WriteAction;
  readonly refused?: string;
  readonly entities: readonly string[];
}

function shown(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** An app as its package.json names it. */
export interface AppPackage {
  readonly name: string;
  readonly version: string;
}

/**
 * The app's package URL, `pkg:npm/<name>@<version>`, a scope's `@` written `%40`.
 *
 * @throws TypeError when `app` is no object holding a package's name and a version: a name or a version that is empty,
 * holds `?`, `#` or white space, a name with an `@` anywhere but at a scope's start, or a version with `@` or `/`.
 */
export function appPackageUrl(app: unknown): string {
  const { name, version } = (
    typeof app === "object" && app !== null ? app : {}
  ) as Partial<Record<keyof AppPackage, unknown>>;
  if (
    typeof name !== "string" ||
    typeof version !== "string" ||
    !/^(?:@[^\s?#@/]+\/)?[^\s?#@/]+$/.test(name) ||
    !/^[^\s?#@/]+$/.test(version)
  )
    throw new TypeError(
      `an app is its package.json's name and version, as { name, version }, not ${shown(app)}`,
    );
  return `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;
}

/** `ni:///sha-256;` and the unpadded base64url SHA-256 of the body's bytes, as `WriteCall.body` says. */
export function requestBodyDigest(
  body: string | Uint8Array | undefined,
): Promise<string> {
  return documentName(
    typeof body === "string"
      ? new TextEncoder().encode(body)
      : (body ?? new Uint8Array()),
  );
}

/**
 * The body of an import or a connect (U1, `cascade:auditRequestBodyDigest`): one JSON object from each file's path to the
 * `ni:///sha-256;` name of its bytes, as RFC 8785 writes it, its keys in code unit order. Each file is read once, one at
 * a time, and none is kept.
 */
export async function filesBody(
  files: Iterable<readonly [string, () => Promise<Uint8Array | undefined>]>,
): Promise<string> {
  const named: [string, string][] = [];
  for (const [path, read] of files) {
    const bytes = await read();
    if (bytes !== undefined) named.push([path, await documentName(bytes)]);
  }
  named.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${named.map(([path, name]) => `${JSON.stringify(path)}:${JSON.stringify(name)}`).join(",")}}`;
}

/**
 * The body of an import or a connect of the folder or the file at `at` in `files`: each file named by its path from the
 * folder that holds `at`, so the export's, the download's or the connect's own name first.
 */
export async function folderBody(
  files: Pick<Files, "read" | "list">,
  at: string,
): Promise<string> {
  const from = at.lastIndexOf("/") + 1;
  const listed = await files.list(at);
  return filesBody(
    (listed.length === 0 ? [at] : listed).map(
      (path) => [path.slice(from), () => files.read(path)] as const,
    ),
  );
}

/**
 * The `urn:uuid:` a Turtle write call carries, of any case, as it gives it: an entry's session, or the one judgment,
 * note or retraction a judge call files. None when the Turtle does not parse, names none or more than one, or names it
 * otherwise.
 */
export async function turtleCallId(
  action: "enter" | "judge",
  turtle: string | Uint8Array,
  base: string,
  newStore: StoreFactory,
): Promise<string | undefined> {
  const store = newStore();
  let graph: Graph;
  try {
    graph = new Graph(await store.parse(turtle, base));
  } catch {
    return undefined;
  } finally {
    store.free?.();
  }
  const typed = (kind: string) => graph.subjects(TYPE, iri(kind));
  const named =
    action === "enter"
      ? [...typed(`${PROV}Activity`), ...typed(`${CASCADE}HandEntrySession`)]
      : [
          ...typed(`${CASCADE}Judgment`),
          ...typed(`${OA}Annotation`).filter(
            (note) => graph.match(note, `${OA}motivatedBy`).length > 0,
          ),
          ...graph.subjects(`${PROV}invalidated`),
        ];
  const ids = new Set(
    named.map(({ termType, value }) => `${termType} ${value}`),
  );
  const [one] = named;
  return ids.size === 1 &&
    one?.termType === "NamedNode" &&
    /^urn:uuid:/i.test(one.value)
    ? one.value
    : undefined;
}

/**
 * The audit record's name and statements (U1, N17), recorded at `recorded`: the call, its outcome and why it was
 * refused, the session's person and app, the runtime that observed it, the pod's subject, what it wrote, the id it
 * carried and its body's digest.
 */
export async function writeAuditRecord(
  call: WriteCall,
  outcome: WriteOutcome,
  {
    recorded,
    observer,
    patient,
  }: {
    readonly recorded: string;
    readonly observer: string;
    readonly patient: string;
  },
): Promise<{ name: string; triples: Triple[] }> {
  const action =
    ACTIONS[outcome.refused === undefined ? outcome.action : call.action];
  const result = outcome.refused === undefined ? SUCCEEDED : REFUSED;
  const digest = await requestBodyDigest(call.body);
  const person = call.requestingPerson ?? undefined;
  const name = await writeAuditRecordName({
    callId: call.callId,
    recorded,
    action,
    outcome: result,
    requestingPerson: person,
    app: call.app,
    observer,
    requestBodyDigest: digest,
  });
  const audit = iri(name);
  const said = (property: string, value: Triple[2]): Triple => [
    audit,
    iri(`${CASCADE}${property}`),
    value,
  ];
  return {
    name,
    triples: [
      [audit, iri(TYPE), iri(WRITE_AUDIT_RECORD)],
      said("auditAction", iri(action)),
      said("auditOutcome", iri(result)),
      ...(outcome.refused === undefined
        ? []
        : [said("auditRefusedBecause", literal(outcome.refused))]),
      ...(person === undefined
        ? []
        : [said("auditRequestingPerson", iri(person))]),
      said("auditApp", iri(call.app)),
      said("auditObserver", iri(observer)),
      said("auditPatient", iri(patient)),
      ...(outcome.refused === undefined
        ? [...new Set(outcome.entities)].map((entity) =>
            said("auditEntity", iri(entity)),
          )
        : []),
      said("auditRecorded", literal(recorded, `${XSD}dateTime`)),
      ...(call.callId === undefined
        ? []
        : [said("auditCallId", iri(call.callId))]),
      said("auditRequestBodyDigest", iri(digest)),
    ],
  };
}

/** The instant a millisecond after `recorded`, in UTC: the time of a later call alike in every input (N17). */
export function aMillisecondLater(recorded: string): string {
  return new Date(Date.parse(recorded) + 1).toISOString();
}
