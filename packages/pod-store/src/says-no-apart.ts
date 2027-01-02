import type { Database } from "@cascade-runtime/runtime";
import { CurrentRevisions } from "./current.js";
import { SAYS_WHEN_BROUGHT } from "./in-use.js";
import { type DatedAs, dayOf } from "./prescriptions.js";
import { exactDate, type Said } from "./result-comparison.js";
import { IS_SAID_BEFORE, markSaidBefore } from "./said-before.js";
import { TABLE_CRITERIA, TableRows } from "./tables.js";

// The allergies, vaccinations and procedures that say yes beside a record of another entry that says no, as
// queries/derivations/says-no-disagreements.rq of the vocabulary says it (runtime/currency.feature, C6h): what the matcher's
// rules R1 to R4 would join, did one of them not say no (M26). Worked out on read, from the records that say no, which are few:
// what a code finds is in the tables, which come and go with no row written.

const ALLERGEN = "cascade:allergenCode";
const VACCINE = "cascade:vaccineCode";
const PROCEDURE = "cascade:procedureCode";
const KINDS =
  "'cascade:AllergyOrIntolerance', 'cascade:Vaccination', 'cascade:MedicalProcedure'";
const SNOMED = "http://snomed.info/id/";

/** The rules that join two codes through a table, by the property of the codes (R3, R4). */
const THROUGH = {
  [ALLERGEN]:
    TABLE_CRITERIA["matcher/same-active-ingredient-key-joined-first.rq"]!,
  [VACCINE]:
    TABLE_CRITERIA[
      "matcher/same-vaccine-group-and-day-or-exact-time-key-joined-first.rq"
    ]!,
};

const PERFORMED = "cascade:procedureDate";
const PERFORMED_TO = "cascade:procedureEndDate";
/** When what a record states began: an allergy was identified, or had a reaction; a procedure was done. */
const BEGAN = ["cascade:onsetDate", "cascade:lastReactionDate", PERFORMED];
const DAYS = [
  ...BEGAN,
  PERFORMED_TO,
  "cascade:vaccinationOccurrenceTime",
  "cascade:plannedTime",
  "cascade:paddedDateTime",
];

/** A record of an entry, and one of another that says no to it. */
export interface BesideNo {
  readonly entry: string;
  readonly record: string;
  readonly other: string;
}

/** A record that says no, by one of its codes. */
interface No {
  readonly record: string;
  readonly entry: string;
  readonly version: string;
  readonly property: string;
  readonly code: string;
  /** The day its record is ranked by, where a source gave it. */
  readonly rankedBy: string | undefined;
}

export class SaysNoApart {
  readonly #db;
  readonly #any;
  readonly #isOfAKind;
  readonly #nos;
  readonly #sharing;
  readonly #days;
  readonly #different;
  #rows: TableRows | undefined;
  #current: CurrentRevisions | undefined;

  constructor(db: Database) {
    this.#db = db;
    this.#any = db.prepare(
      `SELECT 1 FROM entry_member member INDEXED BY entry_member_says
       CROSS JOIN record ON record.iri = member.record AND record.kind IN (${KINDS})
       WHERE member.says = 'says-no' LIMIT 1`,
    );
    this.#isOfAKind = db.prepare(
      `SELECT 1 FROM json_each(?) wanted
       CROSS JOIN entry ON entry.iri = wanted.value AND entry.kind IN (${KINDS}) LIMIT 1`,
    );
    this.#nos = db.prepare(
      `SELECT member.record, member.entry, current.version, current.observed, current.observed_basis, code.predicate, code.object
       FROM entry_member member INDEXED BY entry_member_says
       CROSS JOIN record ON record.iri = member.record AND record.kind IN (${KINDS})
       CROSS JOIN current ON current.record = member.record
       CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version
         AND code.predicate IN ('${ALLERGEN}', '${VACCINE}', '${PROCEDURE}')
       WHERE member.says = 'says-no'`,
    );
    this.#sharing = db.prepare(
      `SELECT DISTINCT member.entry, member.record, current.version, same.predicate, same.object
       FROM json_each(?) wanted
       CROSS JOIN other same INDEXED BY other_value ON same.predicate = json_extract(wanted.value, '$[0]')
         AND same.object = json_extract(wanted.value, '$[1]')
       CROSS JOIN current INDEXED BY current_version ON current.version = same.subject
       CROSS JOIN entry_member member ON member.record = current.record AND member.affirms = 1`,
    );
    this.#days = db.prepare(
      `SELECT said.subject, said.predicate, said.object, said.datatype FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
         AND said.predicate IN (${DAYS.map((property) => `'${property}'`).join(", ")})`,
    );
    // The Differents and Separates a person made that keep a record of the entry apart from the one that says no.
    this.#different = db.prepare(
      `SELECT judgment.iri, mate.record AS mate, theirs.member AS other
       FROM judgment_member theirs
       CROSS JOIN persons_judgment judgment ON judgment.iri = theirs.judgment
         AND judgment.verdict IN ('cascade:Different', 'cascade:Separate')
       CROSS JOIN judgment_member mine ON mine.judgment = judgment.iri
       CROSS JOIN entry_member mate ON mate.record = mine.member AND mate.entry = ?
       WHERE theirs.member = ?
         AND (judgment.verdict = 'cascade:Different' OR judgment.from_member IN (mate.record, theirs.member))`,
    );
  }

  /**
   * Each record that says yes of the entries named, or of all, beside each of another entry that says no. `marked` is
   * whether the caller has run `markSaidBefore` over what the store holds now.
   */
  pairsOf(entries?: readonly string[], marked = false): BesideNo[] {
    if (
      entries?.length === 0 ||
      this.#any.get() === undefined ||
      (entries !== undefined &&
        this.#isOfAKind.get(JSON.stringify(entries)) === undefined)
    )
      return [];
    const nos = new Map<string, No[]>();
    for (const no of this.#saying())
      for (const code of this.#codesOf(no)) {
        const key = JSON.stringify([no.property, code]);
        const of = nos.get(key) ?? [];
        nos.set(key, of);
        of.push(no);
      }
    const wanted = entries === undefined ? undefined : new Set(entries);
    const found = new Map<string, readonly [BesideNo, string, No]>();
    for (const row of this.#sharing.all(
      JSON.stringify([...nos.keys()].map((key) => JSON.parse(key) as unknown)),
    )) {
      const entry = String(row["entry"]);
      if (wanted?.has(entry) === false) continue;
      const record = String(row["record"]);
      for (const no of nos.get(
        JSON.stringify([row["predicate"], row["object"]]),
      ) ?? [])
        if (no.entry !== entry)
          found.set(`${record} ${no.record}`, [
            { entry, record, other: no.record },
            String(row["version"]),
            no,
          ]);
    }
    if (found.size === 0) return [];
    const said = this.#said(
      [...found.values()].flatMap(([, yes, no]) => [yes, no.version]),
    );
    const firstSaid = this.#firstSaid(
      [...found.values()].map(([, , no]) => no),
    );
    const beside = [...found.values()].flatMap(([pair, yes, no]) =>
      areOfOneTime(
        said(yes),
        said(no.version),
        no.property,
        firstSaid.get(no.record) ?? no.rankedBy,
      )
        ? [pair]
        : [],
    );
    return this.#notApart(beside, marked);
  }

  /** The records that say no, a row for each of their codes. */
  #saying(): No[] {
    return this.#nos.all().flatMap((row) => {
      const [property, code] = [
        String(row["predicate"]),
        String(row["object"]),
      ];
      // R1 reads of a procedure its SNOMED CT codes alone.
      return property === PROCEDURE && !code.startsWith(SNOMED)
        ? []
        : [
            {
              record: String(row["record"]),
              entry: String(row["entry"]),
              version: String(row["version"]),
              property,
              code,
              rankedBy:
                row["observed"] == null ||
                SAYS_WHEN_BROUGHT.has(String(row["observed_basis"]))
                  ? undefined
                  : String(row["observed"]).slice(0, 10),
            },
          ];
    });
  }

  /** The codes of a record that says yes which the rules would join with this one: its own, and those a table has with it. */
  #codesOf({ property, code }: No): ReadonlySet<string> {
    const codes = new Set([code]);
    if (property !== ALLERGEN && property !== VACCINE) return codes;
    const rule = THROUGH[property];
    const rows = (this.#rows ??= new TableRows(this.#db));
    rows.forget();
    const said = new Map([[property, [{ object: code, datatype: "" }]]]);
    for (const origin of rows.origins(rule.table))
      if (rows.current(origin))
        for (const { key } of rule.keys(rows, origin, said))
          for (const each of rule.codes(rows, origin, key)) codes.add(each);
    return codes;
  }

  /**
   * The first day a source gave each record the state it is in now, after any other state of it, by record: a file that
   * lists it again says nothing new. None where another state was given as late. A vaccination's is not read.
   */
  #firstSaid(nos: readonly No[]): ReadonlyMap<string, string> {
    const versions = new Map(
      nos
        .filter(({ property }) => property !== VACCINE)
        .map(({ record, version }) => [record, version]),
    );
    if (versions.size === 0) return new Map();
    this.#current ??= new CurrentRevisions(this.#db);
    const first = new Map<string, string>();
    for (const [record, all] of this.#current.arrivals(versions.keys())) {
      const given = all.filter(({ discounted }) => !discounted);
      const isOfNow = ({ revision }: (typeof given)[number]) =>
        revision.version === versions.get(record);
      const others = given.filter((each) => !isOfNow(each));
      const [earliest] = given
        .filter(
          (each) =>
            isOfNow(each) &&
            !SAYS_WHEN_BROUGHT.has(String(each.basis)) &&
            others.every(({ instant }) => instant < each.instant),
        )
        .sort((a, b) => (a.instant < b.instant ? -1 : 1));
      if (earliest?.observed != null)
        first.set(record, earliest.observed.slice(0, 10));
    }
    return first;
  }

  #said(versions: readonly string[]): (version: string) => Map<string, Said[]> {
    const said = new Map<string, Map<string, Said[]>>();
    for (const row of this.#days.all(JSON.stringify([...new Set(versions)]))) {
      const of = said.get(String(row["subject"])) ?? new Map<string, Said[]>();
      said.set(String(row["subject"]), of);
      const property = String(row["predicate"]);
      const its = of.get(property) ?? [];
      of.set(property, its);
      its.push({
        object: String(row["object"]),
        datatype: String(row["datatype"]),
      });
    }
    return (version) => said.get(version) ?? new Map();
  }

  /** The pairs but those a person called different, by any record of the entry, as they were when that was said (N16). */
  #notApart(pairs: readonly BesideNo[], marked: boolean): BesideNo[] {
    let isMarked = marked;
    return pairs.filter(({ entry, other }) => {
      const apart = this.#different.all(entry, other);
      if (apart.length === 0) return true;
      if (!isMarked) markSaidBefore(this.#db);
      isMarked = true;
      const early = this.#db.prepare(
        `SELECT ${IS_SAID_BEFORE("?", "?", "?")} AS yes`,
      );
      return apart.every(
        (row) =>
          Number(
            early.get(
              String(row["iri"]),
              String(row["mate"]),
              String(row["other"]),
            )?.["yes"],
          ) === 1,
      );
    });
  }
}

/**
 * Whether nothing the two state puts them at two times: two vaccinations are of one day or one exact time; what says no was
 * not said, or is not of an act that was not done, before the other began; and a procedure that was not done is of no later day
 * than the one that was.
 */
function areOfOneTime(
  yes: Map<string, Said[]>,
  no: Map<string, Said[]>,
  property: string,
  saidOn: string | undefined,
): boolean {
  if (property === VACCINE) {
    const [one, other] = [exactDate(yes), exactDate(no)];
    return (
      one !== undefined &&
      one.object === other?.object &&
      one.datatype === other.datatype
    );
  }
  const daysOf = (said: Map<string, Said[]>, properties: readonly string[]) =>
    properties.flatMap((each) =>
      (said.get(each) ?? []).flatMap(({ object, datatype }) => {
        const day = dayOf({ date: object, datatype } satisfies DatedAs);
        return day === undefined ? [] : [day];
      }),
    );
  const greatest = (days: readonly string[]) => [...days].sort().at(-1);
  const began = greatest(daysOf(yes, BEGAN).map(({ first }) => first));
  const ended = greatest(
    daysOf(yes, [PERFORMED, PERFORMED_TO]).map(({ last }) => last),
  );
  const [notDone] = daysOf(no, [PERFORMED]);
  const last = notDone?.last ?? saidOn;
  return !(
    (last !== undefined && began !== undefined && last < began) ||
    (notDone !== undefined && ended !== undefined && notDone.first > ended)
  );
}
