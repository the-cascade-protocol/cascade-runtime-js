import type { CodeInOtherSystem } from "./includes.js";
import {
  type AgeShown,
  all,
  held,
  nodesUnder,
  saidAs,
  STATED,
  type StatedTimeShown,
  statedTimeOf,
  type StatedTerms,
  typed,
  words,
} from "./record-details.js";
import {
  codedOf,
  type CodedShown,
  compared,
  firsts,
  nodesOf,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import type { Meanings } from "./meanings.js";
import { booleanValue } from "./result-value.js";
import { isNode, long, objectOf } from "./terms.js";

// What a family history's version says of one relative (the vocabulary's api/entry.schema.json). Every value here is
// the relative's: none is ever read as the person's.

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
  /** Left out is unknown, never false. */
  readonly contributedToDeath?: boolean;
  readonly onset?: StatedTimeShown;
  readonly addedNoteTexts?: readonly string[];
}

/** A value a source gave a reason for not giving: by codes, in its own words, or both. */
export interface NotKnownShown {
  readonly property: string;
  /** The codes; empty for a reason in words alone. */
  readonly reasons: readonly string[];
  /** The source's words, as written; left out when it gave none. */
  readonly words?: readonly string[];
  /** What HL7 calls each of the codes, where the read has the vocabulary's terms; left out when none has a name. */
  readonly labels?: readonly string[];
}

/** A reason as a read gives it. */
export function reasonShown(
  property: string,
  reasons: readonly string[],
  words: readonly string[],
  meanings: Meanings | undefined,
): NotKnownShown {
  return {
    property,
    reasons,
    ...held("words", words),
    ...held("labels", meanings?.labelsOf(reasons) ?? []),
  };
}

export interface FamilyDetailsShown {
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
}

const FAMILY = "cascade:FamilyMemberHistory";

const STATUS = "cascade:familyHistoryStatus";
const RELATIONSHIP_TEXT = "cascade:relationshipToSubjectText";
const RELATIONSHIP_CODE = "cascade:relationshipToSubject";
const NAME = "foaf:name";
const BIRTH_SEX = "cascade:birthSex";
const GENDER = "cascade:administrativeGender";
const BORN = {
  date: "cascade:dateOfBirth",
  asWritten: "cascade:bornAsWritten",
  periodStart: "cascade:bornPeriodStart",
  periodEnd: "cascade:bornPeriodEnd",
};
const RELATIVE_AGE: StatedTerms = {
  age: "cascade:relativeAge",
  low: "cascade:relativeAgeRangeLow",
  high: "cascade:relativeAgeRangeHigh",
  text: "cascade:relativeAgeText",
};
const ESTIMATED = "cascade:relativeAgeIsEstimated";
const DEATH_AGE: StatedTerms = {
  age: "cascade:ageAtDeath",
  low: "cascade:ageAtDeathRangeLow",
  high: "cascade:ageAtDeathRangeHigh",
};
const DECEASED = "cascade:deceased";
const DATE_OF_DEATH = "cascade:dateOfDeath";
const DECEASED_TEXT = "cascade:deceasedText";
const CONDITION = "cascade:familyMemberCondition";
const ABSENT = "cascade:valueAbsentForReason";

const quantities = ({ age, low, high }: StatedTerms): string[] => [
  age,
  low,
  high,
];

const present = (terms: StatedTerms): string[] =>
  [...quantities(terms), terms.text].filter((term) => term !== undefined);

/** The properties of the version each key is read from. */
const TERMS: Readonly<Record<keyof FamilyDetailsShown, readonly string[]>> = {
  familyHistoryStatus: [STATUS],
  relationship: [RELATIONSHIP_TEXT, RELATIONSHIP_CODE],
  relativeName: [NAME],
  birthSex: [BIRTH_SEX],
  administrativeGender: [GENDER],
  born: Object.values(BORN),
  relativeAge: [...present(RELATIVE_AGE), ESTIMATED],
  deceased: [DECEASED],
  dateOfDeath: [DATE_OF_DEATH],
  ageAtDeath: quantities(DEATH_AGE),
  deceasedText: [DECEASED_TEXT],
  conditions: [CONDITION],
  notKnown: [ABSENT],
};

/** The links to nodes, level by level from the version. */
const LEVELS = [
  [CONDITION, ABSENT, ...quantities(RELATIVE_AGE), ...quantities(DEATH_AGE)],
  quantities(STATED.statedOnset),
];

const booleanAt = <K extends string>(
  rows: readonly Row[],
  key: K,
  term: string,
): { [key in K]?: boolean } => {
  const [said] = all(rows, term);
  return said === undefined
    ? {}
    : ({ [key]: booleanValue(objectOf(said)) } as { [key in K]?: boolean });
};

const some = <T extends object>(shown: T): T | undefined =>
  Object.keys(shown).length === 0 ? undefined : shown;

/**
 * The relationship in words and codes. One property states a code, as an IRI or as a literal typed by its system.
 */
function relationshipOf(rows: readonly Row[]): CodedShown | undefined {
  const [text] = words(rows, RELATIONSHIP_TEXT);
  const said = all(rows, RELATIONSHIP_CODE);
  const codes = said.filter(isNode).map(objectOf).sort(compared);
  const elsewhere = typed(
    said.filter((row) => !isNode(row)),
    RELATIONSHIP_CODE,
  );
  return some<CodedShown>({
    ...(text === undefined ? {} : { text }),
    ...(codes.length === 0 ? {} : { codes }),
    ...(elsewhere.length === 0 ? {} : { codesInOtherSystem: elsewhere }),
  });
}

/** Each value the version says is absent for a reason, by its property, with every reason given, by a code or in words. */
export function notKnownOf(
  rows: readonly Row[],
  nodes: ReadonlyMap<string, readonly Row[]>,
  meanings?: Meanings,
): NotKnownShown[] {
  const found = new Map<string, Row[]>();
  for (const node of nodesOf(rows, ABSENT)) {
    const of = nodes.get(node) ?? [];
    for (const property of nodesOf(of, "cascade:absentValueProperty"))
      found.set(long(property), [...(found.get(long(property)) ?? []), ...of]);
  }
  return [...found]
    .map(([property, of]) =>
      reasonShown(
        property,
        nodesOf(of, "cascade:absentReasonCode").map(long).sort(compared),
        [...new Set(words(of, "cascade:absentReasonText"))],
        meanings,
      ),
    )
    .filter(({ reasons, words }) => reasons.length > 0 || words !== undefined)
    .sort((a, b) => compared(a.property, b.property));
}

/**
 * Those of each of `members` that is a family history, by version, of the keys `asked`: one query for the versions'
 * statements and one for each level of nodes under them.
 */
export function familyDetails(
  members: readonly { readonly version: string; readonly kind: string }[],
  asked: (term: string) => boolean,
  statementsOf: StatementsOf,
  meanings?: Meanings,
): Map<string, FamilyDetailsShown> {
  const found = new Map<string, FamilyDetailsShown>();
  const keys = new Set(
    Object.entries(TERMS)
      .filter(([, terms]) => terms.some(asked))
      .map(([key]) => key),
  ) as ReadonlySet<keyof FamilyDetailsShown>;
  const versions = members.flatMap(({ version, kind }) =>
    kind === FAMILY ? [version] : [],
  );
  if (keys.size === 0 || versions.length === 0) return found;
  const said = statementsOf(versions, [
    ...new Set([...keys].flatMap((key) => TERMS[key])),
  ]);
  const nodes = nodesUnder(said.values(), LEVELS, statementsOf);

  for (const version of versions) {
    const rows = said.get(version);
    if (rows === undefined) continue;
    const age = statedTimeOf(rows, RELATIVE_AGE, nodes);
    const conditions = nodesOf(rows, CONDITION).map(
      (node): FamilyConditionShown => {
        const of = nodes.get(node) ?? [];
        return {
          node: long(node),
          ...held("condition", codedOf(of, saidAs("familyCondition"))),
          ...held("outcome", codedOf(of, saidAs("familyConditionOutcome"))),
          ...booleanAt(of, "contributedToDeath", "cascade:contributedToDeath"),
          ...held("onset", statedTimeOf(of, STATED.statedOnset, nodes)),
          ...held("addedNoteTexts", words(of, "cascade:addedNoteText")),
        };
      },
    );
    const [name] = words(rows, NAME);
    const all: FamilyDetailsShown = {
      ...firsts(rows, {
        familyHistoryStatus: STATUS,
        administrativeGender: GENDER,
        dateOfDeath: DATE_OF_DEATH,
        deceasedText: DECEASED_TEXT,
      }),
      ...held("relationship", relationshipOf(rows)),
      ...held("relativeName", name),
      ...held("birthSex", typed(rows, BIRTH_SEX)),
      ...held("born", some(firsts(rows, BORN))),
      ...held(
        "relativeAge",
        some<RelativeAgeShown>({
          ...age,
          ...booleanAt(rows, "estimated", ESTIMATED),
        }),
      ),
      ...booleanAt(rows, "deceased", DECEASED),
      ...held("ageAtDeath", statedTimeOf(rows, DEATH_AGE, nodes)),
      ...held("conditions", conditions),
      ...held("notKnown", notKnownOf(rows, nodes, meanings)),
    };
    const shown = Object.fromEntries(
      Object.entries(all).filter(([key]) =>
        keys.has(key as keyof FamilyDetailsShown),
      ),
    ) as FamilyDetailsShown;
    if (Object.keys(shown).length > 0) found.set(version, shown);
  }
  return found;
}
