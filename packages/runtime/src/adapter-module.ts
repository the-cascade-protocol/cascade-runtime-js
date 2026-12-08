/**
 * An adapter that converts by its own module: the WebAssembly module its repository builds into `dist/`, which holds
 * the adapter's rules and the converter. The runtime gives it the adapter's files and each document, and knows nothing
 * else of it.
 */

import {
  type BridgeDocument,
  BridgeError,
  type Conversion,
  type ConvertOptions,
  type Description,
  type LoadedAdapter,
} from "./bridge.js";
import type { Files } from "./files.js";

/** The module's JavaScript, in the adapter's files. */
export const MODULE_GLUE = "dist/adapter.js";
/** The WebAssembly module, in the adapter's files. */
export const MODULE_WASM = "dist/adapter_bg.wasm";

interface Converter {
  accepts(document: Uint8Array): boolean;
  /** Throws an `Error` named `BridgeError` with a `kind`, as `isBridgeError` reads one. */
  convert(
    document: Uint8Array,
    facts?: string,
    factsIri?: string,
    notCarried?: boolean,
  ): {
    readonly graph: Uint8Array;
    readonly notCarried?: Conversion["notCarried"];
  };
  free(): void;
}

/** What every adapter's module exports. */
export interface AdapterModule {
  initSync(module: { module: Uint8Array }): unknown;
  readonly Adapter: {
    new (files: Map<string, string>): Converter;
    /** The media type of the documents the adapter reads. */
    mediaType(): string;
    /** The adapter's files the module is made from: each a path, or a folder, ending `/`, for every file in it. */
    files(): string[];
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
 * The adapter of these files as its own module loads it, or none where the files hold no module. The module is started
 * when a call first needs it, and again after it traps.
 */
export async function loadOwnModule(
  files: Files,
  iri: string = files.iri,
): Promise<{ description: Description; adapter: LoadedAdapter } | undefined> {
  const [glue, wasm] = await Promise.all([
    files.read(MODULE_GLUE),
    files.read(MODULE_WASM),
  ]);
  if (glue === undefined || wasm === undefined) return undefined;

  const instance = async (): Promise<AdapterModule> => {
    const module = await imported(glue);
    module.initSync({ module: wasm });
    return module;
  };
  let first: AdapterModule | undefined = await instance();
  const module = first;
  const listed = (
    await Promise.all(
      module.Adapter.files().map((path) =>
        path.endsWith("/") ? files.list(path) : [path],
      ),
    )
  ).flat();

  const starting = async (): Promise<Converter> => {
    const fresh = first ?? (await instance());
    first = undefined;
    const given = new Map<string, string>();
    for (const path of listed) {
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
  let started: Promise<Converter> | undefined;
  const running = async <T>(call: (on: Converter) => T): Promise<T> => {
    const now = (started ??= starting());
    now.catch(() => {
      if (started === now) started = undefined;
    });
    const on = await now;
    try {
      return call(on);
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error;
      if (started === now) started = undefined;
      throw new BridgeError("bridge", `the adapter's module: ${error.message}`);
    }
  };

  return {
    description: {
      graph: new Uint8Array(),
      iri,
      sourceMediaType: module.Adapter.mediaType(),
      envelopes: [],
      loadFiles: [MODULE_GLUE, MODULE_WASM, ...listed],
      crateFiles: [],
    },
    adapter: {
      accepts: (document: BridgeDocument) =>
        running((on) => on.accepts(document.bytes)),
      convert: (
        document: BridgeDocument,
        options?: ConvertOptions,
      ): Promise<Conversion> =>
        running((on) => {
          const { graph, notCarried } = on.convert(
            document.bytes,
            document.facts && text(document.facts.bytes),
            document.facts?.iri,
            options?.notCarried,
          );
          return {
            graph,
            detected: true,
            ...(notCarried?.length ? { notCarried } : {}),
          };
        }),
      free: async () => {
        const last = started;
        started = undefined;
        (await last?.catch(() => undefined))?.free();
      },
    },
  };
}
