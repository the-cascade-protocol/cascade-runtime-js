import type { Database, DatabaseRow } from "@cascade-runtime/runtime";
import {
  HAS_PLAN,
  CurrentRevisions,
  datedBest,
  isDocumentsDate,
  isSourcesDate,
  group as grouped,
  lastSeen,
  leastOf,
  rankedBy,
  type LeftOf,
  type Sighting,
} from "./current.js";
import { inserter } from "./batch.js";
import type { DisagreementWord, ResultWord } from "./disagreements.js";
import {
  COURSE_LENGTH,
  ALWAYS,
  inBoth,
  runsDuring,
  givesNoStop,
  isHalted,
  isInUse,
  mayStillRun,
  type KnownWhenStopped,
  type Medicine,
  PLANNED_END,
  putAsideByInUse,
  ASSERTED,
  givenWhen,
  shownBefore,
  stoppedBeside,
  saysUseHalted,
} from "./in-use.js";
import {
  dispenseStatus,
  CLASSED_BY,
  DO_NOT_TAKE,
  medicationClass,
  resourceOf,
} from "./medication-status.js";
import {
  type Directions,
  directionsOf,
  QUANTITIES,
  type Statement,
  thoseThatDiffer,
} from "./directions.js";
import {
  type DatedAs,
  type Prescription,
  putAside,
  reached,
} from "./prescriptions.js";
import { ListedUses } from "./listed-uses.js";
import { ReportDays } from "./report-days.js";
import { ShortReferences } from "./short-references.js";
import {
  distance,
  NOT_COMPARED,
  ONE_VALUE,
  partCodes,
  plain,
  type Said,
  TWO_UNITS,
  TWO_VALUES,
  valuedParts,
  valuesApart,
} from "./result-comparison.js";
import { resultValue } from "./result-value.js";
import { NOT_KNOWN, TakingQuestions } from "./taking-questions.js";
import { type PlacedStates, PersonsBefores } from "./persons-befores.js";
import { RepeatedUses } from "./repeated-uses.js";
import {
  ANSWER_STANDS,
  ANSWER_VERDICTS,
  answersBoth,
  type ShownAnswer,
  type Sides,
  TAKING_VERDICTS,
  TakingAnswers,
} from "./taking-answers.js";
import { long, objectOf, short } from "./terms.js";
import { dateKey } from "./instant.js";
import {
  labClass,
  noteClass,
  pathologyCategory,
  reportClass,
} from "./entry-classes.js";
import {
  answerOf,
  isResult,
  LAB_RESULT,
  Laboratory,
  type LaboratoryAnswer,
} from "./laboratory.js";
import {
  INTENT,
  negativesStated,
  NONE_KNOWN_CODE,
  PROPOSAL,
} from "./negatives.js";
import { TableRows } from "./tables.js";
import { testKey } from "./test-key.js";

/**
 * What a kind's version says that a list shows, by the property that says it. A kind not listed here has entries with
 * no name, status, criticality or date until it is. The store keeps these statements in `other` for now, as the
 * matcher reads them.
 */
interface KindContent {
  readonly name: string;
  readonly status?: string;
  /** A verification status whose `refuted` states the status `refuted`, as cascade:statedAbsent states `stated-absent`. */
  readonly verification?: string;
  readonly criticality?: string;
  /**
   * The properties that date a version, the first it states, each with the notation of what a row says that date is
   * (cascade:DisplayDateBases), where the kind's date may be more than one thing. A property that says another thing
   * than the kind's date (a preparing for a handing over, an effective day for an issue) dates nothing.
   */
  readonly dates?: readonly (readonly [property: string, basis?: string])[];
  /** The date a condition ended, which an entry takes from the member its status comes from. */
  readonly abatement?: string;
  /** When its source first recorded the version, which an allergy's end is held against. */
  readonly recorded?: string;
  /** The status as the API gives it, from the status as written: a medication's by L1, a dispense's by L2. */
  /** The properties `classify` reads beside the status. */
  readonly classifyBy?: readonly string[];
  /** The class of a status as written, of what its version states (`of`: the first value of a property). */
  readonly classify?: (
    stated: string | null,
    of: (property: string) => string | null,
  ) => string;
}

/** A kind that says what happened, when, and its workflow status. */
const happened = (
  name: string,
  ...dates: NonNullable<KindContent["dates"]>
): KindContent => ({
  name,
  status: "cascade:workflowStatus",
  dates,
});

/** The date of a planned act: the time it is planned for, which is no time it was done. */
const PLANNED = ["cascade:plannedTime", "planned-time"] as const;

/** The property by which a version says the thing it names is not so: nothing refutes it, it is stated as absent. */
const STATED_ABSENT = "cascade:statedAbsent";

const ALLERGY = "cascade:AllergyOrIntolerance";
const CONDITION = "cascade:ProblemOrDiagnosis";

/** The one reason an absent end says it ended: C-CDA's null flavor UNK (cascade:abatementDate). */
export const UNKNOWN_END =
  "https://ns.cascadeprotocol.org/codes/nullflavor/UNK";

/**
 * What the readers below add to an allergy's statements: that its version says it resolved on a date its source does not
 * know, a `cascade:ValueAbsentForReason` of `cascade:abatementDate` for the reason `UNKNOWN_END`.
 */
const RESOLVED_UNDATED = "cascade:resolvedUndated";

/** The versions of `from`, each in the column `version`, that say so: one row for each. */
const resolvedUndatedIn = (from: string, version: string): string =>
  `SELECT ${version} AS version FROM ${from}
   CROSS JOIN other link INDEXED BY other_subject ON link.subject = ${version}
     AND link.predicate = 'cascade:valueAbsentForReason'
   CROSS JOIN other absent INDEXED BY other_subject ON absent.subject = link.object
     AND absent.predicate = 'cascade:absentValueProperty' AND absent.object = 'cascade:abatementDate'
   CROSS JOIN other reason INDEXED BY other_subject ON reason.subject = link.object
     AND reason.predicate = 'cascade:absentReasonCode' AND reason.object = '${UNKNOWN_END}'`;

/** And when the document each version arrived in is taken to have said it (`cascade:observedAsOf`), the latest. */
const SAID_AS_OF = "cascade:saidAsOf";

/**
 * For the versions of `from`, each in the column `version`: one row for each, with that time as written in `at`. A
 * current version's is when its state was last seen (`current`); another's, or one whose every time is discounted, the
 * latest of its arrivals, SQLite taking the other columns from the row of the greatest instant.
 */
const saidAsOfIn = (from: string, version: string): string =>
  `SELECT version, COALESCE(seen, observed) AS at FROM (
     SELECT ${version} AS version, (SELECT observed FROM current WHERE current.record = held.record AND current.version = held.iri) AS seen,
            arrival.observed_as_of AS observed, max(arrival.observed_as_of_instant)
     FROM ${from}
     CROSS JOIN version held ON held.iri = ${version}
     CROSS JOIN revision arrival INDEXED BY revision_record ON arrival.record = held.record
       AND arrival.version = held.iri
     GROUP BY ${version})`;

/**
 * Whether an end is later than every time its source said it, to the precision both are written to and never past the
 * day: such an end had not come, so it does not say the allergy resolved.
 */
function laterThanSaid(
  end: string,
  times: readonly (string | undefined)[],
): boolean {
  const known = times.filter((time): time is string => time !== undefined);
  return (
    known.length > 0 &&
    known.every((time) => {
      const to = Math.min(10, end.length, time.length);
      return end.slice(0, to) > time.slice(0, to);
    })
  );
}

const CONTENT: ReadonlyMap<string, KindContent> = new Map([
  [
    "cascade:AllergyOrIntolerance",
    {
      name: "cascade:allergenName",
      status: "cascade:clinicalStatus",
      verification: "cascade:verificationStatus",
      criticality: "cascade:allergyCriticality",
      dates: [["cascade:onsetDate"]],
      abatement: "cascade:abatementDate",
      recorded: "cascade:recordedDate",
    },
  ],
  [
    "cascade:ProblemOrDiagnosis",
    {
      name: "cascade:conditionName",
      status: "cascade:clinicalStatus",
      verification: "cascade:verificationStatus",
      dates: [["cascade:onsetDate"]],
      abatement: "cascade:abatementDate",
    },
  ],
  [
    "cascade:PrescribedOrReportedMedication",
    {
      ...happened(
        "cascade:drugName",
        ["cascade:medicationUseStartDate", "use-start"],
        ["cascade:medicationUseTime", "use-time"],
        ["cascade:prescriptionWrittenDate", "written-date"],
      ),
      classifyBy: CLASSED_BY,
      classify: (_, of) => medicationClass(of),
    },
  ],
  [
    "cascade:MedicationDispense",
    {
      ...happened("cascade:drugName", ["cascade:dispenseHandedOverTime"]),
      classify: dispenseStatus,
    },
  ],
  [
    "cascade:LaboratoryTestResult",
    happened("cascade:testName", ["cascade:resultClinicallyRelevantTime"]),
  ],
  [
    "cascade:Observation",
    happened("cascade:testName", ["cascade:resultClinicallyRelevantTime"]),
  ],
  [
    "cascade:Vaccination",
    happened(
      "cascade:vaccineName",
      ["cascade:vaccinationOccurrenceTime"],
      PLANNED,
    ),
  ],
  [
    "cascade:MedicalProcedure",
    happened("cascade:procedureName", ["cascade:procedureDate"], PLANNED),
  ],
  [
    "cascade:DiagnosticReport",
    happened("cascade:reportName", ["cascade:reportEffectiveTime"]),
  ],
  [
    "cascade:ClinicalNoteOrDocument",
    {
      name: "cascade:noteOrDocumentTypeName",
      status: "cascade:workflowStatus",
      dates: [
        ["cascade:noteOrDocumentDate", "written-date"],
        ["cascade:noteOrDocumentIndexedDate", "indexed-date"],
      ],
    },
  ],
  ["cascade:GeneticVariantFinding", { name: "cascade:geneSymbol" }],
  [
    "cascade:Specimen",
    happened("cascade:specimenTypeText", ["cascade:specimenCollectedTime"]),
  ],
  // A family history's row is named by the relationship, never the relative, and has no date.
  [
    "cascade:FamilyMemberHistory",
    { name: "cascade:relationshipToSubjectText" },
  ],
  // A visit is dated by when it started, a planned one by when it is planned for; its name is the least of its types.
  [
    "cascade:HealthcareEncounter",
    happened(
      "cascade:encounterTypeName",
      ["cascade:encounterPeriodStart"],
      PLANNED,
    ),
  ],
  // A practitioner's row has no status and no date.
  ["cascade:HealthcarePractitioner", { name: "foaf:name" }],
  [
    "cascade:VariantInterpretation",
    {
      name: "cascade:acmgClassification",
      dates: [["dct:issued"]],
    },
  ],
]);

const inSql = (properties: Iterable<string>): string =>
  [...new Set(properties)].map((property) => `'${property}'`).join(", ");

/** The properties a list reads of a version, whatever its kind: the rest of its statements say nothing a list shows. */
const LISTED = inSql(
  [...CONTENT.values()].flatMap((content) =>
    [
      content.name,
      content.status,
      content.verification,
      content.criticality,
      ...(content.dates ?? []).map(([property]) => property),
      content.abatement,
      content.recorded,
      ...(content.classifyBy ?? []),
      STATED_ABSENT,
    ].filter((property): property is string => property !== undefined),
  ),
);

/** What a version of a kind says a list shows. */
export interface Values {
  readonly name: string | null;
  /** The status as the API gives it: a medication's or a dispense's classed, one that states none "unknown". */
  readonly status: string | null;
  /** The status as written, when the version states one. */
  readonly stated: string | null;
  /** Whether that status is read from an allergy's end, and is not one its source wrote. */
  readonly resolvedByEnd: boolean;
  readonly verification: string | null;
  /** Whether the version states cascade:statedAbsent true. */
  readonly statedAbsent: boolean;
  readonly criticality: string | null;
  readonly date: string | null;
  /** The notation of what the date is, for a kind whose date may be more than one thing. */
  readonly dateBasis: string | null;
  readonly abatement: string | null;
  /** Whether the version states no end, and not that there was one on a day its source does not know: of a condition, as `EntryRows` alone reads it. */
  readonly noEnd: boolean;
}

/** Reads what a version of a kind says a list shows; undefined for a kind `CONTENT` does not list. */
export function valuesReader(
  db: Database,
): (kind: string, version: string) => Values | undefined {
  const statements = db.prepare(
    // The order `valuesManyReader` reads in, so that a predicate a version states twice gives the same first value.
    `SELECT predicate, object FROM other WHERE subject = ? AND +predicate IN (${LISTED}) ORDER BY predicate, file, object, datatype, lang`,
  );
  const undated = db.prepare(
    resolvedUndatedIn("(SELECT ? AS value) wanted", "wanted.value"),
  );
  const saidAsOf = db.prepare(
    saidAsOfIn("(SELECT ? AS value) wanted", "wanted.value"),
  );
  return (kind, version) => {
    if (!CONTENT.has(kind)) return undefined;
    const said = new Map<string, string>();
    for (const row of statements.all(version))
      if (!said.has(String(row["predicate"])))
        said.set(String(row["predicate"]), String(row["object"]));
    if (kind === ALLERGY) {
      if (undated.get(version) !== undefined)
        said.set(RESOLVED_UNDATED, "true");
      const at = saidAsOf.get(version)?.["at"];
      if (at != null) said.set(SAID_AS_OF, String(at));
    }
    return valuesOf(kind, said);
  };
}

/**
 * `valuesReader` for many versions in one query: what each says a list shows, by version. A version whose kind `CONTENT`
 * does not list has none.
 */
export function valuesManyReader(
  db: Database,
): (
  versions: readonly { kind: string; version: string }[],
) => Map<string, Values | undefined> {
  const statements = db.prepare(
    `SELECT other.subject, other.predicate, other.object FROM json_each(?) wanted
     CROSS JOIN other INDEXED BY other_subject ON other.subject = wanted.value AND +predicate IN (${LISTED})
     ORDER BY other.subject, other.predicate, other.file, other.object, other.datatype, other.lang`,
  );
  const undated = db.prepare(
    resolvedUndatedIn("json_each(?) wanted", "wanted.value"),
  );
  const saidAsOf = db.prepare(
    saidAsOfIn("json_each(?) wanted", "wanted.value"),
  );
  return (versions) => {
    const kinds = new Map(
      versions
        .filter(({ kind }) => CONTENT.has(kind))
        .map(({ kind, version }) => [version, kind]),
    );
    const said = new Map<string, Map<string, string>>();
    if (kinds.size > 0)
      for (const row of statements.all(JSON.stringify([...kinds.keys()]))) {
        const version = String(row["subject"]);
        let of = said.get(version);
        if (of === undefined) said.set(version, (of = new Map()));
        if (!of.has(String(row["predicate"])))
          of.set(String(row["predicate"]), String(row["object"]));
      }
    const allergies = [...kinds].flatMap(([version, kind]) =>
      kind === ALLERGY ? [version] : [],
    );
    if (allergies.length > 0) {
      const asked = JSON.stringify(allergies);
      const add = (
        row: Record<string, unknown>,
        property: string,
        value: string,
      ): void => {
        const version = String(row["version"]);
        said.set(
          version,
          (said.get(version) ?? new Map<string, string>()).set(property, value),
        );
      };
      for (const row of undated.all(asked)) add(row, RESOLVED_UNDATED, "true");
      for (const row of saidAsOf.all(asked))
        if (row["at"] != null) add(row, SAID_AS_OF, String(row["at"]));
    }
    return new Map(
      versions.map(({ kind, version }) => [
        version,
        kinds.has(version)
          ? valuesOf(kind, said.get(version) ?? new Map())
          : undefined,
      ]),
    );
  };
}

/** What a version of a kind says a list shows, from its statements by property (the first of each). */
function valuesOf(
  kind: string,
  said: ReadonlyMap<string, string>,
): Values | undefined {
  const content = CONTENT.get(kind);
  if (content === undefined) return undefined;
  const of = (property: string | undefined): string | null =>
    property === undefined ? null : (said.get(property) ?? null);
  const [dated, basis] =
    content.dates?.find(([property]) => said.has(property)) ?? [];
  const absent = of(STATED_ABSENT);
  const statedAbsent = absent === "true" || absent === "1";
  const verification = of(content.verification);
  // An allergy with an end, dated or unknown, is resolved, whatever says it is going on (a concern's status is the
  // concern's), and never one the person has not.
  const end = of(content.abatement);
  const mayResolve =
    kind === ALLERGY && verification !== "refuted" && !statedAbsent;
  const unknownEnd = end === null && said.has(RESOLVED_UNDATED);
  const undated = mayResolve && unknownEnd;
  const resolved =
    undated ||
    (mayResolve &&
      end !== null &&
      !laterThanSaid(end, [said.get(SAID_AS_OF), said.get(content.recorded!)]));
  const resolvedByEnd =
    resolved && [null, "active"].includes(of(content.status));
  const written = resolvedByEnd ? "resolved" : of(content.status);
  return {
    name: of(content.name),
    status:
      content.classify === undefined ? written : content.classify(written, of),
    stated: written,
    resolvedByEnd,
    verification,
    statedAbsent,
    criticality: of(content.criticality),
    date: of(dated),
    dateBasis: basis ?? null,
    abatement: undated ? "date unknown" : end,
    noEnd: end === null && !unknownEnd,
  };
}

/**
 * A name or a search for one as the entries call compares them, case-blind in any script: SQLite's lower() folds A-Z
 * alone, so "Ácido fólico" would never find "ácido fólico".
 */
export function searchKey(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

/** An entry's fields worked out from its members' current versions. */
export interface EntryRow {
  readonly iri: string;
  readonly kind: string;
  readonly lead: string;
  /** Every member: the lead, then the lead of the rest, and so on, those passed over last. */
  readonly order: readonly string[];
  readonly name: string | null;
  readonly status: string | null;
  readonly criticality: string | null;
  /** An allergy's most severe severity, the most severe any positive member's current version states (C6b); none when none does. */
  readonly severity: string | null;
  /** Whether a positive member's current version states a severity no word ranks (C6b). */
  readonly severityNotRanked: boolean;
  /** The members of a medication whose directions differ from another member's (C6f). */
  readonly differing: ReadonlySet<string>;
  /** The members of a medicine or a dispense that are in error while another is not, which give the entry nothing (C6). */
  readonly passedOver: ReadonlySet<string>;
  readonly date: string | null;
  /** What the date is (`Values.dateBasis`), as the member it comes from says. */
  readonly dateBasis: string | null;
  /** The member the date comes from, or null when no member states one. */
  readonly dateFrom: string | null;
  /** The member the status comes from (C6), or null when no member states one. */
  readonly statusFrom: string | null;
  /** Whether the status is that of a member whose current version says no by a status: what a filter for it lists. */
  readonly statusSaysNo: boolean;
  /** The abatement date of the member the status comes from, for a condition. */
  readonly abatement: string | null;
  readonly sources: number;
  /** The lead's current version. */
  readonly leadVersion: string;
  /** The word of each member that says one of cascade:EntryDisagreements, a result's (C6i) with a space between them, and the members that say none of no (C6h). */
  readonly says: ReadonlyMap<string, string>;
  readonly affirms: ReadonlySet<string>;
  /**
   * The members that say a medication is taken or to be taken, where its status is from one of them, or that an allergy or a
   * condition is active, where another says that it is over (C6h).
   */
  readonly inUse: ReadonlySet<string>;
  /**
   * Whether a list of what is taken now has the medication (cascade:listedAsTaken, C6h), or one of active allergies or
   * conditions the one whose records disagree on whether it is over (cascade:listedAsActive, C6h); null for any other entry.
   */
  readonly listedAsTaken: boolean | null;
  /**
   * The times at which that holds of a medication listed on some days alone (cascade:listedAsTakenDuring, C6h), as JSON, which a read
   * compares with the day it is; null for any other.
   */
  readonly listedWhile: string | null;
  /** When the use that a member reports with an end and no status may run (cascade:mayRunDuring, C6h). */
  readonly runs: ReadonlyMap<string, string>;
  /** Of an allergy that one member says is active and another that it is over, those that say each, also where a later day settles it (cascade:activeWhereOver, C6h). */
  readonly activeAndOver: Sides | null;
  /** The member a result's value, unit, range and status are from, where its lead says nothing of the value and this one states it (C6g). */
  readonly valueFrom: string | null;
  /** The member that decides whether a result has a value, and which (C6g); null where none states one. */
  readonly valueDecidedBy: string | null;
  /** Whether that member states the value the entry shows, and not that there is none. */
  readonly valueShown: boolean;
  /** The current version of the member the value is from, the lead's where the entry has no value; none where the lead states a value it says was not observed and another member says no such thing. */
  readonly valueVersion: string | null;
  /** What that version states of a result: its value and unit; and the interpretation codes of the members the entry shows the flags of (C6i), as a JSON list. */
  readonly result: {
    readonly value: string | null;
    readonly unit: string | null;
    readonly flag: string | null;
    /** The words its sources gave for a flag (cascade:showsFlagWords, C6i), as a JSON list. */
    readonly flagWords: string | null;
    /** Each component flagged other than normal of the members the entry shows the flags of (C6i), as a JSON list of `FlaggedPart`. */
    readonly components: string | null;
    /** Why it has no value, or a component of it has none (C6g), as a JSON list of `NoValueReason`. */
    readonly reasons: string | null;
  };
  /** Whether a person's answer to "are you taking this?" stands over any member (`TakingAnswers`). */
  readonly answered: boolean;
  /** Whether every member's current revision was written by an entry session a person took part in. */
  readonly entered: boolean;
  /** Whether the lead's current version states a text of more than spaces. */
  readonly hasText: boolean;
  /** Whether an allergy says none were known: no member is positive, and its lead's current version states the term and is not otherwise negative. */
  readonly noneKnown: boolean;
  /**
   * Whether no member is positive: each member's current version states a negative statement of the vocabulary's
   * cascade:NegativeStatements, or is a medication request that is a proposal only. A read that counts what the person has,
   * takes or was given counts none of these.
   */
  readonly negative: boolean;
  /** Whether the lead's current version says the medication is a supplement. */
  readonly supplement: boolean;
  /** Whether a member's current version says the vaccination's dose was subpotent. */
  readonly subpotent: boolean;
  /** What its codes (and a result's value) say it is (`entry-classes.ts`); none for any other. */
  readonly class:
    | "ecg"
    | "imaging"
    | "pathology"
    | "pathology-section"
    | "questionnaire"
    | "question"
    | "text"
    | null;
  /** Whether a report's own category says it is pathology's, so that the results it names are its sections. */
  readonly pathologyCategory: boolean;
  /** The test key of a lab result or an observation (`test-key.ts`), from its lead's current version; none for one with no key and any other kind. */
  readonly test: string | null;
  /** Whether a lab result or an observation is a laboratory's, of its members' answers; none for any other kind. */
  readonly laboratory: LaboratoryAnswer | undefined;
  /**
   * A lab result's row range (row-ranges.rq, C6c): the node of the one range the version its value is from states that is
   * normal for everyone, when it states exactly one, with its text and each bound's written value and unit; else none of
   * these, and, when the version states ranges, how many.
   */
  readonly range: {
    readonly node: string | null;
    readonly text: string | null;
    readonly count: number | null;
    readonly low: string | null;
    readonly lowUnit: string | null;
    readonly high: string | null;
    readonly highUnit: string | null;
  };
}

interface Member {
  readonly record: string;
  /** Its current revision. */
  readonly revision: string;
  readonly kind: string;
  readonly version: string;
  /** Whether its current revision was read from a document: one that was not, the person entered. */
  readonly documented: number;
  /** When the record's current revision is taken to have been said, and what that was read from. */
  readonly observed: string | null;
  readonly observedBasis: string | null;
  /** Whether its current revision was written by an entry session that a person author or enterer took part in. */
  readonly handEntered: number;
  readonly statusOnlyFromDocuments: number;
  /** Whether its current version states a negative statement (M26). */
  readonly negative: number;
  /** Whether its current version states a negative statement about its status. */
  readonly statusSaysNo: number;
  /** Whether its current version states a negative statement other than none known, so is not the statement that none are. */
  readonly negativeOtherwise: number;
  /** Whether the one negative statement its current version states is that it was cancelled. */
  readonly cancelledOnly: number;
  /** Whether its current version states a none-known code. */
  readonly noneKnownCode: number;
  /** Whether its current version is a medication request that is a proposal: a suggestion, not an order. */
  readonly proposal: number;
  /** What its row of `entry_member` says now. */
  readonly place: number;
  readonly differs: number;
  readonly over: number;
  readonly saidNo: number;
  readonly says: string | null;
  readonly affirms: number;
  readonly inUse: number;
  readonly runs: string | null;
}

/** What of a member its current version's statements say. */
type Stated =
  | "negative"
  | "statusSaysNo"
  | "negativeOtherwise"
  | "cancelledOnly"
  | "noneKnownCode"
  | "proposal";

/** The properties a result links the nodes that hold its quantity, ratio and range to. */
const NODES = [
  "resultQuantity",
  "resultRatioNumerator",
  "resultRatioDenominator",
  "resultValueRangeLow",
  "resultValueRangeHigh",
];

/** Which component of a result a row speaks of. */
export interface PartNamed {
  readonly name?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly {
    readonly system: string;
    readonly code: string;
  }[];
}

/** Why a result, or the component named, has no value, as its source said it: by codes, in words, or both. */
export interface NoValueReason {
  readonly component?: PartNamed;
  readonly reasons: readonly string[];
  readonly words: readonly string[];
}

/** What a row says of a component that its source flagged: which it is, its own value, and its flags but for N. */
export interface FlaggedPart extends PartNamed {
  readonly value?: string;
  readonly unit?: string;
  readonly flags: readonly string[];
}

/** Which component it is of whose node `said` is what it states. */
function partNamed(said: readonly Record<string, unknown>[]): PartNamed {
  const all = (term: string) =>
    said.filter((each) => each["predicate"] === `cascade:${term}`);
  const [name] = all("testName");
  const codes = all("testCode").map(objectOf);
  const others = all("testCodeInOtherSystem").map((each) => ({
    system: long(String(each["datatype"])),
    code: String(each["object"]),
  }));
  return {
    ...(name === undefined ? {} : { name: objectOf(name) }),
    ...(codes.length === 0 ? {} : { codes }),
    ...(others.length === 0 ? {} : { codesInOtherSystem: others }),
  };
}

/** The terms a result and a component of one state their value by, beside the nodes of `NODES`. */
const VALUE_TERMS = [
  "cascade:resultValueText",
  "cascade:resultUnitText",
  "cascade:resultInterpretationCode",
  "cascade:resultValueBoolean",
  "cascade:resultValueDateTime",
  "cascade:resultValueTimeOfDay",
];

/** The words a source gave for a flag. */
const FLAG_TEXT = "cascade:resultInterpretationText";

/** What two results, or two components, are compared by, and what a row reads of a flag (C6i). */
const COMPARED = [
  ...NODES.map((via) => `cascade:${via}`),
  "cascade:component",
  "cascade:testCode",
  "cascade:testCodeInOtherSystem",
  "cascade:resultValueKind",
  "cascade:resultValueText",
  "cascade:resultValueCode",
  "cascade:resultValueBoolean",
  "cascade:resultValueDateTime",
  "cascade:resultValueTimeOfDay",
  "cascade:resultValuePeriodStart",
  "cascade:resultValuePeriodEnd",
  "cascade:decimalValue",
  "cascade:quantityComparator",
  "cascade:ucumUnit",
  "cascade:unitText",
  "cascade:workflowStatus",
  "cascade:resultInterpretationCode",
];

/** Of those, what links a version or a component to a node that holds more of them. */
const LINKS = new Set([
  ...NODES.map((via) => `cascade:${via}`),
  "cascade:component",
]);

const FLAG_CODES =
  "https://ns.cascadeprotocol.org/codes/observationinterpretation/";
const NORMAL_FLAG = `${FLAG_CODES}N`;
/** The name HL7 gives each code that flag-words.rq names, in small letters. */
const FLAG_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    N: "normal",
    A: "abnormal",
    AA: "critical abnormal",
    H: "high",
    HH: "critical high",
    L: "low",
    LL: "critical low",
  }).map(([code, name]) => [FLAG_CODES + code, name]),
);
/** HL7's "Critical abnormal" and the codes under it (results-beside-the-one-shown.rq). */
const CRITICAL_FLAGS = ["AA", "HH", "LL"].map((code) => FLAG_CODES + code);
/** HL7's "Abnormal" and the codes under it: each that means other than normal (cascade:ResultFlagMeanings). */
export const ABNORMAL_FLAGS = [
  "A",
  "AA",
  "H",
  "H%3E",
  "HH",
  "HU",
  "L",
  "L%3C",
  "LL",
  "LU",
].map((code) => FLAG_CODES + code);

/**
 * The codes of a range's type that make it normal (row-ranges.rq): the vocabulary's FHIR referencerange-meaning normal, and
 * HL7 v3 ObservationInterpretation's N, which a C-CDA range's interpretationCode carries.
 */
const NORMAL_RANGE_CODES = [
  "https://ns.cascadeprotocol.org/codes/referencerange-meaning/normal",
  "https://ns.cascadeprotocol.org/codes/observationinterpretation/N",
];

/**
 * The negative statements about a record's status, the only ones a filter for a status keeps a negative entry by. A planned
 * act is one where its source states the status `planned` itself (FHIR's Encounter.status), not where its mood alone says so.
 */
const STATUS_PROPERTIES = `negative.property IN ('cascade:workflowStatus', 'cascade:verificationStatus', '${STATED_ABSENT}')
  OR (negative.property = 'cascade:planned' AND EXISTS (SELECT 1 FROM other own WHERE own.subject = said.subject
        AND own.predicate = 'cascade:workflowStatus' AND own.object = 'planned'))`;

/** The statuses by which a result with no value says more than that it does not have one (value-deciding-candidates.rq, C6g). */
const NO_VALUE_STATUSES = [
  "corrected",
  "amended",
  "cancelled",
  "entered-in-error",
];

/** What links a version or a component to the node saying why it holds no value for a property. */
const ABSENT = "cascade:valueAbsentForReason";

/** The reasons for having no value that say more than that it is not known or not given here, as their code systems define them (C6g). */
const NO_VALUE_REASONS = [
  "data-absent-reason/error",
  "data-absent-reason/not-a-number",
  "data-absent-reason/negative-infinity",
  "data-absent-reason/positive-infinity",
  "data-absent-reason/not-performed",
  "data-absent-reason/not-applicable",
  "nullflavor/NA",
  "nullflavor/NINF",
  "nullflavor/PINF",
  "nullflavor/TRC",
].map((code) => `https://ns.cascadeprotocol.org/codes/${code}`);

const REPORT = "cascade:DiagnosticReport";
/** What a panel names its records by, as a report its results. */
const HAS_RESULT = short("http://purl.obolibrary.org/obo/RO_0002351");
const NOTE = "cascade:ClinicalNoteOrDocument";
const MEDICATION = "cascade:PrescribedOrReportedMedication";
const VACCINATION = "cascade:Vaccination";
/** The kinds whose entry reads as completed where a member that says no no does (status-member-candidates.rq, C6). */
const GIVEN_OR_DONE = new Set([VACCINATION, "cascade:MedicalProcedure"]);
/** The kinds whose record stays in its entry when its status is the exact code `entered-in-error`. */
const PASSED_OVER = new Set([MEDICATION, "cascade:MedicationDispense"]);

/** Whether a statement's object is the boolean true. */
const isTrue = (said: string): boolean => said === "true" || said === "1";

/** The properties whose every statement an entry's class reads. */
const CLASSED = [
  "cascade:reportCode",
  "cascade:testCode",
  "cascade:noteOrDocumentTypeCode",
  "cascade:narrativeText",
  "cascade:supplement",
  "cascade:subpotent",
];

/** What a medication's current version says that its entry orders and compares its members by (C6e, C6f), and not alone lists. */
const DIRECTED = new Set([
  ASSERTED,
  "cascade:doNotPerform",
  "cascade:medicationUseStartDate",
  "cascade:medicationUseEndDate",
  "cascade:prescribedOrReported",
  "cascade:prescriptionWrittenDate",
  "cascade:priorPrescription",
  "cascade:structuredDosage",
]);

/** What a version says by the properties of `DIRECTED`. */
type Directed = ReadonlyMap<string, readonly Statement[]>;

/** The properties read with the code system each value is typed by: a result's local codes, a report's categories. */
const TYPED = ["cascade:testCodeInOtherSystem", "cascade:reportCategory"];

/** Every property an entry's row reads of its members' current versions themselves. */
const READ = `${LISTED}, ${inSql([...CLASSED, ...DIRECTED, ...TYPED, NONE_KNOWN_CODE, INTENT])}`;

/** Severities from the most severe: an allergy entry shows the most severe any positive member states. */
const SEVERITY = ["severe", "moderate", "mild"];

/**
 * What a member's current version states of severity: each ranked word it states on a reaction or for the allergy, and a
 * `null` for each severity stated as a code with no word beside it (a severity not ranked), by the member's record.
 */
type Severities = readonly (string | null)[];

/** `Severities` by record, from the rows of the severity query: a reaction's own word and code, and the allergy's, kept apart. */
function severitiesOf(
  rows: readonly Record<string, unknown>[],
): Map<string, Severities> {
  const found = new Map<
    string,
    Map<string, { words: string[]; coded: boolean }>
  >();
  for (const row of rows) {
    const record = String(row["record"]);
    const of = found.get(record) ?? new Map();
    found.set(record, of);
    // A reaction's statements are its node's; the allergy's own are one group of their own.
    const group = row["node"] === null ? "" : String(row["node"]);
    const stated = of.get(group) ?? { words: [], coded: false };
    of.set(group, stated);
    const word =
      row["predicate"] === "cascade:reactionSeverity" ||
      row["predicate"] === "cascade:severityStatedForAllergy";
    if (word) stated.words.push(String(row["object"]));
    else stated.coded = true;
  }
  return new Map(
    [...found].map(([record, groups]) => [
      record,
      [...groups.values()].flatMap(({ words, coded }) =>
        words.length > 0
          ? words.filter((word) => SEVERITY.includes(word))
          : coded
            ? [null]
            : [],
      ),
    ]),
  );
}

/** Criticalities from the highest: an entry shows the highest any member states. */
const CRITICALITY = ["high", "low", "unable-to-assess"];

/** Times at which a medication is listed, each once, as its row keeps them. */
const periodsOf = (periods: readonly string[]): string =>
  JSON.stringify([...new Set(periods)].sort());

/** Each column of the `entry` table, and what it holds of an entry's row. */
const COLUMNS: Readonly<
  Record<string, (row: EntryRow) => string | number | null>
> = {
  iri: (row) => row.iri,
  kind: (row) => row.kind,
  lead: (row) => row.lead,
  name: (row) => row.name,
  name_key: (row) => (row.name === null ? null : searchKey(row.name)),
  status: (row) => row.status,
  status_says_no: (row) => (row.statusSaysNo ? 1 : 0),
  listed_as_taken: (row) =>
    row.listedAsTaken === null ? null : row.listedAsTaken ? 1 : 0,
  listed_while: (row) => row.listedWhile,
  criticality: (row) => row.criticality,
  severity: (row) => row.severity,
  severity_not_ranked: (row) => (row.severityNotRanked ? 1 : 0),
  directions_differ: (row) => (row.differing.size > 0 ? 1 : 0),
  date: (row) => row.date,
  date_key: (row) => (row.date === null ? null : dateKey(row.date)),
  date_basis: (row) => row.dateBasis,
  date_from: (row) => row.dateFrom,
  status_from: (row) => row.statusFrom,
  abatement: (row) => row.abatement,
  value_from: (row) => row.valueFrom,
  value_not_observed: (row) => (row.valueVersion === null ? 1 : 0),
  result_value: (row) => row.result.value,
  result_unit: (row) => row.result.unit,
  result_flag: (row) => row.result.flag,
  result_flag_words: (row) => row.result.flagWords,
  result_components: (row) => row.result.components,
  result_reasons: (row) => row.result.reasons,
  range_node: (row) => row.range.node,
  range_text: (row) => row.range.text,
  range_low: (row) => row.range.low,
  range_low_unit: (row) => row.range.lowUnit,
  range_high: (row) => row.range.high,
  range_high_unit: (row) => row.range.highUnit,
  range_count: (row) => row.range.count,
  sources: (row) => row.sources,
  answered: (row) => (row.answered ? 1 : 0),
  entered: (row) => (row.entered ? 1 : 0),
  has_text: (row) => (row.hasText ? 1 : 0),
  none_known: (row) => (row.noneKnown ? 1 : 0),
  negative: (row) => (row.negative ? 1 : 0),
  supplement: (row) => (row.supplement ? 1 : 0),
  subpotent: (row) => (row.subpotent ? 1 : 0),
  class: (row) => row.class,
  pathology_category: (row) => (row.pathologyCategory ? 1 : 0),
  test: (row) => row.test,
  laboratory: (row) => row.laboratory?.answer ?? null,
  laboratory_table: (row) =>
    row.laboratory?.table === undefined ? null : short(row.laboratory.table),
};
const COLUMN_NAMES = Object.keys(COLUMNS);

/**
 * The `entry` table (sql/derived.sql), worked out again only for the entries a write touched: each entry's lead, and
 * its name, status, criticality and date from its members' current versions.
 */
export class EntryRows {
  readonly #put;
  readonly #held;
  readonly #members;
  readonly #negative;
  readonly #current;
  readonly #said;
  readonly #undated;
  readonly #saidAsOf;
  readonly #answered;
  readonly #questions;
  readonly #answers;
  readonly #anyAnswered;
  readonly #anyMedication;
  readonly #leftOut;
  readonly #runs;
  readonly #list;
  #uses: ListedUses | undefined;
  #reportDays: ReportDays | undefined;
  readonly #drop;
  readonly #place;
  readonly #keep;
  readonly #entriesOf;
  readonly #entriesSeenAgain;
  readonly #answerMates;
  readonly #codeMates;
  readonly #repeated;
  readonly #references;
  readonly #results;
  readonly #components;
  readonly #absences;
  readonly #valued;
  readonly #saysNone;
  readonly #inNodes;
  readonly #compared;
  readonly #certain;
  readonly #ranges;
  readonly #rowRanges;
  readonly #severities;
  readonly #laboratory: Laboratory;
  readonly #befores;
  readonly #placedFrom;
  readonly #stoppedUnder;
  readonly #ofNodes;

  constructor(readonly db: Database) {
    // The entries a pass works out, in a table of their own, so that each step reads all of them in one query. Each query
    // goes from that table out by the indexes (CROSS JOIN keeps the order), so that one entry costs one entry's reads.
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS entry_rows_at (entry TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#put = db.prepare(
      "INSERT OR IGNORE INTO temp.entry_rows_at (entry) SELECT value FROM json_each(?)",
    );
    this.#held = db.prepare(
      "SELECT entry.* FROM temp.entry_rows_at at CROSS JOIN entry ON entry.iri = at.entry",
    );
    this.#members = db.prepare(
      `SELECT member.entry, member.record, record.kind, current.version, current.revision,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
              current.observed, current.observed_basis AS observedBasis,
              EXISTS (SELECT 1 FROM revision_activity wrote
                        JOIN is_a session ON session.subject = wrote.activity AND session.class = 'cascade:HandEntrySession'
                        JOIN activity_association made ON made.activity = wrote.activity
                        JOIN association_role role ON role.association = made.association
                          AND role.role IN ('cascade:AuthorRole', 'cascade:EntererRole')
                        JOIN association who ON who.iri = made.association
                        JOIN is_a person ON person.subject = who.agent AND person.class = 'prov:Person'
                      WHERE wrote.revision = current.revision) AS handEntered,
              COALESCE(record_kind.status_only_from_documents, 0) AS statusOnlyFromDocuments,
              member.place, member.directions_differ AS differs, member.passed_over AS over, member.negative AS saidNo, member.says, member.affirms, member.in_use AS inUse, member.runs
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN record ON record.iri = member.record
       CROSS JOIN record_kind ON record_kind.class = record.kind
       CROSS JOIN current ON current.record = member.record`,
    );
    // The members whose current version states a negative statement, and what those it states are.
    this.#negative = db.prepare(
      `SELECT member.record, MAX(${STATUS_PROPERTIES}) AS statusSaysNo,
              MAX(negative.property <> '${NONE_KNOWN_CODE}') AS negativeOtherwise,
              MIN(negative.property = 'cascade:workflowStatus' AND negative.value = 'cancelled') AS cancelledOnly
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN record ON record.iri = member.record
       CROSS JOIN current ON current.record = member.record
       ${negativesStated("current.version", "record.kind")}
       GROUP BY member.record`,
    );
    this.#current = new CurrentRevisions(db);
    this.#said = db.prepare(
      `SELECT other.subject AS version, other.predicate, other.object, other.datatype
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other INDEXED BY other_subject ON other.subject = current.version AND +other.predicate IN (${READ})`,
    );
    this.#undated = db.prepare(
      resolvedUndatedIn(
        `temp.entry_rows_at at
         CROSS JOIN entry_member member ON member.entry = at.entry
         CROSS JOIN current ON current.record = member.record`,
        "current.version",
      ),
    );
    this.#saidAsOf = db.prepare(
      saidAsOfIn(
        `temp.entry_rows_at at
         CROSS JOIN entry_member member ON member.entry = at.entry
         CROSS JOIN record ON record.iri = member.record AND record.kind = '${ALLERGY}'
         CROSS JOIN current ON current.record = member.record`,
        "current.version",
      ),
    );
    // The entries a person's answer stands over any member of: the lookup `TakingAnswers.of` makes for one page, for all of them.
    this.#answered = db.prepare(
      `SELECT DISTINCT member.entry
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN judgment_member answered ON answered.member = member.record
       CROSS JOIN persons_judgment judgment ON judgment.iri = answered.judgment
         AND judgment.verdict IN (${TAKING_VERDICTS.map(() => "?").join(", ")})
       WHERE ${ANSWER_STANDS}`,
    );
    this.#questions = new TakingQuestions(db);
    this.#answers = new TakingAnswers(db);
    this.#repeated = new RepeatedUses(db);
    this.#anyAnswered = db.prepare(
      `SELECT 1 FROM entry INDEXED BY entry_kind_unanswered_date WHERE kind = '${MEDICATION}' AND 1 - answered = 0 LIMIT 1`,
    );
    this.#anyMedication = db.prepare(
      `SELECT 1 FROM json_each(?) named CROSS JOIN record ON record.iri = named.value AND record.kind = '${MEDICATION}' LIMIT 1`,
    );
    // The entries whose records say that the medication is taken, and that an answer took off the list of what is, and those listed
    // on some days alone, where it may have.
    this.#leftOut = db.prepare(
      `SELECT entry.iri AS entry FROM entry INDEXED BY entry_listed_while WHERE entry.listed_while IS NOT NULL
       UNION
       SELECT entry.iri AS entry FROM entry INDEXED BY entry_not_listed
       WHERE entry.listed_as_taken = 0
         AND (EXISTS (SELECT 1 FROM entry_member running INDEXED BY entry_member_runs
                      WHERE running.entry = entry.iri AND running.runs IS NOT NULL AND running.in_use = 1)
              OR (entry.status IN ('active', 'unknown') AND EXISTS (SELECT 1 FROM entry_member source
                         WHERE source.record = entry.status_from AND source.in_use = 1 AND source.affirms = 1)))`,
    );
    this.#runs = db.prepare(
      `SELECT running.entry, running.runs FROM json_each(?) wanted
       CROSS JOIN entry_member running INDEXED BY entry_member_runs
         ON running.entry = wanted.value AND running.runs IS NOT NULL AND running.in_use = 1`,
    );
    this.#list = db.prepare(
      `UPDATE entry SET listed_as_taken = ?, listed_while = ?
       WHERE iri = ? AND (listed_as_taken = 1 OR ? = 1) AND (listed_as_taken <> ? OR listed_while IS NOT ?)`,
    );
    this.#references = new ShortReferences(db);
    this.#laboratory = new Laboratory(db, new TableRows(db));
    // Which of the versions named state a value (value-member-candidates.rq, C6g): of a kind, in a component, or, of a panel,
    // in the records it names.
    this.#valued = db.prepare(
      `SELECT DISTINCT said.subject AS version
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
       WHERE said.predicate IN ('cascade:resultValueKind', '${HAS_RESULT}')
          OR (said.predicate = 'cascade:component'
              AND EXISTS (SELECT 1 FROM other part INDEXED BY other_subject
                          WHERE part.subject = said.object AND part.predicate = 'cascade:resultValueKind'))`,
    );
    // Which of them say more than that they do not have a value (value-deciding-candidates.rq, C6g): by a status, as not observed, or by the code of why it is absent.
    this.#saysNone = db.prepare(
      `SELECT DISTINCT said.subject AS version
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
       WHERE (said.predicate = 'cascade:workflowStatus' AND said.object IN ('${NO_VALUE_STATUSES.join("', '")}'))
          OR (said.predicate = '${STATED_ABSENT}' AND said.object IN ('true', '1'))
          OR (said.predicate = 'cascade:valueAbsentForReason'
              AND EXISTS (SELECT 1 FROM other absent INDEXED BY other_subject
                          WHERE absent.subject = said.object AND absent.predicate = 'cascade:absentValueProperty'
                            AND absent.object = 'cascade:resultValueKind')
              AND EXISTS (SELECT 1 FROM other reason INDEXED BY other_subject
                          WHERE reason.subject = said.object AND reason.predicate = 'cascade:absentReasonCode'
                            AND reason.object IN ('${NO_VALUE_REASONS.join("', '")}')))`,
    );
    // A result's own statements of the lead's current version, and the statements of the nodes it links its quantity,
    // ratio and range to, each by the version's and the nodes' names, as the lab results view reads them.
    this.#results = db.prepare(
      `SELECT said.subject AS version, said.predicate, said.object, said.datatype, said.lang
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND said.predicate IN (${inSql(VALUE_TERMS)}, 'cascade:value', 'cascade:unit', 'cascade:flag', 'cascade:component', '${FLAG_TEXT}',
                                '${ABSENT}')
       ORDER BY said.subject, said.predicate, said.object, said.datatype, said.lang`,
    );
    // What each component named says of which it is, of its value or why it has none, and of its flags.
    this.#components = db.prepare(
      `SELECT said.subject AS version, said.predicate, said.object, said.datatype, said.lang
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND said.predicate IN (${inSql(VALUE_TERMS)}, 'cascade:testName', 'cascade:testCode', 'cascade:testCodeInOtherSystem',
                                '${ABSENT}')
       ORDER BY said.subject, said.predicate, said.object, said.datatype, said.lang`,
    );
    // The reasons the nodes named give for there being no value, by a code or in words.
    this.#absences = db.prepare(
      `SELECT reason.subject AS node, reason.predicate, reason.object, reason.datatype
       FROM json_each(?) wanted
       CROSS JOIN other reason INDEXED BY other_subject ON reason.subject = wanted.value
         AND reason.predicate IN ('cascade:absentReasonCode', 'cascade:absentReasonText')
       WHERE EXISTS (SELECT 1 FROM other property INDEXED BY other_subject
                     WHERE property.subject = wanted.value AND property.predicate = 'cascade:absentValueProperty'
                       AND property.object = 'cascade:resultValueKind')
       ORDER BY reason.subject, reason.predicate, reason.object`,
    );
    this.#inNodes = db.prepare(
      `SELECT node.subject AS version, node.predicate AS via, value.predicate AS property, MIN(value.object) AS object
       FROM json_each(?) wanted
       CROSS JOIN other node INDEXED BY other_subject ON node.subject = wanted.value
         AND node.predicate IN (${NODES.map((via) => `'cascade:${via}'`).join(", ")})
       CROSS JOIN other value INDEXED BY other_subject ON value.subject = node.object
         AND value.predicate IN ('cascade:writtenValue', 'cascade:quantityComparator', 'cascade:unitText', 'cascade:ucumUnit')
       GROUP BY node.subject, node.predicate, value.predicate`,
    );
    // What two results are compared by (src/result-comparison.ts), of versions, their components and the nodes of either.
    this.#compared = db.prepare(
      `SELECT said.subject, said.predicate, said.object, said.datatype
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND said.predicate IN (${inSql(COMPARED)})`,
    );
    // Whether a counting Same of one business identifier and code within one organization (R18) joins two records.
    this.#certain = db.prepare(
      `SELECT 1 FROM judgment_member one
       CROSS JOIN counting_judgment judgment ON judgment.iri = one.judgment AND judgment.verdict = 'cascade:Same'
         AND judgment.justification = 'cascade:SameBusinessIdentifierAndTestCodeWithinOneOrganization'
       CROSS JOIN judgment_member other ON other.judgment = one.judgment AND other.member = ?
       WHERE one.member = ? LIMIT 1`,
    );
    // The reference ranges each version states (queries/derivations/row-ranges.rq, C6c): how many, how many are normal for
    // everyone (a normal type code or no type term at all, and no population and no age), and the one that is.
    this.#ranges = db.prepare(
      `SELECT found.version, COUNT(*) AS ranges, SUM(found.normal) AS normals,
              MIN(CASE WHEN found.normal = 1 THEN found.node END) AS only
       FROM (SELECT DISTINCT range.subject AS version, range.object AS node,
                    ((EXISTS (SELECT 1 FROM other type INDEXED BY other_subject
                              WHERE type.subject = range.object AND type.predicate = 'cascade:referenceRangeTypeCode'
                                AND type.datatype = '' AND type.object IN ('${NORMAL_RANGE_CODES.join("', '")}'))
                      OR NOT EXISTS (SELECT 1 FROM other type INDEXED BY other_subject
                                     WHERE type.subject = range.object
                                       AND type.predicate IN ('cascade:referenceRangeTypeCode', 'cascade:referenceRangeTypeCodeInOtherSystem', 'cascade:referenceRangeTypeText')))
                     AND NOT EXISTS (SELECT 1 FROM other population INDEXED BY other_subject
                                     WHERE population.subject = range.object
                                       AND population.predicate IN ('cascade:referenceRangeAppliesToCode', 'cascade:referenceRangeAppliesToCodeInOtherSystem', 'cascade:referenceRangeAppliesToText', 'cascade:referenceRangeAgeLow', 'cascade:referenceRangeAgeHigh'))) AS normal
             FROM json_each(?) wanted
             CROSS JOIN other range INDEXED BY other_subject ON range.subject = wanted.value
               AND range.predicate = 'cascade:referenceRange') found
       GROUP BY found.version`,
    );
    // The text and the bounds of the row ranges: each range's own text, and the first node of each bound (by its name) with
    // the first value of each of its properties.
    this.#rowRanges = db.prepare(
      `SELECT wanted.value AS node, '' AS via, said.predicate AS property, MIN(said.object) AS object
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND said.predicate = 'cascade:referenceRangeText'
       GROUP BY wanted.value, said.predicate
       UNION ALL
       SELECT picked.range, picked.via, value.predicate, MIN(value.object)
       FROM (SELECT wanted.value AS range, bound.predicate AS via, MIN(bound.object) AS node
             FROM json_each(?) wanted
             CROSS JOIN other bound INDEXED BY other_subject ON bound.subject = wanted.value
               AND bound.predicate IN ('cascade:referenceRangeLow', 'cascade:referenceRangeHigh')
             GROUP BY wanted.value, bound.predicate) picked
       CROSS JOIN other value INDEXED BY other_subject ON value.subject = picked.node
         AND value.predicate IN ('cascade:writtenValue', 'cascade:unitText', 'cascade:ucumUnit')
       GROUP BY picked.range, picked.via, value.predicate`,
    );
    // The severities an allergy's members' current versions state (queries/derivations/top-severities.rq): each reaction's
    // word and code, by the node, and the allergy's own, with no node.
    this.#severities = db.prepare(
      `SELECT current.record, node.object AS node, said.predicate, said.object
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN record ON record.iri = member.record AND record.kind = '${ALLERGY}'
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other node ON node.subject = current.version AND node.predicate = 'cascade:reaction'
       CROSS JOIN other said ON said.subject = node.object
         AND said.predicate IN ('cascade:reactionSeverity', 'cascade:reactionSeverityCode')
       UNION ALL
       SELECT current.record, NULL, said.predicate, said.object
       FROM temp.entry_rows_at at
       CROSS JOIN entry_member member ON member.entry = at.entry
       CROSS JOIN record ON record.iri = member.record AND record.kind = '${ALLERGY}'
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other said ON said.subject = current.version
         AND said.predicate IN ('cascade:severityStatedForAllergy', 'cascade:severityCodeStatedForAllergy')`,
    );
    this.#befores = new PersonsBefores(db, this.#current);
    // The other way along the chains, by whatever states the Befores name.
    this.#placedFrom = db.prepare(
      `WITH RECURSIVE reached (record) AS (
         SELECT value FROM json_each(?)
         UNION
         SELECT later.record FROM reached
         CROSS JOIN revision earlier ON earlier.record = reached.record
         CROSS JOIN persons_judgment judgment ON judgment.earlier_member = earlier.iri AND judgment.verdict = 'cascade:Before'
         CROSS JOIN judgment_member placed ON placed.judgment = judgment.iri
         CROSS JOIN revision later ON later.iri = placed.member AND later.record <> earlier.record)
       SELECT DISTINCT member.entry
       FROM reached
       CROSS JOIN entry_member member ON member.record = reached.record
       WHERE EXISTS (SELECT 1 FROM entry_member other WHERE other.entry = member.entry AND other.record <> member.record)`,
    );
    this.#ofNodes = db.prepare(
      `SELECT said.subject, said.predicate, said.object, said.datatype
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value`,
    );
    this.#drop = db.prepare("DELETE FROM entry WHERE iri = ?");
    this.#place = db.prepare(
      "UPDATE entry_member SET place = ?, directions_differ = ?, passed_over = ?, negative = ?, says = ?, affirms = ?, in_use = ?, runs = ? WHERE record = ?",
    );
    this.#keep = inserter(
      db,
      `INSERT OR REPLACE INTO entry (${COLUMN_NAMES.join(", ")}) VALUES`,
      COLUMN_NAMES.length,
    );
    this.#entriesOf = db.prepare(
      `SELECT DISTINCT member.entry FROM json_each(?) named
       CROSS JOIN entry_member member ON member.record = named.value`,
    );
    this.#entriesSeenAgain = db.prepare(
      `SELECT DISTINCT member.entry FROM json_each(?) named
       CROSS JOIN entry_member member ON member.record = named.value
       CROSS JOIN record ON record.iri = member.record
       WHERE record.kind = '${ALLERGY}' OR (${HAS_PLAN})
          OR EXISTS (SELECT 1 FROM entry_member mate WHERE mate.entry = member.entry AND mate.record <> member.record)`,
    );
    // From the organizations a Same names, in force or not, with each that one joins them to, to the medicines that a document one of them
    // keeps says were stopped or are on hold.
    this.#stoppedUnder = db.prepare(
      `WITH RECURSIVE one (organization) AS (
         SELECT value FROM json_each(?)
         WHERE EXISTS (SELECT 1 FROM judgment_member member
                       CROSS JOIN judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
                       WHERE member.member = value)
           AND (EXISTS (SELECT 1 FROM record WHERE iri = value AND kind = 'cascade:Organization')
             OR EXISTS (SELECT 1 FROM is_a WHERE subject = value AND class = 'cascade:Organization'))
         UNION
         SELECT other.member FROM one
         CROSS JOIN judgment_member member ON member.member = one.organization
         CROSS JOIN judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         CROSS JOIN judgment_member other ON other.judgment = judgment.iri)
       SELECT DISTINCT member.entry FROM one
       CROSS JOIN association ON association.agent = one.organization
       CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:CustodianRole'
       CROSS JOIN activity_association qualified ON qualified.association = association.iri
       CROSS JOIN document_activity made ON made.activity = qualified.activity
       CROSS JOIN revision_document came ON came.document = made.document
       CROSS JOIN revision ON revision.iri = came.revision
       CROSS JOIN medication ON medication.record = revision.record
         AND medication.lifecycle IN ('cascade:MedicationStopped', 'cascade:MedicationPaused')
       CROSS JOIN entry_member member ON member.record = revision.record
       WHERE EXISTS (SELECT 1 FROM entry_member mate WHERE mate.entry = member.entry AND mate.record <> member.record)`,
    );
    this.#answerMates = db.prepare(
      `SELECT DISTINCT mate.member AS record FROM json_each(?) named
       CROSS JOIN judgment_member answered ON answered.member = named.value
       CROSS JOIN judgment ON judgment.iri = answered.judgment
         AND judgment.verdict IN (${ANSWER_VERDICTS.map(() => "?").join(", ")})
       CROSS JOIN judgment_member mate ON mate.judgment = judgment.iri`,
    );
    // The medicines with an RxNorm code or an NDC that a record named has, or had.
    this.#codeMates = db.prepare(
      `SELECT DISTINCT said.record FROM json_each(?) named
       CROSS JOIN medication known ON known.record = named.value
       CROSS JOIN revision INDEXED BY revision_record ON revision.record = known.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = revision.version
         AND code.predicate IN ('cascade:rxNormCode', 'cascade:ndcCode')
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current said INDEXED BY current_version ON said.version = same.subject`,
    );
  }

  /**
   * The records that share an answer to "are you taking this?", or to whether an allergy is still there, with any of those named: an answer stands on the
   * entry of its first member, so a record that comes, goes or moves may change which entry it stands on. And where the
   * person answered anything, the medicines with a code of any of them, or of one whose state was only given again
   * (`seenAgain`): what a source says of one may end what an answer stands for of another (src/repeated-uses.ts).
   */
  answerMates(
    records: readonly string[],
    seenAgain: readonly string[] = [],
  ): string[] {
    const read = (rows: readonly DatabaseRow[]) =>
      rows.map((row) => String(row["record"]));
    const mates =
      records.length === 0
        ? []
        : read(
            this.#answerMates.all(JSON.stringify(records), ...ANSWER_VERDICTS),
          );
    if (mates.length === 0 && this.#anyAnswered.get() === undefined) return [];
    const all = JSON.stringify([...records, ...seenAgain, ...mates]);
    return [...mates, ...read(this.#codeMates.all(all))];
  }

  /** The entries the records named are in now. */
  entriesOf(records: readonly string[]): string[] {
    return this.#entriesOf
      .all(JSON.stringify(records))
      .map((row) => String(row["entry"]));
  }

  /**
   * Of the entries of records whose current revision is as it was and whose state a source gave again, those whose rows
   * that can change: an entry of several members, which are ranked by when each was last seen (C6), an allergy's,
   * whose end is held against that time, and that of an act with a plan under its number, which a later one flags (C6h). Nothing else a row shows turns on it.
   */
  entriesSeenAgain(records: readonly string[]): string[] {
    return this.#entriesSeenAgain
      .all(JSON.stringify(records))
      .map((row) => String(row["entry"]));
  }

  /**
   * The entries in which a stop may be another source's or one's own now: those of several members with a medicine stopped or on hold in a
   * document of an organization among the records named, which a person judged the same as another, or did once (M22, C6e).
   */
  stoppedUnder(records: readonly string[]): string[] {
    return this.#stoppedUnder
      .all(JSON.stringify(records))
      .map((row) => String(row["entry"]));
  }

  /**
   * The entries of several members that a chain of Befores leads to from a record named (C4, C6, C6e): what is said of
   * the record, or of a Before that names it, can change how they are ordered, though it is in none of them.
   */
  placedFrom(records: readonly string[]): string[] {
    if (records.length === 0 || !this.#hasBefores()) return [];
    return this.#placedFrom
      .all(JSON.stringify(records))
      .map((row) => String(row["entry"]));
  }

  /**
   * Works out again the rows of the entries named: one that has no member left has none. They are read together and
   * written together, and only what differs from what the store holds is written. `seenAgain` are records whose state was
   * only given again: when a source last said what a medication's record says can settle what an answer covers.
   */
  workOut(entries: Iterable<string>, seenAgain: readonly string[] = []): void {
    this.db.transaction(() => {
      const named = new Set(entries);
      if (named.size === 0) {
        if (seenAgain.length > 0) this.#settle(new Map(), new Map(), seenAgain);
        return;
      }
      this.#name(named);
      const held = new Map(
        this.#held.all().map((row) => [String(row["iri"]), row]),
      );
      const { rows, members } = this.#rowsOf();
      this.#name([]);
      const changed: unknown[][] = [];
      const unreferred: EntryRow[] = [];
      for (const [entry, row] of rows) {
        const was = held.get(entry);
        // An entry's reference is put and dropped with its row, and turns on its kind alone.
        if (was?.["kind"] !== row.kind) {
          if (was !== undefined) this.#references.dropEntry(entry);
          unreferred.push(row);
        }
        const places = new Map(
          row.order.map((record, place) => [record, place]),
        );
        for (const member of members.get(entry) ?? []) {
          const { record, place, differs, over } = member;
          const at = [
            places.get(record) ?? 0,
            row.differing.has(record) ? 1 : 0,
            row.passedOver.has(record) ? 1 : 0,
            member.negative,
            row.says.get(record) ?? null,
            row.affirms.has(record) ? 1 : 0,
            row.inUse.has(record) ? 1 : 0,
            row.runs.get(record) ?? null,
          ] as const;
          if (
            at[0] !== place ||
            at[1] !== differs ||
            at[2] !== over ||
            at[3] !== member.saidNo ||
            at[4] !== member.says ||
            at[5] !== member.affirms ||
            at[6] !== member.inUse ||
            at[7] !== member.runs
          )
            this.#place.run(...at, record);
        }
      }
      this.#settle(rows, held, seenAgain);
      for (const [entry, row] of rows) {
        const was = held.get(entry);
        const values = Object.values(COLUMNS).map((of) => of(row));
        if (COLUMN_NAMES.some((column, at) => was?.[column] !== values[at]))
          changed.push(values);
      }
      this.#keep(changed);
      this.#references.putEntries(unreferred);
      for (const entry of named)
        if (!rows.has(entry)) {
          this.#drop.run(entry);
          this.#references.dropEntry(entry);
        }
    });
  }

  #isOfMedication(records: readonly string[]): boolean {
    return (
      records.length > 0 &&
      this.#anyMedication.get(JSON.stringify(records)) !== undefined
    );
  }

  /**
   * Takes off the list of what is taken now each medication whose records leave that open and whose person's newest answer is
   * that they stopped taking it, and puts back each that such an answer covers no more (C6h): of the `rows` worked out, whose
   * members are written, and of other entries too, since one question may cover several. In a pod where nobody answered, before
   * (`held`) or now, it reads one row.
   */
  #settle(
    rows: Map<string, EntryRow>,
    held: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
    seenAgain: readonly string[],
  ): void {
    if (
      ![...rows.values()].some((row) => row.answered) &&
      ![...held.values()].some((row) => Number(row["answered"]) === 1) &&
      this.#anyAnswered.get() === undefined
    )
      return;
    if (
      ![...rows.values()].some((row) => row.kind === MEDICATION) &&
      ![...held.values()].some((row) => row["kind"] === MEDICATION) &&
      !this.#isOfMedication(seenAgain)
    )
      return;
    this.#settleRows(rows);
  }

  /** What the person's answers come to, worked out again: what a product ingredients table says changed which lists they are about. */
  settleAgain(): void {
    if (this.#anyAnswered.get() !== undefined) this.#settleRows(new Map());
  }

  #settleRows(rows: Map<string, EntryRow>): void {
    const left = this.#leftOut
      .all()
      .map((row) => String(row["entry"]))
      .filter((entry) => !rows.has(entry));
    const stopped = this.#questions.stoppedTaking([
      ...[...rows].flatMap(([entry, row]) =>
        row.listedAsTaken === true ? [entry] : [],
      ),
      ...left,
    ]);
    const entries = new Set([...left, ...stopped.keys()]);
    if (entries.size === 0) return;
    const runs = new Map<string, string[]>();
    for (const row of this.#runs.all(JSON.stringify([...entries]))) {
      const entry = String(row["entry"]);
      runs.set(entry, [...(runs.get(entry) ?? []), String(row["runs"])]);
    }
    const wasLeft = new Set(left);
    for (const entry of entries) {
      const own = runs.get(entry);
      const again = stopped.get(entry);
      const during = again === undefined ? own : inBoth(own ?? [ALWAYS], again);
      const isListed = during === undefined || during.length > 0;
      const listedWhile =
        during === undefined || !isListed ? null : periodsOf(during);
      const row = rows.get(entry);
      if (row === undefined) {
        const listed = isListed ? 1 : 0;
        this.#list.run(
          ...[listed, listedWhile, entry],
          ...[wasLeft.has(entry) ? 1 : 0, listed, listedWhile],
        );
      } else if (row.listedAsTaken === true)
        rows.set(entry, { ...row, listedAsTaken: isListed, listedWhile });
    }
  }

  /** Works out every entry's row again. */
  workOutAll(): void {
    // The delete and the refill in one transaction: a refill that throws leaves the rows as they were.
    this.db.transaction(() => {
      this.db.exec("DELETE FROM entry");
      this.db.exec("DELETE FROM short_reference WHERE what = 'entry'");
      this.workOut(
        this.db
          .prepare("SELECT DISTINCT entry FROM entry_member")
          .all()
          .map((row) => String(row["entry"])),
      );
    });
  }

  /** The entry's row, or undefined when no member of it has a current version. */
  row(entry: string): EntryRow | undefined {
    this.#name([entry]);
    const { rows } = this.#rowsOf();
    this.#name([]);
    return rows.get(entry);
  }

  /** Puts the entries named, and only those, in the table each step of a pass reads. */
  #name(entries: Iterable<string>): void {
    this.db.exec("DELETE FROM temp.entry_rows_at");
    this.#put.run(JSON.stringify([...entries]));
  }

  /** The rows of the entries named (`#name`), and their members, read in one query a step for all of them. */
  #rowsOf(): {
    rows: Map<string, EntryRow>;
    members: ReadonlyMap<string, readonly Member[]>;
  } {
    const said = new Map<string, Map<string, string>>();
    const saidOf = (version: string): Map<string, string> => {
      let of = said.get(version);
      if (of === undefined) said.set(version, (of = new Map()));
      return of;
    };
    // Every code and text a version states, which the classes read all of: the first of a property is no rule for them.
    const stated = new Map<string, Map<string, string[]>>();
    const typed = new Map<string, { code: string; datatype: string }[]>();
    const directed = new Map<string, Map<string, Statement[]>>();
    const proposals = new Set<string>();
    for (const row of this.#said.all()) {
      const version = String(row["version"]);
      const of = saidOf(version);
      const predicate = String(row["predicate"]);
      if (!of.has(predicate)) of.set(predicate, String(row["object"]));
      if (predicate === INTENT && row["object"] === PROPOSAL)
        proposals.add(version);
      if (CLASSED.includes(predicate)) {
        let all = stated.get(version);
        if (all === undefined) stated.set(version, (all = new Map()));
        all.set(predicate, [
          ...(all.get(predicate) ?? []),
          String(row["object"]),
        ]);
      }
      if (DIRECTED.has(predicate)) {
        let all = directed.get(version);
        if (all === undefined) directed.set(version, (all = new Map()));
        const same = all.get(predicate) ?? [];
        all.set(predicate, same);
        same.push(statementOf(row));
      }
      if (TYPED.includes(predicate))
        typed.set(version, [
          ...(typed.get(version) ?? []),
          { code: String(row["object"]), datatype: String(row["datatype"]) },
        ]);
    }
    const negatives = new Map(
      this.#negative.all().map((row) => [String(row["record"]), row]),
    );
    const members = group(
      (
        this.#members.all() as unknown as (Omit<Member, Stated> & {
          entry: string;
        })[]
      ).map((member) => {
        const negative = negatives.get(member.record);
        return {
          ...member,
          negative: negative === undefined ? 0 : 1,
          statusSaysNo: Number(negative?.["statusSaysNo"] ?? 0),
          negativeOtherwise: Number(negative?.["negativeOtherwise"] ?? 0),
          cancelledOnly: Number(negative?.["cancelledOnly"] ?? 0),
          noneKnownCode: said.get(member.version)?.has(NONE_KNOWN_CODE) ? 1 : 0,
          proposal: proposals.has(member.version) ? 1 : 0,
        };
      }),
    );
    for (const row of this.#undated.all())
      saidOf(String(row["version"])).set(RESOLVED_UNDATED, "true");
    for (const row of this.#saidAsOf.all())
      if (row["at"] != null)
        saidOf(String(row["version"])).set(SAID_AS_OF, String(row["at"]));
    const severities = severitiesOf(this.#severities.all());
    const answered = new Set(
      this.#answered.all(...TAKING_VERDICTS).map((row) => String(row["entry"])),
    );
    const rows = new Map<string, EntryRow>();
    // An entry of one member has nothing to rank.
    const sightings = this.#current.sightings(
      [...members.values()].flatMap((of) =>
        of.length < 2 ? [] : of.map(({ record }) => record),
      ),
    );
    const firstRanked = rankedOver(sightings);
    const namingPlans = this.#current.namingPlans(
      [...members.values()].flatMap((of) => of.map(({ record }) => record)),
    );
    const placed = this.#befores.around(
      [...members.values()].flatMap((of) => (of.length < 2 ? [] : of)),
    );
    const joinedResults = [...members.values()].flatMap((of) =>
      of.length > 1 && isResult(of[0]?.kind)
        ? of.map(({ version }) => version)
        : [],
    );
    const among = (statement: ReturnType<Database["prepare"]>) =>
      new Set(
        joinedResults.length === 0
          ? []
          : statement
              .all(JSON.stringify(joinedResults))
              .map((row) => String(row["version"])),
      );
    const valued = among(this.#valued);
    const saysNone = among(this.#saysNone);
    const written = new Map<string, readonly Member[]>();
    const compared = new Map<string, readonly Member[]>();
    const read = (member: Member) =>
      valuesOf(member.kind, said.get(member.version) ?? new Map());
    const medicinesOf = this.#medicines(members, read, said, directed);
    for (const [entry, of] of members) {
      written.set(entry, of);
      const medicines = of.length > 1 && of[0]?.kind === MEDICATION;
      const before = placedBefore(placed, of);
      const row = rowOf(
        entry,
        of,
        {
          before,
          aside: medicines
            ? together(
                this.#putAside(of, read, directed, placed),
                putAsideByInUse(
                  medicinesOf.get(entry) ?? [],
                  (record, other) => before.get(record)?.has(other) === true,
                ),
              )
            : of.length > 1 && of[0]?.kind === CONDITION
              ? putAsideByTheOtherSide(of, before, read)
              : NONE_ASIDE,
        },
        medicinesOf.get(entry) ?? [],
        read,
        severities,
        sightings,
        firstRanked,
        valued,
        saysNone,
        (records) =>
          (this.#uses ??= new ListedUses(this.db)).sourcesOf(records),
        (entered, others) => this.#current.heldWhenEntered(entered, others),
        medicines && answered.has(entry) ? this.#knownOf(of) : undefined,
      );
      rows.set(entry, {
        ...row,
        says: new Map([
          ...row.says,
          ...of.flatMap(({ record }) =>
            namingPlans.has(record)
              ? [[record, "same-number-plan"] as const]
              : [],
          ),
        ]),
        answered: answered.has(entry),
        entered: of.every((member) => member.handEntered === 1),
      });
      if (medicines)
        compared.set(
          entry,
          of.filter((member) => {
            const status = read(member)?.status;
            return (
              (status === "active" ||
                (status === "unknown" &&
                  member.record === rows.get(entry)?.lead)) &&
              isToBeTaken(member, directed.get(member.version))
            );
          }),
        );
    }
    for (const [entry, differing] of this.#differing(compared, directed)) {
      const row = rows.get(entry);
      if (row !== undefined) rows.set(entry, { ...row, differing });
    }
    // The newest answer that an allergy is no longer there takes it off the list (C6h). While that is the newest, no later day settles what the records
    // say, and where it does not answer them the allergy is listed and asked about (active-allergies-beside-one-over.rq).
    for (const [entry, all] of this.#answers.presenceShownTo(
      [...rows].flatMap(([entry, { activeAndOver }]) =>
        activeAndOver === null ? [] : [entry],
      ),
      (each) => (written.get(each) ?? []).map(({ record }) => record),
    )) {
      // Of those said on days no one knows, which come last, none is the newest.
      const isOver = ({ verdict }: ShownAnswer) =>
        verdict === "cascade:NoLongerPresent";
      const newest = all[0]?.said === "" ? all.find(isOver) : all[0];
      const row = rows.get(entry) as EntryRow;
      const sides = row.activeAndOver;
      if (newest === undefined || !isOver(newest) || sides === null) continue;
      rows.set(entry, {
        ...row,
        says: new Map([
          ...row.says,
          ...[...sides.over].map((record) => [record, "still-active"] as const),
        ]),
        inUse: sides.active,
        listedAsTaken: !answersBoth(newest, sides),
      });
    }
    const answers = this.#laboratory.of(
      [...rows].filter(([, row]) => isResult(row.kind)).map(([entry]) => entry),
    );
    for (const [entry, row] of rows)
      if (isResult(row.kind))
        rows.set(entry, {
          ...row,
          laboratory: answerOf([...(answers.get(entry)?.values() ?? [])]),
          test: testKey(
            stated.get(row.leadVersion)?.get("cascade:testCode") ?? [],
            typed.get(row.leadVersion) ?? [],
            said.get(row.leadVersion)?.get("cascade:testName") ?? null,
          ),
        });
    return {
      rows: this.#withClasses(
        this.#withResults(rows, written),
        written,
        stated,
        typed,
      ),
      members,
    };
  }

  /** What a person who answered knew of the members of an entry, worked out when it is first asked for. */
  #knownOf(members: readonly Member[]): KnownWhenStopped {
    let known: KnownWhenStopped | undefined;
    return (record) =>
      (known ??= this.#repeated.knownWhenStopped(
        members.map((each) => each.record),
      ))(record);
  }

  /** The members of each medication entry, with what C6e and C6h read of them. */
  #medicines(
    entries: ReadonlyMap<string, readonly Member[]>,
    read: (member: Member) => Values | undefined,
    said: ReadonlyMap<string, ReadonlyMap<string, string>>,
    directed: ReadonlyMap<string, Directed>,
  ): Map<string, readonly Medicine[]> {
    const found = new Map<string, readonly Medicine[]>();
    const courses: [Medicine, readonly string[]][] = [];
    for (const [entry, members] of entries) {
      if (members[0]?.kind !== MEDICATION) continue;
      found.set(
        entry,
        members.map((member): Medicine => {
          const values = read(member);
          const stated = directed.get(member.version);
          const first = (property: string) => stated?.get(property)?.[0];
          const dated = (property: string) => {
            const date = first(property);
            return date && { date: date.object, datatype: date.datatype };
          };
          const reported = first("cascade:prescribedOrReported")?.object;
          const written = dated("cascade:prescriptionWrittenDate");
          const start = dated("cascade:medicationUseStartDate");
          const stop = dated("cascade:medicationUseEndDate");
          const prior = first("cascade:priorPrescription")?.object;
          const medicine = {
            record: member.record,
            documented: member.documented === 1,
            class: values?.status ?? null,
            resource: resourceOf(
              said.get(member.version)?.get(INTENT),
              reported,
            ),
            prescribed: reported === "prescribed",
            negative: member.negative === 1 || member.noneKnownCode === 1,
            ...(written === undefined ? {} : { written }),
            ...(start === undefined ? {} : { start }),
            ...(stop === undefined ? {} : { stop }),
            ...givenWhen(
              dated(ASSERTED),
              member.observed,
              member.observedBasis,
            ),
            ...(prior === undefined ? {} : { prior }),
            completed: values?.stated?.toLowerCase() === "completed",
          };
          const whole = {
            ...medicine,
            noStopDate: givesNoStop(medicine, values?.stated ?? null),
            runs: runsDuring(medicine, values?.stated ?? null),
          };
          const dosages = stated?.get("cascade:structuredDosage") ?? [];
          if (
            dosages.length > 0 &&
            (whole.noStopDate ||
              (whole.stop === undefined &&
                whole.resource === "request" &&
                isHalted(whole)))
          )
            courses.push([whole, dosages.map(({ object }) => object)]);
          return whole;
        }),
      );
    }
    if (courses.length === 0) return this.#withDays(found, entries);
    // A source that says how long each part of the course is has not left its stop out, and a prescription halted may have
    // run to the end it was planned to have.
    const limited = new Set<string>();
    const ends = new Map<string, DatedAs>();
    for (const row of this.#ofNodes.all(
      JSON.stringify(courses.flatMap(([, nodes]) => nodes)),
    )) {
      const { predicate, object, datatype } = statementOf(row);
      const node = String(row["subject"]);
      if (COURSE_LENGTH.has(predicate)) limited.add(node);
      if (predicate === PLANNED_END) ends.set(node, { date: object, datatype });
    }
    const courseOf = new Map(
      courses.flatMap(([medicine, nodes]): [Medicine, Medicine][] => {
        if (medicine.noStopDate)
          return nodes.every((node) => limited.has(node))
            ? [[medicine, { ...medicine, noStopDate: false }]]
            : [];
        const planned = nodes.flatMap((node) => ends.get(node) ?? []);
        return planned.length === 0
          ? []
          : [[medicine, { ...medicine, planned }]];
      }),
    );
    if (courseOf.size > 0)
      for (const [entry, medicines] of found)
        found.set(
          entry,
          medicines.map((each) => courseOf.get(each) ?? each),
        );
    return this.#withDays(found, entries);
  }

  /**
   * The same, with the days on which reports were said, where one in use is beside one that says it ended or is not taken, and whose
   * lists they are on, where one says that it was stopped.
   */
  #withDays(
    found: Map<string, readonly Medicine[]>,
    entries: ReadonlyMap<string, readonly Member[]>,
  ): Map<string, readonly Medicine[]> {
    const versions = new Map<string, string>();
    const dated: [string, readonly Medicine[]][] = [];
    for (const [entry, medicines] of found) {
      const isReport = ({ resource }: Medicine) => resource !== "request";
      if (
        !medicines.some(
          (each) =>
            isReport(each) && (isInUse(each) || each.runs !== undefined),
        ) ||
        !medicines.some((each) => isHalted(each) || each.class === "not-taken")
      )
        continue;
      dated.push([entry, medicines]);
      const reports = new Set(
        medicines.filter(isReport).map(({ record }) => record),
      );
      for (const { record, version } of entries.get(entry) ?? [])
        if (reports.has(record)) versions.set(record, version);
    }
    if (dated.length === 0) return found;
    const days = (this.#reportDays ??= new ReportDays(this.db)).of(
      this.#current,
      versions,
    );
    const disputed = dated.flatMap(([, medicines]) =>
      medicines.some((each) => saysUseHalted(each) && !each.completed)
        ? medicines.flatMap(({ record }) =>
            versions.has(record) ? [record] : [],
          )
        : [],
    );
    const sources =
      disputed.length === 0
        ? new Map<string, string>()
        : (this.#uses ??= new ListedUses(this.db)).whoseLists(disputed);
    for (const [entry, medicines] of dated)
      found.set(
        entry,
        medicines.map((each) => ({
          ...each,
          ...days.get(each.record),
          source: sources.get(each.record),
        })),
      );
    return found;
  }

  /** The prescriptions of an entry that another of its active ones puts aside, and by which (C6e). */
  #putAside(
    members: readonly Member[],
    read: (member: Member) => Values | undefined,
    directed: ReadonlyMap<string, Directed>,
    placed: PlacedStates,
  ): Aside {
    const prescriptions = members.flatMap((member): Prescription[] => {
      const said = directed.get(member.version);
      const first = (property: string) => said?.get(property)?.[0];
      if (first("cascade:prescribedOrReported")?.object !== "prescribed")
        return [];
      const written = first("cascade:prescriptionWrittenDate");
      const prior = first("cascade:priorPrescription");
      return [
        {
          record: member.record,
          documented: member.documented === 1,
          active: read(member)?.status === "active",
          ...(written === undefined
            ? {}
            : {
                written: { date: written.object, datatype: written.datatype },
              }),
          ...(prior === undefined ? {} : { prior: prior.object }),
        },
      ];
    });
    return putAside(
      prescriptions,
      (record) => placed.earlier.get(record) ?? [],
    );
  }

  #hasBefores(): boolean {
    return this.#befores.any();
  }

  /**
   * The members of each entry whose directions differ from another's (C6f), of those compared; an entry with none is not
   * there. Their dosages are read in two queries for all the entries.
   */
  #differing(
    entries: ReadonlyMap<string, readonly Member[]>,
    directed: ReadonlyMap<string, Directed>,
  ): Map<string, ReadonlySet<string>> {
    const dosagesOf = ({ version }: Member): readonly string[] =>
      (directed.get(version)?.get("cascade:structuredDosage") ?? []).map(
        ({ object }) => object,
      );
    const several = [...entries]
      .map(
        ([entry, members]) =>
          [
            entry,
            members.filter((member) => dosagesOf(member).length > 0),
          ] as const,
      )
      .filter(([, members]) => members.length > 1);
    const found = new Map<string, ReadonlySet<string>>();
    if (several.length === 0) return found;
    const read = (nodes: readonly string[]) => {
      const statements = new Map<string, Statement[]>();
      for (const row of this.#ofNodes.all(JSON.stringify(nodes))) {
        const subject = String(row["subject"]);
        const of = statements.get(subject);
        if (of === undefined) statements.set(subject, [statementOf(row)]);
        else of.push(statementOf(row));
      }
      return statements;
    };
    const dosages = read(
      several.flatMap(([, members]) => members.flatMap(dosagesOf)),
    );
    const quantities = read(
      [...dosages.values()].flatMap((statements) =>
        statements
          .filter(({ predicate }) => QUANTITIES.includes(predicate))
          .map(({ object }) => object),
      ),
    );
    for (const [entry, members] of several) {
      const directions = new Map<string, Directions>();
      for (const member of members) {
        const of = directionsOf(
          dosagesOf(member).map((node) => dosages.get(node) ?? []),
          (node) => quantities.get(node) ?? [],
        );
        if (of !== undefined) directions.set(member.record, of);
      }
      const differing = thoseThatDiffer(directions);
      if (differing.size > 0) found.set(entry, differing);
    }
    return found;
  }

  /**
   * The rows with what they are: whether the lead states a text, whether an allergy says none were known, and a report's or
   * a result's class, from every code the entry's records state, in no order, and the value the row has by then.
   */
  #withClasses(
    rows: Map<string, EntryRow>,
    members: ReadonlyMap<string, readonly Member[]>,
    stated: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>,
    typed: ReadonlyMap<
      string,
      readonly { readonly code: string; readonly datatype: string }[]
    >,
  ): Map<string, EntryRow> {
    const some = (version: string, predicate: string): readonly string[] =>
      stated.get(version)?.get(predicate) ?? [];
    return new Map(
      [...rows].map(([entry, row]) => {
        const codes = (predicate: string): string[] =>
          (members.get(entry) ?? []).flatMap((member) => [
            ...some(member.version, predicate),
          ]);
        const byCategory =
          row.kind === REPORT &&
          pathologyCategory(
            (members.get(entry) ?? []).flatMap((member) => [
              ...(typed.get(member.version) ?? []),
            ]),
          );
        // A record of an allergy beside it makes the entry that allergy, whichever leads. Read from the code as well as from
        // the statements that say no, which a store opened with no terms has yet to learn.
        const noneKnown =
          row.kind === ALLERGY &&
          (members.get(entry) ?? []).every(
            (member) => member.noneKnownCode === 1 || member.negative === 1,
          ) &&
          (members.get(entry) ?? []).some(
            (member) =>
              member.record === row.lead &&
              member.noneKnownCode === 1 &&
              member.negativeOtherwise === 0,
          );
        return [
          entry,
          {
            ...row,
            hasText: some(row.leadVersion, "cascade:narrativeText").some(
              (text) => text.trim() !== "",
            ),
            noneKnown,
            negative: row.negative || noneKnown,
            supplement:
              row.kind === MEDICATION &&
              some(row.leadVersion, "cascade:supplement").some(isTrue),
            subpotent:
              row.kind === VACCINATION &&
              (members.get(entry) ?? []).some((member) =>
                some(member.version, "cascade:subpotent").some(isTrue),
              ),
            pathologyCategory: byCategory,
            class:
              row.kind === REPORT
                ? reportClass(codes("cascade:reportCode"), byCategory)
                : row.kind === NOTE
                  ? noteClass(codes("cascade:noteOrDocumentTypeCode"))
                  : isResult(row.kind)
                    ? labClass(codes("cascade:testCode"), row.result.value)
                    : null,
          },
        ] as const;
      }),
    );
  }

  /**
   * The rows with what the version each value is from states of a result, the interpretation codes of the members that state
   * that value or none, and what the others say beside it (C6i), from a few queries for all the rows.
   */
  #withResults(
    rows: Map<string, EntryRow>,
    members: ReadonlyMap<string, readonly Member[]>,
  ): Map<string, EntryRow> {
    if (rows.size === 0) return rows;
    const asked = JSON.stringify([
      ...new Set(
        [...rows.values()].flatMap(({ valueVersion }) => valueVersion ?? []),
      ),
    ]);
    // A flag only another record gives is shown too (#1420): every member's current version is read for one, not the lead's alone.
    const versions = JSON.stringify([
      ...new Set([
        ...[...rows.values()].map(({ leadVersion }) => leadVersion),
        ...[...members.values()].flatMap((of) =>
          of.map(({ version }) => version),
        ),
      ]),
    ]);
    const direct = new Map<string, Record<string, unknown>[]>();
    for (const row of this.#results.all(versions)) {
      const version = String(row["version"]);
      direct.set(version, [...(direct.get(version) ?? []), row]);
    }
    const nodes = new Map<string, Map<string, unknown>>();
    const readNodes = (of: string): void => {
      for (const row of this.#inNodes.all(of)) {
        const version = String(row["version"]);
        const held = nodes.get(version) ?? new Map<string, unknown>();
        held.set(
          `${String(row["via"])} ${String(row["property"])}`,
          row["object"],
        );
        nodes.set(version, held);
      }
    };
    readNodes(asked);
    // The components of each version that are flagged other than normal, which few results have.
    const partsOf = (version: string): string[] =>
      (direct.get(version) ?? []).flatMap((each) =>
        each["predicate"] === "cascade:component"
          ? [String(each["object"])]
          : [],
      );
    const parts = [...new Set([...direct.keys()].flatMap(partsOf))];
    const saidOfParts = new Map<string, Record<string, unknown>[]>();
    if (parts.length > 0)
      for (const row of this.#components.all(JSON.stringify(parts))) {
        const part = String(row["version"]);
        saidOfParts.set(part, [...(saidOfParts.get(part) ?? []), row]);
      }
    const flagged = new Map(
      [...saidOfParts].filter(([, said]) =>
        said.some(
          (each) =>
            each["predicate"] === "cascade:resultInterpretationCode" &&
            objectOf(each) !== NORMAL_FLAG,
        ),
      ),
    );
    if (flagged.size > 0) readNodes(JSON.stringify([...flagged.keys()]));
    const reasonsOf = this.#reasonsOf(rows, members, direct, saidOfParts);
    // A reference range is a lab result's or an observation's: no other kind is read for one.
    const labs = JSON.stringify([
      ...new Set(
        [...rows.values()]
          .filter(({ kind }) => isResult(kind))
          .flatMap(({ valueVersion }) => valueVersion ?? []),
      ),
    ]);
    const counts = new Map<
      string,
      { ranges: number; normals: number; only: string | null }
    >();
    for (const row of labs === "[]" ? [] : this.#ranges.all(labs))
      counts.set(String(row["version"]), {
        ranges: Number(row["ranges"]),
        normals: Number(row["normals"]),
        only: row["only"] == null ? null : String(row["only"]),
      });
    const rowNodes = [...counts.values()].flatMap(({ normals, only }) =>
      normals === 1 && only !== null ? [only] : [],
    );
    const stated = new Map<string, Map<string, unknown>>();
    if (rowNodes.length > 0) {
      const asked = JSON.stringify(rowNodes);
      for (const row of this.#rowRanges.all(asked, asked)) {
        const node = String(row["node"]);
        const of = stated.get(node) ?? new Map<string, unknown>();
        of.set(
          `${String(row["via"])} ${String(row["property"])}`,
          row["object"],
        );
        stated.set(node, of);
      }
    }
    const compared = this.#toCompare(rows, members);
    const rangeOf = (row: EntryRow): EntryRow["range"] => {
      const counted = counts.get(row.valueVersion ?? "");
      if (counted === undefined) return row.range;
      if (counted.normals !== 1 || counted.only === null)
        return { ...row.range, count: counted.ranges };
      const own = stated.get(counted.only);
      const at = (via: string, property: string) => {
        const found = own?.get(`${via} cascade:${property}`);
        return found == null ? null : String(found);
      };
      return {
        node: counted.only,
        count: null,
        text: at("", "referenceRangeText"),
        low: at("cascade:referenceRangeLow", "writtenValue"),
        lowUnit:
          at("cascade:referenceRangeLow", "unitText") ??
          at("cascade:referenceRangeLow", "ucumUnit"),
        high: at("cascade:referenceRangeHigh", "writtenValue"),
        highUnit:
          at("cascade:referenceRangeHigh", "unitText") ??
          at("cascade:referenceRangeHigh", "ucumUnit"),
      };
    };
    /** The interpretation codes a version states (`cascade:resultInterpretationCode`, else `cascade:flag`). */
    const codesOf = (version: string): string[] => {
      const terms = (term: string): string[] =>
        (direct.get(version) ?? [])
          .filter(
            (each) =>
              each["predicate"] === `cascade:${term}` &&
              !String(each["object"]).startsWith("_:"),
          )
          .map((each) => objectOf(each));
      const own = terms("resultInterpretationCode");
      return own.length === 0 ? terms("flag") : own;
    };
    /** The words a version gives for a flag that say more than its codes (flag-words.rq). */
    const wordsOf = (version: string): string[] => {
      const said = direct.get(version) ?? [];
      const given = said.flatMap((each) =>
        each["predicate"] === FLAG_TEXT ? [String(each["object"])] : [],
      );
      if (given.length === 0) return given;
      const repeated = new Set([
        "",
        ...said.flatMap((each) => {
          const name =
            each["predicate"] === "cascade:resultInterpretationCode"
              ? FLAG_NAMES.get(objectOf(each))
              : undefined;
          return name === undefined
            ? []
            : [name, objectOf(each).slice(FLAG_CODES.length).toLowerCase()];
        }),
      ]);
      return given.filter((words) => !repeated.has(plain(words)));
    };
    /** The value and unit a version or a component states. */
    const valueOf = (
      said: readonly Record<string, unknown>[],
      inside: ReadonlyMap<string, unknown> | undefined,
    ) => {
      const first = (property: string) =>
        said.find((each) => each["predicate"] === `cascade:${property}`)?.[
          "object"
        ];
      const within = (via: string, property: string) =>
        inside?.get(`cascade:${via} cascade:${property}`);
      return resultValue({
        text: first("resultValueText"),
        textUnit: first("resultUnitText"),
        written: within("resultQuantity", "writtenValue"),
        comparator: within("resultQuantity", "quantityComparator"),
        unitText: within("resultQuantity", "unitText"),
        ucumUnit: within("resultQuantity", "ucumUnit"),
        numerator: within("resultRatioNumerator", "writtenValue"),
        denominator: within("resultRatioDenominator", "writtenValue"),
        low: within("resultValueRangeLow", "writtenValue"),
        high: within("resultValueRangeHigh", "writtenValue"),
        boolean: first("resultValueBoolean"),
        dateTime: first("resultValueDateTime"),
        timeOfDay: first("resultValueTimeOfDay"),
      });
    };
    /** What the row says of a flagged component. */
    const flaggedPart = (part: string): FlaggedPart => {
      const said = flagged.get(part) ?? [];
      const { value, unit } = valueOf(said, nodes.get(part));
      return {
        ...partNamed(said),
        ...(value == null ? {} : { value: String(value) }),
        ...(unit == null ? {} : { unit: String(unit) }),
        flags: said
          .filter(
            (each) => each["predicate"] === "cascade:resultInterpretationCode",
          )
          .map(objectOf)
          .filter((flag) => flag !== NORMAL_FLAG),
      };
    };
    /**
     * The flagged components of `versions`, those of the version the value is from first; one that an earlier version's says
     * already, of the same code with the same value and each of its flags, is left out.
     */
    const componentsOf = (versions: readonly string[], from: string) => {
      const found: { node: string; version: string; part: FlaggedPart }[] = [];
      const said = (subject: string) =>
        compared.get(subject) ?? new Map<string, Said[]>();
      const alike = (a: string, b: string) =>
        partCodes(said, a).some((code) => partCodes(said, b).includes(code)) &&
        distance(said, a, b) === ONE_VALUE;
      const ordered = [...new Set(versions)].sort(
        (a, b) => Number(b === from) - Number(a === from) || (a < b ? -1 : 1),
      );
      for (const version of ordered)
        for (const node of partsOf(version)) {
          if (!flagged.has(node)) continue;
          const part = flaggedPart(node);
          const given = found.some(
            (other) =>
              JSON.stringify(other.part) === JSON.stringify(part) ||
              (other.version !== version &&
                part.flags.every((flag) => other.part.flags.includes(flag)) &&
                alike(other.node, node)),
          );
          if (!given) found.push({ node, version, part });
        }
      return found.map(({ part }) => part);
    };
    const withResult = (entry: string, row: EntryRow): EntryRow => {
      const from = row.valueVersion ?? "";
      const said = direct.get(from) ?? [];
      const inside = nodes.get(from);
      const range = rangeOf(row);
      // The codes of each member whose flags the entry shows, each once, sorted as one version's are.
      const beside = this.#besideShown(
        row,
        members.get(entry) ?? [],
        compared,
        wordsOf,
      );
      const showing = [
        row.leadVersion,
        ...(members.get(entry) ?? []).map(({ version }) => version),
      ].filter((version) => !beside.leftOut.has(version));
      const flags = [
        ...new Set(
          showing.flatMap((version) =>
            beside.withNoValue.has(version)
              ? codesOf(version).filter((code) => ABNORMAL_FLAGS.includes(code))
              : codesOf(version),
          ),
        ),
      ].sort();
      const flagWords = isResult(row.kind)
        ? [
            ...new Set(
              showing.flatMap((version) =>
                beside.withNoValue.has(version) ? [] : wordsOf(version),
              ),
            ),
          ].sort()
        : [];
      const components =
        flagged.size > 0 && isResult(row.kind)
          ? componentsOf(showing, from)
          : [];
      const reasons = reasonsOf(entry, row);
      const says =
        beside.says.size === 0
          ? row.says
          : new Map([...row.says, ...beside.says]);
      if (
        said.length === 0 &&
        inside === undefined &&
        flags.length === 0 &&
        flagWords.length === 0 &&
        components.length === 0 &&
        reasons.length === 0
      )
        return range === row.range && says === row.says
          ? row
          : { ...row, range, says };
      const { value, unit } = valueOf(said, inside);
      // A result that states none of its own shows a plain `cascade:value` or `unit` term the version states.
      const terms = (term: string): string[] =>
        said
          .filter(
            (each) =>
              each["predicate"] === `cascade:${term}` &&
              !String(each["object"]).startsWith("_:"),
          )
          .map((each) => objectOf(each));
      const shown = (own: unknown, term: string): string | null =>
        own != null ? String(own) : (terms(term)[0] ?? null);
      return {
        ...row,
        range,
        says,
        result: {
          value: shown(value, "value"),
          unit: shown(unit, "unit"),
          flag: flags.length === 0 ? null : JSON.stringify(flags),
          flagWords: flagWords.length === 0 ? null : JSON.stringify(flagWords),
          components:
            components.length === 0 ? null : JSON.stringify(components),
          reasons: reasons.length === 0 ? null : JSON.stringify(reasons),
        },
      };
    };
    return new Map(
      [...rows].map(([entry, row]) => [entry, withResult(entry, row)] as const),
    );
  }

  /**
   * Why each result of `rows` has no value, and each component of it that has none (C6g): of the member that decides the
   * entry's value, or the lead where none does; and the lead's where that one has neither a value nor a reason. `direct`
   * and `parts` are what the versions and their components state.
   */
  #reasonsOf(
    rows: ReadonlyMap<string, EntryRow>,
    members: ReadonlyMap<string, readonly Member[]>,
    direct: ReadonlyMap<string, readonly Record<string, unknown>[]>,
    parts: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  ): (entry: string, row: EntryRow) => readonly NoValueReason[] {
    const linked = (
      said: readonly Record<string, unknown>[] | undefined,
      term: string,
    ) =>
      (said ?? [])
        .filter((each) => each["predicate"] === term)
        .map((each) => String(each["object"]));
    const versionsOf = (entry: string, row: EntryRow): string[] => {
      const by = (members.get(entry) ?? []).find(
        ({ record }) => record === row.valueDecidedBy,
      );
      return [
        ...new Set([
          by?.version ?? row.leadVersion,
          ...(row.valueShown ? [] : [row.leadVersion]),
        ]),
      ];
    };
    const wanted = [...rows]
      .filter(([, { kind }]) => isResult(kind))
      .flatMap(([entry, row]) => versionsOf(entry, row))
      .flatMap((version) => {
        const said = direct.get(version);
        return [
          ...linked(said, ABSENT),
          ...linked(said, "cascade:component").flatMap((part) =>
            linked(parts.get(part), ABSENT),
          ),
        ];
      });
    if (wanted.length === 0) return () => [];
    const given = new Map<string, Record<string, unknown>[]>();
    for (const row of this.#absences.all(JSON.stringify([...new Set(wanted)])))
      given.set(String(row["node"]), [
        ...(given.get(String(row["node"])) ?? []),
        row,
      ]);
    const why = (
      said: readonly Record<string, unknown>[] | undefined,
      component?: PartNamed,
    ): NoValueReason[] => {
      const all = linked(said, ABSENT).flatMap((node) => given.get(node) ?? []);
      const of = (term: string) =>
        [
          ...new Set(
            all.filter((each) => each["predicate"] === term).map(objectOf),
          ),
        ].sort();
      return all.length === 0
        ? []
        : [
            {
              ...(component === undefined ? {} : { component }),
              reasons: of("cascade:absentReasonCode"),
              words: of("cascade:absentReasonText"),
            },
          ];
    };
    return (entry, row) => {
      if (!isResult(row.kind)) return [];
      for (const version of versionsOf(entry, row)) {
        const said = direct.get(version);
        const found = [
          ...why(said),
          ...linked(said, "cascade:component").flatMap((part) =>
            why(parts.get(part), partNamed(parts.get(part) ?? [])),
          ),
        ];
        if (found.length > 0) return found;
      }
      return [];
    };
  }

  /** What the members of each result entry of more than one state that two values are compared by, by version or node. */
  #toCompare(
    rows: ReadonlyMap<string, EntryRow>,
    members: ReadonlyMap<string, readonly Member[]>,
  ): ReadonlyMap<string, Map<string, Said[]>> {
    const found = new Map<string, Map<string, Said[]>>();
    let wanted = [...rows].flatMap(([entry, { kind }]) => {
      const of = members.get(entry) ?? [];
      return of.length > 1 && isResult(kind)
        ? of.map(({ version }) => version)
        : [];
    });
    // The versions, then their components and nodes, then the components' nodes.
    while (wanted.length > 0) {
      const linked: string[] = [];
      for (const row of this.#compared.all(JSON.stringify(wanted))) {
        const { predicate, object, datatype } = statementOf(row);
        const of =
          found.get(String(row["subject"])) ?? new Map<string, Said[]>();
        found.set(String(row["subject"]), of);
        of.set(predicate, [...(of.get(predicate) ?? []), { object, datatype }]);
        if (LINKS.has(predicate)) linked.push(object);
      }
      wanted = linked.filter((node) => !found.has(node));
    }
    return found;
  }

  /**
   * What a result's other members are beside the value its row shows (results-beside-the-one-shown.rq, C6i): the versions
   * whose flags are left out, as they state another value; those that state none beside a value, of whose flags only one that
   * means other than normal is shown, and no words; and the words each of those members says of it. `wordsOf` gives the
   * words of a version's flags.
   */
  #besideShown(
    row: EntryRow,
    members: readonly Member[],
    compared: ReadonlyMap<string, Map<string, Said[]>>,
    wordsOf: (version: string) => readonly string[],
  ): {
    readonly leftOut: ReadonlySet<string>;
    readonly withNoValue: ReadonlySet<string>;
    readonly says: ReadonlyMap<string, string>;
  } {
    const leftOut = new Set<string>();
    const withNoValue = new Set<string>();
    const says = new Map<string, string>();
    if (members.length < 2 || !isResult(row.kind))
      return { leftOut, withNoValue, says };
    const nothing = new Map<string, Said[]>();
    const said = (subject: string) => compared.get(subject) ?? nothing;
    const by =
      members.find(({ record }) => record === row.valueDecidedBy) ??
      members.find(({ version }) => version === row.leadVersion);
    const shown = row.valueShown ? by : undefined;
    const beside = shown?.version ?? row.leadVersion;
    const ownFlags = (part: string) =>
      (said(part).get("cascade:resultInterpretationCode") ?? []).map(
        ({ object }) => object,
      );
    const flagsOf = (version: string) =>
      [
        version,
        ...(said(version).get("cascade:component") ?? []).map(
          ({ object }) => object,
        ),
      ].flatMap(ownFlags);
    const hasWords = (version: string) =>
      wordsOf(version).some(
        (words) =>
          shown === undefined || !wordsOf(shown.version).includes(words),
      );
    const corrects = (version: string) =>
      (said(version).get("cascade:workflowStatus") ?? []).some(({ object }) =>
        ["corrected", "amended"].includes(object),
      );
    for (const { record, version, negative, cancelledOnly } of members) {
      if (record === shown?.record) continue;
      const silent =
        (negative === 1 && cancelledOnly === 0) ||
        (by !== undefined &&
          corrects(by.version) &&
          !corrects(version) &&
          this.#certain.get(by.record, record) !== undefined);
      if (valuedParts(said, version).length === 0) {
        if (shown === undefined) continue;
        withNoValue.add(version);
        const other = ownFlags(version).some(
          (flag) =>
            flag !== NORMAL_FLAG &&
            !ABNORMAL_FLAGS.includes(flag) &&
            !flagsOf(beside).includes(flag),
        );
        const words: ResultWord[] = [
          ...(other ? (["flag-not-shown"] as const) : []),
          ...(hasWords(version) ? (["flag-words-not-shown"] as const) : []),
        ];
        if (words.length > 0 && !silent) says.set(record, words.join(" "));
        continue;
      }
      const apart =
        shown === undefined
          ? NOT_COMPARED
          : valuesApart(said, shown.version, version);
      if (apart === ONE_VALUE) continue;
      leftOut.add(version);
      if (silent) continue;
      const flags = flagsOf(version);
      const critical = flags.some((flag) => CRITICAL_FLAGS.includes(flag));
      // Of a number that was called off, its critical flag and its words alone are said.
      const stands = negative === 0;
      const words: ResultWord[] = [
        ...(stands && apart === TWO_VALUES
          ? (["different-result-values"] as const)
          : []),
        ...(stands && apart === TWO_UNITS
          ? (["different-result-units"] as const)
          : []),
        ...(critical ? (["critical-value-not-shown"] as const) : []),
        ...(stands &&
        apart === NOT_COMPARED &&
        !critical &&
        flags.some(
          (flag) => flag !== NORMAL_FLAG && !flagsOf(beside).includes(flag),
        )
          ? (["flag-not-shown"] as const)
          : []),
        ...(hasWords(version) ? (["flag-words-not-shown"] as const) : []),
      ];
      if (words.length > 0) says.set(record, words.join(" "));
    }
    return { leftOut, withNoValue, says };
  }
}

const statementOf = (row: Record<string, unknown>): Statement => ({
  predicate: String(row["predicate"]),
  object: String(row["object"]),
  datatype: String(row["datatype"] ?? ""),
});

/**
 * The word of cascade:EntryDisagreements a member says (do-not-take-disagreements.rq, says-no-disagreements.rq): a request
 * that the medication not be taken, by its class (L1); or that the thing was ruled out, was not observed or was not done, or
 * that none is known.
 */
function wordOf(
  member: Member,
  said: Values | undefined,
): DisagreementWord | undefined {
  if (said?.status === DO_NOT_TAKE) return "do-not-take";
  return said?.verification === "refuted" ||
    said?.statedAbsent === true ||
    said?.stated === "not-done" ||
    member.noneKnownCode === 1
    ? "says-no"
    : undefined;
}

/** The clinical statuses that say an allergy or a condition is over, and those that say it is active (C6h). */
const OVER = ["resolved", "inactive", "remission"];
const ACTIVE = ["active", "recurrence", "relapse"];

/** The first and the last day a date covers, by the precision it is written to; none for what is no date. */
function daysCovered(
  date: string | null | undefined,
): readonly [string, string] | undefined {
  const [, year, month, day] =
    /^(\d{4})(?:-(\d\d)(?:-(\d\d).*)?)?(?:Z|[+-]\d\d:\d\d)?$/.exec(
      date ?? "",
    ) ?? [];
  if (year === undefined) return undefined;
  return [
    `${year}-${month ?? "01"}-${day ?? "01"}`,
    `${year}-${month ?? "12"}-${day ?? "31"}`,
  ];
}

/** The days a condition that is over can have ended on, by the end it gives; none where that is before its own onset (M14). */
function endOf(
  over: Values | undefined,
): readonly [string, string] | undefined {
  const end = daysCovered(over?.abatement);
  const [onset = ""] = daysCovered(over?.date) ?? [];
  return end !== undefined && onset <= end[1] ? end : undefined;
}

/** Whether the one record's condition began by the first day that the other, which is over, can have ended on. */
function beganBy(one: Values | undefined, over: Values | undefined): boolean {
  const [began, ended] = [daysCovered(one?.date), endOf(over)];
  return began !== undefined && ended !== undefined && began[1] <= ended[0];
}

/**
 * Of a condition's members that say none of no, those that say it was over before another, which states no end, began on a
 * later day: an illness that came back (conditions-over-before-another-began.rq, C6). A person's Before that places the
 * later one's state first stands above the days.
 */
function overBefore(
  members: readonly Member[],
  { before }: Placing,
  saying: (member: Member) => Values | undefined,
): ReadonlySet<Member> {
  const begun = members.flatMap((member) => {
    const said = saying(member);
    const began = said?.noEnd === true ? daysCovered(said.date) : undefined;
    return began === undefined ? [] : [{ member, day: began[0] }];
  });
  return new Set(
    members.filter((member) => {
      const said = saying(member);
      if (begun.length === 0 || !OVER.includes(said?.stated ?? ""))
        return false;
      const ended = endOf(said);
      return (
        ended !== undefined &&
        begun.some(
          (later) =>
            ended[1] < later.day &&
            before.get(later.member.record)?.has(member.record) !== true,
        )
      );
    }),
  );
}

const hasWord = (word: string) => {
  const whole = new RegExp(`(^|[^a-z0-9])${word}([^a-z0-9]|$)`);
  return (name: string) => whole.test(name.toLowerCase());
};
const saysLeft = hasWord("left");
const saysRight = hasWord("right");

/** The one side of the body a name states in English, by a word of its own; none where it states neither or both. */
function sideOf(name: string | null | undefined): "left" | "right" | undefined {
  if (name == null) return undefined;
  const left = saysLeft(name);
  return left === saysRight(name) ? undefined : left ? "left" : "right";
}

/**
 * The members of a condition that say it is over, each with those that say it is active and whose name states the other side
 * (conditions-put-aside-by-one-of-the-other-side.rq, C6): none the person placed after one that is active, nor any where they
 * entered themselves that it is over.
 */
function putAsideByTheOtherSide(
  members: readonly Member[],
  before: Aside,
  read: (member: Member) => Values | undefined,
): Aside {
  const saying = (words: readonly string[]) =>
    members.filter((member) => words.includes(read(member)?.stated ?? ""));
  const [going, over] = [saying(ACTIVE), saying(OVER)];
  if (going.length === 0 || over.some(({ documented }) => documented !== 1))
    return NONE_ASIDE;
  return new Map(
    over.flatMap((ended) => {
      const side = sideOf(read(ended)?.name);
      if (
        side === undefined ||
        ended.negative !== 0 ||
        going.some(({ record }) => before.get(record)?.has(ended.record))
      )
        return [];
      const by = going.filter((one) => {
        const other = sideOf(read(one)?.name);
        return one.negative === 0 && other !== undefined && other !== side;
      });
      return by.length === 0
        ? []
        : [[ended.record, new Set(by.map(({ record }) => record))] as const];
    }),
  );
}

/**
 * Of the members of an allergy or a condition that say none of no, those that say it is over and those
 * that say it is active, where no person's Before says which stands (active-allergies-with-one-over.rq, C6h), and whether a
 * later day of the sources' own settles each of those that say it is over (active-allergies-beside-one-over.rq); none
 * where one side has none. One is settled where the status is from one that says it is active, and that one's source said so on
 * a later day than any other said that it is over: a day a document was made on or a record changed on, never the one a file
 * was brought in on or a server asked. A member out of the running for the other side's sake is on neither.
 * Of a condition, one that was over before another began is not among them (`overBefore`), and one that states no status and no
 * end counts as active unless it began by the day the other ended. No pair are a source's word that it is active and that source's later one that it is
 * over (active-conditions-their-source-ended-since.rq), unless it says so of the other side (`putAsideByTheOtherSide`).
 * What the person entered as active is among those that say so, but where a condition takes its status from it there is none.
 * What they entered as over is where the condition takes its status from it, and each record the pod held when they said it is on neither side
 * (conditions-entered-as-over.rq).
 */
function calledOver(
  kind: string,
  members: readonly Member[],
  stating: readonly Member[],
  from: Member | undefined,
  { before, aside }: Placing,
  sightings: ReadonlyMap<string, LeftOf>,
  saying: (member: Member | undefined) => Values | undefined,
  listedBy: ListedBy,
  heldWhenEntered: CurrentRevisions["heldWhenEntered"],
): (Sides & { readonly settled: boolean }) | undefined {
  const says = (member: Member | undefined, status: readonly string[]) =>
    status.includes(saying(member)?.stated ?? "");
  const over = members.filter(
    (member) =>
      says(member, OVER) &&
      (member.documented === 1 || member.record === from?.record),
  );
  const active = members.filter((member) => {
    const said = saying(member);
    return said?.stated == null
      ? kind === CONDITION && member.documented === 1 && said?.noEnd === true
      : ACTIVE.includes(said.stated);
  });
  if (over.length === 0 || active.length === 0) return undefined;
  if (from?.documented !== 1 && says(from, ACTIVE)) return undefined;
  const day = (observed: string | null) => (observed ?? "").slice(0, 10);
  const dated = (of: readonly Sighting[]) =>
    of.filter((each) => isSourcesDate(each) && !each.discounted);
  const currentOf = (of: readonly Member[]) =>
    of.flatMap(({ record }) => sightings.get(record)?.current ?? []);
  const standing = datedBest(
    currentOf(stating),
    stating.flatMap(({ record }) => sightings.get(record)?.left ?? []),
  );
  const saidActive = active.some(({ record }) => record === from?.record)
    ? dated(standing)
        .filter(({ revision }) => revision.record === from?.record)
        .map(({ observed }) => day(observed))
        .sort()
        .at(-1)
    : undefined;
  const isSettled = (member: Member) =>
    saidActive !== undefined &&
    dated(currentOf([member])).length > 0 &&
    !standing.some(
      ({ revision, observed }) =>
        revision.record === member.record && day(observed) >= saidActive,
    ) &&
    // One put aside gives the entry no status, so its days are its own record's.
    !(
      aside.has(member.record) &&
      currentOf([member]).some(({ observed }) => day(observed) >= saidActive)
    );
  const placedBefore = (member: Member, others: readonly Member[]) =>
    others.some(({ record }) => before.get(member.record)?.has(record));
  const standingOver = over.filter((member) => !placedBefore(member, active));
  let pairs = active
    .filter((member) => !placedBefore(member, over))
    .flatMap((one) => standingOver.map((other) => ({ one, other })));
  if (kind === CONDITION) {
    const entered = members.filter(
      (member) => member.documented !== 1 && says(member, OVER),
    );
    const held = heldWhenEntered(entered, active);
    pairs = pairs.filter(
      ({ one }) =>
        !entered.some(
          ({ record }) =>
            held.get(record)?.has(one.record) === true &&
            before.get(record)?.has(one.record) !== true,
        ),
    );
    pairs = pairs.filter(
      ({ one, other }) =>
        saying(one)?.stated != null || !beganBy(saying(one), saying(other)),
    );
    const sources: ReadonlyMap<string, string> =
      pairs.length === 0
        ? new Map()
        : listedBy([...over, ...active].map(({ record }) => record));
    const inDocuments = (member: Member) =>
      dated(currentOf([member])).filter(isDocumentsDate);
    const endedSince = ({ one, other }: (typeof pairs)[number]) => {
      if (aside.get(other.record)?.has(one.record)) return false;
      const said = inDocuments(one);
      // An end before a day on which the source still said active is of an episode before, where the active one has no onset.
      const [firstEnd] =
        daysCovered(saying(one)?.date) === undefined
          ? (endOf(saying(other)) ?? [])
          : [];
      if (
        firstEnd !== undefined &&
        said.some(({ observed }) => firstEnd < day(observed))
      )
        return false;
      return (
        sources.get(one.record) === sources.get(other.record) &&
        said.length > 0 &&
        said.length === currentOf([one]).length &&
        inDocuments(other).some((ended) =>
          said.every((each) => day(each.observed) < day(ended.observed)),
        )
      );
    };
    const takenBack = new Set(pairs.filter(endedSince).map(({ one }) => one));
    pairs = pairs.filter(({ one }) => !takenBack.has(one));
  }
  if (pairs.length === 0) return undefined;
  return {
    over: new Set(pairs.map(({ other }) => other.record)),
    settled: pairs.every(({ other }) => isSettled(other)),
    active: new Set(pairs.map(({ one }) => one.record)),
  };
}

/** Whether a medication's current version neither asks that it not be taken nor is a proposal only. */
const isToBeTaken = (member: Member, said: Directed | undefined): boolean =>
  member.proposal === 0 &&
  !(said?.get("cascade:doNotPerform") ?? []).some(({ object }) =>
    isTrue(object),
  );

/** An entry's row from its members, what places some of them behind others, and what each member's current version says. */
function rowOf(
  entry: string,
  members: readonly Member[],
  placing: Placing,
  medicines: readonly Medicine[],
  read: (member: Member) => Values | undefined,
  severities: ReadonlyMap<string, Severities>,
  sightings: ReadonlyMap<string, LeftOf>,
  ranked: FirstRanked,
  statesValue: ReadonlySet<string>,
  saysNone: ReadonlySet<string>,
  listedBy: ListedBy,
  heldWhenEntered: CurrentRevisions["heldWhenEntered"],
  known: KnownWhenStopped | undefined,
): EntryRow {
  const [first] = members as [Member, ...Member[]];
  const medicine = new Map(medicines.map((each) => [each.record, each]));
  // Of a medication's, two steps come before the least IRI (entry-picks.rq, C6e).
  const firstRanked: FirstRanked =
    first.kind === MEDICATION
      ? (of, tied = ({ record }) => shownBefore(medicine.get(record))) =>
          ranked(of, tied)
      : ranked;
  const values = new Map(
    members.map((member) => [member.record, read(member)]),
  );
  // One in error gives the entry nothing while another member is not (members-passed-over.rq).
  const passedOver = passedOverOf(members, (member) =>
    values.get(member.record),
  );
  const left = members.filter((member) => !passedOver.has(member.record));
  const over = members.filter((member) => passedOver.has(member.record));
  const order = [left, over].flatMap((each) =>
    leading(each, placing, firstRanked),
  );
  const inOrder = ranking(left, firstRanked);
  // The lead, as lead-member-candidates.rq and entry-picks.rq choose it: of the members the person entered when the
  // entry holds one, else of all, those a Before does not place before another member, ranked.
  const lead = order[0] ?? first;
  const positive = left.filter((member) => member.negative === 0);
  // The members the status and the dates come from: the first of speaking-members.rq's places that any is in.
  const placeOf = (member: Member) =>
    values.get(member.record)?.status === DO_NOT_TAKE
      ? 2
      : member.proposal === 1
        ? 4
        : member.negative === 1
          ? 3
          : 1;
  const place = Math.min(...left.map(placeOf));
  const wasOver =
    first.kind === CONDITION
      ? overBefore(positive, placing, (member) => values.get(member.record))
      : new Set<Member>();
  const speaking = left.filter(
    (member) => placeOf(member) === place && !wasOver.has(member),
  );
  // A result's value, unit, range and status come from one member (entry-values.rq, C6g). One decides: the lead where it
  // says anything of the value, else the one that would lead those that do (value-deciding-candidates.rq). Where that one
  // says that there is none, the entry has no value, and its status is the lead's.
  const valuing = speaking.filter(({ version }) => statesValue.has(version));
  const sayingOfValue =
    valuing.length === 0
      ? []
      : left.filter(
          (member) => valuing.includes(member) || saysNone.has(member.version),
        );
  const deciding = sayingOfValue.includes(lead)
    ? lead
    : leading(sayingOfValue, placing, firstRanked)[0];
  const valued =
    deciding !== undefined && valuing.includes(deciding) ? deciding : undefined;
  const withheld = valued === undefined && deciding !== undefined;
  // A medication of the class unknown gives no status while another that speaks says more: one of the class active, or, but
  // for such a report itself, a report with a start and no stop (status-member-candidates.rq, C6e).
  const usesSpeaking = speaking.flatMap(
    ({ record }) => medicine.get(record) ?? [],
  );
  const anyActive = usesSpeaking.some((each) => each.class === "active");
  const anyNoStop = usesSpeaking.some((each) => each.noStopDate);
  const saysLess = (member: Member) => {
    const use = medicine.get(member.record);
    return (
      use?.class === "unknown" && (anyActive || (anyNoStop && !use.noStopDate))
    );
  };
  // Nor does a vaccination or a procedure that is not completed while another that says no no is, whichever is newer, but
  // where a person's Before places that one's state before its own (status-member-candidates.rq, C6).
  const isCompleted = (member: Member) =>
    values.get(member.record)?.stated === "completed";
  const completed = GIVEN_OR_DONE.has(first.kind)
    ? speaking.filter((member) => member.negative === 0 && isCompleted(member))
    : [];
  const wasCompleted = (member: Member) =>
    !isCompleted(member) &&
    completed.some(
      ({ record }) => placing.before.get(record)?.has(member.record) !== true,
    );
  // The status, as entry-picks.rq and, of a result, entry-values.rq take it: from the member ranked first among those
  // that state one.
  const statingAll = inTheRunning(
    placing,
    (withheld ? [lead] : valued !== undefined ? [valued] : speaking).filter(
      (member) => {
        const said = values.get(member.record);
        return (
          (said?.stated != null ||
            said?.status === DO_NOT_TAKE ||
            said?.verification === "refuted" ||
            said?.statedAbsent === true ||
            medicine.get(member.record)?.noStopDate === true) &&
          !saysLess(member) &&
          !wasCompleted(member) &&
          (member.statusOnlyFromDocuments === 0 || member.documented === 1)
        );
      },
    ),
  );
  // Two records of one document tie on every time. An allergy it states both as ongoing and as ended is ongoing: a name
  // that sorts first is no reason to call it over.
  const saying = (member: Member | undefined) =>
    member === undefined ? undefined : values.get(member.record);
  const statingFirst = firstRanked(statingAll);
  const stating =
    saying(statingFirst)?.resolvedByEnd === true
      ? firstRanked(statingAll, (member) =>
          saying(member)?.stated === "active" ? 0 : 1,
        )
      : statingFirst;
  const stated = stating === undefined ? undefined : values.get(stating.record);
  // The name is the lead's, else the first ranked one; a negative member's only when no positive one has a name.
  // A proposal alone makes no entry positive, so beside a "do not take" it is one among them.
  const naming = positive.some((member) => member.proposal === 0)
    ? positive
    : left;
  // A condition's name and dates are none of one that is over on the other side than an active one (C6).
  const isBehind = ({ record }: Member) =>
    first.kind === CONDITION && placing.aside.has(record);
  const named = [
    ...(naming.includes(lead) ? [lead] : []),
    ...ranking(naming, firstRanked),
    lead,
    ...inOrder,
  ].find(
    (member) => values.get(member.record)?.name != null && !isBehind(member),
  );
  // The date comes from the member the ladder ranks first among those that state one (C7), as entry-picks.rq picks it.
  const dated = firstRanked(
    inTheRunning(
      placing,
      speaking.filter(
        (member) =>
          values.get(member.record)?.date != null && !isBehind(member),
      ),
    ),
  );
  // A negative member's criticality and severity are never the entry's: an allergy a record says the person does not
  // have gives nothing of how bad theirs is.
  const critical = positive
    .map((member) => values.get(member.record)?.criticality)
    .filter((each): each is string => each != null)
    .sort((a, b) => rank(a) - rank(b))[0];
  // The most severe severity, and whether one could not be ranked (C6b).
  const severe = positive.flatMap(
    (member) => severities.get(member.record) ?? [],
  );
  const top = SEVERITY.find((word) => severe.some((each) => each === word));
  const status =
    stated === undefined
      ? (CONTENT.get(first.kind)?.classify?.(null, () => null) ?? null)
      : stated.verification === "refuted"
        ? "refuted"
        : stated.statedAbsent
          ? "stated-absent"
          : stated.status;
  // Whether the records settle that a medication is taken (stopped-beside-in-use.rq, reports-that-give-no-stop-date.rq, C6h).
  const from = stating && medicine.get(stating.record);
  const placedBefore = (record: string, other: string) =>
    placing.before.get(record)?.has(other) === true;
  const running = mayStillRun(medicines, from, placedBefore);
  const inUse =
    running ??
    (from !== undefined && isInUse(from) ? medicines.filter(isInUse) : []);
  const stopped =
    from === undefined || inUse.length === 0
      ? new Set<string>()
      : stoppedBeside(medicines, inUse, from, placedBefore, known);
  const activeAndOver =
    first.kind === ALLERGY || first.kind === CONDITION
      ? calledOver(
          first.kind,
          positive.filter((member) => !wasOver.has(member)),
          statingAll,
          stating,
          placing,
          sightings,
          saying,
          listedBy,
          heldWhenEntered,
        )
      : undefined;
  const disputed = activeAndOver?.settled === false ? activeAndOver : undefined;
  const leftOpen = (record: string): DisagreementWord | undefined =>
    disputed?.over.has(record)
      ? "still-active"
      : stopped.has(record)
        ? "one-stopped"
        : from?.noStopDate === true && medicine.get(record)?.noStopDate === true
          ? "no-stop-date"
          : running !== null && medicine.get(record)?.runs !== undefined
            ? NOT_KNOWN
            : undefined;
  return {
    iri: entry,
    // One lab result among them makes the entry one, whichever member leads.
    kind: members.some((member) => member.kind === LAB_RESULT)
      ? LAB_RESULT
      : first.kind,
    lead: lead.record,
    order: order.map(({ record }) => record),
    name: named === undefined ? null : (values.get(named.record)?.name ?? null),
    status,
    criticality: critical ?? null,
    severity: top ?? null,
    severityNotRanked: severe.some((each) => each === null),
    differing: new Set(),
    passedOver,
    says: new Map(
      left.flatMap((member) => {
        const word =
          wordOf(member, values.get(member.record)) ?? leftOpen(member.record);
        return word === undefined ? [] : [[member.record, word] as const];
      }),
    ),
    affirms: new Set(
      left
        .filter(
          (member) =>
            member.negative === 0 &&
            member.noneKnownCode === 0 &&
            member.proposal === 0 &&
            values.get(member.record)?.status !== "entered-in-error",
        )
        .map(({ record }) => record),
    ),
    inUse: disputed?.active ?? new Set(inUse.map(({ record }) => record)),
    listedAsTaken:
      first.kind !== MEDICATION
        ? disputed === undefined
          ? null
          : true
        : running !== null ||
          from?.noStopDate === true ||
          (status === "active" && from?.negative === false),
    listedWhile:
      running === null ? null : periodsOf(running.map(({ runs }) => runs!)),
    runs: new Map(
      medicines.flatMap(({ record, runs }) =>
        runs === undefined ? [] : [[record, runs] as const],
      ),
    ),
    activeAndOver: first.kind === ALLERGY ? (activeAndOver ?? null) : null,
    date: dated === undefined ? null : (values.get(dated.record)?.date ?? null),
    dateBasis:
      dated === undefined
        ? null
        : (values.get(dated.record)?.dateBasis ?? null),
    dateFrom: dated?.record ?? null,
    // No class of a medication but active says that it is being taken, so a filter for any other lists what reads it.
    statusSaysNo:
      stating?.statusSaysNo === 1 ||
      (first.kind === MEDICATION && status !== "active"),
    statusFrom: stating?.record ?? null,
    // An allergy no member states a status for still shows the end one states, one that had not come.
    abatement:
      stated !== undefined
        ? stated.abatement
        : first.kind === ALLERGY
          ? (ranking(speaking, firstRanked)
              .map((member) => values.get(member.record)?.abatement)
              .find((each) => each != null) ?? null)
          : null,
    sources: members.length,
    leadVersion: lead.version,
    valueDecidedBy: deciding?.record ?? null,
    valueShown: valued !== undefined,
    valueFrom: valued === undefined || valued === lead ? null : valued.record,
    valueVersion:
      valued?.version ?? (statesValue.has(lead.version) ? null : lead.version),
    result: {
      value: null,
      unit: null,
      flag: null,
      flagWords: null,
      components: null,
      reasons: null,
    },
    answered: false,
    entered: false,
    hasText: false,
    noneKnown: false,
    negative: left.every(
      (member) => member.negative === 1 || member.proposal === 1,
    ),
    supplement: false,
    subpotent: false,
    class: null,
    pathologyCategory: false,
    test: null,
    laboratory: undefined,
    range: {
      node: null,
      text: null,
      count: null,
      low: null,
      lowUnit: null,
      high: null,
      highUnit: null,
    },
  };
}

/**
 * The members of a medicine's or a dispense's entry that are in error while another is not (C6), by record: by the class
 * of the status (L1, L2), whichever words say it.
 */
function passedOverOf(
  members: readonly Member[],
  read: (member: Member) => Values | undefined,
): ReadonlySet<string> {
  const inError = members.filter(
    (member) =>
      PASSED_OVER.has(member.kind) &&
      read(member)?.status === "entered-in-error",
  );
  return new Set(
    inError.length === members.length
      ? []
      : inError.map(({ record }) => record),
  );
}

/** Rows by their entry, in the order read. */
function group<T extends { readonly entry: string }>(
  rows: readonly T[],
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const list = grouped.get(row.entry);
    if (list === undefined) grouped.set(row.entry, [row]);
    else list.push(row);
  }
  return grouped;
}

function rank(criticality: string): number {
  const at = CRITICALITY.indexOf(criticality);
  return at === -1 ? CRITICALITY.length : at;
}

/** The members others of their entry take out of the running, by record, and which do. */
type Aside = ReadonlyMap<string, ReadonlySet<string>>;
const NONE_ASIDE: Aside = new Map();

/** What two rules take out of the running, each member with all that do. */
function together(one: Aside, other: Aside): Aside {
  if (one.size === 0) return other;
  const both = new Map(one);
  for (const [record, by] of other)
    both.set(record, new Set([...(both.get(record) ?? []), ...by]));
  return both;
}

/** Whose list each of some records is on (cascade:listedBy, C6h). */
type ListedBy = (records: readonly string[]) => ReadonlyMap<string, string>;

/** What takes a member of an entry out of the running while another is in it. */
interface Placing {
  /** The members each is placed before. */
  readonly before: Aside;
  readonly aside: Aside;
}

/**
 * The members a person's Befores place before others of the entry, directly or through any others, by record, each with
 * those, unless that one is placed before it in turn (C4).
 */
function placedBefore(
  { later }: PlacedStates,
  members: readonly Member[],
): Aside {
  if (later.size === 0) return NONE_ASIDE;
  const records = new Set(members.map(({ record }) => record));
  const after = (record: string) => later.get(record) ?? [];
  return new Map(
    [...records].flatMap((record) => {
      const by = [...reached(record, after)].filter(
        (each) => records.has(each) && !reached(each, after).has(record),
      );
      return by.length === 0 ? [] : [[record, new Set(by)] as const];
    }),
  );
}

/** The members no Before places before another of them, and that no other of them puts aside. */
function inTheRunning(
  { before, aside }: Placing,
  members: readonly Member[],
): readonly Member[] {
  if ((before.size === 0 && aside.size === 0) || members.length < 2)
    return members;
  const records = new Set(members.map(({ record }) => record));
  return members.filter(
    ({ record }) =>
      ![before, aside].some((out) =>
        [...(out.get(record) ?? [])].some((by) => records.has(by)),
      ),
  );
}

/**
 * Every member in order: the lead, as lead-member-candidates.rq and entry-picks.rq choose it (of the members the
 * person entered when there is one, else of all, those a Before does not place before another and another does not put
 * aside, ranked), then the member
 * that would lead the rest without it, and so on (C6).
 */
function leading(
  members: readonly Member[],
  placing: Placing,
  firstRanked: FirstRanked,
): Member[] {
  return oneByOne(members, (left) => {
    const entered = left.filter((member) => member.documented === 0);
    return (
      firstRanked(inTheRunning(placing, entered.length > 0 ? entered : left)) ??
      firstRanked(left)
    );
  });
}

/** Members, the first the ladder ranks first, then the one it ranks first of the rest, and so on. */
const ranking = (
  members: readonly Member[],
  firstRanked: FirstRanked,
): Member[] => oneByOne(members, (left) => firstRanked(left));

/**
 * Members, the one `first` chooses, then the one it chooses of the rest, and so on. Each round takes one of those left,
 * the least name where `first` chooses none of them, so that it ends whatever `first` gives.
 */
export function oneByOne<T extends Pick<Member, "record">>(
  members: readonly T[],
  first: (left: readonly T[]) => T | undefined,
): T[] {
  const order: T[] = [];
  let left = [...members];
  while (left.length > 1) {
    const chosen = first(left);
    const taken =
      chosen !== undefined && left.includes(chosen)
        ? chosen
        : (leastOf(left, ({ record }) => [record]) as T);
    order.push(taken);
    left = left.filter((member) => member !== taken);
  }
  return [...order, ...left];
}

/**
 * The member the ladder's third, fourth and last steps rank first over the sightings of the members' current
 * versions, pooled, at the latest change time and best kind of date any sighting left to them has (C6): of those last seen, the least `tied`, when the caller gives one, then the least IRI.
 * Where no sighting is left to any of them, the last steps choose among them all: of one member or more it always gives one.
 */
type FirstRanked = (
  members: readonly Member[],
  tied?: (member: Member) => number,
) => Member | undefined;

const rankedOver =
  (sightings: ReadonlyMap<string, LeftOf>): FirstRanked =>
  (members, tied = () => 0) => {
    if (members.length < 2) return members[0];
    const byRecord = new Map(members.map((each) => [each.record, each]));
    const seen = lastSeen(
      [
        ...grouped(
          datedBest(
            members.flatMap(
              ({ record }) => sightings.get(record)?.current ?? [],
            ),
            members.flatMap(({ record }) => sightings.get(record)?.left ?? []),
          ),
          ({ revision }) => revision.record,
        ),
      ].map(([record, of]) => ({
        instant: rankedBy(of).instant,
        member: byRecord.get(record) as Member,
      })),
    ).map(({ member }) => member);
    const standing = seen.length === 0 ? members : seen;
    const least = Math.min(...standing.map(tied));
    return leastOf(
      standing.filter((member) => tied(member) === least),
      ({ record }) => [record],
    );
  };
