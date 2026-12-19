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
  const read: { name: string; entries: readonly IndexEntry[] }[] = [];
  for (const importer of importers) {
    const entries = await importer.index(files, path);
    if (entries !== undefined) read.push({ name: importer.name, entries });
  }
  const [first, ...others] = read;
  if (first === undefined || others.length > 0)
    throw new Error(
      `${read.length} of the importers ${importers.map(({ name }) => name).join(", ") || "none"} read ${path}, not one`,
    );
  const { entries } = first;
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
