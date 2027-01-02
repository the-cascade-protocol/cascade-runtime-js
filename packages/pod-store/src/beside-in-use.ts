import type { Database } from "@cascade-runtime/runtime";
import {
  ASSERTED,
  type KnownWhenStopped,
  givenWhen,
  givesDay,
  isHalted,
  isOverBeforeElsewhere,
  leavesBehind,
  type Medicine,
  PLANNED_END,
} from "./in-use.js";
import { CurrentRevisions } from "./current.js";
import { PersonsBefores } from "./persons-befores.js";
import { IngredientCodes, isIngredient } from "./ingredient-codes.js";
import { resourceOf } from "./medication-status.js";
import { type DatedAs, reached } from "./prescriptions.js";
import { ReportDays } from "./report-days.js";
import { RepeatedUses } from "./repeated-uses.js";

// The lists that say a medicine is not taken beside an entry with a record in use (`cascade:besideNotTaken`, the vocabulary's
// runtime/currency.feature, C6h), as queries/derivations/not-taken-beside-in-use.rq says it. Mostly the list is in an entry
// of its own, as no matcher joins it with one that says yes (M26), so it is found by the codes the two share, on read: a
// list that comes, goes or changes writes no row of another entry but where a person answered (src/taking-questions.ts).
// And the records of another entry that say it was stopped or is on hold (`cascade:besideStopped`), found by the same codes, as
// queries/derivations/stopped-elsewhere-beside-in-use.rq says it: those of the entry itself are in its rows (src/entry-rows.ts).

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
const PRIOR = "cascade:priorPrescription";
const START = "cascade:medicationUseStartDate";
const STOP = "cascade:medicationUseEndDate";

/** What says that a record is no medicine, in another way than that it is not taken: that word is says-no's. */
const SAYS_NO = {
  "cascade:verificationStatus": ["refuted"],
  "cascade:statedAbsent": ["true", "1"],
  "cascade:noneKnownCode": null,
} as const;

/** What is set beside a record in use: the classes that say so, and the index that holds those alone. */
const SAYING = {
  "not-taken": {
    is: "lifecycle = 'cascade:MedicationNotTaken'",
    index: "medication_not_taken",
  },
  stopped: {
    is: "lifecycle IN ('cascade:MedicationStopped', 'cascade:MedicationPaused')",
    index: "medication_halted",
  },
} as const;

/** A record in use beside one that says otherwise, which `within` says is of the same entry. */
export interface BesideInUse {
  readonly entry: string;
  readonly record: string;
  readonly other: string;
  readonly within: boolean;
}

const NOT_ANSWERED: KnownWhenStopped = () => [];

/** A medicine, with the entry it is in. */
type Placed = Medicine & { readonly entry: string | null };

export class MedicinesBeside {
  readonly #any;
  readonly #listsOf;
  readonly #allLists;
  readonly #medicines;
  readonly #inUse;
  readonly #inUseOfOne;
  readonly #besideCurrent;
  readonly #planned;
  #befores: PersonsBefores | undefined;
  #repeated: RepeatedUses | undefined;
  #current: CurrentRevisions | undefined;
  #ingredients: IngredientCodes | undefined;
  #days: ReportDays | undefined;

  constructor(
    readonly db: Database,
    readonly saying: keyof typeof SAYING,
  ) {
    const { is, index } = SAYING[saying];
    this.#any = db.prepare(
      `SELECT 1 FROM medication INDEXED BY ${index} WHERE ${is} LIMIT 1`,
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
       CROSS JOIN medication list ON list.record = said.record AND list.${is}
       UNION
       SELECT member.entry, member.record, NULL, NULL
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       CROSS JOIN medication list ON list.record = member.record AND list.${is}`,
    );
    // Of the pod, from the lists, by an index that holds those alone: who else has a code of one.
    this.#allLists = db.prepare(
      `SELECT member.entry, list.record, ${SHARED}
       FROM medication list INDEXED BY ${index}
       CROSS JOIN current ON current.record = list.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current mate INDEXED BY current_version ON mate.version = same.subject
       CROSS JOIN entry_member member ON member.record = mate.record
       WHERE list.${is}
       UNION
       SELECT member.entry, member.record, NULL, NULL
       FROM medication list INDEXED BY ${index}
       CROSS JOIN entry_member member ON member.record = list.record
       WHERE list.${is}`,
    );
    this.#medicines = db.prepare(
      `SELECT current.record, current.version, medication.lifecycle, current.observed, current.observed_basis,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
              (SELECT held.entry FROM entry_member held WHERE held.record = current.record) AS entry,
              (SELECT held.negative FROM entry_member held WHERE held.record = current.record) AS negative,
              said.predicate, said.object, said.datatype
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN medication ON medication.record = current.record
       LEFT JOIN other said INDEXED BY other_subject ON said.subject = current.version AND said.predicate IN (${[
         INTENT,
         PRESCRIBED,
         PRIOR,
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
    // Of each record named, those in use in its own entry and in each other that holds a record with a code of it.
    this.#inUseOfOne = db.prepare(
      `SELECT wanted.value AS record, used.record AS used
       FROM json_each(?) wanted
       CROSS JOIN entry_member member ON member.record = wanted.value
       CROSS JOIN entry_member used INDEXED BY entry_member_entry ON used.entry = member.entry AND used.in_use = 1
       UNION
       SELECT wanted.value, used.record
       FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = code.predicate AND same.object = code.object
       CROSS JOIN current said INDEXED BY current_version ON said.version = same.subject
       CROSS JOIN entry_member mate ON mate.record = said.record
       CROSS JOIN entry_member used INDEXED BY entry_member_entry ON used.entry = mate.entry AND used.in_use = 1`,
    );
    // Those a document gave that gives a medicine taken now too.
    this.#besideCurrent = db.prepare(
      `SELECT wanted.value AS record FROM json_each(?) wanted
       WHERE EXISTS (SELECT 1 FROM current
                     CROSS JOIN revision_document given ON given.revision = current.revision
                     CROSS JOIN revision_document also INDEXED BY revision_document_document ON also.document = given.document
                     CROSS JOIN revision ON revision.iri = also.revision
                     CROSS JOIN current now ON now.record = revision.record AND now.revision = revision.iri
                     CROSS JOIN medication ON medication.record = now.record AND medication.lifecycle = 'cascade:MedicationActive'
                     WHERE current.record = wanted.value)`,
    );
    this.#planned = db.prepare(
      `SELECT wanted.value AS record, said.object, said.datatype FROM json_each(?) wanted
       CROSS JOIN current ON current.record = wanted.value
       CROSS JOIN other dosage INDEXED BY other_subject ON dosage.subject = current.version AND dosage.predicate = 'cascade:structuredDosage'
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = dosage.object AND said.predicate = '${PLANNED_END}'`,
    );
  }

  /**
   * Each record in use of the entries named, or of all, beside each list that says it is not taken, or each record of another
   * entry that says it was stopped. Their rows are worked out: `in_use` says which are in use.
   */
  pairsOf(entries?: readonly string[]): BesideInUse[] {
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
    if (this.saying === "stopped") return this.#stoppedElsewhere(pairs, inUse);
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

  /**
   * Of the entries and the records with a code of theirs that say it was stopped, the pairs of two entries, but for a record known to be
   * over before one in use of that medicine began, in whichever entry, or that says neither its day nor what is taken now.
   */
  #stoppedElsewhere(
    pairs: readonly (readonly [entry: string, other: string])[],
    inUse: ReadonlyMap<string, readonly string[]>,
  ): BesideInUse[] {
    if (pairs.length === 0) return [];
    const halted = [...new Set(pairs.map(([, other]) => other))];
    const wanted = JSON.stringify(halted);
    const usedOf = new Map<string, string[]>();
    for (const row of this.#inUseOfOne.all(wanted, wanted)) {
      const record = String(row["record"]);
      const of = usedOf.get(record) ?? [];
      usedOf.set(record, of);
      of.push(String(row["used"]));
    }
    const medicines = this.#read(
      new Set([...halted, ...[...usedOf.values()].flat()]),
    );
    const unended = halted.filter((record) => {
      const its = medicines.get(record);
      return its?.resource === "request" && its.stop === undefined;
    });
    const planned = new Map<string, DatedAs[]>();
    if (unended.length > 0)
      for (const row of this.#planned.all(JSON.stringify(unended))) {
        const record = String(row["record"]);
        const of = planned.get(record) ?? [];
        planned.set(record, of);
        of.push({
          date: String(row["object"]),
          datatype: String(row["datatype"]),
        });
      }
    for (const [record, ends] of planned)
      medicines.set(record, { ...medicines.get(record)!, planned: ends });
    const befores = (this.#befores ??= new PersonsBefores(
      this.db,
      (this.#current ??= new CurrentRevisions(this.db)),
    ));
    const { later } = befores.around(
      [...medicines.keys()].map((record) => ({ record })),
    );
    const after = (record: string) => later.get(record) ?? [];
    const placedBefore = (record: string, other: string) =>
      later.size > 0 &&
      reached(record, after).has(other) &&
      !reached(other, after).has(record);
    const isBehind = (one: Medicine, known = NOT_ANSWERED): readonly string[] =>
      (usedOf.get(one.record) ?? []).filter((record) => {
        const used = medicines.get(record);
        return (
          used !== undefined &&
          (isOverBeforeElsewhere(one, used) ||
            leavesBehind(one, used, placedBefore, known))
        );
      });
    const ahead = new Set(
      halted.flatMap((record) => isBehind(medicines.get(record)!)),
    );
    const known =
      ahead.size === 0
        ? NOT_ANSWERED
        : (this.#repeated ??= new RepeatedUses(this.db)).knownWhenStopped([
            ...ahead,
          ]);
    const standing = halted.filter((record) => {
      const its = medicines.get(record)!;
      return (
        isHalted(its) &&
        its.documented &&
        !its.negative &&
        isBehind(its, known).length === 0
      );
    });
    const undated = standing.filter(
      (record) => !givesDay(medicines.get(record)!),
    );
    const ofNow = new Set(
      undated.length === 0
        ? []
        : this.#besideCurrent
            .all(JSON.stringify(undated))
            .map((row) => String(row["record"])),
    );
    const counts = new Set(
      standing.filter(
        (record) => givesDay(medicines.get(record)!) || ofNow.has(record),
      ),
    );
    return pairs.flatMap(([entry, other]) =>
      counts.has(other) && medicines.get(other)!.entry !== entry
        ? (inUse.get(entry) ?? []).map((record) => ({
            entry,
            record,
            other,
            within: false,
          }))
        : [],
    );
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
        negative:
          this.saying === "stopped"
            ? Number(row["negative"]) === 1
            : Object.entries(SAYS_NO).some(([property, values]) =>
                rows.some(
                  ({ predicate, object }) =>
                    predicate === property &&
                    (values === null ||
                      (values as readonly string[]).includes(String(object))),
                ),
              ),
        ...(first(PRIOR) == null ? {} : { prior: String(first(PRIOR)) }),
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
  "cascade:MedicationPaused": "paused",
  "cascade:MedicationStopped": "stopped",
  "cascade:MedicationUnknown": "unknown",
};
