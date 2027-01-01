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
import {
  aMillisecondLater,
  type WriteCall,
  type WriteOutcome,
  WRITE_AUDIT_RECORD,
  writeAuditRecord,
} from "./audit.js";
import { counted, timedAside } from "./probe.js";
import type { AdaptersOf, ConvertOptions } from "./adapter.js";
import { manifest, typeIndex } from "./pod-files.js";
import { podStated } from "./dataset.js";
import { Unopened } from "./encryption.js";
import {
  Abandoned,
  type Files,
  MemoryFiles,
  relative,
  writeAll,
  writeEach,
} from "./files.js";
import {
  fileCreation,
  fileJudgment,
  fileMessage,
  fileReference,
} from "./filings.js";
import type { IdsAndTime } from "./ids.js";
import type { ExportDocument, ImportGiven, Importer } from "./importer.js";
import { HashedSet, type KeptSet } from "./kept-set.js";
import { type Layout, SYNC } from "./layout.js";
import {
  migrateRuleListVersions,
  openWithTables,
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
import { judgmentsIn, matcherJudgmentTouched } from "./shown.js";
import {
  type HeldState,
  type KeptStore,
  type OnProgress,
  Refusal,
  type StepContext,
  type StepFile,
} from "./step.js";
import { type StoreFactory } from "./store.js";

const PROV = "http://www.w3.org/ns/prov#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const TYPE = `${RDF}type`;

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
   * The store kept beside the pod, made over the pod's files when a step or read first needs it, which is told of every
   * file a step writes and which the matcher runs over. A fork or a new writer makes its own over its copy of the files.
   */
  readonly keptStore: (
    pod: Files,
    address: string,
    layout: Layout,
  ) => Promise<KeptStore>;
}

/** A writer's last snapshot: its name and its set hash, and what it keeps of the set it hashed. */
export interface Head {
  readonly snapshot: string;
  readonly setHash: string;
  readonly set?: KeptSet;
  /** The path of the act file that holds the snapshot, which the writer reads to see the pod holds it; none in a head kept without it. */
  readonly act?: string;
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
  /** Why the store kept beside the pod could not be kept after the step, which stands: the next open makes it again. */
  readonly notKept?: string;
  /** The path of the audit record a write call's step left after itself (U1), which `wrote` does not list. */
  readonly audited?: string;
  /** What a JSON write answered, with the full name of each reference in the answer that names a thing the pod holds. */
  readonly answered?: {
    readonly answer: Readonly<Record<string, unknown>>;
    readonly named: Readonly<Record<string, string>>;
  };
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
    if (pod.together !== undefined)
      this.together = (run) =>
        (pod.together as NonNullable<Files["together"]>)(run);
    if (pod.settle !== undefined)
      this.settle = () => (pod.settle as NonNullable<Files["settle"]>)();
    if (pod.writeStep !== undefined)
      this.writeStep = (files) =>
        this.#writeChanged(files, (host, changed) =>
          (host.writeStep as NonNullable<Files["writeStep"]>)(changed),
        );
  }

  get written(): number {
    return this.#written;
  }

  /** Drops what is held of the pod's files and its listing, to be read again: after writes the pod did not keep. */
  forget(): void {
    this.#paths = undefined;
    this.#bytes.clear();
    this.#absent.clear();
    this.#sorted = undefined;
    this.#written += 2;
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

  /** One commit of the pod's own record of its files for all `run` writes; only where the pod keeps one. */
  readonly together?: <T>(run: () => Promise<T>) => Promise<T>;

  /** The pod's own record of its files made whole at the end of a session; only where the pod keeps one. */
  readonly settle?: () => Promise<void>;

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

const NOT_TOGETHER =
  "this pod keeps no sealed index, so it cannot commit several acts together: write them one at a time";

/** The manifest's line giving the pod's title, which a retitle changes and no answer depends on; a line ends at a newline alone, not at U+2028 or U+2029, which a title may hold. */
const TITLE_LINE =
  /(?<=^|\n)\S+ <http:\/\/purl\.org\/dc\/terms\/title> [^\n]*\n?/g;

/**
 * The hash of the pod's address, the files it loads but the type index and the manifest, and the manifest's bytes but its
 * title, which a retitle changes and nothing the store keeps depends on; nothing is parsed.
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
      (await pod.list(""))
        .filter((path) => layout.loads(path) && !rebuilt.has(path))
        .sort(),
    ]),
  );
  const written = await pod.read(layout.manifest);
  const manifest =
    written === undefined
      ? new Uint8Array()
      : new TextEncoder().encode(
          new TextDecoder().decode(written).replace(TITLE_LINE, ""),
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
  /** The pod's revision as it stands, read once; a step drops it. */
  #revision: Promise<string> | undefined;
  /** The writer's last snapshot, and whether the pod is known to hold it. */
  #head: Head | undefined;
  #headHeld = false;
  /** The set the writer's last act hashed and the files written since, held while no step fails after hashing it. */
  #hashed: HashedSet | undefined;
  /** What each act file of the pod read or written so far holds of the chain, by path. */
  readonly #chain = new Map<string, ActFile>();
  /** How many calls that commit once are running: only the outermost one's commit can be refused. */
  #calls = 0;
  /** When the call in progress last took a step that is no audit record, which its audit record's manifest says it was written at. */
  #callAt: string | undefined;
  /** What the act files the step in progress writes hold of the chain, by path, learnt once they are written. */
  #writing = new Map<string, ActFile>();
  /** The store kept beside the pod that `keptStore` made. */
  #besideStore: Promise<KeptStore> | undefined;

  constructor(options: CorePodOptions) {
    this.#options = { ...options, pod: new HeldFiles(options.pod) };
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

  /** The pod's revision, as `podRevision` names it. Any step that writes changes it. */
  async revision(): Promise<string> {
    if (this.#revision === undefined) {
      const { pod, layout, address } = this.#options;
      const reading = podRevision(pod, layout, address);
      this.#revision = reading;
      reading.catch(() => {
        if (this.#revision === reading) this.#revision = undefined;
      });
    }
    return this.#revision;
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
      [layout.typeIndex, typeIndex(address, layout)],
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

  /** Drops what is kept. */
  #release(): void {
    this.#revision = undefined;
  }

  /** The pod's creation (A13). */
  create(): Promise<Performed> {
    return this.#step(fileCreation);
  }

  /**
   * An export's or a download's arrival: its documents, as the one importer that reads the path finds them, each
   * converted by the first adapter of its media type that accepts it (A1 to A11, A14). The adapters are asked for only
   * once an importer reads the path. Every importer is asked: a path more than one reads is refused, naming them, so
   * that no file one of them reads is passed over unsaid. `onProgress` is told as loading the adapter, each conversion and saving begin;
   * `asked.sourceSchema` has each document checked against the schema its format publishes. Made as `call`, it leaves
   * the call's audit record after it, done or refused, naming the import and each document it kept. `given` is what the
   * importer is told of a file that does not say it itself.
   */
  import(
    exported: Pick<Files, "read" | "list">,
    folder: string,
    adapters: () => Promise<AdaptersOf>,
    onProgress?: OnProgress,
    asked?: Pick<ConvertOptions, "sourceSchema">,
    call?: WriteCall,
    given?: ImportGiven,
  ): Promise<Performed> {
    return this.#together(() =>
      this.#import(exported, folder, adapters, onProgress, asked, call, given),
    );
  }

  async #import(
    exported: Pick<Files, "read" | "list">,
    folder: string,
    adapters: () => Promise<AdaptersOf>,
    onProgress?: OnProgress,
    asked?: Pick<ConvertOptions, "sourceSchema">,
    call?: WriteCall,
    given?: ImportGiven,
  ): Promise<Performed> {
    const { importers } = this.#options;
    let kept: readonly string[] = [];
    let profilesNamed: readonly string[] = [];
    let changeTimesDropped: readonly ChangeTimeDropped[] = [];
    let notCarried: readonly NotCarried[] = [];
    let schemaRulesBroken: readonly SchemaRuleBroken[] = [];
    const performed = await this.#step(async (context) => {
      const read: { name: string; documents: readonly ExportDocument[] }[] = [];
      for (const importer of importers) {
        let found: readonly ExportDocument[] | undefined;
        try {
          found = await timedAside("core-pod.import.documents", () =>
            importer.documents(exported, folder, given),
          );
        } catch (error) {
          throw new Refusal(
            `${folder}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (found !== undefined)
          read.push({ name: importer.name, documents: found });
      }
      const [first, ...others] = read;
      if (first === undefined)
        throw new Refusal(
          `no importer of ${importers.map((importer) => importer.name).join(", ") || "none"} reads ${folder}`,
        );
      if (others.length > 0)
        throw new Refusal(
          `${folder} holds files that ${read
            .map(({ name }) => name)
            .join(
              " and ",
            )} each read, and an import reads one kind of export: nothing is imported`,
        );
      const { documents } = first;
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
      kept = filed.documents;
      profilesNamed = filed.patients;
      changeTimesDropped = filed.changeTimesDropped;
      notCarried = filed.notCarried;
      schemaRulesBroken = filed.schemaRulesBroken;
      await onProgress?.({ part: "saving" });
      return filed.activity;
    }, "import");
    const done: Performed =
      performed.refused === undefined
        ? {
            ...performed,
            profilesNamed,
            ...(changeTimesDropped.length === 0 ? {} : { changeTimesDropped }),
            ...(notCarried.length === 0 ? {} : { notCarried }),
            ...(schemaRulesBroken.length === 0 ? {} : { schemaRulesBroken }),
          }
        : performed;
    return call === undefined
      ? done
      : this.#audited(done, call, {
          action: "import",
          entities: done.activity === undefined ? [] : [done.activity, ...kept],
        });
  }

  /**
   * A connect to a server, as the folder of the files saves it (A16, A14). Made as `call`, it leaves the call's audit
   * record after it, done or refused, naming the connect.
   */
  connect(
    saved: Pick<Files, "read">,
    folder: string,
    call?: WriteCall,
  ): Promise<Performed> {
    return this.#together(() => this.#connect(saved, folder, call));
  }

  async #connect(
    saved: Pick<Files, "read">,
    folder: string,
    call?: WriteCall,
  ): Promise<Performed> {
    const performed = await this.#step(async (context) => {
      let reported;
      try {
        reported = await readConnect(saved, folder);
      } catch (error) {
        if (!(error instanceof ConnectRefused)) throw error;
        throw new Refusal(`${folder}: ${error.message}`);
      }
      return fileConnect(context, reported);
    });
    return call === undefined
      ? performed
      : this.#audited(performed, call, {
          action: "connect",
          entities:
            performed.activity === undefined ? [] : [performed.activity],
        });
  }

  /**
   * An entry (A12), refused where its statements break the vocabulary's shapes. One that names no recorder is recorded
   * by `recorder`, whoever runs the pod as the app says: the subject unless it says another; with `null` no one is recorded as asking, and an entry that
   * names no recorder is refused. Made as `call`, it leaves the call's audit record after it, done or refused.
   */
  enter(
    entry: StepFile,
    recorder: string | null = this.#options.subject,
    call?: WriteCall,
  ): Promise<Performed> {
    return this.#together(() => this.#enter(entry, recorder, call));
  }

  async #enter(
    entry: StepFile,
    recorder: string | null,
    call?: WriteCall,
  ): Promise<Performed> {
    let revised: readonly string[] = [];
    const performed = await this.#step(async (context) => {
      const filed = await fileEntry(
        context,
        entry,
        await this.#shapes(),
        recorder,
      );
      revised = filed.revised;
      return filed.session;
    });
    return call === undefined
      ? performed
      : this.#audited(performed, call, { action: "enter", entities: revised });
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
   * says another; with `null`, one that names no recorder is refused. Made as `call`, it leaves the call's audit record after it, done or refused, naming what it filed, a
   * retry's too, by the call that files its kind.
   */
  judge(
    judgment: StepFile,
    recorder: string | null = this.#options.subject,
    call?: WriteCall,
  ): Promise<Performed> {
    return this.#together(() => this.#judge(judgment, recorder, call));
  }

  async #judge(
    judgment: StepFile,
    recorder: string | null,
    call?: WriteCall,
  ): Promise<Performed> {
    let filed: WriteOutcome | undefined;
    const performed = await this.#step(async (context) => {
      const { filed: thing, action } = await fileJudgment(
        context,
        judgment,
        // The store is read only for a judgment that names the documents its members were shown from.
        { shownFrom: (members) => this.shownFrom(members) },
        () => this.#shapes(),
        recorder,
      );
      filed = { action, entities: [thing] };
    }, "judge");
    return call === undefined
      ? performed
      : this.#audited(
          performed,
          call,
          filed ?? { action: call.action, entities: [] },
        );
  }

  /** Whether the pod keeps a sealed index, which `atomically` needs. */
  get commitsTogether(): boolean {
    return this.#options.pod.together !== undefined;
  }

  /**
   * `run`, whose calls (`enter`, `judge`, `refuseCall` and the others) are committed together or not at all: a stop at
   * any point leaves the pod holding all of what `run` wrote or none of it. A run that throws, whatever it throws, leaves
   * the pod, its store and this writer as they were, and the error is thrown again as it was. Refused where the pod keeps
   * no sealed index, which is what makes the commit one.
   */
  async atomically<T>(run: () => Promise<T>): Promise<T> {
    const held = this.#options.pod as unknown as HeldFiles;
    if (held.together === undefined) throw new Refusal(NOT_TOGETHER);
    const kept = await this.#keptStore();
    let thrown: { readonly error: unknown } | undefined;
    const abandoning = async (): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        thrown = { error };
        throw error instanceof Abandoned
          ? error
          : new Abandoned("the run threw", error);
      }
    };
    try {
      return await this.#together(() =>
        kept.step === undefined ? abandoning() : kept.step(abandoning),
      );
    } catch (error) {
      if (thrown !== undefined) {
        held.forget();
        throw thrown.error;
      }
      throw error;
    }
  }

  /**
   * A message of a conversation, kept under the name its input gives it (A22). It is no act (N14) and no write call, so
   * it leaves no snapshot and no audit record (U1).
   */
  keep(message: StepFile): Promise<Performed> {
    return this.#step(async (context) => {
      await fileMessage(context, message);
    }, "keep");
  }

  /** A write call refused before the pod was given its input: it writes nothing but its audit record. */
  refuseCall(why: string, call: WriteCall): Promise<Performed> {
    return this.#together(() =>
      this.#audited({ wrote: [], refused: why }, call, {
        action: call.action,
        entities: [],
      }),
    );
  }

  /**
   * A write call that retries one made already, the same call, id and body: it writes nothing but its own audit record,
   * which succeeded and names `entities`, what the first call wrote (U1).
   */
  retryCall(call: WriteCall, entities: readonly string[]): Promise<Performed> {
    return this.#together(() =>
      this.#audited({ wrote: [] }, call, {
        action: call.action,
        entities,
      }),
    );
  }

  /**
   * `run` with one commit of the pod's sealed index for all it writes, where the pod keeps such an index: a step's files
   * and its manifest, and a write call's step, audit record and manifests, so that a stop leaves the whole of what `run`
   * wrote or none of it.
   */
  #together<T>(run: () => Promise<T>): Promise<T> {
    const { pod } = this.#options;
    if (pod.together === undefined) return run();
    if (this.#calls > 0) return pod.together(run);
    return this.#committed(pod.together.bind(pod), run);
  }

  /**
   * The outermost call: the writer's head and the acts it holds are moved by its steps before the pod's commit, which
   * can be refused. On any throw they are put back, the acts to be read again from the pod, so that none names an act
   * the pod does not hold. When `run` finished and the commit was refused (a `Refusal`), what it wrote is gone and the
   * head is as it was. When the commit threw any other error, it may have landed (a name that could not be flushed after
   * its link), so the head is dropped, and the next act reads the pod's heads and chains from them. When `run` threw, the
   * pod's commit still made what the steps before the throw wrote, and its refusal is not seen here: the head stays as it
   * was only if the pod still has it as a head, else it is read again at the next act.
   */
  async #committed<T>(
    together: NonNullable<Files["together"]>,
    run: () => Promise<T>,
  ): Promise<T> {
    const [head, headHeld] = [this.#head, this.#headHeld];
    let ran = false;
    this.#calls += 1;
    this.#callAt = undefined;
    try {
      return await together(async () => {
        const result = await run();
        ran = true;
        return result;
      });
    } catch (error) {
      this.#hashed = undefined;
      this.#chain.clear();
      this.#revision = undefined;
      if (!ran) await this.#headAfterThrow(head, headHeld);
      else if (error instanceof Refusal) {
        // Only a refusal says the commit did not stand.
        this.#head = head;
        this.#headHeld = headHeld;
      } else {
        this.#head = undefined;
        this.#headHeld = false;
      }
      throw error;
    } finally {
      this.#calls -= 1;
    }
  }

  /** Puts the head back where a call that threw found it if the pod still has it as a head; else the next act reads the pod's heads. */
  async #headAfterThrow(head: Head | undefined, held: boolean): Promise<void> {
    const heads = await this.#chainHeld().then(
      headsOf,
      () => undefined as string[] | undefined,
    );
    if (head !== undefined && heads?.includes(head.snapshot) === true) {
      this.#head = head;
      this.#headHeld = held;
    } else {
      this.#head = undefined;
      this.#headHeld = false;
    }
  }

  /** `performed`, and the audit record of the call it was, written after every file of its step (U1, W1). */
  async #audited(
    performed: Performed,
    call: WriteCall,
    outcome: WriteOutcome,
  ): Promise<Performed> {
    const audited = await this.#audit(
      call,
      performed.refused === undefined
        ? outcome
        : { ...outcome, refused: performed.refused },
    );
    return { ...performed, audited };
  }

  /**
   * Writes the call's audit record, a step that is no act (N14), and gives its path. It is recorded now, by the pod's
   * clock, unless the pod holds a record of a call alike in every input at that instant: then a millisecond after that
   * one, so each call has a record of its own (N17).
   */
  async #audit(call: WriteCall, outcome: WriteOutcome): Promise<string> {
    const { layout, time, runtime, subject, pod } = this.#options;
    const placement = layout.place(WRITE_AUDIT_RECORD);
    for (let recorded = time.now(); ; recorded = aMillisecondLater(recorded)) {
      const { name, triples } = await writeAuditRecord(call, outcome, {
        recorded,
        observer: runtime,
        patient: subject,
      });
      const path = placement.path(name);
      if ((await pod.read(path)) !== undefined) continue;
      const written = await this.#step(async (context) => {
        context.writes.add(path, triples);
      }, "audit");
      if (written.refused !== undefined)
        throw new Error(`the audit record was refused: ${written.refused}`);
      return path;
    }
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
    const read = {
      statedOf: (subjects: readonly string[]) => this.statedOf(subjects),
    };
    for (const [at, triples] of parsed.entries()) {
      const judgments = judgmentsIn(triples);
      for (const subject of new Set(
        triples.flatMap(([s, p]) =>
          (p.value === "http://purl.org/dc/terms/replaces" &&
            judgments.has(s.value)) ||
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
    return this.#match(activity, false);
  }

  /** `match`; with `owedOnly`, of an act a run has taken already, only the records something was said of since (M1). */
  async #match(
    activity: string | undefined,
    owedOnly: boolean,
  ): Promise<Performed> {
    const tables = await this.#tables();
    const migrated = await this.#migrated(tables, false);
    const performed = await this.#step(
      (context) => runMatcher(context, tables, activity, owedOnly),
      "match",
    );
    return migrated === undefined
      ? performed
      : { ...performed, wrote: [...migrated.wrote, ...performed.wrote] };
  }

  /**
   * The arrivals the matcher has not taken, oldest first, as the store kept beside the pod gives them (M1): those no
   * matcher run is informed by, and those with records of which something was said since, of whose they are.
   * Nothing is written, and no matcher is made.
   */
  async arrivalsNotTaken(): Promise<string[]> {
    return [...(await this.#heldState()).notTaken()];
  }

  /**
   * A matcher run for each arrival the matcher has not taken but `besides`, oldest first, each its own step: what a
   * stop between an arrival and its run left undone, and what a person claimed after that run, of which it takes only
   * the records that is said of. A run the rules refuse leaves its arrival owed and does not stop
   * the others; the first refusal is given.
   */
  async matchTheOwed(besides?: string): Promise<Performed> {
    const wrote: string[] = [];
    let refused: string | undefined;
    for (const arrival of new Set(await this.arrivalsNotTaken())) {
      if (arrival === besides) continue;
      const performed = await this.#match(arrival, true);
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
          if (
            heads.length === 1 &&
            heads[0] !== head &&
            setHash !== undefined
          ) {
            const act = [...this.#chain].find(
              ([, file]) => file.snapshot === heads[0],
            )?.[0];
            fastForward = {
              snapshot: heads[0] as string,
              setHash,
              ...(act === undefined ? {} : { act }),
            };
          }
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
  ): Promise<Performed | undefined> {
    const retractions = await releaseRetractions(
      () => this.#heldState(),
      tables,
      opening,
    );
    if (retractions.length === 0) return undefined;
    return this.#step(
      async (context) => migrateRuleListVersions(context, retractions),
      "other",
    );
  }

  /** The kinds of finding for review the vocabulary names, which an Acknowledged may answer. */
  async findingKinds(): Promise<ReadonlySet<string>> {
    const { vocabulary, newStore } = this.#options;
    return (await tableTerms(vocabulary, newStore)).findingKinds;
  }

  /** What the pod's files state of these subjects, IRIs, as the store kept beside the pod holds them. */
  async statedOf(subjects: readonly string[]): Promise<readonly Triple[]> {
    return (await this.#heldState()).statedOf(subjects);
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

  /** Each record's current version, the ladder's pick (C2), as the store kept beside the pod gives it. */
  async currentOf(
    records: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    return (await this.#heldState()).currentOf(records);
  }

  /** What the store kept beside the pod holds: every pod keeps one (#1124). */
  async #heldState(): Promise<HeldState> {
    return (await this.#keptStore()).held;
  }

  /** The store `keptStore` makes, made once. */
  #keptStore(): Promise<KeptStore> {
    const { keptStore, pod, address, layout } = this.#options;
    const making = (this.#besideStore ??= keptStore(pod, address, layout));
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
   * The current table versions the pod names that its tables do not hold, of each series a matcher Same used another
   * version of: the Same counts on where a device holds the version and its rows join the members, and not here (M7).
   * Read from the store kept beside the pod.
   */
  async unheldTableVersions(): Promise<readonly string[]> {
    const references = await this.#tables();
    return (await this.#heldState())
      .namedOverUsed()
      .filter((version) => references.seriesOf(version) === undefined);
  }

  /** The vocabulary's shapes, read once for the pod. */
  vocabularyShapes(): Promise<Shapes> {
    return this.#shapes();
  }

  /**
   * Reads what the first write of a session reads and keeps: the vocabulary's shapes, and the tables' rows a matcher run
   * finds by code. Meant to be begun as the pod opens and left to run, so that the first write costs what a later one
   * does; it never rejects, a read that fails being made again, and refused, by the write that needs it.
   */
  async warm(): Promise<void> {
    const { vocabulary, newStore } = this.#options;
    try {
      const terms = await tableTerms(vocabulary, newStore);
      const shapes = await this.#shapes();
      await shapes.results([]);
      await this.arrivalsNotTaken();
      await (await this.#tables()).warm(terms);
    } catch {
      // The write that needs it reads it again.
    }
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

  #step(
    perform: (context: StepContext) => Promise<string | void>,
    kind = "other",
  ): Promise<Performed> {
    return this.#together(() => this.#stepped(perform, kind));
  }

  async #stepped(
    perform: (context: StepContext) => Promise<string | void>,
    kind: string,
  ): Promise<Performed> {
    const options = this.#options;
    const now = options.time.now();
    // The audit record of a call is no act and moves the manifest on no further than the step it audits did, so the
    // manifest says what it said after that step and is not written again.
    const at = kind === "audit" ? (this.#callAt ?? now) : now;
    if (kind !== "audit" && this.#calls > 0) this.#callAt = now;
    const kept = await this.#keptStore();
    const writes = new StepWrites();
    let performed: Performed;
    // What the step does to the store, the matcher's files among it, is undone when the step throws: a step the pod
    // did not take leaves the store as it was, so a run made again files what this one would have.
    const run = async (): Promise<Performed> => {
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
          held: kept.held,
        }),
      );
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
      // The act is in the pod: the writer's head moves to it before the store takes the files, so a take that fails
      // leaves the next act chained from this one.
      if (head !== undefined) {
        this.#head = head;
        this.#headHeld = true;
        const set = await timedAside("core-pod.step.keptAfter", () =>
          this.#keptAfter(hashed),
        );
        if (set !== undefined) this.#head = head = { ...head, set };
        await options.keepHead?.(head).catch(() => undefined);
      } else await this.#keptPlain(writes.written);
      if (writes.taken.length > 0) {
        const stated = writes.stated;
        await kept.written(
          writes.taken.map((path) => {
            const triples = stated.get(path);
            return triples === undefined ? { path } : { path, triples };
          }),
        );
      }
      return typeof activity === "string" ? { wrote, activity } : { wrote };
    };
    try {
      performed = await (kept.step === undefined ? run() : kept.step(run));
    } catch (error) {
      // Files of a step that failed once they began to land may be in the pod, which the store did not take.
      if (writes.began) kept.missed?.();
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
    // Once the manifest is written the store holds the pod at its revision, so the next open reads it as it is kept.
    // The step is written by then and stands: a keep that fails (a browser's full quota) is said beside it, and the
    // store, older than the pod where it is kept, is made again at the next open.
    if (writes.committed.length > 0)
      try {
        await timedAside("core-pod.step.keepStore", async () => kept.keep?.());
      } catch (error) {
        return {
          ...performed,
          notKept: error instanceof Error ? error.message : String(error),
        };
      }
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
    if (
      first === undefined ||
      sync ||
      (!this.#headHeld && !(await this.#holdsHead(first)))
    ) {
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
      head: { snapshot, setHash: hash, act: act.path },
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

  /** Whether the pod holds the head's snapshot, as the act file the head names says; false when it names none or the file is another's. */
  async #holdsHead(head: Head): Promise<boolean> {
    if (head.act === undefined) return false;
    const { pod, newStore } = this.#options;
    const bytes = await pod.read(head.act);
    if (bytes === undefined) return false;
    const file = await actFileOf(bytes, pod.iri + head.act, newStore);
    return file.snapshot === head.snapshot;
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

  /**
   * What the writer keeps of its set once a step that made no snapshot (a judgment, a note, an audit record) wrote files
   * of the set: the set it held, or the one kept beside its head when the pod listed exactly its files before the step,
   * with those files multiplied in, held from then on and kept beside the head. Nothing is kept when the writer has
   * no head or no set to start from, and the next act hashes the pod's files again.
   */
  async #keptPlain(
    written: readonly (readonly [string, Uint8Array])[],
  ): Promise<void> {
    const head = this.#head;
    const { pod, layout } = this.#options;
    const added = written.filter(([path]) => layout.inSnapshotSet(path));
    if (head === undefined || added.length === 0) return;
    try {
      let set = this.#hashed;
      if (set === undefined) {
        if (head.set === undefined) return;
        const leaving = new Set(added.map(([path]) => path));
        set = await HashedSet.ofKept(
          head.set,
          new Set(
            (await pod.list("")).filter(
              (path) => !leaving.has(path) && layout.inSnapshotSet(path),
            ),
          ),
        );
        if (set === undefined) return;
      }
      await set.add(
        await Promise.all(
          added.map(
            async ([path, bytes]) => [path, await fileDigest(bytes)] as const,
          ),
        ),
      );
      this.#hashed = set;
      this.#head = { ...head, set: await set.kept() };
      await this.#options.keepHead?.(this.#head).catch(() => undefined);
    } catch {
      this.#hashed = undefined;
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
