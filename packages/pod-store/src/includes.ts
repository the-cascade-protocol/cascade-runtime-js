import type { Database } from "@cascade-runtime/runtime";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { EntryFact, Include, MemberShown } from "./calls.js";
import { valuesManyReader } from "./entry-rows.js";
import { Facts, type MedicationHistory, type RecordFrom } from "./facts.js";
import type { Reads } from "./reads.js";
import type { ShortReferences } from "./short-references.js";
import { isNode, long, objectOf, short } from "./terms.js";

/** The joins `include` names. */
export const INCLUDES = ["lead", "members", "history", "from"] as const;

/** The joins that take a `fields` list. */
const FIELDED: readonly Include[] = ["lead", "members"];

/**
 * What a short word of `entries`' `fields` reads in a member's version, each with the term of its own name: the terms of
 * a result's value, its unit and its interpretation codes, and the date of each kind that has one.
 */
const WORDS: Readonly<Record<string, readonly string[]>> = {
  value: [
    "resultQuantity",
    "resultRatioNumerator",
    "resultRatioDenominator",
    "resultValueRangeLow",
    "resultValueRangeHigh",
    "resultValueText",
  ],
  unit: ["resultQuantity", "resultUnitText"],
  flag: ["resultInterpretationCode"],
  date: [
    "onsetDate",
    "medicationUseStartDate",
    "prescriptionWrittenDate",
    "dispenseHandedOverTime",
    "dispensePreparedTime",
    "resultClinicallyRelevantTime",
    "vaccinationOccurrenceTime",
    "procedureDate",
    "reportEffectiveTime",
    "noteOrDocumentDate",
    "variantInterpretationDate",
  ],
};

/** The includes a call asks, and the fields it asks of those that take a list. */
export interface IncludesAsked {
  readonly names: readonly Include[];
  /** The statements' properties (`cascade:resultQuantity`) each include is asked for; none for one asked for whole. */
  readonly fields: ReadonlyMap<Include, readonly string[]>;
}

/** The words of `entries`' `fields` that read the entry's own row, which a join's version has no value for. */
const OWN = [
  "id",
  "ref",
  "name",
  "kind",
  "status",
  "criticality",
  "abatement",
  "sources",
  "codes",
  "takingAnswer",
  "results",
];

/** The field names of a list, each once, refused when it is no list of words that name a short field or a term. */
export function fieldNames(fields: unknown): string[] {
  if (!Array.isArray(fields) || fields.some((one) => typeof one !== "string"))
    throw new Refusal("fields must be a list of field names");
  for (const field of fields as string[])
    if (!/^[a-z][A-Za-z0-9]*$/.test(field))
      throw new Refusal(
        `${JSON.stringify(field)} is not a field name: a short word such as value, or a term's name such as onsetDate`,
      );
  return [...new Set(fields as string[])];
}

/** The properties a list of field names reads in a join's version, refused when a name is no field an include gives. */
function propertiesOf(fields: unknown): readonly string[] {
  const names = fieldNames(fields);
  for (const field of names)
    if (OWN.includes(field))
      throw new Refusal(
        `${field} is not a field an include gives: ${Object.keys(WORDS).join(", ")}, or a term's name such as onsetDate`,
      );
  return [
    ...new Set(names.flatMap((field) => [field, ...(WORDS[field] ?? [])])),
  ].map((term) => `cascade:${term}`);
}

/** The includes asked, each once, with the fields of each, refused when one is not known. */
export function includesAsked(include: unknown): IncludesAsked {
  const names: Include[] = [];
  const fields = new Map<Include, readonly string[]>();
  if (include === undefined) return { names, fields };
  if (!Array.isArray(include))
    throw new Refusal(`include must be a list of ${INCLUDES.join(", ")}`);
  for (const one of include as unknown[]) {
    const named =
      typeof one === "object" && one !== null && !Array.isArray(one);
    const name = named ? (one as { name?: unknown }).name : one;
    if (!(INCLUDES as readonly unknown[]).includes(name))
      throw new Refusal(
        `no include ${JSON.stringify(name) ?? String(name)}: one of ${INCLUDES.join(", ")}`,
      );
    const join = name as Include;
    const stated = named ? (one as { fields?: unknown }).fields : undefined;
    if (named)
      for (const key of Object.keys(one))
        if (key !== "name" && key !== "fields")
          throw new Refusal(
            `an include has a name and fields, not ${JSON.stringify(key)}`,
          );
    if (stated !== undefined && !FIELDED.includes(join))
      throw new Refusal(
        `include ${join} takes no fields: only ${FIELDED.join(" and ")} do`,
      );
    if (names.includes(join)) {
      if (stated !== undefined || fields.has(join))
        throw new Refusal(
          `include ${join} is named twice, and one of them has fields`,
        );
      continue;
    }
    names.push(join);
    if (stated !== undefined) fields.set(join, propertiesOf(stated));
  }
  return { names, fields };
}

/** A statement of the lead's current version, as `leadStatements` gives it. */
export interface LeadStatementShown {
  readonly predicate: string;
  readonly value: string;
  readonly literal: boolean;
}

/** `include: lead`: the lead record and each statement of its current version. */
export interface LeadShown {
  readonly record: string;
  readonly statements: readonly LeadStatementShown[];
}

/** A value a member's current version states, as `EntryFact` gives it, of the member it is shown under. */
export type MemberFact = Omit<
  EntryFact,
  "entry" | "record" | "version" | "lead"
>;

/** What `entry(id)` gives of a member, with its own fields and where it came from. */
export interface MemberIncluded extends MemberShown {
  readonly fields: readonly MemberFact[];
  readonly from?: RecordFrom;
}

/** What the includes add to an entry. */
export interface Included {
  readonly lead?: LeadShown;
  readonly members?: readonly MemberIncluded[];
  readonly history?: Omit<MedicationHistory, "entry">;
  readonly from?: RecordFrom;
}

interface Asked {
  readonly iri: string;
  readonly lead: string;
}

type Row = Record<string, unknown>;

/**
 * `statements` in the order of their predicate, then their object, the first of which the index already gives and the
 * second only for a predicate stated in more than one file: those runs are put in order, as a query's `ORDER BY` would.
 */
function inObjectOrder(statements: Row[]): Row[] {
  for (let from = 0; from < statements.length;) {
    let to = from + 1;
    const predicate = statements[from]?.["predicate"];
    while (
      to < statements.length &&
      statements[to]?.["predicate"] === predicate
    )
      to++;
    if (to - from > 1)
      statements.splice(
        from,
        to - from,
        ...statements
          .slice(from, to)
          .sort((a, b) =>
            byCodePoint(String(a["object"]), String(b["object"])),
          ),
      );
    from = to;
  }
  return statements;
}

/** The order SQLite sorts text in: by the bytes of its UTF-8, which is by code point. */
function byCodePoint(a: string, b: string): number {
  const [x, y] = [[...a], [...b]];
  for (let at = 0; at < Math.min(x.length, y.length); at++) {
    const [p, q] = [x[at]?.codePointAt(0) ?? 0, y[at]?.codePointAt(0) ?? 0];
    if (p !== q) return p - q;
  }
  return x.length - y.length;
}

/**
 * The joins `entries` and `entry` take by `include`: each is one query for every entry of the page, keyed by the page's
 * entries, never one for each, and gives what the existing read of the same name gives for each entry.
 */
export class Includes {
  readonly #facts;
  readonly #lead;
  readonly #leadSome;
  readonly #kinds;
  readonly #statements;
  readonly #statementsSome;
  readonly #labels;
  readonly #values;

  constructor(
    readonly db: Database,
    private readonly reads: Reads,
    private readonly references: ShortReferences,
  ) {
    this.#facts = new Facts(db);
    this.#values = valuesManyReader(db);
    const lead = (some: boolean) =>
      db.prepare(
        `SELECT entry.iri AS entry, said.predicate, said.object, said.datatype, said.lang
         FROM json_each(?) wanted
         CROSS JOIN entry ON entry.iri = wanted.value
         CROSS JOIN current ON current.record = entry.lead
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = current.version
           ${some ? "AND +said.predicate IN (SELECT value FROM json_each(?))" : ""}`,
      );
    this.#lead = lead(false);
    this.#leadSome = lead(true);
    this.#kinds = db.prepare(
      "SELECT iri, kind FROM json_each(?) wanted CROSS JOIN record ON record.iri = wanted.value",
    );
    const statements = (some: boolean) =>
      db.prepare(
        `SELECT said.subject, said.predicate, said.object, said.datatype, said.lang
         FROM json_each(?) wanted
         CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
           ${some ? "AND +said.predicate IN (SELECT value FROM json_each(?))" : ""}`,
      );
    this.#statements = statements(false);
    this.#statementsSome = statements(true);
    // A label is in the table of what it names (an activity, an agent) or else in `other`.
    this.#labels = db.prepare(
      `SELECT wanted.value AS thing,
              COALESCE((SELECT label FROM activity WHERE iri = wanted.value), (SELECT label FROM agent WHERE iri = wanted.value),
                (SELECT object FROM other INDEXED BY other_subject WHERE subject = wanted.value AND predicate = 'rdfs:label'
                 ORDER BY object LIMIT 1)) AS label
       FROM json_each(?) wanted`,
    );
  }

  /** What each of `include` adds to each of `entries`, by entry. */
  of(entries: readonly Asked[], include: IncludesAsked): Map<string, Included> {
    const found = new Map<string, Included>(
      entries.map(({ iri }) => [iri, {}]),
    );
    if (include.names.length === 0 || entries.length === 0) return found;
    const add = (iri: string, more: Included): void => {
      found.set(iri, { ...found.get(iri), ...more });
    };
    const asked = entries.map(({ iri }) => iri);
    if (include.names.includes("lead"))
      for (const [entry, lead] of this.#leads(
        entries,
        include.fields.get("lead"),
      ))
        add(entry, { lead });
    const members = include.names.includes("members")
      ? this.#members(
          entries,
          include.names.includes("from"),
          include.fields.get("members"),
        )
      : undefined;
    if (members !== undefined)
      for (const [entry, shown] of members) add(entry, { members: shown });
    if (include.names.includes("history"))
      for (const [entry, history] of this.#facts.historyOf(asked)) {
        add(short(entry), {
          history: Object.fromEntries(
            Object.entries(history).filter(([key]) => key !== "entry"),
          ) as Omit<MedicationHistory, "entry">,
        });
      }
    if (include.names.includes("from") && members === undefined) {
      const from = this.#facts.recordsFrom(entries.map(({ lead }) => lead));
      for (const { iri, lead } of entries) {
        const shown = from.get(lead);
        if (shown !== undefined) add(iri, { from: shown });
      }
    }
    return found;
  }

  #leads(
    entries: readonly Asked[],
    only: readonly string[] | undefined,
  ): Map<string, LeadShown> {
    const rows = new Map<string, Row[]>();
    const wanted = JSON.stringify(entries.map(({ iri }) => iri));
    for (const row of only === undefined
      ? this.#lead.all(wanted)
      : this.#leadSome.all(wanted, JSON.stringify(only))) {
      const entry = String(row["entry"]);
      let each = rows.get(entry);
      if (each === undefined) rows.set(entry, (each = []));
      each.push(row);
    }
    const statements = new Map<string, LeadStatementShown[]>();
    for (const [entry, each] of rows)
      statements.set(
        entry,
        inObjectOrder(each).map((row) => {
          const literal = !isNode(row);
          return {
            predicate: long(String(row["predicate"])),
            value: literal
              ? String(row["object"])
              : long(String(row["object"])),
            literal,
          };
        }),
      );
    return new Map(
      entries.map(({ iri, lead }) => [
        iri,
        { record: long(lead), statements: statements.get(iri) ?? [] },
      ]),
    );
  }

  #members(
    asked: readonly Asked[],
    withFrom: boolean,
    only: readonly string[] | undefined,
  ): Map<string, MemberIncluded[]> {
    const lead = new Map(asked.map(({ iri, lead }) => [iri, lead]));
    const members = this.reads.membersOfMany(asked.map(({ iri }) => iri));
    const all = [...members.values()].flat();
    const records = all.map(({ record }) => record);
    const versions = all.flatMap(({ version }) =>
      version === null ? [] : [version],
    );
    const kindOf = new Map(
      this.#kinds
        .all(JSON.stringify(records))
        .map((row) => [String(row["iri"]), String(row["kind"])]),
    );
    const values = this.#values(
      all.flatMap(({ record, version }) => {
        const kind = kindOf.get(record);
        return version === null || kind === undefined
          ? []
          : [{ kind, version }];
      }),
    );
    const references = this.references.ofMany([...records, ...versions]);
    const facts = this.#factsOf(versions, only);
    const from = withFrom
      ? this.#facts.recordsFrom(
          records,
          new Map(
            [...values].map(([version, said]) => [version, said?.name ?? null]),
          ),
        )
      : undefined;
    return new Map(
      [...members].map(([entry, each]) => [
        entry,
        each
          .map((member): MemberIncluded => {
            const said =
              member.version === null ? undefined : values.get(member.version);
            const ref = references.get(member.record);
            const versionRef =
              member.version === null
                ? undefined
                : references.get(member.version);
            const shown = from?.get(member.record);
            return {
              ...member,
              ...(ref === undefined ? {} : { ref }),
              ...(versionRef === undefined ? {} : { versionRef }),
              lead: member.record === lead.get(entry),
              name: said?.name ?? null,
              status: said?.status ?? null,
              fields:
                member.version === null
                  ? []
                  : (facts.get(member.version) ?? []),
              ...(shown === undefined ? {} : { from: shown }),
            };
          })
          .sort((a, b) => Number(b.lead) - Number(a.lead)),
      ]),
    );
  }

  /**
   * Every value each of `versions` states, as `facts` gives them: each statement of the version, and each statement of a
   * node one of those links to, under the link's name; two queries for the statements and one for the labels. Given
   * `only`, the statements of the version that state those properties alone, and of the nodes they link to.
   */
  #factsOf(
    versions: readonly string[],
    only: readonly string[] | undefined,
  ): Map<string, MemberFact[]> {
    const found = new Map<string, MemberFact[]>();
    if (versions.length === 0) return found;
    const said = this.#statementsOf(versions, only);
    const nodes = new Set<string>();
    for (const version of versions)
      for (const each of said.get(version) ?? [])
        if (isNode(each) && objectOf(each) !== version)
          nodes.add(String(each["object"]));
    const under = this.#statementsOf([...nodes]);
    const things = new Set<string>();
    for (const each of [...said.values(), ...under.values()].flat())
      if (isNode(each)) things.add(String(each["object"]));
    const labels = new Map<string, string>();
    if (things.size > 0)
      for (const row of this.#labels.all(JSON.stringify([...things])))
        if (row["label"] !== null && row["label"] !== undefined)
          labels.set(String(row["thing"]), String(row["label"]));
    const valued = (each: Row): { value: string; valueLabel?: string } => {
      const value = objectOf(each);
      const label = isNode(each)
        ? labels.get(String(each["object"]))
        : undefined;
      return label === undefined ? { value } : { value, valueLabel: label };
    };
    const parts = new Map<string, string>();
    for (const version of versions) {
      const facts: MemberFact[] = [];
      for (const each of said.get(version) ?? []) {
        const field = long(String(each["predicate"]));
        facts.push({ field, ...valued(each) });
        if (!isNode(each) || objectOf(each) === version) continue;
        let part = parts.get(field);
        if (part === undefined)
          parts.set(field, (part = field.split(/[#/]/).pop() ?? field));
        for (const inner of under.get(String(each["object"])) ?? [])
          facts.push({
            field: long(String(inner["predicate"])),
            ...valued(inner),
            part,
          });
      }
      found.set(version, facts);
    }
    return found;
  }

  #statementsOf(
    subjects: readonly string[],
    only?: readonly string[],
  ): Map<string, Row[]> {
    const found = new Map<string, Row[]>();
    if (subjects.length === 0) return found;
    const wanted = JSON.stringify(subjects);
    for (const row of only === undefined
      ? this.#statements.all(wanted)
      : this.#statementsSome.all(wanted, JSON.stringify(only))) {
      const subject = String(row["subject"]);
      let each = found.get(subject);
      if (each === undefined) found.set(subject, (each = []));
      each.push(row);
    }
    for (const each of found.values()) inObjectOrder(each);
    return found;
  }
}
