import type { Database } from "@cascade-runtime/runtime";
import { HAS_ACTIVE_INGREDIENT } from "./ingredient-names.js";
import { TableRows } from "./tables.js";
import { short } from "./terms.js";

// The requests not to take a medicine beside the medicines of other entries, as queries/derivations/
// do-not-take-disagreements.rq and do-not-take-of-another-product.rq of the vocabulary say it (runtime/currency.feature, C6h): of
// the same product or of an ingredient of it, or of another product with one of its ingredients. Worked out on read, from the
// requests, which are few or none: what a code names is in the product ingredients tables, which come and go with no row written.

const OWL = "http://www.w3.org/2002/07/owl#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RXNORM = "cascade:rxNormCode";
const NDC = "cascade:ndcCode";

/** The relations of a product ingredients table by which a code names an ingredient. */
const NAMES = [
  HAS_ACTIVE_INGREDIENT,
  `${CASCADE}hasPreciseIngredient`,
  `${CASCADE}combinesIngredient`,
].map(short);

/** A record of an entry and a request, of another entry, that the same medicine or another with its ingredient not be taken. */
export interface BesideRequest {
  readonly entry: string;
  readonly record: string;
  readonly other: string;
  /** Whether what it asks not to be taken is another product. */
  readonly isOfOtherProduct: boolean;
}

interface Coded {
  readonly record: string;
  readonly entry: string;
  readonly rxnorm: Set<string>;
  readonly ndc: Set<string>;
}

export class DoNotTake {
  readonly #requests;
  readonly #medicines;
  readonly #coded;
  readonly #named;
  readonly #naming;
  readonly #rows;

  constructor(db: Database) {
    this.#rows = new TableRows(db);
    const codes = `CROSS JOIN current ON current.record = member.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version
         AND code.predicate IN ('${RXNORM}', '${NDC}')`;
    this.#requests = db.prepare(
      `SELECT member.entry, member.record, code.predicate, code.object
       FROM entry_member member INDEXED BY entry_member_says ${codes}
       WHERE member.says = 'do-not-take'`,
    );
    // A pharmacy's fill, which has the same codes, is no medicine.
    const isMedicine = `CROSS JOIN record ON record.iri = member.record AND record.kind = 'cascade:PrescribedOrReportedMedication'`;
    this.#medicines = db.prepare(
      `SELECT member.entry, member.record, code.predicate, code.object
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value AND member.affirms = 1
       ${isMedicine} ${codes}`,
    );
    this.#coded = db.prepare(
      `SELECT DISTINCT member.entry FROM json_each(?) wanted
       CROSS JOIN other same INDEXED BY other_value ON same.predicate IN ('${RXNORM}', '${NDC}') AND same.object = wanted.value
       CROSS JOIN current INDEXED BY current_version ON current.version = same.subject
       CROSS JOIN entry_member member ON member.record = current.record AND member.affirms = 1
       ${isMedicine}`,
    );
    const related = `CROSS JOIN reference_row relation ON relation.origin = found.origin AND relation.subject = found.subject
         AND relation.predicate = '${short(`${OWL}annotatedProperty`)}'
         AND relation.object IN (${NAMES.map((name) => `'${name}'`).join(", ")})
       CROSS JOIN reference_row answer ON answer.origin = found.origin AND answer.subject = found.subject`;
    const ofRows = (from: string, to: string) =>
      db.prepare(
        `SELECT DISTINCT found.object AS asked, answer.object AS answer FROM json_each(?) wanted
         CROSS JOIN reference_row found ON found.origin = ? AND found.predicate = '${short(OWL + from)}'
           AND found.object = wanted.value
         ${related} AND answer.predicate = '${short(OWL + to)}'`,
      );
    this.#named = ofRows("annotatedSource", "annotatedTarget");
    this.#naming = ofRows("annotatedTarget", "annotatedSource");
  }

  /** Each request beside each medicine of the entries named, or of all, that says none of no and is of another entry. */
  pairsOf(entries?: readonly string[]): BesideRequest[] {
    const requests = coded(this.#requests.all());
    if (requests.length === 0) return [];
    const named = requests.map((request) =>
      this.#ingredientsOf(request.rxnorm),
    );
    const naming = this.#codesNaming(
      new Set([
        ...requests.flatMap(({ rxnorm }) => [...rxnorm]),
        ...named.flatMap((each) => [...each]),
      ]),
    );
    const wanted =
      entries ??
      this.#coded
        .all(
          JSON.stringify([
            ...new Set([
              ...requests.flatMap(({ rxnorm, ndc }) => [...rxnorm, ...ndc]),
              ...[...naming.values()].flatMap((codes) => [...codes]),
            ]),
          ]),
        )
        .map((row) => String(row["entry"]));
    return coded(this.#medicines.all(JSON.stringify(wanted))).flatMap(
      (medicine) =>
        requests.flatMap((request, at) => {
          if (request.entry === medicine.entry) return [];
          const names = (ingredient: string) =>
            isShared(medicine.rxnorm, naming.get(ingredient));
          const isItself = (code: string) =>
            naming.get(code)?.has(code) === true;
          const isOfIt = isOfProduct(
            request,
            medicine,
            (code) => isItself(code) || names(code),
            (code) => named[at]!.has(code),
            names,
          );
          return isOfIt || [...named[at]!].some(names)
            ? [
                {
                  entry: medicine.entry,
                  record: medicine.record,
                  other: request.record,
                  isOfOtherProduct: !isOfIt,
                },
              ]
            : [];
        }),
    );
  }

  /** The current versions of the product ingredients tables, asked again. */
  #origins(): string[] {
    this.#rows.forget();
    return this.#rows
      .origins("cascade:ProductIngredients")
      .filter((origin) => this.#rows.current(origin));
  }

  /** What the codes name, in one step or two, each version by itself. */
  #ingredientsOf(codes: ReadonlySet<string>): Set<string> {
    const found = new Set<string>();
    for (const origin of this.#origins()) {
      const step = (from: ReadonlySet<string>) =>
        new Set(
          this.#named
            .all(JSON.stringify([...from]), origin)
            .map((row) => String(row["answer"])),
        );
      const first = step(codes);
      for (const each of [...first, ...step(first)]) found.add(each);
    }
    return found;
  }

  /** Of each ingredient, the codes that name it, in one step or two; its own among them, where the table has it as its own. */
  #codesNaming(
    ingredients: ReadonlySet<string>,
  ): ReadonlyMap<string, ReadonlySet<string>> {
    const found = new Map<string, Set<string>>();
    for (const origin of this.#origins()) {
      const step = (to: Iterable<string>) => {
        const by = new Map<string, string[]>();
        for (const row of this.#naming.all(JSON.stringify([...to]), origin)) {
          const asked = String(row["asked"]);
          const codes = by.get(asked) ?? [];
          by.set(asked, codes);
          codes.push(String(row["answer"]));
        }
        return by;
      };
      const first = step(ingredients);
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

/**
 * Whether the request is of the medicine's product, or of an ingredient of it. `isIngredient` says whether a code names itself, or
 * the medicine names it, as what it is made of, `isNamed` whether the request does, and `names` whether the medicine does.
 */
function isOfProduct(
  request: Coded,
  medicine: Coded,
  isIngredient: (code: string) => boolean,
  isNamed: (code: string) => boolean,
  names: (code: string) => boolean,
): boolean {
  if (isShared(request.ndc, medicine.ndc)) return true;
  const shared = [...request.rxnorm].filter((code) =>
    medicine.rxnorm.has(code),
  );
  if (shared.length > 0 && !eachHasAnother(request.rxnorm, medicine.rxnorm))
    return true;
  if (shared.some((code) => !isIngredient(code) && !isNamed(code))) return true;
  // Of ingredients alone, one of which the medicine has.
  const codes = [...request.rxnorm];
  return (
    request.ndc.size === 0 && codes.some(names) && codes.every(isIngredient)
  );
}

/** Whether each of the two has a code that the other has not. */
const eachHasAnother = (
  one: ReadonlySet<string>,
  other: ReadonlySet<string>,
): boolean =>
  [...one].some((code) => !other.has(code)) &&
  [...other].some((code) => !one.has(code));

const isShared = (
  one: ReadonlySet<string>,
  other: ReadonlySet<string> | undefined,
): boolean => other !== undefined && [...one].some((code) => other.has(code));

/** The records of the rows, each with its codes. */
function coded(rows: readonly Readonly<Record<string, unknown>>[]): Coded[] {
  const found = new Map<string, Coded>();
  for (const row of rows) {
    const record = String(row["record"]);
    const each = found.get(record) ?? {
      record,
      entry: String(row["entry"]),
      rxnorm: new Set(),
      ndc: new Set(),
    };
    found.set(record, each);
    (row["predicate"] === NDC ? each.ndc : each.rxnorm).add(
      String(row["object"]),
    );
  }
  return [...found.values()];
}
