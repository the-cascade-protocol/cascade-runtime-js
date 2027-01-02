import type { Database } from "@cascade-runtime/runtime";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { EntryFact, Include, MemberShown } from "./calls.js";
import { type DisagreementWord, Disagreements } from "./disagreements.js";
import { BloodPressure } from "./blood-pressure.js";
import {
  type FlaggedPart,
  type NoValueReason,
  type PartNamed,
  UNKNOWN_END,
  valuesManyReader,
} from "./entry-rows.js";
import { isResult, Laboratory, type LaboratoryAnswer } from "./laboratory.js";
import {
  type DetailsShown,
  ResultDetails,
  type CodedShown,
  VALUE_TERMS,
  type ValueShown,
} from "./result-details.js";
import { codedOf, nodesOf } from "./result-details.js";
import {
  NOT_HELD,
  recordDetails,
  type RecordDetailsShown,
  saidAs,
} from "./record-details.js";
import {
  medicationDetails,
  type MedicationDetailsShown,
} from "./medication-details.js";
import {
  documentDetails,
  type DocumentDetailsShown,
} from "./document-details.js";
import {
  familyDetails,
  type FamilyDetailsShown,
  notKnownOf,
  type NotKnownShown,
  reasonShown,
} from "./family-details.js";
import {
  participationDetails,
  type ParticipationShown,
} from "./participation-details.js";
import type { ParticipantShown } from "./participants.js";
import { resultValue } from "./result-value.js";
import { TableRows } from "./tables.js";
import { Facts, type MedicationHistory, type RecordFrom } from "./facts.js";
import { flagOf, flagWordsOf } from "./result-flags.js";
import { type JudgmentRef, KINDS, type Reads } from "./reads.js";
import type { Meanings } from "./meanings.js";
import type { ShortReferences } from "./short-references.js";
import {
  keyOf,
  NOTE_COLUMNS,
  NoteReader,
  NOTE_WORDS,
  type NoteShown,
} from "./notes.js";
export type { NoteShown } from "./notes.js";
import type { ExposureEndBasis, ExposureStartBasis } from "./medications.js";
import { statesNegative, statesProposal } from "./negatives.js";
import { isNode, long, nestedUnder, objectOf, short } from "./terms.js";

/** The joins `include` names. */
export const INCLUDES = [
  "lead",
  "members",
  "history",
  "from",
  "judgments",
  "report",
  "results",
  "notes",
] as const;

/** The joins that take a `fields` list. */
const FIELDED: readonly Include[] = [
  "lead",
  "members",
  "report",
  "results",
  "notes",
  "from",
];

/** The property a report's version states its result records by (`obo:RO_0002351`). */
export const HAS_RESULT = short("http://purl.obolibrary.org/obo/RO_0002351");

/** What `from` may give: the keys of `RecordFrom`. */
const FROM_WORDS: readonly (keyof RecordFrom)[] = [
  "label",
  "from",
  "arrived",
  "writers",
  "documents",
  "activities",
  "sessions",
];

/** What `report` may give of a report's entry, beside its reference and name, and what it gives when no list is asked. */
const REPORT_WORDS = ["id", "status", "date"] as const;
const REPORT_DEFAULT: readonly string[] = ["id", "date"];

/** What `results` may give of a result's entry, beside its reference and name. */
const RESULT_WORDS = [
  "id",
  "kind",
  "status",
  "date",
  "value",
  "unit",
  "flag",
  "flagMeaning",
  "code",
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
  "rangeText",
  "rangeCount",
] as const;
const RESULT_DEFAULT: readonly string[] = RESULT_WORDS.filter(
  (word) => word !== "status" && word !== "date" && word !== "flagMeaning",
);

/** What `notes` gives of a note when no list is asked. */
const NOTE_DEFAULT: readonly string[] = NOTE_WORDS.filter(
  (word) => word !== "id",
);

const WORDS_OF: Readonly<Partial<Record<Include, readonly string[]>>> = {
  from: FROM_WORDS,
  report: REPORT_WORDS,
  results: RESULT_WORDS,
  notes: NOTE_WORDS,
};

/**
 * What a short word of `entries`' `fields` reads in a member's version, each with the term of its own name: the terms of
 * a result's value, its unit and its interpretation codes, and the date of each kind that has one. The `date` word also returns `dct:issued` for any kind that states it (a lab result or a report): two facts, the effective date and the issued time, each named by its predicate, and neither wins.
 */
const WORDS: Readonly<Record<string, readonly string[]>> = {
  value: [
    "resultQuantity",
    "resultRatioNumerator",
    "resultRatioDenominator",
    "resultValueRangeLow",
    "resultValueRangeHigh",
    "resultValueText",
    ...VALUE_TERMS.map((term) => term.slice("cascade:".length)),
  ],
  unit: ["resultQuantity", "resultUnitText"],
  flag: ["resultInterpretationCode"],
  date: [
    "onsetDate",
    "medicationUseStartDate",
    "medicationUseTime",
    "prescriptionWrittenDate",
    "dispenseHandedOverTime",
    "dispensePreparedTime",
    "resultClinicallyRelevantTime",
    "vaccinationOccurrenceTime",
    "procedureDate",
    "reportEffectiveTime",
    "encounterPeriodStart",
    "noteOrDocumentDate",
    "noteOrDocumentIndexedDate",
    "plannedTime",
    "variantInterpretationDate",
    "dct:issued",
  ],
  identifier: ["dct:identifier"],
};

/** The includes a call asks, and the fields it asks of those that take a list. */
export interface IncludesAsked {
  readonly names: readonly Include[];
  /**
   * What each include is asked for; none for one asked for whole: the statements' properties (`cascade:resultQuantity`)
   * of `lead` and `members`, the words of `report` and `results`.
   */
  readonly fields: ReadonlyMap<Include, readonly string[]>;
}

/** The words of `entries`' `fields` that read the entry's own row, which a join's version has no value for. */
const OWN = [
  "id",
  "ref",
  "name",
  "kind",
  "status",
  "criticality",
  "severity",
  "severityNotRanked",
  "directionsDiffer",
  "disagreements",
  "abatement",
  "sources",
  "codes",
  "takingAnswer",
  "results",
  "class",
  "laboratory",
];

/** The field names of a list, each once, refused when it is no list of words that name a short field or a term. */
export function fieldNames(fields: unknown): string[] {
  if (!Array.isArray(fields) || fields.some((one) => typeof one !== "string"))
    throw new Refusal("fields must be a list of field names");
  for (const field of fields as string[])
    if (!/^[a-z][A-Za-z0-9]*$/.test(field))
      throw new Refusal(
        `${JSON.stringify(field)} is not a field name: a short word such as value, or a term's name such as onsetDate`,
      );
  return [...new Set(fields as string[])];
}

/** The properties a list of field names reads in a join's version, refused when a name is no field an include gives. */
function propertiesOf(fields: unknown): readonly string[] {
  const names = fieldNames(fields);
  for (const field of names)
    if (OWN.includes(field))
      throw new Refusal(
        `${field} is not a field an include gives: ${Object.keys(WORDS).join(", ")}, or a term's name such as onsetDate`,
      );
  return [
    ...new Set(names.flatMap((field) => [field, ...(WORDS[field] ?? [])])),
  ].map((term) => (term.includes(":") ? term : `cascade:${term}`));
}

/** The words of a `report` or `results` fields list, refused when one is a word the include does not give. */
function wordsOf(join: Include, fields: unknown): readonly string[] {
  const allowed = WORDS_OF[join] ?? [];
  const names = fieldNames(fields);
  for (const field of names)
    if (!allowed.includes(field))
      throw new Refusal(
        `${field} is not a field include ${join} gives: ${allowed.join(", ")}`,
      );
  return names;
}

/** The includes asked, each once, with the fields of each, refused when one is not known. */
export function includesAsked(include: unknown): IncludesAsked {
  const names: Include[] = [];
  const fields = new Map<Include, readonly string[]>();
  if (include === undefined) return { names, fields };
  if (!Array.isArray(include))
    throw new Refusal(`include must be a list of ${INCLUDES.join(", ")}`);
  for (const one of include as unknown[]) {
    const named =
      typeof one === "object" && one !== null && !Array.isArray(one);
    const name = named ? (one as { name?: unknown }).name : one;
    if (!(INCLUDES as readonly unknown[]).includes(name))
      throw new Refusal(
        `no include ${JSON.stringify(name) ?? String(name)}: one of ${INCLUDES.join(", ")}`,
      );
    const join = name as Include;
    const stated = named ? (one as { fields?: unknown }).fields : undefined;
    if (named)
      for (const key of Object.keys(one))
        if (key !== "name" && key !== "fields")
          throw new Refusal(
            `an include has a name and fields, not ${JSON.stringify(key)}`,
          );
    if (stated !== undefined && !FIELDED.includes(join))
      throw new Refusal(
        `include ${join} takes no fields: only ${FIELDED.slice(0, -1).join(", ")} and ${FIELDED.at(-1)} do`,
      );
    if (names.includes(join)) {
      if (stated !== undefined || fields.has(join))
        throw new Refusal(
          `include ${join} is named twice, and one of them has fields`,
        );
      continue;
    }
    names.push(join);
    if (stated !== undefined)
      fields.set(
        join,
        WORDS_OF[join] === undefined
          ? propertiesOf(stated)
          : wordsOf(join, stated),
      );
  }
  return { names, fields };
}

/** A statement of the lead's current version, as `leadStatements` gives it. */
export interface LeadStatementShown {
  readonly predicate: string;
  readonly value: string;
  readonly literal: boolean;
}

/** `include: lead`: the lead record and each statement of its current version. */
export interface LeadShown {
  readonly record: string;
  readonly statements: readonly LeadStatementShown[];
}

/** A value a member's current version states, as `EntryFact` gives it, of the member it is shown under. */
export type MemberFact = Omit<
  EntryFact,
  "entry" | "record" | "version" | "lead"
>;

/**
 * A medication's or a dispense's structured dosage (`cascade:structuredDosage`): every member of the api's `dosage`
 * definition, under its names and with its meanings, each as the version states it and left out when it states none. A
 * time the source wrote short of the second is as written (`cascade:timeAsWritten`).
 */
export interface DosageShown {
  readonly sequence?: string;
  readonly text?: string;
  readonly asNeeded?: boolean;
  readonly asNeededReasonCodes?: readonly string[];
  readonly asNeededReasonCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly asNeededReasonText?: string;
  readonly dose?: string;
  readonly doseComparator?: string;
  readonly doseUnit?: string;
  readonly doseUnitText?: string;
  readonly doseLow?: string;
  readonly doseLowUnit?: string;
  readonly doseLowUnitText?: string;
  readonly doseHigh?: string;
  readonly doseHighUnit?: string;
  readonly doseHighUnitText?: string;
  readonly rate?: string;
  readonly rateUnit?: string;
  readonly rateUnitText?: string;
  readonly rateNumerator?: string;
  readonly rateNumeratorComparator?: string;
  readonly rateNumeratorUnit?: string;
  readonly rateNumeratorUnitText?: string;
  readonly rateDenominator?: string;
  readonly rateDenominatorComparator?: string;
  readonly rateDenominatorUnit?: string;
  readonly rateDenominatorUnitText?: string;
  readonly rateLow?: string;
  readonly rateLowUnit?: string;
  readonly rateLowUnitText?: string;
  readonly rateHigh?: string;
  readonly rateHighUnit?: string;
  readonly rateHighUnitText?: string;
  readonly maxPerPeriodNumerator?: string;
  readonly maxPerPeriodNumeratorComparator?: string;
  readonly maxPerPeriodNumeratorUnit?: string;
  readonly maxPerPeriodNumeratorUnitText?: string;
  readonly maxPerPeriodDenominator?: string;
  readonly maxPerPeriodDenominatorComparator?: string;
  readonly maxPerPeriodDenominatorUnit?: string;
  readonly maxPerPeriodDenominatorUnitText?: string;
  readonly maxPerAdministration?: string;
  readonly maxPerAdministrationUnit?: string;
  readonly maxPerAdministrationUnitText?: string;
  readonly maxPerLifetime?: string;
  readonly maxPerLifetimeUnit?: string;
  readonly maxPerLifetimeUnitText?: string;
  readonly doseRateTypeCodes?: readonly string[];
  readonly doseRateTypeCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly timingCodes?: readonly string[];
  readonly timingCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly timingCodeText?: string;
  readonly frequency?: string;
  readonly frequencyMax?: string;
  readonly period?: string;
  readonly periodMax?: string;
  readonly periodUnit?: string;
  readonly whens?: readonly string[];
  readonly offset?: string;
  readonly timesOfDay?: readonly string[];
  readonly daysOfWeek?: readonly string[];
  readonly count?: string;
  readonly countMax?: string;
  readonly duration?: string;
  readonly durationMax?: string;
  readonly durationUnit?: string;
  readonly events?: readonly string[];
  readonly boundsStart?: string;
  readonly boundsEnd?: string;
  readonly boundsDuration?: string;
  readonly boundsDurationComparator?: string;
  readonly boundsDurationUnit?: string;
  readonly boundsDurationUnitText?: string;
  readonly boundsLow?: string;
  readonly boundsLowUnit?: string;
  readonly boundsLowUnitText?: string;
  readonly boundsHigh?: string;
  readonly boundsHighUnit?: string;
  readonly boundsHighUnitText?: string;
  readonly routeCodes?: readonly string[];
  readonly routeCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly siteText?: string;
  readonly siteCodes?: readonly string[];
  readonly siteCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly methodText?: string;
  readonly methodCodes?: readonly string[];
  readonly methodCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly additionalInstructionTexts?: readonly string[];
  readonly additionalInstructionCodes?: readonly string[];
  readonly additionalInstructionCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly patientInstructionText?: string;
}

/**
 * One reaction of an allergy's version (`cascade:reaction`), each value as its version states it and left out when it
 * states none: the signs and symptoms, the severity as a word and as the source's own code (a code with no word beside it
 * is a severity not ranked), when it began, a description and the notes added to it. No reaction is given another's
 * severity, nor the allergy's.
 */
export interface ReactionShown {
  /** The reaction's node, by its full name: what tells two reactions of one version apart, as a fact's `node` does. */
  readonly node: string;
  readonly manifestationTexts?: readonly string[];
  readonly manifestationCodes?: readonly string[];
  readonly manifestationCodesInOtherSystem?: readonly string[];
  readonly severity?: string;
  readonly severityCode?: string;
  /** What the reaction was to, when the source names more than the allergen. */
  readonly substance?: CodedShown;
  readonly exposureRoute?: CodedShown;
  /** When the reaction ended, or `date unknown` for one that ended on a date the source does not know. */
  readonly abatement?: string;
  readonly onset?: string;
  readonly description?: string;
  readonly notes?: readonly string[];
}

/**
 * One reference range of a lab result's version (`cascade:referenceRange`, rule C6c), each value as its version states it
 * and left out when it states none. A bound or an age is its number as written and its unit (as written, else UCUM).
 */
export interface RangeShown {
  /** The range's node, by its full name: what tells two ranges of one version apart, as a fact's `node` does. */
  readonly node: string;
  /** `true` of the entry's row range (`cascade:rowRange`), the one normal range for everyone; left out of every other. */
  readonly row?: true;
  readonly text?: string;
  readonly low?: string;
  readonly lowUnit?: string;
  readonly high?: string;
  readonly highUnit?: string;
  readonly typeCodes?: readonly string[];
  readonly typeCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly typeText?: string;
  readonly appliesToCodes?: readonly string[];
  readonly appliesToCodesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly appliesToTexts?: readonly string[];
  readonly ageLow?: string;
  readonly ageLowUnit?: string;
  readonly ageHigh?: string;
  readonly ageHighUnit?: string;
}

/** A code in a system the vocabulary lists no IRI form for: the literal's text, and the literal's datatype, the system's URI. */
export interface CodeInOtherSystem {
  readonly system: string;
  readonly code: string;
}

/**
 * A medication record's exposure: the span its current version's dates and supply cover, never that it was taken. Its
 * first day (`cascade:medicationExposureStart`) and what that was read from (a start read from `written-date` is an
 * estimate), its last day (`cascade:medicationExposureEnd`) and what that was read from, and `ongoing`
 * (`cascade:medicationExposureOngoing`) when it has no end and its own lifecycle is active. Days are `YYYY-MM-DD`.
 */
export interface ExposureShown {
  readonly start: string;
  readonly startBasis: ExposureStartBasis;
  readonly end?: string;
  readonly endBasis?: ExposureEndBasis;
  readonly ongoing?: true;
}

/**
 * The reason a member's version states for its status (FHIR's statusReason): one text for each the source gave, and the
 * codes of its codings; a key it does not state is left out.
 */
export interface StatusReasonShown {
  readonly texts?: readonly string[];
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

/** A dispense's type (FHIR's MedicationDispense.type): its words and codes, each left out when not stated. */
export interface DispenseTypeShown {
  readonly text?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

/** What `entry(id)` gives of a member, with its own fields and where it came from. */
export interface MemberIncluded
  extends
    MemberShown,
    DetailsShown,
    RecordDetailsShown,
    MedicationDetailsShown,
    DocumentDetailsShown,
    FamilyDetailsShown,
    ParticipationShown {
  /** Whether the member, a lab result or an observation, is a laboratory's (rule C11); left out of every other kind. */
  readonly laboratory?: LaboratoryAnswer;
  readonly fields: readonly MemberFact[];
  readonly from?: RecordFrom;
  /** A medication's or a dispense's structured dosages, in the source's order where it gave one; left out when it states none. */
  readonly dosages?: readonly DosageShown[];
  /**
   * A medication's exposure; left out when its start is not known, and for a negative member, a proposal or a
   * medication not taken (L5).
   */
  readonly exposure?: ExposureShown;
  /**
   * Why a medication, a dispense, a vaccination or a procedure has its status, as its version states it; left out when it
   * states none.
   */
  readonly statusReason?: StatusReasonShown;
  /** A dispense's type; left out when it states none. */
  readonly dispenseType?: DispenseTypeShown;
  /** The organization record that performed a dispense, by its full name; left out when it states none. */
  readonly performer?: string;
  /** A lab result's reference ranges, in the order of their nodes' names; left out when it states none. */
  readonly ranges?: readonly RangeShown[];
  /** A lab result's or an observation's components, in the order of their nodes' names; left out when it states none. */
  readonly components?: readonly ComponentShown[];
  /**
   * A variant interpretation's two dates: when its report was issued, and the day it says it took effect. Neither is
   * filled from the other, and each is left out when the version does not state it.
   */
  readonly issued?: string;
  readonly effective?: string;
  /** A panel's members, in the order of their names; left out when it names none. */
  readonly members?: readonly PanelMemberShown[];
  /** An allergy's reactions, in the order of their nodes' names; left out when it states none. */
  readonly reactions?: readonly ReactionShown[];
  /** The severity the allergy's source stated of the allergy itself (C-CDA's, directly under it); left out when it states none. */
  readonly severityStatedForAllergy?: string;
  /** The code the source gave for it, its IRI; with no `severityStatedForAllergy` beside it, a severity not ranked. */
  readonly severityCodeStatedForAllergy?: string;
}

/** One component of a lab result's or an observation's version (`cascade:component`), each value as the version states it. */
export interface ComponentShown extends ValueShown {
  /** The component's node, by its full name. */
  readonly node: string;
  readonly name?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly value?: string;
  readonly unit?: string;
  /** The codes of a coded value's answer (`cascade:resultValueCode`). */
  readonly valueCodes?: readonly string[];
  /** Its interpretation code, or its codes when it states more than one. */
  readonly flag?: string | readonly string[];
  /** Its own reference ranges: none is the row's. */
  readonly ranges?: readonly RangeShown[];
  /** Why it has no value, as its source said it: of this component, never of the whole. */
  readonly notKnown?: readonly NotKnownShown[];
  /** Of a systolic component, the diastolic component shown beside it (rule C6d), by its node's full name. */
  readonly pairedDiastolic?: string;
}

/** One member of a panel: the record its version names (`obo:RO_0002351`). */
export interface PanelMemberShown {
  /** The record, by its full name. */
  readonly record: string;
  /** The member's short reference; left out when the pod holds no such record. */
  readonly ref?: string;
  /** Of a systolic member, the diastolic member shown beside it (rule C6d), by its record's full name. */
  readonly pairedDiastolic?: string;
}

const ABSENT = "cascade:valueAbsentForReason";

/** The terms of a component that `ComponentShown` reads. */
const COMPONENT = [
  "cascade:testName",
  "cascade:testCode",
  "cascade:testCodeInOtherSystem",
  "cascade:resultValueText",
  "cascade:resultUnitText",
  "cascade:resultValueCode",
  "cascade:resultInterpretationCode",
  "cascade:resultQuantity",
  "cascade:resultRatioNumerator",
  "cascade:resultRatioDenominator",
  "cascade:resultValueRangeLow",
  "cascade:resultValueRangeHigh",
  "cascade:resultValueBoolean",
  "cascade:resultValueDateTime",
  "cascade:resultValueTimeOfDay",
];

/** What each property of a reaction gives of `ReactionShown`, by its key. */
const REACTION = {
  manifestationTexts: "cascade:reactionManifestationText",
  manifestationCodes: "cascade:reactionManifestationCode",
  manifestationCodesInOtherSystem:
    "cascade:reactionManifestationCodeInOtherSystem",
  severity: "cascade:reactionSeverity",
  severityCode: "cascade:reactionSeverityCode",
  onset: "cascade:onsetDate",
  description: "cascade:reactionDescription",
  notes: "cascade:addedNoteText",
  abatement: "cascade:abatementDate",
} as const;

/** The words and codes of what a reaction was to, and of how it got in, by the key of `ReactionShown`. */
const REACTION_CODED = {
  substance: saidAs("reactionSubstance"),
  exposureRoute: saidAs("reactionExposureRoute"),
};

/** Each property of a reference range `RangeShown` gives, by its key. */
const RANGE = {
  text: "cascade:referenceRangeText",
  typeCodes: "cascade:referenceRangeTypeCode",
  typeCodesInOtherSystem: "cascade:referenceRangeTypeCodeInOtherSystem",
  typeText: "cascade:referenceRangeTypeText",
  appliesToCodes: "cascade:referenceRangeAppliesToCode",
  appliesToCodesInOtherSystem:
    "cascade:referenceRangeAppliesToCodeInOtherSystem",
  appliesToTexts: "cascade:referenceRangeAppliesToText",
} as const;

/** The bounds and ages of a reference range, each a node `RangeShown` gives a value and a unit of, by key. */
const RANGE_BOUNDS = {
  low: ["cascade:referenceRangeLow", "low", "lowUnit"],
  high: ["cascade:referenceRangeHigh", "high", "highUnit"],
  ageLow: ["cascade:referenceRangeAgeLow", "ageLow", "ageLowUnit"],
  ageHigh: ["cascade:referenceRangeAgeHigh", "ageHigh", "ageHighUnit"],
} as const;

/** The properties a variant interpretation's two dates come from, by the key a member holds each under. */
const INTERPRETED = {
  issued: "dct:issued",
  effective: "cascade:variantInterpretationDate",
} as const;

/** The terms of a version that an allergy's reactions and its own severity come from. */
const REACTIONS = [
  "cascade:reaction",
  "cascade:severityStatedForAllergy",
  "cascade:severityCodeStatedForAllergy",
];

/** The terms `ExposureShown` gives, any of which a `fields` list asks it by. */
const EXPOSURE = [
  "cascade:medicationExposureStart",
  "cascade:medicationExposureStartBasis",
  "cascade:medicationExposureEnd",
  "cascade:medicationExposureEndBasis",
  "cascade:medicationExposureOngoing",
];

/** The terms a status reason comes from. */
const STATUS_REASON = [
  "cascade:statusReasonText",
  "cascade:statusReasonCode",
  "cascade:statusReasonCodeInOtherSystem",
];

/** The terms a dispense's type comes from. */
const DISPENSE_TYPE = [
  "cascade:dispenseTypeText",
  "cascade:dispenseTypeCode",
  "cascade:dispenseTypeCodeInOtherSystem",
];

/** The term that names a dispense's performer. */
const PERFORMER = "prov:wasAttributedTo";

/** The kinds whose members state why they have their status. */
const STATUS_REASONED = [
  "cascade:PrescribedOrReportedMedication",
  "cascade:MedicationDispense",
  "cascade:Vaccination",
  "cascade:MedicalProcedure",
];

/** The kinds whose members state structured dosages. */
const DOSED = [
  "cascade:PrescribedOrReportedMedication",
  "cascade:MedicationDispense",
];

/** Each value of a structured dosage `DosageShown` gives as its text, by its key. */
const DOSAGE_VALUES = {
  sequence: "cascade:dosageSequence",
  text: "cascade:dosageText",
  asNeededReasonText: "cascade:dosageAsNeededReasonText",
  timingCodeText: "cascade:dosageTimingCodeText",
  frequency: "cascade:dosageRepeatFrequency",
  frequencyMax: "cascade:dosageRepeatFrequencyMax",
  period: "cascade:dosageRepeatPeriod",
  periodMax: "cascade:dosageRepeatPeriodMax",
  periodUnit: "cascade:dosageRepeatPeriodUnit",
  offset: "cascade:dosageOffset",
  count: "cascade:dosageCount",
  countMax: "cascade:dosageCountMax",
  duration: "cascade:dosageDuration",
  durationMax: "cascade:dosageDurationMax",
  durationUnit: "cascade:dosageDurationUnit",
  siteText: "cascade:dosageSiteText",
  methodText: "cascade:dosageMethodText",
  patientInstructionText: "cascade:dosagePatientInstructionText",
} as const;

/** Each time of a structured dosage, by its key. */
const DOSAGE_TIMES = {
  boundsStart: "cascade:dosageBoundsPeriodStart",
  boundsEnd: "cascade:dosageBoundsPeriodEnd",
} as const;

/** Each value of a structured dosage it may state more than once, codes by their IRIs among them. */
const DOSAGE_LISTS = {
  whens: "cascade:dosageWhen",
  timesOfDay: "cascade:dosageTimeOfDay",
  daysOfWeek: "cascade:dosageDayOfWeek",
  additionalInstructionTexts: "cascade:dosageAdditionalInstructionText",
  asNeededReasonCodes: "cascade:dosageAsNeededReasonCode",
  doseRateTypeCodes: "cascade:dosageDoseRateTypeCode",
  timingCodes: "cascade:dosageTimingCode",
  routeCodes: "cascade:dosageRouteCode",
  siteCodes: "cascade:dosageSiteCode",
  methodCodes: "cascade:dosageMethodCode",
  additionalInstructionCodes: "cascade:dosageAdditionalInstructionCode",
} as const;

/** Each code of a structured dosage in a system with no IRI form, by its key. */
const DOSAGE_ELSEWHERE = {
  asNeededReasonCodesInOtherSystem:
    "cascade:dosageAsNeededReasonCodeInOtherSystem",
  doseRateTypeCodesInOtherSystem: "cascade:dosageDoseRateTypeCodeInOtherSystem",
  timingCodesInOtherSystem: "cascade:dosageTimingCodeInOtherSystem",
  routeCodesInOtherSystem: "cascade:dosageRouteCodeInOtherSystem",
  siteCodesInOtherSystem: "cascade:dosageSiteCodeInOtherSystem",
  methodCodesInOtherSystem: "cascade:dosageMethodCodeInOtherSystem",
  additionalInstructionCodesInOtherSystem:
    "cascade:dosageAdditionalInstructionCodeInOtherSystem",
} as const;

/** Each quantity of a structured dosage, by the key of its number. */
const DOSAGE_QUANTITIES = {
  dose: "cascade:dosageDoseQuantity",
  doseLow: "cascade:dosageDoseRangeLow",
  doseHigh: "cascade:dosageDoseRangeHigh",
  rate: "cascade:dosageRateQuantity",
  rateNumerator: "cascade:dosageRateRatioNumerator",
  rateDenominator: "cascade:dosageRateRatioDenominator",
  rateLow: "cascade:dosageRateRangeLow",
  rateHigh: "cascade:dosageRateRangeHigh",
  maxPerPeriodNumerator: "cascade:dosageMaxDosePerPeriodNumerator",
  maxPerPeriodDenominator: "cascade:dosageMaxDosePerPeriodDenominator",
  maxPerAdministration: "cascade:dosageMaxDosePerAdministration",
  maxPerLifetime: "cascade:dosageMaxDosePerLifetime",
  boundsDuration: "cascade:dosageBoundsDuration",
  boundsLow: "cascade:dosageBoundsRangeLow",
  boundsHigh: "cascade:dosageBoundsRangeHigh",
} as const;

/** The quantities whose comparator `DosageShown` gives: the ones FHIR lets carry one. */
const COMPARED = [
  "dose",
  "rateNumerator",
  "rateDenominator",
  "maxPerPeriodNumerator",
  "maxPerPeriodDenominator",
  "boundsDuration",
];

/** Every term `#dosagesOf` reads of a dosage's node. */
const DOSAGE_TERMS = [
  ...[
    DOSAGE_VALUES,
    DOSAGE_TIMES,
    DOSAGE_LISTS,
    DOSAGE_ELSEWHERE,
    DOSAGE_QUANTITIES,
  ].flatMap((terms) => Object.values<string>(terms)),
  "cascade:dosageAsNeeded",
  "cascade:dosageEvent",
  "cascade:paddedDateTime",
];

/** Where a time falls, for order alone: a time with no zone as though in UTC, and one not read comes last. */
function instant(time: string): number {
  const zoneless = time.includes("T") && !/(Z|[+-]\d\d:\d\d)$/.test(time);
  const at = Date.parse(zoneless ? `${time}Z` : time);
  return Number.isNaN(at) ? Infinity : at;
}

/** `include: report`: the report an entry's record is in, with the fields asked. */
export interface ReportShown {
  readonly id?: string;
  readonly ref?: string;
  readonly name: string | null;
  readonly status?: string;
  readonly date?: string;
  /** Present, as `true`, on an entry that says no, always with its `status` when it has one. */
  readonly negative?: true;
}

/** A component of a result that its source flagged other than normal (the vocabulary's cascade:showsFlaggedComponent, C6i). */
export interface FlaggedComponent {
  /** What it observed, as the source wrote it. */
  readonly name?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  /** Its own value, which the flags are of. */
  readonly value?: string;
  readonly unit?: string;
  readonly flag: string | readonly string[];
  /** What the flags mean (cascade:ResultFlagMeanings); left out when none does, and by a store not given the vocabulary's terms. */
  readonly flagMeaning?: string | readonly string[];
}

/** Why a result, or the component of it named, has no value, as its source said it (the vocabulary's C6g). */
export interface NoValueShown extends NotKnownShown {
  /** The component that has none; left out where the reason is the whole's. */
  readonly component?: PartNamed;
}

/** `include: results`: a result of a report, as its entry's row and `labResults` give it. */
export interface ResultIncluded extends ReportShown {
  /** What its records disagree on, as its entry's row lists it, asked for or not, when there is something. */
  readonly disagreements?: readonly DisagreementWord[];
  /** The words its sources gave for a flag, as its entry's row lists them, asked for or not. */
  readonly flagWords?: readonly string[];
  /** Each of its components that is flagged, as its entry's row lists them, asked for or not. */
  readonly flaggedComponents?: readonly FlaggedComponent[];
  /** Why it has no value, as its entry's row says it, asked for or not. */
  readonly notKnown?: readonly NoValueShown[];
  /** The result's kind word, as `kind` takes it (`lab-result`, `observation`). */
  readonly kind?: string;
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  /** What the flags mean, when asked for (the vocabulary's cascade:ResultFlagMeanings). */
  readonly flagMeaning?: string | readonly string[];
  /** The result's test code, as `labResults` gives it. */
  readonly code?: string;
  readonly rangeLow?: string;
  readonly rangeLowUnit?: string;
  readonly rangeHigh?: string;
  readonly rangeHighUnit?: string;
  readonly rangeText?: string;
  readonly rangeCount?: number;
}

/** `include: judgments`: a member of an entry and the judgments that name it, or a revision of it, and stand. */
export interface JudgedMember {
  readonly record: string;
  readonly ref?: string;
  /** As `record(id).judgments` lists them, those that stand alone, oldest first. */
  readonly judgments: readonly JudgmentRef[];
}

/** What the includes add to an entry. */
export interface Included {
  readonly lead?: LeadShown;
  readonly members?: readonly MemberIncluded[];
  readonly history?: Omit<MedicationHistory, "entry">;
  readonly from?: RecordFrom;
  /** Each member, the lead first, with the judgments that stand naming it. */
  readonly judgments?: readonly JudgedMember[];
  /** The newest report, by its date and then its entry's id, that names one of the entry's records; none when no report does. */
  readonly report?: ReportShown;
  /** The entries of the records the report names, by id, each once; left out when it names none. */
  readonly results?: readonly ResultIncluded[];
  /** The notes that stand about the entry's records, in the order they were said; left out when there are none. */
  readonly notes?: readonly NoteShown[];
}

interface Asked {
  readonly iri: string;
  readonly lead: string;
}

type Row = Record<string, unknown>;

/**
 * `statements` in the order of their predicate, then their object, the first of which the index already gives and the
 * second only for a predicate stated in more than one file: those runs are put in order, as a query's `ORDER BY` would.
 */
function inObjectOrder(statements: Row[]): Row[] {
  for (let from = 0; from < statements.length;) {
    let to = from + 1;
    const predicate = statements[from]?.["predicate"];
    while (
      to < statements.length &&
      statements[to]?.["predicate"] === predicate
    )
      to++;
    if (to - from > 1)
      statements.splice(
        from,
        to - from,
        ...statements
          .slice(from, to)
          .sort((a, b) =>
            byCodePoint(String(a["object"]), String(b["object"])),
          ),
      );
    from = to;
  }
  return statements;
}

/** The order SQLite sorts text in: by the bytes of its UTF-8, which is by code point. */
function byCodePoint(a: string, b: string): number {
  const [x, y] = [[...a], [...b]];
  for (let at = 0; at < Math.min(x.length, y.length); at++) {
    const [p, q] = [x[at]?.codePointAt(0) ?? 0, y[at]?.codePointAt(0) ?? 0];
    if (p !== q) return p - q;
  }
  return x.length - y.length;
}

/**
 * The joins `entries` and `entry` take by `include`: each is one query for every entry of the page, keyed by the page's
 * entries, never one for each, and gives what the existing read of the same name gives for each entry.
 */
export class Includes {
  readonly #facts;
  readonly #lead;
  readonly #leadSome;
  readonly #kinds;
  readonly #exposures;
  readonly #statements;
  readonly #statementsSome;
  readonly #labels;
  readonly #values;
  readonly #reportsOf;
  readonly #resultsOf;
  readonly #disagreements;
  readonly #rowRangesOf;
  readonly #notesOf;
  readonly #noteReader;
  readonly #judged;
  readonly #laboratory: Laboratory;
  readonly #details: ResultDetails;
  readonly #lacking;

  constructor(
    readonly db: Database,
    private readonly reads: Reads,
    private readonly references: ShortReferences,
    private readonly meanings?: Meanings,
  ) {
    this.#facts = new Facts(db);
    this.#laboratory = new Laboratory(db, new TableRows(db));
    this.#details = new ResultDetails(db, references, (subjects, only) =>
      this.#statementsOf(subjects, only),
    );
    this.#values = valuesManyReader(db);
    const lead = (some: boolean) =>
      db.prepare(
        `SELECT entry.iri AS entry, said.predicate, said.object, said.datatype, said.lang
         FROM json_each(?) wanted
         CROSS JOIN entry ON entry.iri = wanted.value
         CROSS JOIN current ON current.record = entry.lead
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = current.version
           ${some ? "AND +said.predicate IN (SELECT value FROM json_each(?))" : ""}`,
      );
    this.#lead = lead(false);
    this.#leadSome = lead(true);
    this.#kinds = db.prepare(
      "SELECT iri, kind FROM json_each(?) wanted CROSS JOIN record ON record.iri = wanted.value",
    );
    // The read leaves out a negative member, a proposal and one not taken (L5); the table keeps them, since the
    // matcher compares them.
    this.#exposures = db.prepare(
      `SELECT medication.record, medication.exposure_start, medication.exposure_start_basis,
              medication.exposure_end, medication.exposure_end_basis, medication.ongoing
       FROM json_each(?) wanted
       CROSS JOIN medication ON medication.record = wanted.value
       CROSS JOIN current ON current.record = medication.record
       WHERE medication.exposure_start IS NOT NULL
         AND medication.lifecycle <> 'cascade:MedicationNotTaken'
         AND NOT ${statesNegative("current.version", "'cascade:PrescribedOrReportedMedication'")}
         AND NOT ${statesProposal("current.version")}`,
    );
    const statements = (some: boolean) =>
      db.prepare(
        `SELECT said.subject, said.predicate, said.object, said.datatype, said.lang
         FROM json_each(?) wanted
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
           ${some ? "AND +said.predicate IN (SELECT value FROM json_each(?))" : ""}`,
      );
    this.#statements = statements(false);
    this.#statementsSome = statements(true);
    // `CROSS JOIN` keeps the page's entries first, as `EntryCalls#codesOf` does. A report's results are the entries of
    // the records its lead's current version links; a result's reports are those whose lead's current version links one
    // of its records, found by the link's value.
    this.#reportsOf = db.prepare(
      `SELECT wanted.value AS result, report.iri, report.name, report.status, report.date, report.negative
       FROM json_each(?) wanted
       CROSS JOIN entry_member own ON own.entry = wanted.value
       CROSS JOIN other link INDEXED BY other_value ON link.predicate = '${HAS_RESULT}' AND link.object = own.record
       CROSS JOIN current ON current.version = link.subject
       CROSS JOIN entry_member filed ON filed.record = current.record
       CROSS JOIN entry report ON report.iri = filed.entry AND report.lead = current.record
         AND report.kind = 'cascade:DiagnosticReport'
       ORDER BY wanted.value, COALESCE(report.date_key, '') DESC, report.iri DESC`,
    );
    // The nodes of the row ranges (cascade:rowRange) of the page's entries.
    this.#rowRangesOf = db.prepare(
      `SELECT entry.range_node AS node FROM json_each(?) wanted
       CROSS JOIN entry ON entry.iri = wanted.value
       WHERE entry.range_node IS NOT NULL`,
    );
    this.#disagreements = new Disagreements(db);
    this.#resultsOf = db.prepare(
      `SELECT DISTINCT wanted.value AS report, result.iri, result.kind, result.name, result.status, result.date, result.negative, result.result_value,
              result.result_unit, result.result_flag, result.result_flag_words, result.result_components, result.result_reasons, result.range_low, result.range_low_unit, result.range_high,
              result.range_high_unit, result.range_text, result.range_count,
              (SELECT MIN(code.object) FROM current lead
               CROSS JOIN other code INDEXED BY other_subject ON code.subject = lead.version AND code.predicate = 'cascade:testCode'
               WHERE lead.record = result.lead) AS code
       FROM json_each(?) wanted
       CROSS JOIN entry report ON report.iri = wanted.value AND report.kind = 'cascade:DiagnosticReport'
       CROSS JOIN current ON current.record = report.lead
       CROSS JOIN other link INDEXED BY other_subject ON link.subject = current.version AND link.predicate = '${HAS_RESULT}'
       CROSS JOIN entry_member member ON member.record = link.object
       CROSS JOIN entry result ON result.iri = member.entry
       ORDER BY wanted.value, result.iri`,
    );
    // The notes about an entry's records that nothing has taken back, each with what it says, from the page's entries
    // and the index on what a note targets. A note is a Web Annotation, so no table holds it: `other` does.
    this.#notesOf = db.prepare(
      `WITH found (entry, note) AS (
         SELECT DISTINCT wanted.value, target.subject
         FROM json_each(?) wanted
         CROSS JOIN entry_member member ON member.entry = wanted.value
         CROSS JOIN other target INDEXED BY other_value ON target.predicate = 'oa:hasTarget' AND target.object = member.record
         WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = target.subject AND class = 'oa:Annotation')
           AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = target.subject))
       SELECT found.entry, found.note, ${NOTE_COLUMNS}
       FROM found
       ORDER BY found.entry, found.note`,
    );
    this.#noteReader = new NoteReader(db, references);
    // Each member of the page's entries, the lead first, with each judgment naming it or a revision of it that stands
    // (none taken back: the derived `taken_back`), and the members of each, by the index on a judgment's members.
    this.#judged = db.prepare(
      `WITH asked (entry, record, lead) AS (
         SELECT member.entry, member.record, member.record = entry.lead
         FROM json_each(?) wanted
         CROSS JOIN entry ON entry.iri = wanted.value
         CROSS JOIN entry_member member ON member.entry = entry.iri),
       named (entry, record, judgment) AS (
         SELECT asked.entry, asked.record, said.judgment
         FROM asked CROSS JOIN judgment_member said ON said.member = asked.record
         UNION
         SELECT asked.entry, asked.record, said.judgment
         FROM asked CROSS JOIN revision ON revision.record = asked.record
         CROSS JOIN judgment_member said ON said.member = revision.iri)
       SELECT asked.entry, asked.record, j.iri, j.verdict, j.attributed_to, j.generated_at, j.from_member, j.earlier_member,
              (SELECT json_group_array(each.member) FROM judgment_member each WHERE each.judgment = j.iri) AS members
       FROM asked
       LEFT JOIN named ON named.entry = asked.entry AND named.record = asked.record
       LEFT JOIN judgment j ON j.iri = named.judgment
         AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = j.iri)
       ORDER BY asked.entry, asked.lead DESC, asked.record, j.generated_at_instant, j.iri`,
    );
    // A label is in the table of what it names (an activity, an agent) or else in `other`.
    this.#lacking = db.prepare(
      "SELECT value FROM json_each(?) WHERE value NOT IN (SELECT iri FROM record)",
    );
    this.#labels = db.prepare(
      `SELECT wanted.value AS thing,
              COALESCE((SELECT label FROM activity WHERE iri = wanted.value), (SELECT label FROM agent WHERE iri = wanted.value),
                (SELECT object FROM other INDEXED BY other_subject WHERE subject = wanted.value AND predicate = 'rdfs:label'
                 ORDER BY object LIMIT 1)) AS label
       FROM json_each(?) wanted`,
    );
  }

  /** What each of `include` adds to each of `entries`, by entry. */
  of(entries: readonly Asked[], include: IncludesAsked): Map<string, Included> {
    const found = new Map<string, Included>(
      entries.map(({ iri }) => [iri, {}]),
    );
    if (include.names.length === 0 || entries.length === 0) return found;
    const add = (iri: string, more: Included): void => {
      found.set(iri, { ...found.get(iri), ...more });
    };
    const asked = entries.map(({ iri }) => iri);
    if (include.names.includes("lead"))
      for (const [entry, lead] of this.#leads(
        entries,
        include.fields.get("lead"),
      ))
        add(entry, { lead });
    const members = include.names.includes("members")
      ? this.#members(
          entries,
          include.names.includes("from"),
          include.fields.get("members"),
          include.fields.get("from"),
        )
      : undefined;
    if (members !== undefined)
      for (const [entry, shown] of members) add(entry, { members: shown });
    if (include.names.includes("history"))
      for (const [entry, history] of this.#facts.historyOf(asked)) {
        add(short(entry), {
          history: Object.fromEntries(
            Object.entries(history).filter(([key]) => key !== "entry"),
          ) as Omit<MedicationHistory, "entry">,
        });
      }
    if (include.names.includes("judgments"))
      for (const [entry, judgments] of this.#judgedOf(asked))
        add(entry, { judgments });
    if (include.names.includes("report"))
      for (const [entry, report] of this.#reports(
        asked,
        include.fields.get("report") ?? REPORT_DEFAULT,
      ))
        add(entry, { report });
    if (include.names.includes("results"))
      for (const [entry, results] of this.#results(
        asked,
        include.fields.get("results") ?? RESULT_DEFAULT,
      ))
        add(entry, { results });
    if (include.names.includes("notes"))
      for (const [entry, notes] of this.#notes(
        asked,
        include.fields.get("notes") ?? NOTE_DEFAULT,
      ))
        add(entry, { notes });
    if (include.names.includes("from") && members === undefined) {
      const from = this.#facts.recordsFrom(
        entries.map(({ lead }) => lead),
        undefined,
        include.fields.get("from"),
      );
      for (const { iri, lead } of entries) {
        const shown = from.get(lead);
        if (shown !== undefined) add(iri, { from: shown });
      }
    }
    return found;
  }

  /** Each entry's members with the judgments that stand naming them, in one query and one for the references. */
  #judgedOf(entries: readonly string[]): Map<string, JudgedMember[]> {
    const rows = this.#judged.all(JSON.stringify(entries));
    const membersOf = (row: Row): string[] =>
      row["iri"] === null || row["iri"] === undefined
        ? []
        : (JSON.parse(String(row["members"])) as string[]).map(long).sort();
    const optional = (row: Row, column: string): string | undefined =>
      row[column] === null || row[column] === undefined
        ? undefined
        : long(String(row[column]));
    const references = this.references.ofMany(
      rows.flatMap((row) => [
        long(String(row["record"])),
        ...[row["iri"], row["from_member"], row["earlier_member"]].flatMap(
          (each) =>
            each === null || each === undefined ? [] : [long(String(each))],
        ),
        ...membersOf(row),
      ]),
    );
    const refOf = (key: string, name: string | undefined) =>
      name === undefined ? {} : refd(key, references.get(name));
    const found = new Map<string, JudgedMember[]>();
    for (const row of rows) {
      const entry = String(row["entry"]);
      const record = long(String(row["record"]));
      let members = found.get(entry);
      if (members === undefined) found.set(entry, (members = []));
      let member = members.at(-1);
      if (member?.record !== record) {
        member = { record, ...refOf("ref", record), judgments: [] };
        members.push(member);
      }
      if (row["iri"] === null || row["iri"] === undefined) continue;
      const id = long(String(row["iri"]));
      const from = optional(row, "from_member");
      const earlier = optional(row, "earlier_member");
      const refs = membersOf(row).map((each) => references.get(each));
      (member.judgments as JudgmentRef[]).push({
        id,
        ...refOf("ref", id),
        verdict: optional(row, "verdict") ?? null,
        by: optional(row, "attributed_to") ?? null,
        at:
          row["generated_at"] === null || row["generated_at"] === undefined
            ? null
            : String(row["generated_at"]),
        stands: true,
        ...(from === undefined ? {} : { from, ...refOf("fromRef", from) }),
        ...(earlier === undefined
          ? {}
          : { earlier, ...refOf("earlierRef", earlier) }),
        ...(refs.length > 0 && refs.every((each) => each !== undefined)
          ? { members: refs as string[] }
          : {}),
      });
    }
    return found;
  }

  /** The newest report, by its date and then its entry's id, of each entry that a report names, in one query and one for the references. */
  #reports(
    entries: readonly string[],
    words: readonly string[],
  ): Map<string, ReportShown> {
    const first = new Map<string, Row>();
    for (const row of this.#reportsOf.all(JSON.stringify(entries)))
      if (!first.has(String(row["result"])))
        first.set(String(row["result"]), row);
    const references = this.references.ofMany(
      [...first.values()].map((row) => String(row["iri"])),
    );
    return new Map(
      [...first].map(([result, row]) => [
        result,
        shownOf(row, words, references, new Map()),
      ]),
    );
  }

  /** The entries each report names, by report, in one query and one for the references. */
  #results(
    entries: readonly string[],
    words: readonly string[],
  ): Map<string, ResultIncluded[]> {
    const rows = this.#resultsOf.all(JSON.stringify(entries));
    if (rows.length === 0) return new Map();
    const references = this.references.ofMany(
      rows.map((row) => String(row["iri"])),
    );
    const disagreements = this.#disagreements.wordsOf(
      [...new Set(rows.map((row) => String(row["iri"])))],
      true,
    );
    const found = new Map<string, ResultIncluded[]>();
    if (words.includes("flagMeaning") && this.meanings === undefined)
      throw new Error(
        "flagMeaning needs the vocabulary's terms, which this store was not given",
      );
    for (const row of rows) {
      const report = String(row["report"]);
      let each = found.get(report);
      if (each === undefined) found.set(report, (each = []));
      const disagree = disagreements.get(String(row["iri"]));
      each.push({
        ...shownOf(
          row,
          words,
          references,
          resultOf(row, this.meanings),
          text(row["code"]),
        ),
        ...(disagree === undefined ? {} : { disagreements: disagree }),
        ...flagWordsOf(row),
        ...flaggedComponentsOf(row, this.meanings),
        ...noValueOf(row, this.meanings),
      });
    }
    return found;
  }

  /** The notes that stand about each entry's records, in one query, one for their drafters and one for the references. */
  #notes(
    entries: readonly string[],
    words: readonly string[],
  ): Map<string, NoteShown[]> {
    // By the instant each note states, in UTC as the store orders every date (`dateKey`), a note that states none first, then
    // by its name: the text of a time would put 09:00Z before 10:00+02:00.
    const rows = this.#notesOf
      .all(JSON.stringify(entries))
      .map((row) => ({ row, key: keyOf(row["at"]) }))
      .sort(
        (a, b) =>
          compared(String(a.row["entry"]), String(b.row["entry"])) ||
          compared(a.key, b.key) ||
          compared(String(a.row["note"]), String(b.row["note"])),
      )
      .map(({ row }) => row);
    const found = new Map<string, NoteShown[]>();
    const shown = this.#noteReader.shown(rows, words);
    rows.forEach((row, at) => {
      const entry = String(row["entry"]);
      let each = found.get(entry);
      if (each === undefined) found.set(entry, (each = []));
      each.push((shown[at] as (typeof shown)[number]).shown);
    });
    return found;
  }

  #leads(
    entries: readonly Asked[],
    only: readonly string[] | undefined,
  ): Map<string, LeadShown> {
    const rows = new Map<string, Row[]>();
    const wanted = JSON.stringify(entries.map(({ iri }) => iri));
    for (const row of only === undefined
      ? this.#lead.all(wanted)
      : this.#leadSome.all(wanted, JSON.stringify(only))) {
      const entry = String(row["entry"]);
      let each = rows.get(entry);
      if (each === undefined) rows.set(entry, (each = []));
      each.push(row);
    }
    const statements = new Map<string, LeadStatementShown[]>();
    for (const [entry, each] of rows)
      statements.set(
        entry,
        inObjectOrder(each).map((row) => {
          const literal = !isNode(row);
          return {
            predicate: long(String(row["predicate"])),
            value: literal
              ? String(row["object"])
              : long(String(row["object"])),
            literal,
          };
        }),
      );
    return new Map(
      entries.map(({ iri, lead }) => [
        iri,
        { record: long(lead), statements: statements.get(iri) ?? [] },
      ]),
    );
  }

  #members(
    asked: readonly Asked[],
    withFrom: boolean,
    only: readonly string[] | undefined,
    fromOnly?: readonly string[],
  ): Map<string, MemberIncluded[]> {
    const lead = new Map(asked.map(({ iri, lead }) => [iri, lead]));
    const members = this.reads.membersOfMany(asked.map(({ iri }) => iri));
    const all = [...members.values()].flat();
    const records = all.map(({ record }) => record);
    const versions = all.flatMap(({ version }) =>
      version === null ? [] : [version],
    );
    const kindOf = new Map(
      this.#kinds
        .all(JSON.stringify(records))
        .map((row) => [String(row["iri"]), String(row["kind"])]),
    );
    const values = this.#values(
      all.flatMap(({ record, version }) => {
        const kind = kindOf.get(record);
        return version === null || kind === undefined
          ? []
          : [{ kind, version }];
      }),
    );
    const references = this.references.ofMany([...records, ...versions]);
    const facts = this.#factsOf(versions, only);
    // With `fields`, a member holds only the statements of the terms asked: its dosages with them or not at all.
    const dosages = this.#dosagesOf(
      only !== undefined && !only.includes("cascade:structuredDosage")
        ? []
        : all.flatMap(({ record, version }) =>
            version === null || !DOSED.includes(kindOf.get(record) ?? "")
              ? []
              : [version],
          ),
    );
    // With `fields`, a member holds its exposure, status reason and dispense's type and performer only when asked.
    const isAsked = (terms: readonly string[]) =>
      only === undefined || only.some((term) => terms.includes(term));
    const exposures = this.#exposuresOf(
      isAsked(EXPOSURE)
        ? records.filter(
            (record) =>
              kindOf.get(record) === "cascade:PrescribedOrReportedMedication",
          )
        : [],
    );
    const stated = this.#stated(
      all.flatMap(({ record, version }) =>
        version === null || !STATUS_REASONED.includes(kindOf.get(record) ?? "")
          ? []
          : [version],
      ),
      [
        ...(isAsked(STATUS_REASON) ? STATUS_REASON : []),
        ...(isAsked(DISPENSE_TYPE) ? DISPENSE_TYPE : []),
        ...(isAsked([PERFORMER]) ? [PERFORMER] : []),
      ],
      new Set(
        all.flatMap(({ record, version }) =>
          version !== null &&
          kindOf.get(record) === "cascade:MedicationDispense"
            ? [version]
            : [],
        ),
      ),
    );
    const interpreted = this.#statementsOf(
      all.flatMap(({ record, version }) =>
        version === null ||
        kindOf.get(record) !== "cascade:VariantInterpretation"
          ? []
          : [version],
      ),
      Object.values(INTERPRETED).filter((property) => isAsked([property])),
    );
    const datesOf = (version: string): { [key: string]: string } =>
      Object.fromEntries(
        Object.entries(INTERPRETED).flatMap(([key, property]) => {
          const said = interpreted
            .get(version)
            ?.find((row) => row["predicate"] === property);
          return said === undefined ? [] : [[key, String(said["object"])]];
        }),
      );
    // With `fields`, a member holds the reactions and the severity stated for the allergy only with a term of them asked.
    const reactions = this.#reactionsOf(
      only !== undefined && !only.some((term) => REACTIONS.includes(term))
        ? []
        : all.flatMap(({ record, version }) =>
            version === null ||
            kindOf.get(record) !== "cascade:AllergyOrIntolerance"
              ? []
              : [version],
          ),
    );
    // With `fields`, a member holds its ranges only with the term of them asked.
    const ranges = this.#rangesOf(
      only !== undefined && !only.includes("cascade:referenceRange")
        ? []
        : all.flatMap(({ record, version }) =>
            version === null || !isResult(kindOf.get(record)) ? [] : [version],
          ),
      asked.map(({ iri }) => iri),
    );
    // With `fields`, a member holds its components and its panel's members only with the term of them asked.
    const results = all.flatMap(({ record, version }) =>
      version === null || !isResult(kindOf.get(record)) ? [] : [version],
    );
    const asks = (term: string) => only === undefined || only.includes(term);
    const pairs = new Map(
      new BloodPressure(this.db)
        .of(asks("cascade:component") || asks(HAS_RESULT) ? results : [])
        .map(({ systolic, diastolic }) => [systolic, diastolic]),
    );
    const components = this.#componentsOf(
      asks("cascade:component") ? results : [],
      pairs,
    );
    const laboratory = this.#laboratory.of(asked.map(({ iri }) => iri));
    // With `fields`, a member holds each of these only with a term of it asked.
    const described = all.flatMap(({ record, version }) => {
      const kind = kindOf.get(record) ?? "";
      return version === null
        ? []
        : [{ record, version, kind, result: isResult(kind) }];
    });
    const details = this.#details.of(described, asks);
    const more = recordDetails(
      described,
      asks,
      (subjects, of) => this.#statementsOf(subjects, of),
      this.references,
    );
    const statementsOf = (
      subjects: readonly string[],
      of?: readonly string[],
    ) => this.#statementsOf(subjects, of);
    const medications = medicationDetails(described, asks, statementsOf);
    const documents = documentDetails(
      this.db,
      described,
      asks,
      statementsOf,
      this.references,
    );
    const families = familyDetails(
      described,
      asks,
      statementsOf,
      this.meanings,
    );
    const notKnown = this.#notKnownOf(asks(ABSENT) ? results : []);
    const participation = participationDetails(
      this.db,
      described,
      asks,
      statementsOf,
      this.references,
      this.meanings,
    );
    const panels = this.#panelMembersOf(asks(HAS_RESULT) ? results : [], pairs);
    const from = withFrom
      ? this.#facts.recordsFrom(
          records,
          new Map(
            [...values].map(([version, said]) => [version, said?.name ?? null]),
          ),
          fromOnly,
        )
      : undefined;
    return new Map(
      [...members].map(([entry, each]) => [
        entry,
        each.map((member): MemberIncluded => {
          const said =
            member.version === null ? undefined : values.get(member.version);
          const ref = references.get(member.record);
          const versionRef =
            member.version === null
              ? undefined
              : references.get(member.version);
          const shown = from?.get(member.record);
          const answer = laboratory.get(entry)?.get(member.record);
          return {
            ...member,
            ...(ref === undefined ? {} : { ref }),
            ...(versionRef === undefined ? {} : { versionRef }),
            lead: member.record === lead.get(entry),
            name: said?.name ?? null,
            status: said?.status ?? null,
            fields:
              member.version === null ? [] : (facts.get(member.version) ?? []),
            ...(shown === undefined ? {} : { from: shown }),
            ...(member.version === null || !dosages.has(member.version)
              ? {}
              : { dosages: dosages.get(member.version) }),
            ...(exposures.has(member.record)
              ? { exposure: exposures.get(member.record) }
              : {}),
            ...(member.version === null ? {} : stated.get(member.version)),
            ...(member.version === null ? {} : datesOf(member.version)),
            ...(member.version === null || !ranges.has(member.version)
              ? {}
              : { ranges: ranges.get(member.version) }),
            ...(member.version === null || !components.has(member.version)
              ? {}
              : { components: components.get(member.version) }),
            ...(member.version === null ? {} : notKnown.get(member.version)),
            ...(member.version === null || !panels.has(member.version)
              ? {}
              : { members: panels.get(member.version) }),
            ...(member.version === null ? {} : reactions.get(member.version)),
            ...(answer === undefined ? {} : { laboratory: answer }),
            ...(member.version === null ? {} : details.get(member.version)),
            ...(member.version === null ? {} : more.get(member.version)),
            ...(member.version === null ? {} : medications.get(member.version)),
            ...(member.version === null ? {} : documents.get(member.version)),
            ...(member.version === null ? {} : families.get(member.version)),
            ...(member.version === null
              ? {}
              : participation.members.get(member.version)),
            ...substitutionOf(
              member.version,
              medications,
              participation.responsible,
            ),
          };
        }),
      ]),
    );
  }

  /**
   * Every value each of `versions` states, as `facts` gives them: each statement of the version, and each statement of a
   * node one of those links to and of the nodes nested under it, under the links' names; one query for the statements,
   * one for each depth of nodes and one for the labels. Given `only`, the statements of the version that state those
   * properties alone, and of the nodes they link to.
   */
  #factsOf(
    versions: readonly string[],
    only: readonly string[] | undefined,
  ): Map<string, MemberFact[]> {
    const found = new Map<string, MemberFact[]>();
    if (versions.length === 0) return found;
    const said = this.#statementsOf(versions, only);
    const nodes = new Set<string>();
    for (const version of versions)
      for (const each of said.get(version) ?? [])
        if (isNode(each) && objectOf(each) !== version)
          nodes.add(String(each["object"]));
    // One query for each depth of nodes under nodes: a version's dosages, then the dose quantity and padded times under
    // them; a depth with no nested node asks nothing more.
    const under = new Map<string, Row[]>();
    for (let level = [...nodes]; level.length > 0;) {
      const found = this.#statementsOf(level);
      const next: string[] = [];
      for (const node of level) {
        const rows = found.get(node) ?? [];
        under.set(node, rows);
        for (const each of rows)
          if (nestedUnder(node, each)) next.push(String(each["object"]));
      }
      level = next;
    }
    const things = new Set<string>();
    for (const each of [...said.values(), ...under.values()].flat())
      if (isNode(each)) things.add(String(each["object"]));
    const named = [...said.values()]
      .flat()
      .filter((each) => NOT_HELD.has(String(each["predicate"])) && isNode(each))
      .map((each) => String(each["object"]));
    const lacking = new Set(
      named.length === 0
        ? []
        : this.#lacking
            .all(JSON.stringify(named))
            .map((row) => String(row["value"])),
    );
    const labels = new Map<string, string>();
    if (things.size > 0)
      for (const row of this.#labels.all(JSON.stringify([...things])))
        if (row["label"] !== null && row["label"] !== undefined)
          labels.set(String(row["thing"]), String(row["label"]));
    const valued = (each: Row): { value: string; valueLabel?: string } => {
      const value = objectOf(each);
      const label = !isNode(each)
        ? undefined
        : ((lacking.has(String(each["object"]))
            ? NOT_HELD.get(String(each["predicate"]))
            : undefined) ?? labels.get(String(each["object"])));
      return label === undefined ? { value } : { value, valueLabel: label };
    };
    const local = (field: string) => field.split(/[#/]/).pop() ?? field;
    const on = (node: string, part: string, facts: MemberFact[]): void => {
      for (const inner of under.get(node) ?? []) {
        const field = long(String(inner["predicate"]));
        if (nestedUnder(node, inner))
          on(String(inner["object"]), `${part}/${local(field)}`, facts);
        else facts.push({ field, ...valued(inner), part, node });
      }
    };
    for (const version of versions) {
      const facts: MemberFact[] = [];
      for (const each of said.get(version) ?? []) {
        const field = long(String(each["predicate"]));
        facts.push({ field, ...valued(each) });
        if (!isNode(each) || objectOf(each) === version) continue;
        on(String(each["object"]), local(field), facts);
      }
      found.set(version, facts);
    }
    return found;
  }

  /** Each of `records`' exposure (`ExposureShown`), by record, from the `medication` table: one query for all. */
  #exposuresOf(records: readonly string[]): Map<string, ExposureShown> {
    const found = new Map<string, ExposureShown>();
    if (records.length === 0) return found;
    for (const row of this.#exposures.all(JSON.stringify(records))) {
      const end = row["exposure_end"];
      found.set(String(row["record"]), {
        start: String(row["exposure_start"]),
        startBasis: String(row["exposure_start_basis"]) as ExposureStartBasis,
        ...(end === null || end === undefined
          ? {}
          : {
              end: String(end),
              endBasis: String(row["exposure_end_basis"]) as ExposureEndBasis,
            }),
        ...(row["ongoing"] === 1 ? { ongoing: true as const } : {}),
      });
    }
    return found;
  }

  /**
   * Each of `versions`' status reason, and of a dispense (`dispensed`) its type and performer, by version: one query for
   * all of them, and none when no term is asked.
   */
  #stated(
    versions: readonly string[],
    terms: readonly string[],
    dispensed: ReadonlySet<string>,
  ): Map<
    string,
    Pick<MemberIncluded, "statusReason" | "dispenseType" | "performer">
  > {
    const found = new Map<
      string,
      Pick<MemberIncluded, "statusReason" | "dispenseType" | "performer">
    >();
    if (terms.length === 0) return found;
    for (const [version, rows] of this.#statementsOf(versions, terms)) {
      const all = (term: string) =>
        rows.filter((each) => each["predicate"] === term);
      const texts = (term: string) => all(term).map(objectOf).sort(compared);
      const codes = (term: string) =>
        all(term).filter(isNode).map(objectOf).sort(compared);
      const elsewhere = (term: string): CodeInOtherSystem[] =>
        all(term)
          .map((each) => ({
            system: long(String(each["datatype"])),
            code: String(each["object"]),
          }))
          .sort((a, b) =>
            compared(`${a.system} ${a.code}`, `${b.system} ${b.code}`),
          );
      const coded = <K extends string>(
        list: readonly unknown[],
        key: K,
        value: unknown,
      ) => (list.length === 0 ? {} : { [key]: value });
      const [text, code, other] = STATUS_REASON as [string, string, string];
      const reason: StatusReasonShown = {
        ...coded(texts(text), "texts", texts(text)),
        ...coded(codes(code), "codes", codes(code)),
        ...coded(elsewhere(other), "codesInOtherSystem", elsewhere(other)),
      };
      const [typeText, typeCode, typeOther] = DISPENSE_TYPE as [
        string,
        string,
        string,
      ];
      const [words] = texts(typeText);
      const type: DispenseTypeShown = {
        ...(words === undefined ? {} : { text: words }),
        ...coded(codes(typeCode), "codes", codes(typeCode)),
        ...coded(
          elsewhere(typeOther),
          "codesInOtherSystem",
          elsewhere(typeOther),
        ),
      };
      const [performer] = dispensed.has(version) ? codes(PERFORMER) : [];
      const shown = {
        ...(Object.keys(reason).length === 0 ? {} : { statusReason: reason }),
        ...(!dispensed.has(version) || Object.keys(type).length === 0
          ? {}
          : { dispenseType: type }),
        ...(performer === undefined ? {} : { performer }),
      };
      if (Object.keys(shown).length > 0) found.set(version, shown);
    }
    return found;
  }

  /**
   * Each of `versions`' structured dosages (`DosageShown`), by version: three queries for all of them. By sequence where
   * each states one, else by the start of their bounds where each does, else by their nodes' names, which is no order a
   * reader may take for one.
   */
  #dosagesOf(versions: readonly string[]): Map<string, DosageShown[]> {
    const found = new Map<string, DosageShown[]>();
    const all = (rows: readonly Row[], term: string) =>
      rows.filter((each) => each["predicate"] === term);
    const own = this.#statementsOf(versions, ["cascade:structuredDosage"]);
    const linked = (version: string) =>
      nodesOf(own.get(version) ?? [], "cascade:structuredDosage");
    const dosages = this.#statementsOf(versions.flatMap(linked), DOSAGE_TERMS);
    const nested = this.#statementsOf(
      [...dosages.values()].flatMap((rows) =>
        [...Object.values(DOSAGE_QUANTITIES), "cascade:paddedDateTime"].flatMap(
          (term) => nodesOf(rows, term),
        ),
      ),
    );
    const shownOf = (node: string): DosageShown => {
      const said = dosages.get(node) ?? [];
      const shown: Record<string, unknown> = {};
      const put = (key: string, values: readonly unknown[]) => {
        if (values.length > 0) shown[key] = values;
      };
      const first = (rows: readonly Row[], key: string, term: string) => {
        const [one] = all(rows, term);
        if (one !== undefined) shown[key] = objectOf(one);
      };
      // A time written short of the second is held padded: its own node keeps it as written.
      const time = (term: string, held: Row): string => {
        for (const padded of nodesOf(said, "cascade:paddedDateTime")) {
          const rows = nested.get(padded) ?? [];
          const [about] = all(rows, "cascade:paddedDateTimeProperty");
          const [written] = all(rows, "cascade:timeAsWritten");
          if (about && written && objectOf(about) === long(term))
            return objectOf(written);
        }
        return objectOf(held);
      };
      for (const [key, term] of Object.entries(DOSAGE_VALUES))
        first(said, key, term);
      for (const [key, term] of Object.entries(DOSAGE_TIMES)) {
        const [held] = all(said, term);
        if (held !== undefined) shown[key] = time(term, held);
      }
      const [asNeeded] = all(said, "cascade:dosageAsNeeded");
      if (asNeeded !== undefined)
        shown["asNeeded"] = ["true", "1"].includes(objectOf(asNeeded));
      // A dosage with more than one event states none padded.
      put(
        "events",
        all(said, "cascade:dosageEvent")
          .map((held, _, events) =>
            events.length === 1
              ? time("cascade:dosageEvent", held)
              : objectOf(held),
          )
          .sort(compared),
      );
      for (const [key, term] of Object.entries(DOSAGE_LISTS))
        put(key, all(said, term).map(objectOf).sort(compared));
      for (const [key, term] of Object.entries(DOSAGE_ELSEWHERE))
        put(
          key,
          all(said, term)
            .map((each) => ({
              system: long(String(each["datatype"])),
              code: String(each["object"]),
            }))
            .sort((a, b) =>
              compared(`${a.system} ${a.code}`, `${b.system} ${b.code}`),
            ),
        );
      for (const [key, term] of Object.entries(DOSAGE_QUANTITIES)) {
        const [link] = nodesOf(said, term);
        const inside = nested.get(link ?? "") ?? [];
        first(inside, key, "cascade:writtenValue");
        first(inside, `${key}Unit`, "cascade:ucumUnit");
        first(inside, `${key}UnitText`, "cascade:unitText");
        if (COMPARED.includes(key))
          first(inside, `${key}Comparator`, "cascade:quantityComparator");
      }
      return shown;
    };
    // By what every one of them states, else left by their nodes' names, as `linked` gives them.
    const ordered = (nodes: string[]): string[] => {
      for (const [term, place] of [
        ["cascade:dosageSequence", Number],
        ["cascade:dosageBoundsPeriodStart", instant],
      ] as const) {
        const at = nodes.flatMap((node) => {
          const [held] = all(dosages.get(node) ?? [], term);
          return held ? [{ node, at: place(objectOf(held)) }] : [];
        });
        if (at.length === nodes.length)
          return at
            .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
            .map(({ node }) => node);
      }
      return nodes;
    };
    for (const version of versions) {
      const shown = ordered(linked(version)).map(shownOf);
      if (shown.length > 0) found.set(version, shown);
    }
    return found;
  }

  /** What each of `subjects`, versions of results or components of one, says it does not give and why, by subject. */
  #notKnownOf(
    subjects: readonly string[],
  ): Map<string, { readonly notKnown: readonly NotKnownShown[] }> {
    const said = this.#statementsOf(subjects, [ABSENT]);
    const absent = this.#statementsOf(
      [...said.values()].flatMap((rows) => nodesOf(rows, ABSENT)),
    );
    return new Map(
      [...said].flatMap(([subject, rows]) => {
        const notKnown = notKnownOf(rows, absent, this.meanings);
        return notKnown.length === 0 ? [] : [[subject, { notKnown }] as const];
      }),
    );
  }

  /**
   * Each of `versions`' components (`ComponentShown`), by version, in the order of their nodes' names: one query for the
   * versions' links, one for every component's statements, one for the nodes of their quantities and one more for their
   * ranges, none of them for a page whose versions state no component.
   */
  #componentsOf(
    versions: readonly string[],
    pairs: ReadonlyMap<string, string>,
  ): Map<string, ComponentShown[]> {
    const found = new Map<string, ComponentShown[]>();
    const own = this.#statementsOf(versions, ["cascade:component"]);
    const links = (version: string): string[] =>
      (own.get(version) ?? [])
        .filter((each) => isNode(each))
        .map((each) => String(each["object"]))
        .sort(compared);
    const nodes = versions.flatMap(links);
    if (nodes.length === 0) return found;
    const stated = this.#statementsOf(nodes, COMPONENT);
    const linked = (node: string, term: string): string[] =>
      (stated.get(node) ?? [])
        .filter((each) => each["predicate"] === term && isNode(each))
        .map((each) => String(each["object"]));
    const quantities = this.#statementsOf(
      nodes.flatMap((node) =>
        [
          "cascade:resultQuantity",
          "cascade:resultRatioNumerator",
          "cascade:resultRatioDenominator",
          "cascade:resultValueRangeLow",
          "cascade:resultValueRangeHigh",
        ].flatMap((term) => linked(node, term)),
      ),
      [
        "cascade:writtenValue",
        "cascade:quantityComparator",
        "cascade:unitText",
        "cascade:ucumUnit",
      ],
    );
    const ranges = this.#rangesOf(nodes, []);
    const values = this.#details.valuesOf(nodes);
    const notKnown = this.#notKnownOf(nodes);
    for (const version of versions) {
      const shown = links(version).map((node): ComponentShown => {
        const said = stated.get(node) ?? [];
        const all = (term: string) =>
          said.filter((each) => each["predicate"] === term);
        const first = (term: string) => all(term)[0];
        const within = (term: string, property: string) => {
          const [link] = linked(node, term);
          const inside = quantities.get(link ?? "") ?? [];
          return inside.find(
            (each) => each["predicate"] === `cascade:${property}`,
          )?.["object"];
        };
        const { value, unit } = resultValue({
          text: first("cascade:resultValueText")?.["object"],
          textUnit: first("cascade:resultUnitText")?.["object"],
          written: within("cascade:resultQuantity", "writtenValue"),
          comparator: within("cascade:resultQuantity", "quantityComparator"),
          unitText: within("cascade:resultQuantity", "unitText"),
          ucumUnit: within("cascade:resultQuantity", "ucumUnit"),
          numerator: within("cascade:resultRatioNumerator", "writtenValue"),
          denominator: within("cascade:resultRatioDenominator", "writtenValue"),
          low: within("cascade:resultValueRangeLow", "writtenValue"),
          high: within("cascade:resultValueRangeHigh", "writtenValue"),
          boolean: first("cascade:resultValueBoolean")?.["object"],
          dateTime: first("cascade:resultValueDateTime")?.["object"],
          timeOfDay: first("cascade:resultValueTimeOfDay")?.["object"],
        });
        const sorted = (term: string): string[] =>
          all(term)
            .filter((each) => isNode(each))
            .map(objectOf)
            .sort(compared);
        const otherSystem = all("cascade:testCodeInOtherSystem")
          .map((each) => ({
            system: long(String(each["datatype"])),
            code: String(each["object"]),
          }))
          .sort((a, b) =>
            compared(`${a.system} ${a.code}`, `${b.system} ${b.code}`),
          );
        const flags = [...new Set(sorted("cascade:resultInterpretationCode"))];
        const name = first("cascade:testName");
        const paired = pairs.get(node);
        const shownRanges = ranges.get(node);
        return {
          node: long(node),
          ...(name === undefined ? {} : { name: objectOf(name) }),
          ...(sorted("cascade:testCode").length === 0
            ? {}
            : { codes: sorted("cascade:testCode") }),
          ...(otherSystem.length === 0
            ? {}
            : { codesInOtherSystem: otherSystem }),
          ...(value == null ? {} : { value: String(value) }),
          ...(unit == null ? {} : { unit: String(unit) }),
          ...values.get(node),
          ...(sorted("cascade:resultValueCode").length === 0
            ? {}
            : { valueCodes: sorted("cascade:resultValueCode") }),
          ...(flags.length === 0
            ? {}
            : { flag: flags.length === 1 ? flags[0]! : flags }),
          ...(shownRanges === undefined ? {} : { ranges: shownRanges }),
          ...notKnown.get(node),
          ...(paired === undefined ? {} : { pairedDiastolic: long(paired) }),
        };
      });
      if (shown.length > 0) found.set(version, shown);
    }
    return found;
  }

  /**
   * Each of `versions`' panel members (`PanelMemberShown`), by version, in the order of their names: one query for the
   * versions' links and one for the members' references, whatever the number of panels.
   */
  #panelMembersOf(
    versions: readonly string[],
    pairs: ReadonlyMap<string, string>,
  ): Map<string, PanelMemberShown[]> {
    const found = new Map<string, PanelMemberShown[]>();
    const own = this.#statementsOf(versions, [HAS_RESULT]);
    const named = (version: string): string[] =>
      [
        ...new Set(
          (own.get(version) ?? [])
            .filter((each) => isNode(each))
            .map((each) => String(each["object"])),
        ),
      ].sort(compared);
    const references = this.references.ofMany(versions.flatMap(named));
    for (const version of versions) {
      const shown = named(version).map((record): PanelMemberShown => {
        const ref = references.get(record);
        const paired = pairs.get(record);
        return {
          record: long(record),
          ...(ref === undefined ? {} : { ref }),
          ...(paired === undefined ? {} : { pairedDiastolic: long(paired) }),
        };
      });
      if (shown.length > 0) found.set(version, shown);
    }
    return found;
  }

  /**
   * Each of `versions`' reference ranges (`RangeShown`), by version, in the order of their nodes' names: one query for the
   * versions' links, one for every range node's statements, one for the nodes of their bounds and ages, and one for the row
   * ranges of `entries`, none of them for a page whose versions state no range.
   */
  #rangesOf(
    versions: readonly string[],
    entries: readonly string[],
  ): Map<string, RangeShown[]> {
    const found = new Map<string, RangeShown[]>();
    const own = this.#statementsOf(versions, ["cascade:referenceRange"]);
    const links = (version: string): string[] =>
      (own.get(version) ?? [])
        .filter((each) => isNode(each))
        .map((each) => String(each["object"]))
        .sort(compared);
    const nodes = versions.flatMap(links);
    if (nodes.length === 0) return found;
    const stated = this.#statementsOf(nodes);
    const quantities = this.#statementsOf(
      nodes.flatMap((node) =>
        (stated.get(node) ?? [])
          .filter(
            (each) =>
              isNode(each) &&
              Object.values(RANGE_BOUNDS).some(
                ([term]) => each["predicate"] === term,
              ),
          )
          .map((each) => String(each["object"])),
      ),
      ["cascade:writtenValue", "cascade:unitText", "cascade:ucumUnit"],
    );
    const rows = new Set(
      entries.length === 0
        ? []
        : this.#rowRangesOf
            .all(JSON.stringify(entries))
            .map((row) => String(row["node"])),
    );
    for (const version of versions) {
      const shown = links(version).map((node): RangeShown => {
        const said = stated.get(node) ?? [];
        const all = (term: string) =>
          said.filter((each) => each["predicate"] === term);
        const values = (key: keyof typeof RANGE) => {
          const term = RANGE[key];
          const each = all(term);
          if (each.length === 0) return {};
          if (key === "text" || key === "typeText")
            return { [key]: objectOf(each[0]!) };
          return {
            [key]: each
              .map((one) =>
                key.endsWith("InOtherSystem")
                  ? {
                      system: long(String(one["datatype"])),
                      code: String(one["object"]),
                    }
                  : objectOf(one),
              )
              .sort((a, b) =>
                compared(
                  typeof a === "string" ? a : `${a.system} ${a.code}`,
                  typeof b === "string" ? b : `${b.system} ${b.code}`,
                ),
              ),
          };
        };
        const bound = ([
          term,
          value,
          unit,
        ]: (typeof RANGE_BOUNDS)[keyof typeof RANGE_BOUNDS]) => {
          const [link] = all(term);
          if (link === undefined) return {};
          const inside = quantities.get(String(link["object"])) ?? [];
          const first = (name: string) =>
            inside.find((each) => each["predicate"] === name);
          const written = first("cascade:writtenValue");
          const shownUnit =
            first("cascade:unitText") ?? first("cascade:ucumUnit");
          return {
            ...(written === undefined ? {} : { [value]: objectOf(written) }),
            ...(shownUnit === undefined ? {} : { [unit]: objectOf(shownUnit) }),
          };
        };
        return {
          node: long(node),
          ...(rows.has(node) ? { row: true as const } : {}),
          ...values("text"),
          ...Object.values(RANGE_BOUNDS).reduce(
            (shown, each) => ({ ...shown, ...bound(each) }),
            {},
          ),
          ...values("typeCodes"),
          ...values("typeCodesInOtherSystem"),
          ...values("typeText"),
          ...values("appliesToCodes"),
          ...values("appliesToCodesInOtherSystem"),
          ...values("appliesToTexts"),
        };
      });
      if (shown.length > 0) found.set(version, shown);
    }
    return found;
  }

  /**
   * Each of `versions`' reactions (`ReactionShown`), and the severity it states for the allergy itself, by version: two
   * queries for all of them, one for the versions' own statements and one for every reaction node's.
   */
  #reactionsOf(
    versions: readonly string[],
  ): Map<
    string,
    Pick<
      MemberIncluded,
      "reactions" | "severityStatedForAllergy" | "severityCodeStatedForAllergy"
    >
  > {
    const found = new Map<
      string,
      Pick<
        MemberIncluded,
        | "reactions"
        | "severityStatedForAllergy"
        | "severityCodeStatedForAllergy"
      >
    >();
    const own = this.#statementsOf(versions, REACTIONS);
    const links = (version: string): Row[] =>
      (own.get(version) ?? []).filter(
        (each) => each["predicate"] === "cascade:reaction" && isNode(each),
      );
    const nodes = this.#statementsOf(
      versions.flatMap((version) =>
        links(version).map((each) => String(each["object"])),
      ),
    );
    const valuesOf = (subject: string, term: string): string[] =>
      (nodes.get(subject) ?? [])
        .filter((each) => each["predicate"] === term)
        .map(objectOf);
    // The reactions that say they ended on a date their source does not know.
    const absences = [...nodes].flatMap(([node, rows]) =>
      nodesOf(rows, "cascade:valueAbsentForReason").map(
        (absent) => [absent, node] as const,
      ),
    );
    const about = this.#statementsOf(
      absences.map(([absent]) => absent),
      ["cascade:absentValueProperty", "cascade:absentReasonCode"],
    );
    const says = (absent: string, term: string, value: string): boolean =>
      (about.get(absent) ?? []).some(
        (each) => each["predicate"] === term && objectOf(each) === value,
      );
    const undated = new Set(
      absences.flatMap(([absent, node]) =>
        says(absent, "cascade:absentValueProperty", long(REACTION.abatement)) &&
        says(absent, "cascade:absentReasonCode", UNKNOWN_END)
          ? [node]
          : [],
      ),
    );
    for (const version of versions) {
      const said = (term: string): string | undefined => {
        const one = (own.get(version) ?? []).find(
          (each) => each["predicate"] === term,
        );
        return one === undefined ? undefined : objectOf(one);
      };
      const shown = links(version).map((link): ReactionShown => {
        const node = String(link["object"]);
        const one = (key: string, term: string) => {
          const [value] = valuesOf(node, term);
          return value === undefined ? {} : { [key]: value };
        };
        const all = (key: string, term: string) => {
          const values = valuesOf(node, term);
          return values.length === 0 ? {} : { [key]: values };
        };
        return {
          node: long(node),
          ...all("manifestationTexts", REACTION.manifestationTexts),
          ...all("manifestationCodes", REACTION.manifestationCodes),
          ...all(
            "manifestationCodesInOtherSystem",
            REACTION.manifestationCodesInOtherSystem,
          ),
          ...one("severity", REACTION.severity),
          ...one("severityCode", REACTION.severityCode),
          ...one("onset", REACTION.onset),
          ...one("description", REACTION.description),
          ...all("notes", REACTION.notes),
          ...Object.fromEntries(
            Object.entries(REACTION_CODED).flatMap(([key, terms]) => {
              const is = codedOf(nodes.get(node) ?? [], terms);
              return is === undefined ? [] : [[key, is]];
            }),
          ),
          ...(undated.has(node)
            ? { abatement: "date unknown" }
            : one("abatement", REACTION.abatement)),
        };
      });
      const forAllergy = said("cascade:severityStatedForAllergy");
      const codeForAllergy = said("cascade:severityCodeStatedForAllergy");
      if (
        shown.length > 0 ||
        forAllergy !== undefined ||
        codeForAllergy !== undefined
      )
        found.set(version, {
          ...(shown.length === 0 ? {} : { reactions: shown }),
          ...(forAllergy === undefined
            ? {}
            : { severityStatedForAllergy: forAllergy }),
          ...(codeForAllergy === undefined
            ? {}
            : { severityCodeStatedForAllergy: codeForAllergy }),
        });
    }
    return found;
  }

  #statementsOf(
    subjects: readonly string[],
    only?: readonly string[],
  ): Map<string, Row[]> {
    const found = new Map<string, Row[]>();
    if (subjects.length === 0) return found;
    const wanted = JSON.stringify(subjects);
    for (const row of only === undefined
      ? this.#statements.all(wanted)
      : this.#statementsSome.all(wanted, JSON.stringify(only))) {
      const subject = String(row["subject"]);
      let each = found.get(subject);
      if (each === undefined) found.set(subject, (each = []));
      each.push(row);
    }
    for (const each of found.values()) inObjectOrder(each);
    return found;
  }
}

/** A dispense's substitution with who is responsible for it, where its member holds one and the version names them. */
function substitutionOf(
  version: string | null,
  medications: ReadonlyMap<string, MedicationDetailsShown>,
  responsible: ReadonlyMap<string, readonly ParticipantShown[]>,
): Pick<MedicationDetailsShown, "dispensedSubstitution"> {
  const substitution =
    version === null
      ? undefined
      : medications.get(version)?.dispensedSubstitution;
  const parties = version === null ? undefined : responsible.get(version);
  return substitution === undefined || parties === undefined
    ? {}
    : {
        dispensedSubstitution: {
          ...substitution,
          responsibleParties: parties,
        },
      };
}

const text = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : String(value);

/** Text order, as SQLite's own for what is written in ASCII: below zero, zero or above it as `a` comes before, is or follows `b`. */
const compared = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * An entry's row as `include: report` and `include: results` show it: its reference and name, then each of `words`.
 * One that says no has its `status` and `negative: true` whatever `words` are, so its value is never read as one the
 * person has.
 */
function shownOf(
  row: Row,
  words: readonly string[],
  references: ReadonlyMap<string, string>,
  result: ReadonlyMap<string, string | number | readonly string[]>,
  code?: string,
): ResultIncluded {
  const iri = String(row["iri"]);
  const own = new Map<string, string | readonly string[] | undefined>([
    ["id", iri],
    [
      "kind",
      row["kind"] == null
        ? undefined
        : (KINDS[String(row["kind"])] ?? long(String(row["kind"]))),
    ],
    ["status", text(row["status"])],
    ["date", text(row["date"])],
    ["code", code],
  ]);
  const shown: Record<string, string | number | boolean | readonly string[]> =
    {};
  for (const word of words) {
    const value = own.has(word) ? own.get(word) : result.get(word);
    if (value !== undefined) shown[word] = value;
  }
  if (Number(row["negative"]) === 1) {
    const status = own.get("status");
    if (status !== undefined) shown["status"] = status;
    shown["negative"] = true;
  }
  const ref = references.get(iri);
  return {
    ...(ref === undefined ? {} : { ref }),
    name: text(row["name"]) ?? null,
    ...shown,
  };
}

/** The flagged components an entry's row holds, as a read gives them; nothing where it holds none. */
export function flaggedComponentsOf(
  row: Row,
  meanings?: Meanings,
): { readonly flaggedComponents?: readonly FlaggedComponent[] } {
  if (row["result_components"] == null) return {};
  const parts = JSON.parse(String(row["result_components"])) as FlaggedPart[];
  return {
    flaggedComponents: parts.map(({ flags, ...part }) => {
      const meaning = meanings?.flagMeaning(flags);
      return {
        ...part,
        flag: flags.length === 1 ? flags[0]! : flags,
        ...(meaning === undefined ? {} : { flagMeaning: meaning }),
      };
    }),
  };
}

/** Why the result of an entry's row, or a component of it, has no value, as a read gives it; nothing where no source said. */
export function noValueOf(
  row: Row,
  meanings?: Meanings,
): { readonly notKnown?: readonly NoValueShown[] } {
  if (row["result_reasons"] == null) return {};
  const given = JSON.parse(String(row["result_reasons"])) as NoValueReason[];
  return {
    notKnown: given.map(({ component, reasons, words }) => ({
      ...reasonShown(long("cascade:resultValueKind"), reasons, words, meanings),
      ...(component === undefined ? {} : { component }),
    })),
  };
}

/** What an entry's row says of its lead's result: `value`, `unit` and `flag` (one code, or the list of them), and a lab result's reference range, as worked out. */
export function resultOf(
  row: Row,
  meanings?: Meanings,
): Map<string, string | number | readonly string[]> {
  const found = new Map<string, string | number | readonly string[]>();
  if (row["result_value"] != null)
    found.set("value", String(row["result_value"]));
  if (row["result_unit"] != null) found.set("unit", String(row["result_unit"]));
  for (const [field, column] of [
    ["rangeLow", "range_low"],
    ["rangeLowUnit", "range_low_unit"],
    ["rangeHigh", "range_high"],
    ["rangeHighUnit", "range_high_unit"],
    ["rangeText", "range_text"],
  ] as const)
    if (row[column] != null) found.set(field, String(row[column]));
  if (row["range_count"] != null)
    found.set("rangeCount", Number(row["range_count"]));
  const { flag, flags } = flagOf(row["result_flag"]);
  if (flag !== undefined) {
    found.set("flag", flag);
    const meaning = meanings?.flagMeaning(flags);
    if (meaning !== undefined) found.set("flagMeaning", meaning);
  }
  return found;
}

/** `{ [key]: reference }` of a thing that has one, else nothing. */
const refd = (
  key: string,
  reference: string | undefined,
): Record<string, string> =>
  reference === undefined ? {} : { [key]: reference };
