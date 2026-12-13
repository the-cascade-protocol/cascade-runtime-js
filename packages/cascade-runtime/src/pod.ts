import {
  clock,
  codeIri,
  CorePod,
  type DeriveKey,
  EncryptedFiles,
  type Files,
  type KeptStore,
  type Head,
  iri,
  literal,
  type Importer,
  type ImportProgress,
  type IndexEntry,
  type Layout,
  type LoadedAdapter,
  ofMediaType,
  type AdaptersOf,
  type Exported,
  exportedNames,
  ExportedFiles,
  filesBody,
  folderBody,
  MemoryFiles,
  parseReference,
  REFERENCE_KINDS,
  podRevision,
  type PodKey,
  SealedIndex,
  podStated,
  randomId,
  RDF,
  readText,
  type References,
  Refusal,
  type Store,
  type StoreFactory,
  storeMatcherInputs,
  type StoreRuleList,
  type StoreTables,
  type Triple,
  turtleCallId,
  Union,
  type WriteCall,
} from "@cascade-runtime/runtime";
import type { Subject as StoreSubject } from "@cascade-runtime/pod-store";
import { type Agreement, storeAgreement } from "./pod-tools.js";
import type { StoreCalls } from "@cascade-runtime/pod-store";
import { timed, timedAside } from "@cascade-runtime/runtime/probe";
import { type Described, Description } from "./described.js";
import { checkJudgment, judged, type Judging } from "./judging.js";
import { acceptOptions } from "./options.js";
import { type PodRefs, podRefs } from "./refs.js";
import { THIS_JUDGMENT } from "./proposals.js";
import type { TextRow } from "./row-text.js";
import {
  requestingPersonOf,
  type Session,
  type SessionImportOptions,
} from "./session.js";
import { bodyRefusal } from "./api-check.js";
import type {
  ConnectAnswer,
  ImportAnswer,
  NotWritten,
} from "./api.generated.js";
import { type JsonCall, type WriteContext, writeCall } from "./writes.js";
import { withTurtleWrites } from "./turtle-writes.js";
import { ofKinds, shipped, type Tables } from "./tables.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const PAV = "http://purl.org/pav/";
const TYPE = `${RDF}type`;
const UUID = "urn:uuid:";

/** A name as a person reads it, its runs of white space one space. */
function spaced(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

function counted(counts: Map<string, number>, key?: string): void {
  if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
}

function sorted(counts: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => compared(a, b)));
}

export type { Exported, ImportProgress } from "@cascade-runtime/runtime";

export interface ImportOptions {
  /**
   * Has each document checked against the schema its format publishes (HL7's JSON Schema for FHIR R4, the CDA schema
   * for C-CDA): what a document breaks is listed in the result's `schemaRulesBroken`, and the import goes on. Left out,
   * the check is not made and costs nothing.
   */
  readonly sourceSchema?: boolean;
  /**
   * The profiles the person confirmed are theirs: the import files an About for the owner for each one that a version
   * it wrote names, when no counting About or counting NotAbout answers it. An export the pod already holds wrote no
   * version, so a re-import claims nothing, whatever the list: claim a profile found through
   * `profile/What needs review` with `ownerAbout`. An import claims no profile by itself, and `true` is refused.
   *
   * A function takes the profiles the import's versions name, each once, in a frozen list, and returns the list: an app that learns
   * them only from the import imports and claims in this one call, where the import and each claim would rebuild
   * the pod, and these share one rebuild. It is called once, after the documents are converted and filed and before
   * the claims, and not at all for an import that is refused. What it returns that the import does not name is
   * ignored, as a list's is, and a result that is no list of IRIs throws a `TypeError`, with the import filed and no
   * claim. It is not awaited: the profiles are in hand. An About filed later, once the person is asked, is a session's
   * write on the internal Turtle path (`judgeTurtle` with `ownerAbout`), as the pod API's bring-in files one.
   */
  readonly claimProfiles?:
    readonly string[] | ((named: readonly string[]) => readonly string[]);
  /**
   * Runs the matcher on the import; on unless false. An import stopped before its match, or made with this false and
   * never matched, is matched at the pod's next open, and before the next import, connect, entry or `match()`.
   */
  readonly match?: boolean;
  /** Told as each part of the import begins, with what is done so far; the import goes on once what it returns settles. */
  readonly onProgress?: (progress: ImportProgress) => void | Promise<void>;
}

/** The first path of `files` whose value is neither bytes nor a Blob, with that value. */
function badFile(
  files: ReadonlyMap<unknown, unknown>,
): { path: unknown; file: unknown } | undefined {
  for (const [path, file] of files)
    if (!(file instanceof Uint8Array) && !(file instanceof Blob))
      return { path, file };
  return undefined;
}

function shown(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The options of a JavaScript call as its JSON body holds them: a key left undefined is no key. */
const asJson = (options: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  );

/** The `urn:uuid:` id a session's import or connect carried, of any case, which its audit record names (U1). */
const callIdOf = (id: unknown): string | undefined =>
  typeof id === "string" && /^urn:uuid:/i.test(id) ? id : undefined;

/** A matcher run as an import's or a connect's answer gives it: what it wrote, the run, or why it was refused. */
function matcherRun({ wrote, activity, refused }: Done) {
  return {
    wrote: [...wrote],
    ...(activity === undefined ? {} : { activity }),
    ...(refused === undefined ? {} : { refused }),
  };
}

function isProfileList(given: unknown): given is readonly string[] {
  return (
    Array.isArray(given) &&
    given.every((profile) => typeof profile === "string" && profile !== "")
  );
}

/** Throws for an option `pod.import` does not take; the browser's pod checks before it loads the engine. */
export function acceptImportOptions(options: ImportOptions): void {
  acceptOptions("pod.import", options, {
    claimProfiles: true,
    match: true,
    onProgress: true,
    sourceSchema: true,
  });
  if (options === undefined) return;
  const { claimProfiles, sourceSchema } = options;
  if (
    claimProfiles !== undefined &&
    typeof claimProfiles !== "function" &&
    !isProfileList(claimProfiles)
  )
    throw new TypeError(
      `pod.import options.claimProfiles takes the list of the profile IRIs the person confirmed, or a function of the profiles the import names that returns it, not ${shown(claimProfiles)}: an import claims no profile by itself.`,
    );
  if (sourceSchema !== undefined && typeof sourceSchema !== "boolean")
    throw new TypeError(
      `pod.import options.sourceSchema is true or false, not ${shown(sourceSchema)}`,
    );
}

/**
 * A store kept beside a pod (#1124), made from the pod's files when it opens, told of every file a step writes, and
 * read for what the pod holds of the records a step names; its reads are the store's calls. Every pod keeps one: a
 * host gives it from `@cascade-runtime/pod-store`.
 */
export type KeepStore = (
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside: StoreBeside | undefined,
  inputs: StoreInputs,
) => Promise<KeptStore & { readonly reads: StoreCalls }>;

/**
 * What a store kept beside a pod is given beside its files: what the matcher reads, the tables whose rows the pod's
 * codes find and the rule list its check (M7) runs under, and the layout, whose rebuilt files it does not hold.
 */
interface StoreInputs {
  matcher?(): Promise<{
    readonly tables: StoreTables;
    readonly ruleList: () => Promise<StoreRuleList | undefined>;
  }>;
  readonly layout: Layout;
}

/** What a store kept beside a pod reads under `references`, as a read reads it. */
function storeInputs(parts: Parts, references: References): StoreInputs {
  return {
    matcher: async () =>
      storeMatcherInputs(references, parts.vocabulary, false, parts.newStore),
    layout: parts.layout,
  };
}

/**
 * Where a store may be kept between sessions, for a pod in a folder that is not encrypted: a file beside the pod's
 * database, and the pod's revision, which the store compares with the one it was kept at to tell whether it is current.
 */
export interface StoreBeside {
  readonly path: string;
  revision(): Promise<string>;
}

export interface Pod {
  /** The pod's naming base, ending in a slash. */
  readonly address: string;
  /** The store's calls over the pod: every pod keeps a store beside it (#1124). */
  readonly store: StoreCalls;
  /** Short references to the pod's things: one made from a full name, resolved back, found in a text, and checked. */
  readonly refs: PodRefs;
  /** The one cascade:Subject. */
  readonly subject: string;
  /** The pod's owner, who acts in it as the subject: the subject's IRI. */
  readonly owner: string;
  /**
   * What the open gives the pod: the app's newer tables (O1, O2), and a matcher run for each arrival no run is informed
   * by (the store's `notTaken`), an import, entry session, connect or sync a stop left
   * unmatched. Settled to undefined, by the time the first call made on the pod returns, when the tables had not changed
   * and the store kept beside the pod names no arrival owed: that is one read of it, made before any call is
   * answered, which every read waits for as it waits for the store. A run the rules refuse does not stop the other
   * arrivals owed, and is `refused`; the arrival stays owed for the next open or run of the matcher.
   * Otherwise it runs after `openPod` returns, as the pod's first step, and `opened` settles once the step and the
   * rebuild after it have run, with the files the step wrote, and rejects as a step that fails rejects its call. The
   * step starts once the pod has no call queued or running at a turn of the timers, so the calls made as `openPod`
   * returns, and those made from their answers, run before it, on the pod as it was opened; calls that keep the queue
   * busy hold it back for at most 2 s of them, and `close` starts it. A `close` that comes first runs the open for
   * changed tables and leaves the matches for the next open. Once it runs, the store's calls answer as during any step,
   * `unheldTableVersions` with the versions read over the pod as it was opened, and any other call, `close` too, waits
   * for the step. A browser's pod drawn from its `pod.json` settles it once a call opens the pod with the engine, as
   * that open's, or at `close`, to undefined.
   */
  readonly opened: Promise<Opened | undefined>;
  /** Whether its files and its `pod.json` are sealed under a key only its secret opens. */
  readonly encrypted: boolean;
  /**
   * Whether a title was given when the pod was made, or since by `retitle`. A pod made with none is named for its
   * folder or database, which is no title: an app that wants the pod titled, as for the person whose record it claims,
   * calls `retitle` when this is false. A pod made before this was recorded is titled.
   */
  readonly titled: boolean;
  /**
   * The app's last snapshot in the pod (N14), which the app's tables store keeps beside the pod's name and hands back
   * as the writer's head at the next open; none until the app performs an act in it, so a first act is a new writer's.
   */
  readonly head: Head | undefined;
  /**
   * The export or download at the path, or the files the app holds of one. It reads the pod's records of the servers and
   * authors it holds and writes nothing.
   */
  look(exported: string | Exported): Promise<readonly ExportSource[]>;
  import(
    exported: string | Exported,
    options?: ImportOptions,
  ): Promise<Imported>;
  /**
   * A connect to a server, saved as `connectFiles` saves it: its act and a version of the server's record (A16), and the
   * matcher run taking the server (M20), on unless false.
   */
  connect(saved: Exported, options?: { match?: boolean }): Promise<Done>;
  /**
   * A session for the person `requestingPerson` names, which every write is made on: the pod's subject or a related
   * person it holds, by a `person:` reference or IRI, or null for no one, given so on purpose. Nothing defaults, and
   * nothing is authenticated. The pod itself writes nothing a person said: each write is a session's, and leaves an
   * audit record naming the person, the app the pod was opened with and the call (U1), which `store.audit` lists.
   * Throws `Refusal` for a pod opened with no app, and for a person left out, empty, or not held.
   */
  session(options: { requestingPerson: string | null }): Promise<Session>;
  /**
   * What an entry would be told, writing nothing: `refused` with why when the vocabulary refuses it or it states a
   * property the vocabulary does not declare, else its `statements` and the `labels` the vocabulary gives its terms.
   */
  checkEntry(turtle: string): Promise<{
    refused?: string;
    statements?: readonly Triple[];
    labels?: ReadonlyMap<string, string>;
  }>;
  /** Why filing the judgment's Turtle would fail before the pod's rules are asked, or nothing, writing nothing. */
  checkJudgment(turtle: string): Promise<string | undefined>;
  /**
   * A matcher run taking the import, entry session or connect `activity` made, or, with none, a recheck of the pod's
   * joins (M7), which takes no record an arrival brought by itself. Before either, the pod matches each arrival no run
   * took, as a step of its own, so a stop between an arrival and its run is made good here, as at the next open; an
   * older run the rules refuse is the call's refusal.
   */
  match(activity?: string): Promise<Done>;
  /**
   * How each report of a variant stands to the row of the variant classifications table the app holds that the variant
   * finds (`tables/agreement.rq`): the report's entry (`report`), the row (`row`), the version (`origin`) and the
   * `verdict`. It is answered over the app's current version of the table, kept as an answer is, and writes nothing.
   * Where an arrival is owed, a call made before the open's step starts (at the next timer turn) runs before it, over
   * the pod as it was.
   */
  agreement(): Promise<Agreement[]>;
  /**
   * The classes the app's tables give each active medication of the pod
   * (`tables/medication-classes-through-precise-ingredients.rq`): the entry
   * (`entry`), its `medication`, the `class`, the `relation` the class row gives it, the version of the drug classes
   * table that holds the row (`origin`) and the code the row is on (`through`). It is answered over the current
   * versions of the tables and the medication entries the pod's store gives, and writes nothing. A combination product
   * is in no class: MED-RT classes none.
   */
  medicationClasses(): Promise<TextRow[]>;
  /**
   * The lab results of the pod in the LOINC panel with the code `panel`, which the person picked (`tables/panel-results.rq`
   * asked of that panel): each member the panel lists, directly or through a panel nested in it, with its `sequence`,
   * its `required` as LOINC writes it, the panel `via` whose row lists it, the version of the panel members table that
   * holds the row (`origin`) and the `entry` of the pod's result for it. A required member the pod has no result for is a
   * row with no `entry`. A member reached directly and through a nested panel is a row for each `via`, and a member with
   * several results a row for each. It is answered over the current versions of the tables and the lab result entries
   * the pod's store gives, and writes nothing.
   */
  panelResults(panel: string): Promise<TextRow[]>;
  /**
   * The reference table versions that joined each entry's records, as the pod's store gives them (`tables/joined-by.rq`
   * says the same in SPARQL): the `entry` and the version (`used`) that a counting machine Same cited while joining one
   * of its records. The rule list and the records' versions are never among them, a Same that no longer counts names
   * nothing, and an entry joined without a table has no row.
   */
  joinedBy(): Promise<TextRow[]>;
  /**
   * The current table versions the pod names that the app's tables do not hold, of each series a matcher Same used
   * another version of: such a Same counts where a device holds the version and its rows join the members, and not on
   * this one (M7). It reads the pod and writes nothing, and, while `opened` is pending, answers over the pod as it was
   * opened, without waiting for it. Undefined while they are not known: a browser's pod drawn from its `pod.json` knows
   * them once the engine has opened it.
   */
  unheldTableVersions(): Promise<readonly string[] | undefined>;
  /**
   * Sets the pod's title, in its manifest and in `pod.json` (sealed in an encrypted pod), and so for the pod opened again;
   * `titled` is true from then on. It changes no revision, so every kept answer stays valid. Throws `Refusal` for an
   * empty or all-whitespace title.
   */
  retitle(title: string): Promise<void>;
  close(): Promise<void>;
}

/** A source of an export or a download: a hospital's FHIR server, or a document's custodian. */
export interface ExportSource {
  /** Where the export says the records came from: the hospital, or the document's custodian. */
  readonly name?: string;
  /** A FHIR source's server base URL, normalised as an adapter does. */
  readonly server?: string;
  /** How many of each kind. */
  readonly records: Readonly<Record<string, number>>;
  /** How many entries each section holds, by its title, where the source has sections. */
  readonly sections?: Readonly<Record<string, number>>;
  /** Each time a record was received, in UTC, once each, in order; a document's own date where it gives no time. */
  readonly received: readonly string[];
  /**
   * The pod holds the subject's records from that server or, for a source with none, from a document whose author is
   * the source.
   */
  readonly holdsSubjectsRecords: boolean;
}

export interface Done {
  /** Paths of the files new to the pod, in the order written. */
  readonly wrote: readonly string[];
  /** Why the rules refused the step; it then wrote nothing. */
  readonly refused?: string;
  /** The import, entry session or connect it made: none for an import of documents the pod already keeps, which also runs no matcher. */
  readonly activity?: string;
  /** The judgment it filed, as the package named it. */
  readonly judgment?: string;
  /** The matcher run taking it, with matching on. */
  readonly matched?: Done;
}

export interface Opened extends Done {
  /** The versions the pod names that the app does not hold, which it is matched without (O2). */
  readonly unheld: readonly string[];
}

export interface Imported extends Done {
  /**
   * Each source change time (`pav:lastUpdateOn`) an arrival stated that its revision does not carry, being no
   * `xsd:dateTime` that states a time zone from -14:00 to +14:00 or whose instant in UTC is outside the years 0001 to 9999: the record, and the value as N-Triples writes it. Absent where there is none.
   */
  readonly changeTimesDropped?: readonly {
    readonly record: string;
    readonly changeTime: string;
  }[];
  /**
   * What each document this import brought held that its adapter does not carry, as the adapter counted it: the document
   * and its file as the import knows it, the place in its source's schema, how many nodes stand there and the address of
   * the first. Absent where there is none: a document the pod already held is not converted again, and an adapter that
   * lists no field it carries returns none.
   */
  readonly notCarried?: readonly {
    readonly document: string;
    readonly path: string;
    readonly place: string;
    readonly count: number;
    readonly first: string;
  }[];
  /**
   * What each document this import brought breaks of its format's schema, where the import asked for that check with
   * `sourceSchema`: the document and its file, the place in it, and what the schema's checker says. Absent where there
   * is none.
   */
  readonly schemaRulesBroken?: readonly {
    readonly document: string;
    readonly path: string;
    readonly at: string;
    readonly message: string;
  }[];
  readonly claimedProfiles: readonly {
    readonly profile: string;
    readonly judgment: string;
  }[];
  /**
   * The profiles of the versions this import wrote that no counting About or counting NotAbout answers. An export the pod
   * already holds wrote none, so a re-import lists nothing in any of the three lists: a profile left unclaimed is found
   * again through `profile/What needs review`.
   */
  readonly unclaimedProfiles: readonly string[];
  /** The profiles of the versions this import wrote that a counting NotAbout answers and no person's About stands against: an import claims none. */
  readonly disclaimedProfiles: readonly string[];
  /** The profiles of the versions this import wrote that a person's About stands against a counting NotAbout, which `profile/What needs review` lists. */
  readonly heldBackProfiles: readonly string[];
}

export { text, textRow, type Row, type TextRow } from "./row-text.js";

/** A folder by its path. */
export interface Folder {
  /** Its files, named by the IRI given, or else by their own. */
  readonly files: Files;
  readonly name: string;
}

export interface LoadedAdapters {
  /** The adapters `cascade-runtime.json` names, loaded into it, by the media type each reads. */
  readonly adapters: AdaptersOf;
  close(): Promise<void>;
}

/** The adapters loaded, by the media type each reads; closing frees each. */
export function adaptersLoaded(
  loaded: readonly LoadedAdapter[],
): LoadedAdapters {
  return {
    adapters: ofMediaType(loaded),
    close: async () => {
      await Promise.allSettled(loaded.map(({ adapter }) => adapter.free()));
    },
  };
}

/** What a pod is opened with. */
export interface Parts {
  readonly vocabulary: Files;
  /** The runtime performing a pod's acts, as N7 names it. */
  readonly performer: string;
  readonly layout: Layout;
  /** The lens `cascade-runtime.json` names. */
  readonly lens: string;
  readonly importers: readonly Importer[];
  /** The matcher's tables: the versions the app keeps from its feeds, and the vocabulary's rule list. */
  readonly tables: Tables;
  readonly newStore: StoreFactory;
  /** What derives the key an encrypted pod's secret opens it with. */
  readonly derive: DeriveKey;
  folder(path: string, iri?: string): Folder;
  /** The files kept beside a pod in a folder, where its `pod.json` is; none keeps no `pod.json`. */
  readonly beside?: (folder: string) => Files;
  /** The export or download at the path, as the files it is in and its name there, or why no path is read. */
  exportAt(path: string): Export | string;
  loadAdapters(): Promise<LoadedAdapters>;
  /** Makes the store every pod keeps beside it (#1124). */
  readonly keepStore: KeepStore;
  /** The file the store of a pod in the folder is kept in between sessions; none keeps it in memory. */
  readonly storeBeside?: (folder: string) => string;
}

/** An export or a download as the importers are given it: the files it is in, and its name there. */
interface Export {
  readonly files: Pick<Files, "read" | "list">;
  readonly name: string;
}

/** A server's base URL as an adapter normalises it: scheme and host lower-cased, every trailing slash removed. */
function normalised(server: string): string {
  const parts = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(server);
  const lowered =
    parts === null
      ? server
      : `${(parts[1] ?? "").toLowerCase()}${(parts[2] ?? "").toLowerCase()}${parts[3] ?? ""}`;
  return lowered.replace(/\/+$/, "");
}

function compared(a: string | undefined, b: string | undefined): number {
  const [x, y] = [a ?? "", b ?? ""];
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Where the vocabulary keeps its queries. */
const QUERIES = "queries/";

/** The medicines in a class are asked of the tables the app holds, beside the verdicts. */
const CLASSES_QUERY = `${QUERIES}tables/medication-classes-through-precise-ingredients.rq`;
const RXNORM_CODE = "https://ns.cascadeprotocol.org/cascade#rxNormCode";
const SELECTED_CODE = "https://ns.cascadeprotocol.org/cascade#userSelectedCode";
const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";

/** A person's results in a panel are asked of the tables the app holds the same way. */
const PANEL_RESULTS_QUERY = `${QUERIES}tables/panel-results.rq`;

const tableQueries = new WeakMap<Files, Map<string, Promise<string>>>();

/** The text of a query of the vocabulary's `tables/` folder, read once. */
function tableQueryText(vocabulary: Files, path: string): Promise<string> {
  const read = tableQueries.get(vocabulary) ?? new Map();
  tableQueries.set(vocabulary, read);
  let found = read.get(path);
  if (found === undefined) {
    found = readText(vocabulary, path);
    read.set(path, found);
    found.catch(() => read.delete(path));
  }
  return found;
}

/** A pod as its `pod.json` says it is, without the engine. */
export interface KeptPod extends Described {
  readonly owner: string;
}

/** The pod `pod.json` in `description` says it is; none when it says nothing. */
export async function keptPod(
  description: Description,
): Promise<KeptPod | undefined> {
  const described = await description.described();
  return described === undefined
    ? undefined
    : { ...described, owner: described.subject };
}

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The Turtle of the owner's About, the claim that `profile` is the pod's subject's by the owner's statement: what
 * `claimProfiles` files for each profile it names, and what the pod API's bring-in files, on its host's session, for a
 * profile the person says is theirs, one at a time.
 */
export function ownerAbout(
  { subject }: { readonly subject: string },
  profile: string,
): string {
  return `@prefix cascade: <${CASCADE}> .
@prefix prov: <${PROV}> .
<${THIS_JUDGMENT}> a cascade:Judgment ;
    cascade:verdict cascade:About ; cascade:subject <${subject}> ; cascade:basis cascade:OwnerStatement ;
    prov:hadMember <${profile}> ; prov:wasAttributedTo <${subject}> ;
    prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:PatientRole ] ] .
<${subject}> a prov:Person .
`;
}

/** A new pod's naming base: `pod://` and a fresh version-4 UUID. */
function newBase(): string {
  return `pod://${randomId().slice(UUID.length)}/`;
}

class OpenPod implements Pod {
  readonly store: StoreCalls;
  readonly refs: PodRefs;
  readonly #kept: KeptStore;
  readonly #parts: Parts;
  readonly #core: CorePod;
  readonly #description: Description | undefined;
  /** The app the pod was opened with, by its package URL; none for a pod no session writes on. */
  readonly #app: string | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  #adapters: Promise<LoadedAdapters> | undefined;
  #closed = false;
  /** Whether `close` was called, from the moment it is: a question asked after it is refused, as every call is. */
  #closing = false;
  #titled: boolean;
  /** While the open's step has not settled, the unheld versions read over the pod as it was before it. */
  #unheldBefore: Promise<readonly string[]> | undefined;
  /** The calls queued or running. */
  #calls = 0;
  /** While the open's step waits for the queue to go idle. */
  #waiting: Waiting | undefined;
  readonly opened: Promise<Opened | undefined>;

  constructor(
    parts: Parts,
    core: CorePod,
    readonly address: string,
    readonly subject: string,
    description: Description | undefined,
    readonly encrypted: boolean,
    titled: boolean,
    kept: KeptStore & { readonly reads: StoreCalls },
    app: string | undefined,
    adopting?: Adopting,
  ) {
    this.#app = app;
    this.store = kept.reads;
    this.refs = podRefs(kept.reads);
    this.#kept = kept;
    this.#titled = titled;
    this.#parts = parts;
    this.#core = core;
    this.#description = description;
    if (adopting === undefined) {
      this.opened = Promise.resolve(undefined);
      return;
    }
    let queued: Promise<Opened | undefined>;
    if (adopting.changed) queued = this.#deferred(adopting);
    else {
      // The check for what is owed is the first call: every call after it waits for it, so that `opened` is settled
      // when the first read returns, where nothing is owed.
      const checking = adopting.owed().then(
        (arrivals) => arrivals.length === 0,
        () => false,
      );
      this.#next(() => checking).catch(() => undefined);
      queued = checking.then((nothing) =>
        nothing || this.#closing ? undefined : this.#deferred(adopting),
      );
    }
    this.opened = queued.finally(() => {
      this.#unheldBefore = undefined;
    });
    this.opened.catch(() => undefined);
  }

  /** The open's step, run once the pod has no call queued or running at a turn of the timers. */
  #deferred(adopting: Adopting): Promise<Opened | undefined> {
    const core = this.#core;
    return new Promise((settle) => {
      const waiting: Waiting = {
        due: false,
        start: () => {
          if (this.#waiting !== waiting) return;
          this.#waiting = undefined;
          clearTimeout(waiting.ceiling);
          if (adopting.changed) {
            const unheld = this.#next(() => core.unheldTableVersions());
            unheld.catch(() => undefined);
            this.#unheldBefore = unheld;
          }
          settle(
            this.#next(async () => {
              const opened = await adopting.open(this.#closing);
              if (opened !== undefined) await core.revision();
              return opened;
            }),
          );
        },
      };
      this.#waiting = waiting;
      setTimeout(() => {
        waiting.due = true;
        if (this.#calls === 0) waiting.start();
      }, 0);
    });
  }

  get owner(): string {
    return this.subject;
  }

  get head(): Head | undefined {
    return this.#core.head;
  }

  get titled(): boolean {
    return this.#titled;
  }

  retitle(title: string): Promise<void> {
    return this.#next(async () => {
      if (title.trim() === "")
        throw new Refusal("a pod's title is not empty or all white space");
      await this.#core.retitle(title);
      await this.#description?.describe({
        address: this.address,
        subject: this.subject,
        title,
        titled: true,
      });
      this.#titled = true;
    });
  }

  look(exported: string | Exported): Promise<readonly ExportSource[]> {
    return this.#next(() => this.#look(exported));
  }

  async import(
    exported: string | Exported,
    options: ImportOptions = {},
  ): Promise<Imported> {
    acceptImportOptions(options);
    return this.#next(
      async () => (await this.#import(exported, options)).imported,
    );
  }

  async connect(
    saved: Exported,
    options: { match?: boolean } = {},
  ): Promise<Done> {
    acceptOptions("pod.connect", options, { match: true });
    return this.#next(() => this.#connect(saved, options));
  }

  /** The connect, made as `call` when it is a session's (U1). */
  async #connect(
    saved: Exported,
    options: { match?: boolean },
    call?: WriteCall,
  ): Promise<Done> {
    const refuse = (why: string) =>
      call === undefined
        ? this.#core.refuse(why)
        : this.#core.refuseCall(why, call);
    let names: string[];
    try {
      names = exportedNames(saved);
    } catch (error) {
      return refuse(failure(error));
    }
    const [name] = names;
    if (names.length !== 1 || name === undefined)
      return refuse(
        `a connect is saved as one folder, not ${names.length === 0 ? "no file" : names.join(" and ")}`,
      );
    const connected = await this.#core.connect(
      new ExportedFiles(saved, name),
      name,
      call,
    );
    if (
      options.match === false ||
      connected.refused !== undefined ||
      connected.activity === undefined
    )
      return connected;
    return {
      ...connected,
      matched: await this.#core.matchWithTheOwed(connected.activity),
    };
  }

  /**
   * `session.import`: the import of `files`, made as the session's call, which leaves its audit record whatever comes of
   * it, and answered as `api/import.schema.json` says.
   */
  async #sessionImport(
    session: Session,
    files: unknown,
    options: unknown,
  ): Promise<ImportAnswer> {
    const given = object(options) ? options : {};
    const call: WriteCall = {
      requestingPerson: session.requestingPerson,
      app: session.app,
      action: "import",
      callId: callIdOf(given["id"]),
      body: await this.#filesBody(files),
    };
    const refuse = async (refused: string): Promise<NotWritten> => {
      await this.#core.refuseCall(refused, call);
      return { written: false, refused };
    };
    const { onProgress, claimProfiles, ...rest } = given;
    const bad =
      options !== undefined && !object(options)
        ? `import's options are an object, not ${shown(options)}`
        : onProgress !== undefined && typeof onProgress !== "function"
          ? `onProgress is a function, told as each part of the import begins, not ${shown(onProgress)}`
          : await bodyRefusal(
              "import",
              asJson({
                files: {},
                ...rest,
                ...(typeof claimProfiles === "function"
                  ? {}
                  : { claimProfiles }),
              }),
            );
    if (bad !== undefined) return refuse(bad);
    if (typeof files !== "string" && !(files instanceof Map))
      return refuse(
        `import takes the files, a Map from each path to its bytes, or in Node the path of a folder or a file, not ${shown(files)}`,
      );
    const unread = files instanceof Map ? badFile(files) : undefined;
    if (unread !== undefined)
      return refuse(
        `import takes each file as its bytes or a Blob, not ${shown(unread.file)} for ${shown(unread.path)}`,
      );
    let claiming = claimProfiles as SessionImportOptions["claimProfiles"];
    if (Array.isArray(claiming)) {
      // A name written as a reference is one, resolved or invalid; any other is a profile's full name.
      const named = claiming.map((name) =>
        parseReference(name) === undefined &&
        !REFERENCE_KINDS.has(/^[a-z-]+/.exec(name)?.[0] ?? "")
          ? name
          : this.refs.resolve(name),
      );
      const invalid = claiming.filter((_, at) => named[at] === undefined);
      if (invalid.length > 0) {
        await this.#core.refuseCall(
          `${invalid.join(", ")} ${invalid.length === 1 ? "is" : "are"} no valid reference`,
          call,
        );
        return { written: false, invalid };
      }
      const other = named.findIndex(
        (one) => typeof one === "object" && one.kind !== "patient-profile",
      );
      if (other >= 0)
        return refuse(
          `${claiming[other]!} is no patient profile: claimProfiles names the profiles the person confirmed are theirs`,
        );
      claiming = named.map((one) => (typeof one === "string" ? one : one!.iri));
    }
    const {
      imported: done,
      profiles,
      unchanged,
    } = await this.#import(
      files as string | Exported,
      {
        ...(rest as Omit<ImportOptions, "claimProfiles" | "onProgress">),
        ...(claiming === undefined ? {} : { claimProfiles: claiming }),
        ...(onProgress === undefined
          ? {}
          : { onProgress: onProgress as ImportOptions["onProgress"] }),
      },
      call,
    );
    if (done.refused !== undefined)
      return { written: false, refused: done.refused };
    return {
      wrote: [...done.wrote],
      ...(done.activity === undefined ? {} : { activity: done.activity }),
      ...(done.matched === undefined
        ? {}
        : { matched: matcherRun(done.matched) }),
      ...(done.changeTimesDropped === undefined
        ? {}
        : { changeTimesDropped: [...done.changeTimesDropped] }),
      ...(done.notCarried === undefined
        ? {}
        : { notCarried: [...done.notCarried] }),
      ...(done.schemaRulesBroken === undefined
        ? {}
        : { schemaRulesBroken: [...done.schemaRulesBroken] }),
      claimedProfiles: [...done.claimedProfiles],
      unclaimedProfiles: [...done.unclaimedProfiles],
      disclaimedProfiles: [...done.disclaimedProfiles],
      heldBackProfiles: [...done.heldBackProfiles],
      profiles: [...profiles],
      unchanged,
    };
  }

  /** `session.connect`: the connect of `files`, made as the session's call, and answered as `api/connect.schema.json` says. */
  async #sessionConnect(
    session: Session,
    files: unknown,
    options: unknown,
  ): Promise<ConnectAnswer> {
    const given = object(options) ? options : {};
    const call: WriteCall = {
      requestingPerson: session.requestingPerson,
      app: session.app,
      action: "connect",
      callId: callIdOf(given["id"]),
      body: files instanceof Map ? await this.#filesBody(files) : undefined,
    };
    const unread = files instanceof Map ? badFile(files) : undefined;
    const bad =
      options !== undefined && !object(options)
        ? `connect's options are an object, not ${shown(options)}`
        : !(files instanceof Map)
          ? `connect takes the files connectFiles saved, a Map from each path to its bytes, not ${shown(files)}`
          : unread !== undefined
            ? `connect takes each file as its bytes or a Blob, not ${shown(unread.file)} for ${shown(unread.path)}`
            : await bodyRefusal("connect", asJson({ files: {}, ...given }));
    if (bad !== undefined) {
      await this.#core.refuseCall(bad, call);
      return { written: false, refused: bad };
    }
    const done = await this.#connect(
      files as Exported,
      given as { match?: boolean },
      call,
    );
    if (done.refused !== undefined)
      return { written: false, refused: done.refused };
    return {
      wrote: [...done.wrote],
      ...(done.activity === undefined ? {} : { activity: done.activity }),
      ...(done.matched === undefined
        ? {}
        : { matched: matcherRun(done.matched) }),
    };
  }

  /**
   * The body of an import or a connect of `files` (U1): none for files that are neither a Map of bytes and Blobs nor a
   * path to them, whose digest is that of no bytes.
   */
  async #filesBody(files: unknown): Promise<string | undefined> {
    if (files instanceof Map)
      return badFile(files) !== undefined
        ? undefined
        : filesBody(
            [...(files as Exported)].map(
              ([path, file]) =>
                [
                  path,
                  async () =>
                    file instanceof Uint8Array
                      ? file
                      : new Uint8Array(await file.arrayBuffer()),
                ] as const,
            ),
          );
    if (typeof files !== "string") return undefined;
    const found = this.#parts.exportAt(files);
    return typeof found === "string"
      ? undefined
      : folderBody(found.files, found.name);
  }

  session(options: { requestingPerson: string | null }): Promise<Session> {
    acceptOptions("pod.session", options, { requestingPerson: true });
    return this.#next(async () => {
      const who = {
        requestingPerson: requestingPersonOf(
          options ?? {},
          this.store.people(),
          this.#app,
          (reference) => this.refs.resolve(reference)?.iri,
        ),
        app: this.#app!,
      };
      const call =
        (name: JsonCall) =>
        (body: never): Promise<never> =>
          this.#next(
            () =>
              writeCall(this.#writing(), session, name, body) as Promise<never>,
          );
      const session: Session = Object.freeze({
        ...who,
        write: {
          enter: call("enter"),
          judge: call("judge"),
          annotate: call("annotate"),
          retract: call("retract"),
        },
        import: (files: unknown, given?: unknown) =>
          this.#next(() => this.#sessionImport(session, files, given)),
        connect: (files: unknown, given?: unknown) =>
          this.#next(() => this.#sessionConnect(session, files, given)),
      });
      return withTurtleWrites(session, {
        enter: (turtle, given) => this.#enter(session, turtle, given),
        judge: (turtle) =>
          this.#next(() =>
            judged(this.#judging(), turtle, session.requestingPerson, session),
          ),
      });
    });
  }

  /** The entry, made on the session as `enterTurtle` says. */
  #enter(
    session: Session,
    turtle: string,
    options: { match?: boolean },
  ): Promise<Done> {
    acceptOptions("enterTurtle", options, { match: true });
    return this.#next(async () => {
      const entry = {
        bytes: new TextEncoder().encode(turtle),
        base: this.address,
        name: "the entry",
      };
      const entered = await this.#core.enter(entry, session.requestingPerson, {
        requestingPerson: session.requestingPerson,
        app: session.app,
        action: "enter",
        callId: await turtleCallId(
          "enter",
          entry.bytes,
          entry.base,
          this.#parts.newStore,
        ),
        body: turtle,
      });
      if (
        options.match === false ||
        entered.refused !== undefined ||
        entered.activity === undefined
      )
        return entered;
      return {
        ...entered,
        matched: await this.#core.matchWithTheOwed(entered.activity),
      };
    });
  }

  checkEntry(turtle: string) {
    return this.#next(async () => {
      const checked = await this.#core.checkEntry({
        bytes: new TextEncoder().encode(turtle),
        base: this.address,
        name: "the entry",
      });
      return checked;
    });
  }

  checkJudgment(turtle: string): Promise<string | undefined> {
    return this.#next(() => checkJudgment(this.#judging(), turtle));
  }

  /** What the JSON writes of a session are made over. */
  #writing(): WriteContext {
    return {
      core: this.#core,
      judging: this.#judging(),
      refs: this.refs,
      store: this.store,
      subject: this.subject,
    };
  }

  /** What files a judgment in this pod, as `judged` takes it. */
  #judging(): Judging {
    return {
      core: this.#core,
      newStore: this.#parts.newStore,
      address: this.address,
      time: clock,
    };
  }

  match(activity?: string): Promise<Done> {
    return this.#next(async () => {
      return this.#core.matchWithTheOwed(activity);
    });
  }

  agreement(): Promise<Agreement[]> {
    return this.#next(() => Promise.resolve(storeAgreement(this.store)));
  }

  medicationClasses(): Promise<TextRow[]> {
    return this.#next(() => this.#medicationClasses());
  }

  panelResults(panel: string): Promise<TextRow[]> {
    return this.#next(() => this.#panelResults(panel));
  }

  joinedBy(): Promise<TextRow[]> {
    return this.#next(() => this.#joinedBy());
  }

  unheldTableVersions(): Promise<readonly string[]> {
    const queued = () => this.#next(() => this.#core.unheldTableVersions());
    return this.#unheldBefore?.catch(queued) ?? queued();
  }

  close(): Promise<void> {
    this.#waiting?.start();
    this.#closing = true;
    return this.#next(async () => {
      this.#closed = true;
      this.#core.close();
      await this.#kept.close?.();
      const loaded = this.#adapters;
      this.#adapters = undefined;
      if (loaded !== undefined) await (await loaded).close();
    });
  }

  /** The call, once every call made before it has finished. */
  #next<T>(call: () => Promise<T>): Promise<T> {
    const deferring = this.#waiting?.due === true;
    const run = (): Promise<T> => {
      const waiting = this.#waiting;
      if (deferring && waiting !== undefined && waiting.ceiling === undefined)
        waiting.ceiling = setTimeout(waiting.start, DEFERRED_AT_MOST_MS);
      return this.#closed
        ? Promise.reject(new Error(`the pod at ${this.address} is closed`))
        : call();
    };
    this.#calls += 1;
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(() => undefined);
    void this.#queue.then(() => {
      this.#calls -= 1;
      const waiting = this.#waiting;
      if (this.#calls === 0 && waiting?.due === true)
        setTimeout(() => {
          if (this.#calls === 0) waiting.start();
        }, 0);
    });
    return next;
  }

  /** The importers' names, as a refusal lists them. */
  #importerNames(): string {
    return (
      this.#parts.importers.map((importer) => importer.name).join(", ") ||
      "none"
    );
  }

  /** The export at the path or in the files the app holds, or why there is none to read. */
  #exportOf(exported: string | Exported): Export | string {
    if (typeof exported === "string") return this.#parts.exportAt(exported);
    let names: string[];
    try {
      names = exportedNames(exported);
    } catch (error) {
      return failure(error);
    }
    const [name] = names;
    if (names.length !== 1 || name === undefined)
      return `no importer of ${this.#importerNames()} reads ${names.length === 0 ? "no file" : names.join(" and ")}`;
    return { files: new ExportedFiles(exported, name), name };
  }

  async #look(exported: string | Exported): Promise<ExportSource[]> {
    const found = this.#exportOf(exported);
    if (typeof found === "string") throw new Error(found);
    const { files, name } = found;
    const shown = typeof exported === "string" ? exported : name;
    let entries: readonly IndexEntry[] | undefined;
    for (const importer of this.#parts.importers) {
      try {
        entries = await importer.index(files, name);
      } catch (error) {
        throw new Error(
          `${importer.name} cannot read ${shown}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      if (entries !== undefined) break;
    }
    if (entries === undefined)
      throw new Error(`no importer of ${this.#importerNames()} reads ${shown}`);
    const { servers, authors } = this.#kept.held.sourcesOf();
    const serversHoldingSubjectsRecords = new Set(
      servers.map((server) => normalised(server)),
    );
    const authorsHoldingSubjectsRecords = new Set(
      authors.map((author) => spaced(author)),
    );
    const sources = new Map<
      string,
      {
        name?: string;
        server?: string;
        records: Map<string, number>;
        sections: Map<string, number>;
        received: Set<string>;
      }
    >();
    for (const entry of entries) {
      const server =
        entry.server === undefined ? undefined : normalised(entry.server);
      const key = JSON.stringify([entry.source ?? null, server ?? null]);
      let source = sources.get(key);
      if (source === undefined) {
        source = {
          ...(entry.source === undefined ? {} : { name: entry.source }),
          ...(server === undefined ? {} : { server }),
          records: new Map(),
          sections: new Map(),
          received: new Set(),
        };
        sources.set(key, source);
      }
      counted(source.records, entry.kind);
      counted(source.sections, entry.section);
      if (entry.received !== undefined) source.received.add(entry.received);
    }
    return [...sources.values()]
      .sort((a, b) => compared(a.name, b.name) || compared(a.server, b.server))
      .map(({ records, sections, received, ...source }) => ({
        ...source,
        records: sorted(records),
        ...(sections.size === 0 ? {} : { sections: sorted(sections) }),
        received: [...received].sort(),
        holdsSubjectsRecords:
          source.server === undefined
            ? source.name !== undefined &&
              authorsHoldingSubjectsRecords.has(spaced(source.name))
            : serversHoldingSubjectsRecords.has(source.server),
      }));
  }

  /**
   * The import, made as `call` when it is a session's (U1), with what only a session's import answers: each profile
   * its versions name, by reference and whether it is claimed, and how many arrivals were unchanged.
   */
  async #import(
    exported: string | Exported,
    options: ImportOptions,
    call?: WriteCall,
  ): Promise<{
    readonly imported: Imported;
    readonly profiles: readonly { ref: string; claimed: boolean }[];
    readonly unchanged: number;
  }> {
    const nothing = {
      claimedProfiles: [],
      unclaimedProfiles: [],
      disclaimedProfiles: [],
      heldBackProfiles: [],
    };
    const found = this.#exportOf(exported);
    if (typeof found === "string")
      return {
        imported: {
          ...(await (call === undefined
            ? this.#core.refuse(found)
            : this.#core.refuseCall(found, call))),
          ...nothing,
        },
        profiles: [],
        unchanged: 0,
      };
    const { onProgress, sourceSchema } = options;
    const { claimProfiles } = options;
    const confirmedBy =
      typeof claimProfiles === "function" ? claimProfiles : undefined;
    const confirmed = new Set(
      typeof claimProfiles === "function" ? [] : claimProfiles,
    );
    // What the import writes holds no judgment, so which profiles are answered now is which are answered once it is
    // written.
    const answered =
      confirmedBy !== undefined || confirmed.size > 0
        ? await timed("pod.profilesTied", async () => this.#profilesAnswered())
        : new Map<string, "About" | "NotAbout">();
    // The import and the judgments that claim its profiles come before the matcher's run, which reads them.
    const done = await (async () => {
      const { profilesNamed, ...filed } = await this.#core.import(
        found.files,
        found.name,
        async () => (await this.#loadedAdapters()).adapters,
        onProgress,
        { ...(sourceSchema === true && { sourceSchema }) },
        call,
      );
      const activity = filed.activity;
      const claimedProfiles: { profile: string; judgment: string }[] = [];
      if (filed.refused !== undefined || activity === undefined)
        return {
          filed,
          activity: undefined,
          matched: undefined,
          claimedProfiles,
        };
      const matching = options.match !== false;
      const named = [...new Set(profilesNamed ?? [])];
      if (confirmedBy !== undefined) {
        const returned: unknown = confirmedBy(Object.freeze([...named]));
        if (!isProfileList(returned))
          throw new TypeError(
            `pod.import options.claimProfiles, a function, returned ${shown(returned)}, not a list of the profile IRIs the person confirmed.`,
          );
        for (const profile of returned) confirmed.add(profile);
      }
      const profiles = named.filter(
        (profile) =>
          confirmed.has(profile) &&
          profile !== this.subject &&
          !answered.has(profile),
      );
      const of = profiles.length + (matching ? 1 : 0);
      if (of > 0) await onProgress?.({ part: "judging", done: 0, of });
      for (const [index, profile] of profiles.entries()) {
        const { judgment } = await timedAside("pod.judge", () =>
          this.#judge(ownerAbout(this, profile)),
        );
        if (judgment !== undefined) claimedProfiles.push({ profile, judgment });
        await onProgress?.({ part: "judging", done: index + 1, of });
      }
      const matched = matching
        ? await timedAside("pod.match", () =>
            this.#core.matchWithTheOwed(activity),
          )
        : undefined;
      return { filed, activity, matched, claimedProfiles };
    })();
    const {
      filed: { unchanged = 0, ...filed },
      activity,
      matched,
      claimedProfiles,
    } = done;
    if (activity === undefined)
      return { imported: { ...filed, ...nothing }, profiles: [], unchanged };
    const { profiles, ...listed } = await this.#profilesOf(activity);
    return {
      imported: {
        ...filed,
        ...(matched === undefined ? {} : { matched }),
        claimedProfiles,
        ...listed,
      },
      profiles,
      unchanged,
    };
  }

  #loadedAdapters(): Promise<LoadedAdapters> {
    if (this.#adapters === undefined) {
      const loading = this.#parts.loadAdapters();
      this.#adapters = loading;
      loading.catch(() => {
        if (this.#adapters === loading) this.#adapters = undefined;
      });
    }
    return this.#adapters;
  }

  /**
   * The patient profiles the import's revisions' versions name, in three lists by what answers them: those no counting
   * About or NotAbout answers; those a counting NotAbout answers; those held back, a person's About standing against a
   * counting NotAbout. Which About stands against which NotAbout is the vocabulary's, read as the reason it leaves a
   * record out, and the runtime decides none of it. Beside them, every one of them by its reference, and whether a
   * counting About says it is the subject's.
   */
  #profilesOf(
    activity: string,
  ): Promise<
    Pick<
      Imported,
      "unclaimedProfiles" | "disclaimedProfiles" | "heldBackProfiles"
    > & { readonly profiles: readonly { ref: string; claimed: boolean }[] }
  > {
    return timed("pod.unclaimedProfiles", async () => {
      const named = this.#kept.held
        .patientsNamedBy(activity)
        .filter((profile) => profile !== this.subject);
      const answered = this.#profilesAnswered();
      const held = new Set(this.#kept.held.heldBackProfiles());
      const profiles = [...named].sort(compared);
      return {
        unclaimedProfiles: profiles.filter((profile) => !answered.has(profile)),
        disclaimedProfiles: profiles.filter(
          (profile) =>
            answered.get(profile) === "NotAbout" && !held.has(profile),
        ),
        heldBackProfiles: profiles.filter((profile) => held.has(profile)),
        profiles: profiles.map((profile) => {
          const ref = this.refs.of(profile);
          if (ref === undefined)
            throw new Error(
              `${profile} is a patient profile the import names, and has no reference`,
            );
          return { ref, claimed: answered.get(profile) === "About" };
        }),
      };
    });
  }

  /**
   * The profiles a judgment that stands ties to the subject or unties, by which, as the store's subject call gives them:
   * one it counts as the subject's is an About's, any other a NotAbout's (M2, M2a).
   */
  #profilesAnswered(): Map<string, "About" | "NotAbout"> {
    const by = new Map<string, "About" | "NotAbout">();
    for (const subject of this.store.subjects() as StoreSubject[])
      for (const { id, counted, judgments } of subject.profiles)
        if (counted) by.set(id, "About");
        else if (
          by.get(id) !== "About" &&
          judgments.some(({ stands }) => stands)
        )
          by.set(id, "NotAbout");
    return by;
  }

  /** An About `claimProfiles` files: on no session, so it leaves no audit record. */
  #judge(turtle: string): Promise<Done> {
    return judged(this.#judging(), turtle);
  }

  /**
   * The query over a dataset of its own, as the core's `selectWithRows` builds one but for the rows it reads: the
   * pod's medication entries, and the rows of the product ingredients and drug classes versions that can join the
   * codes they state, found by those codes, their ingredients and their own precise ingredients (`Tables.reached`). The
   * core finds a row by a code the pod states, which a class seldom is: FDA gives it on an ingredient or a precise
   * ingredient the pod does not state.
   */
  async #medicationClasses(): Promise<TextRow[]> {
    const { vocabulary, newStore, tables } = this.#parts;
    const text = await tableQueryText(vocabulary, CLASSES_QUERY);
    const entries: Triple[] = [];
    const codes = new Set<string>();
    // Each entry as the derived state holds it: its lead and its lifecycle, and each name and code the lead's current
    // version states, the one the source selected and each it carries, a literal read as that RxNorm code's IRI.
    for (const { entry, lead, lifecycle } of this.store.medicationHistory()) {
      const version = iri(`${lead}#current`);
      entries.push(
        [iri(entry), iri(`${CASCADE}leadMember`), iri(lead)],
        [
          iri(lead),
          iri(`${RDF}type`),
          iri(`${CASCADE}PrescribedOrReportedMedication`),
        ],
        [iri(lead), iri(`${PAV}hasCurrentVersion`), version],
      );
      if (lifecycle !== undefined)
        entries.push([
          iri(entry),
          iri(`${CASCADE}statusLifecycle`),
          iri(lifecycle),
        ]);
    }
    for (const {
      lead,
      predicate,
      value,
      literal: asText,
    } of this.store.leadStatements(`${CASCADE}PrescribedOrReportedMedication`, [
      `${CASCADE}drugName`,
      SELECTED_CODE,
      RXNORM_CODE,
    ])) {
      entries.push([
        iri(`${lead}#current`),
        iri(predicate),
        asText ? literal(value) : iri(value),
      ]);
      const code = asText ? codeIri(RXNORM, value) : value;
      if (predicate !== `${CASCADE}drugName` && code.startsWith(RXNORM))
        codes.add(code);
    }
    if (codes.size === 0) return [];
    const union = new Union(newStore());
    await union.add(entries, "urn:cascade:entries");
    for (const { version, rows, description } of await tables.reached([
      ...codes,
    ])) {
      await union.add(rows, version);
      await union.add(description, "urn:cascade:references");
    }
    const { rows } = await union
      .select(text)
      .finally(() => union.store.free?.());
    return rows.map((row) =>
      Object.fromEntries([...row].map(([name, term]) => [name, term.value])),
    );
  }

  /**
   * The query over a dataset of its own: the pod's lab result entries, and the panel's rows and those of the panels
   * nested in it in the panel members versions, which are all the query needs to answer for that panel. It answers for
   * every panel it finds on the way down; the rows kept are the panel's.
   */
  async #panelResults(panel: string): Promise<TextRow[]> {
    const { vocabulary, newStore, tables } = this.#parts;
    const text = await tableQueryText(vocabulary, PANEL_RESULTS_QUERY);
    const entries: Triple[] = [];
    // Each entry whose lead's current version states a test code, with every code it states.
    for (const {
      entry,
      lead,
      value,
      literal: asText,
    } of this.store.leadStatements(undefined, [`${CASCADE}testCode`])) {
      const version = iri(`${lead}#current`);
      entries.push(
        [iri(entry), iri(`${CASCADE}leadMember`), iri(lead)],
        [iri(lead), iri(`${PAV}hasCurrentVersion`), version],
        [
          version,
          iri(`${CASCADE}testCode`),
          asText ? literal(value) : iri(value),
        ],
      );
    }
    if (entries.length === 0) return [];
    const union = new Union(newStore());
    await union.add(entries, "urn:cascade:entries");
    for (const { version, rows, description } of await tables.panelRows(
      panel,
    )) {
      await union.add(rows, version);
      await union.add(description, "urn:cascade:references");
    }
    const { rows } = await union
      .select(text)
      .finally(() => union.store.free?.());
    return rows
      .map((row) =>
        Object.fromEntries([...row].map(([name, term]) => [name, term.value])),
      )
      .filter((row) => row.panel === panel);
  }

  async #joinedBy(): Promise<TextRow[]> {
    return this.store.joinedBy().map(({ entry, used }) => ({
      entry,
      used,
    }));
  }
}

/**
 * The core over the pod's files. `writer`, given for a pod kept in a folder, holds the head the app's tables store kept
 * for it, and each new head is kept there; a pod in memory keeps none.
 */
function coreOver(
  parts: Parts,
  references: References,
  pod: Files,
  address: string,
  subject: string,
  title: string | undefined,
  writer: { readonly head: Head | undefined } | undefined,
  kept: KeptStore,
): CorePod {
  return new CorePod({
    // The pod keeps its store as it closes, not after each step.
    keptStore: async () => ({
      held: kept.held,
      written: (files) => kept.written(files),
      step: (work) => kept.step?.(work) ?? work(),
      missed: () => kept.missed?.(),
    }),
    pod,
    address,
    subject,
    title,
    vocabulary: parts.vocabulary,
    layout: parts.layout,
    newStore: parts.newStore,
    time: clock,
    importers: parts.importers,
    runtime: parts.performer,
    ...(writer?.head === undefined ? {} : { head: writer.head }),
    ...(writer === undefined
      ? {}
      : { keepHead: (kept: Head) => parts.tables.keepHead(address, kept) }),
    references: () => Promise.resolve(references),
  });
}

/** The subjects the files where the layout files the subject state, read without loading the pod's other files. */
async function subjectsFiled(
  files: Files,
  layout: Layout,
  address: string,
  store: Store,
): Promise<string[]> {
  const { file, folder } = layout.place(`${CASCADE}Subject`);
  const paths = file === undefined ? await files.list(folder ?? "") : [file];
  const found = new Set<string>();
  for (const path of paths.filter((path) => layout.loads(path))) {
    const bytes = await files.read(path);
    if (bytes === undefined) continue;
    let triples: readonly Triple[];
    try {
      triples = await store.parse(bytes, address + path);
    } catch (error) {
      throw new Error(`${files.iri}${path} is no Turtle: ${String(error)}`, {
        cause: error,
      });
    }
    for (const [subject, predicate, object] of triples)
      if (predicate.value === TYPE && object.value === `${CASCADE}Subject`)
        found.add(subject.value);
  }
  return [...found];
}

/** The parts with every file of a pod's folder, read through its sealed index, and of what is kept beside it sealed under the key. */
function sealedParts(parts: Parts, index: SealedIndex): Parts {
  const { beside } = parts;
  const { key } = index;
  return {
    ...parts,
    folder: (path, iri) => {
      const folder = parts.folder(path, iri);
      return {
        ...folder,
        files: new EncryptedFiles(folder.files, key, { index }),
      };
    },
    ...(beside === undefined
      ? {}
      : {
          beside: (folder) =>
            new EncryptedFiles(beside(folder), key, { kind: "answers" }),
        }),
  };
}

/**
 * The pod in the folder, or in memory with none. A missing or empty folder, or memory, is a new pod, named from a base
 * of its own and created; a folder holding a pod opens as it is, and is given the app's tables unless `adopt` is false.
 * With `key`, the folder's pod is encrypted under it, and a folder holding only its header and its empty sealed index
 * (`madeNewPod`) is a new pod; its sealed index is the one given, or else opened here, the pod upgraded to 1.3 first
 * when it is an earlier version. Throws `Unopened`,
 * `changed outside the runtime`, when the index does not hold.
 */
export async function openPodWith(
  unsealed: Parts,
  folder?: string,
  options: {
    title?: string;
    adopt?: boolean;
    key?: PodKey;
    index?: SealedIndex;
    /** The app, by its package URL, that every session on the pod writes through. */
    app?: string;
  } = {},
): Promise<Pod> {
  const { key } = options;
  const encrypted = key !== undefined;
  const parts =
    key === undefined || folder === undefined
      ? unsealed
      : sealedParts(
          unsealed,
          options.index ??
            (await SealedIndex.open(unsealed.folder(folder).files, key, {
              laidOut: (path) => unsealed.layout.uses(path),
            })),
        );
  const disk = folder === undefined ? undefined : parts.folder(folder);
  const beside = folder === undefined ? undefined : parts.beside?.(folder);
  const description =
    beside === undefined ? undefined : new Description(beside);
  const card =
    disk === undefined ? undefined : await disk.files.read(parts.layout.card);
  const references = await parts.tables.references();
  if (disk === undefined || folder === undefined || card === undefined) {
    if (disk !== undefined && (await disk.files.list("")).length > 0)
      throw new Error(
        `${folder} holds files but no owner's profile, ${parts.layout.card}: it holds no pod; delete the folder and start again`,
      );
    const address = newBase();
    const subject = randomId();
    const { title } = options;
    const files =
      folder === undefined
        ? new MemoryFiles(address)
        : parts.folder(folder, address).files;
    const kept = await parts.keepStore(
      files,
      address,
      storeBeside(parts, folder, files, address, encrypted),
      storeInputs(parts, references),
    );
    const core = coreOver(
      parts,
      references,
      files,
      address,
      subject,
      title,
      folder === undefined ? undefined : { head: undefined },
      kept,
    );
    const created = await core.create();
    if (created.refused !== undefined)
      throw new Error(`the pod's creation was refused: ${created.refused}`);
    await description?.describe({
      address,
      subject,
      title: title ?? disk?.name ?? "pod",
      titled: title !== undefined,
    });
    if (folder !== undefined)
      await parts.tables.recordOpen(address, shipped(references), disk?.name);
    const pod = new OpenPod(
      parts,
      core,
      address,
      subject,
      description,
      encrypted,
      title !== undefined,
      kept,
      options.app,
    );
    return pod;
  }
  const store = parts.newStore();
  const [stated, described] = await Promise.all([
    podStated(disk.files, parts.layout, store),
    description?.described(),
  ]);
  const { address } = stated;
  const subjects =
    described?.address === address
      ? [described.subject]
      : await subjectsFiled(disk.files, parts.layout, address, store);
  const [subject] = subjects;
  if (subject === undefined || subjects.length > 1)
    throw new Error(`${folder} holds ${subjects.length} subjects, not one`);
  const { title } = stated;
  await description?.describe({
    address,
    subject,
    title: title ?? disk.name,
    titled: title !== undefined,
  });
  const files = parts.folder(folder, address).files;
  const kept = await parts.keepStore(
    files,
    address,
    storeBeside(parts, folder, files, address, encrypted),
    storeInputs(parts, references),
  );
  const core = coreOver(
    parts,
    references,
    files,
    address,
    subject,
    title,
    { head: await parts.tables.headOf(address) },
    kept,
  );
  const pod = new OpenPod(
    parts,
    core,
    address,
    subject,
    description,
    encrypted,
    title !== undefined,
    kept,
    options.app,
    options.adopt === false
      ? undefined
      : await tablesChanged(parts.tables, references, core, address, disk.name),
  );
  return pod;
}

/** Where the store of a pod in a folder is kept between sessions: beside the pod, unless the pod is encrypted. */
function storeBeside(
  parts: Parts,
  folder: string | undefined,
  files: Files,
  address: string,
  encrypted: boolean,
): StoreBeside | undefined {
  const path = folder === undefined ? undefined : parts.storeBeside?.(folder);
  if (path === undefined || encrypted) return undefined;
  return {
    path,
    revision: () => podRevision(files, parts.layout, address),
  };
}

/**
 * The pod's first step, which runs after `openPod` returns: when the app's tables changed since the pod was last
 * opened, or it never was, the open that gives it them (O1, O2), with the versions of a kind it was last opened with;
 * and, whichever the tables, a matcher run for each
 * arrival no run is informed by, which a stop between an arrival and its run leaves, as the store kept beside the pod
 * names them.
 */
async function tablesChanged(
  tables: Tables,
  references: References,
  core: CorePod,
  address: string,
  name: string,
): Promise<Adopting> {
  const current = shipped(references);
  const before = await tables.openedWith(address);
  const changed = !(
    before !== undefined &&
    before.length === current.length &&
    before.every((version, index) => version === current[index])
  );
  if (!changed) await tables.recordName(address, name);
  return {
    changed,
    before:
      !changed || before === undefined
        ? undefined
        : ofKinds(references, before),
    owed: () => core.arrivalsNotTaken(),
    open: async (closing) => {
      let opened: Opened | undefined;
      if (changed) {
        const performed = await core.open(references);
        if (performed.refused === undefined)
          await tables.recordOpen(address, current, name);
        opened = { ...performed, unheld: performed.unheld ?? [] };
      }
      // A pod closed before its first step ran is not matched at its close: the next open finds the arrivals still owed.
      if (closing || opened?.refused !== undefined) return opened;
      const owed = await core.matchTheOwed();
      if (owed.wrote.length === 0 && owed.refused === undefined) return opened;
      return {
        unheld: [],
        ...opened,
        wrote: [...(opened?.wrote ?? []), ...owed.wrote],
        ...(owed.refused === undefined ? {} : { refused: owed.refused }),
      };
    },
  };
}

/**
 * How long calls made after the open's step became due may run ahead of it, from the first of them to start: so an app
 * whose calls always overlap cannot hold the newer tables back for good.
 */
const DEFERRED_AT_MOST_MS = 2000;

/** The open's step, while it waits for the pod's queue to have no call queued or running at a turn of the timers. */
interface Waiting {
  /** Whether the calls made as the open returned have been queued, after which a call made defers the step. */
  due: boolean;
  /** Set once a call made after `due` starts: queues the step then, if the queue has not gone idle by then. */
  ceiling?: ReturnType<typeof setTimeout>;
  /** Queues the step now, once. */
  readonly start: () => void;
}

/** What an `OpenPod` runs as its first step: the open that gives the pod the app's newer tables, and the matches it is owed. */
interface Adopting {
  /** Whether the app's tables changed since the pod was last opened, so that the step is the open that adopts them. */
  readonly changed: boolean;
  /** The versions of a kind the pod was last opened with; none for a pod no app's tables record, or whose tables did not change. */
  readonly before: readonly string[] | undefined;
  /** The arrivals no matcher run is informed by, asked before any call for a pod whose tables did not change. */
  readonly owed: () => Promise<readonly string[]>;
  /** Runs the step, which asks for nothing owed when `closing`; none when the tables had not changed and nothing was owed. */
  readonly open: (closing: boolean) => Promise<Opened | undefined>;
}
