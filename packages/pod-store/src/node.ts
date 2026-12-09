import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Files, KeptStore } from "@cascade-runtime/runtime";
import { openDatabase } from "@cascade-runtime/runtime/node";
import { PodStore, Reads } from "./index.js";
import { type EntriesRead, entriesRead } from "./conformance.js";
import { PodIndex } from "./pod-index.js";

export * from "./calls.js";
export * from "./conformance.js";
export * from "./entries.js";
export * from "./entry-rows.js";
export * from "./pod-index.js";

function sql(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../sql/${name}`, import.meta.url)),
    "utf8",
  );
}

/** The layout's SQL, as the package ships it. */
export function layoutSql(): string {
  return sql("layout.sql");
}

/** The tables and views of what the store works out, as the package ships them. */
export function derivedSql(): string {
  return sql("derived.sql");
}

/** A new store in the file at `path`, or in memory for `:memory:`, with the tables of what it works out. */
export function newPodStore(path = ":memory:"): PodStore {
  const store = PodStore.made(openDatabase(path), layoutSql());
  store.db.exec(derivedSql());
  return store;
}

/** Writes the clinical folder `Reads.clinical` gives into `folder`, one JSON file per kind; returns the files' names. */
export function writeClinical(store: PodStore, folder: string): string[] {
  mkdirSync(folder, { recursive: true });
  const files = new Reads(store.db).clinical();
  for (const [name, records] of files)
    writeFileSync(
      join(folder, name),
      `${JSON.stringify(records, null, 2)}
`,
    );
  return [...files.keys()];
}

/**
 * A store kept beside a pod, in memory, for `openPod`'s `store` option: every RDF file the pod holds taken in when it
 * opens, then every file a step writes as the step writes it; read for what the pod holds of the records a step names,
 * and by the store's calls.
 */
export async function keptStore(
  pod: Pick<Files, "read" | "list">,
  address: string,
): Promise<
  KeptStore & { readonly index: PodIndex; readonly reads: StoreCalls }
> {
  const index = new PodIndex(newPodStore(), pod, address);
  await index.take((await pod.list("")).sort());
  const { calls, reads } = index;
  return {
    index,
    held: index.held,
    async written(files) {
      await index.take(files);
    },
    reads: {
      record: (id, options) => reads.record(id, options),
      counts: () => reads.counts(),
      review: () => reads.review(),
      imports: (options) => reads.imports(options),
      import: (id) => reads.import(id),
      subject: () => reads.subject(),
      entries: (options) => calls.entries(options),
      entry: (id) => calls.entry(id),
    },
  };
}

/** The store's read calls, as the model's tools call them. */
export interface StoreCalls {
  record: Reads["record"];
  counts: Reads["counts"];
  review: Reads["review"];
  imports: Reads["imports"];
  import: Reads["import"];
  subject: Reads["subject"];
  entries: PodIndex["calls"]["entries"];
  entry: PodIndex["calls"]["entry"];
}

/** The conformance command's reading of a replayed pod's entries, from a store in memory (#1124). */
export function conformanceEntries(
  pod: Pick<Files, "read">,
  address: string,
  paths: readonly string[],
  lens?: Parameters<typeof entriesRead>[4],
): Promise<EntriesRead> {
  return entriesRead(() => newPodStore(), pod, address, paths, lens);
}
