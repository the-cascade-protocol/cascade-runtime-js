import { OWL, values } from "../rows.js";
import { CASCADE } from "./constants.js";
import { currentOfKind, described } from "./references-index.js";
import type { Described, Fact, TablesContext } from "./types.js";

/** The relations of a drug class row, in the order a code's page lists them. */
const RELATIONS = [
  `${CASCADE}establishedPharmacologicClass`,
  `${CASCADE}mechanismOfActionClass`,
  `${CASCADE}physiologicEffectClass`,
  `${CASCADE}chemicalStructureClass`,
];

/** A class row, before `facts` names its codes. */
interface ClassOf {
  readonly relation: string;
  readonly class: string;
  readonly through?: string;
}

/** A relation a code has no class for though a different form of its ingredient has one. */
interface WithheldOf {
  readonly relation: string;
  readonly ingredient: string;
}

export async function classedElsewhere(
  context: TablesContext,
  codes: readonly string[],
): Promise<Map<string, string[]>> {
  const references = await context.references();
  const [held, ingredients] = [
    currentOfKind(
      references,
      context.options.preference,
      `${CASCADE}DrugClasses`,
    ),
    currentOfKind(
      references,
      context.options.preference,
      `${CASCADE}ProductIngredients`,
    ),
  ];
  const found = new Map<string, string[]>();
  for (const code of codes) {
    const elsewhere = new Set(
      (await classes(context, code, held, ingredients)).flatMap(
        ({ withheld }) => withheld.map(({ ingredient }) => ingredient),
      ),
    );
    if (elsewhere.size > 0) found.set(code, [...elsewhere].sort());
  }
  return found;
}

/**
 * In each drug classes version, the classes of the code, by `tables/medication-classes-through-precise-ingredients.rq`'s
 * rule, relation by relation, for each ingredient a product ingredients version maps the code to: a class row on the
 * code itself is its class; else the classes of its own precise ingredients that are forms of that ingredient, when
 * one or more bear a row of the relation; else, in a version that states precise ingredients, the ingredient's own.
 * Nothing else: a relation the code reaches no class for, though a different form of its ingredient bears one, is
 * withheld, naming the ingredient, for RxNorm does not tie the code to that form. Only a version that states precise
 * ingredients says that: one that states none is silent on forms, so it withholds nothing.
 */
export async function classes(
  context: TablesContext,
  code: string,
  held: readonly Fact[],
  ingredients: readonly Fact[],
): Promise<(Fact & { in: ClassOf[]; withheld: WithheldOf[] })[]> {
  if (held.length === 0) return [];
  const maps = await Promise.all(
    ingredients.map(async ({ version }) => ({
      version,
      stating: (await context.reads.stating(version)) !== undefined,
    })),
  );
  return (
    await Promise.all(
      held.map(async (fact) => {
        const classesOf = async (
          on: string,
        ): Promise<Map<string, Set<string>>> => {
          const byRelation = new Map<string, Set<string>>();
          const found = await context.reads.found(fact.version, [on]);
          for (const subject of found.get(on) ?? []) {
            const rows = await context.reads.rowsAbout(fact.version, subject);
            const [relation] = values(rows, `${OWL}annotatedProperty`);
            const [target] = values(rows, `${OWL}annotatedTarget`);
            if (relation !== undefined && target !== undefined)
              byRelation.set(
                relation,
                (byRelation.get(relation) ?? new Set()).add(target),
              );
          }
          return byRelation;
        };
        // The step a class was reached at (0 the code, 1 its own precise ingredient, 2 the ingredient) and the code it is on.
        const found = new Map<string, { step: number; of: ClassOf }>();
        const keep = (
          relation: string,
          target: string,
          step: number,
          on: string,
        ): void => {
          const key = `${relation} ${target}`;
          const before = found.get(key);
          if (
            before === undefined ||
            step < before.step ||
            (step === before.step && on < (before.of.through ?? code))
          )
            found.set(key, {
              step,
              of: {
                relation,
                class: target,
                ...(step > 0 && { through: on }),
              },
            });
        };
        const mine = await classesOf(code);
        for (const [relation, targets] of mine)
          for (const target of targets) keep(relation, target, 0, code);
        // A different form of an ingredient that bears a relation's rows, by the relation.
        const elsewhere = new Map<string, Set<string>>();
        for (const { version, stating } of maps)
          for (const ingredient of await context.reads.mapsTo(version, code)) {
            const forms: string[] = [];
            for (const form of await context.reads.precise(version, code))
              if (
                (await context.reads.mapsTo(version, form)).includes(ingredient)
              )
                forms.push(form);
            const own = await classesOf(ingredient);
            const bearing = await Promise.all(
              forms.map(async (form) => [form, await classesOf(form)] as const),
            );
            const othersBear = new Set<string>();
            for (const other of await context.reads.mappedFrom(
              version,
              ingredient,
            ))
              if (other !== code && other !== ingredient)
                for (const relation of (await classesOf(other)).keys())
                  othersBear.add(relation);
            for (const relation of RELATIONS) {
              if (mine.has(relation)) continue;
              const by = bearing.filter(([, classes]) => classes.has(relation));
              if (by.length > 0)
                for (const [form, classes] of by)
                  for (const target of classes.get(relation)!)
                    keep(relation, target, 1, form);
              else if (stating && own.has(relation))
                for (const target of own.get(relation)!)
                  keep(relation, target, 2, ingredient);
              else if (stating && othersBear.has(relation))
                elsewhere.set(
                  relation,
                  (elsewhere.get(relation) ?? new Set()).add(ingredient),
                );
            }
          }
        const reached = new Set(
          [...found.values()].map(({ of }) => of.relation),
        );
        const withheld = new Map<string, WithheldOf>();
        for (const [relation, ingredients] of elsewhere)
          if (!reached.has(relation))
            for (const ingredient of ingredients)
              withheld.set(`${relation} ${ingredient}`, {
                relation,
                ingredient,
              });
        const each = [...found.values()]
          .map(({ of }) => of)
          .sort(
            (a, b) =>
              RELATIONS.indexOf(a.relation) - RELATIONS.indexOf(b.relation) ||
              a.class.localeCompare(b.class),
          );
        const left = [...withheld.values()].sort(
          (a, b) =>
            RELATIONS.indexOf(a.relation) - RELATIONS.indexOf(b.relation),
        );
        return each.length === 0 && left.length === 0
          ? []
          : [{ ...fact, in: each, withheld: left }];
      }),
    )
  ).flat();
}

/**
 * The codes, then their ingredients and their own precise ingredients in each of the product ingredients versions:
 * the codes a class of the codes may be on.
 */
async function classedOn(
  context: TablesContext,
  codes: readonly string[],
  versions: readonly string[],
): Promise<Set<string>> {
  const on = new Set(codes);
  for (const version of versions)
    for (const code of codes)
      for (const each of [
        ...(await context.reads.mapsTo(version, code)),
        ...(await context.reads.precise(version, code)),
      ])
        on.add(each);
  return on;
}

export async function reached(
  context: TablesContext,
  codes: readonly string[],
): Promise<Described[]> {
  const references = await context.references();
  const current = (kind: string): string[] =>
    currentOfKind(references, context.options.preference, kind).map(
      ({ version }) => version,
    );
  const ingredients = current(`${CASCADE}ProductIngredients`);
  const on = await classedOn(context, codes, ingredients);
  const read = async (version: string, among: ReadonlySet<string>) =>
    described(references, version, await context.reads.triples(version, among));
  return Promise.all([
    ...ingredients.map(async (version) => {
      const stating = await context.reads.stating(version);
      return read(
        version,
        stating === undefined ? on : new Set(on).add(stating),
      );
    }),
    ...current(`${CASCADE}DrugClasses`).map((version) => read(version, on)),
  ]);
}
