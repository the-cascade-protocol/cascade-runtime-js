// The statements by which a record says no, in the words a reader is told. The statements are the vocabulary's
// cascade:NegativeStatements, which a test holds this list to, and the proposal of a medication request, which the store
// counts as negative beside them. No Node.
import { CURRENT_STATUSES } from "./statuses.generated.js";
import { codeStems } from "./terms.js";

/** What a request not to do it is of, when it is not of a medicine. */
export type Act = "vaccine" | "procedure";

/** The act the fields of a record or an entry are of, when it is one of these, by the fields that name it. */
export const actOf = (
  rows: readonly { readonly name: string }[],
): Act | undefined =>
  (["vaccine", "procedure"] as const).find((act) =>
    rows.some(({ name }) => name === `${act}Name` || name === `${act}Code`),
  );

/** A value as `heldInWords` and the checks meet it: a property's local name, its value, and the value's label if any. */
interface Stated {
  readonly name: string;
  readonly value: string;
  readonly label?: string;
  readonly of?: Act;
}

const NONE_KNOWN = "noneKnownCode";
const IN_ERROR = "Entered in error: the source took this record back";

/** What a reader is told of each statement, by its property and value: what it comes to, a colon, and who says so. */
const SAYS_NO: ReadonlyMap<string, string> = new Map([
  ["verificationStatus refuted", "Disproven: the source ruled it out"],
  ["verificationStatus entered-in-error", IN_ERROR],
  ["workflowStatus entered-in-error", IN_ERROR],
  ["noteOrDocumentContentStatus entered-in-error", IN_ERROR],
  ["familyHistoryStatus entered-in-error", IN_ERROR],
  [
    "workflowStatus not-done",
    "Not done or not given: the source says it did not happen",
  ],
  ["workflowStatus not-taken", "Not taken: the source says it was not taken"],
  [
    "workflowStatus cancelled",
    "Called off: the source cancelled it, not done or not completed",
  ],
  [
    "workflowStatus declined",
    "Declined: the source says it was not handed over",
  ],
  [
    "doNotPerform true",
    "Do not take: the source asks that it not be given or taken",
  ],
  [
    "planned true",
    "Planned only: the source does not say it was done or given",
  ],
  ["statedAbsent true", "Not found: the source says it is not there"],
  [
    "medicationRequestIntent proposal",
    "Proposed only: a suggestion, not an order",
  ],
]);

/** What a reader is told of a request that a thing that is no medicine not be done. */
const NOT_TO_BE: Readonly<Record<Act, string>> = {
  vaccine: "Not to be given: the source asks that it not be given",
  procedure: "Not to be done: the source asks that it not be done",
};

/**
 * The words of the codes cascade:noneKnownCode names. A condition's is the code of any disease or problem, which its
 * source negated, so its own label would say the opposite.
 */
const NONE_KNOWN_WORDS: ReadonlyMap<string, string> = new Map(
  [
    ["716186003", "No known allergy"],
    ["409137002", "No known drug allergy"],
    ["429625007", "No known food allergy"],
    ["428607008", "No known environmental allergy"],
    ["1003774007", "No known latex allergy"],
    ["64572001", "No known conditions"],
    ["55607006", "No known conditions"],
  ].map(([code, words]) => [`${codeStems.SNOMEDCT}${code}`, words!]),
);

/** What a none-known code says in words: the code's own, else its label; undefined when it has neither. */
export const noneKnownWords = ({
  name,
  value,
  label,
}: Stated): string | undefined =>
  name === NONE_KNOWN
    ? (NONE_KNOWN_WORDS.get(value.replace(/^https:/, "http:")) ?? label)
    : undefined;

/**
 * What a reader is told of a value a record states of itself, when by it the record says no; undefined for any other.
 * `code` is how a none-known code is shown. A boolean the store reads as 1 is true.
 */
export function saysNo(
  stated: Stated,
  code: (value: string) => string = (value) => value,
): string | undefined {
  const { name, value } = stated;
  if (name === NONE_KNOWN) {
    const words = noneKnownWords(stated);
    return `None known: ${words === undefined ? code(value) : `${words} (${code(value)})`}`;
  }
  if (name === "doNotPerform" && stated.of !== undefined)
    return ["true", "1"].includes(value) ? NOT_TO_BE[stated.of] : undefined;
  return (
    SAYS_NO.get(`${name} ${value}`) ??
    (value === "1" ? SAYS_NO.get(`${name} true`) : undefined)
  );
}

/** What `saysNo` comes to, in a few words, as a status is read: `do not take`. */
export const noInShort = (stated: Stated): string | undefined =>
  saysNo(stated)?.split(":")[0]?.toLowerCase();

const DISAGREEMENTS: ReadonlyMap<string, string> = new Map([
  ["do-not-take", "One record says do not take"],
  ["says-no", "One record says no"],
  ["one-stopped", "Another record of it was stopped or put on hold"],
  ["one-not-taken", "A list says it is not taken"],
  ["no-stop-date", "No stop date given"],
  ["status-not-known", "Its status is not known, and its end is still to come"],
  ["still-active", "One record says it is over and another does not"],
  ["different-result-values", "Another record gives a different value"],
  [
    "different-result-units",
    "Another record gives the value in a different unit",
  ],
  [
    "critical-value-not-shown",
    "A record gives a value flagged critical that is not shown",
  ],
  ["flag-not-shown", "Another record flags a value that is not shown"],
  [
    "flag-words-not-shown",
    "Another record has words for its flag that are not shown",
  ],
  ["same-number-plan", "Its source gave the same number to a plan"],
]);

/** What `do-not-take` comes to of an entry that is no medicine's. */
const ASKS_NOT: Readonly<Record<Act, string>> = {
  vaccine: "One record says it is not to be given",
  procedure: "One record says it is not to be done",
};

/** What a word of cascade:EntryDisagreements comes to, for a reader, of an entry of an act or of anything else; one this release does not know, as written. */
export const disagreementInWords = (word: string, of?: Act): string =>
  word === "do-not-take" && of !== undefined
    ? ASKS_NOT[of]
    : (DISAGREEMENTS.get(word) ?? word);

/** Whether a value is a status that, beside a statement that says no, would read as something the person has. */
export const readsAsHad = ({ name, value }: Stated): boolean =>
  (name === "clinicalStatus" && CURRENT_STATUSES.includes(value)) ||
  (name === "workflowStatus" && value === "active") ||
  (name === "verificationStatus" && value === "confirmed");
