import type { Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { PodStore } from "./index.js";
import { keptBy, noteKept, type StoreShelf, type StoreSql } from "./kept.js";
import { openWasmDatabase } from "./wasm-database.js";

/** Where the database file of a store in memory is kept between sessions, by the place `openPod` gives. */
export interface StoreImages {
  read(place: string): Promise<Uint8Array | undefined>;
  write(place: string, image: Uint8Array): Promise<void>;
  remove(place: string): Promise<void>;
}

/**
 * A shelf of stores over SQLite's WebAssembly build: each store in memory while its pod is open, and kept as its
 * database file in `images` between sessions, written when it is made, after each step and as the pod closes, and read
 * back at the next open.
 */
export function wasmShelf(
  sqlite3: Sqlite3Static,
  sql: StoreSql,
  images: StoreImages,
): StoreShelf {
  const made = (image?: Uint8Array): PodStore => {
    const db = openWasmDatabase(sqlite3, image);
    if (image !== undefined) return PodStore.reopened(db, sql.layout);
    const store = PodStore.made(db, sql.layout);
    db.exec(sql.derived);
    return store;
  };
  return {
    async open(place, by, revision) {
      const image = await images.read(place);
      if (image === undefined) return undefined;
      try {
        const store = made(image);
        if (keptBy(store, by, revision)) return store;
        store.db.close();
      } catch {
        // An image that is no store this runtime kept is made again.
      }
      await images.remove(place);
      return undefined;
    },
    make: () => made(),
    async keep(store, place, by, revision) {
      noteKept(store, by, revision);
      const image = (store.db as unknown as { image(): Uint8Array }).image();
      store.db.close();
      await images.write(place, image);
    },
    async save(store, place, by, revision) {
      noteKept(store, by, revision);
      await images.write(
        place,
        (store.db as unknown as { image(): Uint8Array }).image(),
      );
    },
  };
}
