import type { Exported, Imported, Pod } from "cascade-runtime";

/**
 * An import after which the person said yes to every patient it names: it files the records, an About for each
 * patient it names, and the matcher runs on the import. An import claims nothing by itself.
 */
export function importClaimingEveryProfile(
  pod: Pod,
  files: string | Exported,
): Promise<Imported> {
  return pod.import(files, { claimProfiles: (named) => named });
}
