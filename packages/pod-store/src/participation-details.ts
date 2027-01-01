import type { Database } from "@cascade-runtime/runtime";
import { notKnownOf, type NotKnownShown } from "./family-details.js";
import type { CodeInOtherSystem } from "./includes.js";
import {
  DOCUMENT_LISTS,
  DOCUMENT_ONES,
  type ParticipantShown,
  participantsShown,
  partsOf,
} from "./participants.js";
import {
  held,
  pooledOf,
  type PooledShown,
  saidAs,
  typed,
  words,
} from "./record-details.js";
import {
  byRecord,
  codedOf,
  type CodedShown,
  firsts,
  type LinkedRecordShown,
  nodesOf,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import type { Meanings } from "./meanings.js";
import type { ShortReferences } from "./short-references.js";
import { long } from "./terms.js";

// What a member's version says of who did what, at which visit and where, and what a visit's own version says (the
// vocabulary's api/entry.schema.json). `recordsOfVisit` and `partsOfVisit` are worked out on read from the versions
// that name the visit: no query of the vocabulary's gives them.

export interface ParticipationShown {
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
  readonly notKnown?: readonly NotKnownShown[];
}

const VISIT = "cascade:HealthcareEncounter";
/** The kinds whose absent values are read here; a family history's are read with its own (`family-details.ts`). */
const ABSENCES = [VISIT, "cascade:HealthcarePractitioner"];

/** The parts of an act, a result or a report, which no kept document's header names. */
const LISTS = {
  ...DOCUMENT_LISTS,
  performers: "cascade:performer",
  resultPerformers: "cascade:resultPerformer",
  reportIssuers: "cascade:reportIssuer",
  resultsInterpreters: "cascade:resultsInterpreter",
  requesters: "cascade:requester",
  intendedPerformers: "cascade:intendedPerformer",
  medicationReceivers: "cascade:medicationReceiver",
  encounterParticipants: "cascade:encounterParticipant",
};
const ONES = {
  ...DOCUMENT_ONES,
  recorder: "cascade:recorder",
  asserter: "cascade:asserter",
  manufacturer: "cascade:manufacturer",
};

/** The parts a dispense request names, by the key a member gives each under. */
const REQUEST_LISTS = {
  dispenseRequesters: "cascade:requester",
  intendedDispensers: "cascade:intendedDispenser",
};
const DISPENSE_REQUEST = "cascade:dispenseRequest";
const SUBSTITUTION = "cascade:dispensedSubstitution";
const RESPONSIBLE = "cascade:substitutionResponsibleParty";

const ENCOUNTER = "cascade:encounter";
const LOCATION = "cascade:locationName";
const ABSENT = "cascade:valueAbsentForReason";
const CLASS = "cascade:encounterClassCode";
const TYPES = [
  "cascade:encounterTypeName",
  "cascade:encounterTypeCode",
  "cascade:encounterTypeCodeInOtherSystem",
] as const;
const PERIOD = {
  start: "cascade:encounterPeriodStart",
  end: "cascade:encounterPeriodEnd",
};
const DISCHARGE = saidAs("encounterDischargeDisposition");
const DIAGNOSIS = "cascade:encounterDiagnosis";
const PROVIDER = "prov:wasAttributedTo";
const PART_OF = "dct:isPartOf";

/** The properties of the version each key is read from; a visit is asked who names it by the term that names it. */
const TERMS: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(
    Object.entries({ ...LISTS, ...ONES }).map(([key, term]) => [key, [term]]),
  ),
  dispenseRequesters: [DISPENSE_REQUEST],
  intendedDispensers: [DISPENSE_REQUEST],
  encounters: [ENCOUNTER],
  locationNames: [LOCATION],
  encounterClass: [CLASS],
  encounterTypes: TYPES,
  encounterPeriod: Object.values(PERIOD),
  dischargeDisposition: DISCHARGE,
  encounterDiagnoses: [DIAGNOSIS],
  serviceProvider: [PROVIDER],
  partOf: [PART_OF],
  recordsOfVisit: [ENCOUNTER],
  partsOfVisit: [PART_OF],
  notKnown: [ABSENT],
};

/** The keys a visit's version alone is given. */
const VISITS_OWN: ReadonlySet<string> = new Set([
  "encounterClass",
  "encounterTypes",
  "encounterPeriod",
  "dischargeDisposition",
  "encounterDiagnoses",
  "encounterParticipants",
  "serviceProvider",
  "partOf",
  "recordsOfVisit",
  "partsOfVisit",
]);

interface Member {
  readonly record: string;
  readonly version: string;
  readonly kind: string;
}

export interface Participation {
  /** What each member's version says, by version. */
  readonly members: ReadonlyMap<string, ParticipationShown>;
  /** Who is responsible for the substitution a dispense made, by version. */
  readonly responsible: ReadonlyMap<string, readonly ParticipantShown[]>;
}

/**
 * Those of each of `members` of the properties `asked`: one query for the versions' statements, one for the nodes that
 * hold participants, and those of `participantsShown`; a visit's also one for what names it and one for what is part
 * of it. A query is made only where there is something to read.
 */
export function participationDetails(
  db: Database,
  members: readonly Member[],
  asked: (term: string) => boolean,
  statementsOf: StatementsOf,
  references: ShortReferences,
  meanings?: Meanings,
): Participation {
  const found = new Map<string, ParticipationShown>();
  const responsible = new Map<string, readonly ParticipantShown[]>();
  const read = { members: found, responsible };
  const keys = new Set(
    Object.keys(TERMS).filter((key) => TERMS[key]!.some(asked)),
  );
  const substitutions = asked(SUBSTITUTION);
  if (members.length === 0 || (keys.size === 0 && !substitutions)) return read;
  const said = statementsOf(
    members.map(({ version }) => version),
    [
      ...new Set([
        ...[...keys].flatMap((key) => TERMS[key]!),
        ...(substitutions ? [SUBSTITUTION] : []),
      ]),
    ],
  );
  const nested = [...said.values()].flatMap((rows) => [
    ...nodesOf(rows, DISPENSE_REQUEST),
    ...nodesOf(rows, SUBSTITUTION),
  ]);
  const under: ReadonlyMap<string, readonly Row[]> =
    nested.length === 0
      ? new Map()
      : statementsOf(nested, [...Object.values(REQUEST_LISTS), RESPONSIBLE]);
  const links = [...Object.values(LISTS), ...Object.values(ONES)];
  const shown = participantsShown(
    [
      ...[...said.values()].flatMap((rows) =>
        links.flatMap((term) => nodesOf(rows, term)),
      ),
      ...[...under.values()].flatMap((rows) =>
        [...Object.values(REQUEST_LISTS), RESPONSIBLE].flatMap((term) =>
          nodesOf(rows, term),
        ),
      ),
    ],
    statementsOf,
    references,
  );
  const visits = members.filter(({ kind }) => kind === VISIT);
  const naming = keys.has("recordsOfVisit")
    ? namingOf(db, visits, ENCOUNTER, undefined)
    : new Map<string, string[]>();
  const parts = keys.has("partsOfVisit")
    ? namingOf(db, visits, PART_OF, VISIT)
    : new Map<string, string[]>();
  const absences = members.flatMap(({ version, kind }) =>
    ABSENCES.includes(kind) ? nodesOf(said.get(version) ?? [], ABSENT) : [],
  );
  const absent: ReadonlyMap<string, readonly Row[]> =
    absences.length === 0 ? new Map() : statementsOf(absences);
  const linkTerms = [ENCOUNTER, DIAGNOSIS, PROVIDER, PART_OF];
  const refs = references.ofMany([
    ...[...said.values()].flatMap((rows) =>
      linkTerms.flatMap((term) => nodesOf(rows, term)),
    ),
    ...[...naming.values(), ...parts.values()].flat(),
  ]);
  const linked = (records: readonly string[]): LinkedRecordShown[] =>
    records
      .map((record) => {
        const ref = refs.get(record);
        return { record: long(record), ...(ref === undefined ? {} : { ref }) };
      })
      .sort(byRecord);

  for (const { record, version, kind } of members) {
    const rows = said.get(version) ?? [];
    const visit = kind === VISIT;
    for (const node of nodesOf(rows, SUBSTITUTION)) {
      const of = nodesOf(under.get(node) ?? [], RESPONSIBLE).flatMap(
        (each) => shown.get(each) ?? [],
      );
      if (of.length > 0) responsible.set(version, of);
    }
    const request = nodesOf(rows, DISPENSE_REQUEST).flatMap(
      (node) => under.get(node) ?? [],
    );
    const all: ParticipationShown = {
      ...partsOf(rows, LISTS, ONES, shown),
      ...partsOf(request, REQUEST_LISTS, {}, shown),
      ...held("encounters", linked(nodesOf(rows, ENCOUNTER))),
      ...held("locationNames", words(rows, LOCATION)),
      ...(visit
        ? {
            ...held("encounterClass", typed(rows, CLASS)[0]),
            ...held("encounterTypes", pooledOf(rows, TYPES)),
            ...held("encounterPeriod", period(rows)),
            ...held("dischargeDisposition", codedOf(rows, DISCHARGE)),
            ...held("encounterDiagnoses", linked(nodesOf(rows, DIAGNOSIS))),
            ...held("serviceProvider", linked(nodesOf(rows, PROVIDER))[0]),
            ...held("partOf", linked(nodesOf(rows, PART_OF))[0]),
            ...held("recordsOfVisit", linked(naming.get(record) ?? [])),
            ...held("partsOfVisit", linked(parts.get(record) ?? [])),
          }
        : {}),
      ...(ABSENCES.includes(kind)
        ? held("notKnown", notKnownOf(rows, absent, meanings))
        : {}),
    };
    const asks = Object.fromEntries(
      Object.entries(all).filter(
        ([key]) => keys.has(key) && (visit || !VISITS_OWN.has(key)),
      ),
    ) as ParticipationShown;
    if (Object.keys(asks).length > 0) found.set(version, asks);
  }
  return read;
}

const period = (
  rows: readonly Row[],
): ParticipationShown["encounterPeriod"] => {
  const shown = firsts(rows, PERIOD);
  return Object.keys(shown).length === 0 ? undefined : shown;
};

/**
 * The records in an entry whose current versions name each of `visits` by `term`, by visit: those of the kind `only`
 * alone, when one is given.
 */
function namingOf(
  db: Database,
  visits: readonly Member[],
  term: string,
  only: string | undefined,
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  if (visits.length === 0) return found;
  for (const row of db
    .prepare(
      `SELECT DISTINCT link.object AS visit, current.record FROM json_each(?) wanted
       CROSS JOIN other link INDEXED BY other_value ON link.predicate = ? AND link.object = wanted.value
       CROSS JOIN current ON current.version = link.subject
       CROSS JOIN record ON record.iri = current.record
       WHERE record.kind = coalesce(?, record.kind)
         AND EXISTS (SELECT 1 FROM entry_member WHERE entry_member.record = current.record)`,
    )
    .all(
      JSON.stringify(visits.map(({ record }) => record)),
      term,
      only ?? null,
    )) {
    const visit = String(row["visit"]);
    let each = found.get(visit);
    if (each === undefined) found.set(visit, (each = []));
    each.push(String(row["record"]));
  }
  return found;
}
