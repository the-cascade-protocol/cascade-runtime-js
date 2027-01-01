import {
  type NegativeStatement,
  negativeStatementsOf,
  type Triple,
} from "@cascade-runtime/runtime";

// What the vocabulary's terms say that a read gives a word for: a result's flags' meanings (cascade:ResultFlagMeanings, over
// HL7's hierarchy cascade:ObservationInterpretation), what HL7 calls a reason for having no value (cascade:DataAbsentReason,
// cascade:NullFlavor) and the groups of a condition's statuses (cascade:ConditionStatusGroups).
// All are read from the terms the pod's vocabulary gives, never kept here.

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const IN_SCHEME = `${SKOS}inScheme`;
const BROADER = `${SKOS}broader`;
const NOTATION = `${SKOS}notation`;
const LABEL = `${SKOS}prefLabel`;
const EXACT = `${SKOS}exactMatch`;
const NARROW = `${SKOS}narrowMatch`;
const FLAG_MEANINGS = `${CASCADE}ResultFlagMeanings`;
const STATUS_GROUPS = `${CASCADE}ConditionStatusGroups`;
const TAKES_THE_REST = `${CASCADE}takesTheRest`;
/** The IRI of a code of cascade:ObservationInterpretation is this and the code, percent-encoded. */
const CODES = "https://ns.cascadeprotocol.org/codes/observationinterpretation/";

/** Each subject's objects by one predicate, in the order the terms give them. */
function by(
  terms: readonly Triple[],
  predicate: string,
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [s, p, o] of terms) {
    if (p.value !== predicate) continue;
    const had = found.get(s.value);
    if (had === undefined) found.set(s.value, [o.value]);
    else had.push(o.value);
  }
  return found;
}

export class Meanings {
  readonly #broader: Map<string, string[]>;
  readonly #notation: Map<string, string[]>;
  readonly #label: Map<string, string[]>;
  /** Each code of a flag meaning's match, and the word of the meaning that matches it. */
  readonly #flags = new Map<string, string[]>();
  /** Each group's word and the statuses it takes. */
  readonly #groups = new Map<string, ReadonlySet<string>>();
  /** The words of the groups that take the rest: every entry no other group takes. */
  readonly #rest = new Set<string>();
  /** The statements of cascade:NegativeStatements: what makes a version, and so a record, negative. */
  readonly negatives: readonly NegativeStatement[];

  constructor(terms: readonly Triple[]) {
    this.negatives = negativeStatementsOf(terms);
    this.#broader = by(terms, BROADER);
    this.#notation = by(terms, NOTATION);
    this.#label = by(terms, LABEL);
    const rest = by(terms, TAKES_THE_REST);
    const exact = by(terms, EXACT);
    const narrow = by(terms, NARROW);
    const inScheme = by(terms, IN_SCHEME);
    const members = (scheme: string): string[] =>
      [...inScheme].filter(([, of]) => of.includes(scheme)).map(([c]) => c);
    const word = (concept: string): string | undefined =>
      this.#notation.get(concept)?.[0];
    for (const concept of members(FLAG_MEANINGS)) {
      const said = word(concept);
      if (said === undefined) continue;
      for (const code of exact.get(concept) ?? []) {
        const had = this.#flags.get(code);
        if (had === undefined) this.#flags.set(code, [said]);
        else had.push(said);
      }
    }
    const under = new Map<string, string[]>();
    for (const [narrower, wider] of this.#broader)
      for (const each of wider)
        under.set(each, [...(under.get(each) ?? []), narrower]);
    for (const concept of members(STATUS_GROUPS)) {
      const said = word(concept);
      if (said === undefined) continue;
      const taken = new Set<string>();
      const walk = [
        ...(exact.get(concept) ?? []),
        ...(narrow.get(concept) ?? []),
      ];
      while (walk.length > 0) {
        const status = walk.pop() as string;
        const notation = word(status);
        if (notation === undefined || taken.has(notation)) continue;
        taken.add(notation);
        walk.push(...(under.get(status) ?? []));
      }
      this.#groups.set(said, taken);
      if (rest.get(concept)?.includes("true")) this.#rest.add(said);
    }
  }

  /** What HL7 calls each of `codes`, IRIs, that the vocabulary has a concept for, as a reason for having no value. */
  labelsOf(codes: readonly string[]): readonly string[] {
    return codes.flatMap((code) => this.#label.get(code)?.[0] ?? []);
  }

  /** Whether a group takes the rest: it has no statuses of its own, and takes every entry no other group takes. */
  takesTheRest(group: string): boolean {
    return this.#rest.has(group);
  }

  /** The statuses that groups other than those taking the rest take. */
  get statusesTaken(): ReadonlySet<string> {
    const all = new Set<string>();
    for (const [word, statuses] of this.#groups)
      if (!this.#rest.has(word)) for (const status of statuses) all.add(status);
    return all;
  }

  /** The words of the groups a condition's status falls in: those `conditionStatus` takes. */
  get statusGroups(): readonly string[] {
    return [...this.#groups.keys()].sort();
  }

  /** The statuses a group takes, as an entry's `status` words them; none for a word that is no group. */
  statusesOf(group: string): ReadonlySet<string> | undefined {
    return this.#groups.get(group);
  }

  /** A code and every concept above it by skos:broader, each with its distance up. */
  #above(start: string): Map<string, number> {
    const found = new Map<string, number>([[start, 0]]);
    let level = [start];
    for (let depth = 1; level.length > 0; depth++) {
      const next: string[] = [];
      for (const each of level)
        for (const wider of this.#broader.get(each) ?? [])
          if (!found.has(wider)) {
            found.set(wider, depth);
            next.push(wider);
          }
      level = next;
    }
    return found;
  }

  /**
   * What a result's flags mean: for each flag, the meaning of the nearest code at or above it that a meaning matches; of the
   * meanings, one whose code is above another's is dropped. One word, a list in order of the words for more, none for no
   * meaning. A flag is a code as written or the IRI of one.
   */
  flagMeaning(
    flags: readonly string[],
  ): string | readonly string[] | undefined {
    const kept: { code: string; word: string }[] = [];
    for (const flag of flags) {
      const code = flag.startsWith(CODES)
        ? flag
        : `${CODES}${encodeURIComponent(flag)}`;
      const above = this.#above(code);
      let nearest = Infinity;
      for (const [concept, depth] of above)
        if (this.#flags.has(concept)) nearest = Math.min(nearest, depth);
      for (const [concept, depth] of above)
        if (depth === nearest)
          for (const word of this.#flags.get(concept) ?? [])
            kept.push({ code: concept, word });
    }
    const words = new Set<string>();
    for (const { code, word } of kept)
      if (
        !kept.some(
          (other) => other.code !== code && this.#above(other.code).has(code),
        )
      )
        words.add(word);
    const found = [...words].sort();
    return found.length === 0
      ? undefined
      : found.length === 1
        ? found[0]
        : found;
  }
}
