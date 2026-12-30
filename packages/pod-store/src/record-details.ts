import {
  byRecord,
  codedOf,
  type CodedShown,
  compared,
  firsts,
  type LinkedRecordShown,
  MANY_SITED,
  nodesOf,
  type PeriodShown,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import { booleanValue } from "./result-value.js";
import type { CodeInOtherSystem } from "./includes.js";
import type { ShortReferences } from "./short-references.js";
import { isNode, long, objectOf } from "./terms.js";

// What a member's version says of a record of any kind beyond its name and status, and of a condition, an allergy, a
// vaccination or a procedure beside it: each in the source's words with its code beside it (the vocabulary's
// api/entry.schema.json). A result's own are in `result-details.ts`.

/** The words a fact gives a report its procedure names and the pod does not hold. */
export const REPORT_NOT_SENT = "a report the source named and did not send";

/** The words a fact gives a thing its property names and the pod does not hold, by the property. */
export const NOT_HELD: ReadonlyMap<string, string> = new Map([
  ["cascade:procedureReport", REPORT_NOT_SENT],
  ["dct:replaces", "a document this pod does not have"],
  ["cascade:appends", "a document this pod does not have"],
]);

/** Several things of one kind, pooled: which code belongs to which words is not kept. */
export interface PooledShown {
  readonly texts?: readonly string[];
  readonly codes?: readonly string[];
  readonly codesInOtherSystem?: readonly CodeInOtherSystem[];
}

/** A business identifier: no `system` on a result's whose source stated none. */
export interface IdentifierShown {
  readonly system?: string;
  readonly value: string;
}

export interface ReasonShown extends PooledShown {
  readonly conditions?: readonly LinkedRecordShown[];
}

export interface AgeBoundShown {
  readonly value: string;
  /** The UCUM code. */
  readonly unit?: string;
  readonly unitText?: string;
}

export interface AgeShown extends AgeBoundShown {
  readonly comparator?: string;
}

/** A time a source gave as something other than a date. No reader turns any of it into one. */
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
  /** A number, or the words the source gave. */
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
  /** The source's own reference to the device, which names no record of the pod's. */
  readonly link?: string;
}

/** What `MemberIncluded` holds of the above, each left out when the version states none. */
export interface RecordDetailsShown {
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
}

type Said = readonly [text: string, code: string, other: string];

/** The terms of a thing said in words and codes, by the stem of their names. */
export const saidAs = (stem: string): Said => [
  `cascade:${stem}Text`,
  `cascade:${stem}Code`,
  `cascade:${stem}CodeInOtherSystem`,
];

/** Each thing a version says once, in words and codes, by its key. */
const CODED = {
  conditionSeverity: saidAs("conditionSeverity"),
  conditionType: saidAs("conditionType"),
  route: saidAs("vaccinationRoute"),
  reportOrigin: saidAs("reportOrigin"),
  outcome: saidAs("procedureOutcome"),
};

/** Each thing a version may say several of, by its key. */
const POOLED = {
  bodySites: saidAs("bodySite"),
  subpotentReason: saidAs("subpotentReason"),
  complication: saidAs("procedureComplication"),
  followUp: saidAs("procedureFollowUp"),
  procedureMethod: saidAs("procedureMethod"),
  usedItems: saidAs("procedureUsed"),
};

const REASON = saidAs("reason");
const REASON_CONDITION = "cascade:reasonCondition";

/** Each link to records, by its key. */
const LINKS = {
  complicationConditions: "cascade:procedureComplicationCondition",
  reports: "cascade:procedureReport",
};

/** Each link to nodes of the version, by its key. */
const NODES = {
  stages: "cascade:stage",
  evidence: "cascade:evidence",
  protocolsApplied: "cascade:protocolApplied",
  vaccinationReactions: "cascade:vaccinationReaction",
  focalDevices: "cascade:focalDevice",
};

/** The terms of each time given as no date: the age's node, the range's two, the period's ends and the words. */
export const STATED = {
  statedOnset: {
    age: "cascade:ageAtOnset",
    low: "cascade:ageAtOnsetRangeLow",
    high: "cascade:ageAtOnsetRangeHigh",
    start: "cascade:onsetPeriodStart",
    end: "cascade:onsetPeriodEnd",
    text: "cascade:onsetText",
  },
  statedAbatement: {
    age: "cascade:ageAtAbatement",
    low: "cascade:ageAtAbatementRangeLow",
    high: "cascade:ageAtAbatementRangeHigh",
    start: "cascade:abatementPeriodStart",
    end: "cascade:abatementPeriodEnd",
    text: "cascade:abatementText",
  },
  // A procedure's period is its date and end date, never a stated time.
  statedPerformed: {
    age: "cascade:ageAtProcedure",
    low: "cascade:ageAtProcedureRangeLow",
    high: "cascade:ageAtProcedureRangeHigh",
    start: undefined,
    end: undefined,
    text: "cascade:procedurePerformedText",
  },
};

/** Each thing a version says once as a literal, by its key. */
const LITERALS = {
  vaccineExpirationDate: "cascade:vaccineExpirationDate",
  occurrenceText: "cascade:vaccinationOccurrenceText",
};

const SUBPOTENT = "cascade:subpotent";
const IDENTIFIER = "dct:identifier";
const NOTE = "cascade:addedNoteText";
const CATEGORY = "cascade:procedureCategory";

/** The terms each key is read from: a member asked for one of them is given the key whole. */
const TERMS: Readonly<Record<string, readonly string[]>> = {
  ...CODED,
  ...POOLED,
  ...Object.fromEntries(
    Object.entries({ ...LINKS, ...NODES, ...LITERALS }).map(([key, term]) => [
      key,
      [term],
    ]),
  ),
  ...Object.fromEntries(
    Object.entries(STATED).map(([key, terms]) => [
      key,
      Object.values(terms).filter((term) => term !== undefined),
    ]),
  ),
  reason: [...REASON, REASON_CONDITION],
  subpotent: [SUBPOTENT],
  identifiers: [IDENTIFIER],
  addedNoteTexts: [NOTE],
  procedureCategories: [CATEGORY],
};

export const bySystem = (a: CodeInOtherSystem, b: CodeInOtherSystem): number =>
  compared(a.system, b.system) || compared(a.code, b.code);

export const all = (rows: readonly Row[], term: string): Row[] =>
  rows.filter((row) => row["predicate"] === term);

export const words = (rows: readonly Row[], term: string): string[] =>
  all(rows, term).map(objectOf).sort(compared);

/** The literals of `term` that are typed by their system, each with it. */
export const typed = (
  rows: readonly Row[],
  term: string,
): CodeInOtherSystem[] =>
  all(rows, term)
    .map((row) => ({
      system: long(String(row["datatype"])),
      code: String(row["object"]),
    }))
    .sort(bySystem);

export function pooledOf(
  rows: readonly Row[],
  [text, code, other]: Said,
): PooledShown | undefined {
  const texts = words(rows, text);
  const codes = all(rows, code).filter(isNode).map(objectOf).sort(compared);
  const elsewhere = typed(rows, other);
  const shown: PooledShown = {
    ...(texts.length === 0 ? {} : { texts }),
    ...(codes.length === 0 ? {} : { codes }),
    ...(elsewhere.length === 0 ? {} : { codesInOtherSystem: elsewhere }),
  };
  return Object.keys(shown).length === 0 ? undefined : shown;
}

/** `{ [key]: value }` when there is one, else nothing. */
export const held = <K extends string, V>(
  key: K,
  value: V | undefined,
): { [key in K]?: V } =>
  value === undefined || (Array.isArray(value) && value.length === 0)
    ? {}
    : ({ [key]: value } as { [key in K]?: V });

/** A dose number or a number of doses: a number where the source gave one, else its words. */
function count(
  rows: readonly Row[],
  term: string,
): number | string | undefined {
  const [said] = all(rows, term);
  if (said === undefined) return undefined;
  const written = String(said["object"]);
  return said["datatype"] === "xsd:string" ? written : Number(written);
}

/** The quantity on the node `rows` link by `term`: its number as written, else its decimal, and its unit. */
export function quantityOf(
  rows: readonly Row[],
  term: string,
  nodes: ReadonlyMap<string, readonly Row[]>,
  comparator = true,
): AgeShown | undefined {
  const [node] = nodesOf(rows, term);
  const { written, decimal, ...units } = firsts(nodes.get(node ?? "") ?? [], {
    written: "cascade:writtenValue",
    decimal: "cascade:decimalValue",
    unit: "cascade:ucumUnit",
    unitText: "cascade:unitText",
    ...(comparator ? { comparator: "cascade:quantityComparator" } : {}),
  });
  const value = written ?? decimal;
  return value === undefined ? undefined : { value, ...units };
}

/** The terms of one time given as no date; a part its kind of time never has is left out. */
export interface StatedTerms {
  readonly age: string;
  readonly low: string;
  readonly high: string;
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly text?: string | undefined;
}

/** What the statements of `rows` and of their nodes, by name, say of one member's times that are no dates. */
export function statedTimeOf(
  rows: readonly Row[],
  terms: StatedTerms,
  nodes: ReadonlyMap<string, readonly Row[]>,
): StatedTimeShown | undefined {
  const quantity = (term: string, comparator: boolean) =>
    quantityOf(rows, term, nodes, comparator);
  const range = {
    ...held("low", quantity(terms.low, false)),
    ...held("high", quantity(terms.high, false)),
  };
  const period =
    terms.start === undefined || terms.end === undefined
      ? {}
      : firsts(rows, { start: terms.start, end: terms.end });
  const shown: StatedTimeShown = {
    ...held("age", quantity(terms.age, true)),
    ...(Object.keys(range).length === 0 ? {} : { ageRange: range }),
    ...(Object.keys(period).length === 0 ? {} : { period }),
    ...(terms.text === undefined ? {} : firsts(rows, { text: terms.text })),
  };
  return Object.keys(shown).length === 0 ? undefined : shown;
}

/**
 * The statements of the nodes under `roots`, by node: the nodes `roots` link by the terms of the first of `levels`, then
 * those these link by the next, and so on, with one query for each level that has a node.
 */
export function nodesUnder(
  roots: Iterable<readonly Row[]>,
  levels: readonly (readonly string[])[],
  statementsOf: StatementsOf,
): Map<string, Row[]> {
  const found = new Map<string, Row[]>();
  let from: (readonly Row[])[] = [...roots];
  for (const terms of levels) {
    const next = [
      ...new Set(
        from.flatMap((rows) => terms.flatMap((term) => nodesOf(rows, term))),
      ),
    ];
    if (next.length === 0) break;
    const said = statementsOf(next);
    for (const [node, rows] of said) found.set(node, rows);
    from = [...said.values()];
  }
  return found;
}

/**
 * The details of each of `members`, by version, of the properties `asked`: one query for the versions' statements, one
 * for the statements of the nodes they link to and one for the references of the records they name, each only when there
 * is something to read.
 */
export function recordDetails(
  members: readonly { readonly version: string; readonly kind: string }[],
  asked: (term: string) => boolean,
  statementsOf: StatementsOf,
  references: ShortReferences,
): Map<string, RecordDetailsShown> {
  const found = new Map<string, RecordDetailsShown>();
  const keys = new Set(
    Object.keys(TERMS).filter((key) => TERMS[key]!.some(asked)),
  );
  if (keys.size === 0 || members.length === 0) return found;
  const said = statementsOf(
    members.map(({ version }) => version),
    [...new Set([...keys].flatMap((key) => TERMS[key]!))],
  );
  const nodeTerms = [
    ...Object.values(NODES),
    ...Object.values(STATED).flatMap(({ age, low, high }) => [age, low, high]),
  ];
  const nodes = statementsOf([
    ...new Set(
      [...said.values()].flatMap((rows) =>
        nodeTerms.flatMap((term) => nodesOf(rows, term)),
      ),
    ),
  ]);
  const linkTerms = [
    ...Object.values(LINKS),
    REASON_CONDITION,
    "cascade:stageAssessment",
    "cascade:evidenceDetail",
    "cascade:vaccinationReactionDetail",
  ];
  const linked = [...said.values(), ...nodes.values()].flatMap((rows) =>
    linkTerms.flatMap((term) => nodesOf(rows, term)),
  );
  const refs =
    linked.length === 0 ? new Map<string, string>() : references.ofMany(linked);
  const records = (rows: readonly Row[], term: string): LinkedRecordShown[] =>
    nodesOf(rows, term)
      .map((record) => {
        const ref = refs.get(record);
        return { record: long(record), ...(ref === undefined ? {} : { ref }) };
      })
      .sort(byRecord);

  const under = <T>(
    rows: readonly Row[],
    term: string,
    shown: (of: readonly Row[]) => T,
  ): (T & { node: string })[] =>
    nodesOf(rows, term).map((node) => ({
      node: long(node),
      ...shown(nodes.get(node) ?? []),
    }));

  for (const { version, kind } of members) {
    const rows = said.get(version);
    if (rows === undefined) continue;
    const reason = {
      ...pooledOf(rows, REASON),
      ...held("conditions", records(rows, REASON_CONDITION)),
    };
    const identifiers = typed(rows, IDENTIFIER).map(({ system, code }) =>
      // An identifier written as a plain string, or as an IRI, names no system.
      system === XSD_STRING || system === ""
        ? { value: code }
        : { system, value: code },
    );
    const [subpotent] = all(rows, SUBPOTENT);
    const shown: RecordDetailsShown = {
      ...held("identifiers", identifiers),
      ...held("addedNoteTexts", words(rows, NOTE)),
      ...(Object.keys(reason).length === 0 ? {} : { reason }),
      ...Object.fromEntries(
        Object.entries(CODED).flatMap(([key, terms]) => {
          const is = codedOf(rows, terms);
          return is === undefined ? [] : [[key, is]];
        }),
      ),
      ...Object.fromEntries(
        Object.entries(POOLED).flatMap(([key, terms]) => {
          const is =
            key === "bodySites" && !MANY_SITED.includes(kind)
              ? undefined
              : pooledOf(rows, terms);
          return is === undefined ? [] : [[key, is]];
        }),
      ),
      ...Object.fromEntries(
        Object.entries(STATED).flatMap(([key, terms]) => {
          const is = statedTimeOf(rows, terms, nodes);
          return is === undefined ? [] : [[key, is]];
        }),
      ),
      ...firsts(rows, LITERALS),
      ...(subpotent === undefined
        ? {}
        : { subpotent: booleanValue(objectOf(subpotent)) }),
      ...held(
        "complicationConditions",
        records(rows, LINKS.complicationConditions),
      ),
      ...held("reports", records(rows, LINKS.reports)),
      ...held("procedureCategories", typed(rows, CATEGORY)),
      ...held(
        "stages",
        under(rows, NODES.stages, (of) => ({
          ...held("summary", codedOf(of, saidAs("stageSummary"))),
          ...held("type", codedOf(of, saidAs("stageType"))),
          ...held("assessments", records(of, "cascade:stageAssessment")),
        })),
      ),
      ...held(
        "evidence",
        under(rows, NODES.evidence, (of) => ({
          ...held("code", pooledOf(of, saidAs("evidence"))),
          ...held("details", records(of, "cascade:evidenceDetail")),
        })),
      ),
      ...held(
        "protocolsApplied",
        under(rows, NODES.protocolsApplied, (of) => ({
          ...held("doseNumber", count(of, "cascade:doseNumber")),
          ...firsts(of, { series: "cascade:protocolSeries" }),
          ...held("seriesDoses", count(of, "cascade:seriesDoses")),
          ...held("targetDisease", pooledOf(of, saidAs("targetDisease"))),
        })),
      ),
      ...held(
        "vaccinationReactions",
        under(rows, NODES.vaccinationReactions, (of) => {
          const [reported] = all(of, "cascade:vaccinationReactionReported");
          const manifested = pooledOf(of, saidAs("reactionManifestation"));
          return {
            ...firsts(of, { date: "cascade:vaccinationReactionDate" }),
            ...held(
              "detail",
              records(of, "cascade:vaccinationReactionDetail")[0],
            ),
            ...(reported === undefined
              ? {}
              : { reported: booleanValue(objectOf(reported)) }),
            ...held("manifestationTexts", manifested?.texts),
            ...held("manifestationCodes", manifested?.codes),
            ...held(
              "manifestationCodesInOtherSystem",
              manifested?.codesInOtherSystem,
            ),
          };
        }),
      ),
      ...held(
        "focalDevices",
        under(rows, NODES.focalDevices, (of) => ({
          ...held("action", codedOf(of, saidAs("focalDeviceAction"))),
          ...firsts(of, {
            text: "cascade:focalDeviceText",
            link: "cascade:focalDeviceLink",
          }),
        })),
      ),
    };
    if (Object.keys(shown).length > 0) found.set(version, shown);
  }
  return found;
}

/** The datatype of a plain string: an identifier typed so names no system. */
const XSD_STRING = "http://www.w3.org/2001/XMLSchema#string";
