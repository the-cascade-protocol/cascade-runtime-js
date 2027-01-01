import type { Database } from "@cascade-runtime/runtime";
import { ListedUses } from "./listed-uses.js";
import { answersBoth, type Question, TakingAnswers } from "./taking-answers.js";
import { long } from "./terms.js";

// What an entry's records disagree on (the vocabulary's runtime/currency.feature, C6h): each member is kept with the word
// it says, if it says one, whether it says none of no and whether it is in use (`entry_member.says`, `affirms`, `in_use`, which src/entry-rows.ts works
// out), and the pairs are found on read, so that a record of another entry that comes, goes or changes writes no row.

/**
 * The words of cascade:EntryDisagreements, each with the concept a person's Acknowledged names; null for one that asks
 * whether the person takes the medication, which a Taking, a StoppedTaking or a NotSureIfTaking answers, or whether the
 * allergy is still there, which a StillPresent, a NoLongerPresent or a NotSureIfPresent does. Of a condition it asks nothing.
 */
export const DISAGREEMENTS = {
  "do-not-take": "cascade:DoNotTakeDisagreement",
  "says-no": "cascade:SaysNoDisagreement",
  "one-stopped": null,
  "no-stop-date": null,
  "still-active": null,
} as const;
/**
 * The words of a result's value and flags (C6i), which the review has no item of: what it asks of two results is the matcher's
 * finding of them.
 */
const OF_A_RESULT = [
  "different-result-values",
  "different-result-units",
  "critical-value-not-shown",
  "flag-not-shown",
] as const;
export type ResultWord = (typeof OF_A_RESULT)[number];
export const isOfAResult = (word: DisagreementWord): word is ResultWord =>
  (OF_A_RESULT as readonly string[]).includes(word);
/** The word of an act that was done and whose number names a plan too (C2, step 2c, C6h), which asks nothing. */
const NAMES_A_PLAN = "same-number-plan";
export type DisagreementWord =
  keyof typeof DISAGREEMENTS | ResultWord | typeof NAMES_A_PLAN;
/** Whether the review lists the word. */
const isAsked = (word: DisagreementWord): word is keyof typeof DISAGREEMENTS =>
  word in DISAGREEMENTS;
/** Every word, in the order the vocabulary gives them. */
const WORDS: readonly DisagreementWord[] = [
  ...(Object.keys(DISAGREEMENTS) as (keyof typeof DISAGREEMENTS)[]),
  ...OF_A_RESULT,
  NAMES_A_PLAN,
];

/** The word that a record says of each medicine with a code of its own, in its entry or not. */
const ACROSS_ENTRIES = "'do-not-take'";

/** The codes by which two medicines are one. */
const CODES = "'cascade:rxNormCode', 'cascade:ndcCode'";

/** That `yes` is a medicine: a pharmacy's fill, which has the same codes, is none (do-not-take-disagreements.rq). */
const IS_MEDICINE =
  "record ON record.iri = yes.record AND record.kind = 'cascade:PrescribedOrReportedMedication'";

/** A record of an entry that says none of no, and the one it stands beside that says so. */
export interface Disagreement {
  readonly entry: string;
  readonly word: DisagreementWord;
  readonly record: string;
  readonly other: string;
}

/**
 * The pairs within an entry, of `from`, which names `said`, a member that says a word: each with the members that say none of
 * no; one stopped with those in use, and one of an allergy or a condition that is over with those that say it is active; one with no stop
 * date, and one whose number names a plan too, with itself; and a result, which may say more than one word, a space between them, with the record whose value the
 * entry shows, its lead where it shows none.
 */
const WITHIN = (from: string) =>
  `SELECT said.entry, said.says AS word, yes.record, said.record AS other
   FROM ${from}
   CROSS JOIN entry_member yes INDEXED BY entry_member_entry ON yes.entry = said.entry
     AND CASE said.says WHEN 'one-stopped' THEN yes.in_use = 1
                        WHEN 'still-active' THEN yes.in_use = 1
                        WHEN 'no-stop-date' THEN yes.record = said.record
                        WHEN '${NAMES_A_PLAN}' THEN yes.record = said.record
                        WHEN 'do-not-take' THEN yes.affirms = 1
                        WHEN 'says-no' THEN yes.affirms = 1
                        ELSE yes.record = (SELECT COALESCE(value_from, lead) FROM entry WHERE iri = said.entry) END`;

/** Each code of a record that says a word of other entries' medicines too: few, or none, whatever the pod holds. */
const SAID_OF = `said_of (says, record, predicate, code) AS MATERIALIZED (
  SELECT said.says, said.record, code.predicate, code.object
  FROM entry_member said INDEXED BY entry_member_says
  CROSS JOIN current ON current.record = said.record
  CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version
    AND code.predicate IN (${CODES})
  WHERE said.says = ${ACROSS_ENTRIES})`;

/** A statement prepared when it is first run: most pods say nothing of the kind, and an open asks for none. */
function once<Made>(make: () => Made): () => Made {
  let made: Made | undefined;
  return () => (made ??= make());
}

export class Disagreements {
  readonly #any;
  readonly #within;
  readonly #across;
  readonly #allWithin;
  readonly #allAcross;
  readonly #seen;
  readonly #answers;
  readonly #uses;
  readonly #reports;
  readonly #members;
  readonly #allergies;

  constructor(db: Database) {
    this.#answers = new TakingAnswers(db);
    this.#uses = once(() => new ListedUses(db));
    // The reports with a start and no stop of entries that take their status from a record in use: the others are active.
    this.#reports = once(() =>
      db.prepare(
        `SELECT member.entry, member.record FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value AND member.in_use = 1
         CROSS JOIN medication ON medication.record = member.record AND medication.lifecycle = 'cascade:MedicationUnknown'`,
      ),
    );
    this.#members = once(() =>
      db.prepare(
        `SELECT member.entry, member.record FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value`,
      ),
    );
    this.#allergies = once(() =>
      db.prepare(
        `SELECT entry.iri FROM json_each(?) wanted
         CROSS JOIN entry ON entry.iri = wanted.value AND entry.kind = 'cascade:AllergyOrIntolerance'
         WHERE EXISTS (SELECT 1 FROM entry_member member INDEXED BY entry_member_entry
                       CROSS JOIN current ON current.record = member.record
                       CROSS JOIN revision_document given ON given.revision = current.revision
                       WHERE member.entry = entry.iri AND member.in_use = 1)`,
      ),
    );
    this.#any = once(() =>
      db.prepare(
        `SELECT 1 FROM entry_member INDEXED BY entry_member_says WHERE says = ${ACROSS_ENTRIES} LIMIT 1`,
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
    // From the page's own medicines: whether any record with a code of theirs says it, so what the rest of the pod says is
    // not read.
    this.#across = once(() =>
      db.prepare(
        `SELECT DISTINCT yes.entry, ${ACROSS_ENTRIES} AS word
       FROM json_each(?) wanted
       CROSS JOIN entry_member yes INDEXED BY entry_member_entry ON yes.entry = wanted.value AND yes.affirms = 1
       CROSS JOIN ${IS_MEDICINE}
       CROSS JOIN current ON current.record = yes.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       WHERE EXISTS (
         SELECT 1 FROM other same INDEXED BY other_value
         CROSS JOIN current saying INDEXED BY current_version ON saying.version = same.subject
         CROSS JOIN entry_member said ON said.record = saying.record AND said.says = ${ACROSS_ENTRIES}
         WHERE same.predicate = code.predicate AND same.object = code.object)`,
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
       CROSS JOIN entry_member yes ON yes.record = current.record AND yes.affirms = 1
       CROSS JOIN ${IS_MEDICINE}`,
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
         .flatMap((concept) => (concept === null ? [] : [`'${concept}'`]))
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
    ]) {
      const words = found.get(String(entry)) ?? new Set();
      found.set(String(entry), words);
      for (const each of String(word).split(" ")) words.add(each);
    }
    return new Map(
      [...found].map(([entry, words]) => [
        entry,
        WORDS.filter((word) => words.has(word)),
      ]),
    );
  }

  /** Every pair in the pod, each once. */
  all(): Disagreement[] {
    const pairs = new Map(
      [
        ...this.#allWithin().all(),
        ...(this.#any().get() === undefined ? [] : this.#allAcross().all()),
      ]
        .flatMap((row) =>
          String(row["word"])
            .split(" ")
            .map((word) => ({ ...row, word }) as Record<string, unknown>),
        )
        .map((row) => [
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
   * Acknowledged of it names every one of them, each as it was shown; a word that asks whether they take the medication, once
   * an answer does; one that asks whether the allergy is still there, once the newest answers it (`answersBoth`). Of an entry with both such words, the one question is one-stopped's. Each is about the entry; but for
   * no-stop-date, one for each source that lists such medications, about the source, with the records of each entry not
   * answered: one question covers the list. An entry of two sources is under the least (cascade:listedBy, C6h).
   */
  unseen(): {
    readonly about: string;
    readonly word: DisagreementWord;
    readonly records: readonly string[];
  }[] {
    const sides = new Map<
      string,
      {
        entry: string;
        word: keyof typeof DISAGREEMENTS;
        over: Set<string>;
        active: Set<string>;
      }
    >();
    for (const { entry, word, record, other } of this.all()) {
      if (!isAsked(word)) continue;
      const key = `${entry} ${word}`;
      const side = sides.get(key) ?? {
        entry,
        word,
        over: new Set(),
        active: new Set(),
      };
      sides.set(key, side);
      side.active.add(record);
      side.over.add(other);
    }
    // Of whether it is over, an allergy alone is asked about, and only where a document says that it is active: a condition, and
    // an allergy that the person's own entry alone calls active, has the word and no question.
    const called = [...sides.values()].filter(
      ({ word }) => word === "still-active",
    );
    if (called.length > 0) {
      const allergies = new Set(
        this.#allergies()
          .all(JSON.stringify(called.map(({ entry }) => entry)))
          .map((row) => String(row["iri"])),
      );
      for (const { entry, word } of called)
        if (!allergies.has(entry)) sides.delete(`${entry} ${word}`);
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
    const asked = [
      ...new Set(
        [...sides.values()]
          .filter(({ word }) => DISAGREEMENTS[word] === null)
          .map(({ entry }) => entry),
      ),
    ];
    // An entry of an allergy has the one word alone of those that ask.
    const ofAllergies = asked.filter((entry) =>
      sides.has(`${entry} still-active`),
    );
    const ofUses = asked.filter((entry) => !ofAllergies.includes(entry));
    // What may say the same under another name: a medication's reports with no stop, and any record of an allergy.
    const alike = new Map<string, string[]>();
    for (const row of [
      ...(ofUses.length === 0
        ? []
        : this.#reports().all(JSON.stringify(ofUses))),
      ...(ofAllergies.length === 0
        ? []
        : this.#members().all(JSON.stringify(ofAllergies))),
    ]) {
      const entry = String(row["entry"]);
      const of = alike.get(entry) ?? [];
      alike.set(entry, of);
      of.push(String(row["record"]));
    }
    const shown = new Map(
      (
        [
          ["use", ofUses],
          ["presence", ofAllergies],
        ] satisfies [Question, string[]][]
      ).flatMap(([question, of]) => [
        ...this.#answers.shownTo(
          question,
          of,
          (entry) => alike.get(entry) ?? [],
        ),
      ]),
    );
    const waiting = [...sides.values()]
      .map((each) => ({
        ...each,
        records: new Set([...each.active, ...each.over]),
      }))
      .filter(({ entry, word, records, ...both }) => {
        const answers = shown.get(entry) ?? [];
        if (word === "still-active")
          return !answers.slice(0, 1).some((each) => answersBoth(each, both));
        return (
          !(word === "no-stop-date" && sides.has(`${entry} one-stopped`)) &&
          !(
            DISAGREEMENTS[word] === null
              ? answers
              : [...seen.values()].filter(
                  ({ warning }) => warning === DISAGREEMENTS[word],
                )
          ).some((answer) =>
            [...records].every((record) => answer.records.has(record)),
          )
        );
      })
      .map(({ entry, word, records }) => ({
        about: entry,
        word,
        records: [...records].sort(),
      }));
    const unstopped = waiting.filter(({ word }) => word === "no-stop-date");
    if (unstopped.length === 0) return waiting;
    const sources = this.#uses().sourcesOf(
      unstopped.flatMap(({ records }) => records),
    );
    const lists = new Map<string, string[]>();
    for (const { about, records } of unstopped) {
      const [source = about] = records
        .flatMap((record) => sources.get(record) ?? [])
        .sort((a, b) => (long(a) < long(b) ? -1 : 1));
      const names = lists.get(source) ?? [];
      lists.set(source, names);
      names.push(...records);
    }
    return [
      ...waiting.filter(({ word }) => word !== "no-stop-date"),
      ...[...lists]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([about, records]) => ({
          about,
          word: "no-stop-date" as const,
          records: records.sort(),
        })),
    ];
  }
}
