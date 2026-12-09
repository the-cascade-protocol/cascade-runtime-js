import type { Database } from "@cascade-runtime/runtime";
import { CONTENT } from "./entry-rows.js";
import { type MemberRead, Reads } from "./reads.js";

/** `GET /entries`: which entries, in what order, and which page. */
export interface EntriesAsked {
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
}

export interface EntriesPage {
  readonly entries: readonly EntryListed[];
  /** Given as `cursor` for the next page; absent on the last. */
  readonly next?: string;
}

/** A member of an entry with what its current version says a list shows. */
export interface MemberShown extends MemberRead {
  readonly lead: boolean;
  readonly name: string | null;
  readonly status: string | null;
}

/** `GET /entries/{id}`: the entry as a list shows it, and each member, its lead's first. */
export interface EntryShown extends EntryListed {
  readonly members: readonly MemberShown[];
}

const LIMIT = 50;
const MOST = 500;

/** A kind's class as a word for the API: "Lab result" is `lab-result`. */
function word(kindWord: string): string {
  return kindWord.toLowerCase().replace(/ /g, "-");
}

/** The calls that read entries, over a store whose entries are worked out. */
export class EntryCalls {
  readonly #classOf: ReadonlyMap<string, string>;
  readonly #wordOf: ReadonlyMap<string, string>;
  readonly #reads: Reads;
  readonly #row;
  readonly #values = new Map<string, ReturnType<Database["prepare"]>>();
  readonly #kindOf;

  constructor(readonly db: Database) {
    const kinds = db
      .prepare(
        "SELECT class, kind_word FROM record_kind WHERE clinical = 1 ORDER BY class",
      )
      .all()
      .map((row) => [String(row["class"]), word(String(row["kind_word"]))]);
    this.#wordOf = new Map(
      kinds.map(([kind, each]) => [kind ?? "", each ?? ""]),
    );
    this.#classOf = new Map(
      kinds.map(([kind, each]) => [each ?? "", kind ?? ""]),
    );
    this.#reads = new Reads(db);
    this.#row = db.prepare("SELECT * FROM entry WHERE iri = ?");
    this.#kindOf = db.prepare("SELECT kind FROM record WHERE iri = ?");
    for (const [kind, content] of CONTENT)
      this.#values.set(
        kind,
        db.prepare(
          `SELECT ${content.name} AS name, ${content.status ?? "NULL"} AS status FROM ${content.table} WHERE iri = ?`,
        ),
      );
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
        throw new RangeError(
          `no kind ${asked.kind}: one of ${this.kinds().join(", ")}`,
        );
      where.push("kind = ?");
      values.push(kind);
    }
    if (asked.status !== undefined && asked.status !== "all") {
      where.push("status = ?");
      values.push(asked.status);
    }
    if (asked.q !== undefined && asked.q !== "") {
      where.push("instr(lower(name), lower(?)) > 0");
      values.push(asked.q);
    }
    const sort = asked.sort === "date" ? "date" : "name";
    const descending = asked.order === "desc";
    const key = `COALESCE(${sort}, '')`;
    if (asked.cursor !== undefined) {
      const [at, iri] = JSON.parse(
        Buffer.from(asked.cursor, "base64url").toString("utf8"),
      ) as [string, string];
      where.push(`(${key}, iri) ${descending ? "<" : ">"} (?, ?)`);
      values.push(at, iri);
    }
    const limit = Math.min(Math.max(asked.limit ?? LIMIT, 1), MOST);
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
    return {
      entries: page.map((row) => this.#listed(row)),
      ...(rows.length > limit && last !== undefined
        ? {
            next: Buffer.from(
              JSON.stringify([String(last["sort_key"]), String(last["iri"])]),
            ).toString("base64url"),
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
      .entry(id)
      .map((member): MemberShown => {
        const kind = this.#kindOf.get(member.record)?.["kind"];
        const said =
          member.version === null || typeof kind !== "string"
            ? undefined
            : this.#values.get(kind)?.get(member.version);
        return {
          ...member,
          lead: member.record === lead,
          name: said?.["name"] == null ? null : String(said["name"]),
          status: said?.["status"] == null ? null : String(said["status"]),
        };
      })
      .sort((a, b) => Number(b.lead) - Number(a.lead));
    return { ...this.#listed(row), members };
  }

  #listed(row: Record<string, unknown>): EntryListed {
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
    };
  }
}
