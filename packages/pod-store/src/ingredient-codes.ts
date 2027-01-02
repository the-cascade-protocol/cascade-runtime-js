import type { Database } from "@cascade-runtime/runtime";
import { HAS_ACTIVE_INGREDIENT } from "./ingredient-names.js";
import { TableRows } from "./tables.js";
import { short } from "./terms.js";

const OWL = "http://www.w3.org/2002/07/owl#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const SOURCE = short(`${OWL}annotatedSource`);
const TARGET = short(`${OWL}annotatedTarget`);
const INGREDIENTS = "cascade:ProductIngredients";

/** The relations of a product ingredients table by which a code names an ingredient. */
const NAMES = [
  HAS_ACTIVE_INGREDIENT,
  `${CASCADE}hasPreciseIngredient`,
  `${CASCADE}combinesIngredient`,
].map(short);

/** Which RxNorm codes name an ingredient, by the current product ingredients tables, as queries/derivations/medication-codes-by-ingredient.rq says it. */
export class IngredientCodes {
  readonly #rows;
  readonly #naming;

  constructor(db: Database) {
    this.#rows = new TableRows(db);
    this.#naming = db.prepare(
      `SELECT DISTINCT found.object AS asked, answer.object AS code FROM json_each(?) wanted
       CROSS JOIN reference_row found ON found.origin = ? AND found.predicate = '${TARGET}' AND found.object = wanted.value
       CROSS JOIN reference_row relation ON relation.origin = found.origin AND relation.subject = found.subject
         AND relation.predicate = '${short(`${OWL}annotatedProperty`)}'
         AND relation.object IN (${NAMES.map((name) => `'${name}'`).join(", ")})
       CROSS JOIN reference_row answer ON answer.origin = found.origin AND answer.subject = found.subject
         AND answer.predicate = '${SOURCE}'`,
    );
  }

  /** Of each code that is an ingredient's, the codes that name it, in one step or two; its own among them, where the table has it as its own. */
  naming(
    ingredients: Iterable<string>,
  ): ReadonlyMap<string, ReadonlySet<string>> {
    const asked = new Set(ingredients);
    const found = new Map<string, Set<string>>();
    for (const origin of currentIngredients(this.#rows)) {
      const step = (to: Iterable<string>) => {
        const by = new Map<string, string[]>();
        for (const row of this.#naming.all(JSON.stringify([...to]), origin)) {
          const ingredient = String(row["asked"]);
          const codes = by.get(ingredient) ?? [];
          by.set(ingredient, codes);
          codes.push(String(row["code"]));
        }
        return by;
      };
      const first = step(asked);
      const second = step(new Set([...first.values()].flat()));
      for (const [ingredient, codes] of first) {
        const all = found.get(ingredient) ?? new Set();
        found.set(ingredient, all);
        for (const code of codes)
          for (const each of [code, ...(second.get(code) ?? [])]) all.add(each);
      }
    }
    return found;
  }
}

/** The current versions of the product ingredients tables, asked again. */
function currentIngredients(rows: TableRows): string[] {
  rows.forget();
  return rows.origins(INGREDIENTS).filter((origin) => rows.current(origin));
}

/** Whether the code is an ingredient's: it names itself, or one of the `codes` stated beside it names it. */
export const isIngredient = (
  code: string,
  codes: ReadonlySet<string>,
  naming: ReadonlyMap<string, ReadonlySet<string>>,
): boolean =>
  naming.get(code)?.has(code) === true || isShared(codes, naming.get(code));

export const isShared = (
  one: ReadonlySet<string>,
  other: ReadonlySet<string> | undefined,
): boolean => other !== undefined && [...one].some((code) => other.has(code));

/**
 * Whether the current product ingredients versions, or the rows held of them, are others than when this was last asked:
 * what an answer to "do you take this?" comes to is kept in the store (`listed_as_taken`), and turns on them (src/beside-in-use.ts).
 */
export function ingredientsChanged(db: Database): boolean {
  const count = db.prepare(
    "SELECT count(*) AS rows FROM reference_row WHERE origin = ? AND predicate = ?",
  );
  const basis = currentIngredients(new TableRows(db))
    .map((origin) => `${origin} ${String(count.get(origin, TARGET)?.["rows"])}`)
    .join("\n");
  const held = db
    .prepare("SELECT basis FROM reference_ingredients_basis")
    .get();
  if (basis === String(held?.["basis"] ?? "")) return false;
  db.prepare(
    "INSERT OR REPLACE INTO reference_ingredients_basis (id, basis) VALUES (1, ?)",
  ).run(basis);
  return true;
}
