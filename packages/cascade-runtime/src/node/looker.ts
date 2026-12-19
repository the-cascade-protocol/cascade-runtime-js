// What the conformance run does for `the download {name} is looked at for its patients`: the `look` call with patients
// asked, on the story's download or pull, over a pod store made from the replayed pod's files as they stand.
import type { IndexEntry, Looker } from "@cascade-runtime/runtime";
import { countedProfiles, lookedSources } from "../look.js";
import { keptStore } from "./store.js";

/** Looks at the download or the pull as `pod.look(files, { patients: true })` does, and writes nothing. */
export const looker: Looker = async ({
  pod,
  files,
  path,
  importers,
  address,
  layout,
}) => {
  let entries: readonly IndexEntry[] | undefined;
  for (const importer of importers) {
    entries = await importer.index(files, path);
    if (entries !== undefined) break;
  }
  if (entries === undefined)
    throw new Error(
      `no importer of ${importers.map(({ name }) => name).join(", ") || "none"} reads ${path}`,
    );
  const kept = await keptStore(pod.files, address, undefined, { layout });
  try {
    const sources = lookedSources(
      entries,
      kept.held.sourcesOf(),
      countedProfiles(kept.reads.subjects()),
    );
    return { wrote: [], answered: { answer: { sources }, named: {} } };
  } finally {
    await kept.close?.();
  }
};
