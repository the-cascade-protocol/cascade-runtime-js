import type { Database } from "@cascade-runtime/runtime";
import { IngredientCodes, isIngredient, isShared } from "./ingredient-codes.js";

// The requests not to take a medicine beside the medicines of other entries, as queries/derivations/
// do-not-take-disagreements.rq of the vocabulary says it (runtime/currency.feature, C6h): with a code of the medicine's own, or of
// an ingredient of it. Worked out on read, from the requests, which are few or none: what a code names is in the product
// ingredients tables, which come and go with no row written.

const RXNORM = "cascade:rxNormCode";
const NDC = "cascade:ndcCode";

/** A record of an entry and a request, of another entry, that the medicine not be taken. */
export interface BesideRequest {
  readonly entry: string;
  readonly record: string;
  readonly other: string;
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
  readonly #ingredients;

  constructor(db: Database) {
    this.#ingredients = new IngredientCodes(db);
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
  }

  /** Each request beside each medicine of the entries named, or of all, that says none of no and is of another entry. */
  pairsOf(entries?: readonly string[]): BesideRequest[] {
    const requests = coded(this.#requests.all());
    if (requests.length === 0) return [];
    const naming = this.#ingredients.naming(
      requests.flatMap(({ rxnorm }) => [...rxnorm]),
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
        requests
          .filter(
            (request) =>
              request.entry !== medicine.entry &&
              isOfIt(request, medicine, naming),
          )
          .map((request) => ({
            entry: medicine.entry,
            record: medicine.record,
            other: request.record,
          })),
    );
  }
}

/** Whether the request shares a code with the medicine, or names ingredients alone, one of which the medicine has. */
function isOfIt(
  request: Coded,
  medicine: Coded,
  naming: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (
    isShared(request.ndc, medicine.ndc) ||
    isShared(request.rxnorm, medicine.rxnorm)
  )
    return true;
  const codes = [...request.rxnorm];
  return (
    request.ndc.size === 0 &&
    codes.some((code) => isShared(medicine.rxnorm, naming.get(code))) &&
    codes.every((code) => isIngredient(code, medicine.rxnorm, naming))
  );
}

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
