// `@cascade-runtime/pod-store/browser`: the store a browser keeps beside each pod (#1124), over SQLite's WebAssembly
// build, its SQL bundled with it. Bundled by esbuild, which reads each `.sql` file as text.
import type { Files } from "@cascade-runtime/runtime";
import { IndexedDbFiles } from "@cascade-runtime/runtime/web";
import layout from "../../sql/layout.sql";
import derived from "../../sql/derived.sql";
import { type Kept, keptOn, type Making, type StoreSql } from "./kept.js";
import { sqlite } from "./wasm-database.js";
import { type StoreImages, wasmShelf } from "./wasm-shelf.js";

export * from "./calls.js";
export * from "./entries.js";
export * from "./entry-rows.js";
export * from "./pod-index.js";
export type { Kept, StoreCalls } from "./kept.js";

/** The runtime's commit, which the browser build defines; a build that defines none makes its store at every open. */
declare const CASCADE_RUNTIME_COMMIT: string | undefined;

const SQL: StoreSql = {
  layout,
  derived,
  build:
    typeof CASCADE_RUNTIME_COMMIT === "string"
      ? CASCADE_RUNTIME_COMMIT
      : `unbuilt-${Date.now()}`,
};

/** What names the IndexedDB database a pod's store is kept in, before the place `openPod` gives: the pod's name. */
export const STORE_DATABASE = "cascade-store:";
/** The one file that database holds: the store's database file, as SQLite writes it. */
const IMAGE = "store.db";

async function imageFiles(place: string): Promise<IndexedDbFiles> {
  const name = STORE_DATABASE + place;
  return IndexedDbFiles.open(name, `${name}/`);
}

/** Runs `use` on the IndexedDB database a pod's store is kept in, and closes it after. */
async function withImages<T>(
  place: string,
  use: (files: IndexedDbFiles) => Promise<T>,
): Promise<T> {
  const files = await imageFiles(place);
  try {
    return await use(files);
  } finally {
    files.close();
  }
}

/** Each pod's store kept as its database file in the IndexedDB database `cascade-store:<pod>`. */
const IN_INDEXEDDB: StoreImages = {
  read: (place) => withImages(place, (files) => files.read(IMAGE)),
  write: (place, image) =>
    withImages(place, (files) => files.write(IMAGE, image)),
  remove: (place) => withImages(place, (files) => files.remove([IMAGE])),
};

/**
 * A store kept beside a pod in a browser, for `openPod`'s store: every RDF file the pod holds taken in when it opens,
 * then every file a step writes as the step writes it. Given `beside`, the store is kept between sessions in IndexedDB;
 * one kept at the pod's revision now is opened as it is, and any other is made again from the pod's files. Without it
 * (a pod in memory, or an encrypted one, whose store is never written in the clear) the store is in memory.
 */
export async function keptStore(
  pod: Pick<Files, "read" | "list">,
  address: string,
  beside?: { readonly path: string; revision(): Promise<string> },
  making?: Making,
): Promise<Kept> {
  return keptOn(
    wasmShelf(await sqlite(), SQL, IN_INDEXEDDB),
    SQL,
    pod,
    address,
    beside,
    making,
  );
}

/** Deletes the store kept for the pod `place`, as deleting the pod does. */
export function deleteKeptStore(place: string): Promise<void> {
  return IndexedDbFiles.delete(STORE_DATABASE + place);
}
