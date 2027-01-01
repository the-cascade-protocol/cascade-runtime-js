import * as oxigraphWeb from "oxigraph/web.js";
import {
  type DeriveKey,
  type Followed,
  type Head,
  HEADER,
  importersNamed,
  Layout,
  LAYOUT_FILE,
  loadAdapters,
  type HarmedFile,
  MemoryFiles,
  OxigraphStore,
  parseConfig,
  type Placed,
  readText,
  Refusal,
  repositoryName,
  type RuntimeConfig,
  SealedIndex,
  type AdapterSource,
  type TablesSettings as ConfigSettings,
  tablesSettings,
  runtimeIri,
  treeIri,
  withTables,
  podRevision,
  storeMatcherInputs,
  appPackageUrl,
  type AppPackage,
} from "@cascade-runtime/runtime";
import {
  absent,
  argon2id,
  argon2idAt,
  FetchedFiles,
  IndexedDbFiles,
} from "@cascade-runtime/runtime/web";
import { DESCRIBED, Description } from "../described.js";
import { LOOKUPS, type Lookups, lookupsOf, withLookups } from "../lookups.js";
import {
  givenSecret,
  harmedTold,
  podHarmed,
  podKey,
  secretChecked,
  type Unlocking,
} from "../encrypted.js";
import { acceptOptions } from "../options.js";
import { type Agreement, storeAgreement } from "../pod-tools.js";
import { tellListeners } from "../revision-listeners.js";
import {
  adaptersLoaded,
  type Done,
  type Exported,
  type ExportSource,
  type KeepStore,
  type Looked,
  type KeptPod,
  type LookOptions,
  type Opened,
  keptPod,
  openPodWith,
  type Parts,
  type Pod,
  type TextRow,
} from "../pod.js";
import type { Session, SessionImportOptions } from "../session.js";
import { sameTurtleWrites } from "../turtle-writes.js";
import { podRefs } from "../refs.js";
import { IN_THIS_THREAD, type RowsWork } from "../rows.js";
import { DATABASE, STORE_DATABASE } from "./databases.js";
import { type Kept, keptStore } from "@cascade-runtime/pod-store/browser";
import type { RowsAnswer, RowsCall } from "./tables-worker.js";
import { type Checked, Tables } from "../tables.js";

export type {
  Done,
  Exported,
  ExportSource,
  ImportProgress,
  Looked,
  LookedPatient,
  LookOptions,
  Opened,
  PatientMatch,
  Unread,
  UnreadFile,
  Pod,
  Row,
  TextRow,
} from "../pod.js";
export { ownerAbout, textRow } from "../pod.js";
export type { Session } from "../session.js";
export type {
  AnnotateBody,
  EnterBody,
  JudgeBody,
  JudgeVerdict,
  NotWritten,
  Purpose,
  RetractBody,
  SessionWrites,
} from "../writes.js";
export type { AppPackage } from "@cascade-runtime/runtime";
export type { AuditRow } from "@cascade-runtime/pod-store";
export { readPod, readStore } from "../read-store.js";
export type {
  ReadAnswer,
  ReadAnswers,
  ReadAsk,
  ReadName,
  Refused,
} from "../reads.js";
export { type PodRefs } from "../refs.js";
export * from "../changes.js";
export * from "../connect/index.js";
export * from "../tools.js";
export {
  enteredRecordName,
  type HarmedFile,
  newPodKey,
  Refusal,
  type RefusalCode,
  Unopened,
  type UnopenedOutcome,
  UnreadablePath,
} from "@cascade-runtime/runtime";
export type { Unlocking } from "../encrypted.js";
export { API_VERSION } from "../api.generated.js";
export { sixWords, typedWords } from "../six-words.js";
export { codeStems, type CodeStems, terms, type Terms } from "../terms.js";
export { finishSignIn, popupSignIn, type PopupOptions } from "./sign-in.js";
export type { Checked, Tables } from "../tables.js";
export type { Agreement, AgreementVerdict } from "../table-checks.js";
export type {
  Absence,
  Backing,
  Call,
  Cite,
  Citation,
  DateKind,
  Fields,
  Pointed,
  Verdict,
} from "../citations.js";
export {
  heldInWords,
  heldSaysNo,
  type HeldField,
  type HeldItem,
  type HeldPart,
} from "../held.js";
export type {
  CheckedAbsence,
  CheckedFact,
  CheckedItem,
  CheckedReply,
  CitedRecord,
  FactField,
  FilledFact,
  PodReplyFact,
  RecordsReplyFact,
  Reply,
  ReplyFact,
} from "../reply.js";
export type {
  About,
  ClassificationRow,
  Coded,
  Codes,
  Concept,
  Fact,
  Facts,
  Found,
  HeldSeries,
  HeldVersion,
  Searched,
  VariantAsked,
  Watched,
  WhatClinVarSays,
} from "../tables.js";

/** What names the tables' IndexedDB database, after the app's name. */
const TABLES_DATABASE = "cascade-tables";
/** The folder of `components/` holding the package's starter copies of the feeds' series. */
const STARTER_TABLES = "tables";
/** This module's URL, named apart from `new URL`, so that no bundler rewrites the folder made from it. */
const HERE = import.meta.url;

declare const CASCADE_BROWSER_BUILD_VERSION: string | undefined;

/** The version of this browser build, fixed when the package was packed, which every answer it keeps is kept under. */
export function browserBuildVersion(): string {
  if (typeof CASCADE_BROWSER_BUILD_VERSION !== "string")
    throw new Error(
      "this browser build was not packed: its version is fixed by `npm run build:package`",
    );
  return CASCADE_BROWSER_BUILD_VERSION;
}

/** The folder `configureRuntime` names; undefined for the folder this module is in. */
let base: URL | undefined;

interface RuntimeSettings {
  /**
   * The folder holding the files of the package's `dist/browser/` and its `components/`, ending in a slash and resolved
   * against the page: where an app that bundles this module serves them.
   */
  readonly base?: string | URL;
}

/**
 * Sets where the package's files are served from, before the first pod opens: the components, every worker, each
 * adapter's module and the engine's module. Without it they are read beside this module, as the package lays them out.
 */
export function configureRuntime(settings: RuntimeSettings): void {
  acceptOptions("configureRuntime", settings, { base: true });
  if (tablesMade)
    throw new Error(
      "configureRuntime comes before the first pod opens: the runtime is already reading its components",
    );
  if (settings.base === undefined) {
    base = undefined;
    return;
  }
  const folder = new URL(settings.base, globalThis.location?.href);
  if (!folder.pathname.endsWith("/"))
    throw new Error(
      `a base is a folder, its URL ending in a slash: ${folder.href}`,
    );
  base = folder;
}

function components(): URL {
  return base === undefined
    ? new URL("../../components/", HERE)
    : new URL("components/", base);
}

interface Packed {
  readonly components: readonly {
    readonly repository: string;
    readonly commit: string;
  }[];
  /** None in a `packed.json` packed before the layout travelled in it. */
  readonly layout?: readonly Placed[];
}

async function fetched(path: string): Promise<Response> {
  const url = new URL(path, components());
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.href} answered ${response.status}`);
  return response;
}

/** The promise `make` gives, made at the first call and kept; one that fails is made again at the next call. */
function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => {
    if (made === undefined) {
      const making = make();
      made = making;
      making.catch(() => {
        if (made === making) made = undefined;
      });
    }
    return made;
  };
}

/** What a pod's kept store is opened with, no engine: the components, the vocabulary, its layout, and the runtime's version. */
interface Read {
  readonly config: RuntimeConfig;
  readonly runtime: string;
  readonly vocabulary: FetchedFiles;
  readonly layout: Layout;
  readonly tables: Tables;
  /** A component the package carries, read by URL and named by its tree, as Node names it; one per repository. */
  carried(followed: Followed): AdapterSource;
}

const reading = once((): Promise<Read> => {
  tablesMade = true;
  return read().catch((error: unknown) => {
    tablesMade = false;
    throw error;
  });
});

async function read(): Promise<Read> {
  const runtime = browserBuildVersion();
  const folder = components();
  const [config, packed] = await Promise.all([
    fetched("cascade-runtime.json").then(async (r) =>
      withTables(parseConfig(await r.text()), configuredTables),
    ),
    fetched("packed.json").then((r) => r.json() as Promise<Packed>),
  ]);
  const sources = new Map<string, AdapterSource>();
  const carried = (followed: Followed): AdapterSource => {
    const known = sources.get(followed.repository);
    if (known !== undefined) return known;
    const commit = packed.components.find(
      ({ repository }) => repository === followed.repository,
    )?.commit;
    if (commit === undefined)
      throw new Error(
        `the package carries no ${repositoryName(followed)} (${followed.repository})`,
      );
    const iri = treeIri(followed, commit);
    const source = {
      iri,
      files: new FetchedFiles(
        new URL(`${repositoryName(followed)}/${commit}/`, folder).href,
        iri,
        {
          pack: new URL(`${repositoryName(followed)}/${commit}.json`, folder)
            .href,
        },
      ),
    };
    sources.set(followed.repository, source);
    return source;
  };
  if (packed.layout === undefined)
    throw new Error(
      `${new URL("packed.json", folder).href} records no layout: it was packed before this runtime, so pack it again`,
    );
  const vocabulary = carried(config.vocabulary).files as FetchedFiles;
  const layout = Layout.of(
    await readText(vocabulary, LAYOUT_FILE),
    packed.layout,
  );
  return {
    config,
    runtime,
    vocabulary,
    layout,
    tables: await tablesOf(config, vocabulary),
    carried,
  };
}

let configured: TablesSettings = {};
let configuredTables: ConfigSettings = {};
let tablesMade = false;

export interface TablesSettings extends Omit<ConfigSettings, "builders"> {
  /** What reads the feeds; the page's own `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** What the tables' database is named after, `<name>:cascade-tables`: the page's folder otherwise. */
  readonly name?: string;
}

/** Sets how the tables are read and kept, before the first pod is opened; the feeds and the rest replace the package's. */
export function configureTables(settings: TablesSettings): void {
  if (tablesMade)
    throw new Error(
      "configureTables comes before the first pod opens: the tables are already made",
    );
  const {
    fetch: fetching,
    name,
    ...tables
  } = settings as TablesSettings & {
    readonly builders?: unknown;
  };
  if (tables.builders !== undefined)
    throw new Error("a builder runs only in Node, never in a browser");
  configuredTables = tablesSettings(tables, "configureTables");
  configured = {
    ...(fetching === undefined ? {} : { fetch: fetching }),
    ...(name === undefined ? {} : { name }),
  };
}

/** The tables in this site's database for the app. */
async function tablesOf(
  config: RuntimeConfig,
  vocabulary: FetchedFiles,
): Promise<Tables> {
  if (config.tables.builders.length > 0)
    throw new Error("a builder runs only in Node, never in a browser");
  const name =
    configured.name ?? new URL(".", globalThis.location.href).pathname;
  const database = `${name}:${TABLES_DATABASE}`;
  return new Tables({
    files: await IndexedDbFiles.open(database, "urn:cascade:tables/"),
    feeds: config.tables.feeds,
    vocabulary,
    newStore: () => new OxigraphStore(),
    preference: config.tables.preference,
    starter: new FetchedFiles(
      new URL(`${STARTER_TABLES}/`, components()).href,
      "urn:cascade:starter-tables/",
      { pack: new URL(`${STARTER_TABLES}.json`, components()).href },
    ),
    ...(configured.fetch === undefined ? {} : { fetch: configured.fetch }),
    work: IN_A_WORKER,
  });
}

interface Waiting {
  resolve(answer: unknown): void;
  reject(error: Error): void;
}

/** The page's one tables worker and the calls waiting on its answers, while it runs. */
let tablesWorker: { worker: Worker; waiting: Map<number, Waiting> } | undefined;
let lastCall = 0;

/** The page's tables worker, started on first use; undefined when none can start. */
function runningWorker(): typeof tablesWorker {
  if (tablesWorker !== undefined) return tablesWorker;
  let worker: Worker;
  try {
    worker =
      base === undefined
        ? new Worker(new URL("./tables-worker.js", HERE), {
            type: "module",
          })
        : new Worker(new URL("tables-worker.js", base), { type: "module" });
  } catch {
    return undefined;
  }
  const running = { worker, waiting: new Map<number, Waiting>() };
  const failed = (error: Error): void => {
    if (tablesWorker === running) tablesWorker = undefined;
    worker.terminate();
    for (const waiting of running.waiting.values()) waiting.reject(error);
    running.waiting.clear();
  };
  worker.onmessage = ({ data }: MessageEvent<RowsAnswer>) => {
    const waiting = running.waiting.get(data.id);
    running.waiting.delete(data.id);
    if ("failed" in data) waiting?.reject(new Error(data.failed));
    else waiting?.resolve(data.answer);
  };
  worker.onerror = (event) =>
    failed(new Error(`the tables' worker failed: ${event.message}`));
  worker.onmessageerror = () =>
    failed(new Error("the tables' worker answered what cannot be read"));
  tablesWorker = running;
  return running;
}

/**
 * Each call in the page's one Web Worker, so a page stays responsive while it reads a version's rows; the worker
 * answers in turn. In this thread when no worker can start. The bytes go to the worker, never copied: the callers' are
 * their own and not read again.
 */
function inWorker<T>(
  call: keyof RowsWork,
  args: unknown[],
  bytes: Uint8Array<ArrayBuffer>,
): Promise<T> {
  const running = runningWorker();
  if (running === undefined)
    return (IN_THIS_THREAD[call] as (...args: unknown[]) => Promise<T>)(
      ...args,
    );
  const id = (lastCall += 1);
  return new Promise<T>((resolve, reject) => {
    running.waiting.set(id, {
      resolve: (answer) => resolve(answer as T),
      reject,
    });
    running.worker.postMessage({ id, call, args } satisfies RowsCall, [
      bytes.buffer,
    ]);
  });
}

const IN_A_WORKER: RowsWork = {
  verified: (rows) => inWorker("verified", [rows], rows.bytes),
  published: (bytes) => inWorker("published", [bytes], bytes),
  listed: (text, uriSpaces) => inWorker("listed", [text, uriSpaces], text),
};

/** A check, asking the browser to keep the site's storage once it has kept a version. */
async function checkedAndKept(
  checking: Promise<Checked[]>,
): Promise<Checked[]> {
  const checked = await checking;
  if (checked.some(({ kept }) => kept.length > 0))
    await globalThis.navigator?.storage?.persist?.().catch(() => false);
  return checked;
}

/** "Check now": reads every feed past any cache and keeps what verifies. */
export async function checkTables(): Promise<Checked[]> {
  return checkedAndKept((await resolved()).tables.check({ cache: "no-cache" }));
}

/**
 * The app's tables, as this site keeps them, once the engine that reads them is loaded; given a pod copied from a
 * published one, answering first from the lookups published with it.
 */
export async function appTables(pod?: Pod): Promise<Tables> {
  const { tables, runtime } = await resolved();
  const lookups = pod instanceof BrowserPod ? await pod.lookups() : undefined;
  return lookups === undefined ? tables : withLookups(tables, lookups, runtime);
}

/** The parts, and the runtime's version: everything a pod reads with, and the engine. */
type Resolved = Parts & { readonly runtime: string };

const resolved = once(async (): Promise<Resolved> => {
  const [read] = await Promise.all([
    reading(),
    (
      oxigraphWeb as unknown as {
        default(init?: { module_or_path: URL }): Promise<unknown>;
      }
    ).default(
      base === undefined
        ? undefined
        : { module_or_path: new URL("web_bg.wasm", base) },
    ),
  ]);
  const { config, vocabulary, carried } = read;
  const newStore = () => new OxigraphStore();
  if (config.tables.checkOnOpen)
    void checkedAndKept(read.tables.checkOnOpen()).catch(() => undefined);
  return {
    keepStore: keptStore,
    vocabulary,
    layout: read.layout,
    lens: config.lens,
    importers: importersNamed(config.importers),
    tables: read.tables,
    newStore,
    derive: derive(),
    folder: () => {
      throw new Error("the browser build of cascade-runtime opens no folder");
    },
    performer: performer(),
    runtime: read.runtime,
    exportAt: (path) =>
      `the browser build of cascade-runtime reads no path, such as ${path}: hand look and import the files the person picked, each by its path`,
    loadAdapters: async () =>
      adaptersLoaded(
        await loadAdapters(config.adapters, async (followed) =>
          carried(followed),
        ),
      ),
  };
});

let derivedAt: DeriveKey | undefined;

/** Argon2id in its worker, beside the browser build or under the base. */
function derive(): DeriveKey {
  if (base === undefined) return argon2id;
  derivedAt ??= argon2idAt(new URL("argon2-worker.js", base));
  return derivedAt;
}

/**
 * Loads the engine and what needs it, once per page, so that they are ready when a pod first computes: a read
 * whose store is not kept, an import, an entry. A pod's kept store is read without them.
 */
export async function warm(): Promise<void> {
  await resolved();
}

/**
 * A frame for the page to paint in, or no wait where nothing is seen: a worker, or a hidden page, whose frames wait
 * until it is shown. A page hidden during the wait ends it by a timer.
 */
function painted(): Promise<void> {
  if (globalThis.document?.visibilityState !== "visible")
    return Promise.resolve();
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
    setTimeout(resolve, 100);
  });
}

/**
 * A pod held in a browser, closing its databases when it is closed. Until it computes, it answers the store's calls from
 * its kept store; anything else opens it with the engine, once, and is handed to it from then on.
 */
class BrowserPod implements Pod {
  readonly #kept: KeptPod | undefined;
  readonly #open: () => Promise<Pod>;
  readonly #databases: readonly IndexedDbFiles[];
  readonly #lookups: () => Promise<Lookups | undefined>;
  #opened: Pod | undefined;
  #opening: Promise<Pod> | undefined;
  /** `opened` as it was read before the engine opened the pod, and what settles it. */
  #openedLater:
    | {
        readonly promise: Promise<Opened | undefined>;
        readonly settle: (opened: Promise<Opened | undefined>) => void;
      }
    | undefined;
  #closed = false;
  readonly #listeners = new Set<(revision: string) => void>();
  /** Whether the engine's pod calls `#listeners`, which it does once there is one to call. */
  #listening = false;
  /** The store opened from the pod's files before the engine, which the engine's open takes over. */
  readonly #early: Kept | undefined;
  /** Its calls. */
  readonly #earlyStore: Pod["store"] | undefined;

  constructor(
    open: Pod | (() => Promise<Pod>),
    databases: readonly IndexedDbFiles[],
    readonly encrypted: boolean,
    kept?: KeptPod,
    lookups: () => Promise<Lookups | undefined> = () =>
      Promise.resolve(undefined),
    early?: Kept,
  ) {
    this.#early = early;
    this.#earlyStore =
      early === undefined
        ? undefined
        : {
            ...early.reads,
            // Whether the app's tables changed since the pod was last opened is known once the engine has opened it.
            matchOwed: () => this.#opened?.store.matchOwed() ?? true,
          };
    if (typeof open === "function") this.#open = once(open);
    else {
      this.#opened = open;
      this.#open = () => Promise.resolve(open);
    }
    this.#databases = databases;
    this.#kept = kept;
    this.#lookups = lookups;
  }

  /** The store's calls (#1124): the engine's pod's once it opens, the store opened before it until then. */
  get store(): Pod["store"] {
    const store = this.#opened?.store ?? this.#earlyStore;
    if (store === undefined)
      throw new Error(`the pod at ${this.address} opened with no store`);
    return store;
  }

  /** Short references to the pod's things, over the store as `store` is. */
  get refs(): Pod["refs"] {
    return podRefs(this.store);
  }

  /** The lookups published with the pod it was copied from, if it was. */
  lookups(): Promise<Lookups | undefined> {
    return this.#lookups();
  }

  /** The pod, opened with the engine; one closed while it opened is closed by `close`. */
  async #pod(): Promise<Pod> {
    if (!this.#closed && this.#opened === undefined) {
      this.#opening = this.#open();
      this.#openedLater?.settle(this.#opening.then((pod) => pod.opened));
      const opened = await this.#opening;
      if (!this.#closed) this.#opened = opened;
      this.#listen();
    }
    if (this.#closed || this.#opened === undefined)
      throw new Error(`the pod at ${this.address} is closed`);
    return this.#opened;
  }

  /**
   * The engine's open that gives the pod newer tables: for a pod drawn from its `pod.json`, settled once a call opens
   * it with the engine, as that open's, or at `close`, to undefined.
   */
  get opened(): Promise<Opened | undefined> {
    const opening = this.#opened ?? this.#opening;
    if (opening !== undefined)
      return Promise.resolve(opening).then((pod) => pod.opened);
    if (this.#closed) return Promise.resolve(undefined);
    if (this.#openedLater === undefined) {
      let settle!: (opened: Promise<Opened | undefined>) => void;
      const promise = new Promise<Opened | undefined>((resolve) => {
        settle = resolve;
      });
      this.#openedLater = { promise, settle };
    }
    return this.#openedLater.promise;
  }

  #known(): Pod | KeptPod {
    const known = this.#opened ?? this.#kept;
    if (known === undefined)
      throw new Error("the pod is neither open nor kept");
    return known;
  }

  get address(): string {
    return this.#known().address;
  }

  get subject(): string {
    return this.#known().subject;
  }

  get owner(): string {
    return this.#known().owner;
  }

  get head(): Head | undefined {
    return this.#opened?.head;
  }

  get newestMayBeMissing(): boolean {
    return this.#opened?.newestMayBeMissing ?? false;
  }

  get newerFilesFound(): boolean {
    return this.#opened?.newerFilesFound ?? false;
  }

  get titled(): boolean {
    return this.#known().titled;
  }

  async retitle(title: string): Promise<void> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    await (await this.#pod()).retitle(title);
  }

  /**
   * Loads the engine and what needs it, as the page's `warm` does, and settles when that is done or cannot be: a load
   * that fails is tried again by the call that needs it. The pod itself opens when a call first computes, and reads what
   * its first write needs then.
   */
  warm(): Promise<void> {
    return warm().catch(() => undefined);
  }

  look(
    exported: string | Exported,
    options: LookOptions & { readonly unread: true },
  ): Promise<readonly Looked[]>;
  look(
    exported: string | Exported,
    options?: LookOptions & { readonly unread?: false },
  ): Promise<readonly ExportSource[]>;
  look(
    exported: string | Exported,
    options?: LookOptions,
  ): Promise<readonly Looked[]>;
  async look(
    exported: string | Exported,
    options?: LookOptions,
  ): Promise<readonly Looked[]> {
    return (await this.#pod()).look(exported, options);
  }

  async revision(): Promise<string> {
    return (await this.#pod()).revision();
  }

  async readAtRevision<T>(read: (store: Pod["store"]) => T): Promise<{
    readonly revision: string;
    readonly matchOwed: boolean;
    readonly value: T;
  }> {
    return (await this.#pod()).readAtRevision(read);
  }

  onRevision(listener: (revision: string) => void): () => void {
    const own = (revision: string) => listener(revision);
    this.#listeners.add(own);
    this.#listen();
    return () => void this.#listeners.delete(own);
  }

  /** Has the engine's pod, once it is open, call the listeners, which it does for no call before there is one. */
  #listen(): void {
    if (this.#listening || this.#opened === undefined) return;
    if (this.#listeners.size === 0) return;
    this.#listening = true;
    this.#opened.onRevision((revision) => {
      tellListeners(this.#listeners, revision);
    });
  }

  /** A session of the pod, whose import waits, after each `onProgress`, for a frame the page paints what it was told in. */
  async session(options: {
    requestingPerson: string | null;
  }): Promise<Session> {
    acceptOptions("pod.session", options, { requestingPerson: true });
    const session = await (await this.#pod()).session(options);
    return sameTurtleWrites(
      Object.freeze({
        ...session,
        import: (files: Parameters<Session["import"]>[0], given?: unknown) => {
          const onProgress =
            typeof given === "object" && given !== null
              ? (given as SessionImportOptions).onProgress
              : undefined;
          return session.import(
            files,
            typeof onProgress === "function"
              ? {
                  ...(given as SessionImportOptions),
                  onProgress: async (progress) => {
                    await onProgress(progress);
                    await painted();
                  },
                }
              : (given as SessionImportOptions | undefined),
          );
        },
      }),
      session,
    );
  }

  async checkEntry(turtle: string) {
    return (await this.#pod()).checkEntry(turtle);
  }

  async checkJudgment(turtle: string) {
    return (await this.#pod()).checkJudgment(turtle);
  }

  async match(activity?: string): Promise<Done> {
    return (await this.#pod()).match(activity);
  }

  /** From the store, which answers before the engine has loaded, as its other calls do. */
  async agreement(): Promise<Agreement[]> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    return storeAgreement(this.store);
  }

  async medicationClasses(): Promise<TextRow[]> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    return (await this.#pod()).medicationClasses();
  }

  async panelResults(panel: string): Promise<TextRow[]> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    return (await this.#pod()).panelResults(panel);
  }

  async joinedBy(): Promise<TextRow[]> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    return (await this.#pod()).joinedBy();
  }

  /** Undefined, not known, while a pod drawn from its `pod.json` waits for the engine, as `opened` is: asking never loads it. */
  async unheldTableVersions(): Promise<readonly string[] | undefined> {
    if (this.#closed) throw new Error(`the pod at ${this.address} is closed`);
    if (this.#opened === undefined && this.#kept !== undefined)
      return undefined;
    return (await this.#pod()).unheldTableVersions();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#openedLater?.settle(Promise.resolve(undefined));
    try {
      const opened =
        this.#opened ?? (await this.#opening?.catch(() => undefined));
      if (opened === undefined) await this.#early?.close?.();
      await opened?.close();
    } finally {
      for (const database of this.#databases) database.close();
    }
  }
}

/** The pack published beside the folder at the URL, named after it: `<folder>.pack.json`. */
function packBeside(folder: URL): string {
  const name = folder.pathname.split("/").at(-2) ?? "";
  return new URL(`../${name}.pack.json`, folder).href;
}

/**
 * Copies every file the folder at the URL lists into the database, all or none: from its pack when one is published
 * beside it and reads as one, otherwise file by file as its `files.json` lists them.
 */
async function copied(folder: URL, database: IndexedDbFiles): Promise<void> {
  let published = new FetchedFiles(folder.href, folder.href, {
    pack: packBeside(folder),
  });
  const paths = await published.list("").catch(() => {
    published = new FetchedFiles(folder.href);
    return published.list("");
  });
  const files = await Promise.all(
    paths.map(async (path) => {
      const bytes = await published.read(path);
      if (bytes === undefined)
        throw new Error(`${folder.href} lists ${path} but does not serve it`);
      return [path, bytes] as const;
    }),
  );
  await database.writeAll(files);
}

/** What is published beside the folder at the URL, `pod.json` and `lookups.json`, those there are; a cache, so none on failure. */
async function publishedBeside(
  folder: URL,
): Promise<(readonly [string, Uint8Array])[]> {
  const found = await Promise.all(
    [DESCRIBED, LOOKUPS].map(async (path) => {
      try {
        const url = new URL(`../${path}`, folder);
        const response = await fetch(url);
        return response.ok && !absent(response, url)
          ? [[path, new Uint8Array(await response.arrayBuffer())] as const]
          : [];
      } catch {
        return [];
      }
    }),
  );
  return found.flat();
}

/**
 * Deletes the database a copy failed into, or throws one error saying it is left, with the copy's error as its cause;
 * a connection elsewhere holding it open is a failure, not a wait.
 */
function deleted(name: string, copying: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const left = (why: string) =>
      reject(
        new Error(
          `${(copying as Error)?.message ?? copying}, and the empty database ${name} is left: ${why}`,
          { cause: copying },
        ),
      );
    const deleting = indexedDB.deleteDatabase(name);
    deleting.onsuccess = () => resolve();
    deleting.onerror = () =>
      left(deleting.error?.message ?? "it could not be deleted");
    deleting.onblocked = () =>
      left("it is open elsewhere, and is deleted once that closes");
  });
}

/**
 * The pod in the browser's IndexedDB database `cascade-pod:<name>`, or, with no name, in memory; `options.title` is
 * used only when the pod is new. A missing or empty database is a new pod, or, with `options.from`, a copy of the pod
 * published in the folder at that URL, from its pack `<folder>.pack.json` when one is published beside it, else as its
 * `files.json` lists it, with the `pod.json` and `lookups.json` published beside it. A copy that fails leaves no database,
 * unless another copy filled it meanwhile, which it keeps. A plain pod keeps its address, subject, title and whether it
 * was `titled` in `pod.json`, at the root of its database beside the pod's own files, which `pod.retitle` rewrites; a
 * pod whose `pod.json` is kept opens its kept store without the engine. With `options.secret`, a new pod is made
 * encrypted under it, keeping no `pod.json`, and an encrypted pod opens with it, as typed or as `typedWords` cleans it; an
 * encrypted pod that does not open, or a secret given for a plaintext pod, throws `Unopened`. An app that holds a key of
 * its own, 32 random bytes in a `Uint8Array`, gives it as `options.key` in place of a secret: the pod is sealed under it
 * with no Argon2id; a key that is not 32 random bytes throws a TypeError. A secret or a key
 * is refused with `options.from` or with no name.
 */
export async function openPod(
  name?: string,
  options: {
    title?: string;
    from?: string;
    secret?: string;
    key?: Uint8Array;
    /**
     * Opens an encrypted pod though the mark of its last commit is missing, when nothing else of it is harmed
     * (`Unopened.harmed`), and writes the mark again once the pod is open. The mark shows when changes
     * were taken away: without it the newest may be missing, so warn the person first, and give this only when they choose
     * it. The pod's `newestMayBeMissing` is then true.
     */
    acceptMissingMark?: boolean;
    /** The app, as its package.json names it, `{ name, version }`, that every session on the pod writes through. */
    app?: AppPackage;
  } = {},
): Promise<Pod> {
  acceptOptions("openPod", options, {
    title: true,
    from: true,
    secret: true,
    key: true,
    acceptMissingMark: true,
    app: true,
  });
  const {
    from,
    secret: words,
    key: appKey,
    acceptMissingMark,
    app,
    ...given
  } = options;
  const rest =
    app === undefined ? given : { ...given, app: appPackageUrl(app) };
  // The store kept beside the pod (#1124): in memory while it is open, and in `cascade-store:<name>` between sessions.
  let keeping: { keepStore: KeepStore } = { keepStore: keptStore };
  const secret = givenSecret({ secret: words, key: appKey });
  if (secret !== undefined && from !== undefined)
    throw new Refusal(
      "a published pod is copied in as it is published: copy it without a secret",
    );
  if (name === undefined) {
    if (secret !== undefined)
      throw new Refusal(
        "a pod in memory is never encrypted: name it to open it with a secret",
      );
    return new BrowserPod(
      await openPodWith({ ...(await resolved()), ...keeping }, undefined, rest),
      [],
      false,
    );
  }
  const read = await reading();
  const named = DATABASE + name;
  const database = await IndexedDbFiles.open(named, `${named}/`);
  let copying = false;
  try {
    let held = await database.list("");
    let published: Promise<(readonly [string, Uint8Array])[]> | undefined;
    if (from !== undefined && held.length === 0) {
      const folder = new URL(from, globalThis.location.href);
      published = publishedBeside(folder);
      copying = true;
      await copied(folder, database);
      copying = false;
      held = await database.list("");
    }
    const key = await podKey(
      {
        files: database,
        header: await database.read(HEADER),
        reread: () => database.read(HEADER),
        held: async () => held.length > 0,
      },
      secret,
      derive(),
    );
    const index =
      key === undefined
        ? undefined
        : await harmedTold(database, key, () =>
            SealedIndex.open(database, key, {
              listing: Promise.resolve(held),
              acceptMissingMark: acceptMissingMark === true,
            }),
          );
    const carried = (await published) ?? [];
    if (carried.length > 0)
      await database.writeAll(carried).catch(() => undefined);
    const description =
      index === undefined ? new Description(database) : undefined;
    if (published !== undefined) {
      const described = await description?.described();
      if (described?.tables !== undefined)
        void resolved()
          .then(({ tables }) =>
            tables.recordOpen(described.address, described.tables ?? [], name),
          )
          .catch(() => undefined);
    }
    const openedHere = async () =>
      openPodWith(
        {
          ...(await resolved()),
          ...keeping,
          storeBeside: () => name,
          folder: (_path, iri) => ({
            files: iri === undefined ? database : database.at(iri),
            name,
          }),
          ...(description === undefined ? {} : { beside: () => database }),
        },
        name,
        index === undefined ? rest : { ...rest, key: index.key, index },
      );
    const open = () =>
      key === undefined ? openedHere() : harmedTold(database, key, openedHere);
    const databases = [database];
    const encrypted = key !== undefined;
    const lookups = once(async () =>
      encrypted
        ? undefined
        : lookupsOf(await database.read(LOOKUPS).catch(() => undefined)),
    );
    const pod =
      held.length === 0 || description === undefined
        ? undefined
        : await keptPod(description);
    if (pod === undefined)
      return new BrowserPod(
        await open(),
        databases,
        encrypted,
        undefined,
        lookups,
      );
    // A plain pod keeping a store opens its store now, before the engine loads where the store was kept at this
    // revision, so that it answers from the first call; the engine's open takes the same store. An encrypted one opens
    // with the engine.
    if (encrypted)
      return new BrowserPod(
        await open(),
        databases,
        encrypted,
        undefined,
        lookups,
      );
    const files = database.at(pod.address);
    // A store kept at the pod's revision opens without the engine; one made again waits for the engine's parser, takes
    // in the tables' rows its codes find, works out the matcher's check (M7), and is kept, so the next page opens it
    // without the engine.
    const early = await keptStore(
      files,
      pod.address,
      {
        path: name,
        revision: () => podRevision(files, read.layout, pod.address),
      },
      {
        parsing: resolved,
        matcher: async () => {
          const { tables, vocabulary, newStore } = await resolved();
          return storeMatcherInputs(
            await tables.references(),
            vocabulary,
            false,
            newStore,
          );
        },
        layout: read.layout,
      },
    );
    keeping = { keepStore: () => Promise.resolve(early) };
    return new BrowserPod(open, databases, encrypted, pod, lookups, early);
  } catch (error) {
    const empty =
      copying &&
      (await database.list("").then(
        (paths) => paths.length === 0,
        () => false,
      ));
    database.close();
    if (empty) await deleted(named, error);
    throw error;
  }
}

/**
 * The title `pod.json` keeps for the pod `name` in the browser's database `cascade-pod:<name>`, the name typed when it
 * was made; undefined where none is kept, as for an encrypted pod, which keeps none, or where there is no such
 * database, which this never creates. A failure of IndexedDB itself is thrown.
 */
export async function podTitle(name: string): Promise<string | undefined> {
  const here = (await indexedDB.databases()).some(
    (each) => each.name === DATABASE + name,
  );
  if (!here) return undefined;
  const kept = await IndexedDbFiles.open(
    DATABASE + name,
    `${DATABASE}${name}/`,
  );
  try {
    return (await new Description(kept).described())?.title;
  } finally {
    kept.close();
  }
}

/**
 * Whether `secret` opens the encrypted pod in the browser's database `cascade-pod:<name>`, as typed or as `typedWords`
 * cleans it, as `openPod` takes it: true for the right secret, false for a wrong one. It reads only the pod's header and
 * derives one key; it writes nothing, opens no pod and creates no database, so a pod open under the name is left as it
 * is. Throws `Unopened` with `not encrypted` for a name with no pod or no header, and with `malformed` or `unsupported
 * version` for a header that is. A failure of IndexedDB itself is thrown.
 */
export async function checkSecret(
  name: string,
  secret: string,
): Promise<boolean> {
  const here = (await indexedDB.databases()).some(
    (each) => each.name === DATABASE + name,
  );
  if (!here) return secretChecked(undefined, secret, derive());
  const database = await IndexedDbFiles.open(
    DATABASE + name,
    `${DATABASE}${name}/`,
  );
  try {
    return await secretChecked(await database.read(HEADER), secret, derive());
  } finally {
    database.close();
  }
}

/**
 * Each harmed file of the encrypted pod in the browser's database `cascade-pod:<name>`, opened with `opening`; none for a
 * whole pod. It reads every file the pod's sealed index names, so a changed one shows while the pod still opens, and
 * writes nothing, opens no pod and creates no database. A file that may not have arrived yet, as in a pod still being
 * copied or synced, is told as `missing`: check again once that has finished. Throws `Unopened` for an `opening` that does not open the pod's
 * header, and, with `not encrypted`, for a name with no pod or no header; a `Refusal` while the pod is written too often to
 * be read.
 */
export async function checkPod(
  name: string,
  opening: Unlocking,
): Promise<readonly HarmedFile[]> {
  const named = DATABASE + name;
  const here = (await indexedDB.databases()).some(
    (each) => each.name === named,
  );
  const database = await (here
    ? IndexedDbFiles.open(named, `${named}/`)
    : undefined);
  const files = database ?? new MemoryFiles(`${named}/`);
  try {
    return await podHarmed(files, await files.read(HEADER), opening, derive());
  } finally {
    database?.close();
  }
}

/** Deletes the pod in the browser's database `cascade-pod:<name>` and its store, once every connection to them is closed. */
export async function deletePod(name: string): Promise<void> {
  await Promise.all(
    [DATABASE, STORE_DATABASE].map((prefix) =>
      IndexedDbFiles.delete(prefix + name),
    ),
  );
}

declare const CASCADE_RUNTIME_COMMIT: string | undefined;
declare const CASCADE_RUNTIME_DIRTY: boolean | undefined;

/**
 * The runtime this packed entry is, as every act it performs names it (N7): the commit it was packed from, marked
 * `#uncommitted` when the checkout held changes, since the tree at the commit is not what runs.
 */
function performer(): string {
  if (typeof CASCADE_RUNTIME_COMMIT !== "string")
    throw new Error(
      "this browser build was not packed: its commit is fixed by `npm run build:package`",
    );
  const tree = runtimeIri(CASCADE_RUNTIME_COMMIT);
  return typeof CASCADE_RUNTIME_DIRTY === "boolean" && CASCADE_RUNTIME_DIRTY
    ? `${tree}#uncommitted`
    : tree;
}
