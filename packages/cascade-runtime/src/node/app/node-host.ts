// The host `podApi` reads on Node: the pods are folders in `folder`, the reference tables are kept beside them.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { PodHost } from "../../app/pod-api.js";
import {
  type AppPackage,
  checkSecret,
  type KeepStore,
  openPod,
  type Pod,
  tablesBeside,
} from "../../index.js";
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
 * Each pod opens keeping a store (#1124), kept as `store` says (beside the pod, by default), and the store's calls
 * answer over it. With `app`, its package.json's name and version, each pod opens with the app, and the pod API's
 * writes are made on a session for the pod's owner, the app's one person; with none, it writes nothing.
 */
export function nodeHost({
  folder,
  opensEncrypted = true,
  unsaid = () => {},
  store,
  app,
}: {
  folder: string;
  opensEncrypted?: boolean;
  unsaid?: (kind: string, error: Error) => void;
  store?: KeepStore;
  app?: AppPackage;
}): PodHost {
  return {
    ...(app !== undefined && {
      session: (pod: Pod) => pod.session({ requestingPerson: pod.owner }),
    }),
    pods: {
      names: () => podNames(folder),
      title: async (name) =>
        (await podTitle(name, folder)) ?? titleInManifest(name, folder),
      open: (name, options) =>
        openPod(join(folder, name), {
          ...options,
          ...(store === undefined ? {} : { store }),
          ...(app === undefined ? {} : { app }),
        }),
      checkSecret: (name, secret) => checkSecret(join(folder, name), secret),
      async remove(names, { all = false } = {}) {
        for (const name of names) await deletePod(name, folder);
        if (all)
          await rm(join(folder, ".answers"), { recursive: true, force: true });
      },
    },
    samples: [],
    restore: () => restoreKits(folder),
    tables: () => tablesBeside(folder),
    checkTables: async () =>
      (await tablesBeside(folder)).check({ cache: "no-cache" }),
    opensEncrypted,
    unsaid,
  };
}
