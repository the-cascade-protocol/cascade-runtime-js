// The statements by which a record says no, in the words a reader is told. The statements are the vocabulary's
// cascade:NegativeStatements, which a test holds this list to, and the proposal of a medication request, which the store
// counts as negative beside them. No Node.
import { CURRENT_STATUSES } from "./statuses.generated.js";
import { codeStems } from "./terms.js";

/** A value as `heldInWords` and the checks meet it: a property's local name, its value, and the value's label if any. */
interface Stated {
  readonly name: string;
  readonly value: string;
  readonly label?: string;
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

/** What a word of cascade:EntryDisagreements comes to, for a reader; one this release does not know, as written. */
export const disagreementInWords = (word: string): string =>
  DISAGREEMENTS.get(word) ?? word;

/** Whether a value is a status that, beside a statement that says no, would read as something the person has. */
export const readsAsHad = ({ name, value }: Stated): boolean =>
  (name === "clinicalStatus" && CURRENT_STATUSES.includes(value)) ||
  (name === "workflowStatus" && value === "active") ||
  (name === "verificationStatus" && value === "confirmed");
