// What a term of an absence looks for, as a person writes it: the thing's name, and the kind of record its words name
// ("penicillin allergy", "allergy to penicillin", "drug allergy"). No Node.

/** What a word that ends a term names: the kind `list_entries` lists it under, and the kinds a record of it may be. */
interface KindWord {
  /** The kind whose whole list would show the thing; none when more than one kind may hold it. */
  readonly kind?: string;
  /** The kind it names when it is all the term says. */
  readonly alone: string;
  readonly among: readonly string[];
}

const one = (kind: string, ...more: string[]): KindWord => ({
  kind,
  alone: kind,
  among: [kind, ...more],
});
const ALLERGY = one("allergy");
/** An intolerance or a reaction is recorded as an allergy or as a condition ("lactose intolerance"). */
const INTOLERANCE: KindWord = {
  alone: "allergy",
  among: ["allergy", "condition"],
};
const CONDITION = one("condition");
const MEDICATION = one("medication", "dispense");
const IMMUNIZATION = one("immunization");
const PROCEDURE = one("procedure");
const LAB = one("lab-result", "observation", "report");
const OBSERVATION = one("observation", "lab-result", "report");

/** The words that name a kind, each singular. */
const KIND_WORDS: ReadonlyMap<string, KindWord> = new Map([
  ["allergy", ALLERGY],
  ["allergic", ALLERGY],
  ["hypersensitivity", ALLERGY],
  ["intolerance", INTOLERANCE],
  ["intolerant", INTOLERANCE],
  ["allergyintolerance", INTOLERANCE],
  ["reaction", INTOLERANCE],
  ["condition", CONDITION],
  ["disease", CONDITION],
  ["disorder", CONDITION],
  ["diagnosis", CONDITION],
  ["diagnoses", CONDITION],
  ["illness", CONDITION],
  ["problem", CONDITION],
  ["medication", MEDICATION],
  ["medicine", MEDICATION],
  ["drug", MEDICATION],
  ["prescription", MEDICATION],
  ["immunization", IMMUNIZATION],
  ["immunisation", IMMUNIZATION],
  ["vaccination", IMMUNIZATION],
  ["vaccine", IMMUNIZATION],
  ["procedure", PROCEDURE],
  ["surgery", PROCEDURE],
  ["operation", PROCEDURE],
  ["lab", LAB],
  ["laboratory", LAB],
  ["lab-result", LAB],
  ["observation", OBSERVATION],
]);

/** Words that say nothing of the thing when they begin or end what names it. */
const JOINING = new Set(
  "a an the any no known active current documented recorded history evidence record of to for from against with and or in her his their my your".split(
    " ",
  ),
);
/** What stands between a kind's word and the thing: "allergy to penicillin", "vaccine against shingles". */
const BETWEEN = new Set(["to", "of", "for", "from", "against", "with"]);

/** The one form a kind's word is listed in: `Allergies` is `allergy`. */
const singular = (word: string): string =>
  [word, word.replace(/ies$/, "y"), word.replace(/s$/, "")].find((it) =>
    KIND_WORDS.has(it),
  ) ?? word;

/** The words of a text, lower case, a kind's word in its one form. */
export const wordsOf = (text: string): string[] =>
  (
    text
      .toLowerCase()
      .replace(/\blab(?:oratory)?[- ](?:result|test)s?\b/g, "lab-result")
      .match(/[^\s:;,()"]+|,/g) ?? []
  ).map(singular);

/** What a term looks for. */
export interface Sought {
  /** The kind it names, when one list of a kind would show the thing. */
  readonly kind?: string;
  /** The kinds a record of it may be; none when the term names no kind. */
  readonly among: readonly string[];
  /** The words that name such a kind, by which an entry of another says it is about one. */
  readonly words: readonly string[];
  /** The thing's names, all of which a record of it holds, each any one of its forms; none when the term is only a kind's word. */
  readonly names: readonly (readonly string[])[];
}

const trimmed = (
  words: readonly string[],
  drops: (word: string) => boolean,
): string[] => {
  const from = words.findIndex((word) => !drops(word));
  return from === -1
    ? []
    : words.slice(from, words.findLastIndex((word) => !drops(word)) + 1);
};

/** A name's forms: "penicillin or sulfa" is either. */
const either = (words: readonly string[]): string[] =>
  words
    .join(" ")
    .split(/ (?:(?:and|or|,) )+/)
    .map((it) => it.trim())
    .filter((it) => it !== "");

/**
 * What a term looks for. Its kind is the word that ends it, or ends what stands before "to", "of" or "for", since a
 * word elsewhere is part of a name ("allergic rhinitis", "drug use"); kinds' words beside that one say no more of the
 * thing ("penicillin drug allergy"). A term that ends in none is the thing's name as written.
 */
export function soughtOf(term: string): Sought {
  const whole = term
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\.$/, "");
  const words = trimmed(wordsOf(whole), (word) => JOINING.has(word));
  const between = words.findIndex((word) => BETWEEN.has(word));
  const head = between === -1 ? words : words.slice(0, between);
  const named = KIND_WORDS.get(head.at(-1) ?? "");
  if (named === undefined)
    return { among: [], words: [], names: whole === "" ? [] : [[whole]] };
  const saysNothing = (word: string) =>
    JOINING.has(word) || KIND_WORDS.has(word);
  const before = [...head];
  while (before.length > 0 && saysNothing(before.at(-1)!)) before.pop();
  const names = [before, trimmed(words.slice(head.length), saysNothing)]
    .map(either)
    .filter((it) => it.length > 0);
  // Of "allergic reaction" and "drug intolerance" nothing but the kind is left.
  const alone = names.length === 0;
  const kind = alone ? named.alone : named.kind;
  const among = alone && named.kind === undefined ? [named.alone] : named.among;
  return {
    ...(kind === undefined ? {} : { kind }),
    among,
    words: [...KIND_WORDS]
      .filter(([, it]) => it.among.includes(among[0]!))
      .map(([word]) => word),
    names,
  };
}
