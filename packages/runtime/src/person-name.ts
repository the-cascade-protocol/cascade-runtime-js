// Which of a patient's names is the person's (cascade-vocabulary queries/reads/subject.rq and runtime/matcher.feature,
// M2b): one rule for the subject read, the profile read, the look before an import and the importers.

/** One name, as a `cascade:PersonName` node holds it. */
export interface PersonNameParts {
  /** `foaf:givenName`: the first given name. */
  readonly given?: string;
  /** `foaf:familyName`. */
  readonly family?: string;
  /** `foaf:name`: the whole name, where the source writes one. */
  readonly whole?: string;
  /** `cascade:nameUse`, a code of FHIR's name use. */
  readonly use?: string;
  /** `cascade:namePeriodEnd`, as written: a name with one is a previous name. */
  readonly end?: string;
}

/** One name of a patient of whom no one name is the person's (`reads.schema.json#/$defs/listedName`). */
export interface ListedName {
  readonly name: string;
  readonly use?: string;
  readonly end?: string;
}

/** The person's one name, or each name the source gave where none is picked; neither where it gave none. */
export interface PickedName {
  readonly name?: string;
  readonly names?: readonly ListedName[];
}

/**
 * A name as words: its first given name and its family name, a space between, where it holds both, else its whole name,
 * else the one part it holds. Undefined for a name that holds none of the three, which is no name here.
 */
export function composedName(name: PersonNameParts): string | undefined {
  const { given, family, whole } = name;
  return given !== undefined && family !== undefined
    ? `${given} ${family}`
    : (whole ?? given ?? family);
}

/** A name as two of a rank are compared: without case, spaces or punctuation. An accent counts as a difference. */
const compared = (name: string): string =>
  name.toLowerCase().replace(/[\p{P}\p{Z}\p{C}]+/gu, "");

/** `official`, else `usual`, else one with no use, else any other. */
const rankOf = (use: string | undefined): number =>
  use === undefined ? 2 : use === "official" ? 0 : use === "usual" ? 1 : 3;

/** Code point order, which `<` is not for a character past U+FFFF. */
function byCodePoint(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let at = 0; at < x.length && at < y.length; at++) {
    const difference = x[at]!.codePointAt(0)! - y[at]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return x.length - y.length;
}

/**
 * The person's name of `names`, the same whatever order they are given in. A name whose use is `old` or `anonymous`, or
 * that has an end, is never it. Of the others the winning rank decides, and two of that rank that differ leave none; of
 * names that compare the same, the one first in code point order is taken. Where none is picked, each name is listed
 * once with its use and end.
 */
export function pickedName(names: readonly PersonNameParts[]): PickedName {
  const worded = names.flatMap((each) => {
    const name = composedName(each);
    return name === undefined ? [] : [{ ...each, name }];
  });
  const current = worded.filter(
    ({ use, end }) => end === undefined && use !== "old" && use !== "anonymous",
  );
  const winning = Math.min(...current.map(({ use }) => rankOf(use)));
  const best = current
    .filter(({ use }) => rankOf(use) === winning)
    .map(({ name }) => name)
    .sort(byCodePoint);
  const [first] = best;
  if (first !== undefined && new Set(best.map(compared)).size === 1)
    return { name: first };
  if (worded.length === 0) return {};
  const listed = new Map(
    worded.map(({ name, use, end }) => [
      JSON.stringify([name, use ?? "", end ?? ""]),
      {
        name,
        ...(use === undefined ? {} : { use }),
        ...(end === undefined ? {} : { end }),
      },
    ]),
  );
  return {
    names: [...listed]
      .sort(([a], [b]) => byCodePoint(a, b))
      .map(([, each]) => each),
  };
}
