import type { Database } from "@cascade-runtime/runtime";
import { searchKey, valuesReader } from "./entry-rows.js";
import { KINDS, type MemberRead, Reads } from "./reads.js";
import { fromCursor, oneOf, type Page, pageLimit, toCursor } from "./paging.js";
import { long } from "./terms.js";
import { Refusal } from "@cascade-runtime/runtime/refusal";

/** `GET /entries`: which entries, in what order, and which page. */
interface EntriesAsked {
  /** A kind's word, as `kinds()` gives them: `allergy`, `lab-result`. Every clinical kind when not given. */
  readonly kind?: string;
  /** Only entries with this status; `all` or not given for every entry. */
  readonly status?: string;
  /** Only entries whose name contains this, any case. */
  readonly q?: string;
  readonly sort?: "name" | "date";
  readonly order?: "asc" | "desc";
  /** At most this many, 50 when not given, never more than 500. */
  readonly limit?: number;
  /** The `next` of the page before. */
  readonly cursor?: string;
}

/** One entry as a list shows it. */
export interface EntryListed {
  readonly id: string;
  readonly kind: string;
  readonly name: string | null;
  readonly status: string | null;
  readonly criticality: string | null;
  readonly date: string | null;
  /** How many records, one per source's copy, the entry joins. */
  readonly sources: number;
  /**
   * The codes its members' current versions state by their kind's code property (`CODES`), the lead's first, each once.
   * A variant's ClinVar VariationID and HGVS expression are given as the IRIs a table finds them by.
   */
  readonly codes: readonly string[];
}

/** A page of entries. */
type EntriesPage = Page<EntryListed>;

/** A member of an entry with what its current version says a list shows. */
interface MemberShown extends MemberRead {
  readonly lead: boolean;
  readonly name: string | null;
  readonly status: string | null;
}

/**
 * One value an entry shows: a statement of one member's current version, with the record and version that state it
 * and whether that record is the entry's lead (C6), whose values come first. A value on a node the version links to (a
 * dosage, a reference bound, a padded time) carries `part`, the local name of the link that reaches it.
 */
export interface EntryFact {
  readonly entry: string;
  /** The property, its full IRI. */
  readonly field: string;
  readonly value: string;
  readonly record: string;
  readonly version: string;
  readonly lead: boolean;
  readonly part?: string;
  /** The value's `rdfs:label`, as the pod states it, when the value is a thing the pod labels. */
  readonly valueLabel?: string;
}

/** `GET /entries/{id}`: the entry as a list shows it, and each member, its lead's first. */
export interface EntryShown extends EntryListed {
  /** The member the status comes from (C6), or null when no member states one. */
  readonly statusFrom: string | null;
  /** A condition's abatement date, from the member its status comes from. */
  readonly abatement: string | null;
  readonly members: readonly MemberShown[];
  /** Every value the entry shows, its lead's first (`EntryFact`). */
  readonly fields: readonly EntryFact[];
}

/** The property each kind states its codes by. */
const CODES: Readonly<Record<string, readonly string[]>> = {
  "cascade:AllergyOrIntolerance": ["cascade:allergenCode"],
  "cascade:ProblemOrDiagnosis": ["cascade:conditionCode"],
  "cascade:PrescribedOrReportedMedication": ["cascade:rxNormCode"],
  "cascade:MedicationDispense": ["cascade:rxNormCode"],
  "cascade:LaboratoryTestResult": ["cascade:testCode"],
  "cascade:Observation": ["cascade:testCode"],
  "cascade:Vaccination": ["cascade:vaccineCode"],
  "cascade:MedicalProcedure": ["cascade:procedureCode"],
  "cascade:DiagnosticReport": ["cascade:reportCode"],
  "cascade:ClinicalNoteOrDocument": ["cascade:noteOrDocumentTypeCode"],
  "cascade:GeneticVariantFinding": [
    "cascade:clinvarVariationId",
    "cascade:hgvsCodingDnaExpression",
  ],
};

/** The IRI a table finds a variant's literal code by (R13). */
const LITERAL_CODES: Readonly<Record<string, string>> = {
  "cascade:clinvarVariationId": "https://identifiers.org/clinvar:",
  "cascade:hgvsCodingDnaExpression":
    "https://ns.cascadeprotocol.org/codes/hgvs/",
};

/** The calls that read entries, over a store whose entries are worked out. */
export class EntryCalls {
  readonly #classOf: ReadonlyMap<string, string>;
  readonly #wordOf: ReadonlyMap<string, string>;
  readonly #reads: Reads;
  readonly #row;
  readonly #values;
  readonly #kindOf;

  constructor(readonly db: Database) {
    const clinical = new Set(
      db
        .prepare("SELECT class FROM record_kind WHERE clinical = 1")
        .all()
        .map((row) => String(row["class"])),
    );
    const kinds = Object.entries(KINDS).filter(([kind]) => clinical.has(kind));
    this.#wordOf = new Map(kinds);
    this.#classOf = new Map(kinds.map(([kind, each]) => [each, kind]));
    this.#reads = new Reads(db);
    this.#row = db.prepare("SELECT * FROM entry WHERE iri = ?");
    this.#kindOf = db.prepare("SELECT kind FROM record WHERE iri = ?");
    this.#values = valuesReader(db);
    this.#statements = db.prepare(
      "SELECT predicate, object, datatype, lang FROM other WHERE subject = ? ORDER BY predicate, object",
    );
    this.#ids = db.prepare("SELECT iri FROM entry ORDER BY iri");
    // A label is in the table of what it names (an activity, an agent) or else in `other`.
    this.#label = db.prepare(
      `SELECT COALESCE((SELECT label FROM activity WHERE iri = ?), (SELECT label FROM agent WHERE iri = ?),
         (SELECT object FROM other WHERE subject = ? AND predicate = 'rdfs:label' ORDER BY object LIMIT 1)) AS label`,
    );
  }

  readonly #statements;
  readonly #ids;
  readonly #label;

  /** A statement's object, with its `rdfs:label` when it is a thing the pod labels. */
  #valueOf(said: Record<string, unknown>): {
    value: string;
    valueLabel?: string;
  } {
    const value = objectOf(said);
    if (!isNode(said)) return { value };
    const thing = String(said["object"]);
    const label = this.#label.get(thing, thing, thing)?.["label"];
    return label === null || label === undefined
      ? { value }
      : { value, valueLabel: String(label) };
  }

  /**
   * Every value an entry shows (`EntryFact`): each statement of each member's current version, the lead's first, and
   * each statement of a node one of those statements links to, under the link's name. Empty for an entry the pod does
   * not hold.
   */
  facts(entry: string): EntryFact[] {
    const row = this.#row.get(entry);
    if (row === undefined) return [];
    const lead = String(row["lead"]);
    const facts: EntryFact[] = [];
    const members = this.#reads
      .membersOf(entry)
      .sort(
        (a, b) =>
          Number(b.record === lead) - Number(a.record === lead) ||
          a.record.localeCompare(b.record),
      );
    for (const { record, version } of members) {
      if (version === null) continue;
      const of = { entry, record, version, lead: record === lead };
      for (const said of this.#statements.all(version)) {
        const field = long(String(said["predicate"]));
        const value = objectOf(said);
        facts.push({ ...of, field, ...this.#valueOf(said) });
        if (value === version || !isNode(said)) continue;
        const part = field.split(/[#/]/).pop() ?? field;
        for (const under of this.#statements.all(String(said["object"])))
          facts.push({
            ...of,
            field: long(String(under["predicate"])),
            ...this.#valueOf(under),
            part,
          });
      }
    }
    return facts;
  }

  /**
   * What the pod says of whom it is about: each statement of the current version of every profile counted as a
   * subject's (M2, M2a), as `EntryFact`s whose `entry` is that subject. Empty when the pod names no subject.
   */
  personFacts(): EntryFact[] {
    return this.#reads.subjects().flatMap((subject) =>
      subject.profiles
        .filter(({ counted }) => counted)
        .flatMap(({ id }) => {
          const current = this.#reads.record(id)?.current;
          if (current == null) return [];
          return this.#statements
            .all(current.version)
            .map((said): EntryFact => ({
              entry: subject.id,
              field: long(String(said["predicate"])),
              ...this.#valueOf(said),
              record: id,
              version: current.version,
              lead: false,
            }));
        }),
    );
  }

  /** `facts` of every entry the pod holds. */
  allFacts(): EntryFact[] {
    return this.#ids.all().flatMap((row) => this.facts(String(row["iri"])));
  }

  /** The kinds' words, as `kind` takes them. */
  kinds(): string[] {
    return [...this.#classOf.keys()].sort();
  }

  /** `GET /entries`. */
  entries(asked: EntriesAsked = {}): EntriesPage {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (asked.kind !== undefined) {
      const kind = this.#classOf.get(asked.kind);
      if (kind === undefined)
        throw new Refusal(
          `no kind ${asked.kind}: one of ${this.kinds().join(", ")}`,
        );
      where.push("kind = ?");
      values.push(kind);
    }
    if (asked.status !== undefined && asked.status !== "all") {
      where.push("lower(status) = lower(?)");
      values.push(asked.status);
    }
    if (asked.q !== undefined && asked.q !== "") {
      where.push("instr(name_key, ?) > 0");
      values.push(searchKey(asked.q));
    }
    const sort = oneOf("sort", asked.sort, ["name", "date"]) ?? "name";
    const descending = oneOf("order", asked.order, ["asc", "desc"]) === "desc";
    const query = {
      kind: asked.kind,
      status: asked.status,
      q: asked.q,
      sort,
      order: descending ? "desc" : "asc",
    };
    const key = `COALESCE(${sort === "date" ? "date_key" : "name"}, '')`;
    if (asked.cursor !== undefined) {
      const [at, iri] = fromCursor(asked.cursor, query).map(String) as [
        string,
        string,
      ];
      where.push(`(${key}, iri) ${descending ? "<" : ">"} (?, ?)`);
      values.push(at, iri);
    }
    const limit = pageLimit(asked.limit);
    const direction = descending ? "DESC" : "ASC";
    const rows = this.db
      .prepare(
        `SELECT *, ${key} AS sort_key FROM entry
         ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
         ORDER BY ${key} ${direction}, iri ${direction} LIMIT ?`,
      )
      .all(...values, limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const codes = this.#codesOf(page);
    return {
      items: page.map((row) => this.#listed(row, codes)),
      ...(rows.length > limit && last !== undefined
        ? {
            next: toCursor(query, [
              String(last["sort_key"]),
              String(last["iri"]),
            ]),
          }
        : {}),
    };
  }

  /** `GET /entries/{id}`: undefined for an entry the pod does not hold. */
  entry(id: string): EntryShown | undefined {
    const row = this.#row.get(id);
    if (row === undefined) return undefined;
    const lead = String(row["lead"]);
    const members = this.#reads
      .membersOf(id)
      .map((member): MemberShown => {
        const kind = this.#kindOf.get(member.record)?.["kind"];
        const said =
          member.version === null || typeof kind !== "string"
            ? undefined
            : this.#values(kind, member.version);
        return {
          ...member,
          lead: member.record === lead,
          name: said?.name ?? null,
          status: said?.status ?? null,
        };
      })
      .sort((a, b) => Number(b.lead) - Number(a.lead));
    const text = (value: unknown): string | null =>
      value === null || value === undefined ? null : String(value);
    const from = text(row["status_from"]);
    return {
      ...this.#listed(row, this.#codesOf([row])),
      statusFrom: from === null ? null : long(from),
      abatement: text(row["abatement"]),
      members,
      fields: this.facts(id),
    };
  }

  /**
   * The codes of each entry named, in one query: of each member's current version, the lead's first, each kind's code
   * properties in `CODES`'s order, a variant's literal codes as the IRI a table finds them by (R13).
   */
  #codesOf(rows: readonly Record<string, unknown>[]): Map<string, string[]> {
    const found = new Map<string, string[]>();
    const asked = rows.filter(
      (row) => (CODES[String(row["kind"])] ?? []).length > 0,
    );
    if (asked.length === 0) return found;
    const properties = [
      ...new Set(asked.flatMap((row) => CODES[String(row["kind"])] ?? [])),
    ];
    const said = this.db
      .prepare(
        `SELECT entry.iri AS entry, entry.kind, other.predicate, other.object
         FROM entry
         JOIN entry_member member ON member.entry = entry.iri
         JOIN current ON current.record = member.record
         JOIN other ON other.subject = current.version
         WHERE entry.iri IN (${asked.map(() => "?").join(", ")})
           AND other.predicate IN (${properties.map(() => "?").join(", ")})
         ORDER BY entry.iri, member.record = entry.lead DESC, member.record, other.predicate, other.object`,
      )
      .all(...asked.map((row) => String(row["iri"])), ...properties);
    const byEntry = new Map<string, Record<string, unknown>[]>();
    for (const row of said) {
      const entry = String(row["entry"]);
      const kind = String(row["kind"]);
      if (!(CODES[kind] ?? []).includes(String(row["predicate"]))) continue;
      byEntry.set(entry, [...(byEntry.get(entry) ?? []), row]);
    }
    for (const [entry, rows] of byEntry) {
      const order = CODES[String(rows[0]?.["kind"])] ?? [];
      const sorted = [...rows].sort(
        (a, b) =>
          order.indexOf(String(a["predicate"])) -
          order.indexOf(String(b["predicate"])),
      );
      found.set(entry, [
        ...new Set(
          sorted.map((row) => {
            const literal = LITERAL_CODES[String(row["predicate"])];
            const object = String(row["object"]);
            return literal === undefined
              ? long(object)
              : `${literal}${encodeURIComponent(object)}`;
          }),
        ),
      ]);
    }
    return found;
  }

  #listed(
    row: Record<string, unknown>,
    codes: ReadonlyMap<string, string[]>,
  ): EntryListed {
    const text = (value: unknown): string | null =>
      value === null || value === undefined ? null : String(value);
    return {
      id: String(row["iri"]),
      kind: this.#wordOf.get(String(row["kind"])) ?? String(row["kind"]),
      name: text(row["name"]),
      status: text(row["status"]),
      criticality: text(row["criticality"]),
      date: text(row["date"]),
      sources: Number(row["sources"]),
      codes: codes.get(String(row["iri"])) ?? [],
    };
  }
}

/** Whether a statement's object is an IRI or a blank node, which has neither datatype nor language. */
const isNode = (said: Record<string, unknown>): boolean =>
  String(said["datatype"] ?? "") === "" && String(said["lang"] ?? "") === "";

/** A statement's object: an IRI written out in full, a literal as it is. */
const objectOf = (said: Record<string, unknown>): string =>
  isNode(said) ? long(String(said["object"])) : String(said["object"]);
