import type { Pod } from "../src/pod.js";
/** A read of the pod's store a screen makes, by the name its seconds are kept under. */
export type StoreRead = readonly [
  name: string,
  read: (store: NonNullable<Pod["store"]>) => unknown,
];

/** Each entries list of a kind, with its status where the screen filters by one. */
export const entriesOf = (kind: string, status?: string): StoreRead => [
  `entries:${kind}${status === undefined ? "" : `:${status}`}`,
  (store) =>
    store.entries?.({ kind, ...(status === undefined ? {} : { status }) }),
];

/** Runs a store read of the opened pod. */
export async function readStore(pod: Pod, [, read]: StoreRead) {
  return read(pod.store);
}
