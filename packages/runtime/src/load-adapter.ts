/**
 * An adapter, loaded: the WebAssembly module its repository builds into `dist/`, which holds the adapter's rules and
 * the converter. The runtime gives it the adapter's files and each document, and knows nothing else of it.
 */

import {
  type AdaptersOf,
  type BridgeDocument,
  BridgeError,
  type Conversion,
  type ConversionFinding,
  type ConvertOptions,
  type LoadedAdapter,
  type NotCarriedRow,
} from "./bridge.js";
import type { Followed } from "./config.js";
import type { Files } from "./files.js";
import { counted } from "./probe.js";

/** The module's JavaScript, in the adapter's files. */
export const MODULE_GLUE = "dist/adapter.js";
/** The WebAssembly module, in the adapter's files. */
export const MODULE_WASM = "dist/adapter_bg.wasm";

/** An adapter's files and the IRI it is named by (runtime/rules.md, N8). */
export interface Source {
  readonly iri: string;
  readonly files: Files;
}

export interface Loaded {
  readonly iri: string;
  /** The media type of the documents the adapter reads. */
  readonly mediaType: string;
  /** The adapter's files a conversion is made from: a change to any of them is a change to what it converts to. */
  readonly files: readonly string[];
  readonly adapter: LoadedAdapter;
}

interface Converter {
  accepts(document: Uint8Array): boolean;
  /** Throws an `Error` named `BridgeError` with a `kind`, as `isBridgeError` reads one. */
  convert(
    document: Uint8Array,
    facts?: string,
    factsIri?: string,
    notCarried?: boolean,
    sourceSchema?: boolean,
  ): {
    readonly graph: Uint8Array;
    readonly findings: readonly ConversionFinding[];
    readonly notCarried?: readonly NotCarriedRow[];
    readonly timings: ReadonlyMap<string, number>;
  };
  free(): void;
}

/** What every adapter's module exports. */
interface AdapterModule {
  initSync(module: { module: Uint8Array }): unknown;
  readonly Adapter: {
    new (files: Map<string, string>): Converter;
    mediaType(): string;
    /** The adapter's files the module is made from: each a path, or a folder, ending `/`, for every file in it. */
    files(): string[];
    /** The files of the source format's schema, named as `files` names them, which only its check reads. */
    schemaFiles(): string[];
  };
}

let imports = 0;

/** The module, imported anew from its JavaScript, so that no two loads share an instance. */
async function imported(glue: Uint8Array): Promise<AdapterModule> {
  const text = `${new TextDecoder().decode(glue)}\n// ${++imports}`;
  return (await import(
    `data:text/javascript,${encodeURIComponent(text)}`
  )) as AdapterModule;
}

const text = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/**
 * Loads the adapter of these files. Its module is started when a call first needs it, and again after it faults. The
 * source schema's files are read only once a conversion asks for its check.
 */
export async function loadAdapter(source: Source): Promise<Loaded> {
  const { files, iri } = source;
  const [glue, wasm] = await Promise.all([
    files.read(MODULE_GLUE),
    files.read(MODULE_WASM),
  ]);
  if (glue === undefined || wasm === undefined)
    throw new Error(
      `${iri} holds no built adapter: ${MODULE_GLUE} and ${MODULE_WASM} are made by its crates/wasm/build.sh, and come with its build-<commit> release`,
    );

  const instance = async (): Promise<AdapterModule> => {
    const module = await imported(glue);
    module.initSync({ module: wasm });
    return module;
  };
  let first: AdapterModule | undefined = await instance();
  const { Adapter } = first;
  const listing = async (paths: readonly string[]): Promise<string[]> =>
    (
      await Promise.all(
        paths.map((path) => (path.endsWith("/") ? files.list(path) : [path])),
      )
    ).flat();
  const listed = await listing(Adapter.files());

  const starting = async (withSchema: boolean): Promise<Converter> => {
    const fresh = first ?? (await instance());
    first = undefined;
    const given = new Map<string, string>();
    const paths = withSchema
      ? [...listed, ...(await listing(Adapter.schemaFiles()))]
      : listed;
    for (const path of paths) {
      counted("adapter.files.read");
      const bytes = await files.read(path);
      if (bytes !== undefined) given.set(path, text(bytes));
    }
    try {
      return new fresh.Adapter(given);
    } catch (error) {
      throw new BridgeError(
        "adapter",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  let started: { on: Promise<Converter>; withSchema: boolean } | undefined;
  const running = async <T>(
    needsSchema: boolean,
    call: (on: Converter) => T,
  ): Promise<T> => {
    if (started !== undefined && needsSchema && !started.withSchema) {
      const without = started.on;
      started = undefined;
      void without.then((on) => on.free()).catch(() => undefined);
    }
    const now = (started ??= {
      on: starting(needsSchema),
      withSchema: needsSchema,
    });
    now.on.catch(() => {
      if (started === now) started = undefined;
    });
    const on = await now.on;
    try {
      return call(on);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      if (started === now) started = undefined;
      throw new BridgeError("bridge", `the adapter's module: ${error.message}`);
    }
  };

  return {
    iri,
    mediaType: Adapter.mediaType(),
    files: [MODULE_GLUE, MODULE_WASM, ...listed],
    adapter: {
      accepts: (document: BridgeDocument) =>
        running(false, (on) => on.accepts(document.bytes)),
      convert: (
        document: BridgeDocument,
        options?: ConvertOptions,
      ): Promise<Conversion> =>
        running(options?.sourceSchema === true, (on) => {
          const { graph, findings, notCarried, timings } = on.convert(
            document.bytes,
            document.facts && text(document.facts.bytes),
            document.facts?.iri,
            options?.notCarried,
            options?.sourceSchema,
          );
          return {
            graph,
            findings,
            timings,
            ...(notCarried?.length ? { notCarried } : {}),
          };
        }),
      free: async () => {
        const last = started;
        started = undefined;
        (await last?.on.catch(() => undefined))?.free();
      },
    },
  };
}

/** Each adapter followed, loaded in order from the source `at` gives it; if one fails, those already loaded are freed. */
export async function loadAdapters(
  adapters: readonly Followed[],
  at: (followed: Followed) => Promise<Source>,
): Promise<Loaded[]> {
  const loaded: Loaded[] = [];
  try {
    for (const followed of adapters)
      loaded.push(await loadAdapter(await at(followed)));
  } catch (error) {
    await Promise.allSettled(loaded.map(({ adapter }) => adapter.free()));
    throw error;
  }
  return loaded;
}

/** A media type's essence: its type and subtype, lower-cased, without parameters. */
function essence(mediaType: string): string {
  return (mediaType.split(";")[0] ?? "").trim().toLowerCase();
}

/** Each media type's adapters: those that read it, in their order. */
export function ofMediaType(loaded: readonly Loaded[]): AdaptersOf {
  return (mediaType) =>
    loaded
      .filter((one) => essence(one.mediaType) === essence(mediaType))
      .map(({ adapter }) => adapter);
}
