import type { Database } from "@cascade-runtime/runtime";
import { DEFAULT_FIELDS } from "./default-fields.generated.js";
import { type DisagreementWord, Disagreements } from "./disagreements.js";
import { searchKey, valuesReader } from "./entry-rows.js";
import { KINDS, type KindCount, type MemberRead, Reads } from "./reads.js";
import { flagWordsOf } from "./result-flags.js";
import { ShortReferences } from "./short-references.js";
import {
  type TakingAnswered,
  TakingAnswers,
  type TakingWord,
} from "./taking-answers.js";
import {
  cursorRevision,
  fromCursor,
  oneOf,
  type Page,
  pageLimit,
  toCursor,
} from "./paging.js";
import {
  type Included,
  Includes,
  fieldNames,
  HAS_RESULT,
  includesAsked,
  type JudgedMember,
  type LeadShown,
  type MemberIncluded,
  type NoteShown,
  type ReportShown,
  type ResultIncluded,
  type FlaggedComponent,
  flaggedComponentsOf,
  type NoValueShown,
  noValueOf,
  resultOf,
} from "./includes.js";
import type { MedicationHistory, RecordFrom } from "./facts.js";
import {
  LAB_LISTED,
  LAB_RESULT,
  type LaboratoryAnswer,
  laboratoryOf,
  listedAs,
  listsOf,
  OBSERVATION,
} from "./laboratory.js";
import { type NoteListed, Notes } from "./notes.js";
import { isNode, long, nestedUnder, objectOf, short } from "./terms.js";
import { NOT_HELD } from "./record-details.js";
import { compared, type LinkedRecordShown } from "./result-details.js";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import { IngredientNames } from "./ingredient-names.js";
import type { Meanings } from "./meanings.js";
import { RUNS_ON } from "./in-use.js";
import { today } from "./today.js";

const MEDICATION = "cascade:PrescribedOrReportedMedication";
const IDENTIFIER = "dct:identifier";
/** The properties that link a patient profile's version to its nodes. */
const PERSON_NODES: ReadonlySet<string> = new Set(
  [
    "name",
    "address",
    "contactPoint",
    "communication",
    "race",
    "ethnicity",
    "tribalAffiliation",
    "contactParty",
    "valueAbsentForReason",
  ].map((each) => `cascade:${each}`),
);
const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";

/**
 * What `include` names: a join each page of entries reads in one query, beside its fields. `lead` is the lead record's
 * statements, `members` the entry's records each with its own fields, `history` the composed status and dates a
 * medication has, and `from` what `recordFrom` gives for the lead, or for each member when `members` is included. On a
 * result `report` is the report that names it, and on a report `results` is the entries of the results it names. `notes`
 * is the notes that stand about the entry's records, and `judgments` each member with the judgments that stand naming it.
 */
export type Include =
  | "lead"
  | "members"
  | "history"
  | "from"
  | "judgments"
  | "report"
  | "results"
  | "notes";

/**
 * An include as a call names it: its name, or, for `lead`, `members`, `report`, `results` and `notes`, its name with the `fields` it gives, each a short
 * word (`value`, `unit`, `flag`, `date`) or the name of a term, as `entries` takes them. Without `fields`, every one.
 */
export type IncludeAsked =
  Include | { readonly name: Include; readonly fields?: readonly string[] };

/** The filters beside `kind`, `status`, `q` and `notStatus` that narrow `counts`' records as they narrow its entries. */
const NARROWING = [
  "answered",
  "entered",
  "hasText",
  "noneKnown",
  "notSupplement",
  "class",
  "conditionStatus",
] as const;

/** The true-or-false filters: the column each reads, the kinds it is for (all when none), and what they have that others do not. */
const FLAGS: readonly (readonly [
  "entered" | "hasText" | "noneKnown" | "notSupplement",
  string,
  readonly string[] | undefined,
  string,
  boolean?,
])[] = [
  ["entered", "entered", undefined, ""],
  ["hasText", "has_text", ["note", "report"], "that carry text"],
  ["noneKnown", "none_known", ["allergy"], "that state none were known"],
  [
    "notSupplement",
    "supplement",
    ["medication"],
    "that can be supplements",
    true,
  ],
];

/** The classes each kind has, in the words `class` takes, in their order of precedence. */
const CLASSES: Readonly<Record<string, readonly string[]>> = {
  report: ["ecg", "imaging", "pathology", "other"],
  note: ["ecg", "imaging", "questionnaire", "other"],
  "lab-result": [
    "ecg",
    "pathology-section",
    "questionnaire",
    "question",
    "text",
    "other",
  ],
};

const REPORT = "cascade:DiagnosticReport";
const NOTE = "cascade:ClinicalNoteOrDocument";

/**
 * Whether a report that `is` so names a result of the entry: the join `include: report` makes, from the result's records to
 * a report's lead.
 */
const namedByReport = (
  is: string,
): string => `EXISTS (SELECT 1 FROM entry_member own
  CROSS JOIN other link INDEXED BY other_value ON link.predicate = '${HAS_RESULT}' AND link.object = own.record
  CROSS JOIN current ON current.version = link.subject
  CROSS JOIN entry_member filed ON filed.record = current.record
  CROSS JOIN entry report ON report.iri = filed.entry AND report.lead = current.record AND report.kind = '${REPORT}' AND ${is}
  WHERE own.entry = entry.iri)`;

/**
 * Whether a report none of whose own codes classes it names a result that is a pathology report's section by its own code:
 * the join `include: results` makes, from the report's lead's current version to the entries of the records it links.
 */
const PATHOLOGY_REPORT = `(entry.class IS NULL AND EXISTS (SELECT 1 FROM current named
  CROSS JOIN other link INDEXED BY other_subject ON link.subject = named.version AND link.predicate = '${HAS_RESULT}'
  CROSS JOIN entry_member filed ON filed.record = link.object
  CROSS JOIN entry section ON section.iri = filed.entry AND ${LAB_LISTED("section.")} AND section.class = 'pathology-section'
  WHERE named.record = entry.lead))`;

/**
 * Of each kind that has them, the words a join gives a row beside its own class, and that join, in their order of precedence:
 * a lab result an ECG report names, or one a report names that its category says is pathology's and that does not say no; a
 * report that names a pathology report's section.
 */
const JOINED: Readonly<
  Record<string, readonly (readonly [word: string, join: string])[]>
> = {
  "lab-result": [
    ["ecg", namedByReport("report.class = 'ecg'")],
    [
      "pathology-section",
      namedByReport("report.pathology_category = 1 AND report.negative = 0"),
    ],
  ],
  report: [["pathology", PATHOLOGY_REPORT]],
};

/** The word a row of `kind` carries as `class`: a join's, by its own class or the join, else its own, else `other`. */
const classWord = (kind: string): string =>
  `CASE ${(JOINED[kind] ?? [])
    .map(
      ([word, join]) =>
        `WHEN entry.class = '${word}' OR ${join} THEN '${word}'`,
    )
    .join(" ")} WHEN 1 THEN COALESCE(entry.class, 'other') END`;

/** The word a row of the `entry` table carries as `class`, the one the `class` filter keeps it by: none for a kind that has none. */
const CLASS_WORD = `CASE WHEN ${LAB_LISTED("entry.")} THEN ${classWord("lab-result")}
  WHEN entry.kind = '${REPORT}' THEN ${classWord("report")}
  WHEN entry.kind = '${NOTE}' THEN ${classWord("note")} END`;

/** The words `sort` takes, and the expression of the `entry` table each orders by. */
const SORT_KEYS: Readonly<Record<SortWord, string>> = {
  name: "COALESCE(name, '')",
  date: "COALESCE(date_key, '')",
  unanswered: "1 - answered",
  records: "sources",
};

/** The sort words whose key is a number, which a cursor carries as one. */
const NUMBERED: ReadonlySet<SortWord | undefined> = new Set([
  "unanswered",
  "records",
]);

/** A list parameter's words, each once, or a lone word as a list of one; refused when it is neither. */
function wordsOf(asked: unknown, refusal: string): string[] {
  const words = typeof asked === "string" ? [asked] : asked;
  if (
    !Array.isArray(words) ||
    words.length === 0 ||
    words.some((word) => typeof word !== "string") ||
    new Set(words).size !== words.length
  )
    throw new Refusal(refusal);
  return words as string[];
}

/** The words of a `status` or `notStatus` list, refused when it is no non-empty list of words and null. */
function statusWords(asked: unknown, name: string): (string | null)[] {
  const words = Array.isArray(asked) ? (asked as unknown[]) : [asked];
  if (
    words.length === 0 ||
    words.some((word) => word !== null && typeof word !== "string")
  )
    throw new Refusal(
      `${name} is a word, null for none stated, or a list of them`,
    );
  return words as (string | null)[];
}

/** Whether a status is any of `words`, in any case, `null` standing for none stated: always true or false, never unknown. */
function statusIn(
  words: readonly (string | null)[],
  column: string,
  values: (string | number)[],
): string {
  const named = words.filter((word): word is string => word !== null);
  const parts: string[] = [];
  if (named.length > 0) {
    parts.push(
      `COALESCE(lower(${column}) IN (${named.map(() => "lower(?)").join(", ")}), 0)`,
    );
    values.push(...named);
  }
  if (named.length < words.length) parts.push(`${column} IS NULL`);
  return `(${parts.join(" OR ")})`;
}

/**
 * A filter for a status that names active, which asks for what is taken now: of the medications it keeps those so listed
 * (cascade:listedAsTaken, the vocabulary's currency.feature, C6h), also one whose row says unknown because its source gave no
 * stop date, or the time its use may run, which has today, and not one whose row says active that the person, asked, said they
 * stopped taking. Of the allergies and the conditions whose records disagree on whether it is over, it keeps each, whatever its row says, an allergy until the person says
 * that it is (cascade:listedAsActive, C6h).
 */
const orTakenNow = (
  test: string,
  words: readonly (string | null)[],
  table: string,
  values: (string | number)[],
): string => {
  if (!words.some((word) => word?.toLowerCase() === "active")) return test;
  const day = today();
  values.push(day, day);
  return `((${test} AND (${table}listed_as_taken IS NULL OR lower(${table}status) IS NOT 'active'))
    OR (${table}listed_as_taken IS 1 AND (${table}listed_while IS NULL
        OR EXISTS (SELECT 1 FROM json_each(${table}listed_while) during WHERE ${RUNS_ON("during.value")}))))`;
};

/**
 * The status a condition is put in a group by (cascade:ConditionStatusGroups): its own, in lower case, but active where its records
 * disagree on whether it is over, so that it is among the current ones alone, whatever its row says (cascade:listedAsActive, C6h).
 */
const groupedBy = (table: string): string =>
  `CASE WHEN ${table}listed_as_taken = 1 THEN 'active' ELSE lower(${table}status) END`;

/** Which entries `entries` lists and `counts` counts, beside their kind. */
interface Narrowing {
  /**
   * Only entries with this status; `all` or not given for every entry. A list of statuses keeps the entries with any of them,
   * `null` in it standing for an entry that states none.
   */
  readonly status?: string | readonly (string | null)[];
  /** Only entries with none of these statuses, as `status` names them: an entry that states none is kept unless `null` is named. */
  readonly notStatus?: string | readonly (string | null)[];
  /** Only entries whose name contains this, any case. */
  readonly q?: string;
  /**
   * Only entries a person's answer to "are you taking this?" stands over (`true`), or none stands over (`false`); for a
   * `kind` whose rows carry `takingAnswer` (`medication`), refused for any other and when no `kind` is given.
   */
  readonly answered?: boolean;
  /**
   * Only entries every record of which was written by a person's entry session (`true`), or those that hold a record from
   * anywhere else (`false`): what a family entered by hand.
   */
  readonly entered?: boolean;
  /**
   * Only the reports and notes whose lead states some text (`true`), or none, or only spaces (`false`); for the kinds that
   * carry text (`report`, `note`), refused for any other and when no `kind` is given.
   */
  readonly hasText?: boolean;
  /**
   * Only allergies that say none were known: the lead's current version states cascade:noneKnownCode and is not otherwise
   * negative, and no record of the entry is one of an allergy (`true`); or the others (`false`); for `kind: "allergy"` alone. A name never says none are known. `true` also keeps the negative entries
   * `counts` and a status filter leave out.
   */
  readonly noneKnown?: boolean;
  /** Only medications whose lead's current version does not say they are a supplement (`true`), or the supplements (`false`); for `kind: "medication"` alone. Only the lead's current version counts: a supplement a person entered, joined to a lead that does not say so, is not one here. */
  readonly notSupplement?: boolean;
  /**
   * Only entries of this class, or of any in a list, for one kind that has classes (`CLASSES`): what the entry's codes say
   * it is, and a lab result's value, never its name. A report is an `ecg`, `imaging` or `pathology` (its code, or a
   * pathology report's section it names), in that order; a note an `ecg`, `imaging`, by a report's codes, or a
   * `questionnaire`'s form; a lab result an `ecg` (an ECG measurement's code, or a result an ECG report names), a
   * `pathology-section` (a pathology report's section's code), a screen's total (`questionnaire`), a `question` (49541-6),
   * or `text` (a value that is no number and runs over a line or 40 characters), in that order; `other` for none of its kind's.
   * A report's category that says pathology comes before its codes, and makes each result it names a `pathology-section`.
   */
  readonly class?: string | readonly string[];
  /**
   * Only the conditions in this group, or in any of a list (`current`, `past`, `says-no`: the vocabulary's
   * cascade:ConditionStatusGroups), by the entry's `status`; for `kind: "condition"` alone. An entry that states no status is
   * in no group.
   */
  readonly conditionStatus?: string | readonly string[];
}

/** Which entries `entries` lists and `counts` counts. */
interface EntryFilters extends Narrowing {
  /** A kind's word, as `kinds()` gives them: `allergy`, `lab-result`. Every clinical kind when not given. */
  readonly kind?: string;
}

/** What `counts` splits each kind's row by, each of the kinds it is of. */
export type CountSplit = "class" | "conditionStatus" | "entered" | "noneKnown";

/** What `counts` counts, and what it splits each kind's row by. */
interface CountsAsked extends EntryFilters {
  /**
   * One row for each value of these each kind's entries have, read from the entry's columns in the one query: a word
   * splits the kinds it is of (`SPLITS`), every other kind keeps one row, and with `kind` a word not of it is refused.
   */
  readonly by?: readonly CountSplit[];
}

/** The kinds each word of `by` splits, by their word (all when none). */
const SPLITS: Readonly<Record<CountSplit, readonly string[] | undefined>> = {
  class: [...Object.keys(CLASSES), "observation"].sort(),
  conditionStatus: ["condition"],
  entered: undefined,
  noneKnown: ["allergy"],
};

/**
 * A key `entries` sorts by: the name, the date (none reading as the first), whether no answer stands over the entry, or
 * how many records it holds (its `sources`).
 */
export type SortWord = "name" | "date" | "unanswered" | "records";

/**
 * `GET /entries`: which entries, in what order, and which page. Every order is total: `sort` is the key, or the keys in
 * turn, the first deciding (`name`; `date` with none reading as the first; `unanswered`, 1 for an entry no answer stands
 * over and 0 for one an answer does, for the kinds whose rows carry one; `records`, how many records the entry holds, the
 * same number as its `sources`), then whichever of name and date it did not name,
 * then the entry's id, each the same way round as `order`, so that the pages are the same in any store of one pod, however
 * its files arrived.
 */
export interface EntriesAsked extends Narrowing {
  /** A kind's word, or a list of them, each once, listed as one list: one order, one cursor. Every clinical kind when not given. */
  readonly kind?: string | readonly string[];
  /**
   * Only the lab results of this test: the `test` key of their rows (the vocabulary's runtime/currency.feature, C10),
   * matched exactly, as a text. Needs `kind` to be `lab-result`, alone or a list of that one.
   */
  readonly test?: string;
  readonly sort?: SortWord | readonly SortWord[];
  readonly order?: "asc" | "desc";
  /** At most this many, 50 when not given, never more than 500. */
  readonly limit?: number;
  /** The `next` of the page before. */
  readonly cursor?: string;
  /** More fields on each row, each a short word (`fieldsAsked`) or the name of a term the entry's current version states. */
  readonly fields?: readonly string[];
  /** Joins to read for the page, each in one query: `INCLUDES`. */
  readonly include?: readonly IncludeAsked[];
}

/**
 * A person's standing answer to "are you taking this?" over a medication or any member of its entry, beside its status
 * and never in it (the vocabulary's runtime/lifecycle.feature, L3).
 */
export interface TakingAnswer {
  readonly answer: TakingWord;
  /** The person who said it, `person:id`. */
  readonly saidBy: string;
  /** When it was said, as the judgment states it; left out where the judgment says that no one knows the day. */
  readonly at?: string;
  /** The judgment, `judgment:id`. */
  readonly judgment: string;
}

/**
 * One entry as a list shows it by default: its reference and name, and the one or two fields that make its kind useful
 * (`DEFAULT_FIELDS`), then any field `fields` asks for, each under the word it was asked by. A field the entry does not
 * have is left out.
 */
export interface EntrySummary {
  /** `kind@e:id`; none for an entry whose reference two entries share. */
  readonly ref?: string;
  readonly name: string | null;
  /**
   * Whether the entry says no: no member's current version is positive (each states a negative statement of the
   * vocabulary's cascade:NegativeStatements, or is a proposal only). A read of what the person has, takes or was given
   * counts none of these; a list under a status never lists one unless that status names it.
   */
  readonly negative?: true;
  readonly id?: string;
  readonly kind?: string;
  readonly status?: string;
  /** The entry's own answer, the newest that stands; left out when none does. */
  readonly takingAnswer?: TakingAnswer;
  /** `true` when the lead's current version says the medication is a supplement; left out otherwise. */
  readonly supplement?: true;
  /** `true` when two of a medication's members give directions whose amount or timing differ (C6f), so the lead's are not the only ones; left out otherwise. */
  readonly directionsDiffer?: true;
  /** What its records disagree on, each word of cascade:EntryDisagreements once (C6h), to show beside the status. */
  readonly disagreements?: readonly DisagreementWord[];
  /** `true` when a member's current version says the vaccination's dose was subpotent; left out otherwise. */
  readonly subpotent?: true;
  readonly criticality?: string;
  /** An allergy's most severe severity, the most severe any positive member states on a reaction or for the allergy (C6b); left out when none does. */
  readonly severity?: string;
  /** `true` when a positive member states a severity no word ranks (C6b); left out otherwise. */
  readonly severityNotRanked?: true;
  readonly date?: string;
  /** What the date is (the notation of a cascade:DisplayDateBases), given with `date` where the kind's may be more than one thing. */
  readonly dateBasis?: string;
  readonly abatement?: string;
  readonly sources?: number;
  readonly codes?: readonly string[];
  /** With `fields: ["class"]`, a report's, a note's or a lab result's class, the word the `class` filter keeps it by. */
  readonly class?: string;
  /** Whether a lab result or an observation is a laboratory's, and the table version that says so (rule C11). */
  readonly laboratory?: LaboratoryAnswer;
  /**
   * A report's result entries, as `id` names them (`HAS_RESULT`); left out when it links none. With `include: results`,
   * each of them with its own fields.
   */
  readonly results?: readonly string[] | readonly ResultIncluded[];
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  /** The words its sources gave for a flag, as written (C6i): the laboratory's own, never read as a code. */
  readonly flagWords?: readonly string[];
  /** With `fields: ["flagMeaning"]`: what the flags mean (the vocabulary's cascade:ResultFlagMeanings); left out when none does. */
  readonly flagMeaning?: string | readonly string[];
  /** Each component that is flagged other than normal, with its own value (C6i), as a blood pressure's systolic: never a flag of the whole. */
  readonly flaggedComponents?: readonly FlaggedComponent[];
  /** Why a result, or a component of it, has no value, as its source said it (C6g): never of a record whose value is not shown. */
  readonly notKnown?: readonly NoValueShown[];
  /**
   * A lab result's row range (rule C6c), as `labResults` gives it: the one normal range for everyone its version states,
   * when it states exactly one, each bound as written with its unit (as written, else UCUM), and its text.
   */
  readonly rangeLow?: string;
  readonly rangeLowUnit?: string;
  readonly rangeHigh?: string;
  readonly rangeHighUnit?: string;
  readonly rangeText?: string;
  /** How many ranges the version states, when it states some and none is the row range. */
  readonly rangeCount?: number;
  /** With `include: lead`: the lead record and each statement of its current version. */
  readonly lead?: LeadShown;
  /** With `include: members`: each record of the entry, the lead first (`MemberRead`), with its own fields. */
  readonly members?: readonly MemberIncluded[];
  /** With `include: history`: what `medicationHistory` gives of a medication, but its entry and its `disagreements`, which the row has. */
  readonly history?: Omit<MedicationHistory, "entry">;
  /** With `include: from`: what `recordFrom` gives of the lead, or, with `members`, of each member. */
  readonly from?: RecordFrom;
  /** With `include: judgments`: each member, the lead first, with the judgments that stand naming it or a revision of it. */
  readonly judgments?: readonly JudgedMember[];
  /** Asked for in `fields`, a medication's ingredient, or its ingredients, by name (`IngredientNames`); left out when not known. */
  readonly ingredientName?: string | readonly string[];
  /** With `include: report`: the newest report that names the entry's records; left out when none does. */
  readonly report?: ReportShown;
  /** With `include: notes`: the notes that stand about the entry's records, in the order they were said; left out when there are none. */
  readonly notes?: readonly NoteShown[];
  readonly [field: string]:
    | string
    | number
    | boolean
    | readonly string[]
    | TakingAnswer
    | LaboratoryAnswer
    | LeadShown
    | readonly MemberIncluded[]
    | Omit<MedicationHistory, "entry">
    | RecordFrom
    | readonly JudgedMember[]
    | ReportShown
    | readonly ResultIncluded[]
    | readonly FlaggedComponent[]
    | readonly NoValueShown[]
    | readonly NoteShown[]
    | null
    | undefined;
}

/** One entry as a list shows it when every field is asked for: what the model's tools list. */
export interface EntryListed {
  readonly id: string;
  /** The entry's reference, `kind@e:id`. */
  readonly ref?: string;
  readonly kind: string;
  readonly name: string | null;
  readonly status: string | null;
  /** As `EntrySummary` has it: whether the entry says no, whatever its kind and its status. */
  readonly negative?: true;
  readonly criticality: string | null;
  /** An allergy's most severe severity (C6b); left out when no positive member states one, and for any other kind. */
  readonly severity?: string;
  /** `true` when a positive member states a severity no word ranks (C6b); left out otherwise. */
  readonly severityNotRanked?: true;
  /** `true` when two of a medication's members give directions whose amount or timing differ (C6f), so the lead's are not the only ones; left out otherwise. */
  readonly directionsDiffer?: true;
  /** What its records disagree on, each word of cascade:EntryDisagreements once (C6h), to show beside the status. */
  readonly disagreements?: readonly DisagreementWord[];
  /** Of a result, its value, its unit and its flag, as `EntrySummary` has them. */
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  /** Of a result, the words its sources gave for a flag (`EntrySummary.flagWords`). */
  readonly flagWords?: readonly string[];
  /** Of a result, each component that is flagged other than normal (`EntrySummary.flaggedComponents`). */
  readonly flaggedComponents?: readonly FlaggedComponent[];
  /** Of a result, why it or a component of it has no value (`EntrySummary.notKnown`). */
  readonly notKnown?: readonly NoValueShown[];
  readonly date: string | null;
  /** What the date is (`EntrySummary.dateBasis`); left out where the kind's date is one thing. */
  readonly dateBasis?: string;
  /** How many records, one per source's copy, the entry joins. */
  readonly sources: number;
  /**
   * The codes its members' current versions state by their kind's code property (`CODES`), the lead's first, each once.
   * A variant's ClinVar VariationID and HGVS expression are given as the IRIs a table finds them by.
   */
  readonly codes: readonly string[];
}

/** A member of an entry with what its current version says a list shows. */
export interface MemberShown extends MemberRead {
  /** The record's reference, `kind@r:id`. */
  readonly ref?: string;
  /** The reference of its current version, `kind@v:id`. */
  readonly versionRef?: string;
  readonly lead: boolean;
  readonly name: string | null;
  readonly status: string | null;
}

/**
 * One value an entry shows: a statement of one member's current version, with the record and version that state it
 * and whether that record is the entry's lead (C6), whose values come first. A value on a node the version links to (a
 * dosage, a reference bound, a padded time) carries `part`, the local name of the link that reaches it, and `node`, the
 * node's IRI: two dosages of one version each state a frequency, and `node` tells whose each is.
 */
export interface EntryFact {
  readonly entry: string;
  /** The property, its full IRI. */
  readonly field: string;
  readonly value: string;
  readonly record: string;
  readonly version: string;
  readonly lead: boolean;
  readonly part?: string;
  /** The IRI of the node the value is on; left out for a value of the version itself. */
  readonly node?: string;
  /**
   * The value's `rdfs:label`, as the pod states it, when the value is a thing the pod labels; for a report a procedure
   * names and the pod does not hold, that the source did not send it.
   */
  readonly valueLabel?: string;
  /** Of one of the subject's identifiers, the system it is from; left out when its source stated none. */
  readonly system?: string;
  /** `true` on the one fact that says a profile's identifiers were left out, not asked for: its `value` is empty. */
  readonly leftOut?: true;
}

/** `GET /entries/{id}`: the entry as a list shows it, and each member, its lead's first. */
export interface EntryShown extends Omit<
  EntryListed,
  "severity" | "severityNotRanked" | "value" | "unit" | "flag"
> {
  /** An allergy's most severe severity (C6b); none when no positive member states one, and for any other kind. */
  readonly severity: string | null;
  /** Whether a positive member states a severity no word ranks (C6b). */
  readonly severityNotRanked: boolean;
  /** The member the status comes from (C6), or null when no member states one. */
  readonly statusFrom: string | null;
  /** The member a result's value, unit, range and status are from, where its lead says only that it does not have a value and this one states one (C6g); left out otherwise. */
  readonly valueFrom?: string;
  /** A condition's abatement date, from the member its status comes from. */
  readonly abatement: string | null;
  readonly members: readonly (MemberShown | MemberIncluded)[];
  /** With `include: lead`: the lead record and each statement of its current version. */
  readonly lead?: LeadShown;
  /** With `include: history`: what `medicationHistory` gives of a medication, but its entry and its `disagreements`, which the row has. */
  readonly history?: Omit<MedicationHistory, "entry">;
  /** With `include: from` and not `members`: what `recordFrom` gives of the lead. */
  readonly from?: RecordFrom;
  /** With `include: judgments`: each member, the lead first, with the judgments that stand naming it or a revision of it. */
  readonly judgments?: readonly JudgedMember[];
  /** A medication's ingredient, or its ingredients, by name (`IngredientNames`); left out when not known. */
  readonly ingredientName?: string | readonly string[];
  /** With `include: report`: the newest report that names the entry's records. */
  readonly report?: ReportShown;
  /** With `include: results`: the entries of the results a report names. */
  readonly results?: readonly ResultIncluded[];
  /** With `include: notes`: the notes that stand about the entry's records. */
  readonly notes?: readonly NoteShown[];
  /** Every value the entry shows, its lead's first (`EntryFact`). */
  readonly fields: readonly EntryFact[];
  /** The entry's own answer, the first of `takingAnswers`; left out when none stands. */
  readonly takingAnswer?: TakingAnswer;
  /** Every answer that stands over any member, the newest first; left out when none stands. */
  readonly takingAnswers?: readonly [TakingAnswer, ...TakingAnswer[]];
}

/** A visit that records name and no source sent. */
export interface VisitNotSent {
  readonly record: string;
  readonly records: readonly LinkedRecordShown[];
  /** The first and the last date of the entries of those records; left out when none has one. */
  readonly earliest?: string;
  readonly latest?: string;
}

/** A page of entries; the first of one that takes in visits also lists those no source sent. */
export type EntriesPage<T> = Page<T> & {
  readonly visitsNotSent?: readonly VisitNotSent[];
};

/** The property each kind states its codes by. */
const CODES: Readonly<Record<string, readonly string[]>> = {
  "cascade:AllergyOrIntolerance": ["cascade:allergenCode"],
  "cascade:ProblemOrDiagnosis": ["cascade:conditionCode"],
  "cascade:PrescribedOrReportedMedication": ["cascade:rxNormCode"],
  "cascade:MedicationDispense": ["cascade:rxNormCode"],
  "cascade:LaboratoryTestResult": ["cascade:testCode"],
  "cascade:Observation": ["cascade:testCode"],
  "cascade:Specimen": ["cascade:specimenTypeCode"],
  "cascade:Vaccination": ["cascade:vaccineCode"],
  "cascade:MedicalProcedure": ["cascade:procedureCode"],
  "cascade:HealthcareEncounter": ["cascade:encounterTypeCode"],
  "cascade:DiagnosticReport": ["cascade:reportCode"],
  "cascade:ClinicalNoteOrDocument": ["cascade:noteOrDocumentTypeCode"],
  "cascade:GeneticVariantFinding": [
    "cascade:clinvarVariationId",
    "cascade:hgvsCodingDnaExpression",
  ],
};

/**
 * What `fields` takes besides the name of a term the entry's lead's current version states: the short words `id` and
 * `kind` (the entry's full name and kind word), `status`, `criticality`, `severity`, `severityNotRanked`, `directionsDiffer`, `disagreements`, `date` and `abatement` (what the entry's list
 * has always shown, each from the kind's term for it), `sources` and `codes`, `takingAnswer` (the person's answer to
 * "are you taking this?", the newest that stands, which `TakingAnswers` reads), for a result `value`, `unit` and `flag`
 * (`resultInterpretationCode`), as the vocabulary's lab results view gives them, for a lab result or an observation its row range
 * (`rangeLow`, `rangeLowUnit`, `rangeHigh`, `rangeHighUnit`, `rangeText`, and, when it has none, `rangeCount`, as `labResults` gives them) and its `test` key, for a report `results` (the entries
 * of the records it links by `RO_0002351`), and for a report, a note or a lab result its `class`. A word that is none of these is read as a term.
 */
/** The fields every entry has, which `fields` need not name. */
const ALWAYS = new Set(["ref", "name", "disagreements"]);

/** The fields an entry's row gives by what its lead states of a result's value, worked out as the row is. */
const RESULT = new Set([
  "value",
  "unit",
  "flag",
  "flagMeaning",
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
  "rangeText",
  "rangeCount",
]);

/** The terms that say a result's value, range and status: of the version those are from (C6g), not the lead's. */
const OF_THE_VALUE =
  /^(result(Value|Quantity|Ratio|Unit)\w*|component|referenceRange|workflowStatus)$/;

/** The words `fields` names, refused when it is no list of words that name a short field or a term. */
function fieldsAsked(fields: unknown): readonly string[] {
  if (fields === undefined) return [];
  return fieldNames(fields).filter((one) => !ALWAYS.has(one));
}

/** The IRI a table finds a variant's literal code by (R13). */
const LITERAL_CODES: Readonly<Record<string, string>> = {
  "cascade:clinvarVariationId": "https://identifiers.org/clinvar:",
  "cascade:hgvsCodingDnaExpression":
    "https://ns.cascadeprotocol.org/codes/hgvs/",
};

/** Why an entry is offered as the same medicine as another, in the order a list gives them. */
const REASONS = [
  "same-code",
  "prior-prescription",
  "same-product-code",
] as const;
export type CandidateReason = (typeof REASONS)[number];

/** A medication entry offered as the same medicine as an entry asked: its row, the entry it is for and why. */
export interface Candidate extends EntrySummary {
  /** The asked entry it is offered for, by its full name. */
  readonly for: string;
  readonly reason: CandidateReason;
}

/**
 * The pairs `candidates` offers, each with the least of its reasons by its place in `REASONS`: from the members of the
 * entries asked (the first parameter) by their current versions, to each medication entry another member is in, under the
 * current drug products versions (the second), less the entry itself and those a counting Different or Separate
 * keeps apart from it.
 */
const CANDIDATES = `
WITH asked (entry, record, version) AS (
  SELECT wanted.value, member.record, current.version FROM json_each(?) wanted
  CROSS JOIN entry_member member ON member.entry = wanted.value
  CROSS JOIN current ON current.record = member.record),
offered (asked, entry, reason) AS (
  SELECT asked.entry, member.entry,
         CASE WHEN theirs.predicate = 'cascade:rxNormCode' AND EXISTS (
                SELECT 1 FROM json_each(?) products
                CROSS JOIN reference_row product ON product.origin = products.value AND product.subject = theirs.object
                  AND product.predicate = 'cascade:termType')
              THEN 2 ELSE 0 END
  FROM asked
  CROSS JOIN other mine INDEXED BY other_subject ON mine.subject = asked.version
    AND mine.predicate IN ('cascade:rxNormCode', 'cascade:ndcCode')
  CROSS JOIN other theirs INDEXED BY other_value ON theirs.predicate = mine.predicate AND theirs.object = mine.object
  CROSS JOIN current them ON them.version = theirs.subject
  CROSS JOIN entry_member member ON member.record = them.record
  UNION ALL
  SELECT asked.entry, member.entry, 1 FROM asked
  CROSS JOIN other said INDEXED BY other_subject ON said.subject = asked.version AND said.predicate = 'cascade:priorPrescription'
  CROSS JOIN entry_member member ON member.record = said.object
  UNION ALL
  SELECT asked.entry, member.entry, 1 FROM asked
  CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'cascade:priorPrescription' AND said.object = asked.record
  CROSS JOIN current them ON them.version = said.subject
  CROSS JOIN entry_member member ON member.record = them.record)
SELECT offered.asked, offered.entry, MIN(offered.reason) AS reason
FROM offered
CROSS JOIN entry ON entry.iri = offered.entry AND entry.kind = '${MEDICATION}'
WHERE offered.entry <> offered.asked
  AND NOT EXISTS (
    SELECT 1 FROM entry_member mine
    CROSS JOIN judgment_member va ON va.member = mine.record
    CROSS JOIN counting_judgment v ON v.iri = va.judgment AND v.verdict IN ('cascade:Different', 'cascade:Separate')
    CROSS JOIN judgment_member vb ON vb.judgment = v.iri
    CROSS JOIN entry_member theirs ON theirs.record = vb.member AND theirs.entry = offered.entry
    WHERE mine.entry = offered.asked
      AND (v.from_member IS NULL OR v.from_member IN (mine.record, theirs.record)))
GROUP BY offered.asked, offered.entry`;

/** The calls that read entries, over a store whose entries are worked out. */
export class EntryCalls {
  readonly #classOf: ReadonlyMap<string, string>;
  readonly #wordOf: ReadonlyMap<string, string>;
  readonly #reads: Reads;
  readonly #row;
  readonly #values;
  readonly #kindOf;
  readonly #references;
  readonly #answers;
  readonly #disagreements;
  #ingredients: IngredientNames | undefined;

  #ingredientNames(): IngredientNames {
    return (this.#ingredients ??= new IngredientNames(this.db));
  }

  readonly #meanings: Meanings | undefined;

  /** What the vocabulary's terms say of flags and statuses, which `flagMeaning` and `conditionStatus` read; without it they cannot be answered. */
  #terms(asked: string): Meanings {
    if (this.#meanings === undefined)
      throw new Error(
        `${asked} needs the vocabulary's terms, which this store was not given`,
      );
    return this.#meanings;
  }

  constructor(
    readonly db: Database,
    meanings?: Meanings,
  ) {
    this.#meanings = meanings;
    this.#references = new ShortReferences(db);
    this.#answers = new TakingAnswers(db);
    this.#disagreements = new Disagreements(db);
    const clinical = new Set(
      db
        .prepare("SELECT class FROM record_kind WHERE clinical = 1")
        .all()
        .map((row) => String(row["class"])),
    );
    const kinds = Object.entries(KINDS).filter(([kind]) => clinical.has(kind));
    this.#wordOf = new Map(kinds);
    this.#classOf = new Map(kinds.map(([kind, each]) => [each, kind]));
    this.#reads = new Reads(db);
    this.#row = db.prepare("SELECT * FROM entry WHERE iri = ?");
    this.#kindOf = db.prepare("SELECT kind FROM record WHERE iri = ?");
    this.#entryOf = db.prepare(
      `SELECT member.record, member.entry FROM json_each(?) wanted
       CROSS JOIN entry_member member ON member.record = wanted.value`,
    );
    this.#values = valuesReader(db);
    this.#kindsOf = db.prepare(
      `SELECT wanted.value AS entry, entry.kind FROM json_each(?) wanted
       LEFT JOIN entry ON entry.iri = wanted.value`,
    );
    this.#rowsOf = db.prepare(
      "SELECT entry.* FROM json_each(?) wanted CROSS JOIN entry ON entry.iri = wanted.value",
    );
    this.#statements = db.prepare(
      "SELECT predicate, object, datatype, lang FROM other WHERE subject = ? ORDER BY predicate, object",
    );
    this.#ids = db.prepare("SELECT iri FROM entry ORDER BY iri");
    this.#held = db.prepare("SELECT 1 AS held FROM record WHERE iri = ?");
    this.#version = db.prepare("SELECT version FROM current WHERE record = ?");
    this.#said = db.prepare(
      "SELECT object, datatype, lang FROM other INDEXED BY other_subject WHERE subject = ? AND predicate = ? ORDER BY object, datatype, lang",
    );
    // A label is in the table of what it names (an activity, an agent) or else in `other`.
    this.#label = db.prepare(
      `SELECT COALESCE((SELECT label FROM activity WHERE iri = ?), (SELECT label FROM agent WHERE iri = ?),
         (SELECT object FROM other INDEXED BY other_subject WHERE subject = ? AND predicate = 'rdfs:label' ORDER BY object LIMIT 1)) AS label`,
    );
  }

  readonly #held;
  readonly #entryOf;
  readonly #kindsOf;
  readonly #rowsOf;
  #offered: ReturnType<Database["prepare"]> | undefined;
  #includes: Includes | undefined;
  #noteList: Notes | undefined;
  readonly #statements;
  readonly #ids;
  readonly #label;
  readonly #version;
  readonly #said;

  #joins(): Includes {
    return (this.#includes ??= new Includes(
      this.db,
      this.#reads,
      this.#references,
      this.#meanings,
    ));
  }

  /** A statement's object, with its `rdfs:label` when it is a thing the pod labels. */
  #valueOf(said: Record<string, unknown>): {
    value: string;
    valueLabel?: string;
  } {
    const value = objectOf(said);
    if (!isNode(said)) return { value };
    const thing = String(said["object"]);
    const lacking = NOT_HELD.get(String(said["predicate"]));
    if (lacking !== undefined && this.#held.get(thing) === undefined)
      return { value, valueLabel: lacking };
    const label = this.#label.get(thing, thing, thing)?.["label"];
    return label === null || label === undefined
      ? { value }
      : { value, valueLabel: String(label) };
  }

  /**
   * Every value an entry shows (`EntryFact`): each statement of each member's current version, the newest member's first, and
   * each statement of a node one of those statements links to, under the link's name, and of each node nested under that
   * node, under the slash path of the links' names. Empty for an entry the pod does not hold.
   */
  facts(entry: string): EntryFact[] {
    const row = this.#row.get(entry);
    if (row === undefined) return [];
    const lead = String(row["lead"]);
    const facts: EntryFact[] = [];
    for (const { record, version } of this.#reads.membersOf(entry)) {
      if (version === null) continue;
      const of = { entry, record, version, lead: record === lead };
      for (const said of this.#statements.all(version)) {
        const field = long(String(said["predicate"]));
        const value = objectOf(said);
        facts.push({ ...of, field, ...this.#valueOf(said) });
        if (value === version || !isNode(said)) continue;
        this.#factsOn(
          String(said["object"]),
          field.split(/[#/]/).pop() ?? field,
          of,
          facts,
        );
      }
    }
    return facts;
  }

  /**
   * The facts on `node`, each carrying `part` and `node`; a statement that links a node nested under it (a dose quantity
   * under a dosage, a padded time under a dosage) is not a fact, the nested node's own are, under `part` and the link's
   * local name after a slash, and `node` the nested node.
   */
  #factsOn(
    node: string,
    part: string,
    of: Pick<EntryFact, "entry" | "record" | "version" | "lead">,
    facts: EntryFact[],
  ): void {
    for (const said of this.#statements.all(node)) {
      if (nestedUnder(node, said)) {
        const field = long(String(said["predicate"]));
        this.#factsOn(
          String(said["object"]),
          `${part}/${field.split(/[#/]/).pop() ?? field}`,
          of,
          facts,
        );
        continue;
      }
      facts.push({
        ...of,
        field: long(String(said["predicate"])),
        ...this.#valueOf(said),
        part,
        node,
      });
    }
  }

  /**
   * What the pod says of whom it is about: each statement of the current version of every profile counted as a
   * subject's (M2, M2a), and of each node the version links to, under `part`, as `facts` gives one; its `entry` is
   * that subject. A profile a judgment calls erroneous gives none. Empty when the pod names no subject. Their
   * identifiers, one of which can be a social security number, are given only when `identifiers` asks for them: a
   * profile with some says once that they were left out (`leftOut`).
   */
  personFacts(options: { readonly identifiers?: boolean } = {}): EntryFact[] {
    return this.#reads.subjects().flatMap((subject) =>
      subject.profiles
        .filter(({ counted }) => counted)
        .flatMap(({ id }) => {
          const current = this.#reads.record(id)?.current;
          if (current == null || this.#reads.leftOutRecord(id)) return [];
          const of = {
            entry: subject.id,
            record: id,
            version: current.version,
            lead: false,
          };
          let leftOut = false;
          return this.#statements
            .all(current.version)
            .flatMap((said): EntryFact[] => {
              const field = long(String(said["predicate"]));
              if (said["predicate"] !== IDENTIFIER) {
                const stated = [{ ...of, field, ...this.#valueOf(said) }];
                if (PERSON_NODES.has(String(said["predicate"])))
                  this.#factsOn(
                    String(said["object"]),
                    field.split("#").pop() ?? field,
                    of,
                    stated,
                  );
                return stated;
              }
              if (options.identifiers === true) {
                const system = long(String(said["datatype"]));
                return [
                  {
                    ...of,
                    field,
                    ...this.#valueOf(said),
                    ...(system === XSD_STRING || system === ""
                      ? {}
                      : { system }),
                  },
                ];
              }
              if (leftOut) return [];
              leftOut = true;
              return [{ ...of, field, value: "", leftOut: true }];
            });
        }),
    );
  }

  /** `facts` of every entry the pod holds. */
  allFacts(): EntryFact[] {
    return this.#ids.all().flatMap((row) => this.facts(String(row["iri"])));
  }

  /** The kinds' words, as `kind` takes them. */
  kinds(): string[] {
    return [...this.#classOf.keys()].sort();
  }

  /**
   * The pod's revision as the store holds it: the number of the last file it has taken in, which grows with each write
   * (a file never changes once written). A cursor holds it, because an answer changes the order it was cut from.
   */
  #revision(): number {
    return Number(
      this.db.prepare("SELECT max(id) AS id FROM file").get()?.["id"] ?? 0,
    );
  }

  /** The kinds' words `kind` names, each once, or none when it names none; refused when one is no kind's word. */
  #kindsAsked(asked: unknown): readonly string[] | undefined {
    if (asked === undefined) return undefined;
    const words = wordsOf(
      asked,
      "kind is a kind's word or a list of them, each once",
    );
    for (const word of words)
      if (!this.#classOf.has(word))
        throw new Refusal(`no kind ${word}: one of ${this.kinds().join(", ")}`);
    return words;
  }

  /** Refuses `asked` (`answered`, `unanswered`) unless every kind of `kinds` is one whose rows carry an answer. */
  #answering(asked: string, kinds: readonly string[] | undefined): void {
    const carrying = [...this.#classOf]
      .filter(([, kind]) => DEFAULT_FIELDS[kind]?.includes("takingAnswer"))
      .map(([word]) => word)
      .sort();
    if (kinds === undefined || kinds.some((kind) => !carrying.includes(kind)))
      throw new Refusal(
        `${asked} is for the kinds whose rows carry an answer: ${carrying.join(", ")}`,
      );
  }

  /**
   * `GET /entries`: each entry as `EntrySummary` (its reference, name and its kind's default fields, then each of
   * `asked.fields`); or, given `"whole"`, as `EntryListed`, every field, which the model's tools list until they move
   * to references.
   */
  entries(asked?: EntriesAsked): EntriesPage<EntrySummary>;
  entries(asked: EntriesAsked, rows: "whole"): EntriesPage<EntryListed>;
  entries(
    asked: EntriesAsked = {},
    rows?: "whole",
  ): EntriesPage<EntrySummary> | EntriesPage<EntryListed> {
    const fields = fieldsAsked(asked.fields);
    const include = includesAsked(asked.include);
    if (include.names.includes("results") && fields.includes("results"))
      throw new Refusal(
        "include results gives each result's entry in results: leave results out of fields",
      );
    const kinds = this.#kindsAsked(asked.kind);
    const { where, values } = this.#filters(asked, kinds, "", false);
    const sorts = (
      asked.sort === undefined
        ? ["name"]
        : wordsOf(asked.sort, "sort is a word or a list of them, each once")
    ).map(
      (word) =>
        oneOf("sort", word, [
          "name",
          "date",
          "unanswered",
          "records",
        ]) as SortWord,
    );
    if (sorts.includes("unanswered")) this.#answering("unanswered", kinds);
    if (asked.test !== undefined) {
      if (typeof asked.test !== "string" || asked.test === "")
        throw new Refusal(
          `test is a test's key, a text, not ${JSON.stringify(asked.test)}`,
        );
      if (kinds?.length !== 1 || kinds[0] !== "lab-result")
        throw new Refusal("test is for kind lab-result alone");
      where.push("test = ?");
      values.push(asked.test);
    }
    const descending = oneOf("order", asked.order, ["asc", "desc"]) === "desc";
    // A lone word, or a list of one, is that word, so that its cursor is the one a word has always had.
    const query = {
      kind:
        kinds === undefined
          ? undefined
          : kinds.length === 1
            ? kinds[0]
            : [...kinds].sort(),
      status: asked.status,
      q: asked.q,
      ...Object.fromEntries(NARROWING.map((filter) => [filter, asked[filter]])),
      notStatus: asked.notStatus,
      test: asked.test,
      sort: sorts.length === 1 ? sorts[0] : sorts,
      order: descending ? "desc" : "asc",
    };
    const words: SortWord[] = [
      ...sorts,
      ...(["name", "date"] as const).filter((word) => !sorts.includes(word)),
    ];
    const keys = words.map((word) => SORT_KEYS[word]);
    const order = [...keys, "iri"];
    // Read on every page, whether or not it has a cursor, so that the queries a page runs do not depend on which page it is.
    const revision = this.#revision();
    if (asked.cursor !== undefined) {
      const at = fromCursor(asked.cursor, query);
      if (
        at.length !== order.length ||
        at.some(
          (key, index) =>
            typeof key !== (NUMBERED.has(words[index]) ? "number" : "string"),
        )
      )
        throw new Refusal(`not a cursor: ${asked.cursor}`);
      // After the shape and the query, so that a malformed cursor is malformed whatever the revision.
      if (cursorRevision(asked.cursor) !== revision)
        throw new Refusal(
          "cursor is stale: the pod changed since this page was read, so start again from the first page",
        );
      where.push(
        `(${order.join(", ")}) ${descending ? "<" : ">"} (${order.map(() => "?").join(", ")})`,
      );
      values.push(...(at as (string | number)[]));
    }
    const limit = pageLimit(asked.limit);
    const direction = descending ? "DESC" : "ASC";
    const classed = rows !== "whole" && fields.includes("class");
    const found = this.db
      .prepare(
        // A test's results are few: read from its own range in either sort, never the kind's whole name index.
        `SELECT *, ${keys.map((key, index) => `${key} AS key_${index}`).join(", ")}${classed ? `, ${CLASS_WORD} AS class_word` : ""}
         FROM entry${asked.test === undefined ? "" : " INDEXED BY entry_lab_test"} ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
         ORDER BY ${order.map((each) => `${each} ${direction}`).join(", ")} LIMIT ?`,
      )
      .all(...values, limit + 1);
    const page = found.slice(0, limit);
    const last = page.at(-1);
    const wantedOf = new Map<string, string[]>();
    const wanted = (row: Record<string, unknown>): string[] => {
      const kind = String(row["kind"]);
      let each = wantedOf.get(kind);
      if (each === undefined)
        wantedOf.set(
          kind,
          (each = [...new Set([...(DEFAULT_FIELDS[kind] ?? []), ...fields])]),
        );
      return each;
    };
    const codes = this.#codesOf(
      rows === "whole"
        ? page
        : page.filter((row) => wanted(row).includes("codes")),
    );
    const results = this.#resultsOf(
      rows === "whole"
        ? []
        : page.filter(
            (row) => row["kind"] === REPORT && wanted(row).includes("results"),
          ),
    );
    const answers = this.#answers.of(
      rows === "whole"
        ? []
        : page
            .filter((row) => wanted(row).includes("takingAnswer"))
            .map((row) => String(row["iri"])),
    );
    const ingredients = this.#ingredientNames().of(
      rows === "whole"
        ? []
        : page
            .filter(
              (row) =>
                row["kind"] === MEDICATION &&
                wanted(row).includes("ingredientName"),
            )
            .map((row) => String(row["iri"])),
    );
    const references = this.#references.ofMany([
      ...page.map((row) => String(row["iri"])),
      ...[...answers.values()].flatMap((each) =>
        each.flatMap(({ saidBy, judgment }) => [saidBy, judgment]),
      ),
    ]);
    const disagreements = this.#disagreements.wordsOf(
      page.map((row) => String(row["iri"])),
    );
    const joined =
      rows === "whole"
        ? new Map<string, Included>()
        : this.#joins().of(
            page.map((row) => ({
              iri: String(row["iri"]),
              lead: String(row["lead"]),
            })),
            include,
          );
    const next =
      found.length > limit && last !== undefined
        ? {
            next: toCursor(
              query,
              [
                ...words.map((word, index) =>
                  NUMBERED.has(word)
                    ? Number(last[`key_${index}`])
                    : String(last[`key_${index}`]),
                ),
                String(last["iri"]),
              ],
              revision,
            ),
          }
        : {};
    // Visits not sent are part of a read of visits that nothing narrows: the first page of one, and no other.
    const notSent =
      asked.cursor === undefined &&
      kinds?.includes("encounter") === true &&
      (asked.q === undefined || asked.q === "") &&
      asked.notStatus === undefined &&
      (asked.status === undefined || asked.status === "all")
        ? this.#visitsNotSent()
        : {};
    return rows === "whole"
      ? {
          items: page.map((row) => ({
            ...this.#listed(
              row,
              codes,
              disagreements.get(String(row["iri"])),
              references.get(String(row["iri"])),
            ),
            ...valueOf(row),
          })),
          ...next,
          ...notSent,
        }
      : {
          items: page.map((row) =>
            this.#shown(
              row,
              codes,
              wanted(row),
              answers,
              results,
              references,
              joined.get(String(row["iri"])) ?? {},
              disagreements.get(String(row["iri"])),
              ingredients,
            ),
          ),
          ...next,
          ...notSent,
        };
  }

  /**
   * The visits the current versions of the records in an entry name (cascade:encounter) and that the pod holds no
   * revision of, in the order of their names, each with those records and the first and last of the dates of their
   * entries that are not negative: worked out on read and never stored. A visit only another visit's partOf names is not one of them.
   */
  #visitsNotSent(): { visitsNotSent?: VisitNotSent[] } {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT link.object AS visit, current.record, entry.date, entry.date_key, entry.negative
         FROM other link INDEXED BY other_value
         CROSS JOIN current ON current.version = link.subject
         CROSS JOIN entry_member member ON member.record = current.record
         CROSS JOIN entry ON entry.iri = member.entry
         WHERE link.predicate = 'cascade:encounter'
           AND NOT EXISTS (SELECT 1 FROM revision WHERE revision.record = link.object)
         ORDER BY link.object, current.record`,
      )
      .all();
    if (rows.length === 0) return {};
    const references = this.#references.ofMany(
      rows.map((row) => String(row["record"])),
    );
    const visits = new Map<string, Record<string, unknown>[]>();
    for (const row of rows) {
      const visit = String(row["visit"]);
      let each = visits.get(visit);
      if (each === undefined) visits.set(visit, (each = []));
      each.push(row);
    }
    return {
      visitsNotSent: [...visits].map(([visit, named]) => {
        const dated = named
          .filter(
            (row) =>
              Number(row["negative"]) === 0 &&
              row["date_key"] !== null &&
              row["date"] !== null,
          )
          .map((row) => [String(row["date_key"]), String(row["date"])] as const)
          .sort(
            ([a, one], [b, other]) => compared(a, b) || compared(one, other),
          );
        return {
          record: long(visit),
          records: named.map((row) => {
            const record = String(row["record"]);
            const ref = references.get(record);
            return {
              record: long(record),
              ...(ref === undefined ? {} : { ref }),
            };
          }),
          ...(dated.length === 0
            ? {}
            : { earliest: dated[0]![1], latest: dated.at(-1)![1] }),
        };
      }),
    };
  }

  /** The conditions on the `entry` table that the filters make, and their values: what `entries` and `counts` share. */
  #filters(
    asked: Narrowing,
    kinds: readonly string[] | undefined,
    table = "",
    counting = false,
    by: readonly string[] = [],
  ): {
    where: string[];
    values: (string | number)[];
  } {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (kinds !== undefined) {
      const classes = kinds.map((kind) => this.#classOf.get(kind)!);
      const results = classes.filter(
        (each) => each === LAB_RESULT || each === OBSERVATION,
      );
      // The two lists of results together hold every one of them, each once.
      const plain =
        results.length === 1
          ? classes.filter((each) => each !== results[0])
          : classes;
      const tests = results.length === 1 ? [listedAs(results[0]!, table)] : [];
      if (plain.length > 0)
        tests.push(
          plain.length === 1
            ? `${table}kind = ?`
            : `${table}kind IN (${plain.map(() => "?").join(", ")})`,
        );
      where.push(tests.length === 1 ? tests[0]! : `(${tests.join(" OR ")})`);
      values.push(...plain);
    }
    if (asked.status !== undefined && asked.status !== "all") {
      if (typeof asked.status === "string") {
        values.push(asked.status);
        where.push(
          orTakenNow(
            `lower(${table}status) = lower(?)`,
            [asked.status],
            table,
            values,
          ),
        );
      } else {
        const words = statusWords(asked.status, "status");
        if (words.includes("all"))
          throw new Refusal('status "all" is no status in a list');
        where.push(
          orTakenNow(
            statusIn(words, `${table}status`, values),
            words,
            table,
            values,
          ),
        );
      }
    }
    if (asked.notStatus !== undefined) {
      if (asked.notStatus === "all")
        throw new Refusal(
          'notStatus is no "all": name the statuses to leave out',
        );
      const words = statusWords(asked.notStatus, "notStatus");
      if (words.includes("all"))
        throw new Refusal(
          'notStatus is no "all": name the statuses to leave out',
        );
      where.push(
        `NOT ${orTakenNow(statusIn(words, `${table}status`, values), words, table, values)}`,
      );
    }
    if (asked.q !== undefined && asked.q !== "") {
      where.push(`instr(${table}name_key, ?) > 0`);
      values.push(searchKey(asked.q));
    }
    if (asked.answered !== undefined) {
      if (typeof asked.answered !== "boolean")
        throw new Refusal(
          `answered is true or false, not ${JSON.stringify(asked.answered)}`,
        );
      this.#answering("answered", kinds);
      where.push(`${table}answered = ?`);
      values.push(asked.answered ? 1 : 0);
    }
    for (const [filter, column, carrying, what, opposite] of FLAGS) {
      const wanted = asked[filter];
      if (wanted === undefined) continue;
      if (typeof wanted !== "boolean")
        throw new Refusal(
          `${filter} is true or false, not ${JSON.stringify(wanted)}`,
        );
      if (
        carrying !== undefined &&
        (kinds === undefined || kinds.some((kind) => !carrying.includes(kind)))
      )
        throw new Refusal(
          `${filter} is for the kinds ${what}: ${carrying.join(", ")}`,
        );
      where.push(`${table}${column} = ?`);
      values.push(wanted === (opposite !== true) ? 1 : 0);
    }
    if (asked.class !== undefined) {
      const kind = kinds?.length === 1 ? kinds[0]! : undefined;
      const classes = kind === undefined ? undefined : CLASSES[kind];
      if (kind === undefined || classes === undefined)
        throw new Refusal(
          `class is for one kind that has one: ${Object.keys(CLASSES).sort().join(", ")}`,
        );
      const words = Array.isArray(asked.class) ? asked.class : [asked.class];
      if (words.length === 0 || words.some((word) => typeof word !== "string"))
        throw new Refusal("class is a word or a list of them");
      for (const word of words)
        if (!classes.includes(word as string))
          throw new Refusal(
            `class of a ${kind} is one of ${classes.join(", ")}, not ${JSON.stringify(word)}`,
          );
      // A word a join gives is a row's by its own class or the join, unless a word before it is; every other word is its own
      // class, or `other` for none, when no join holds. A join is read only for the rows the class column has not decided.
      const joins = (JOINED[kind] ?? []).map(([word, join]) => ({
        word,
        // `IS`, for the class of an entry that has none is NULL, and so is `NOT` of a comparison with it.
        is: `(${table}class IS '${word}' OR ${join})`,
        join,
      }));
      const tests = joins.flatMap(({ word, is }, at) =>
        words.includes(word)
          ? [
              [
                is,
                ...joins.slice(0, at).map((before) => `NOT ${before.is}`),
              ].join(" AND "),
            ]
          : [],
      );
      const rest = (words as string[]).filter(
        (word) => !joins.some((each) => each.word === word),
      );
      if (rest.length > 0)
        tests.push(
          [
            `COALESCE(${table}class, 'other') IN (${rest.map(() => "?").join(", ")})`,
            ...joins.map(({ join }) => `NOT ${join}`),
          ].join(" AND "),
        );
      values.push(...rest);
      where.push(`(${tests.map((test) => `(${test})`).join(" OR ")})`);
    }
    if (asked.conditionStatus !== undefined) {
      if (kinds?.length !== 1 || kinds[0] !== "condition")
        throw new Refusal("conditionStatus is for kind condition alone");
      const meanings = this.#terms("conditionStatus");
      const groups = meanings.statusGroups;
      const words = wordsOf(
        asked.conditionStatus,
        "conditionStatus is a word or a list of them, each once",
      );
      const taken = new Set<string>();
      let rest = false;
      for (const word of words) {
        const statuses = meanings.statusesOf(word);
        if (statuses === undefined)
          throw new Refusal(
            `conditionStatus is one of ${groups.join(", ")}, not ${JSON.stringify(word)}`,
          );
        if (meanings.takesTheRest(word)) rest = true;
        for (const status of statuses) taken.add(status);
      }
      const status = groupedBy(table);
      const tests: string[] = [];
      if (taken.size > 0 || !rest) {
        tests.push(`${status} IN (${[...taken].map(() => "?").join(", ")})`);
        values.push(...taken);
      }
      if (rest) {
        const others = [...meanings.statusesTaken];
        tests.push(
          others.length === 0
            ? "1"
            : `(${status} IS NULL OR ${status} NOT IN (${others.map(() => "?").join(", ")}))`,
        );
        values.push(...others);
      }
      where.push(`(${tests.join(" OR ")})`);
    }
    const leaving = this.#leavesOutNegatives(asked, counting, by);
    if (leaving === "all") where.push(`${table}negative = 0`);
    else if (leaving !== "none") {
      const kept = [`${table}negative = 0`];
      if (leaving !== "unlessNoneKnown")
        kept.push(`${table}status_says_no = 1`);
      if (leaving !== "unlessSaidByStatus") kept.push(`${table}none_known = 1`);
      where.push(`(${kept.join(" OR ")})`);
    }
    return { where, values };
  }

  /**
   * Whether the entries the filters keep leave out those that are negative (cascade:NegativeStatements, or a proposal only):
   * what the person has, takes or was given is never counted from one. `counts` always leaves them out, and `entries` when a
   * status, `notStatus` included, narrows it (the list a screen shows as current); `status: "all"` or no status lists every entry, each with its
   * status. A call asks for the negative ones, and they stay, by `noneKnown: true`, by a status or a condition group, which
   * keeps those whose status is that of a record saying no by a status (`refuted`, `stated-absent`, `not-done`, a
   * cancelled dispense's `not-completed`), or of a medication in any class but active, and no other; `notStatus` alone asks for none. A split keeps a negative only in the bucket whose own value names
   * it: `conditionStatus` under such a status, `noneKnown` when it is none known. `all`: every negative one is left out;
   * `unlessSaidByStatus`: all but those whose status says so; `unlessNoneKnown`: all but those that are none known;
   * `unlessEither`: all but both; `none`: none is.
   */
  #leavesOutNegatives(
    asked: Narrowing,
    counting: boolean,
    by: readonly string[],
  ):
    "all" | "unlessSaidByStatus" | "unlessNoneKnown" | "unlessEither" | "none" {
    // `notStatus` narrows, but asks for no negative: one it does not name is not thereby something the person has.
    const asks =
      (asked.status !== undefined && asked.status !== "all") ||
      asked.conditionStatus !== undefined;
    if (!counting && !asks && asked.notStatus === undefined) return "none";
    if (asked.noneKnown === true) return "none";
    const saidByStatus = asks || by.includes("conditionStatus");
    if (by.includes("noneKnown"))
      return saidByStatus ? "unlessEither" : "unlessNoneKnown";
    return saidByStatus ? "unlessSaidByStatus" : "all";
  }

  /**
   * `counts` of the kinds the pod holds, in one query. Of each kind, `entries` is how many `entries` lists with the same
   * `kind`, `status`, `q` and `answered`, whether or not they narrow its entries (one that has no row in the `entry` table is in
   * neither). When `status`, `q` or `answered` narrows, `records` and `current` are those of the records in those entries; else the
   * kind's records, current or not, including any that are in no entry and none that is in a negative entry. The entries of
   * lab results and observations are those of their two lists, which both hold a result nobody has classified. `entries` never counts a negative entry unless the
   * call asks for them (`#leavesOutNegatives`): a count of what the person has, takes or was given counts none that says no.
   */
  counts(asked: CountsAsked = {}): KindCount[] {
    if (asked.kind !== undefined && typeof asked.kind !== "string")
      throw new Refusal("counts takes one kind's word, not a list");
    const kinds = this.#kindsAsked(asked.kind);
    const { where, values } = this.#filters(
      asked,
      kinds,
      "entry.",
      true,
      asked.by ?? [],
    );
    if (asked.by !== undefined)
      return this.#countsBy(asked, kinds, where, values);
    const narrowed =
      (asked.status !== undefined && asked.status !== "all") ||
      (asked.q !== undefined && asked.q !== "") ||
      asked.notStatus !== undefined ||
      NARROWING.some((filter) => asked[filter] !== undefined);
    // Each entry is counted under each kind whose list holds it (`listsOf`): a result nobody has classified under two. Its
    // records are too when the call narrows; else a kind's records are those of its class.
    const rows = this.db
      .prepare(
        narrowed
          ? `SELECT entry.kind, entry.laboratory, count(member.record) AS records, count(current.record) AS current,
               count(DISTINCT entry.iri) AS entries
             FROM entry CROSS JOIN entry_member member ON member.entry = entry.iri
             LEFT JOIN current ON current.record = member.record
             WHERE ${where.join(" AND ")} GROUP BY +entry.kind, entry.laboratory
             UNION ALL SELECT DISTINCT kind, NULL, 0, 0, 0 FROM record WHERE kind IS NOT NULL`
          : `SELECT kind, laboratory, 0 AS records, 0 AS current, count(*) AS entries
             FROM entry WHERE ${where.join(" AND ")} GROUP BY kind, laboratory
             UNION ALL
             SELECT record.kind, NULL, count(*) - COALESCE(says_no.records, 0),
               count(current.record) - COALESCE(says_no.current, 0), 0
             FROM record LEFT JOIN current ON current.record = record.iri
             LEFT JOIN (SELECT held.kind, count(*) AS records, count(current.record) AS current
                        FROM entry CROSS JOIN entry_member member ON member.entry = entry.iri
                        CROSS JOIN record held ON held.iri = member.record
                        LEFT JOIN current ON current.record = member.record
                        WHERE entry.negative = 1 GROUP BY held.kind) says_no ON says_no.kind = record.kind
             WHERE record.kind IS NOT NULL GROUP BY record.kind`,
      )
      .all(...values);
    return this.#summed(rows, asked.kind).sort((a, b) =>
      a.kind.localeCompare(b.kind),
    );
  }

  /** The counts of rows by kind and answer, added up under each kind whose list holds them, and each value `split` gives. */
  #summed(
    rows: readonly Record<string, unknown>[],
    kind: string | undefined,
    split: (row: Record<string, unknown>) => Partial<KindCount> = () => ({}),
  ): KindCount[] {
    const sums = new Map<string, KindCount>();
    for (const row of rows)
      for (const listed of listsOf(String(row["kind"]), row["laboratory"])) {
        const word = KINDS[listed] ?? long(listed);
        if (kind !== undefined && kind !== word) continue;
        const values = split(row);
        const key = JSON.stringify([word, values]);
        const sum = sums.get(key);
        sums.set(key, {
          kind: word,
          ...values,
          records: (sum?.records ?? 0) + Number(row["records"]),
          current: (sum?.current ?? 0) + Number(row["current"]),
          entries: (sum?.entries ?? 0) + Number(row["entries"]),
        });
      }
    return [...sums.values()];
  }

  /**
   * `counts` split `by` the entry's columns, in one query: each entry's class, condition group and flags worked out once,
   * then grouped. A row's `records` and `current` are those of its entries' records, as a narrowed count's are.
   */
  #countsBy(
    asked: CountsAsked,
    kinds: readonly string[] | undefined,
    where: readonly string[],
    values: readonly (string | number)[],
  ): KindCount[] {
    const by = wordsOf(asked.by, "by is a list of words, each once");
    if (!Array.isArray(asked.by))
      throw new Refusal("by is a list of words, each once");
    for (const word of by) {
      if (!(word in SPLITS))
        throw new Refusal(
          `by is of ${Object.keys(SPLITS).join(", ")}, not ${JSON.stringify(word)}`,
        );
      const of = SPLITS[word as CountSplit];
      if (of !== undefined && kinds !== undefined && !of.includes(kinds[0]!))
        throw new Refusal(`by ${word} is for the kinds ${of.join(", ")}`);
    }
    const splits = by as CountSplit[];
    const groupValues: string[] = [];
    const condition = this.#classOf.get("condition")!;
    const expression = (word: CountSplit): string => {
      switch (word) {
        case "class":
          return CLASS_WORD;
        case "entered":
          return "entry.entered";
        case "noneKnown":
          return `CASE WHEN entry.kind = '${this.#classOf.get("allergy")!}' THEN entry.none_known END`;
        case "conditionStatus": {
          const meanings = this.#terms("conditionStatus");
          const groups = meanings.statusGroups;
          const rest = groups.find((group) => meanings.takesTheRest(group));
          const arms = groups
            .filter((group) => group !== rest)
            .map((group) => {
              const statuses = [...(meanings.statusesOf(group) ?? [])];
              if (statuses.length === 0) return "";
              groupValues.push(...statuses, group);
              return `WHEN ${groupedBy("entry.")} IN (${statuses.map(() => "?").join(", ")}) THEN ?`;
            })
            .join(" ");
          if (rest !== undefined) groupValues.push(rest);
          return `CASE WHEN entry.kind <> '${condition}' THEN NULL ${arms} ${rest === undefined ? "" : "ELSE ?"} END`;
        }
      }
    };
    const columns = splits.map((word, n) => `${expression(word)} AS split${n}`);
    const names = splits.map((_, n) => `split${n}`);
    const rows = this.db
      .prepare(
        `SELECT kind, laboratory, ${names.join(", ")}, count(*) AS entries, sum(records) AS records, sum(current) AS current
         FROM (SELECT entry.kind, entry.laboratory, ${columns.join(", ")},
             entry.sources AS records,
             (SELECT count(*) FROM entry_member member CROSS JOIN current ON current.record = member.record
              WHERE member.entry = entry.iri) AS current
           FROM entry${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`})
         GROUP BY +kind, laboratory, ${names.join(", ")}
         UNION ALL SELECT DISTINCT kind, NULL, ${names.map(() => "NULL").join(", ")}, 0, 0, 0 FROM record WHERE kind IS NOT NULL`,
      )
      .all(...groupValues, ...values);
    const shown = (word: CountSplit, value: unknown): unknown =>
      word === "entered" || word === "noneKnown"
        ? Number(value) === 1
        : String(value);
    const key = (row: KindCount): string =>
      splits.map((word) => String(row[word] ?? "")).join("\u0000");
    const found = this.#summed(rows, asked.kind, (row) =>
      Object.fromEntries(
        splits.flatMap((word, n) => {
          const value = row[`split${n}`];
          return value === null || value === undefined
            ? []
            : [[word, shown(word, value)]];
        }),
      ),
    );
    // A kind the pod holds records of and none of whose entries the call counts has one row of zeros.
    return found
      .filter(
        (row) =>
          row.entries > 0 ||
          !found.some((each) => each.kind === row.kind && each.entries > 0),
      )
      .sort(
        (a, b) => a.kind.localeCompare(b.kind) || key(a).localeCompare(key(b)),
      );
  }

  /**
   * The entry each of `records` is in, as `record(id).entry` and `entryRef` give it, in the order asked and each record
   * once, from one query for all of them and one for the references. A record in no entry, or the pod does not hold,
   * has no row.
   */
  entriesOf(
    records: readonly string[],
  ): { record: string; entry: string; entryRef?: string }[] {
    const asked = [...new Set(records)];
    if (asked.length === 0) return [];
    const entries = new Map(
      this.#entryOf
        .all(JSON.stringify(asked.map(short)))
        .map((row) => [String(row["record"]), String(row["entry"])] as const),
    );
    const references = this.#references.ofMany([...entries.values()].map(long));
    return asked.flatMap((record) => {
      const entry = entries.get(short(record));
      if (entry === undefined) return [];
      return [
        { record, entry, ...refd("entryRef", references.get(long(entry))) },
      ];
    });
  }

  /**
   * For each medication entry asked, the other medication entries offered as the same medicine (#1441), with the reason:
   * `same-code`, a member's current version states a code one of the asked entry's states that is no product code (an ingredient's RxNorm code, or an
   * NDC: one no current drug products table lists); `prior-prescription`, a member's says it follows one of the other's
   * (`cascade:priorPrescription`), either way; `same-product-code`, the code they share is a product code, one a current drug
   * products table lists with a term type. Of two reasons, the first of these. Never the entry itself, and never one a member of which a
   * counting Different or Separate keeps apart from one of the asked entry's (no member of it apart from the two the
   * judgment's `from`, when it names one, as the vocabulary's review reads it). One list for every entry asked, by reason,
   * then name, then reference, then the entry it is for; each candidate a medication row with its default fields alone,
   * `for` the entry it is offered for and `reason`. Two queries for any number of entries asked, and one for the rows.
   */
  candidates(asked: {
    readonly entry: string | readonly string[];
  }): Candidate[] {
    if (typeof asked !== "object" || asked === null)
      throw new Refusal("candidates takes { entry }");
    for (const key of Object.keys(asked))
      if (key !== "entry")
        throw new Refusal(
          `candidates takes entry alone, not ${JSON.stringify(key)}: a candidate gives a medication's default fields`,
        );
    const given = asked.entry as unknown;
    const entries = typeof given === "string" ? [given] : given;
    if (
      !Array.isArray(entries) ||
      entries.length === 0 ||
      entries.some((each) => typeof each !== "string")
    )
      throw new Refusal(
        "candidates needs entry: a medication entry, or a list of one or more",
      );
    const wanted = [...new Set(entries as string[])];
    for (const row of this.#kindsOf.all(JSON.stringify(wanted))) {
      const entry = String(row["entry"]);
      if (row["kind"] === null || row["kind"] === undefined)
        throw new Refusal(`there is no entry ${entry}`);
      if (row["kind"] !== MEDICATION)
        throw new Refusal(`${entry} is not a medication entry`);
    }
    const tables = this.#ingredientNames().tables();
    const products = tables
      .origins("cascade:DrugProducts")
      .filter((origin) => tables.current(origin));
    // The tables' rows are there once their rows are asked for: `tables()` makes them.
    const offered = (this.#offered ??= this.db.prepare(CANDIDATES)).all(
      JSON.stringify(wanted),
      JSON.stringify(products),
    );
    const ids = [...new Set(offered.map((row) => String(row["entry"])))];
    const rows = new Map(
      this.#rowsOf
        .all(JSON.stringify(ids))
        .map((row) => [String(row["iri"]), row]),
    );
    const fields = DEFAULT_FIELDS[MEDICATION] ?? [];
    const answers = this.#answers.of(
      fields.includes("takingAnswer") ? ids : [],
    );
    const references = this.#references.ofMany([
      ...ids,
      ...[...answers.values()].flatMap((each) =>
        each.flatMap(({ saidBy, judgment }) => [saidBy, judgment]),
      ),
    ]);
    const disagreements = this.#disagreements.wordsOf([...rows.keys()]);
    const none = new Map<string, string[]>();
    const found = offered.flatMap((each) => {
      const row = rows.get(String(each["entry"]));
      if (row === undefined) return [];
      const shown = this.#shown(
        row,
        none,
        fields,
        answers,
        none,
        references,
        {},
        disagreements.get(String(each["entry"])),
      );
      return [
        {
          ...shown,
          for: String(each["asked"]),
          reason: REASONS[Number(each["reason"])] as CandidateReason,
          key: [
            Number(each["reason"]),
            shown.name ?? "",
            shown.ref ?? String(row["iri"]),
            String(each["asked"]),
          ] as const,
        },
      ];
    });
    const compare = (a: string | number, b: string | number) =>
      a < b ? -1 : a > b ? 1 : 0;
    return found
      .sort(
        (a, b) =>
          compare(a.key[0], b.key[0]) ||
          compare(a.key[1], b.key[1]) ||
          compare(a.key[2], b.key[2]) ||
          compare(a.key[3], b.key[3]),
      )
      .map(({ key: _, ...candidate }) => candidate as Candidate);
  }

  /**
   * The notes that stand, newest first, a page at a time: each as `include: notes` gives it, with the records and entries
   * it is about. Read from the index on what a note targets, not from the entries of each kind.
   */
  notes(
    asked: { readonly limit?: number; readonly cursor?: string } = {},
  ): Page<NoteListed> {
    return (this.#noteList ??= new Notes(this.db, this.#references)).list(
      asked,
    );
  }

  /** `GET /entries/{id}`: undefined for an entry the pod does not hold. */
  entry(
    id: string,
    options: { readonly include?: readonly IncludeAsked[] } = {},
  ): EntryShown | undefined {
    const include = includesAsked(options.include);
    const row = this.#row.get(id);
    if (row === undefined) return undefined;
    const lead = String(row["lead"]);
    const joined =
      this.#joins()
        .of([{ iri: id, lead }], include)
        .get(id) ?? {};
    const members = (
      include.names.includes("members") ? [] : this.#reads.membersOf(id)
    ).map((member): MemberShown => {
      const kind = this.#kindOf.get(member.record)?.["kind"];
      const said =
        member.version === null || typeof kind !== "string"
          ? undefined
          : this.#values(kind, member.version);
      return {
        ...member,
        ...refd("ref", this.#references.of(member.record)),
        ...refd(
          "versionRef",
          member.version === null
            ? undefined
            : this.#references.of(member.version),
        ),
        lead: member.record === lead,
        name: said?.name ?? null,
        status: said?.status ?? null,
      };
    });
    const text = (value: unknown): string | null =>
      value === null || value === undefined ? null : String(value);
    const from = text(row["status_from"]);
    const answers = this.#answered(this.#answers.of([id]).get(id) ?? []);
    const [newest, ...older] = answers;
    const ingredients =
      row["kind"] === MEDICATION
        ? this.#ingredientNames().of([id]).get(id)
        : undefined;
    return {
      ...this.#listed(
        row,
        this.#codesOf([row]),
        this.#disagreements.wordsOf([id]).get(id),
        this.#references.of(id),
      ),
      severity: text(row["severity"]),
      severityNotRanked: Number(row["severity_not_ranked"]) === 1,
      ...(ingredients === undefined ? {} : { ingredientName: ingredients }),
      statusFrom: from === null ? null : long(from),
      ...(row["value_from"] == null
        ? {}
        : { valueFrom: long(String(row["value_from"])) }),
      abatement: text(row["abatement"]),
      members,
      ...joined,
      fields: this.facts(id),
      ...(newest === undefined
        ? {}
        : { takingAnswer: newest, takingAnswers: [newest, ...older] as const }),
    };
  }

  /**
   * Answers as the API gives them, newest first, the person and the judgment by reference. One whose person or judgment
   * has none (a name that is no UUID or hash, or one two things share) cannot be named, and is left out; but where the
   * newest is such, none is given, never an older one in its place.
   */
  #answered(
    answers: readonly TakingAnswered[],
    reference: (iri: string) => string | undefined = (iri) =>
      this.#references.of(iri),
  ): TakingAnswer[] {
    const named = answers.map(({ answer, saidBy, at, judgment }) => {
      const person = reference(saidBy);
      const filed = reference(judgment);
      return person === undefined || filed === undefined
        ? undefined
        : {
            answer,
            saidBy: person,
            ...(at === undefined ? {} : { at }),
            judgment: filed,
          };
    });
    return named[0] === undefined
      ? []
      : named.filter((one): one is TakingAnswer => one !== undefined);
  }

  /**
   * The codes of each entry named, in one query: of each member's current version, the lead's first, each kind's code
   * properties in `CODES`'s order, a variant's literal codes as the IRI a table finds them by (R13).
   * `CROSS JOIN` keeps the page's entries first: left to choose, SQLite starts from every statement of a code property
   * and tests the page's whole list of entries for each.
   */
  #codesOf(rows: readonly Record<string, unknown>[]): Map<string, string[]> {
    const found = new Map<string, string[]>();
    const asked = rows.filter(
      (row) => (CODES[String(row["kind"])] ?? []).length > 0,
    );
    if (asked.length === 0) return found;
    const properties = [
      ...new Set(asked.flatMap((row) => CODES[String(row["kind"])] ?? [])),
    ];
    const said = this.db
      .prepare(
        `SELECT entry.iri AS entry, entry.kind, other.predicate, other.object
         FROM entry
         CROSS JOIN entry_member member ON member.entry = entry.iri
         CROSS JOIN current ON current.record = member.record
         CROSS JOIN other ON other.subject = current.version
         WHERE entry.iri IN (${asked.map(() => "?").join(", ")})
           AND other.predicate IN (${properties.map(() => "?").join(", ")})
         ORDER BY entry.iri, member.record = entry.lead DESC, member.record, other.predicate, other.object`,
      )
      .all(...asked.map((row) => String(row["iri"])), ...properties);
    const byEntry = new Map<string, Record<string, unknown>[]>();
    for (const row of said) {
      const entry = String(row["entry"]);
      const kind = String(row["kind"]);
      if (!(CODES[kind] ?? []).includes(String(row["predicate"]))) continue;
      byEntry.set(entry, [...(byEntry.get(entry) ?? []), row]);
    }
    for (const [entry, rows] of byEntry) {
      const order = CODES[String(rows[0]?.["kind"])] ?? [];
      const sorted = [...rows].sort(
        (a, b) =>
          order.indexOf(String(a["predicate"])) -
          order.indexOf(String(b["predicate"])),
      );
      found.set(entry, [
        ...new Set(
          sorted.map((row) => {
            const literal = LITERAL_CODES[String(row["predicate"])];
            const object = String(row["object"]);
            return literal === undefined
              ? long(object)
              : `${literal}${encodeURIComponent(object)}`;
          }),
        ),
      ]);
    }
    return found;
  }

  /**
   * The entries of the result records each report names, in one query for the page: of each report's lead's current
   * version, each record it links by `RO_0002351` that an entry holds, as that entry, each once, by the entry's name.
   * `CROSS JOIN` keeps the page's reports first, as `#codesOf` does.
   */
  #resultsOf(rows: readonly Record<string, unknown>[]): Map<string, string[]> {
    const found = new Map<string, string[]>();
    if (rows.length === 0) return found;
    const said = this.db
      .prepare(
        `SELECT DISTINCT report.iri AS report, member.entry AS result
         FROM entry report
         CROSS JOIN current ON current.record = report.lead
         CROSS JOIN other link INDEXED BY other_subject ON link.subject = current.version AND link.predicate = '${HAS_RESULT}'
         CROSS JOIN entry_member member ON member.record = link.object
         WHERE report.iri IN (${rows.map(() => "?").join(", ")})
         ORDER BY report.iri, member.entry`,
      )
      .all(...rows.map((row) => String(row["iri"])));
    for (const row of said) {
      const report = String(row["report"]);
      found.set(report, [...(found.get(report) ?? []), String(row["result"])]);
    }
    return found;
  }

  /**
   * An entry as `EntrySummary` has it: its reference and name, then each of `wanted` it has, in order, the kind's current
   * version read only when a field needs it.
   */
  #shown(
    row: Record<string, unknown>,
    codes: ReadonlyMap<string, string[]>,
    wanted: readonly string[],
    answers: ReadonlyMap<string, readonly TakingAnswered[]>,
    results: ReadonlyMap<string, string[]>,
    references: ReadonlyMap<string, string>,
    joined: Included,
    disagreements: readonly DisagreementWord[] | undefined,
    ingredients: ReadonlyMap<string, string | string[]> = new Map(),
  ): EntrySummary {
    const iri = String(row["iri"]);
    const text = (value: unknown): string | undefined =>
      value === null || value === undefined ? undefined : String(value);
    const own = new Map<
      string,
      | string
      | number
      | boolean
      | readonly string[]
      | TakingAnswer
      | LaboratoryAnswer
      | readonly FlaggedComponent[]
      | readonly NoValueShown[]
      | undefined
    >([
      ["id", iri],
      ["kind", this.#wordOf.get(String(row["kind"])) ?? String(row["kind"])],
      ["status", text(row["status"])],
      ["criticality", text(row["criticality"])],
      ["severity", text(row["severity"])],
      [
        "severityNotRanked",
        Number(row["severity_not_ranked"]) === 1 ? true : undefined,
      ],
      ["date", text(row["date"])],
      ["dateBasis", text(row["date_basis"])],
      ["abatement", text(row["abatement"])],
      ["sources", Number(row["sources"])],
      ["supplement", Number(row["supplement"]) === 1 ? true : undefined],
      [
        "directionsDiffer",
        Number(row["directions_differ"]) === 1 ? true : undefined,
      ],
      ["subpotent", Number(row["subpotent"]) === 1 ? true : undefined],
      // An observation that is no laboratory's has no history to page.
      ["test", row["laboratory"] === "no" ? undefined : text(row["test"])],
      ["laboratory", laboratoryOf(row)],
      ["flagWords", flagWordsOf(row).flagWords],
      [
        "flaggedComponents",
        flaggedComponentsOf(row, this.#meanings).flaggedComponents,
      ],
      ["notKnown", noValueOf(row, this.#meanings).notKnown],
      ["codes", codes.get(iri)],
      [
        "takingAnswer",
        this.#answered(answers.get(iri) ?? [], (each) =>
          references.get(each),
        )[0],
      ],
      ["results", results.get(iri)],
      ["ingredientName", ingredients.get(iri)],
      ["class", text(row["class_word"])],
    ]);
    const result = resultOf(
      row,
      wanted.includes("flagMeaning") ? this.#terms("flagMeaning") : undefined,
    );
    const stated = wanted.some(
      (field) => !own.has(field) && !RESULT.has(field),
    );
    const version = stated
      ? this.#version.get(String(row["lead"]))?.["version"]
      : undefined;
    const valued =
      stated && row["value_from"] != null
        ? this.#version.get(String(row["value_from"]))?.["version"]
        : version;
    const items: Record<
      string,
      | string
      | number
      | boolean
      | readonly string[]
      | TakingAnswer
      | LaboratoryAnswer
      | readonly FlaggedComponent[]
      | readonly NoValueShown[]
    > = {};
    // A row that is asked for its date says what that date is.
    for (const field of wanted.includes("date")
      ? [...wanted, "dateBasis"]
      : wanted) {
      const value = own.has(field)
        ? own.get(field)
        : RESULT.has(field)
          ? result.get(field)
          : typeof version !== "string"
            ? undefined
            : !OF_THE_VALUE.test(field)
              ? this.#termOf(version, field)
              : Number(row["value_not_observed"]) === 1
                ? undefined
                : this.#termOf(String(valued), field);
      if (value !== undefined && !(Array.isArray(value) && value.length === 0))
        items[field] = value;
    }
    return {
      ...refd("ref", references.get(iri)),
      name: text(row["name"]) ?? null,
      ...(Number(row["negative"]) === 1 ? { negative: true as const } : {}),
      ...disagreed(disagreements),
      ...items,
      ...joined,
    };
  }

  /** What a version states by the term `term` (`cascade:` and its name): its value, or its values when it states more. */
  #termOf(
    version: string,
    term: string,
  ): string | readonly string[] | undefined {
    const values = this.#said
      .all(version, `cascade:${term}`)
      .filter((said) => !String(said["object"]).startsWith("_:"))
      .map((said) => objectOf(said));
    return values.length === 0
      ? undefined
      : values.length === 1
        ? values[0]
        : values;
  }

  #listed(
    row: Record<string, unknown>,
    codes: ReadonlyMap<string, string[]>,
    disagreements?: readonly DisagreementWord[],
    reference?: string,
  ): EntryListed {
    const text = (value: unknown): string | null =>
      value === null || value === undefined ? null : String(value);
    return {
      id: String(row["iri"]),
      ...refd("ref", reference),
      kind: this.#wordOf.get(String(row["kind"])) ?? String(row["kind"]),
      name: text(row["name"]),
      status: text(row["status"]),
      ...(Number(row["negative"]) === 1 ? { negative: true as const } : {}),
      criticality: text(row["criticality"]),
      ...(row["severity"] === null || row["severity"] === undefined
        ? {}
        : { severity: String(row["severity"]) }),
      ...(Number(row["severity_not_ranked"]) === 1
        ? { severityNotRanked: true as const }
        : {}),
      ...(Number(row["directions_differ"]) === 1
        ? { directionsDiffer: true as const }
        : {}),
      ...disagreed(disagreements),
      ...flagWordsOf(row),
      ...flaggedComponentsOf(row, this.#meanings),
      ...noValueOf(row, this.#meanings),
      date: text(row["date"]),
      ...(row["date_basis"] === null || row["date_basis"] === undefined
        ? {}
        : { dateBasis: String(row["date_basis"]) }),
      sources: Number(row["sources"]),
      codes: codes.get(String(row["iri"])) ?? [],
    };
  }
}

/** Of a result, the value, the unit and the flag its row shows; nothing of any other kind. */
function valueOf(
  row: Record<string, unknown>,
): Pick<EntryListed, "value" | "unit" | "flag"> {
  const shown = resultOf(row);
  return Object.fromEntries(
    ["value", "unit", "flag"].flatMap((field) =>
      shown.has(field) ? [[field, shown.get(field)]] : [],
    ),
  );
}

/** What an entry's records disagree on, where they do. */
const disagreed = (words: readonly DisagreementWord[] | undefined) =>
  words === undefined ? {} : { disagreements: words };

/** `{ [key]: reference }` of a thing that has one, else nothing. */
const refd = (
  key: string,
  reference: string | undefined,
): Record<string, string> =>
  reference === undefined ? {} : { [key]: reference };
