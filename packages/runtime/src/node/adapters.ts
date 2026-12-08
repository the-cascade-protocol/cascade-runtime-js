import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Followed } from "../config.js";
import {
  type LoadedAdapter,
  loadAdapter,
  type AdapterSource,
} from "../load-adapter.js";
import type { Components } from "./components.js";
import { FolderFiles } from "./folder-files.js";
import type { Resolved } from "./resolver.js";

/** Where a resolved adapter's files are read from. */
export const sourceOf = (resolved: Resolved): AdapterSource => ({
  iri: resolved.iri,
  files: new FolderFiles(resolved.folder, resolved.iri),
});

async function stamp(folder: string, path: string): Promise<string> {
  const found = await stat(join(folder, path)).catch(() => undefined);
  return `${found?.size}:${found?.mtimeMs}`;
}

interface Shared {
  readonly loaded: LoadedAdapter;
  /** Each file the adapter is made from, as it was when the adapter was loaded. */
  readonly stamps: ReadonlyMap<string, string>;
}

/** One live adapter for each adapter folder: a change of its version or of a file it is made from replaces it. */
const shared = new Map<string, Promise<Shared>>();

async function stamps(
  folder: string,
  files: readonly string[],
): Promise<Map<string, string>> {
  return new Map(
    await Promise.all(
      files.map(async (path) => [path, await stamp(folder, path)] as const),
    ),
  );
}

async function same(found: Shared, resolved: Resolved): Promise<boolean> {
  if (found.loaded.iri !== resolved.iri) return false;
  const now = await stamps(resolved.folder, [...found.stamps.keys()]);
  return [...found.stamps].every(([path, was]) => now.get(path) === was);
}

async function loadShared(resolved: Resolved): Promise<Shared> {
  const loaded = await loadAdapter(sourceOf(resolved));
  return { loaded, stamps: await stamps(resolved.folder, loaded.files) };
}

/**
 * Each adapter of cascade-runtime.json, resolved, loaded once per process and shared by every later caller: a pod
 * that closes lets go of nothing. What the adapter is made from is looked at again on every call, by its version and by
 * each file's size and time of change; what differs loads again, and the adapter it replaces is freed. The adapters
 * are returned in the order given, which decides the first that accepts a document.
 */
export async function loadSharedAdapters(
  adapters: readonly Followed[],
  components: Components,
): Promise<LoadedAdapter[]> {
  return Promise.all(
    adapters.map(async (followed): Promise<LoadedAdapter> => {
      const resolved = await components.adapter(followed);
      for (;;) {
        const live = shared.get(resolved.folder);
        const found = await live?.catch(() => undefined);
        // Another caller may have replaced it while this one looked: this one looks at that one instead.
        if (shared.get(resolved.folder) !== live) continue;
        if (found !== undefined && (await same(found, resolved))) {
          if (shared.get(resolved.folder) !== live) continue;
          return {
            ...found.loaded,
            adapter: { ...found.loaded.adapter, free: async () => {} },
          };
        }
        const loading = loadShared(resolved);
        shared.set(resolved.folder, loading);
        loading.catch(() => {
          if (shared.get(resolved.folder) === loading)
            shared.delete(resolved.folder);
        });
        void found?.loaded.adapter.free().catch(() => undefined);
      }
    }),
  );
}
