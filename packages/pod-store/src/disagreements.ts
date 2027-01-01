import type { Database } from "@cascade-runtime/runtime";

// What an entry's records disagree on (the vocabulary's runtime/currency.feature, C6h): each member is kept with the word
// it says, if it says one, and whether it says none of no (`entry_member.says`, `affirms`, which src/entry-rows.ts works
// out), and the pairs are found on read, so that a record of another entry that comes, goes or changes writes no row.

/** The words of cascade:EntryDisagreements, each with the concept a person's Acknowledged names. */
export const DISAGREEMENTS = {
  "do-not-take": "cascade:DoNotTakeDisagreement",
  "says-no": "cascade:SaysNoDisagreement",
} as const;
export type DisagreementWord = keyof typeof DISAGREEMENTS;

/** The words that a record says of each medicine with a code of its own, in its entry or not. */
const ACROSS_ENTRIES = "'do-not-take'";

/** A record of an entry, and the one it stands beside that states what the entry's status does not. */
export interface Disagreement {
  readonly entry: string;
  readonly word: DisagreementWord;
  readonly record: string;
  readonly other: string;
}

/** The pairs within an entry, of `from`, which names `said`, a member that says a word. */
const WITHIN = (from: string) =>
  `SELECT said.entry, said.says AS word, yes.record, said.record AS other
   FROM ${from}
   CROSS JOIN entry_member yes INDEXED BY entry_member_entry ON yes.entry = said.entry AND yes.affirms = 1`;

/** Each code of a record that says a word of other entries' medicines too: few, or none, whatever the pod holds. */
const SAID_OF = `said_of (says, record, predicate, code) AS MATERIALIZED (
  SELECT said.says, said.record, code.predicate, code.object
  FROM entry_member said INDEXED BY entry_member_says
  CROSS JOIN current ON current.record = said.record
  CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version
    AND code.predicate IN ('cascade:rxNormCode', 'cascade:ndcCode')
  WHERE said.says IN (${ACROSS_ENTRIES}))`;

/** A statement prepared when it is first run: most pods say nothing of the kind, and an open asks for none. */
function once(make: () => ReturnType<Database["prepare"]>) {
  let made: ReturnType<Database["prepare"]> | undefined;
  return () => (made ??= make());
}

export class Disagreements {
  readonly #any;
  readonly #within;
  readonly #across;
  readonly #allWithin;
  readonly #allAcross;
  readonly #seen;

  constructor(db: Database) {
    this.#any = once(() =>
      db.prepare(
        `SELECT 1 FROM entry_member INDEXED BY entry_member_says WHERE says IN (${ACROSS_ENTRIES}) LIMIT 1`,
      ),
    );
    this.#within = once(() =>
      db.prepare(
        WITHIN(
          `json_each(?) wanted
         CROSS JOIN entry_member said INDEXED BY entry_member_entry ON said.entry = wanted.value AND said.says IS NOT NULL`,
        ),
      ),
    );
    // From the page's own medicines: what each has for a code is looked up among those said of.
    this.#across = once(() =>
      db.prepare(
        `WITH ${SAID_OF}
       SELECT DISTINCT yes.entry, said_of.says AS word, yes.record, said_of.record AS other
       FROM json_each(?) wanted
       CROSS JOIN entry_member yes INDEXED BY entry_member_entry ON yes.entry = wanted.value AND yes.affirms = 1
       CROSS JOIN current ON current.record = yes.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version
         AND code.predicate IN ('cascade:rxNormCode', 'cascade:ndcCode')
       JOIN said_of ON said_of.predicate = code.predicate AND said_of.code = code.object`,
      ),
    );
    this.#allWithin = once(() =>
      db.prepare(
        WITHIN("entry_member said INDEXED BY entry_member_says") +
          " WHERE said.says IS NOT NULL",
      ),
    );
    // From what is said: who else has the code.
    this.#allAcross = once(() =>
      db.prepare(
        `WITH ${SAID_OF}
       SELECT DISTINCT yes.entry, said_of.says AS word, yes.record, said_of.record AS other
       FROM said_of
       CROSS JOIN other code INDEXED BY other_value ON code.predicate = said_of.predicate AND code.object = said_of.code
       CROSS JOIN current ON current.version = code.subject
       CROSS JOIN entry_member yes ON yes.record = current.record AND yes.affirms = 1`,
      ),
    );
    // The Acknowledgeds of a word that count and a person made, with each record they name and whether the document its
    // current revision came from is among those they were shown from (N16).
    this.#seen = once(() =>
      db.prepare(
        `SELECT judgment.iri, judgment.answers_warning_of_kind AS warning, member.member,
              NOT EXISTS (SELECT 1 FROM current
                          JOIN revision_document given ON given.revision = current.revision
                          WHERE current.record = member.member
                            AND NOT EXISTS (SELECT 1 FROM judgment_derived_from shown
                                            WHERE shown.judgment = judgment.iri AND shown.source = given.document)) AS as_shown
       FROM persons_judgment judgment
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri
       WHERE judgment.verdict = 'cascade:Acknowledged' AND judgment.answers_warning_of_kind IN (${Object.values(
         DISAGREEMENTS,
       )
         .map((concept) => `'${concept}'`)
         .join(", ")})`,
      ),
    );
  }

  /** The words of each of the entries that has one, in the order the vocabulary gives them. */
  wordsOf(
    entries: readonly string[],
  ): ReadonlyMap<string, readonly DisagreementWord[]> {
    const wanted = JSON.stringify(entries);
    const found = new Map<string, Set<unknown>>();
    for (const { entry, word } of [
      ...this.#within().all(wanted),
      ...(entries.length === 0 || this.#any().get() === undefined
        ? []
        : this.#across().all(wanted)),
    ])
      found.set(
        String(entry),
        (found.get(String(entry)) ?? new Set()).add(word),
      );
    return new Map(
      [...found].map(([entry, words]) => [
        entry,
        (Object.keys(DISAGREEMENTS) as DisagreementWord[]).filter((word) =>
          words.has(word),
        ),
      ]),
    );
  }

  /** Every pair in the pod, each once. */
  all(): Disagreement[] {
    const pairs = new Map(
      [
        ...this.#allWithin().all(),
        ...(this.#any().get() === undefined ? [] : this.#allAcross().all()),
      ].map((row) => [
        JSON.stringify([
          row["entry"],
          row["word"],
          row["record"],
          row["other"],
        ]),
        row as unknown as Disagreement,
      ]),
    );
    return [...pairs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, it]) => it);
  }

  /**
   * What a person has yet to see of each entry, by word, with the records on both sides: an entry's word is seen once an
   * Acknowledged of it names every one of them, each as it was shown.
   */
  unseen(): {
    readonly entry: string;
    readonly word: DisagreementWord;
    readonly records: readonly string[];
  }[] {
    const sides = new Map<
      string,
      { entry: string; word: DisagreementWord; records: Set<string> }
    >();
    for (const { entry, word, record, other } of this.all()) {
      const key = `${entry} ${word}`;
      const side = sides.get(key) ?? { entry, word, records: new Set() };
      sides.set(key, side);
      side.records.add(record).add(other);
    }
    if (sides.size === 0) return [];
    const seen = new Map<string, { warning: string; records: Set<string> }>();
    for (const row of this.#seen().all()) {
      const answer = seen.get(String(row["iri"])) ?? {
        warning: String(row["warning"]),
        records: new Set(),
      };
      seen.set(String(row["iri"]), answer);
      if (Number(row["as_shown"]) === 1)
        answer.records.add(String(row["member"]));
    }
    return [...sides.values()]
      .filter(
        ({ word, records }) =>
          ![...seen.values()].some(
            (answer) =>
              answer.warning === DISAGREEMENTS[word] &&
              [...records].every((record) => answer.records.has(record)),
          ),
      )
      .map((side) => ({ ...side, records: [...side.records].sort() }));
  }
}
