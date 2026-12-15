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

/** The includes asked, each once, refused when one is not known. */
export function includesAsked(include: unknown): readonly Include[] {
  if (include === undefined) return [];
  if (!Array.isArray(include))
    throw new Refusal(`include must be a list of ${INCLUDES.join(", ")}`);
  for (const one of include as unknown[])
    if (!(INCLUDES as readonly unknown[]).includes(one))
      throw new Refusal(
        `no include ${JSON.stringify(one)}: one of ${INCLUDES.join(", ")}`,
      );
  return [...new Set(include as Include[])];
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
 * The joins `entries` and `entry` take by `include`: each is one query for every entry of the page, keyed by the page's
 * entries, never one for each, and gives what the existing read of the same name gives for each entry.
 */
export class Includes {
  readonly #facts;
  readonly #lead;
  readonly #kinds;
  readonly #statements;
  readonly #labels;
  readonly #values;

  constructor(
    readonly db: Database,
    private readonly reads: Reads,
    private readonly references: ShortReferences,
  ) {
    this.#facts = new Facts(db);
    this.#values = valuesManyReader(db);
    this.#lead = db.prepare(
      `SELECT entry.iri AS entry, said.predicate, said.object, said.datatype, said.lang
       FROM json_each(?) wanted
       CROSS JOIN entry ON entry.iri = wanted.value
       CROSS JOIN current ON current.record = entry.lead
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = current.version
       ORDER BY entry.iri, said.predicate, said.object`,
    );
    this.#kinds = db.prepare(
      "SELECT iri, kind FROM json_each(?) wanted CROSS JOIN record ON record.iri = wanted.value",
    );
    this.#statements = db.prepare(
      `SELECT said.subject, said.predicate, said.object, said.datatype, said.lang
       FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value
       ORDER BY said.subject, said.predicate, said.object`,
    );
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
  of(
    entries: readonly Asked[],
    include: readonly Include[],
  ): Map<string, Included> {
    const found = new Map<string, Included>(
      entries.map(({ iri }) => [iri, {}]),
    );
    if (include.length === 0 || entries.length === 0) return found;
    const add = (iri: string, more: Included): void => {
      found.set(iri, { ...found.get(iri), ...more });
    };
    const asked = entries.map(({ iri }) => iri);
    if (include.includes("lead"))
      for (const [entry, lead] of this.#leads(entries)) add(entry, { lead });
    const members = include.includes("members")
      ? this.#members(entries, include.includes("from"))
      : undefined;
    if (members !== undefined)
      for (const [entry, shown] of members) add(entry, { members: shown });
    if (include.includes("history"))
      for (const [entry, history] of this.#facts.historyOf(asked)) {
        add(short(entry), {
          history: Object.fromEntries(
            Object.entries(history).filter(([key]) => key !== "entry"),
          ) as Omit<MedicationHistory, "entry">,
        });
      }
    if (include.includes("from") && members === undefined) {
      const from = this.#facts.recordsFrom(entries.map(({ lead }) => lead));
      for (const { iri, lead } of entries) {
        const shown = from.get(lead);
        if (shown !== undefined) add(iri, { from: shown });
      }
    }
    return found;
  }

  #leads(entries: readonly Asked[]): Map<string, LeadShown> {
    const statements = new Map<string, LeadStatementShown[]>();
    for (const row of this.#lead.all(
      JSON.stringify(entries.map(({ iri }) => iri)),
    )) {
      const literal = !isNode(row);
      const entry = String(row["entry"]);
      statements.set(entry, [
        ...(statements.get(entry) ?? []),
        {
          predicate: long(String(row["predicate"])),
          value: literal ? String(row["object"]) : long(String(row["object"])),
          literal,
        },
      ]);
    }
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
    const facts = this.#factsOf(versions);
    const from = withFrom ? this.#facts.recordsFrom(records) : undefined;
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
   * node one of those links to, under the link's name; two queries for the statements and one for the labels.
   */
  #factsOf(versions: readonly string[]): Map<string, MemberFact[]> {
    const found = new Map<string, MemberFact[]>();
    if (versions.length === 0) return found;
    const said = this.#statementsOf(versions);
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
    for (const version of versions) {
      const facts: MemberFact[] = [];
      for (const each of said.get(version) ?? []) {
        const field = long(String(each["predicate"]));
        facts.push({ field, ...valued(each) });
        if (!isNode(each) || objectOf(each) === version) continue;
        const part = field.split(/[#/]/).pop() ?? field;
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

  #statementsOf(subjects: readonly string[]): Map<string, Row[]> {
    const found = new Map<string, Row[]>();
    if (subjects.length === 0) return found;
    for (const row of this.#statements.all(JSON.stringify(subjects))) {
      const subject = String(row["subject"]);
      found.set(subject, [...(found.get(subject) ?? []), row]);
    }
    return found;
  }
}
