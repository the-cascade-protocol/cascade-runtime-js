import type { Said } from "./result-comparison.js";

// How the codes of two conditions compare (the vocabulary's runtime/matcher.feature, M27, and runtime/currency.feature, C6).

/** A condition's codes, those in a system the vocabulary lists no IRI form for among them. */
export const conditionCodes = (
  said: ReadonlyMap<string, readonly Said[]>,
): readonly Said[] => [
  ...(said.get("cascade:conditionCode") ?? []),
  ...(said.get("cascade:conditionCodeInOtherSystem") ?? []),
];

/** A code's system: the space its IRI is in, or the system its literal is typed by. */
export const systemOf = ({ object, datatype }: Said): string =>
  datatype === "" ? object.slice(0, object.lastIndexOf("/") + 1) : datatype;

const ICD = /^https:\/\/ns\.cascadeprotocol\.org\/codes\/icd(10|9)cm\//;

/** One code, or two of ICD-10-CM or of ICD-9-CM of which one is the start of the other, as a category is (R23). */
export const agree = (a: Said, b: Said): boolean =>
  a.datatype === b.datatype &&
  (a.object === b.object ||
    (a.datatype === "" &&
      ICD.test(a.object) &&
      (a.object.startsWith(b.object) || b.object.startsWith(a.object))));

/** Two conditions' codes name two illnesses: both have a code of one system, and no two of their codes agree (R23). */
export const contradict = (a: readonly Said[], b: readonly Said[]): boolean =>
  a.some((one) => b.some((two) => systemOf(one) === systemOf(two))) &&
  !a.some((one) => b.some((two) => agree(one, two)));

/** Two conditions' codes differ: both have codes of some one system, and none of those agree, whatever the others do (C6). */
export const codesDiffer = (a: readonly Said[], b: readonly Said[]): boolean =>
  a.some((one) => {
    const system = systemOf(one);
    return contradict(
      a.filter((each) => systemOf(each) === system),
      b.filter((each) => systemOf(each) === system),
    );
  });
