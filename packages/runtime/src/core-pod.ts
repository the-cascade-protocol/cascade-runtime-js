import { ConnectRefused, readConnect } from "@cascade-runtime/fhir-pull";
import {
  type ChangeTimeDropped,
  type NotCarried,
  type SchemaRuleBroken,
  entryChecked,
  fileConnect,
  fileEntry,
  fileExport,
} from "./arrivals.js";
import { counted, countedQuery, timed, timedAside } from "./probe.js";
import type { AdaptersOf, ConvertOptions } from "./adapter.js";
import { manifest, typeIndex } from "./pod-files.js";
import { addLayout, podFiles, podStated } from "./dataset.js";
import type { SamesStillJoined } from "./derive.js";
import { Unopened } from "./encryption.js";
import {
  type Files,
  MemoryFiles,
  readText,
  relative,
  writeAll,
  writeEach,
} from "./files.js";
import { fileCreation, fileJudgment, fileReference } from "./filings.js";
import type { IdsAndTime } from "./ids.js";
import type { ExportDocument, Importer } from "./importer.js";
import { type Kept, KeptMatcherJudgments } from "./kept.js";
import { HashedSet, type KeptSet } from "./kept-set.js";
import { type Layout, SYNC } from "./layout.js";
import {
  matcherView,
  migrateRuleListVersions,
  openWithTables,
  podCodes,
  releaseRetractions,
  runMatcher,
} from "./matcher.js";
import {
  actDescriptionName,
  documentName,
  fileDigest,
  snapshotName,
} from "./names.js";
import { type Act, type ListedFiles, same, StepWrites } from "./pod.js";
import { iri, literal, ntriples, RDF, type Triple, XSD } from "./rdf.js";
import { type References, tableTerms } from "./references.js";
import { Shapes } from "./shapes.js";
import { matcherJudgmentTouched } from "./shown.js";
import {
  type HeldState,
  type KeptStore,
  type OnProgress,
  type WrittenFile,
  Refusal,
  type StepContext,
  type StepFile,
} from "./step.js";
import { type Rows, type StoreFactory, Union } from "./store.js";

const PROV = "http://www.w3.org/ns/prov#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const TYPE = `${RDF}type`;
const MATCHER_VIEW = "matcher view";
/** The vocabulary's question for the arrivals no matcher run is informed by, less its suffix. */
const NOT_TAKEN =
  "queries/questions/pod/Which arrivals has the matcher not taken";
const REVISION = "revision";
const KEPT = "kept";
const STATED = "stated";

/** What a read adds to a union holding the pod's files: derived state, and the files made from it. */
export type DeriveInto = (
  union: Union,
  samesStillJoined: SamesStillJoined,
) => Promise<void>;

export interface CorePodOptions {
  /** The pod's files, named by its address. */
  readonly pod: Files;
  readonly address: string;
  readonly subject: string;
  /** What the pod's manifest takes as its title; none for a pod that was never titled, whose manifest holds no title. */
  readonly title: string | undefined;
  /** The vocabulary, whose queries the matcher runs. */
  readonly vocabulary: Files;
  readonly layout: Layout;
  readonly newStore: StoreFactory;
  readonly time: IdsAndTime;
  /** The importers `cascade-runtime.json` names, in its order. */
  readonly importers: readonly Importer[];
  /** The matcher's tables, read when a step first needs them. */
  readonly references: () => Promise<References>;
  /** The runtime performing the acts, as N7 names it: <repository>/tree/<commit>/. */
  readonly runtime: string;
  /**
   * The writer's last snapshot, which it keeps outside the pod (N14); a writer given none, or one the pod does not hold,
   * is a new writer.
   */
  readonly head?: Head;
  /** Told each new last snapshot once its act is written, to keep it outside the pod; a failure loses only the head. */
  readonly keepHead?: (head: Head) => Promise<void>;
  /**
   * Told of every file a step wrote, in the order written, with the statements of those the runtime wrote from
   * triples, so a store kept beside the pod takes them without reading them back.
   */
  readonly written?: (files: readonly WrittenFile[]) => Promise<void>;
  /** What the pod holds of the records a step names, read from a store kept beside the pod (`StepContext.held`). */
  readonly held?: HeldState;
  /**
   * A store kept beside the pod, made over the pod's files when a step first needs it, when `held` and `written` are not
   * given: a fork or a new writer makes its own over its copy of the files. The matcher then runs over it.
   */
  readonly keptStore?: (pod: Files, address: string) => Promise<KeptStore>;
}

/** A writer's last snapshot: its name and its set hash, and what it keeps of the set it hashed. */
export interface Head {
  readonly snapshot: string;
  readonly setHash: string;
  readonly set?: KeptSet;
}

/** What a step did. */
export interface Performed {
  /** The files new to the pod that it wrote, in the order it wrote them. */
  readonly wrote: readonly string[];
  /** Why the rules refused it; it then wrote no file of the person's. */
  readonly refused?: string;
  /** The import or entry session it made: none for an import of documents the pod already keeps. */
  readonly activity?: string;
  /** The versions the pod names that the tables an open was given do not hold (O2). */
  readonly unheld?: readonly string[];
  /** The files that arrived from another writer, which it wrote but its act did not (S3). */
  readonly arrived?: readonly string[];
  /** The patient profiles the versions of an import's new revisions name, sorted. */
  readonly profilesNamed?: readonly string[];
  /** Each source change time an import's arrival stated and its revision does not carry, being no `xsd:dateTime` that states a time zone from -14:00 to +14:00 or whose instant in UTC is outside the years 0001 to 9999. */
  readonly changeTimesDropped?: readonly ChangeTimeDropped[];
  /** Each place of a document an import brought that its adapter does not carry, as the adapter counted it. */
  readonly notCarried?: readonly NotCarried[];
  /** Each thing a document an import brought breaks of its format's schema, where the import asked for that check. */
  readonly schemaRulesBroken?: readonly SchemaRuleBroken[];
}

/**
 * The pod's files as listed once, each read from the pod once and then held, which holds while the pod is written
 * only through them: a write goes through to the pod, but not one giving a file the bytes it already holds. A file
 * not held is looked for in the pod, so a step never writes over one that reached the pod another way; it is held,
 * but not listed. A step's file whose name fixes its bytes (`FixedByName`) that the listing lacks is not looked for
 * (`lacking`): one that reached the pod after the listing was taken is written over, which its name makes harmless.
 * Every other file is looked for, because another session may have written other bytes to its name since the listing.
 */
class HeldFiles implements ListedFiles {
  readonly #pod: Files;
  readonly #bytes = new Map<string, Uint8Array>();
  #paths: Promise<Set<string>> | undefined;
  /**
   * The paths a `read` found the pod without, and those `lacking` found the listing without, each until it is written,
   * a write fails or the next `lacking` is asked: no write looks for them again, whichever wave of a step it is in.
   */
  readonly #absent = new Set<string>();
  /** The paths of the listing it was sorted from, in code unit order, until one is added. */
  #sorted: { readonly of: Set<string>; readonly paths: string[] } | undefined;
  /** Counts each write that changed a file as it begins and again once it has held or failed. */
  #written = 0;

  constructor(pod: Files) {
    this.#pod = pod;
    if (pod.writeMany !== undefined)
      this.writeMany = (files) => this.#writeChanged(files, writeEach);
    if (pod.writeStep !== undefined)
      this.writeStep = (files) =>
        this.#writeChanged(files, (host, changed) =>
          (host.writeStep as NonNullable<Files["writeStep"]>)(changed),
        );
  }

  get written(): number {
    return this.#written;
  }

  get iri(): string {
    return this.#pod.iri;
  }

  #listed(): Promise<Set<string>> {
    if (this.#paths === undefined) {
      const listing = this.#pod.list("").then((paths) => new Set(paths));
      this.#paths = listing;
      listing.catch(() => {
        if (this.#paths === listing) this.#paths = undefined;
      });
    }
    return this.#paths;
  }

  async #held(path: string): Promise<Uint8Array | undefined> {
    const held = this.#bytes.get(path);
    if (held !== undefined) return held;
    const bytes = await this.#pod.read(path);
    if (bytes === undefined) return undefined;
    this.#bytes.set(path, bytes);
    return bytes;
  }

  async lacking(paths: readonly string[]): Promise<ReadonlySet<string>> {
    const listed = await this.#listed();
    this.#absent.clear();
    const lacking = new Set<string>();
    for (const given of paths) {
      const path = relative(this, given);
      if (listed.has(path) || this.#bytes.has(path)) continue;
      lacking.add(given);
      this.#absent.add(path);
    }
    return lacking;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    const bytes = await this.#held(path);
    if (bytes === undefined) this.#absent.add(path);
    return bytes === undefined ? undefined : new Uint8Array(bytes);
  }

  write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    return this.writeAll([[pathOrIri, bytes]]);
  }

  /**
   * Writes, in one `writeAll` on the pod, each file it does not hold with the same bytes; held once all are written.
   * When the write fails, what is held is dropped and read from the pod again, which may hold some of them.
   */
  writeAll(files: Iterable<readonly [string, Uint8Array]>): Promise<void> {
    return this.#writeChanged(files, writeAll);
  }

  /**
   * As `writeAll`, but the pod is given the files in one `writeMany`, which writes them several at once. It is there
   * only where the pod has one: a pod that takes a batch whole, or none, is given every file of a step in one batch.
   */
  readonly writeMany?: (
    files: Iterable<readonly [string, Uint8Array]>,
  ) => Promise<void>;

  /** A step's files in one `writeStep` of the pod, which keeps them together as its host does (X1); only where the pod has one. */
  readonly writeStep?: (
    files: Iterable<readonly [string, Uint8Array]>,
  ) => Promise<void>;

  async #writeChanged(
    files: Iterable<readonly [string, Uint8Array]>,
    writing: (
      pod: Files,
      changed: readonly (readonly [string, Uint8Array])[],
    ) => Promise<void>,
  ): Promise<void> {
    const changed: [string, Uint8Array][] = [];
    await timedAside("files.absent.recheck", async () => {
      for (const [pathOrIri, bytes] of files) {
        const path = relative(this, pathOrIri);
        counted("files.absent.recheck");
        const absent = this.#absent.has(path);
        if (!absent && !this.#bytes.has(path))
          counted("files.absent.recheck.read");
        const held = absent ? undefined : await this.#held(path);
        if (held === undefined || !same(held, bytes))
          changed.push([path, new Uint8Array(bytes)]);
      }
    });
    if (changed.length === 0) return;
    const listed = await this.#listed();
    this.#written += 1;
    try {
      await writing(this.#pod, changed);
    } catch (error) {
      this.#paths = undefined;
      this.#bytes.clear();
      this.#absent.clear();
      this.#written += 1;
      throw error;
    }
    for (const [path, bytes] of changed) {
      this.#bytes.set(path, bytes);
      this.#absent.delete(path);
      if (!listed.has(path)) this.#sorted = undefined;
      listed.add(path);
    }
    this.#written += 1;
  }

  /** The paths under the folder, found in the sorted listing: those under a folder are contiguous in it. */
  async list(folder: string): Promise<string[]> {
    const prefix = relative(this, folder);
    const listed = await this.#listed();
    if (this.#sorted?.of !== listed)
      this.#sorted = { of: listed, paths: [...listed].sort() };
    const sorted = this.#sorted.paths;
    if (prefix === "") return [...sorted];
    const start = prefix.endsWith("/") ? prefix : `${prefix}/`;
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((sorted[middle] as string) < start) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (end < sorted.length && (sorted[end] as string).startsWith(start))
      end++;
    return sorted.slice(low, end);
  }
}

/** The manifest's line giving the pod's title, which a retitle changes and no answer depends on; a line ends at a newline alone, not at U+2028 or U+2029, which a title may hold. */
const TITLE_LINE =
  /(?<=^|\n)\S+ <http:\/\/purl\.org\/dc\/terms\/title> [^\n]*\n?/g;

/** The manifest's line giving the hash of what its build read (C8), which a read may write again and no answer depends on. */
const INPUTS_HASH_LINE =
  /(?<=^|\n)\S+ <https:\/\/ns\.cascadeprotocol\.org\/cascade#buildInputsHash> [^\n]*\n?/g;

/**
 * The hash of the pod's address, the files it holds but those the build writes, and its manifest's bytes but its title
 * and its build's inputs hash; nothing is parsed. The build adds the title to the pod's union, so a named question that read the manifest's
 * `dct:title` would keep a stale answer after a retitle; none does.
 */
export async function podRevision(
  pod: Files,
  layout: Layout,
  address: string,
): Promise<string> {
  const rebuilt = new Set(layout.rebuilt);
  const listing = new TextEncoder().encode(
    JSON.stringify([
      address,
      (await pod.list("")).filter((path) => !rebuilt.has(path)).sort(),
    ]),
  );
  const written = await pod.read(layout.manifest);
  const manifest =
    written === undefined
      ? new Uint8Array()
      : new TextEncoder().encode(
          new TextDecoder()
            .decode(written)
            .replace(TITLE_LINE, "")
            .replace(INPUTS_HASH_LINE, ""),
        );
  const bytes = new Uint8Array(listing.length + manifest.length);
  bytes.set(listing);
  bytes.set(manifest, listing.length);
  return documentName(bytes);
}

/** What an act's file holds of the chain: its snapshot, the act that generated it, the parents and set hash it names, whether the act is a sync. */
interface ActFile {
  readonly snapshot?: string;
  readonly act?: string;
  readonly parents: readonly string[];
  readonly setHash?: string;
  readonly sync: boolean;
}

/** Reads what the act's file holds of the chain; a file naming no snapshot is not parsed. */
async function actFileOf(
  bytes: Uint8Array,
  base: string,
  newStore: StoreFactory,
): Promise<ActFile> {
  if (!new TextDecoder().decode(bytes).includes("Snapshot"))
    return { parents: [], sync: false };
  const triples = await newStore().parse(bytes, base);
  let snapshot: string | undefined;
  const syncs = new Set<string>();
  for (const [s, p, o] of triples) {
    if (p.value !== TYPE) continue;
    if (o.value === `${CASCADE}Snapshot`) snapshot ??= s.value;
    if (o.value === SYNC) syncs.add(s.value);
  }
  let act: string | undefined;
  let setHash: string | undefined;
  const parents: string[] = [];
  for (const [s, p, o] of triples) {
    if (s.value !== snapshot) continue;
    if (p.value === `${PROV}wasGeneratedBy`) act = o.value;
    if (p.value === `${CASCADE}setHash`) setHash = o.value;
    if (
      p.value === `${CASCADE}firstParentSnapshot` ||
      p.value === `${CASCADE}mergedParentSnapshot`
    )
      parents.push(o.value);
  }
  return {
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(act === undefined ? {} : { act }),
    ...(setHash === undefined ? {} : { setHash }),
    parents,
    sync: act !== undefined && syncs.has(act),
  };
}

/** The act files by the snapshot each holds. */
function bySnapshot(files: Iterable<ActFile>): Map<string, ActFile> {
  const found = new Map<string, ActFile>();
  for (const file of files)
    if (file.snapshot !== undefined) found.set(file.snapshot, file);
  return found;
}

/** The heads among the snapshots the act files hold: those none of them names as a parent, in code point order. */
function headsOf(files: Iterable<ActFile>): string[] {
  const snapshots = new Set<string>();
  const parents = new Set<string>();
  for (const file of files) {
    if (file.snapshot !== undefined) snapshots.add(file.snapshot);
    for (const parent of file.parents) parents.add(parent);
  }
  return [...snapshots]
    .filter((snapshot) => !parents.has(snapshot))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** The snapshot and each it descends from, as far as the snapshots held go. */
function ancestorsOf(
  snapshot: string,
  held: ReadonlyMap<string, ActFile>,
): Set<string> {
  const found = new Set<string>([snapshot]);
  const next = [snapshot];
  for (let at = next.pop(); at !== undefined; at = next.pop())
    for (const parent of held.get(at)?.parents ?? [])
      if (!found.has(parent)) {
        found.add(parent);
        next.push(parent);
      }
  return found;
}

/** The act files, each after those holding its snapshot's parents, else in path order (W1). */
function parentsFirst<
  T extends { readonly path: string; readonly file: ActFile },
>(acts: readonly T[]): T[] {
  const held = new Map(
    acts.flatMap((act) =>
      act.file.snapshot === undefined
        ? []
        : [[act.file.snapshot, act] as const],
    ),
  );
  const placed = new Set<T>();
  const visiting = new Set<T>();
  const ordered: T[] = [];
  for (const start of [...acts].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const stack: [T, number][] = [[start, 0]];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as [T, number];
      const [act, index] = top;
      visiting.add(act);
      if (placed.has(act)) {
        stack.pop();
        continue;
      }
      const parent = held.get(act.file.parents[index] ?? "");
      if (index < act.file.parents.length) {
        top[1] = index + 1;
        if (
          parent !== undefined &&
          !placed.has(parent) &&
          !visiting.has(parent)
        )
          stack.push([parent, 0]);
        continue;
      }
      placed.add(act);
      ordered.push(act);
      stack.pop();
    }
  }
  return ordered;
}

/** A copy of the pod's files, in memory. */
async function copied(pod: Files): Promise<Files> {
  const copy = new MemoryFiles(pod.iri);
  for (const path of await pod.list("")) {
    const bytes = await pod.read(path);
    if (bytes !== undefined) await copy.write(path, bytes);
  }
  return copy;
}

/**
 * A pod over the four interfaces, performing each step of the rules with its inputs: a step writes all it writes or,
 * refused, no file; the manifest and type index are written again after any other.
 */
export class CorePod {
  #options: CorePodOptions;
  /** The pod's files as given, read past what `HeldFiles` holds of them. */
  #references: Promise<References> | undefined;
  #readShapes: Promise<Shapes> | undefined;
  /** What is built of the pod as it stands, by what it is; a step drops it all. */
  #kept = new Map<string, Promise<unknown>>();
  /** The writer's last snapshot, and whether the pod is known to hold it. */
  #head: Head | undefined;
  #headHeld = false;
  /** The set the writer's last act hashed and the files written since, held while no step fails after hashing it. */
  #hashed: HashedSet | undefined;
  /** The answers M7 gives across table versions, kept across steps: what decides each never changes. */
  #keptMatcherJudgments: KeptMatcherJudgments;
  /** What each act file of the pod read or written so far holds of the chain, by path. */
  readonly #chain = new Map<string, ActFile>();
  /** What the act files the step in progress writes hold of the chain, by path, learnt once they are written. */
  #writing = new Map<string, ActFile>();
  /** The store kept beside the pod that `keptStore` made. */
  #besideStore: Promise<KeptStore> | undefined;
  /** Whether a step is being performed, after which the pod builds its dataset again. */
  #performing = false;
  /** Whether the check for arrivals no run is informed by was left to the pod's next step or first read of its build, and not yet made, or made and failed. */
  #owedLeft = false;
  /** Whether a heal made for a read failed: a read makes none after it, so a heal that keeps failing is paid once by the reads of a session. */
  #owedFailedAtRead = false;
  /** The check and the matches it finds, while a step or read triggered them: a trigger that comes meanwhile waits for it. It never rejects. */
  #owedRun: Promise<void> | undefined;
  /** The text of the question for the arrivals no matcher run is informed by, read once. */
  #notTaken: Promise<string> | undefined;

  constructor(options: CorePodOptions) {
    this.#options = { ...options, pod: new HeldFiles(options.pod) };
    this.#keptMatcherJudgments = new KeptMatcherJudgments(options);
    this.#head = options.head;
  }

  get files(): Files {
    return this.#options.pod;
  }

  /**
   * The writer's last snapshot, for it to keep outside the pod (N14) and hand back as `CorePodOptions.head`: the one it
   * was handed until it performs an act, undefined for a new writer.
   */
  get head(): Head | undefined {
    return this.#head;
  }

  /** The union with the pod's files, the type index and manifest or what `derive` adds in their place, and the layout. */
  async #filled(union: Union, derive?: DeriveInto): Promise<Union> {
    const { pod, layout, address } = this.#options;
    await timedAside("core-pod.filled.podFiles", () =>
      podFiles(pod, layout, address, union),
    );
    if (derive !== undefined) await derive(union, this.#samesStillJoined());
    else
      for (const path of layout.rebuilt.filter((path) => layout.loads(path))) {
        const bytes = await pod.read(path);
        if (bytes !== undefined) await union.loadTurtle(bytes, address + path);
      }
    await addLayout(union, layout, address);
    return union;
  }

  /** The pod's revision, as `podRevision` names it. Any step that writes changes it. */
  async revision(): Promise<string> {
    return this.#held(REVISION, () => {
      const { pod, layout, address } = this.#options;
      return podRevision(pod, layout, address);
    });
  }

  /**
   * Sets the title the pod's manifest takes, and writes the manifest again with it. The manifest is outside the set
   * hash, and the revision hashes it but for its title, so no revision or set hash changes.
   */
  async retitle(title: string): Promise<void> {
    this.#options = { ...this.#options, title };
    const { pod, layout, time } = this.#options;
    this.#release();
    const store = this.#options.newStore();
    let at: string | undefined;
    try {
      at = (await podStated(pod, layout, store)).at;
    } finally {
      store.free?.();
    }
    await this.#writeManifest(at ?? time.now());
  }

  /**
   * Writes the pod's manifest and type index (A13, A15): the title, when the pod was written last and by which act,
   * and a type index registering nothing, since no view is written into the pod.
   */
  async #writeManifest(at: string): Promise<void> {
    const { pod, layout, address, title } = this.#options;
    const files: [string, readonly Triple[]][] = [
      [layout.typeIndex, typeIndex(address, layout, new Set())],
      [
        layout.manifest,
        manifest(address + layout.manifest, title, at, this.#head?.snapshot),
      ],
    ];
    // Written whole after every step, so not counted among the lines a step builds.
    await writeAll(
      pod,
      files.map(
        ([path, triples]) =>
          [path, ntriples(triples, undefined, false)] as const,
      ),
    );
  }

  /** Drops what is kept, and frees it. */
  close(): void {
    this.#release();
  }

  /**
   * Drops what is kept, freeing each union once it is made: the pod owns every union it keeps, and a union `dataset`
   * gave is read only until the next step or `close`.
   */
  #release(): void {
    const kept = this.#kept;
    this.#kept = new Map();
    for (const held of kept.values())
      held.then(
        (union) => {
          if (union instanceof Union) union.store.free?.();
        },
        () => undefined,
      );
  }

  /** The pod's creation (A13). */
  create(): Promise<Performed> {
    return this.#step(fileCreation);
  }

  /**
   * An export's or a download's arrival: its documents, as the first importer that reads the path finds them, each
   * converted by the first adapter of its media type that accepts it (A1 to A11, A14). The adapters are asked for only
   * once an importer reads the path. `onProgress` is told as loading the adapter, each conversion and saving begin;
   * `asked.sourceSchema` has each document checked against the schema its format publishes.
   */
  async import(
    exported: Pick<Files, "read" | "list">,
    folder: string,
    adapters: () => Promise<AdaptersOf>,
    onProgress?: OnProgress,
    asked?: Pick<ConvertOptions, "sourceSchema">,
  ): Promise<Performed> {
    const { importers } = this.#options;
    let profilesNamed: readonly string[] = [];
    let changeTimesDropped: readonly ChangeTimeDropped[] = [];
    let notCarried: readonly NotCarried[] = [];
    let schemaRulesBroken: readonly SchemaRuleBroken[] = [];
    const performed = await this.#step(async (context) => {
      let documents: readonly ExportDocument[] | undefined;
      for (const importer of importers) {
        try {
          documents = await timedAside("core-pod.import.documents", () =>
            importer.documents(exported, folder),
          );
        } catch (error) {
          throw new Refusal(
            `${folder}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (documents !== undefined) break;
      }
      if (documents === undefined)
        throw new Refusal(
          `no importer of ${importers.map((importer) => importer.name).join(", ") || "none"} reads ${folder}`,
        );
      const filed = await timedAside("arrivals.fileExport", () =>
        fileExport(
          context,
          documents,
          async () => {
            await onProgress?.({ part: "loading the adapter" });
            return timedAside("core-pod.import.adapters", adapters);
          },
          onProgress,
          asked,
        ),
      );
      profilesNamed = filed.patients;
      changeTimesDropped = filed.changeTimesDropped;
      notCarried = filed.notCarried;
      schemaRulesBroken = filed.schemaRulesBroken;
      await onProgress?.({ part: "saving" });
      return filed.activity;
    }, "import");
    return performed.refused === undefined
      ? {
          ...performed,
          profilesNamed,
          ...(changeTimesDropped.length === 0 ? {} : { changeTimesDropped }),
          ...(notCarried.length === 0 ? {} : { notCarried }),
          ...(schemaRulesBroken.length === 0 ? {} : { schemaRulesBroken }),
        }
      : performed;
  }

  /** A connect to a server, as the folder of the files saves it (A16, A14). */
  connect(saved: Pick<Files, "read">, folder: string): Promise<Performed> {
    return this.#step(async (context) => {
      let reported;
      try {
        reported = await readConnect(saved, folder);
      } catch (error) {
        if (!(error instanceof ConnectRefused)) throw error;
        throw new Refusal(`${folder}: ${error.message}`);
      }
      return fileConnect(context, reported);
    });
  }

  /**
   * An entry (A12), refused where its statements break the vocabulary's shapes. One that names no recorder is recorded
   * by `recorder`, whoever runs the pod as the app says: the subject unless it says another.
   */
  enter(
    entry: StepFile,
    recorder: string = this.#options.subject,
  ): Promise<Performed> {
    return this.#step(async (context) =>
      fileEntry(context, entry, await this.#shapes(), recorder),
    );
  }

  /** What `enter` would say to `entry`, without writing anything: why it is refused, or its statements and the vocabulary's labels. */
  async checkEntry(entry: StepFile) {
    return entryChecked(
      { newStore: this.#options.newStore, time: this.#options.time },
      entry,
      await this.#shapes(),
    );
  }

  /**
   * A person's judgment, note or retraction, filed as N16 keeps it (N10). One whose act names no recorder
   * (`cascade:EntererRole`) is recorded by `recorder`, whoever runs the pod as the app says: the subject unless it
   * says another.
   */
  judge(
    judgment: StepFile,
    recorder: string = this.#options.subject,
  ): Promise<Performed> {
    return this.#step(
      (context) =>
        fileJudgment(
          context,
          judgment,
          // The store is read only for a judgment that names the documents its members were shown from.
          { shownFrom: (members) => this.shownFrom(members) },
          () => this.#shapes(),
          recorder,
        ),
      "judge",
    );
  }

  /**
   * Refuses another writer's files that replace or retract a matcher's judgment (N16), one of the pod's or one among
   * the files arriving; reads nothing when no arriving file in a judgment's folder or a retraction's folder says so.
   * Only a writer that went around its runtime files one, so a replacement placed outside those folders, or one whose
   * matcher's judgment arrives in a later call, is not caught. One refused file refuses the whole receive, which writes
   * nothing, and every later receive from that writer meets the same file.
   */
  async #refuseMatcherJudgmentsTouched(
    layout: Layout,
    arriving: readonly (readonly [string, Uint8Array])[],
    address: string,
    newStore: StoreFactory,
  ): Promise<void> {
    const folders = [
      layout.find(`${CASCADE}Judgment`)?.folder,
      layout.find(`${PROV}Activity`, [`${PROV}invalidated`])?.folder,
    ].flatMap((folder) => folder ?? []);
    const decoder = new TextDecoder();
    const files = arriving.filter(([path]) =>
      folders.some((folder) => path.startsWith(folder)),
    );
    if (
      !files.some(([, bytes]) =>
        /replaces|invalidated/.test(decoder.decode(bytes)),
      )
    )
      return;
    const parsed = await Promise.all(
      files.map(async ([path, bytes]) =>
        newStore().parse(bytes, address + path),
      ),
    );
    const matchers = new Set(
      parsed.flatMap((triples) =>
        triples.flatMap(([s, p]) =>
          p.value === `${CASCADE}matcherRule` ? [s.value] : [],
        ),
      ),
    );
    const read = { select: (query: string) => this.selectStated(query) };
    for (const [at, triples] of parsed.entries())
      for (const subject of new Set(
        triples.flatMap(([s, p]) =>
          p.value === "http://purl.org/dc/terms/replaces" ||
          p.value === `${PROV}invalidated`
            ? [s.value]
            : [],
        ),
      )) {
        const refused = await matcherJudgmentTouched(
          read,
          triples,
          subject,
          matchers,
        );
        if (refused !== undefined)
          throw new Refusal(
            `${files[at]?.[0] ?? ""} is refused, and with it every file of this receive: ${refused}. It came from a writer that went around its runtime: remove it on the sending device, or file a Same or a Different over the records instead`,
          );
      }
  }

  /** A step refused before the pod is given its inputs: it writes nothing. */
  refuse(why: string): Promise<Performed> {
    return this.#step(() => Promise.reject(new Refusal(why)));
  }

  /** A reference version's arrival. */
  reference(version: string): Promise<Performed> {
    return this.#step(async (context) =>
      fileReference(context, await this.#tables(), version),
    );
  }

  /**
   * The pod opened with the tables (O1, O2), which it matches with from then on: first, when the rule list version it
   * adopts, or one that version revises, declares a rule wrong, the rule list version migration (N15), an act of its
   * own, then the open's matcher run.
   */
  async open(tables: References): Promise<Performed> {
    const migrated = await this.#migrated(tables, true);
    let unheld: readonly string[] = [];
    const performed = await this.#step(async (context) => {
      const opened = await openWithTables(context, tables);
      unheld = opened.unheld;
      this.#references = Promise.resolve(tables);
      return opened.activity;
    });
    return {
      ...performed,
      wrote: [...(migrated?.wrote ?? []), ...performed.wrote],
      ...(unheld.length === 0 ? {} : { unheld }),
    };
  }

  /**
   * A matcher run taking the import or entry session given, or the records a sync brought, or, given none, a recheck
   * (M7): first, as at an open, the rule list version migration, when the pod's current rule list version or one it
   * revises declares a rule wrong (N15).
   */
  async match(activity?: string): Promise<Performed> {
    return this.#matched(activity, true);
  }

  /** `match`, which, when `asking` is false, does not first ask what is owed: the run of what is owed is made so. */
  async #matched(
    activity: string | undefined,
    asking: boolean,
  ): Promise<Performed> {
    const tables = await this.#tables();
    const migrated = await this.#migrated(tables, false, asking);
    const performed = await this.#step(
      (context) => runMatcher(context, tables, activity),
      "match",
      asking,
    );
    return migrated === undefined
      ? performed
      : { ...performed, wrote: [...migrated.wrote, ...performed.wrote] };
  }

  /**
   * The arrivals no matcher run is informed by, oldest first, as `pod/Which arrivals has the matcher not taken` gives
   * them.
   * Nothing is written, and no matcher is made.
   */
  async arrivalsNotTaken(): Promise<string[]> {
    await this.#askedWhatIsOwed(true);
    return this.#arrivalsNotTaken();
  }

  /**
   * `arrivalsNotTaken`, which does not first ask what is owed: the run of what is owed asks it so.
   */
  async #arrivalsNotTaken(): Promise<string[]> {
    const query = await this.#notTakenAsked();
    const { rows } = await this.selectWithoutTheOwed(query);
    return rows.flatMap((row) => row.get("arrival")?.value ?? []);
  }

  /** The question of the arrivals not taken, read once. */
  #notTakenAsked(): Promise<string> {
    const asking = (this.#notTaken ??= readText(
      this.#options.vocabulary,
      `${NOT_TAKEN}.rq`,
    ));
    asking.catch(() => {
      if (this.#notTaken === asking) this.#notTaken = undefined;
    });
    return asking;
  }

  /**
   * A matcher run for each arrival the matcher has not taken but `besides`, oldest first, each its own step: what a
   * stop between an arrival and its run left undone. A run the rules refuse leaves its arrival owed and does not stop
   * the others; the first refusal is given.
   */
  async matchTheOwed(besides?: string): Promise<Performed> {
    await this.#owedRun;
    this.#owedLeft = false;
    return this.#matchedEach(await this.arrivalsNotTaken(), besides);
  }

  /**
   * The arrivals owed that can be named with no build: none, which leaves the check to the pod's next step or first read
   * of its build.
   */
  arrivalsOwedWithoutABuild(): Promise<string[] | undefined> {
    this.#owedLeft = true;
    return Promise.resolve(undefined);
  }

  /**
   * `matchTheOwed` for a pod nothing has built yet: where the database beside the pod holds the pod as it stands, the
   * arrivals it names are matched now; where it does not, nothing is built for the question, and the pod asks it at
   * its next step or the first time something reads its build, which it is needed for then.
   */
  async matchTheOwedWithoutABuild(): Promise<Performed> {
    await this.#owedRun;
    const arrivals = await this.arrivalsOwedWithoutABuild();
    if (arrivals === undefined) return { wrote: [] };
    this.#owedLeft = false;
    return this.#matchedEach(arrivals);
  }

  /**
   * Asks what is owed, and matches it, if it was left for the first step or build and none has asked it since, or the
   * last asking failed: a refusal is not made again by a read or step, and is told by the next run of the matcher, which
   * asks again, if the rules refuse it again. A failure at a read is made again by a step or `match`, never by a read. A trigger that comes while the matches are made waits for them. What fails here does not fail the step
   * or read that triggered it, which goes on over the pod as it stands.
   */
  async #askedWhatIsOwed(forRead = false): Promise<void> {
    if (this.#performing) return;
    if (this.#owedRun === undefined) {
      if (!this.#owedLeft || (forRead && this.#owedFailedAtRead)) return;
      this.#owedLeft = false;
      const run = this.#matchedWhatIsOwed(forRead).finally(() => {
        if (this.#owedRun === run) this.#owedRun = undefined;
      });
      this.#owedRun = run;
    }
    await this.#owedRun;
  }

  /** The matches the pod is owed, made without asking again; a failure leaves the check for the next trigger. */
  async #matchedWhatIsOwed(forRead: boolean): Promise<void> {
    try {
      await this.#matchedEach(await this.#arrivalsNotTaken(), undefined, false);
    } catch {
      this.#owedLeft = true;
      if (forRead) this.#owedFailedAtRead = true;
    }
  }

  async #matchedEach(
    arrivals: readonly string[],
    besides?: string,
    asking = true,
  ): Promise<Performed> {
    const wrote: string[] = [];
    let refused: string | undefined;
    for (const arrival of new Set(arrivals)) {
      if (arrival === besides) continue;
      const performed = await this.#matched(arrival, asking);
      wrote.push(...performed.wrote);
      refused ??= performed.refused;
    }
    return refused === undefined ? { wrote } : { wrote, refused };
  }

  /**
   * `match`, after the matcher runs of the arrivals it has not taken but the activity given: as a pod's app has its
   * runs, which are made as a call of its own after each import, entry session and connect, so a stop between the two
   * is made good by the next run. The activity's own run is made though an owed one is refused. The files written by
   * all of them, the refusal of the first that is refused.
   */
  async matchWithTheOwed(activity?: string): Promise<Performed> {
    const owed = await this.matchTheOwed(activity);
    const performed = await this.match(activity);
    const refused = owed.refused ?? performed.refused;
    const wrote =
      owed.wrote.length === 0
        ? performed.wrote
        : [...owed.wrote, ...performed.wrote];
    return refused === undefined ? { wrote } : { wrote, refused };
  }

  /**
   * Another writer's files arriving (S1 to S4): each file it holds that the pod lacks, in a folder the layout gives by
   * solid:instanceContainer but the views', is written in W1's order, the stored documents' bytes first, then the other
   * files of the set, then the act files, parents first. A sync is written last whenever the pod holds an act, other
   * than a sync, whose snapshot is no ancestor of the writer's last, naming each such act; with none, a writer that
   * then holds one head takes it as its last snapshot, as git fast-forwards. What it writes depends on what the pod
   * holds, never on what this call wrote, so a call that stops partway and is made again writes the same sync. Only
   * the files that arrived and the act files not read before are read. Then, when the pod's current rule list version
   * or one it revises declares a rule wrong, the rule list version migration, an act of its own (N15); a writer with no
   * tables to read has none. A file that replaces or retracts a matcher's judgment (N16) refuses the whole receive,
   * which writes nothing; one placed outside the judgment folders, or whose matcher's judgment arrives in a later call,
   * is not caught, as only a writer that went around its runtime makes one.
   */
  async receive(other: Pick<Files, "list" | "read">): Promise<Performed> {
    const arrived: string[] = [];
    let fastForward: Head | undefined;
    const performed = await this.#step(
      async ({ pod, layout, time, writes, newStore }) => {
        const held = new Set(await pod.list(""));
        const stored: [string, Uint8Array][] = [];
        const others: [string, Uint8Array][] = [];
        const acts: { path: string; bytes: Uint8Array; file: ActFile }[] = [];
        for (const path of await other.list("")) {
          if (
            held.has(path) ||
            !(layout.inSnapshotSet(path) || layout.inSyncsFolder(path))
          )
            continue;
          const bytes = await other.read(path);
          if (bytes === undefined) continue;
          if (layout.inActFolder(path))
            acts.push({
              path,
              bytes,
              file: await actFileOf(bytes, pod.iri + path, newStore),
            });
          else
            (layout.inStoredBytes(path) ? stored : others).push([path, bytes]);
        }
        stored.sort(([a], [b]) => (a < b ? -1 : 1));
        others.sort(([a], [b]) => (a < b ? -1 : 1));
        await this.#refuseMatcherJudgmentsTouched(
          layout,
          others,
          pod.iri,
          newStore,
        );
        for (const [path, bytes] of [
          ...stored,
          ...others,
          ...parentsFirst(acts).map(
            ({ path, bytes }) => [path, bytes] as const,
          ),
        ]) {
          writes.arrive(path, bytes);
          arrived.push(path);
        }
        for (const { path, file } of acts) this.#writing.set(path, file);
        const chain = await this.#chainHeld();
        const snapshots = bySnapshot(chain);
        const head =
          this.#head !== undefined && snapshots.has(this.#head.snapshot)
            ? this.#head.snapshot
            : undefined;
        const merged =
          head === undefined ? new Set<string>() : ancestorsOf(head, snapshots);
        const unmerged = new Set(
          chain.flatMap(({ snapshot, act, sync }) =>
            snapshot === undefined ||
            act === undefined ||
            sync ||
            merged.has(snapshot)
              ? []
              : [act],
          ),
        );
        if (unmerged.size === 0) {
          const heads = headsOf(chain);
          const setHash = snapshots.get(heads[0] ?? "")?.setHash;
          if (heads.length === 1 && heads[0] !== head && setHash !== undefined)
            fastForward = { snapshot: heads[0] as string, setHash };
          return undefined;
        }
        const name = time.newId();
        const sync = iri(name);
        writes.act({
          name,
          path: layout.place(SYNC).path(name),
          triples: [
            [sync, iri(TYPE), iri(`${PROV}Activity`)],
            [sync, iri(TYPE), iri(SYNC)],
            [
              sync,
              iri(`${PROV}startedAtTime`),
              literal(time.now(), `${XSD}dateTime`),
            ],
            ...[...unmerged]
              .sort()
              .map((act): Triple => [
                sync,
                iri(`${PROV}wasInformedBy`),
                iri(act),
              ]),
          ],
        });
        return name;
      },
    );
    if (performed.refused !== undefined) return performed;
    if (fastForward !== undefined) {
      const hashed = await this.#hashedSet(new Map());
      this.#hashed = hashed;
      fastForward = { ...fastForward, set: await hashed.kept() };
      this.#head = fastForward;
      this.#headHeld = true;
      await this.#options.keepHead?.(fastForward).catch(() => undefined);
    }
    const tables = await this.#tables().catch(() => undefined);
    const migrated =
      tables === undefined ? undefined : await this.#migrated(tables, false);
    return migrated === undefined
      ? { ...performed, arrived }
      : {
          ...performed,
          arrived,
          wrote: [...performed.wrote, ...migrated.wrote],
        };
  }

  /**
   * What every act file the pod holds, and every one the step in progress writes, holds of the chain. Only act files
   * not read before are read.
   */
  async #chainHeld(): Promise<ActFile[]> {
    const { pod, layout, newStore } = this.#options;
    for (const path of await pod.list("")) {
      if (
        this.#chain.has(path) ||
        this.#writing.has(path) ||
        !layout.inActFolder(path)
      )
        continue;
      const bytes = await pod.read(path);
      if (bytes !== undefined)
        this.#chain.set(path, await actFileOf(bytes, pod.iri + path, newStore));
    }
    return [...this.#chain.values(), ...this.#writing.values()];
  }

  /**
   * The rule list version migration (N15), a step of its own, when it has a retraction to write. Finding none reads the
   * matcher's view the step after it reads, and writes nothing.
   */
  async #migrated(
    tables: References,
    opening: boolean,
    asking = true,
  ): Promise<Performed | undefined> {
    const retractions = await releaseRetractions(
      () => this.#heldState(),
      { select: (query) => this.selectStated(query) },
      tables,
      opening,
    );
    if (retractions.length === 0) return undefined;
    return this.#step(
      async (context) => migrateRuleListVersions(context, retractions),
      "other",
      asking,
    );
  }

  /** The query's rows over the pod as the matcher reads it: its RDF files but the manifest and type index, and the everyday lens's derived state. */
  async select(query: string): Promise<Rows> {
    await this.#askedWhatIsOwed(true);
    return this.selectWithoutTheOwed(query);
  }

  /** `select`, which does not first make the matches the pod is owed: for a question the matches cannot change. */
  async selectWithoutTheOwed(query: string): Promise<Rows> {
    countedQuery("core-pod.matcherSelect", query);
    return timed("core-pod.matcherSelect", async () =>
      (await this.#matcherView()).select(query),
    );
  }

  /** The kinds of finding for review the vocabulary names, which an Acknowledged may answer. */
  async findingKinds(): Promise<ReadonlySet<string>> {
    const { vocabulary, newStore } = this.#options;
    return (await tableTerms(vocabulary, newStore)).findingKinds;
  }

  /**
   * The query's rows over the pod's RDF files but the manifest and type index, with nothing derived: the vocabulary is not
   * read. The files are read into a store once, kept until the next step, which may change them.
   */
  async selectStated(query: string): Promise<Rows> {
    for (;;) {
      const held = this.#held(STATED, async () => {
        const { pod, layout, address, newStore } = this.#options;
        const union = new Union(newStore());
        try {
          await timedAside("core-pod.selectStated.podFiles", () =>
            podFiles(pod, layout, address, union),
          );
        } catch (error) {
          union.store.free?.();
          throw error;
        }
        return union;
      });
      const union = await held;
      if (this.#kept.get(STATED) === held) return union.select(query);
    }
  }

  /**
   * The query's rows over a dataset of its own, the pod's files, what `derive` adds and the layout, with the current version of each series of the kind added as the matcher adds it: the rows
   * the pod's codes find and the descriptions. It writes nothing, and no row reaches a held dataset, a question's
   * dataset or an answer.
   */
  async selectWithRows(
    query: string,
    kind: string,
    derive?: DeriveInto,
  ): Promise<Rows> {
    await this.#askedWhatIsOwed(true);
    const { vocabulary, newStore } = this.#options;
    const [union, references, terms] = await Promise.all([
      this.#filled(new Union(newStore()), derive),
      this.#tables(),
      tableTerms(vocabulary, newStore),
    ]);
    const find = { codes: await podCodes(union, terms), terms };
    for (const series of references.seriesOfKind(kind)) {
      const version = references.fallback(series);
      await union.add(await references.rows(version, find), version);
      await union.add(
        [...references.description(version), ...references.description(series)],
        "urn:cascade:references",
      );
    }
    try {
      return await union.select(query);
    } finally {
      union.store.free?.();
    }
  }

  /** The matcher's view: the pod's files and the matcher lens's derived state, read and derived, kept until a step. */
  async #matcherView(): Promise<Union> {
    return this.#held(MATCHER_VIEW, () =>
      timed("core-pod.matcherView", () =>
        matcherView(this.#options, this.#samesStillJoined()),
      ),
    );
  }

  /** Takes the matcher's view out of what the pod keeps and frees its store. */
  async #releaseMatcherView(): Promise<void> {
    const held = this.#kept.get(MATCHER_VIEW) as Promise<Union> | undefined;
    if (held === undefined) return;
    this.#kept.delete(MATCHER_VIEW);
    (await held.catch(() => undefined))?.store.free?.();
  }

  /** What is kept under the key, or what `make` builds, kept until a step unless it fails. */
  #held<T>(key: string, make: () => Promise<T>): Promise<T> {
    const kept = this.#kept;
    const found = kept.get(key) as Promise<T> | undefined;
    if (found !== undefined) return found;
    const making = make();
    kept.set(key, making);
    making.catch(() => {
      if (kept.get(key) === making) kept.delete(key);
    });
    return making;
  }

  /**
   * Of each member that is a record with a current version, or a revision, the documents its current revision, or it,
   * was derived from, as the store kept beside the pod gives them.
   */
  async shownFrom(
    members: readonly string[],
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    return (await this.#heldState()).shownFrom(members);
  }

  /** What the store kept beside the pod holds: every pod keeps one (#1124). */
  async #heldState(): Promise<HeldState> {
    const held = this.#options.held ?? (await this.#keptStore())?.held;
    if (held === undefined)
      throw new Error(
        "the pod reads its derived state from the store kept beside it: open the pod with a store (`keptStore`)",
      );
    return held;
  }

  /** The store `keptStore` makes, made once. */
  #keptStore(): Promise<KeptStore | undefined> {
    const { keptStore, held, pod, address } = this.#options;
    if (keptStore === undefined || held !== undefined)
      return Promise.resolve(undefined);
    const making = (this.#besideStore ??= keptStore(pod, address));
    making.catch(() => {
      if (this.#besideStore === making) this.#besideStore = undefined;
    });
    return making;
  }

  /** A pod that stands where this one does, over a copy of its files, with its own time, keeping nothing beside the pod. */
  async fork(time: IdsAndTime): Promise<CorePod> {
    const options: {
      -readonly [K in keyof CorePodOptions]: CorePodOptions[K];
    } = { ...this.#options };
    const fork = new CorePod({
      ...options,
      pod: await copied(this.#options.pod),
      time,
    });
    fork.#references = this.#references;
    fork.#keptMatcherJudgments = this.#keptMatcherJudgments;
    fork.#head = this.#head;
    fork.#headHeld = this.#headHeld;
    fork.#hashed = this.#hashed?.copy();
    for (const [path, file] of this.#chain) fork.#chain.set(path, file);
    if (this.#readShapes !== undefined) fork.#holdShapes(this.#readShapes);
    return fork;
  }

  /** A second writer of the pod: over a copy of its files, with no snapshot of its own, a new writer (N14). */
  async newWriter(): Promise<CorePod> {
    const writer = new CorePod({
      ...this.#options,
      pod: await copied(this.#options.pod),
      head: undefined,
      keepHead: undefined,
    });
    writer.#references = this.#references;
    writer.#hashed = this.#hashed?.copy();
    for (const [path, file] of this.#chain) writer.#chain.set(path, file);
    if (this.#readShapes !== undefined) writer.#holdShapes(this.#readShapes);
    return writer;
  }

  #tables(): Promise<References> {
    this.#references ??= this.#options.references();
    return this.#references;
  }

  /**
   * The Sames M7 leaves as they were across a table version, over the tables the pod is read with: found once a step for
   * every union read under a lens that reads them, each holding the same files.
   */
  #samesStillJoined(): SamesStillJoined {
    return async (union) =>
      (
        await this.#held(KEPT, () =>
          this.#keptMatcherJudgments.of(union, () => this.#tables()),
        )
      ).triples;
  }

  /**
   * The current table versions the pod names that its tables do not hold, of each series a matcher Same used another
   * version of: the Same counts on where a device holds the version and its rows join the members, and not here (M7).
   * Read over the matcher's view.
   */
  async unheldTableVersions(): Promise<readonly string[]> {
    let kept = this.#kept.get(KEPT) as Promise<Kept> | undefined;
    if (kept === undefined) {
      await this.#matcherView();
      kept = this.#kept.get(KEPT) as Promise<Kept> | undefined;
    }
    return (await kept)?.unheld ?? [];
  }

  /** The vocabulary's shapes, read once for the pod. */
  vocabularyShapes(): Promise<Shapes> {
    return this.#shapes();
  }

  #shapes(): Promise<Shapes> {
    return (
      this.#readShapes ??
      this.#holdShapes(
        Shapes.read(this.#options.vocabulary, this.#options.newStore),
      )
    );
  }

  /** Holds a read of the shapes until it fails, so a failed read is tried again. */
  #holdShapes(reading: Promise<Shapes>): Promise<Shapes> {
    this.#readShapes = reading;
    reading.catch(() => {
      if (this.#readShapes === reading) this.#readShapes = undefined;
    });
    return reading;
  }

  async #step(
    perform: (context: StepContext) => Promise<string | void>,
    kind = "other",
    /** Whether to first make the matches the pod is owed, which the step that makes them does not. */
    asking = true,
  ): Promise<Performed> {
    if (asking) await this.#askedWhatIsOwed();
    const options = this.#options;
    const at = options.time.now();
    const kept = await this.#keptStore();
    const held = options.held ?? kept?.held;
    const written =
      options.written ??
      (kept === undefined
        ? undefined
        : (files: readonly WrittenFile[]) => kept.written(files));
    const writes = new StepWrites();
    let performed: Performed;
    try {
      this.#performing = true;
      const activity = await timedAside("core-pod.step.perform", () =>
        perform({
          address: options.address,
          subject: options.subject,
          pod: options.pod,
          time: options.time,
          writes,
          newStore: options.newStore,
          layout: options.layout,
          vocabulary: options.vocabulary,
          ...(this.#head === undefined
            ? {}
            : { lastSnapshot: this.#head.snapshot }),
          matcherView: () => this.#matcherView(),
          releaseMatcherView: () => this.#releaseMatcherView(),
          keptDataset: () => Promise.resolve(undefined),
          selectStated: (query) => this.selectStated(query),
          ...(held === undefined ? {} : { held }),
        }),
      ).finally(async () => {
        this.#performing = false;
        await this.#releaseMatcherView();
      });
      let head: Head | undefined;
      let hashed: { readonly set: HashedSet; readonly act: string } | undefined;
      const wrote = await timedAside("core-pod.step.commit", () =>
        writes.commit(options.pod, (act, fresh, arrived) =>
          timedAside("core-pod.step.finished", async () => {
            const finished = await this.#finished(act, fresh, arrived);
            head = finished.head;
            hashed = { set: finished.hashed, act: act.path };
            return finished.triples;
          }),
        ),
      );
      for (const [path, file] of this.#writing) this.#chain.set(path, file);
      if (written !== undefined && writes.committed.length > 0) {
        const stated = writes.stated;
        await written(
          writes.committed.map((path) => {
            const triples = stated.get(path);
            return triples === undefined ? { path } : { path, triples };
          }),
        );
      }
      if (head !== undefined) {
        this.#head = head;
        this.#headHeld = true;
        const kept = await timedAside("core-pod.step.keptAfter", () =>
          this.#keptAfter(hashed),
        );
        if (kept !== undefined) this.#head = head = { ...head, set: kept };
        await options.keepHead?.(head).catch(() => undefined);
      }
      performed =
        typeof activity === "string" ? { wrote, activity } : { wrote };
    } catch (error) {
      if (!(error instanceof Refusal) || error instanceof Unopened) throw error;
      performed = { wrote: [], refused: error.message };
    } finally {
      this.#release();
      this.#writing = new Map();
    }
    // A refused step, and an import of documents the pod keeps already, changed nothing, so the manifest stays as it is.
    if (
      performed.refused !== undefined ||
      (kind === "import" && writes.committed.length === 0)
    )
      return performed;
    await timedAside(`core-pod.step.manifest:${kind}`, () =>
      this.#writeManifest(at),
    );
    return performed;
  }

  /**
   * What an act's file holds beside its description: the runtime that performed it (N7) and its snapshot (N14), chained
   * to the writer's last. A writer with none, or whose last the pod does not hold, is a new writer, whose snapshot merges
   * every head the pod holds; a sync's merges every head the pod holds but its first parent (S3). The set hash is over
   * every file of the set the pod holds once the step's other files are written; the snapshot names only the files of
   * the set the act wrote, its own among them unless a sync's, which is outside the set.
   */
  async #finished(
    act: Act,
    fresh: readonly (readonly [string, Uint8Array])[],
    arrived: ReadonlySet<string>,
  ): Promise<{
    readonly triples: Triple[];
    readonly head: Head;
    readonly hashed: HashedSet;
  }> {
    const { layout, runtime } = this.#options;
    const written = new Map(fresh);
    const hashed = await this.#hashedSet(written, act.path);
    const hash = await hashed.setHash();
    const sync = act.triples.some(
      ([, p, o]) => p.value === TYPE && o.value === SYNC,
    );
    let first = this.#head;
    let merged: string[] = [];
    if (first === undefined || !this.#headHeld || sync) {
      const chain = await this.#chainHeld();
      const snapshots = bySnapshot(chain);
      if (first !== undefined && !snapshots.has(first.snapshot))
        first = undefined;
      const heads = headsOf(chain);
      merged =
        first === undefined
          ? heads
          : sync
            ? heads.filter((head) => head !== first?.snapshot)
            : [];
    }
    const agent = iri(runtime);
    const description: Triple[] = [
      ...act.triples,
      [iri(act.name), iri(`${PROV}wasAssociatedWith`), agent],
      [agent, iri(TYPE), iri(`${PROV}SoftwareAgent`)],
    ];
    const snapshot = await snapshotName({
      act: act.name,
      description: await actDescriptionName(description),
      ...(first === undefined ? {} : { firstParent: first.snapshot }),
      mergedParents: merged,
      setHash: hash,
    });
    const node = iri(snapshot);
    this.#writing.set(act.path, {
      snapshot,
      act: act.name,
      parents: [...(first === undefined ? [] : [first.snapshot]), ...merged],
      setHash: hash,
      sync,
    });
    const added = [...written.keys(), act.path].filter(
      (path) => !arrived.has(path) && layout.inSnapshotSet(path),
    );
    return {
      head: { snapshot, setHash: hash },
      hashed,
      triples: [
        ...description.slice(act.triples.length),
        [node, iri(TYPE), iri(`${CASCADE}Snapshot`)],
        [node, iri(`${PROV}wasGeneratedBy`), iri(act.name)],
        ...(first === undefined
          ? []
          : [
              [
                node,
                iri(`${CASCADE}firstParentSnapshot`),
                iri(first.snapshot),
              ] as Triple,
            ]),
        ...merged.map((parent): Triple => [
          node,
          iri(`${CASCADE}mergedParentSnapshot`),
          iri(parent),
        ]),
        [node, iri(`${CASCADE}setHash`), literal(hash)],
        ...added.map((path): Triple => [
          node,
          iri(`${CASCADE}fileAddedToSet`),
          literal(path),
        ]),
      ],
    };
  }

  /**
   * The set the writer has hashed, with every file of the set the pod lists, and each written, but the one `leaving`,
   * multiplied in once. It starts from the one held across steps, else from the one kept beside the writer's head when
   * the pod lists exactly its files, else, as for a new writer or when the pod no longer holds a file of it, from every
   * file read. It is held again only once the step that hashed it is written.
   */
  async #hashedSet(
    written: ReadonlyMap<string, Uint8Array>,
    leaving?: string,
  ): Promise<HashedSet> {
    const { pod, layout } = this.#options;
    const listing = await pod.list("");
    const inSet = (path: string) =>
      path !== leaving && layout.inSnapshotSet(path);
    const kept = this.#head?.set;
    const held =
      this.#hashed ??
      (kept === undefined
        ? undefined
        : await HashedSet.ofKept(kept, new Set(listing.filter(inSet))));
    this.#hashed = undefined;
    const paths = [...listing, ...written.keys()];
    const missing = held?.missing(paths, inSet);
    const digests = async (paths: Iterable<string>) => {
      const files = new Map<string, Uint8Array>();
      for (const path of paths)
        files.set(path, await this.#digestOf(path, written));
      return files;
    };
    if (held === undefined || missing === undefined)
      return HashedSet.of(await digests(new Set(paths.filter(inSet))));
    await held.add(await digests(missing));
    return held;
  }

  /**
   * What the writer keeps of the set its act hashed, with the act's own file once written unless a sync's; held from
   * then on. When the act's file cannot be read back, nothing is held or kept, and the next act hashes the whole set.
   */
  async #keptAfter(
    hashed: { readonly set: HashedSet; readonly act: string } | undefined,
  ): Promise<KeptSet | undefined> {
    if (hashed === undefined) return undefined;
    const { set, act } = hashed;
    try {
      if (this.#options.layout.inSnapshotSet(act))
        await set.add([[act, await this.#digestOf(act, new Map())]]);
      const kept = await set.kept();
      this.#hashed = set;
      return kept;
    } catch {
      return undefined;
    }
  }

  /** The SHA-256 of the file's bytes, as written or as the pod holds them. */
  async #digestOf(
    path: string,
    written: ReadonlyMap<string, Uint8Array>,
  ): Promise<Uint8Array> {
    const bytes = written.get(path) ?? (await this.#options.pod.read(path));
    if (bytes === undefined) throw new Error(`${path} is listed but not held`);
    return fileDigest(bytes);
  }
}
