import type { Database } from "@cascade-runtime/runtime";
import { isOverBefore, type Medicine, SAYS_WHEN_BROUGHT } from "./in-use.js";
import { resourceOf } from "./medication-status.js";
import type { DatedAs } from "./prescriptions.js";

// The lists that say a medicine is not taken beside an entry with a record in use (`cascade:besideNotTaken`, the vocabulary's
// runtime/currency.feature, C6h), as queries/derivations/not-taken-beside-in-use.rq says it. Mostly the list is in an entry
// of its own, as no matcher joins it with one that says yes (M26), so it is found by the codes the two share, on read: a
// list that comes, goes or changes writes no row of another entry but one whose person answered (`answeredBeside`).

/** The codes by which two medicines are one. */
const CODES = "'cascade:rxNormCode', 'cascade:ndcCode'";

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

/** The codes of each medicine whose class is not taken, by an index that holds those alone: none, in most pods. */
const LISTED = `listed (record, predicate, code) AS MATERIALIZED (
  SELECT list.record, code.predicate, code.object
  FROM medication list INDEXED BY medication_not_taken
  CROSS JOIN current ON current.record = list.record
  CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
  WHERE list.lifecycle = 'cascade:MedicationNotTaken')`;

export class NotTaken {
  readonly #any;
  readonly #lists;
  readonly #medicines;
  readonly #inUse;
  readonly #answeredBeside;

  constructor(db: Database) {
    this.#any = db.prepare(
      "SELECT 1 FROM medication INDEXED BY medication_not_taken WHERE lifecycle = 'cascade:MedicationNotTaken' LIMIT 1",
    );
    this.#lists = db.prepare(
      `WITH ${LISTED}
       SELECT DISTINCT member.entry, listed.record
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})
       CROSS JOIN listed ON listed.code = code.object AND listed.predicate = code.predicate
       UNION
       SELECT member.entry, member.record
       FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value
       CROSS JOIN medication ON medication.record = member.record AND medication.lifecycle = 'cascade:MedicationNotTaken'`,
    );
    this.#medicines = db.prepare(
      `SELECT current.record, medication.lifecycle, current.observed, current.observed_basis,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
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
         ...Object.keys(SAYS_NO),
       ]
         .map((property) => `'${property}'`)
         .join(", ")})`,
    );
    this.#inUse = db.prepare(
      `SELECT member.entry, member.record FROM json_each(?) wanted
       CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value AND member.in_use = 1`,
    );
    this.#answeredBeside = db.prepare(
      `WITH codes (predicate, code) AS MATERIALIZED (
         SELECT DISTINCT code.predicate, code.object
         FROM json_each(?) named
         CROSS JOIN record ON record.iri = named.value AND record.kind = 'cascade:PrescribedOrReportedMedication'
         CROSS JOIN revision ON revision.record = record.iri
         CROSS JOIN other code INDEXED BY other_subject ON code.subject = revision.version AND code.predicate IN (${CODES}))
       SELECT DISTINCT member.entry
       FROM codes
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = codes.predicate AND same.object = codes.code
       CROSS JOIN current INDEXED BY current_version ON current.version = same.subject
       CROSS JOIN entry_member member ON member.record = current.record
       CROSS JOIN entry ON entry.iri = member.entry AND entry.answered = 1`,
    );
  }

  /** The records that say so beside each entry, of those given with their members in use; an entry with none is not there. */
  beside(
    entries: ReadonlyMap<string, readonly Medicine[]>,
  ): Map<string, readonly string[]> {
    const beside = new Map<string, string[]>();
    if (entries.size === 0 || this.#any.get() === undefined) return beside;
    const wanted = JSON.stringify([...entries.keys()]);
    const pairs = this.#lists
      .all(wanted, wanted)
      .map((row) => [String(row["entry"]), String(row["record"])] as const);
    const lists = this.#read(new Set(pairs.map(([, record]) => record)));
    for (const [entry, record] of pairs) {
      const list = lists.get(record);
      const inUse = entries.get(entry) ?? [];
      if (
        list === undefined ||
        inUse.length === 0 ||
        list.resource !== "statement" ||
        !list.documented ||
        list.negative ||
        inUse.some((one) => isOverBefore(list, one, () => false))
      )
        continue;
      const of = beside.get(entry) ?? [];
      beside.set(entry, of);
      of.push(record);
    }
    return beside;
  }

  /** The same of entries whose rows are worked out, each record that says so with each of the entry in use. */
  pairsOf(entries: () => readonly string[]): {
    readonly entry: string;
    readonly record: string;
    readonly other: string;
  }[] {
    if (this.#any.get() === undefined) return [];
    const inUse = new Map<string, string[]>();
    for (const row of this.#inUse.all(JSON.stringify(entries()))) {
      const entry = String(row["entry"]);
      const of = inUse.get(entry) ?? [];
      inUse.set(entry, of);
      of.push(String(row["record"]));
    }
    const medicines = this.#read(new Set([...inUse.values()].flat()));
    const beside = this.beside(
      new Map(
        [...inUse].map(([entry, records]) => [
          entry,
          records.flatMap((record) => medicines.get(record) ?? []),
        ]),
      ),
    );
    return [...beside].flatMap(([entry, lists]) =>
      lists.flatMap((other) =>
        (inUse.get(entry) ?? []).map((record) => ({ entry, record, other })),
      ),
    );
  }

  /**
   * The entries a person answered that share a code with a record named, in any state the record had: what it says now, or no
   * longer says, can put one on the list of what is taken now or take it off.
   */
  answeredBeside(records: readonly string[]): string[] {
    return records.length === 0
      ? []
      : this.#answeredBeside
          .all(JSON.stringify(records))
          .map((row) => String(row["entry"]));
  }

  #read(records: ReadonlySet<string>): Map<string, Medicine> {
    const found = new Map<string, Medicine>();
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
        documented: Number(row["documented"]) === 1,
        class: CLASSES[String(row["lifecycle"])] ?? null,
        resource: resourceOf(first(INTENT) as string | undefined, reported),
        prescribed: reported === "prescribed",
        noStopDate: false,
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
        ...(row["observed"] == null ||
        SAYS_WHEN_BROUGHT.has(String(row["observed_basis"]))
          ? {}
          : { saidOn: String(row["observed"]).slice(0, 10) }),
      });
    }
    return found;
  }
}

/** The classes read here, as `Medicine.class` has them. */
const CLASSES: Readonly<Record<string, string>> = {
  "cascade:MedicationActive": "active",
  "cascade:MedicationNotTaken": "not-taken",
  "cascade:MedicationUnknown": "unknown",
};
