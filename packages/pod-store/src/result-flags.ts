// What the columns `result_flag`, `result_flag_words` and `result_components` of an entry say, as every read gives it (the
// vocabulary's C6i).
import type { FlaggedPart } from "./entry-rows.js";
import type { FlaggedComponent } from "./includes.js";
import type { Meanings } from "./meanings.js";

/** The codes an entry's `result_flag` holds, and as a read gives them: one code, or the list of them. */
export function flagOf(held: unknown): {
  readonly flag?: string | readonly string[];
  readonly flags: readonly string[];
} {
  if (held == null) return { flags: [] };
  const flags = JSON.parse(String(held)) as string[];
  return { flag: flags.length === 1 ? flags[0]! : flags, flags };
}

/** The words its sources gave for a flag, as an entry's row holds them; nothing where it holds none. */
export function flagWordsOf(row: Readonly<Record<string, unknown>>): {
  readonly flagWords?: readonly string[];
} {
  return row["result_flag_words"] == null
    ? {}
    : { flagWords: JSON.parse(String(row["result_flag_words"])) as string[] };
}

/** The flagged components an entry's row holds, as a read gives them; nothing where it holds none. */
export function flaggedComponentsOf(
  row: Readonly<Record<string, unknown>>,
  meanings?: Meanings,
): { readonly flaggedComponents?: readonly FlaggedComponent[] } {
  if (row["result_components"] == null) return {};
  const parts = JSON.parse(String(row["result_components"])) as FlaggedPart[];
  return {
    flaggedComponents: parts.map(({ flags, ...part }) => {
      const meaning = meanings?.flagMeaning(flags);
      return {
        ...part,
        flag: flags.length === 1 ? flags[0]! : flags,
        ...(meaning === undefined ? {} : { flagMeaning: meaning }),
      };
    }),
  };
}
