import type { Exported, ImportAnswer, Pod } from "cascade-runtime";
import { subjectSession } from "./writing.js";

/**
 * An import, on a session for the pod's subject (the pod must be opened with an app), after which the person said yes
 * to every patient it names: it files the records, an About for each patient it names, and the matcher runs on the
 * import. An import claims nothing by itself.
 */
export async function importClaimingEveryProfile(
  pod: Pod,
  files: string | Exported,
): Promise<ImportAnswer> {
  return (await subjectSession(pod)).import(files, {
    claimProfiles: (named) => named,
  });
}
