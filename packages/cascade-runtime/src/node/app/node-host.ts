// The host `podApi` reads on Node: the pods are folders in `folder`, the reference tables are kept beside them.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { PodHost } from "../../app/pod-api.js";
import {
  checkSecret,
  type KeepStore,
  openPod,
  tablesBeside,
} from "../../index.js";
import { podReads } from "../pod-reads.js";
import {
  deletePod,
  podNames,
  podTitle,
  restoreKits,
  titleInManifest,
} from "./pods.js";

/**
 * The pods in `folder` and their tables, for `podApi`. With `opensEncrypted` false, an encrypted pod is refused rather
 * than asked for its words; `unsaid(kind, error)` is told when the tables cannot say what a page would name. With
 * `store`, each pod opens keeping a store (#1124), and the store's calls answer over it.
 */
export function nodeHost({
  folder,
  opensEncrypted = true,
  unsaid = () => {},
  store,
}: {
  folder: string;
  opensEncrypted?: boolean;
  unsaid?: (kind: string, error: Error) => void;
  store?: KeepStore;
}): PodHost {
  return {
    pods: {
      names: () => podNames(folder),
      title: async (name) =>
        (await podTitle(name, folder)) ?? titleInManifest(name, folder),
      open: (name, options) =>
        openPod(
          join(folder, name),
          store === undefined ? options : { ...options, store },
        ),
      checkSecret: (name, secret) => checkSecret(join(folder, name), secret),
      async remove(names, { all = false } = {}) {
        for (const name of names) await deletePod(name, folder);
        if (all)
          await rm(join(folder, ".answers"), { recursive: true, force: true });
      },
    },
    compact: (name, pod, input) =>
      podReads({ names: async () => [name], open: async () => pod }).compact!({
        ...input,
        pod: name,
      }),
    samples: [],
    restore: () => restoreKits(folder),
    tables: () => tablesBeside(folder),
    checkTables: async () =>
      (await tablesBeside(folder)).check({ cache: "no-cache" }),
    opensEncrypted,
    unsaid,
  };
}
