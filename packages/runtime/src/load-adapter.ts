/**
 * Loading an adapter: the WebAssembly module its repository builds into `dist/`, which holds the adapter's rules and
 * the converter. The runtime gives it the adapter's files and each document, and knows nothing else of it.
 */

import {
  type AdaptersOf,
  AdapterError,
  type Conversion,
  type ConversionFinding,
  type Adapter,
  type NotCarriedRow,
} from "./adapter.js";
import type { Followed } from "./config.js";
import type { Files } from "./files.js";
import { counted } from "./probe.js";

/** The module's JavaScript, in the adapter's files. */
export const MODULE_GLUE = "dist/adapter.js";
/** The WebAssembly module, in the adapter's files. */
export const MODULE_WASM = "dist/adapter_bg.wasm";
/** The commit a module was built from, as the adapter's build writes it beside the module. */
export const MODULE_BUILT_FROM = "dist/built-from";

/** An adapter's files and the IRI it is named by (runtime/rules.md, N8). */
export interface AdapterSource {
  readonly iri: string;
  readonly files: Files;
}

export interface LoadedAdapter {
  readonly iri: string;
  /** The media type of the documents the adapter reads. */
  readonly mediaType: string;
  /** The adapter's files a conversion is made from: a change to any of them is a change to what it converts to. */
  readonly files: readonly string[];
  /** The files of the source format's schema, which only its check reads. */
  readonly schemaFiles: readonly string[];
  readonly adapter: Adapter;
}

/** The adapter a module makes from its files. */
interface Converter {
  accepts(document: Uint8Array): boolean;
  /** Throws an `Error` with a `kind`, as `isAdapterError` reads one. */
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
  /** Compiles and starts the WebAssembly module. */
  default(module: { module_or_path: Uint8Array }): Promise<unknown>;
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

/** The module, imported anew from its JavaScript and started, so that no two loads share an instance. */
async function started(
  glue: Uint8Array,
  wasm: Uint8Array,
): Promise<AdapterModule> {
  const text = `${new TextDecoder().decode(glue)}\n// ${++imports}`;
  const module = (await import(
    `data:text/javascript,${encodeURIComponent(text)}`
  )) as AdapterModule;
  await module.default({ module_or_path: wasm });
  return module;
}

const text = (bytes: Uint8Array): string =>
  new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/**
 * One adapter's module and the converter made in it. The module is started when the adapter is loaded, to ask what it
 * reads, and again after it faults. The converter is made when a call first needs it, and made again with the source
 * schema's files once a conversion asks for its check.
 */
class Running {
  readonly #source: AdapterSource;
  readonly #glue: Uint8Array;
  readonly #wasm: Uint8Array;
  /** The module started at load, until a converter is made in it. */
  #first: AdapterModule | undefined;
  #made: { on: Promise<Converter>; withSchema: boolean } | undefined;
  readonly mediaType: string;
  /** The files every converter is given, and those only the schema's check reads. */
  readonly listed: readonly string[];
  readonly schema: readonly string[];

  private constructor(
    source: AdapterSource,
    glue: Uint8Array,
    wasm: Uint8Array,
    first: AdapterModule,
    listed: readonly string[],
    schema: readonly string[],
  ) {
    this.#source = source;
    this.#glue = glue;
    this.#wasm = wasm;
    this.#first = first;
    this.mediaType = first.Adapter.mediaType();
    this.listed = listed;
    this.schema = schema;
  }

  static async of(source: AdapterSource): Promise<Running> {
    const { files, iri } = source;
    const [glue, wasm] = await Promise.all([
      files.read(MODULE_GLUE),
      files.read(MODULE_WASM),
    ]);
    if (glue === undefined || wasm === undefined)
      throw new Error(
        `${iri} holds no built adapter: ${MODULE_GLUE} and ${MODULE_WASM} are made by sh adapter.sh build in its checkout, and come with its build-<commit> release`,
      );
    const first = await started(glue, wasm);
    const listing = async (paths: readonly string[]): Promise<string[]> =>
      (
        await Promise.all(
          paths.map((path) => (path.endsWith("/") ? files.list(path) : [path])),
        )
      ).flat();
    return new Running(
      source,
      glue,
      wasm,
      first,
      await listing(first.Adapter.files()),
      await listing(first.Adapter.schemaFiles()),
    );
  }

  async #converter(withSchema: boolean): Promise<Converter> {
    const module = this.#first ?? (await started(this.#glue, this.#wasm));
    this.#first = undefined;
    const given = new Map<string, string>();
    for (const path of withSchema
      ? [...this.listed, ...this.schema]
      : this.listed) {
      counted("adapter.files.read");
      const bytes = await this.#source.files.read(path);
      if (bytes === undefined)
        throw new AdapterError(
          "adapter",
          `${this.#source.iri} lacks ${path}, which its module is made from`,
        );
      given.set(path, text(bytes));
    }
    try {
      return new module.Adapter(given);
    } catch (error) {
      throw new AdapterError(
        "adapter",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /** What `call` gives on the converter; a fault of the module lets go of it, so the next call starts another. */
  async call<T>(needsSchema: boolean, call: (on: Converter) => T): Promise<T> {
    if (this.#made !== undefined && needsSchema && !this.#made.withSchema)
      await this.free();
    const now = (this.#made ??= {
      on: this.#converter(needsSchema),
      withSchema: needsSchema,
    });
    now.on.catch(() => {
      if (this.#made === now) this.#made = undefined;
    });
    const on = await now.on;
    try {
      return call(on);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      if (this.#made === now) this.#made = undefined;
      throw new AdapterError("fault", `the adapter's module: ${error.message}`);
    }
  }

  async free(): Promise<void> {
    const last = this.#made;
    this.#made = undefined;
    (await last?.on.catch(() => undefined))?.free();
  }
}

/** Loads the adapter of these files. */
export async function loadAdapter(
  source: AdapterSource,
): Promise<LoadedAdapter> {
  const running = await Running.of(source);
  return {
    iri: source.iri,
    mediaType: running.mediaType,
    files: [MODULE_GLUE, MODULE_WASM, ...running.listed],
    schemaFiles: running.schema,
    adapter: {
      accepts: (document) =>
        running.call(false, (on) => on.accepts(document.bytes)),
      convert: (document, options): Promise<Conversion> =>
        running.call(options?.sourceSchema === true, (on) => {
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
      free: () => running.free(),
    },
  };
}

/** Each adapter followed, loaded in order from the source `at` gives it; if one fails, those already loaded are freed. */
export async function loadAdapters(
  adapters: readonly Followed[],
  at: (followed: Followed) => Promise<AdapterSource>,
): Promise<LoadedAdapter[]> {
  const loaded: LoadedAdapter[] = [];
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
export function ofMediaType(loaded: readonly LoadedAdapter[]): AdaptersOf {
  return (mediaType) =>
    loaded
      .filter((one) => essence(one.mediaType) === essence(mediaType))
      .map(({ adapter }) => adapter);
}
