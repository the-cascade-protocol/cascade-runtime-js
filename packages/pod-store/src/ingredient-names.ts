import type { Database } from "@cascade-runtime/runtime";
import { TableRows } from "./tables.js";
import { short } from "./terms.js";

const OWL = "http://www.w3.org/2002/07/owl#";
/** The relation a product ingredients table maps a product to its ingredient by: RO's "has active ingredient". */
export const HAS_ACTIVE_INGREDIENT =
  "http://purl.obolibrary.org/obo/RO_0002248";

type Row = Record<string, unknown>;

/** Names in the order of their UTF-16 code units. */
const byCodePoint = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * A medication's ingredient name (#1366): what the current product ingredients tables map its lead's RxNorm codes to by
 * `RO_0002248`, each by its name in the current names tables. A code is read in the first current version, by series
 * and version, that maps it, and an ingredient's name in the first that names it, as `TableRows#codeNames` does. One
 * ingredient is its name; two or more the list of them by name, each once. A medication none of whose codes a table
 * maps, or one of whose ingredients no table names, has none: no part of it is guessed.
 */
export class IngredientNames {
  readonly #rows;
  readonly #mapped;
  readonly #named;

  constructor(db: Database) {
    this.#rows = new TableRows(db);
    this.#mapped = db.prepare(
      `SELECT DISTINCT entry.iri AS entry, code.object AS code, source.origin, target.object AS ingredient
       FROM json_each(?) wanted
       CROSS JOIN entry ON entry.iri = wanted.value AND entry.kind = 'cascade:PrescribedOrReportedMedication'
       CROSS JOIN current ON current.record = entry.lead
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate = 'cascade:rxNormCode'
       CROSS JOIN reference_row source ON source.origin IN (SELECT value FROM json_each(?))
         AND source.predicate = '${short(`${OWL}annotatedSource`)}' AND source.object = code.object
       CROSS JOIN reference_row property ON property.origin = source.origin AND property.subject = source.subject
         AND property.predicate = '${short(`${OWL}annotatedProperty`)}' AND property.object = '${short(HAS_ACTIVE_INGREDIENT)}'
       CROSS JOIN reference_row target ON target.origin = source.origin AND target.subject = source.subject
         AND target.predicate = '${short(`${OWL}annotatedTarget`)}'`,
    );
    this.#named = db.prepare(
      `SELECT name.origin, name.subject, name.object FROM json_each(?) origin
       CROSS JOIN json_each(?) wanted
       CROSS JOIN reference_row name ON name.origin = origin.value AND name.subject = wanted.value
         AND name.predicate = 'skos:prefLabel'`,
    );
  }

  /** The tables' rows, which version of each series is current asked again. */
  tables(): TableRows {
    this.#rows.forget();
    return this.#rows;
  }

  /** The ingredient name of each of `entries` that has one, by entry, in two queries for all of them. */
  of(entries: readonly string[]): Map<string, string | string[]> {
    const found = new Map<string, string | string[]>();
    if (entries.length === 0) return found;
    const rows = this.tables();
    const current = (kind: string) =>
      rows.origins(kind).filter((origin) => rows.current(origin));
    const ingredients = current("cascade:ProductIngredients");
    if (ingredients.length === 0) return found;
    const rank = new Map(ingredients.map((origin, at) => [origin, at]));
    // Of each entry's code, the rows of the first version that maps it.
    const first = new Map<string, Row[]>();
    for (const row of this.#mapped.all(
      JSON.stringify(entries),
      JSON.stringify(ingredients),
    )) {
      const key = `${String(row["entry"])} ${String(row["code"])}`;
      const held = first.get(key);
      const at = rank.get(String(row["origin"])) ?? 0;
      const heldAt = rank.get(String(held?.[0]?.["origin"])) ?? Infinity;
      if (held === undefined || at < heldAt) first.set(key, [row]);
      else if (at === heldAt) held.push(row);
    }
    const byEntry = new Map<string, Set<string>>();
    for (const rows of first.values())
      for (const row of rows) {
        const entry = String(row["entry"]);
        let each = byEntry.get(entry);
        if (each === undefined) byEntry.set(entry, (each = new Set()));
        each.add(String(row["ingredient"]));
      }
    const names = current("cascade:CodeNames");
    const order = new Map(names.map((origin, at) => [origin, at]));
    const nameOf = new Map<string, { name: string; at: number }>();
    for (const row of this.#named.all(
      JSON.stringify(names),
      JSON.stringify([
        ...new Set([...byEntry.values()].flatMap((each) => [...each])),
      ]),
    )) {
      const at = order.get(String(row["origin"])) ?? 0;
      const held = nameOf.get(String(row["subject"]));
      if (
        held === undefined ||
        at < held.at ||
        (at === held.at && byCodePoint(String(row["object"]), held.name) < 0)
      )
        nameOf.set(String(row["subject"]), { name: String(row["object"]), at });
    }
    for (const [entry, each] of byEntry) {
      const named = [...each].map((ingredient) => nameOf.get(ingredient)?.name);
      if (named.some((name) => name === undefined)) continue;
      const sorted = [...new Set(named as string[])].sort(byCodePoint);
      found.set(entry, sorted.length === 1 ? sorted[0]! : sorted);
    }
    return found;
  }
}
