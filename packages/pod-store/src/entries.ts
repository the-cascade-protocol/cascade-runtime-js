import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Database } from "@cascade-runtime/runtime";
import { long } from "./terms.js";

/**
 * Entries, as the vocabulary's queries/derivations/same-pairs.rq, different-pairs.rq and entries.rq derive them, worked
 * out only for the groups a write touched.
 *
 * Two records are currently different when a counting Different names both, unless no person made it and a person's
 * counting Same names both. A counting Same joins its members, but not a pair of them that is currently different,
 * which may still be joined through another member. Records of one clinical kind that are joined, directly or through
 * each other, make one entry, named from the least of them. The groups come from joining each Same's members by
 * union-find, never by listing every pair a group holds.
 *
 * A record the `left_out` view lists (the vocabulary's excluded-* derivations) is in no entry.
 */
/** Up to how many records reached `Entries` looks up in the `left_out` view one by one. */
const FEW = 1000;

/** The judgments a lens counts and the table its entries are kept in: everyday, or export (`export.ts`). */
export interface Lens {
  readonly judgments: "counting_judgment" | "export_judgment";
  readonly members: "entry_member" | "export_member";
}

export const EVERYDAY: Lens = {
  judgments: "counting_judgment",
  members: "entry_member",
};

export class Entries {
  readonly #person;
  readonly #personsSame;
  readonly #put;
  readonly #mates;
  readonly #sames;
  readonly #differents;
  readonly #kinds;
  readonly #kindsOfFew;
  readonly #was;
  readonly #dropOne;
  readonly #keep;

  constructor(
    readonly db: Database,
    readonly lens: Lens = EVERYDAY,
  ) {
    const { judgments, members } = lens;
    // The records a step reads about, put in a table of their own so that each step is one query for all of them. Each
    // query goes from that table out by the indexes (CROSS JOIN keeps the order), so one record costs one record's reads.
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS entries_at (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#put = db.prepare(
      "INSERT OR IGNORE INTO temp.entries_at (record) VALUES (?)",
    );
    this.#mates = db.prepare(
      `SELECT DISTINCT mate.record FROM temp.entries_at at
       CROSS JOIN ${members} member ON member.record = at.record
       CROSS JOIN ${members} mate ON mate.entry = member.entry`,
    );
    this.#sames = db.prepare(
      `SELECT DISTINCT judgment.iri AS same, other.member FROM temp.entries_at at
       CROSS JOIN judgment_member member ON member.member = at.record
       CROSS JOIN ${judgments} judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri`,
    );
    this.#differents = db.prepare(
      `SELECT DISTINCT member.member, other.member AS other, judgment.attributed_to AS maker
       FROM temp.entries_at at
       CROSS JOIN judgment_member member ON member.member = at.record
       CROSS JOIN ${judgments} judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Different'
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri AND other.member <> member.member`,
    );
    // The clinical records reached, but those left out. For many records SQLite works the view out once; for a few,
    // the filter is uncorrelated so that it looks up only those records in the view.
    const kinds = (leftOut: string): string =>
      `SELECT record.iri, record.kind FROM temp.entries_at at
       CROSS JOIN record ON record.iri = at.record
       CROSS JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
       WHERE (EXISTS (SELECT 1 FROM revision WHERE revision.record = record.iri)
          OR EXISTS (SELECT 1 FROM version WHERE version.record = record.iri))
         AND ${leftOut}`;
    this.#kinds = db.prepare(
      kinds(
        "NOT EXISTS (SELECT 1 FROM left_out WHERE left_out.record = record.iri)",
      ),
    );
    this.#kindsOfFew = db.prepare(
      kinds(
        "record.iri NOT IN (SELECT record FROM left_out WHERE record IN (SELECT record FROM temp.entries_at))",
      ),
    );
    this.#person = db.prepare(
      "SELECT 1 FROM is_a WHERE subject = ? AND class = 'prov:Person'",
    );
    this.#personsSame = db.prepare(
      `SELECT 1 FROM judgment_member member
       JOIN ${judgments} judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       WHERE member.member = ? AND EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
         AND EXISTS (SELECT 1 FROM judgment_member both WHERE both.judgment = judgment.iri AND both.member = ?)
       LIMIT 1`,
    );
    this.#was = db.prepare(
      `SELECT member.record, member.entry FROM temp.entries_at at
       CROSS JOIN ${members} member ON member.record = at.record`,
    );
    this.#dropOne = db.prepare(`DELETE FROM ${members} WHERE record = ?`);
    this.#keep = db.prepare(
      `INSERT INTO ${members} (record, entry) VALUES (?, ?)`,
    );
  }

  /** Works out again the entries of the records named and of every record a Same joins to them, or joined before. */
  workOut(records: Iterable<string>): void {
    this.db.transaction(() => {
      const { reached, sames } = this.#reached(records);
      const parent = new Map<string, string>();
      const find = (at: string): string => {
        let root = at;
        while (parent.has(root) && parent.get(root) !== root)
          root = parent.get(root) ?? root;
        for (let step = at; step !== root;) {
          const up = parent.get(step) ?? root;
          parent.set(step, root);
          step = up;
        }
        return root;
      };
      const join = (a: string, b: string): void => {
        const [ra, rb] = [find(a), find(b)];
        if (ra !== rb) parent.set(ra, rb);
      };
      this.#fill(reached);
      const apart = this.#apart();
      for (const members of sames.values()) {
        const split = members.some((member) =>
          members.some((other) => apart.has(`${member} ${other}`)),
        );
        if (!split) {
          for (const member of members.slice(1))
            join(members[0] ?? member, member);
          continue;
        }
        for (const a of members)
          for (const b of members)
            if (a < b && !apart.has(`${a} ${b}`) && !apart.has(`${b} ${a}`))
              join(a, b);
      }
      const kinds = new Map(
        (reached.size > FEW ? this.#kinds : this.#kindsOfFew)
          .all()
          .map((row) => [String(row["iri"]), String(row["kind"])] as const),
      );
      const least = new Map<string, string>();
      for (const [record, kind] of kinds) {
        const key = `${find(record)} ${kind}`;
        const now = least.get(key);
        if (now === undefined || long(record) < long(now))
          least.set(key, record);
      }
      // Only the rows that change are written: a record whose entry is as it was is left alone.
      const was = new Map(
        this.#was
          .all()
          .map((row) => [String(row["record"]), String(row["entry"])] as const),
      );
      const names = new Map<string, string>();
      for (const [record, kind] of kinds) {
        const lead = least.get(`${find(record)} ${kind}`) ?? record;
        let entry = names.get(lead);
        if (entry === undefined) {
          entry = named(lead);
          names.set(lead, entry);
        }
        if (was.get(record) === entry) {
          was.delete(record);
          continue;
        }
        if (was.delete(record)) this.#dropOne.run(record);
        this.#keep.run(record, entry);
      }
      for (const record of was.keys()) this.#dropOne.run(record);
    });
  }

  /** Works out every entry again. */
  workOutAll(): void {
    // The delete and the refill in one transaction: a refill that throws leaves the rows as they were.
    this.db.transaction(() => {
      this.db.exec(`DELETE FROM ${this.lens.members}`);
      this.workOut(
        this.db
          .prepare("SELECT iri FROM record")
          .all()
          .map((row) => String(row["iri"])),
      );
    });
  }

  /** Puts the records named, and only those, in the table each step reads. */
  #fill(records: Iterable<string>): void {
    this.db.exec("DELETE FROM temp.entries_at");
    for (const record of records) this.#put.run(record);
  }

  /**
   * The pairs of the records in the step's table that are currently different, as `a b` both ways round: a counting
   * Different names both, unless no person made it and a person's counting Same names both.
   */
  #apart(): Set<string> {
    const apart = new Set<string>();
    for (const row of this.#differents.all()) {
      const [member, other] = [String(row["member"]), String(row["other"])];
      const maker = row["maker"];
      const person =
        typeof maker === "string" && this.#person.get(maker) !== undefined;
      if (!person && this.#personsSame.get(member, other) !== undefined)
        continue;
      apart.add(`${member} ${other}`);
      apart.add(`${other} ${member}`);
    }
    return apart;
  }

  /**
   * The records the named ones reach through counting Sames, and those that shared an entry with any of them, until
   * nothing more is reached; and the members of each Same that joins them. Read in waves: each wave is one query for
   * every record it newly reached, so the cost follows the records reached, not one query each.
   */
  #reached(records: Iterable<string>): {
    reached: Set<string>;
    sames: Map<string, string[]>;
  } {
    const reached = new Set<string>();
    const sames = new Map<string, string[]>();
    let wave = [...new Set(records)];
    while (wave.length > 0) {
      for (const record of wave) reached.add(record);
      this.#fill(wave);
      const next = new Set<string>();
      for (const row of this.#mates.all()) {
        const mate = String(row["record"]);
        if (!reached.has(mate)) next.add(mate);
      }
      for (const row of this.#sames.all()) {
        const [same, member] = [String(row["same"]), String(row["member"])];
        const members = sames.get(same) ?? [];
        if (!members.includes(member)) members.push(member);
        sames.set(same, members);
        if (!reached.has(member)) next.add(member);
      }
      wave = [...next];
    }
    return { reached, sames };
  }
}

/** An entry's name: from the least of its members, so that the same records always make the same entry. */
export function named(least: string): string {
  return `urn:cascade:entry:${bytesToHex(sha256(utf8ToBytes(long(least))))}`;
}
