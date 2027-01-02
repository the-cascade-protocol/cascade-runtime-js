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
import {
  type Codes,
  codesIn,
  keyOf,
  LastWords,
  NDC,
  RXNORM,
} from "./last-words.js";
import { PersonsBefores } from "./persons-befores.js";
import { IngredientCodes, isIngredient, isShared } from "./ingredient-codes.js";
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
const CODES = `'${RXNORM}', '${NDC}'`;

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

/** An entry, and a record of it or of its product. */
type Pair = readonly [entry: string, other: string];

const NOT_ANSWERED: KnownWhenStopped = () => [];

/** A medicine, with the entry it is in. */
type Placed = Medicine & { readonly entry: string | null };

export class MedicinesBeside {
  readonly #any;
  readonly #sayingOf;
  readonly #allSaying;
  readonly #mates;
  readonly #medicines;
  readonly #inUse;
  readonly #besideCurrent;
  readonly #planned;
  #befores: PersonsBefores | undefined;
  #repeated: RepeatedUses | undefined;
  #current: CurrentRevisions | undefined;
  #ingredients: IngredientCodes | undefined;
  #days: ReportDays | undefined;
  #lastWords: LastWords | undefined;

  constructor(
    readonly db: Database,
    readonly saying: keyof typeof SAYING,
  ) {
    const { is, index } = SAYING[saying];
    this.#any = db.prepare(
      `SELECT 1 FROM medication INDEXED BY ${index} WHERE ${is} LIMIT 1`,
    );
    const ITS_CODES = `LEFT JOIN entry_member own ON own.record = said.record
       LEFT JOIN other code INDEXED BY other_subject ON code.subject = said.version AND code.predicate IN (${CODES})`;
    // What the entries named hold of it, and who else has a code of theirs. Each code is looked up once, however many state it.
    this.#sayingOf = db.prepare(
      `WITH member (record) AS MATERIALIZED (
         SELECT member.record FROM json_each(?) wanted
         CROSS JOIN entry_member member INDEXED BY entry_member_entry ON member.entry = wanted.value),
       asked (predicate, object) AS MATERIALIZED (
         SELECT DISTINCT code.predicate, code.object FROM member
         CROSS JOIN current ON current.record = member.record
         CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN (${CODES})),
       said (record, version) AS MATERIALIZED (
         SELECT list.record, now.version FROM asked
         CROSS JOIN other same INDEXED BY other_value ON same.predicate = asked.predicate AND same.object = asked.object
         CROSS JOIN current now INDEXED BY current_version ON now.version = same.subject
         CROSS JOIN medication list ON list.record = now.record AND list.${is}
         UNION
         SELECT list.record, now.version FROM member
         CROSS JOIN medication list ON list.record = member.record AND list.${is}
         CROSS JOIN current now ON now.record = list.record)
       SELECT said.record, own.entry, code.predicate, code.object FROM said ${ITS_CODES}`,
    );
    // Of the pod, by an index that holds those alone.
    this.#allSaying = db.prepare(
      `WITH said (record, version) AS MATERIALIZED (
         SELECT list.record, now.version FROM medication list INDEXED BY ${index}
         CROSS JOIN current now ON now.record = list.record
         WHERE list.${is})
       SELECT said.record, own.entry, code.predicate, code.object FROM said ${ITS_CODES}`,
    );
    // The entries with a record in use of which a member has one of the codes, each with all the codes of those members.
    this.#mates = db.prepare(
      `WITH mate (entry, version) AS MATERIALIZED (
         SELECT DISTINCT member.entry, now.version FROM json_each(?) wanted
         CROSS JOIN other same INDEXED BY other_value ON same.predicate = json_extract(wanted.value, '$[0]')
           AND same.object = json_extract(wanted.value, '$[1]')
         CROSS JOIN current now INDEXED BY current_version ON now.version = same.subject
         CROSS JOIN entry_member member ON member.record = now.record),
       used (entry) AS MATERIALIZED (
         SELECT entry FROM (SELECT DISTINCT entry FROM mate) each
         WHERE EXISTS (SELECT 1 FROM entry_member member INDEXED BY entry_member_entry WHERE member.entry = each.entry AND member.in_use = 1))
       SELECT mate.entry, mate.version, code.predicate, code.object FROM used
       CROSS JOIN mate ON mate.entry = used.entry
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = mate.version AND code.predicate IN (${CODES})`,
    );
    this.#medicines = db.prepare(
      `SELECT current.record, current.version, medication.lifecycle, current.observed, current.observed_basis,
              EXISTS (SELECT 1 FROM revision_document read WHERE read.revision = current.revision) AS documented,
              (SELECT held.entry FROM entry_member held WHERE held.record = current.record) AS entry,
              (SELECT held.negative FROM entry_member held WHERE held.record = current.record) AS negative,
              (SELECT held.runs FROM entry_member held WHERE held.record = current.record) AS runs,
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
    // Those a document gave that gives a medicine taken now too, each document being read once.
    this.#besideCurrent = db.prepare(
      `WITH given (record, document) AS MATERIALIZED (
         SELECT current.record, given.document FROM json_each(?) wanted
         CROSS JOIN current ON current.record = wanted.value
         CROSS JOIN revision_document given ON given.revision = current.revision),
       ofNow (document) AS MATERIALIZED (
         SELECT document FROM (SELECT DISTINCT document FROM given) each
         WHERE EXISTS (SELECT 1 FROM revision_document also INDEXED BY revision_document_document
                       CROSS JOIN revision ON revision.iri = also.revision
                       CROSS JOIN current now ON now.record = revision.record AND now.revision = revision.iri
                       CROSS JOIN medication ON medication.record = now.record AND medication.lifecycle = 'cascade:MedicationActive'
                       WHERE also.document = each.document))
       SELECT DISTINCT given.record FROM ofNow CROSS JOIN given ON given.document = ofNow.document`,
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
    const wanted = entries && this.#usedIn(entries);
    if (wanted?.size === 0) return [];
    const found = this.#ofOneProduct(
      wanted === undefined
        ? this.#allSaying.all()
        : this.#sayingOf.all(JSON.stringify([...wanted.keys()])),
    );
    const inUse = this.#usedIn(new Set(found.map(([entry]) => entry)));
    const pairs = found.filter(
      ([entry]) => inUse.has(entry) && wanted?.has(entry) !== false,
    );
    if (this.saying === "stopped")
      return this.#stoppedElsewhere(pairs, found, inUse);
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
   * over before one in use of that medicine began, in whichever entry, or that says neither its day nor what is taken now, or that
   * is not the last its source says of the medicine (src/last-words.ts). A report that gives an end and no status puts one behind for its own entry alone.
   */
  #stoppedElsewhere(
    pairs: readonly Pair[],
    found: readonly Pair[],
    inUse: ReadonlyMap<string, readonly string[]>,
  ): BesideInUse[] {
    if (pairs.length === 0) return [];
    const halted = [...new Set(pairs.map(([, other]) => other))];
    const usedOf = new Map(halted.map((record) => [record, [] as string[]]));
    for (const [entry, other] of found)
      usedOf.get(other)?.push(...(inUse.get(entry) ?? []));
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
    const isCourse = (record: string) =>
      medicines.get(record)?.runs !== undefined;
    const isBehind = (
      one: Medicine,
      used: readonly string[],
      known = NOT_ANSWERED,
    ): readonly string[] =>
      used.filter((record) => {
        const its = medicines.get(record);
        return (
          its !== undefined &&
          (isOverBeforeElsewhere(one, its) ||
            leavesBehind(one, its, placedBefore, known))
        );
      });
    const ahead = new Set(
      halted.flatMap((record) =>
        isBehind(medicines.get(record)!, usedOf.get(record)!),
      ),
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
        isBehind(
          its,
          usedOf.get(record)!.filter((one) => !isCourse(one)),
          known,
        ).length === 0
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
    if (counts.size === 0) return [];
    const notLast = (this.#lastWords ??= new LastWords(this.db)).notLast(
      [...counts],
      (all) => this.#sameProduct(all),
    );
    return pairs.flatMap(([entry, other]) =>
      counts.has(other) &&
      !notLast.has(other) &&
      medicines.get(other)!.entry !== entry &&
      isBehind(
        medicines.get(other)!,
        (inUse.get(entry) ?? []).filter(isCourse),
        known,
      ).length === 0
        ? (inUse.get(entry) ?? []).map((record) => ({
            entry,
            record,
            other,
            within: false,
          }))
        : [],
    );
  }

  /** The records in use of each of the entries that has one. */
  #usedIn(entries: Iterable<string>): Map<string, string[]> {
    const used = new Map<string, string[]>();
    for (const row of this.#inUse.all(JSON.stringify([...entries]))) {
      const entry = String(row["entry"]);
      const of = used.get(entry) ?? [];
      used.set(entry, of);
      of.push(String(row["record"]));
    }
    return used;
  }

  /**
   * The records of the rows, each with its own entry and with every entry with a record in use that holds one of the same product: that
   * has an NDC of it, or an RxNorm code of it. Where each of the two has an RxNorm code that the other has not, one that a table says is an
   * ingredient's is not enough, as of two strengths. Records of the same codes are compared once.
   */
  #ofOneProduct(rows: readonly Readonly<Record<string, unknown>>[]): Pair[] {
    const pairs = new Map<string, Pair>();
    const put = (entry: string, record: string) =>
      pairs.set(`${entry} ${record}`, [entry, record]);
    const said = new Map<string, Codes>();
    for (const row of rows) {
      const record = String(row["record"]);
      if (row["entry"] != null) put(String(row["entry"]), record);
      codesIn(said, record, row);
    }
    const mates = new Map<string, Map<string, Codes>>();
    const asked = new Set(
      [...said.values()].flatMap(({ ndc, rxNorm }) => [
        ...[...ndc].map((code) => JSON.stringify([NDC, code])),
        ...[...rxNorm].map((code) => JSON.stringify([RXNORM, code])),
      ]),
    );
    if (asked.size > 0)
      for (const row of this.#mates.all(`[${[...asked].join()}]`)) {
        const entry = String(row["entry"]);
        const its = mates.get(entry) ?? new Map<string, Codes>();
        mates.set(entry, its);
        codesIn(its, String(row["version"]), row);
      }
    const ofCodes = new Map<string, { codes: Codes; records: string[] }>();
    for (const [record, codes] of said) {
      const key = keyOf(codes);
      const alike = ofCodes.get(key) ?? { codes, records: [] };
      ofCodes.set(key, alike);
      alike.records.push(record);
    }
    const entriesOf = new Map<string, { codes: Codes; entries: string[] }>();
    for (const [entry, its] of mates)
      for (const [key, codes] of new Map(
        [...its.values()].map((each) => [keyOf(each), each]),
      )) {
        const alike = entriesOf.get(key) ?? { codes, entries: [] };
        entriesOf.set(key, alike);
        alike.entries.push(entry);
      }
    const isOne = this.#sameProduct(said.values());
    for (const { codes, records } of ofCodes.values())
      for (const mate of entriesOf.values())
        if (isOne(codes, mate.codes))
          for (const record of records)
            for (const entry of mate.entries) put(entry, record);
    return [...pairs.entries()]
      .sort(([one], [other]) => (one < other ? -1 : 1))
      .map(([, pair]) => pair);
  }

  /** Whether the codes of two records are of one product, where the one is among those given. */
  #sameProduct(all: Iterable<Codes>): (one: Codes, other: Codes) => boolean {
    let naming: ReadonlyMap<string, ReadonlySet<string>> | undefined;
    return (one, other) => {
      if (isShared(one.ndc, other.ndc)) return true;
      const shared = [...one.rxNorm].filter((code) => other.rxNorm.has(code));
      if (shared.length === 0) return false;
      if (
        shared.length === one.rxNorm.size ||
        shared.length === other.rxNorm.size
      )
        return true;
      const names = (naming ??= (this.#ingredients ??= new IngredientCodes(
        this.db,
      )).naming(new Set([...all].flatMap(({ rxNorm }) => [...rxNorm]))));
      const both = new Set([...one.rxNorm, ...other.rxNorm]);
      return shared.some((code) => !isIngredient(code, both, names));
    };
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
        ...(row["runs"] == null ? {} : { runs: String(row["runs"]) }),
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
