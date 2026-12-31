import type { CodeInOtherSystem } from "./includes.js";
import type { ParticipantShown } from "./participants.js";
import {
  type AgeShown,
  held,
  nodesUnder,
  type PooledShown,
  pooledOf,
  quantityOf,
  saidAs,
  typed,
} from "./record-details.js";
import {
  codedOf,
  type CodedShown,
  firsts,
  nodesOf,
  type Row,
  type StatementsOf,
} from "./result-details.js";
import { booleanValue } from "./result-value.js";
import { long, objectOf } from "./terms.js";

// What a medication's or a dispense's version says of its product, its request and its handing over (the vocabulary's
// api/entry.schema.json). What a prescriber allows of substitution and what a dispense did are two keys, never one.

/** A ratio, each side as its source states it; a side it did not give is left out. */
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

export interface MedicationDetailsShown {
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
}

const KINDS: readonly string[] = [
  "cascade:PrescribedOrReportedMedication",
  "cascade:MedicationDispense",
];

const FORM = saidAs("medicationForm");
const INGREDIENT = "cascade:ingredient";
const STRENGTH_NUMERATOR = "cascade:ingredientStrengthNumerator";
const STRENGTH_DENOMINATOR = "cascade:ingredientStrengthDenominator";
const BATCH = "cascade:batch";
const PACKAGE_NUMERATOR = "cascade:medicationPackageAmountNumerator";
const PACKAGE_DENOMINATOR = "cascade:medicationPackageAmountDenominator";
const CATEGORY = "cascade:medicationCategory";
const PRIORITY = "cascade:medicationRequestPriority";
const REQUESTED = "cascade:requestedSubstitution";
const DISPENSED = "cascade:dispensedSubstitution";
const REQUEST = "cascade:dispenseRequest";
const INTERVAL = "cascade:dispenseInterval";
const INITIAL_FILL = "cascade:initialFill";

/** The properties of the version each key is read from. */
const TERMS: Readonly<Record<keyof MedicationDetailsShown, readonly string[]>> =
  {
    medicationForm: FORM,
    ingredients: [INGREDIENT],
    batch: [BATCH],
    packageAmount: [PACKAGE_NUMERATOR, PACKAGE_DENOMINATOR],
    medicationCategories: [CATEGORY],
    requestPriority: [PRIORITY],
    requestedSubstitution: [REQUESTED],
    dispensedSubstitution: [DISPENSED],
    dispenseInterval: [REQUEST],
    initialFill: [REQUEST],
  };

/** The terms a key is asked by besides those it is read from: a term of the node its version links. */
const ALSO: Readonly<Record<string, string>> = {
  dispenseInterval: INTERVAL,
  initialFill: INITIAL_FILL,
};

/** The links to nodes, level by level from the version. */
const LEVELS = [
  [
    INGREDIENT,
    BATCH,
    PACKAGE_NUMERATOR,
    PACKAGE_DENOMINATOR,
    REQUESTED,
    DISPENSED,
    REQUEST,
  ],
  [STRENGTH_NUMERATOR, STRENGTH_DENOMINATOR, INTERVAL, INITIAL_FILL],
  ["cascade:initialFillDuration", "cascade:initialFillQuantity"],
];

/**
 * Those of each of `members` that is a medication or a dispense, by version, of the keys `asked`: one query for the
 * versions' statements and one for each level of nodes under them.
 */
export function medicationDetails(
  members: readonly { readonly version: string; readonly kind: string }[],
  asked: (term: string) => boolean,
  statementsOf: StatementsOf,
): Map<string, MedicationDetailsShown> {
  const found = new Map<string, MedicationDetailsShown>();
  const keys = new Set(
    Object.entries(TERMS)
      .filter(([key, terms]) =>
        [...terms, ...(ALSO[key] === undefined ? [] : [ALSO[key]])].some(asked),
      )
      .map(([key]) => key),
  ) as ReadonlySet<keyof MedicationDetailsShown>;
  const versions = members.flatMap(({ version, kind }) =>
    KINDS.includes(kind) ? [version] : [],
  );
  if (keys.size === 0 || versions.length === 0) return found;
  const said = statementsOf(versions, [
    ...new Set([...keys].flatMap((key) => TERMS[key])),
  ]);
  const nodes = nodesUnder(said.values(), LEVELS, statementsOf);
  const ratio = (
    rows: readonly Row[],
    numerator: string,
    denominator: string,
  ): RatioShown | undefined => {
    const shown: RatioShown = {
      ...held("numerator", quantityOf(rows, numerator, nodes)),
      ...held("denominator", quantityOf(rows, denominator, nodes)),
    };
    return Object.keys(shown).length === 0 ? undefined : shown;
  };
  const under = <T>(
    rows: readonly Row[],
    term: string,
    shown: (of: readonly Row[]) => T,
  ): (T & { node: string })[] =>
    nodesOf(rows, term).map((node) => ({
      node: long(node),
      ...shown(nodes.get(node) ?? []),
    }));
  const flag = <K extends string>(
    rows: readonly Row[],
    key: K,
    term: string,
  ): { [key in K]?: boolean } => {
    const said = rows.find((row) => row["predicate"] === term);
    return said === undefined
      ? {}
      : ({ [key]: booleanValue(objectOf(said)) } as { [key in K]?: boolean });
  };

  for (const version of versions) {
    const rows = said.get(version);
    if (rows === undefined) continue;
    const [request] = nodesOf(rows, REQUEST);
    const supply = nodes.get(request ?? "") ?? [];
    const all: MedicationDetailsShown = {
      ...held("medicationForm", codedOf(rows, FORM)),
      ...held(
        "ingredients",
        under(rows, INGREDIENT, (of) => ({
          ...held("item", codedOf(of, saidAs("ingredient"))),
          ...flag(of, "isActive", "cascade:ingredientIsActive"),
          ...held(
            "strength",
            ratio(of, STRENGTH_NUMERATOR, STRENGTH_DENOMINATOR),
          ),
        })),
      ),
      // A version has one batch and one substitution at most.
      ...held(
        "batch",
        under(rows, BATCH, (of) =>
          firsts(of, {
            lotNumber: "cascade:batchLotNumber",
            expirationDate: "cascade:batchExpirationDate",
          }),
        )[0],
      ),
      ...held(
        "packageAmount",
        ratio(rows, PACKAGE_NUMERATOR, PACKAGE_DENOMINATOR),
      ),
      ...held("medicationCategories", typed(rows, CATEGORY)),
      ...firsts(rows, { requestPriority: PRIORITY }),
      ...held(
        "requestedSubstitution",
        under(rows, REQUESTED, (of) => ({
          ...flag(of, "allowed", "cascade:substitutionAllowed"),
          ...held("allowedAs", codedOf(of, saidAs("substitutionAllowed"))),
          ...held("reason", codedOf(of, saidAs("substitutionReason"))),
        }))[0],
      ),
      ...held(
        "dispensedSubstitution",
        under(rows, DISPENSED, (of) => ({
          ...flag(of, "wasSubstituted", "cascade:wasSubstituted"),
          ...held("type", codedOf(of, saidAs("substitutionType"))),
          ...held("reason", pooledOf(of, saidAs("substitutionReason"))),
        }))[0],
      ),
      ...held("dispenseInterval", quantityOf(supply, INTERVAL, nodes)),
      ...held(
        "initialFill",
        under(supply, INITIAL_FILL, (of) => ({
          ...held(
            "duration",
            quantityOf(of, "cascade:initialFillDuration", nodes),
          ),
          ...held(
            "quantity",
            quantityOf(of, "cascade:initialFillQuantity", nodes),
          ),
        }))[0],
      ),
    };
    const shown = Object.fromEntries(
      Object.entries(all).filter(([key]) =>
        keys.has(key as keyof MedicationDetailsShown),
      ),
    ) as MedicationDetailsShown;
    if (Object.keys(shown).length > 0) found.set(version, shown);
  }
  return found;
}
