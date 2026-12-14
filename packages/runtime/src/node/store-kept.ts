import type { ConformanceOptions } from "../conformance.js";
import type { Files } from "../files.js";
import type { Layout } from "../layout.js";

/** What makes the pod store kept beside a replayed pod. */
export type KeptStore = NonNullable<ConformanceOptions["keptStore"]>;

/** What the commands read of `@cascade-runtime/pod-store/node`. */
interface PodStoreNode {
  readonly keptStore?: (
    pod: Files,
    address: string,
    beside: undefined,
    inputs: { readonly layout: Layout },
  ) => ReturnType<KeptStore>;
  readonly conformanceEntries?: ConformanceOptions["entriesOf"];
  readonly writeClinical?: (store: unknown, folder: string) => string[];
}

const NAME = "@cascade-runtime/pod-store/node";

/**
 * The pod store's Node build, which builds on this package and so is loaded when a command runs rather than imported:
 * an optional peer, `tsc -b packages/cascade-runtime` builds it.
 */
export async function podStoreNode<Key extends keyof PodStoreNode>(
  ...needed: Key[]
): Promise<Required<Pick<PodStoreNode, Key>>> {
  let built: PodStoreNode;
  try {
    built = (await import(NAME)) as PodStoreNode;
  } catch (error) {
    throw new Error(
      `${NAME} did not load (tsc -b packages/cascade-runtime builds it)`,
      { cause: error },
    );
  }
  for (const key of needed)
    if (built[key] === undefined)
      throw new Error(
        `${NAME} loaded but has no \`${key}\`: its build is stale (tsc -b packages/cascade-runtime builds it)`,
      );
  return built as Required<Pick<PodStoreNode, Key>>;
}

/** The pod store kept beside each replayed pod, in memory, which the matcher runs over (#1124). */
export async function storeKept(): Promise<KeptStore> {
  const { keptStore } = await podStoreNode("keptStore");
  return (pod, address, layout) =>
    keptStore(pod, address, undefined, { layout });
}
