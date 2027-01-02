import type { Database } from "@cascade-runtime/runtime";
import { ASSERTED, givenWhen } from "./in-use.js";
import { ListedUses } from "./listed-uses.js";
import { resourceOf } from "./medication-status.js";
import { type DatedAs, dayOf } from "./prescriptions.js";

// Whether a record that says a medicine was stopped or is on hold is the last that its source says of it (`cascade:sourceSaysSince`,
// the vocabulary's runtime/currency.feature, C6h), as queries/derivations/stops-that-are-not-their-sources-last-word.rq says it: a
// source that has it in use, or prescribed it again since, has not stopped it. A later stop is its last word then.

/** The codes by which two medicines are one. */
export const RXNORM = "cascade:rxNormCode";
export const NDC = "cascade:ndcCode";

/** The codes of a version. */
export interface Codes {
  readonly ndc: Set<string>;
  readonly rxNorm: Set<string>;
}

export const keyOf = ({ ndc, rxNorm }: Codes): string =>
  JSON.stringify([[...ndc].sort(), [...rxNorm].sort()]);

/** Puts the code of the row, if it has one, among those of what it is of. */
export function codesIn(
  all: Map<string, Codes>,
  of: string,
  row: Readonly<Record<string, unknown>>,
): void {
  const codes = all.get(of) ?? { ndc: new Set(), rxNorm: new Set() };
  all.set(of, codes);
  if (row["object"] != null)
    (row["predicate"] === NDC ? codes.ndc : codes.rxNorm).add(
      String(row["object"]),
    );
}

const INTENT = "cascade:medicationRequestIntent";
const PRESCRIBED = "cascade:prescribedOrReported";
const WRITTEN = "cascade:prescriptionWrittenDate";
const START = "cascade:medicationUseStartDate";
const STOP = "cascade:medicationUseEndDate";
const STATUS = "cascade:workflowStatus";
const NOT = "cascade:doNotPerform";
const HALTED = ["cascade:MedicationStopped", "cascade:MedicationPaused"];
const ACTIVE = "cascade:MedicationActive";

/** What a source says of medicines of the same codes. */
interface Words {
  readonly codes: Codes;
  isInUse: boolean;
  /** The latest first day that one which is over can be of. */
  last: string;
}

export class LastWords {
  readonly #sayings;
  readonly #organizations;
  readonly #uses;

  constructor(db: Database) {
    this.#uses = new ListedUses(db);
    // The medicines with a code of one of those named, themselves among them. Each code is looked up once.
    this.#sayings = db.prepare(
      `WITH asked (predicate, object) AS MATERIALIZED (
         SELECT DISTINCT code.predicate, code.object FROM json_each(?) wanted
         CROSS JOIN current ON current.record = wanted.value
         CROSS JOIN other code INDEXED BY other_subject ON code.subject = current.version AND code.predicate IN ('${RXNORM}', '${NDC}')),
       said (version) AS MATERIALIZED (
         SELECT DISTINCT same.subject FROM asked
         CROSS JOIN other same INDEXED BY other_value ON same.predicate = asked.predicate AND same.object = asked.object)
       SELECT now.record, medication.lifecycle, now.observed, now.observed_basis, member.in_use, member.runs,
              says.predicate, says.object, says.datatype
       FROM said
       CROSS JOIN current now INDEXED BY current_version ON now.version = said.version
       CROSS JOIN medication ON medication.record = now.record
         AND medication.lifecycle IN ('${ACTIVE}', 'cascade:MedicationUnknown', ${HALTED.map((each) => `'${each}'`).join(", ")})
       CROSS JOIN entry_member member ON member.record = now.record AND member.negative = 0
       CROSS JOIN other says INDEXED BY other_subject ON says.subject = now.version AND says.predicate IN (${[
         ...[RXNORM, NDC, INTENT, PRESCRIBED, WRITTEN],
         ...[START, STOP, STATUS, NOT, ASSERTED],
       ]
         .map((property) => `'${property}'`)
         .join(", ")})`,
    );
    const isOrganization = (name: string) =>
      `(EXISTS (SELECT 1 FROM record WHERE iri = ${name} AND kind = 'cascade:Organization')
        OR EXISTS (SELECT 1 FROM is_a WHERE subject = ${name} AND class = 'cascade:Organization'))`;
    // An organization is one with each that is judged the same, directly or through another (M22), as the matcher reads it.
    this.#organizations = db.prepare(
      `WITH RECURSIVE one (source, organization) AS (
         SELECT value, value FROM json_each(?) WHERE ${isOrganization("value")}
         UNION
         SELECT one.source, other.member FROM one
         CROSS JOIN judgment_member member ON member.member = one.organization
         CROSS JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         CROSS JOIN judgment_member other ON other.judgment = judgment.iri
         WHERE ${isOrganization("other.member")})
       SELECT source, min(organization) AS organization FROM one GROUP BY source`,
    );
  }

  /** Those of the records, which say that a medicine was stopped or is on hold, that are not the last their source says of it. */
  notLast(
    halted: readonly string[],
    sameProduct: (
      all: Iterable<Codes>,
    ) => (one: Codes, other: Codes) => boolean,
  ): ReadonlySet<string> {
    const rows = new Map<string, Readonly<Record<string, unknown>>[]>();
    const codes = new Map<string, Codes>();
    for (const row of this.#sayings.all(JSON.stringify(halted))) {
      const record = String(row["record"]);
      const of = rows.get(record) ?? [];
      rows.set(record, of);
      of.push(row);
      if (row["predicate"] === RXNORM || row["predicate"] === NDC)
        codesIn(codes, record, row);
    }
    if (rows.size <= 1) return new Set();
    const sources = this.#sourcesOf([...rows.keys()]);
    const daysOf = new Map(
      [...rows].map(([record, of]) => [record, dayOf(saidWhen(of))]),
    );
    const said = new Map<string, Map<string, Words>>();
    for (const [record, of] of rows) {
      const isInUse = saysInUse(of);
      const day = saysOver(of) ? daysOf.get(record)?.first : undefined;
      if (!isInUse && day === undefined) continue;
      const source = sources.get(record) ?? "";
      const words = said.get(source) ?? new Map<string, Words>();
      said.set(source, words);
      const its = codes.get(record)!;
      const key = keyOf(its);
      const word = words.get(key) ?? { codes: its, isInUse: false, last: "" };
      words.set(key, word);
      word.isInUse ||= isInUse;
      if (day !== undefined && day > word.last) word.last = day;
    }
    const isOne = sameProduct(codes.values());
    return new Set(
      halted.filter((record) => {
        const its = codes.get(record);
        const last = daysOf.get(record)?.last;
        return (
          its !== undefined &&
          [...(said.get(sources.get(record) ?? "")?.values() ?? [])].some(
            (word) =>
              (word.isInUse || (last !== undefined && word.last > last)) &&
              isOne(its, word.codes),
          )
        );
      }),
    );
  }

  /** Whose list each record is on, two organizations judged the same being one. */
  #sourcesOf(records: readonly string[]): ReadonlyMap<string, string> {
    const sources = this.#uses.sourcesOf(records);
    const one = new Map(
      this.#organizations
        .all(JSON.stringify([...new Set(sources.values())]))
        .map((row) => [String(row["source"]), String(row["organization"])]),
    );
    return new Map(
      [...sources].map(([record, source]) => [
        record,
        one.get(source) ?? source,
      ]),
    );
  }
}

type Rows = readonly Readonly<Record<string, unknown>>[];

const first = (rows: Rows, property: string): string | undefined => {
  const row = rows.find(({ predicate }) => predicate === property);
  return row && String(row["object"]);
};

/** Whether it says that the medicine is in use: an active one, or a report with a start and no stop that its entry goes by. */
const saysInUse = ([row]: Rows): boolean =>
  row?.["lifecycle"] === ACTIVE ||
  (row?.["lifecycle"] === "cascade:MedicationUnknown" &&
    Number(row["in_use"]) === 1 &&
    row["runs"] == null);

/** Whether it says that a use is over: that it was stopped or is on hold, or a prescription that was completed. */
function saysOver(rows: Rows): boolean {
  const intent = first(rows, INTENT);
  return (
    HALTED.includes(String(rows[0]?.["lifecycle"])) ||
    (resourceOf(intent, first(rows, PRESCRIBED)) === "request" &&
      intent !== "proposal" &&
      first(rows, STATUS)?.toLowerCase() === "completed" &&
      !["true", "1"].includes(first(rows, NOT) ?? ""))
  );
}

/** The day it is of: its stop, else of a prescription the day written, or its start, and of a report the day its source gave it. */
function saidWhen(rows: Rows): DatedAs | undefined {
  const dated = (property: string): DatedAs | undefined => {
    const row = rows.find(({ predicate }) => predicate === property);
    return (
      row && {
        date: String(row["object"]),
        datatype: String(row["datatype"]),
      }
    );
  };
  const readable = (property: string) => {
    const date = dated(property);
    return dayOf(date) === undefined ? undefined : date;
  };
  return (
    readable(STOP) ??
    (resourceOf(first(rows, INTENT), first(rows, PRESCRIBED)) === "request"
      ? (readable(WRITTEN) ?? readable(START))
      : givenWhen(
          dated(ASSERTED),
          rows[0]?.["observed"],
          rows[0]?.["observed_basis"],
        ).givenOn)
  );
}
