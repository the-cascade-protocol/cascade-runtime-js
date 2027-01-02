import type { Database } from "@cascade-runtime/runtime";
import {
  ASSERTED,
  type KnownWhenStopped,
  leavesBehind,
  type Medicine,
  givenWhen,
} from "./in-use.js";
import { CurrentRevisions } from "./current.js";
import { IngredientCodes, isIngredient } from "./ingredient-codes.js";
import { resourceOf } from "./medication-status.js";
import type { DatedAs } from "./prescriptions.js";
import { ReportDays } from "./report-days.js";
import { RepeatedUses } from "./repeated-uses.js";

// The lists that say a medicine is not taken beside an entry with a record in use (`cascade:besideNotTaken`, the vocabulary's
// runtime/currency.feature, C6h), as queries/derivations/not-taken-beside-in-use.rq says it. Mostly the list is in an entry
// of its own, as no matcher joins it with one that says yes (M26), so it is found by the codes the two share, on read: a
// list that comes, goes or changes writes no row of another entry but where a person answered (src/taking-questions.ts).

/** The codes by which two medicines are one. */
const CODES = "'cascade:rxNormCode', 'cascade:ndcCode'";

/** Whether the version `one` has an RxNorm code that `other` has not. */
const HAS_ANOTHER = (one: string, other: string) =>
  `EXISTS (SELECT 1 FROM other its INDEXED BY other_subject
           WHERE its.subject = ${one} AND its.predicate = 'cascade:rxNormCode'
             AND NOT EXISTS (SELECT 1 FROM other theirs INDEXED BY other_subject
                             WHERE theirs.subject = ${other} AND theirs.predicate = its.predicate AND theirs.object = its.object))`;

/**
 * The RxNorm code that `code` and `same` share where each of the two has one that the other has not, and all the codes of the two: it is not
 * enough where a table says that it is an ingredient's, as of two strengths. Nothing of any other code the two share, which is.
 */
const SHARED = `CASE WHEN code.predicate = 'cascade:rxNormCode' AND ${HAS_ANOTHER("code.subject", "same.subject")}
                     AND ${HAS_ANOTHER("same.subject", "code.subject")} THEN code.object END AS shared,
       CASE WHEN code.predicate = 'cascade:rxNormCode' THEN
         (SELECT json_group_array(its.object) FROM other its INDEXED BY other_subject
          WHERE its.subject IN (code.subject, same.subject) AND its.predicate = 'cascade:rxNormCode') END AS codes`;

const INTENT = "cascade:medicationRequestIntent";
const PRESCRIBED = "cascade:prescribedOrReported";
const WRITTEN = "cascade:prescriptionWrittenDate";
const START = "cascade:medicationUseStartDate";
const STOP = "cascade:medicationUseEndDate";

/** What says that a record is no medicine, in another way than that it is not taken: that word is says-no's. */
const SAYS_NO = {
  "cascade:verificationStatus": ["refuted"],
  "cascade:statedAbsent": ["true", "1"],
  "cascade:noneKnownCode": null,
} as const;

const NOT_TAKEN = "'cascade:MedicationNotTaken'";

/** A record in use beside a list that says it is not taken, which `within` says is of the same entry. */
export interface BesideNotTaken {
  readonly entry: string;
  readonly record: string;
  readonly other: string;
  readonly within: boolean;
}

const NOT_ANSWERED: KnownWhenStopped = () => [];

/** A medicine, with the entry it is in. */
type Placed = Medicine & { readonly entry: string | null };

export class NotTaken {
  readonly #any;
  readonly #listsOf;
  readonly #allLists;
  readonly #medicines;
  readonly #inUse;
  #repeated: RepeatedUses | undefined;
  #current: CurrentRevisions | undefined;
  #ingredients: IngredientCodes | undefined;
  #days: ReportDays | undefined;

  constructor(readonly db: Database) {
    this.#any = db.prepare(
      "SELECT 1 FROM medication INDEXED BY medication_not_taken WHERE lifecycle = 'cascade:MedicationNotTaken' LIMIT 1",
    );
    // Of the entries named, by their own codes: who else has one and says so. The lists of other medicines are not read.
    this.#listsOf = db.prepare(
      `SELECT member.entry, list.record, ${SHARED}
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current said INDEXED BY current_version ON said.version = same.subject
       CROSS JOIN medication list ON list.record = said.record AND list.lifecycle = ${NOT_TAKEN}
       UNION
       SELECT member.entry, member.record, NULL, NULL
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       CROSS JOIN medication list ON list.record = member.record AND list.lifecycle = ${NOT_TAKEN}`,
    );
    // Of the pod, from the lists, by an index that holds those alone: who else has a code of one.
    this.#allLists = db.prepare(
      `SELECT member.entry, list.record, ${SHARED}
       FROM medication list INDEXED BY medication_not_taken
       CROSS JOIN current ON current.record = list.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current mate INDEXED BY current_version ON mate.version = same.subject
       CROSS JOIN entry_member member ON member.record = mate.record
       WHERE list.lifecycle = ${NOT_TAKEN}
       UNION
       SELECT member.entry, member.record, NULL, NULL
       FROM medication list INDEXED BY medication_not_taken
       CROSS JOIN entry_member member ON member.record = list.record
       WHERE list.lifecycle = ${NOT_TAKEN}`,
    );
    this.#medicines = db.prepare(
      `SELECT current.record, current.version, medication.lifecycle, current.observed, current.observed_basis,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
              (SELECT held.entry FROM entry_member held WHERE held.record = current.record) AS entry,
              said.predicate, said.object, said.datatype
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN medication ON medication.record = current.record
       LEFT JOIN other said INDEXED BY other_subject ON said.subject = current.version AND said.predicate IN (${[
         INTENT,
         PRESCRIBED,
         WRITTEN,
         START,
         STOP,
         ASSERTED,
         ...Object.keys(SAYS_NO),
       ]
         .map((property) => `'${property}'`)
         .join(", ")})`,
    );
    this.#inUse = db.prepare(
      `SELECT member.entry, member.record FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value AND member.in_use = 1`,
    );
  }

  /**
   * Each record in use of the entries named, or of all, beside each list that says it is not taken. Their rows are worked
   * out: `in_use` says which are in use.
   */
  pairsOf(entries?: readonly string[]): BesideNotTaken[] {
    if (entries?.length === 0 || this.#any.get() === undefined) return [];
    let found = entries === undefined ? this.#allLists.all() : undefined;
    const inUse = new Map<string, string[]>();
    for (const row of this.#inUse.all(
      JSON.stringify(
        entries ?? [...new Set(found!.map((row) => String(row["entry"])))],
      ),
    )) {
      const entry = String(row["entry"]);
      const of = inUse.get(entry) ?? [];
      inUse.set(entry, of);
      of.push(String(row["record"]));
    }
    if (inUse.size === 0) return [];
    if (found === undefined) {
      const wanted = JSON.stringify([...inUse.keys()]);
      found = this.#listsOf.all(wanted, wanted);
    }
    const pairs = this.#ofOneProduct(
      found.filter((row) => inUse.has(String(row["entry"]))),
    );
    const medicines = this.#read(
      new Set(
        pairs.flatMap(([entry, list]) => [list, ...(inUse.get(entry) ?? [])]),
      ),
    );
    const isBehind = (list: Medicine, record: string, known = NOT_ANSWERED) => {
      const one = medicines.get(record);
      return one !== undefined && leavesBehind(list, one, () => false, known);
    };
    // What a person knew is read only of those in use that a list is behind, which are few.
    const ahead = new Set(
      pairs.flatMap(([entry, other]) => {
        const list = medicines.get(other);
        return list === undefined
          ? []
          : (inUse.get(entry) ?? []).filter((record) => isBehind(list, record));
      }),
    );
    const known =
      ahead.size === 0
        ? NOT_ANSWERED
        : (this.#repeated ??= new RepeatedUses(this.db)).knownWhenStopped([
            ...ahead,
          ]);
    return pairs.flatMap(([entry, other]) => {
      const list = medicines.get(other);
      const records = inUse.get(entry) ?? [];
      return list === undefined ||
        list.resource !== "statement" ||
        !list.documented ||
        list.negative ||
        records.some((record) => isBehind(list, record, known))
        ? []
        : records.map((record) => ({
            entry,
            record,
            other,
            within: list.entry === entry,
          }));
    });
  }

  /** Each entry and list of the rows, once, but where all the two share is an ingredient. */
  #ofOneProduct(
    rows: readonly Readonly<Record<string, unknown>>[],
  ): (readonly [entry: string, list: string])[] {
    const shared = rows.flatMap((row) =>
      row["shared"] == null ? [] : [String(row["shared"])],
    );
    const naming =
      shared.length === 0
        ? undefined
        : (this.#ingredients ??= new IngredientCodes(this.db)).naming(shared);
    const pairs = new Map<string, readonly [string, string]>();
    for (const row of rows) {
      if (
        naming !== undefined &&
        row["shared"] != null &&
        isIngredient(
          String(row["shared"]),
          new Set(JSON.parse(String(row["codes"])) as string[]),
          naming,
        )
      )
        continue;
      const pair = [String(row["entry"]), String(row["record"])] as const;
      pairs.set(pair.join(" "), pair);
    }
    return [...pairs.values()];
  }

  #read(records: ReadonlySet<string>): Map<string, Placed> {
    const found = new Map<string, Placed>();
    if (records.size === 0) return found;
    const said = new Map<string, Record<string, unknown>[]>();
    for (const row of this.#medicines.all(JSON.stringify([...records]))) {
      const record = String(row["record"]);
      const of = said.get(record) ?? [];
      said.set(record, of);
      of.push(row);
    }
    for (const [record, rows] of said) {
      const [row] = rows as [Record<string, unknown>];
      const first = (property: string) =>
        rows.find(({ predicate }) => predicate === property)?.["object"];
      const dated = (property: string): DatedAs | undefined => {
        const date = rows.find(({ predicate }) => predicate === property);
        return (
          date && {
            date: String(date["object"]),
            datatype: String(date["datatype"]),
          }
        );
      };
      const reported = first(PRESCRIBED) as string | undefined;
      const [written, start, stop] = [
        dated(WRITTEN),
        dated(START),
        dated(STOP),
      ];
      found.set(record, {
        record,
        entry: row["entry"] == null ? null : String(row["entry"]),
        documented: Number(row["documented"]) === 1,
        class: CLASSES[String(row["lifecycle"])] ?? null,
        resource: resourceOf(first(INTENT) as string | undefined, reported),
        prescribed: reported === "prescribed",
        noStopDate: false,
        statedEnd: false,
        negative: Object.entries(SAYS_NO).some(([property, values]) =>
          rows.some(
            ({ predicate, object }) =>
              predicate === property &&
              (values === null ||
                (values as readonly string[]).includes(String(object))),
          ),
        ),
        ...(written === undefined ? {} : { written }),
        ...(start === undefined ? {} : { start }),
        ...(stop === undefined ? {} : { stop }),
        ...givenWhen(dated(ASSERTED), row["observed"], row["observed_basis"]),
      });
    }
    // On which day a list was given puts it behind a report that it is still taken only where that was said later.
    const reports = new Map(
      [...found.values()].flatMap((each) =>
        each.class === "active" && each.resource !== "request"
          ? [[each.record, String(said.get(each.record)?.[0]?.["version"])]]
          : [],
      ),
    );
    if (reports.size === 0) return found;
    const days = (this.#days ??= new ReportDays(this.db)).of(
      (this.#current ??= new CurrentRevisions(this.db)),
      reports,
    );
    for (const [record, its] of days)
      found.set(record, { ...found.get(record)!, ...its });
    return found;
  }
}

/** The classes read here, as `Medicine.class` has them. */
const CLASSES: Readonly<Record<string, string>> = {
  "cascade:MedicationActive": "active",
  "cascade:MedicationNotTaken": "not-taken",
  "cascade:MedicationUnknown": "unknown",
};
