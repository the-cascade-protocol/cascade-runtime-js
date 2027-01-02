// The store's reads by name, as `readStore` answers them: each read's ask and answer, and nothing else. This file imports
// nothing, so its declaration file stands alone and an app in another process may keep a copy of it. Each type is the
// store's own (`test/read-contract.test.ts` holds them equal), named as `@cascade-runtime/pod-store` names it.

/** A page of a list read: its items, and `next` to pass back as `cursor` for the page after, absent on the last. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly next?: string;
}

/** A join `include` reads for each entry, beside its fields. */
export type Include =
  | "lead"
  | "members"
  | "history"
  | "from"
  | "judgments"
  | "report"
  | "results"
  | "notes";

/** An include by its name, or with the `fields` it gives; without `fields`, every one. */
export type IncludeAsked =
  Include | { readonly name: Include; readonly fields?: readonly string[] };

/** Which entries `entries` lists and `counts` counts, beside their kind. */
export interface Narrowing {
  readonly status?: string | readonly (string | null)[];
  readonly notStatus?: string | readonly (string | null)[];
  readonly q?: string;
  readonly answered?: boolean;
  readonly entered?: boolean;
  readonly hasText?: boolean;
  readonly noneKnown?: boolean;
  readonly notSupplement?: boolean;
  readonly class?: string | readonly string[];
  readonly conditionStatus?: string | readonly string[];
}

/** Which entries `counts` counts: of one kind, or of every one. */
export interface EntryFilters extends Narrowing {
  readonly kind?: string;
}

/** What `counts` splits each kind's row by: the entry's class, condition group and flags. */
export type CountSplit = "class" | "conditionStatus" | "entered" | "noneKnown";

/** What `counts` counts, and what it splits each kind's row by. */
export interface CountsAsked extends EntryFilters {
  readonly by?: readonly CountSplit[];
}

/** A key `entries` sorts by. */
export type SortWord = "name" | "date" | "unanswered" | "records";

/** Which entries, in what order, which page, and what of each: a list of kinds is one list, with one order and one cursor. */
export interface EntriesAsked extends Narrowing {
  readonly kind?: string | readonly string[];
  readonly test?: string;
  readonly sort?: SortWord | readonly SortWord[];
  readonly order?: "asc" | "desc";
  readonly limit?: number;
  readonly cursor?: string;
  readonly fields?: readonly string[];
  readonly include?: readonly IncludeAsked[];
}

/** The answer a person gave to "are you taking this?". */
export type TakingWord = "taking" | "stoppedTaking" | "notSureIfTaking";

export interface TakingAnswer {
  readonly answer: TakingWord;
  readonly saidBy: string;
  /** When it was said; left out where no one knows the day (`saidAt: "unknown"`). */
  readonly at?: string;
  readonly judgment: string;
}

export interface LeadStatementShown {
  readonly predicate: string;
  readonly value: string;
  readonly literal: boolean;
}

export interface LeadShown {
  readonly record: string;
  readonly statements: readonly LeadStatementShown[];
}

/** One value an entry shows: a statement of one member's current version. */
export interface EntryFact {
  readonly entry: string;
  readonly field: string;
  readonly value: string;
  readonly record: string;
  readonly version: string;
  readonly lead: boolean;
  readonly part?: string;
  readonly node?: string;
  readonly valueLabel?: string;
  readonly system?: string;
  /** `true` on the one fact that says a profile's identifiers were left out: its `value` is empty. */
  readonly leftOut?: true;
}

export type MemberFact = Omit<
  EntryFact,
  "entry" | "record" | "version" | "lead"
>;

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

export interface ExposureShown {
  readonly start: string;
  readonly startBasis:
    "use-start" | "use-time" | "planned-start" | "written-date";
  readonly end?: string;
  readonly endBasis?: "use-end" | "supply-end" | "planned-end";
  readonly ongoing?: true;
}

export interface StatusReasonShown {
  readonly texts?: readonly string[];
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

export interface DispenseTypeShown {
  readonly text?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

export interface ReactionShown {
  readonly node: string;
  readonly manifestationTexts?: readonly string[];
  readonly manifestationCodes?: readonly string[];
  readonly manifestationCodesInOtherSystem?: readonly string[];
  readonly severity?: string;
  readonly severityCode?: string;
  readonly onset?: string;
  readonly description?: string;
  readonly notes?: readonly string[];
  readonly substance?: CodedShown;
  readonly exposureRoute?: CodedShown;
  readonly abatement?: string;
}

export interface CodeInOtherSystem {
  readonly system: string;
  readonly code: string;
}

export interface RangeShown {
  readonly node: string;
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

/** Whether a lab result or an observation is a laboratory's: its source says so, the pod's table does, no, or nothing says. */
export interface LaboratoryAnswer {
  readonly answer: "stated" | "by-table" | "no" | "unknown";
  readonly table?: string;
}

export interface CodedShown {
  readonly text?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

export interface PeriodShown {
  readonly start?: string;
  readonly end?: string;
}

/** A series of samples a device took: with no `values`, the source said a trace was made and did not send it. */
export type SampledDataShown = {
  readonly node: string;
  readonly origin: string;
  readonly originUnit?: string;
  readonly originUnitText?: string;
  readonly intervalMilliseconds: string;
  readonly factor?: string;
  readonly lowerLimit?: string;
  readonly upperLimit?: string;
  readonly dimensions: string;
} & ({ readonly values: string } | { readonly traceNotSent: true });

export interface LinkedRecordShown {
  readonly record: string;
  readonly ref?: string;
}

export interface SpecimenShown extends LinkedRecordShown {
  readonly type?: CodedShown;
  readonly collected?: string;
  readonly status?: string;
  readonly negative?: true;
  /** The report whose version names it, when the result's own names none. */
  readonly report?: string;
}

export interface MediaShown {
  readonly node: string;
  readonly comment?: string;
  readonly link?: string;
}

export interface ComponentShown {
  readonly valueBoolean?: boolean;
  readonly valueDateTime?: string;
  readonly valueTimeOfDay?: string;
  readonly valuePeriod?: PeriodShown;
  readonly sampledData?: SampledDataShown;
  readonly interpretationTexts?: readonly string[];
  readonly node: string;
  readonly name?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly value?: string;
  readonly unit?: string;
  readonly valueCodes?: readonly string[];
  readonly flag?: string | readonly string[];
  readonly ranges?: readonly RangeShown[];
  readonly notKnown?: readonly NotKnownShown[];
  readonly pairedDiastolic?: string;
}

export interface PanelMemberShown {
  readonly record: string;
  readonly ref?: string;
  readonly pairedDiastolic?: string;
}

export interface MemberRead {
  readonly record: string;
  readonly revision: string | null;
  readonly version: string | null;
  /** Present, as `true`, only on a member that says no: its current version makes a negative statement. */
  readonly negative?: true;
  readonly lastObservedAsOf?: string;
  readonly lastObservedAsOfBasis?: string;
  readonly documents: readonly string[];
  readonly documentRefs?: readonly string[];
}

export interface MemberShown extends MemberRead {
  readonly ref?: string;
  readonly versionRef?: string;
  readonly lead: boolean;
  readonly name: string | null;
  readonly status: string | null;
}

/** Several things of one kind, pooled: which code belongs to which words is not kept. */
export interface PooledShown {
  readonly texts?: readonly string[];
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

export interface IdentifierShown {
  readonly system?: string;
  readonly value: string;
}

export interface ReasonShown extends PooledShown {
  readonly conditions?: readonly LinkedRecordShown[];
}

export interface AgeBoundShown {
  readonly value: string;
  readonly unit?: string;
  readonly unitText?: string;
}

export interface AgeShown extends AgeBoundShown {
  readonly comparator?: string;
}

/** A time a source gave as something other than a date: shown as written, never as a date. */
export interface StatedTimeShown {
  readonly age?: AgeShown;
  readonly ageRange?: {
    readonly low?: AgeBoundShown;
    readonly high?: AgeBoundShown;
  };
  readonly period?: PeriodShown;
  readonly text?: string;
}

export interface StageShown {
  readonly node: string;
  readonly summary?: CodedShown;
  readonly type?: CodedShown;
  readonly assessments?: readonly LinkedRecordShown[];
}

export interface EvidenceShown {
  readonly node: string;
  readonly code?: PooledShown;
  readonly details?: readonly LinkedRecordShown[];
}

export interface ProtocolShown {
  readonly node: string;
  readonly doseNumber?: number | string;
  readonly series?: string;
  readonly seriesDoses?: number | string;
  readonly targetDisease?: PooledShown;
}

export interface VaccinationReactionShown {
  readonly node: string;
  readonly date?: string;
  readonly detail?: LinkedRecordShown;
  readonly reported?: boolean;
  readonly manifestationTexts?: readonly string[];
  readonly manifestationCodes?: readonly string[];
  readonly manifestationCodesInOtherSystem?: readonly CodeInOtherSystem[];
}

export interface FocalDeviceShown {
  readonly node: string;
  readonly action?: CodedShown;
  readonly text?: string;
  readonly link?: string;
}

/** A ratio, each side as its source states it. */
export interface RatioShown {
  readonly numerator?: AgeShown;
  readonly denominator?: AgeShown;
}

export interface IngredientShown {
  readonly node: string;
  readonly item?: CodedShown;
  readonly isActive?: boolean;
  readonly strength?: RatioShown;
}

export interface BatchShown {
  readonly node: string;
  readonly lotNumber?: string;
  readonly expirationDate?: string;
}

/** What a prescriber allows of substitution: what is asked, never what was done. */
export interface RequestedSubstitutionShown {
  readonly node: string;
  readonly allowed?: boolean;
  readonly allowedAs?: CodedShown;
  readonly reason?: CodedShown;
}

/** What substitution a dispense made: what was done, never what was asked. */
export interface DispensedSubstitutionShown {
  readonly node: string;
  readonly wasSubstituted?: boolean;
  readonly type?: CodedShown;
  readonly reason?: PooledShown;
  readonly responsibleParties?: readonly ParticipantShown[];
}

export interface InitialFillShown {
  readonly node: string;
  readonly duration?: AgeShown;
  readonly quantity?: AgeShown;
}

/** A document a document names: by its record, or by the identifier its source gave, where that is all it gave. */
export type LinkedDocumentShown =
  | { readonly record: string; readonly ref?: string }
  | { readonly identifier: IdentifierShown; readonly ref?: string };

export interface BornShown {
  readonly date?: string;
  readonly asWritten?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

/** A relative's age when the history was recorded, as its source gave it, never their age today. */
export interface RelativeAgeShown {
  readonly age?: AgeShown;
  readonly ageRange?: StatedTimeShown["ageRange"];
  readonly text?: string;
  readonly estimated?: boolean;
}

export interface AgeAtDeathShown {
  readonly age?: AgeShown;
  readonly ageRange?: StatedTimeShown["ageRange"];
}

/** One condition a relative had: the relative's, never the person's. */
export interface FamilyConditionShown {
  readonly node: string;
  readonly condition?: CodedShown;
  readonly outcome?: CodedShown;
  readonly contributedToDeath?: boolean;
  readonly onset?: StatedTimeShown;
  readonly addedNoteTexts?: readonly string[];
}

/** A value a source gave a reason for not giving. */
export interface NotKnownShown {
  readonly property: string;
  readonly reasons: readonly string[];
  readonly words?: readonly string[];
  readonly labels?: readonly string[];
}

/** A visit that records name and no source sent, with the first and last date of those records' entries. */
export interface VisitNotSent {
  readonly record: string;
  readonly records: readonly LinkedRecordShown[];
  readonly earliest?: string;
  readonly latest?: string;
}

/** A page of entries; the first of one that takes in visits also lists those no source sent. */
export type EntriesPage<T> = Page<T> & {
  readonly visitsNotSent?: readonly VisitNotSent[];
};

/** Who took a part in what a version, a document's header or a profile states, as its node states it. */
export interface ParticipantShown {
  readonly node: string;
  readonly name?: string;
  readonly practitioner?: LinkedRecordShown;
  readonly organization?: LinkedRecordShown;
  readonly organizationName?: string;
  readonly types?: readonly CodeInOtherSystem[];
  readonly specialty?: PooledShown;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface MemberIncluded extends MemberShown {
  readonly performers?: readonly ParticipantShown[];
  readonly resultPerformers?: readonly ParticipantShown[];
  readonly reportIssuers?: readonly ParticipantShown[];
  readonly resultsInterpreters?: readonly ParticipantShown[];
  readonly requesters?: readonly ParticipantShown[];
  readonly dispenseRequesters?: readonly ParticipantShown[];
  readonly intendedPerformers?: readonly ParticipantShown[];
  readonly intendedDispensers?: readonly ParticipantShown[];
  readonly recorder?: ParticipantShown;
  readonly asserter?: ParticipantShown;
  readonly informationSources?: readonly ParticipantShown[];
  readonly authors?: readonly ParticipantShown[];
  readonly authenticators?: readonly ParticipantShown[];
  readonly legalAuthenticator?: ParticipantShown;
  readonly custodian?: ParticipantShown;
  readonly dataEnterer?: ParticipantShown;
  readonly intendedRecipients?: readonly ParticipantShown[];
  readonly documentedServicePerformers?: readonly ParticipantShown[];
  readonly medicationReceivers?: readonly ParticipantShown[];
  readonly manufacturer?: ParticipantShown;
  readonly encounters?: readonly LinkedRecordShown[];
  readonly locationNames?: readonly string[];
  readonly encounterClass?: CodeInOtherSystem;
  readonly encounterTypes?: PooledShown;
  readonly encounterPeriod?: { readonly start?: string; readonly end?: string };
  readonly dischargeDisposition?: CodedShown;
  readonly encounterDiagnoses?: readonly LinkedRecordShown[];
  readonly encounterParticipants?: readonly ParticipantShown[];
  readonly serviceProvider?: LinkedRecordShown;
  readonly partOf?: LinkedRecordShown;
  readonly recordsOfVisit?: readonly LinkedRecordShown[];
  readonly partsOfVisit?: readonly LinkedRecordShown[];
  readonly medicationForm?: CodedShown;
  readonly ingredients?: readonly IngredientShown[];
  readonly batch?: BatchShown;
  readonly packageAmount?: RatioShown;
  readonly medicationCategories?: readonly CodeInOtherSystem[];
  readonly requestPriority?: string;
  readonly requestedSubstitution?: RequestedSubstitutionShown;
  readonly dispensedSubstitution?: DispensedSubstitutionShown;
  readonly dispenseInterval?: AgeShown;
  readonly initialFill?: InitialFillShown;
  readonly noteCategories?: readonly CodeInOtherSystem[];
  readonly documentedActs?: PooledShown;
  readonly facilityType?: CodedShown;
  readonly practiceSetting?: CodedShown;
  readonly replaces?: readonly LinkedDocumentShown[];
  readonly appends?: readonly LinkedDocumentShown[];
  readonly familyHistoryStatus?: string;
  readonly relationship?: CodedShown;
  readonly relativeName?: string;
  readonly birthSex?: readonly CodeInOtherSystem[];
  readonly administrativeGender?: string;
  readonly born?: BornShown;
  readonly relativeAge?: RelativeAgeShown;
  readonly deceased?: boolean;
  readonly dateOfDeath?: string;
  readonly ageAtDeath?: AgeAtDeathShown;
  readonly deceasedText?: string;
  readonly conditions?: readonly FamilyConditionShown[];
  readonly notKnown?: readonly NotKnownShown[];
  readonly identifiers?: readonly IdentifierShown[];
  readonly addedNoteTexts?: readonly string[];
  readonly reason?: ReasonShown;
  readonly conditionSeverity?: CodedShown;
  readonly conditionType?: CodedShown;
  readonly stages?: readonly StageShown[];
  readonly evidence?: readonly EvidenceShown[];
  readonly statedOnset?: StatedTimeShown;
  readonly statedAbatement?: StatedTimeShown;
  readonly bodySites?: PooledShown;
  readonly vaccineExpirationDate?: string;
  readonly route?: CodedShown;
  readonly subpotent?: boolean;
  readonly subpotentReason?: PooledShown;
  readonly reportOrigin?: CodedShown;
  readonly occurrenceText?: string;
  readonly protocolsApplied?: readonly ProtocolShown[];
  readonly vaccinationReactions?: readonly VaccinationReactionShown[];
  readonly outcome?: CodedShown;
  readonly complication?: PooledShown;
  readonly complicationConditions?: readonly LinkedRecordShown[];
  readonly followUp?: PooledShown;
  readonly procedureMethod?: PooledShown;
  readonly usedItems?: PooledShown;
  readonly procedureCategories?: readonly CodeInOtherSystem[];
  readonly focalDevices?: readonly FocalDeviceShown[];
  readonly reports?: readonly LinkedRecordShown[];
  readonly statedPerformed?: StatedTimeShown;
  readonly laboratory?: LaboratoryAnswer;
  readonly valueBoolean?: boolean;
  readonly valueDateTime?: string;
  readonly valueTimeOfDay?: string;
  readonly valuePeriod?: PeriodShown;
  readonly sampledData?: SampledDataShown;
  readonly interpretationTexts?: readonly string[];
  readonly method?: CodedShown;
  readonly bodySite?: CodedShown;
  readonly specimenType?: CodedShown;
  readonly specimenCollected?: string;
  readonly specimens?: readonly SpecimenShown[];
  readonly basedOn?: readonly LinkedRecordShown[];
  readonly media?: readonly MediaShown[];
  readonly fields: readonly MemberFact[];
  readonly from?: RecordFrom;
  readonly dosages?: readonly DosageShown[];
  readonly exposure?: ExposureShown;
  readonly statusReason?: StatusReasonShown;
  readonly dispenseType?: DispenseTypeShown;
  readonly performer?: string;
  readonly issued?: string;
  readonly effective?: string;
  readonly ranges?: readonly RangeShown[];
  readonly components?: readonly ComponentShown[];
  readonly members?: readonly PanelMemberShown[];
  readonly reactions?: readonly ReactionShown[];
  readonly severityStatedForAllergy?: string;
  readonly severityCodeStatedForAllergy?: string;
}

export type MedicationHistory = {
  readonly entry: string;
  readonly lead: string;
  readonly medication?: string;
  readonly code?: string;
  readonly status?: string;
  readonly lifecycle?: string;
  /** `true` when a list of what is taken now has it, also one whose source gave no stop date; left out otherwise. */
  readonly listedAsTaken?: true;
  readonly started?: string;
  readonly written?: string;
  readonly ended?: string;
};

/** Who did or said something; `name` is null where the pod names it nowhere. */
export interface Agent {
  readonly id: string;
  readonly name: string | null;
}

/** What a writer is, as its class in the pod says; null where the pod gives it none. */
export type WriterKind = "organization" | "software" | "person";

/** Who wrote a record's current revision: an agent, and what kind it is. */
export interface Writer extends Agent {
  readonly kind: WriterKind | null;
}

export interface RecordDocument {
  readonly title?: string;
  readonly language?: string;
  readonly identifiers?: readonly IdentifierShown[];
  readonly setIdentifier?: IdentifierShown;
  readonly version?: string;
  readonly type?: CodedShown;
  readonly documentedActs?: PooledShown;
  readonly replaces?: readonly LinkedDocumentShown[];
  readonly appends?: readonly LinkedDocumentShown[];
  readonly authors?: readonly ParticipantShown[];
  readonly legalAuthenticator?: ParticipantShown;
  readonly authenticators?: readonly ParticipantShown[];
  readonly custodian?: ParticipantShown;
  readonly dataEnterer?: ParticipantShown;
  readonly informationSources?: readonly ParticipantShown[];
  readonly intendedRecipients?: readonly ParticipantShown[];
  readonly documentedServicePerformers?: readonly ParticipantShown[];
  readonly id: string;
  readonly label?: string;
  readonly created?: string;
  readonly createdAsWritten?: string;
  readonly retrieved?: string;
  readonly received?: string;
  readonly retrievedFrom?: string;
}

export interface RecordSession {
  readonly id: string;
  readonly kind: "import" | "entry";
  readonly label: string | null;
}

/** Where a record's current revision came from. */
export interface RecordFrom {
  readonly label?: string;
  readonly from: readonly string[];
  readonly arrived?: string;
  readonly writers: readonly Writer[];
  readonly documents: readonly RecordDocument[];
  readonly activities: readonly string[];
  readonly sessions: readonly RecordSession[];
}

export interface ReportShown {
  readonly id?: string;
  readonly ref?: string;
  readonly name: string | null;
  readonly status?: string;
  readonly date?: string;
  /** Present, as `true`, on an entry that says no, always with its `status` when it has one. */
  readonly negative?: true;
}

/** A component of a result that its source flagged other than normal, as a blood pressure's systolic: the flag is of its own value, never of the whole. */
export interface FlaggedComponent {
  readonly name?: string;
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  readonly value?: string;
  readonly unit?: string;
  readonly flag: string | readonly string[];
  readonly flagMeaning?: string | readonly string[];
}

/** Why a result, or the component of it named, has no value, as its source said it. */
export interface NoValueShown extends NotKnownShown {
  readonly component?: Pick<
    FlaggedComponent,
    "name" | "codes" | "codesInOtherSystem"
  >;
}

export interface ResultIncluded extends ReportShown {
  readonly disagreements?: readonly DisagreementWord[];
  /** The words its sources gave for a flag, as written; never read as a code. */
  readonly flagWords?: readonly string[];
  readonly flaggedComponents?: readonly FlaggedComponent[];
  readonly notKnown?: readonly NoValueShown[];
  readonly kind?: string;
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  readonly flagMeaning?: string | readonly string[];
  readonly code?: string;
  readonly rangeLow?: string;
  readonly rangeLowUnit?: string;
  readonly rangeHigh?: string;
  readonly rangeHighUnit?: string;
  readonly rangeText?: string;
  readonly rangeCount?: number;
}

/** What the records of an entry disagree on (cascade:EntryDisagreements). */
export type DisagreementWord =
  | "do-not-take"
  | "says-no"
  | "one-stopped"
  | "one-not-taken"
  | "no-stop-date"
  | "status-not-known"
  | "still-active"
  | "different-result-values"
  | "different-result-units"
  | "critical-value-not-shown"
  | "flag-not-shown"
  | "flag-words-not-shown"
  | "same-number-plan";

/** A model that proposed an act. */
export interface Proposer {
  readonly id: string;
  readonly label: string | null;
  readonly version: string | null;
}

export interface NoteShown {
  readonly ref?: string;
  readonly id?: string;
  readonly text?: string;
  readonly purpose?: "comment" | "question";
  readonly saidBy?: string;
  readonly at?: string;
  readonly draftedByModel?: Proposer;
}

export interface NoteAbout {
  readonly record: string;
  readonly recordRef?: string;
  readonly entry: string;
  readonly entryRef?: string;
}

export interface NoteListed extends NoteShown {
  readonly id: string;
  readonly purpose: "comment" | "question";
  readonly about: readonly NoteAbout[];
}

/** One entry as `entries` lists it: its reference, name and its kind's default fields, then each field asked for. */
export interface EntrySummary {
  readonly ref?: string;
  readonly name: string | null;
  /** Present, as `true`, only on an entry that says no (left out otherwise): every member's current version, but one passed over as entered in error while another is not, is negative (cascade:NegativeStatements) or a proposal only. */
  readonly negative?: true;
  readonly id?: string;
  readonly kind?: string;
  readonly status?: string;
  readonly takingAnswer?: TakingAnswer;
  readonly supplement?: true;
  readonly directionsDiffer?: true;
  readonly disagreements?: readonly DisagreementWord[];
  readonly subpotent?: true;
  readonly criticality?: string;
  readonly severity?: string;
  readonly severityNotRanked?: true;
  readonly date?: string;
  readonly dateBasis?: string;
  readonly abatement?: string;
  readonly sources?: number;
  readonly codes?: readonly string[];
  readonly class?: string;
  readonly laboratory?: LaboratoryAnswer;
  readonly results?: readonly string[] | readonly ResultIncluded[];
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  readonly flagMeaning?: string | readonly string[];
  /** The words its sources gave for a flag, as written; never read as a code. */
  readonly flagWords?: readonly string[];
  readonly flaggedComponents?: readonly FlaggedComponent[];
  readonly notKnown?: readonly NoValueShown[];
  readonly rangeLow?: string;
  readonly rangeLowUnit?: string;
  readonly rangeHigh?: string;
  readonly rangeHighUnit?: string;
  readonly rangeText?: string;
  readonly rangeCount?: number;
  readonly lead?: LeadShown;
  readonly members?: readonly MemberIncluded[];
  readonly history?: Omit<MedicationHistory, "entry">;
  readonly from?: RecordFrom;
  readonly judgments?: readonly JudgedMember[];
  readonly ingredientName?: string | readonly string[];
  readonly report?: ReportShown;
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

export interface EntryListed {
  readonly id: string;
  readonly ref?: string;
  readonly kind: string;
  readonly name: string | null;
  readonly status: string | null;
  readonly negative?: true;
  readonly criticality: string | null;
  readonly severity?: string;
  readonly severityNotRanked?: true;
  readonly directionsDiffer?: true;
  readonly disagreements?: readonly DisagreementWord[];
  readonly value?: string;
  readonly unit?: string;
  readonly flag?: string | readonly string[];
  /** The words its sources gave for a flag, as written; never read as a code. */
  readonly flagWords?: readonly string[];
  readonly flaggedComponents?: readonly FlaggedComponent[];
  readonly notKnown?: readonly NoValueShown[];
  readonly date: string | null;
  readonly dateBasis?: string;
  readonly sources: number;
  readonly codes: readonly string[];
}

/** One entry as `entry` gives it: as a list shows it, each member, the lead first, and every value it shows. */
export interface EntryShown extends Omit<
  EntryListed,
  "severity" | "severityNotRanked" | "value" | "unit" | "flag"
> {
  readonly severity: string | null;
  readonly severityNotRanked: boolean;
  readonly statusFrom: string | null;
  readonly valueFrom?: string;
  readonly abatement: string | null;
  readonly members: readonly (MemberShown | MemberIncluded)[];
  readonly lead?: LeadShown;
  readonly history?: Omit<MedicationHistory, "entry">;
  readonly from?: RecordFrom;
  readonly judgments?: readonly JudgedMember[];
  readonly ingredientName?: string | readonly string[];
  readonly report?: ReportShown;
  readonly results?: readonly ResultIncluded[];
  readonly notes?: readonly NoteShown[];
  readonly fields: readonly EntryFact[];
  readonly takingAnswer?: TakingAnswer;
  readonly takingAnswers?: readonly [TakingAnswer, ...TakingAnswer[]];
}

export interface Revision {
  readonly id: string;
  readonly ref?: string;
  readonly version: string | null;
  readonly versionRef?: string;
  readonly written: string | null;
  readonly sourceChanged: string | null;
  readonly observedAsOf: string | null;
  readonly observedAsOfBasis: string | null;
  readonly lastObservedAsOf?: string;
  readonly lastObservedAsOfBasis?: string;
  readonly documents: readonly string[];
  readonly documentRefs?: readonly string[];
  readonly acts: readonly string[];
  readonly follows: readonly string[];
}

/** A judgment naming a record, and whether it stands. */
export interface JudgmentRef {
  readonly id: string;
  readonly ref?: string;
  readonly verdict: string | null;
  readonly by: string | null;
  readonly at: string | null;
  readonly stands: boolean;
  readonly from?: string;
  readonly fromRef?: string;
  readonly earlier?: string;
  readonly earlierRef?: string;
  readonly members?: readonly string[];
}

/** `include: judgments`: a member of an entry and the judgments that name it, or a revision of it, and stand. */
export interface JudgedMember {
  readonly record: string;
  readonly ref?: string;
  readonly judgments: readonly JudgmentRef[];
}

/** Why `candidates` offers an entry as the same medicine as one asked, in the order it lists them. */
export type CandidateReason =
  "same-code" | "prior-prescription" | "same-product-code";

/** A medication entry `candidates` offers: its row with its default fields, the asked entry it is for, and why. */
export interface Candidate extends EntrySummary {
  readonly for: string;
  readonly reason: CandidateReason;
}

/** A value its source said why it does not give. */
export interface NotKnownShown {
  readonly property: string;
  readonly reasons: readonly string[];
  readonly words?: readonly string[];
  readonly labels?: readonly string[];
}

interface NodeShown {
  readonly node: string;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface PersonNameShown extends NodeShown {
  readonly use?: string;
  readonly given?: string;
  readonly otherGiven?: string;
  readonly family?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly text?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface AddressShown extends NodeShown {
  readonly use?: string;
  readonly type?: string;
  readonly street?: string;
  readonly locality?: string;
  readonly district?: string;
  readonly region?: string;
  readonly postalCode?: string;
  readonly country?: string;
  readonly text?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface ContactPointShown extends NodeShown {
  readonly system?: string;
  readonly value?: string;
  readonly use?: string;
  readonly rank?: number;
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface IdentifierHeld {
  readonly system: string;
  readonly value: string;
}

export interface RaceOrEthnicityShown extends NodeShown {
  readonly codes?: readonly CodeInOtherSystem[];
  readonly text?: string;
}

export interface TribalAffiliationShown extends NodeShown {
  readonly affiliation?: CodedShown;
  readonly enrolled?: boolean;
}

export interface CommunicationShown extends NodeShown {
  readonly language?: string;
  readonly preferred?: boolean;
}

export interface ContactPartyShown extends NodeShown {
  readonly relationships?: readonly CodeInOtherSystem[];
  readonly relationshipTexts?: readonly string[];
  readonly names?: readonly PersonNameShown[];
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly periodStart?: string;
  readonly periodEnd?: string;
}

export interface ProfileShown {
  readonly name?: string;
  readonly names?: readonly PersonNameShown[];
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly identifiersHeld?: number;
  readonly identifiers?: readonly IdentifierHeld[];
  readonly birthDate?: string;
  readonly administrativeGender?: string;
  readonly sex?: readonly CodeInOtherSystem[];
  readonly birthSex?: readonly CodeInOtherSystem[];
  readonly genderIdentity?: {
    readonly codes?: readonly CodeInOtherSystem[];
    readonly texts?: readonly string[];
  };
  readonly race?: readonly RaceOrEthnicityShown[];
  readonly ethnicity?: readonly RaceOrEthnicityShown[];
  readonly tribalAffiliations?: readonly TribalAffiliationShown[];
  readonly communications?: readonly CommunicationShown[];
  readonly maritalStatus?: CodedShown;
  readonly multipleBirth?: boolean;
  readonly birthOrder?: number;
  readonly deceased?: boolean;
  readonly dateOfDeath?: string;
  readonly contactParties?: readonly ContactPartyShown[];
  readonly generalPractitioners?: readonly ParticipantShown[];
  readonly managingOrganization?: LinkedRecordShown;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface OrganizationShown {
  readonly name?: string;
  readonly addresses?: readonly AddressShown[];
  readonly contactPoints?: readonly ContactPointShown[];
  readonly identifiersHeld?: number;
  readonly identifiers?: readonly IdentifierHeld[];
  readonly type?: {
    readonly texts?: readonly string[];
    readonly codes?: readonly string[];
    readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
  };
  readonly partOf?: string;
  readonly notKnown?: readonly NotKnownShown[];
}

export interface RecordRead {
  readonly id: string;
  readonly ref?: string;
  readonly kind: string;
  readonly sourceRecordId: string | null;
  readonly heads: readonly string[];
  readonly current: {
    readonly revision: string;
    readonly revisionRef?: string;
    readonly version: string;
    readonly versionRef?: string;
  } | null;
  readonly entry: string | null;
  readonly entryRef?: string;
  readonly revisions?: readonly Revision[];
  /** What a patient profile's current version says of the person; none for a record left out. */
  readonly profile?: ProfileShown;
  /** What an organization's current version says of it; none for a record left out. */
  readonly organization?: OrganizationShown;
  readonly judgments: readonly JudgmentRef[];
  /** What the adapter reported of it in each document it was read from; only when `include` names it. */
  readonly adapterGaps?: readonly DocumentGaps[];
}

/** How much the pod holds of one kind. */
export interface KindCount {
  readonly kind: string;
  readonly records: number;
  readonly current: number;
  readonly entries: number;
  /** With `by`, the value of each word it names, of the kinds the word is of. */
  readonly class?: string;
  readonly conditionStatus?: string;
  readonly entered?: boolean;
  readonly noneKnown?: boolean;
}

/** An import or an entry session, as `imports` lists it. */
export interface ImportRow {
  readonly id: string;
  readonly kind: "import" | "entry";
  readonly started: string | null;
  readonly label: string | null;
  readonly adapter: string | null;
  readonly documents: readonly string[];
  readonly documentRefs?: readonly string[];
  readonly added: number;
  readonly changed: number;
  readonly importedFor: ImportedFor | null;
}

/** Whom an import is for: the standing naming of it, by its reference, and the person it names, by theirs. */
export interface ImportedFor {
  readonly judgment: string;
  readonly person: string;
}

/** What a document held that the adapter did not carry. */
export interface NotCarried {
  readonly document: string;
  readonly place: string;
  readonly count: number;
  readonly first: string | null;
}

/** One thing an adapter reported of a document as it converted it: a value it did not write, or wrote with a loss. */
export interface AdapterGap {
  /** Its kind, a concept of the adapter's own scheme of gaps: one an app does not know it shows by the last part of its name. */
  readonly kind: string;
  /** The place in the document: a JSON Pointer, or an XPath for an XML document. */
  readonly at: string;
  readonly value: string | null;
  /** The record it is about; null where none was read from a place that holds it. */
  readonly record: string | null;
  readonly recordRef?: string;
}

/** What an adapter reported of one document. */
export interface DocumentGaps {
  readonly document: string;
  readonly documentRef?: string;
  /** Empty where it reported nothing; null where the pod does not know, the document kept before a runtime kept these. */
  readonly gaps: readonly AdapterGap[] | null;
}

export interface ImportRead extends ImportRow {
  readonly records: readonly {
    readonly record: string;
    readonly ref?: string;
    readonly kind: string;
    readonly revision: string;
    readonly revisionRef?: string;
    readonly arrived: "added" | "changed";
  }[];
  readonly notCarried: readonly NotCarried[];
  readonly adapterGaps: readonly DocumentGaps[];
  readonly findings: readonly string[];
}

/** The entry a record is in, as `entriesOf` gives it. */
export type EntryOf = { record: string; entry: string; entryRef?: string };

/** What a read of a record gives beside the rest when asked. */
export type RecordInclude = "identifiers" | "adapterGaps";

/** The ask of each read: the read's name, and the arguments the store's call of that name takes. */
export type ReadAsk =
  | ({ readonly read: "entries" } & EntriesAsked)
  | {
      readonly read: "entry";
      readonly id: string;
      readonly include?: readonly IncludeAsked[];
    }
  | {
      readonly read: "record";
      readonly id: string;
      history?: boolean;
      /** The identifiers of a patient profile or an organization, never given unasked; what the adapter reported of the record. */
      readonly include?: readonly RecordInclude[];
    }
  | ({ readonly read: "counts" } & CountsAsked)
  | {
      readonly read: "imports";
      since?: string;
      order?: "asc" | "desc";
      limit?: number;
      cursor?: string;
    }
  | { readonly read: "import"; readonly id: string }
  | { readonly read: "entriesOf"; readonly records: readonly string[] }
  | {
      readonly read: "candidates";
      readonly entry: string | readonly string[];
    }
  | {
      readonly read: "notes";
      readonly limit?: number;
      readonly cursor?: string;
    };

/** Each read's answer, by its name: the store's own value, `null` for one thing the pod does not hold. */
export interface ReadAnswers {
  readonly entries: EntriesPage<EntrySummary>;
  readonly entry: EntryShown | null;
  readonly record: RecordRead | null;
  readonly counts: KindCount[];
  readonly imports: Page<ImportRow>;
  readonly import: ImportRead | null;
  readonly entriesOf: EntryOf[];
  readonly candidates: Candidate[];
  readonly notes: Page<NoteListed>;
}

export type ReadName = keyof ReadAnswers;

/** The answer to an ask of the read it names. */
export type ReadAnswer<A extends { readonly read: ReadName }> =
  ReadAnswers[A["read"]];

/** An ask the store refused, with the refusal's words. */
export interface Refused {
  readonly refused: string;
}
