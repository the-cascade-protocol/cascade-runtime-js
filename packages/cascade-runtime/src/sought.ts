// What a term of an absence looks for, as a person writes it: the thing's name, and the kind of record its words name
// ("penicillin allergy", "allergy to penicillin", "drug allergy"). No Node.

/** What a word that ends a term names: the kind `list_entries` lists it under, and the kinds a record of it may be. */
interface KindWord {
  /** The kind whose whole list would show the thing; none when more than one kind may hold it. */
  readonly kind?: string;
  readonly among: readonly string[];
  /** The kinds it names when it is all the term says, first the one whose list would show them. */
  readonly alone: readonly string[];
}

const one = (kind: string, ...more: string[]): KindWord => ({
  kind,
  among: [kind, ...more],
  alone: [kind, ...more],
});
const ALLERGY = one("allergy");
/** An intolerance or a reaction is recorded as an allergy or as a condition ("lactose intolerance"). */
const INTOLERANCE: KindWord = {
  among: ["allergy", "condition"],
  alone: ["allergy"],
};
const CONDITION = one("condition");
const MEDICATION = one("medication", "dispense");
const IMMUNIZATION = one("immunization");
const PROCEDURE = one("procedure");
/** A named result may be recorded as an observation; "no lab results" says nothing of a heart rate. */
const LAB: KindWord = {
  kind: "lab-result",
  among: ["lab-result", "observation", "report"],
  alone: ["lab-result", "report"],
};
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
  ["observation", OBSERVATION],
]);

/** Words that are no part of a thing's name where they begin or end it: small words, how bad it is, where it is noted. */
const NOT_NAMING = new Set(
  (
    "a an the any no and or with in her his their my your to for from against of on , : " +
    "severe moderate mild adverse anaphylactic " +
    "known active current documented recorded record file history evidence"
  ).split(" "),
);
/** What stands between a kind's word and the thing: "allergy to penicillin", "vaccine against shingles", "allergies: latex". */
const BETWEEN = new Set(["to", "of", "for", "from", "against", "with", ":"]);

/** A text in lower case without accents, each run of what is no letter or digit one space. */
export const spaced = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ");

/** A text as names are compared: `spaced`, with no space at its ends. */
export const plainWords = (text: string): string => spaced(text).trim();

/** What a word names of a kind, in any number: `Allergies` is `allergy`. */
const kindWord = (word: string | undefined): KindWord | undefined =>
  word === undefined
    ? undefined
    : (KIND_WORDS.get(word) ??
      KIND_WORDS.get(word.replace(/ies$/, "y")) ??
      KIND_WORDS.get(word.replace(/s$/, "")));

/** A plain text with a lab's result or test as the one word `lab`. */
const labsAsOne = (text: string): string =>
  text.replace(/\blab(?:oratory)? (?:result|test)s?\b/g, "lab");

/** The kinds a text's words name. */
export const kindsSaid = (text: string): ReadonlySet<string> =>
  new Set(
    labsAsOne(plainWords(text))
      .split(" ")
      .flatMap((word) => kindWord(word)?.among ?? []),
  );

/** The words of a term, with a "," where it lists names and a ":" where it opens a list. */
const wordsOf = (term: string): string[] =>
  labsAsOne(
    term
      .split(/([,;/&:])/)
      .map((it, at) => (at % 2 === 0 ? plainWords(it) : it === ":" ? ":" : ","))
      .filter((it) => it !== "")
      .join(" "),
  )
    .split(" ")
    .filter((it) => it !== "");

/** What a term looks for. */
export interface Sought {
  /** The kind it names, when one list of a kind would show the thing. */
  readonly kind?: string;
  /** The kinds a record of it may be; none when the term names no kind. */
  readonly among: readonly string[];
  /** The thing's names, plain, any one of which a record of it holds; none when the term is only a kind's word. */
  readonly names: readonly string[];
}

const saysNothing = (word: string) => NOT_NAMING.has(word);
const saysNothingButKind = (word: string) =>
  saysNothing(word) || kindWord(word) !== undefined;

/** Words without those at either end that name nothing. An "a" at the end is a name's: "hepatitis A". */
const trimmed = (
  words: readonly string[],
  first: (word: string) => boolean,
  last = first,
): string[] => {
  const from = words.findIndex((word) => !first(word));
  return from === -1
    ? []
    : words.slice(
        from,
        words.findLastIndex((word) => word === "a" || !last(word)) + 1,
      );
};

/** The names words list: "penicillin or sulfa" is either. */
const either = (
  words: readonly string[],
  first: (word: string) => boolean,
): string[] => {
  const names: string[][] = [[]];
  for (const word of trimmed(words, first, saysNothingButKind))
    if (word === "and" || word === "or" || word === ",") names.push([]);
    else names.at(-1)!.push(word);
  return names
    .map((it) => plainWords(trimmed(it, first, saysNothingButKind).join(" ")))
    .filter((it) => it !== "");
};

/**
 * What a term looks for. Its kind is the word that ends it, or that stands before "to", "of" or "for", since a word
 * elsewhere is part of a name ("allergic rhinitis", "drug use"). What follows such a "to" is the thing, whatever stands
 * before the kind's word ("food allergy to peanut"); kinds' words beside that one say no more of it ("penicillin drug
 * allergy"). Words in brackets are another name of it, or say its kind. A term that names no kind is the thing's name.
 */
export function soughtOf(term: string): Sought {
  const within = [...term.matchAll(/[([{]([^)\]}]*)[)\]}]/g)].map(
    ([, it]) => it!,
  );
  const words = trimmed(
    wordsOf(term.replace(/[([{][^)\]}]*[)\]}]/g, " ")),
    saysNothing,
  );
  const others = within.flatMap((it) => either(wordsOf(it), saysNothing));
  const at = words.findIndex(
    (word, i) => BETWEEN.has(word) && kindWord(words[i - 1]) !== undefined,
  );
  const head = at === -1 ? words : words.slice(0, at);
  const bracketed = within
    .map((it) => trimmed(wordsOf(it), saysNothing).at(-1))
    .find((it) => kindWord(it) !== undefined);
  const named = kindWord(head.at(-1)) ?? kindWord(bracketed);
  if (named === undefined) {
    const name = plainWords(words.join(" ")) || plainWords(term);
    return { among: [], names: name === "" ? [] : [name, ...others] };
  }
  const before = either(head, saysNothing);
  const after = at === -1 ? [] : either(words.slice(at), saysNothingButKind);
  const names = [
    ...after,
    // "Penicillin allergy: hives" may name it on either side.
    ...(after.length === 0 || words[at] === ":" ? before : []),
    ...others,
  ];
  // Of "allergic reaction" and "drug intolerance" nothing but the kind is left.
  if (names.length === 0)
    return { kind: named.alone[0]!, among: named.alone, names };
  return {
    ...(named.kind === undefined ? {} : { kind: named.kind }),
    among: named.among,
    names,
  };
}
