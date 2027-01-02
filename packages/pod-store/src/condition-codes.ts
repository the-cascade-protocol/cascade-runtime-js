import type { Said } from "./result-comparison.js";

// Which conditions' codes name two illnesses (the vocabulary's runtime/matcher.feature, M14 and M27).

/** What a version states, by property. */
type Stated = Map<string, Said[]>;

const ICD10 = "https://ns.cascadeprotocol.org/codes/icd10cm/";
const ICD9 = "https://ns.cascadeprotocol.org/codes/icd9cm/";
const GOING = ["active", "recurrence", "relapse"];
const OVER = ["inactive", "remission", "resolved"];

/** A condition's codes, those in a system the vocabulary lists no IRI form for among them. */
export const conditionCodes = (said: Stated): readonly Said[] => [
  ...(said.get("cascade:conditionCode") ?? []),
  ...(said.get("cascade:conditionCodeInOtherSystem") ?? []),
];

/** A code's system: the space its IRI is in, or the system its literal is typed by. */
export const systemOf = ({ object, datatype }: Said): string =>
  datatype === "" ? object.slice(0, object.lastIndexOf("/") + 1) : datatype;

/** One code, or two of ICD-10-CM or of ICD-9-CM of which one is the start of the other, as a category is. */
const agree = (a: Said, b: Said): boolean =>
  a.datatype === b.datatype &&
  (a.object === b.object ||
    (a.datatype === "" &&
      [ICD10, ICD9].includes(systemOf(a)) &&
      (a.object.startsWith(b.object) || b.object.startsWith(a.object))));

const says = (said: Stated, words: readonly string[]): boolean =>
  (said.get("cascade:clinicalStatus") ?? []).some(({ object }) =>
    words.includes(object),
  );

/**
 * Two conditions' codes name two illnesses: they have codes of one system and no two agree in any; or, though some do,
 * none of their ICD-10-CM codes do, or of their ICD-9-CM codes where not both have one of ICD-10-CM; or none of some
 * system they both have codes of do, and one is active and the other over, which would hide it.
 */
function contradict(a: Stated, b: Stated): boolean {
  const [mine, theirs] = [conditionCodes(a), conditionCodes(b)];
  const others = new Set(theirs.map(systemOf));
  const shared = new Set(mine.map(systemOf).filter((each) => others.has(each)));
  const agreed = new Set(
    mine.filter((one) => theirs.some((two) => agree(one, two))).map(systemOf),
  );
  if (shared.size === agreed.size) return false;
  return (
    agreed.size === 0 ||
    (shared.has(ICD10)
      ? !agreed.has(ICD10)
      : shared.has(ICD9) && !agreed.has(ICD9)) ||
    (says(a, GOING) && says(b, OVER)) ||
    (says(a, OVER) && says(b, GOING))
  );
}

/** What decides whether a condition contradicts another: conditions of one key contradict the same ones. */
const keyOf = (said: Stated): string =>
  [
    String(says(said, GOING)),
    String(says(said, OVER)),
    ...conditionCodes(said)
      .map(({ object, datatype }) => `${datatype} ${object}`)
      .sort(),
  ].join("\n");

/** One of each kind of condition there is among those given, by what decides what it contradicts. */
const kindsOf = (conditions: Iterable<Stated>): readonly Stated[] => [
  ...new Map([...conditions].map((said) => [keyOf(said), said])).values(),
];

/** Whether any two of the conditions contradict one another. */
export const anyContradict = (conditions: Iterable<Stated>): boolean => {
  const kinds = kindsOf(conditions);
  return kinds.some((one, at) =>
    kinds.slice(at + 1).some((two) => contradict(one, two)),
  );
};

/**
 * Whether a code joins two conditions that carry it, by what every condition that does says (M14): not where one
 * contradicts one of the two and not the other, since the code is broader than one illness then.
 */
export function joinsByCode(
  carriers: Iterable<Stated>,
): (a: Stated, b: Stated) => boolean {
  const kinds = kindsOf(carriers);
  if (!anyContradict(kinds)) return () => true;
  const against = new Map<string, string>();
  const contradicted = (said: Stated): string => {
    const key = keyOf(said);
    let found = against.get(key);
    if (found === undefined) {
      found = kinds.map((each) => (contradict(each, said) ? 1 : 0)).join("");
      against.set(key, found);
    }
    return found;
  };
  return (a, b) => contradicted(a) === contradicted(b);
}
