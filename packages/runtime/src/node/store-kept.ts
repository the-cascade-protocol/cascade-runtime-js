import type { ConformanceOptions } from "../conformance.js";

/** What makes the pod store kept beside a replayed pod. */
export type KeptStore = NonNullable<ConformanceOptions["keptStore"]>;

/** The pod store kept beside each replayed pod, in memory, which the matcher runs over (#1124). */
export async function storeKept(): Promise<KeptStore> {
  const name = "@cascade-runtime/pod-store/node";
  const built = (await import(name)) as { keptStore?: KeptStore };
  if (built.keptStore === undefined)
    throw new Error(
      `${name} loaded but has no \`keptStore\`: its build is stale (tsc -b packages/cascade-runtime builds it)`,
    );
  const kept = built.keptStore;
  return (pod, address) => kept(pod, address);
}
