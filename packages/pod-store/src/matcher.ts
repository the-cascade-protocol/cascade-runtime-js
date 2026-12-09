import {
  byCodePoint,
  type Layout,
  type MatcherRule,
  matcherJudgmentAssertionName,
  matcherJudgmentName,
  ntriples,
  type Triple,
} from "@cascade-runtime/runtime";
import { Entries } from "./entries.js";
import type { PodStore } from "./index.js";
import { long, short } from "./terms.js";
import type { Written } from "./writes.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const MATCHER = `${CASCADE}CascadeMatcher`;

/** One value a version states, as the store keeps it. */
interface Said {
  readonly object: string;
  readonly datatype: string;
}

/** A pair a criterion's lookup found: a taken record and another of its kind sharing a key. */
interface Pair {
  readonly record: string;
  readonly other: string;
  readonly version: string;
  readonly otherVersion: string;
}

/**
 * A criterion: how a rule's comparison query (the vocabulary's queries/matcher/) is answered from the store. `key` is
 * the code property the batched lookup joins on; `alike` keeps the pairs the comparison keeps beyond sharing the key.
 */
interface Criterion {
  readonly properties: readonly string[];
  /** Only codes that start with this, for the properties listed here. */
  readonly codeStarts?: Readonly<Record<string, string>>;
  readonly alike?: (
    pair: Pair,
    said: (version: string) => Map<string, Said[]>,
  ) => boolean;
}

const one = (said: Map<string, Said[]>, property: string): Said | undefined =>
  said.get(property)?.[0];

// A comparison reads a version's date as the vocabulary's queries/derivations/records.rq gives it as cascade:displayDate:
// a condition's onset, a vaccination's occurrence time.

/** The days a date covers, as FHIR search reads one: a year or a month as its first and last day, else its day. */
function days({ object, datatype }: Said): [string, string] {
  if (datatype === "xsd:gYear")
    return [`${object.slice(0, 4)}-01-01`, `${object.slice(0, 4)}-12-31`];
  if (datatype === "xsd:gYearMonth")
    return [`${object.slice(0, 7)}-01`, `${object.slice(0, 7)}-31`];
  return [object.slice(0, 10), object.slice(0, 10)];
}

/** A condition's period and whether it is a concern (M14, M23); none without an onset. */
function period(
  said: Map<string, Said[]>,
): { from: string; to: string; concern: boolean } | undefined {
  const onset = one(said, "cascade:onsetDate");
  if (onset === undefined) return undefined;
  const [from, onsetTo] = days(onset);
  const end = one(said, "cascade:abatementDate");
  const endTo =
    end !== undefined &&
    ["xsd:date", "xsd:dateTime", "xsd:gYearMonth", "xsd:gYear"].includes(
      end.datatype,
    )
      ? days(end)[1]
      : "";
  const status = one(said, "cascade:clinicalStatus")?.object ?? "";
  const to =
    endTo >= from && endTo !== ""
      ? endTo
      : ["active", "recurrence", "relapse"].includes(status)
        ? "9999-12-31"
        : onsetTo;
  const concern = (said.get("cascade:conditionCategory") ?? []).some(
    ({ object }) => object === "health-concern",
  );
  return { from, to, concern };
}

/** A date two records compare as one event: a day, or a time written to the second (not padded). */
function exactDate(said: Map<string, Said[]>): Said | undefined {
  const date = one(said, "cascade:vaccinationOccurrenceTime");
  if (
    date === undefined ||
    !["xsd:date", "xsd:dateTime"].includes(date.datatype)
  )
    return undefined;
  return said.has("cascade:paddedDateTime") ? undefined : date;
}

/** The comparisons answered here, by the query a rule's row names. A rule whose query is not here is not run. */
export const CRITERIA: Readonly<Record<string, Criterion>> = {
  "matcher/same-code-key-joined-first.rq": {
    properties: [
      "cascade:allergenCode",
      "cascade:conditionCode",
      "cascade:procedureCode",
    ],
    codeStarts: {
      "cascade:conditionCode": "http://snomed.info/id/",
      "cascade:procedureCode": "http://snomed.info/id/",
    },
  },
  "matcher/same-code-and-period-read-as-ranges.rq": {
    properties: ["cascade:conditionCode"],
    alike: ({ version, otherVersion }, said) => {
      const [a, b] = [period(said(version)), period(said(otherVersion))];
      return (
        a !== undefined &&
        b !== undefined &&
        a.concern === b.concern &&
        a.from <= b.to &&
        b.from <= a.to
      );
    },
  },
  "matcher/same-code-and-day-or-exact-time-key-joined-first.rq": {
    properties: ["cascade:vaccineCode"],
    alike: ({ version, otherVersion }, said) => {
      const [a, b] = [exactDate(said(version)), exactDate(said(otherVersion))];
      return (
        a !== undefined &&
        b !== undefined &&
        a.object === b.object &&
        a.datatype === b.datatype
      );
    },
  },
};

/**
 * The matcher over the store (the vocabulary's runtime/matcher.feature). For the records a step took, in order of
 * arrival then name (M3), each rule's comparison finds the other records of the kind that match: one query for every
 * record at once, joining a temporary table of the taken records to the codes of every current version by an index on
 * (property, code), then the comparison's other conditions on those candidate pairs alone. A record that matched
 * anything gets one matcher judgment per rule: a Same of the record and the least it matched of each entry (M5),
 * attributed to the matcher, using the members' current versions, asserted under the rule list's version. Entries are
 * worked out again after each, so a later record sees what an earlier one joined. The matcher reads no person's Same
 * or Different (M6), save through the entries.
 *
 * Not yet here: rules that read a reference table (R with a table kind), lab results, medications, variants, notes and
 * servers; the recheck (M7); the rule list version's description (M8); a judgment's star leaving out what a
 * Different splits (M5).
 */
export class PodMatcher {
  readonly #entries;
  readonly #taken;
  readonly #said;
  readonly #entryOf;
  readonly #held;

  constructor(
    readonly store: PodStore,
    readonly layout: Layout,
    readonly ruleList: {
      readonly version: string;
      readonly rules: readonly MatcherRule[];
    },
  ) {
    const { db } = store;
    this.#entries = new Entries(db);
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS matcher_taken (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#taken = db.prepare(
      `SELECT taken.record,
              (SELECT min(generated_at_instant) FROM revision WHERE revision.record = taken.record) AS arrived
       FROM matcher_taken taken JOIN record ON record.iri = taken.record
       JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
       JOIN current ON current.record = taken.record`,
    );
    this.#said = db.prepare(
      "SELECT predicate, object, datatype FROM other WHERE subject = ?",
    );
    this.#entryOf = db.prepare(
      "SELECT entry FROM entry_member WHERE record = ?",
    );
    this.#held = db.prepare("SELECT 1 FROM file WHERE path = ?");
  }

  /** Runs every rule on the records named and returns the files it wrote, which the caller puts in the pod. */
  async run(records: Iterable<string>): Promise<Written[]> {
    this.#take(records);
    const taken = (
      this.#taken.all() as unknown as {
        record: string;
        arrived: string | null;
      }[]
    ).sort(
      (a, b) =>
        byCodePoint(a.arrived ?? "", b.arrived ?? "") ||
        byCodePoint(long(a.record), long(b.record)),
    );
    const matched = new Map<string, Map<string, string[]>>();
    for (const rule of this.ruleList.rules)
      for (const [record, others] of this.#matching(rule)) {
        const byRule = matched.get(record) ?? new Map<string, string[]>();
        byRule.set(rule.term, others);
        matched.set(record, byRule);
      }
    const written: Written[] = [];
    for (const { record } of taken)
      for (const rule of this.ruleList.rules) {
        const others = matched.get(record)?.get(rule.term);
        if (others !== undefined)
          written.push(...(await this.#file(record, rule, others)));
      }
    return written;
  }

  /** What a rule's comparison matches each of the records named with, as `record other` rows, `<>` written. */
  matches(rule: MatcherRule, records: Iterable<string>): [string, string][] {
    this.#take(records);
    return [...this.#matching(rule)].flatMap(([record, others]) =>
      others.map((other): [string, string] => [long(record), long(other)]),
    );
  }

  #take(records: Iterable<string>): void {
    const { db } = this.store;
    db.exec("DELETE FROM temp.matcher_taken");
    const put = db.prepare(
      "INSERT OR IGNORE INTO temp.matcher_taken (record) VALUES (?)",
    );
    db.transaction(() => {
      for (const record of records) put.run(short(record));
    });
  }

  /** For each taken record a rule's comparison matches anything with, what it matches; none for a rule not here. */
  #matching(rule: MatcherRule): Map<string, string[]> {
    const criterion =
      CRITERIA[rule.query.slice(rule.query.lastIndexOf("matcher/"))];
    const found = new Map<string, string[]>();
    if (criterion === undefined) return found;
    const cache = new Map<string, Map<string, Said[]>>();
    const said = (version: string): Map<string, Said[]> => {
      let kept = cache.get(version);
      if (kept === undefined) {
        kept = new Map();
        for (const row of this.#said.all(version) as unknown as {
          predicate: string;
          object: string;
          datatype: string;
        }[]) {
          const list = kept.get(row.predicate) ?? [];
          list.push({ object: row.object, datatype: row.datatype });
          kept.set(row.predicate, list);
        }
        cache.set(version, kept);
      }
      return kept;
    };
    const classes = [...rule.appliesTo].map(short);
    for (const pair of this.#candidates(criterion, classes))
      if (criterion.alike === undefined || criterion.alike(pair, said)) {
        const others = found.get(pair.record) ?? [];
        if (!others.includes(pair.other)) others.push(pair.other);
        found.set(pair.record, others);
      }
    return found;
  }

  /** The pairs sharing one of the criterion's codes: a taken record of a rule's class and another of its kind. */
  #candidates(criterion: Criterion, classes: readonly string[]): Pair[] {
    const properties = criterion.properties.map(() => "?").join(", ");
    const kinds = classes.map(() => "?").join(", ");
    const starts = Object.entries(criterion.codeStarts ?? {});
    const startClause = starts
      .map(() => "AND (code.predicate <> ? OR substr(code.object, 1, ?) = ?)")
      .join(" ");
    const sql = `SELECT DISTINCT taken.record, theirs.record AS other, mine.version, theirs.version AS otherVersion
      FROM temp.matcher_taken taken
      JOIN record ON record.iri = taken.record AND record.kind IN (${kinds})
      JOIN current mine ON mine.record = taken.record
      JOIN other code ON code.subject = mine.version AND code.predicate IN (${properties}) AND code.datatype = '' ${startClause}
      JOIN other same ON same.predicate = code.predicate AND same.object = code.object AND same.datatype = ''
                     AND same.subject <> mine.version
      JOIN current theirs ON theirs.version = same.subject AND theirs.record <> taken.record
      JOIN record them ON them.iri = theirs.record AND them.kind = record.kind`;
    const parameters = [
      ...classes,
      ...criterion.properties,
      ...starts.flatMap(([property, start]) => [property, start.length, start]),
    ];
    return this.store.db.prepare(sql).all(...parameters) as unknown as Pair[];
  }

  /** One matcher judgment of a rule for a record and what it matched, and its assertion, each unless the pod holds it. */
  async #file(
    record: string,
    rule: MatcherRule,
    others: readonly string[],
  ): Promise<Written[]> {
    const least = new Map<string, string>();
    for (const other of others) {
      const entry = String(this.#entryOf.get(other)?.["entry"] ?? other);
      const now = least.get(entry);
      if (now === undefined || byCodePoint(long(other), long(now)) < 0)
        least.set(entry, other);
    }
    const members = [record, ...least.values()].map(long).sort(byCodePoint);
    const current = this.store.db.prepare(
      "SELECT version FROM current WHERE record = ?",
    );
    const used = members
      .map((member) => long(String(current.get(short(member))?.["version"])))
      .sort(byCodePoint);
    const name = await matcherJudgmentName({
      maker: MATCHER,
      rule: rule.term,
      justification: rule.justification,
      members,
      used,
    });
    const assertion = await matcherJudgmentAssertionName(
      this.ruleList.version,
      name,
    );
    const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
    const judgment = iri(name);
    const matcher = iri(MATCHER);
    const files: Written[] = [];
    const judgmentPath = this.layout.place(`${CASCADE}Judgment`).path(name);
    if (this.#held.get(judgmentPath) === undefined)
      files.push(
        this.#write(
          name,
          judgmentPath,
          [
            [judgment, iri(`${RDF}type`), iri(`${CASCADE}Judgment`)],
            [judgment, iri(`${CASCADE}verdict`), iri(`${CASCADE}Same`)],
            [judgment, iri(`${CASCADE}justification`), iri(rule.justification)],
            [judgment, iri(`${CASCADE}matcherRule`), iri(rule.term)],
            ...members.map((member): Triple => [
              judgment,
              iri(`${PROV}hadMember`),
              iri(member),
            ]),
            ...used.map((version): Triple => [
              judgment,
              iri(`${PROV}wasDerivedFrom`),
              iri(version),
            ]),
            [judgment, iri(`${PROV}wasAttributedTo`), matcher],
            [matcher, iri(`${RDF}type`), iri(`${PROV}SoftwareAgent`)],
            [
              matcher,
              iri(`${RDFS}label`),
              {
                termType: "Literal",
                value: "Cascade matcher",
                language: "",
                datatype: iri(`${XSD}string`),
              },
            ],
          ],
          members,
        ),
      );
    const assertionPath = this.layout
      .place(`${CASCADE}MatcherJudgmentAssertion`)
      .path(assertion);
    if (this.#held.get(assertionPath) === undefined)
      files.push(
        this.#write(
          assertion,
          assertionPath,
          [
            [
              iri(assertion),
              iri(`${RDF}type`),
              iri(`${CASCADE}MatcherJudgmentAssertion`),
            ],
            [iri(assertion), iri(`${CASCADE}assertedJudgment`), judgment],
            [
              iri(assertion),
              iri(`${CASCADE}assertedUnderRuleListVersion`),
              iri(this.ruleList.version),
            ],
          ],
          members,
        ),
      );
    if (files.length > 0) this.#entries.workOut(members.map(short));
    return files;
  }

  #write(
    name: string,
    path: string,
    triples: Triple[],
    members: readonly string[],
  ): Written {
    this.store.load(path, triples);
    return {
      iri: name,
      path,
      bytes: ntriples(triples),
      triples,
      touched: [...members],
    };
  }
}
