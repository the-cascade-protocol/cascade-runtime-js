// What the columns `result_flag` and `result_flag_words` of an entry say, as every read gives it (the vocabulary's C6i).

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
