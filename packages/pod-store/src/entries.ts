import { createHash } from "node:crypto";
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
 * Not yet here: a record left out of every view (the vocabulary's excluded-* derivations) is still in an entry.
 */
export class Entries {
  readonly #samesOf;
  readonly #membersOf;
  readonly #differentsAmong;
  readonly #personsSamesOf;
  readonly #kindOf;
  readonly #matesOf;
  readonly #person;
  readonly #drop;
  readonly #keep;

  constructor(readonly db: Database) {
    this.#samesOf = db.prepare(
      `SELECT DISTINCT judgment.iri FROM judgment_member member
       JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       WHERE member.member = ?`,
    );
    this.#membersOf = db.prepare(
      "SELECT member FROM judgment_member WHERE judgment = ?",
    );
    this.#differentsAmong = db.prepare(
      `SELECT DISTINCT judgment.iri, judgment.attributed_to AS maker, other.member AS other
       FROM judgment_member member
       JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Different'
       JOIN judgment_member other ON other.judgment = judgment.iri AND other.member <> member.member
       WHERE member.member = ?`,
    );
    this.#personsSamesOf = db.prepare(
      `SELECT DISTINCT judgment.iri FROM judgment_member member
       JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       WHERE member.member = ? AND EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
         AND EXISTS (SELECT 1 FROM judgment_member both WHERE both.judgment = judgment.iri AND both.member = ?)`,
    );
    this.#kindOf = db.prepare(
      `SELECT record.kind FROM record JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
       WHERE record.iri = ?
         AND (EXISTS (SELECT 1 FROM revision WHERE revision.record = record.iri)
              OR EXISTS (SELECT 1 FROM version WHERE version.record = record.iri))`,
    );
    this.#matesOf = db.prepare(
      `SELECT mate.record FROM entry_member member JOIN entry_member mate ON mate.entry = member.entry
       WHERE member.record = ?`,
    );
    this.#person = db.prepare(
      "SELECT 1 FROM is_a WHERE subject = ? AND class = 'prov:Person'",
    );
    this.#drop = db.prepare("DELETE FROM entry_member WHERE record = ?");
    this.#keep = db.prepare(
      "INSERT INTO entry_member (record, entry) VALUES (?, ?)",
    );
  }

  /** Works out again the entries of the records named and of every record a Same joins to them, or joined before. */
  workOut(records: Iterable<string>): void {
    this.db.transaction(() => {
      const group = this.#reached(records);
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
      for (const same of group.sames) {
        const members = this.#strings(this.#membersOf, [same], "member");
        const apart = members.flatMap((member) =>
          this.#differentFrom(member)
            .filter((other) => members.includes(other))
            .map((other) => [member, other] as const),
        );
        if (apart.length === 0) {
          for (const member of members.slice(1))
            join(members[0] ?? member, member);
          continue;
        }
        const differ = new Set(apart.map(([a, b]) => `${a} ${b}`));
        for (const a of members)
          for (const b of members)
            if (a < b && !differ.has(`${a} ${b}`) && !differ.has(`${b} ${a}`))
              join(a, b);
      }
      const least = new Map<string, string>();
      const kinds = new Map<string, string>();
      for (const record of group.records) {
        const kind = this.#kindOf.get(record)?.["kind"];
        if (typeof kind !== "string") continue;
        kinds.set(record, kind);
        const key = `${find(record)} ${kind}`;
        const now = least.get(key);
        if (now === undefined || long(record) < long(now))
          least.set(key, record);
      }
      for (const record of group.records) this.#drop.run(record);
      for (const [record, kind] of kinds)
        this.#keep.run(
          record,
          named(least.get(`${find(record)} ${kind}`) ?? record),
        );
    });
  }

  /** Works out every entry again. */
  workOutAll(): void {
    this.db.exec("DELETE FROM entry_member");
    this.workOut(
      this.db
        .prepare("SELECT iri FROM record")
        .all()
        .map((row) => String(row["iri"])),
    );
  }

  /** The members currently different from `member`. */
  #differentFrom(member: string): string[] {
    const rows = this.#differentsAmong.all(member) as {
      maker: string | null;
      other: string;
    }[];
    return rows
      .filter(
        ({ maker, other }) =>
          this.#isPerson(maker) ||
          this.#personsSamesOf.all(member, other).length === 0,
      )
      .map(({ other }) => other);
  }

  #isPerson(agent: string | null): boolean {
    return agent !== null && this.#person.get(agent) !== undefined;
  }

  /**
   * The records the named ones reach through counting Sames, and those that shared an entry with any of them, until
   * nothing more is reached; and the Sames that join them.
   */
  #reached(records: Iterable<string>): {
    records: Set<string>;
    sames: Set<string>;
  } {
    const reached = new Set<string>();
    const sames = new Set<string>();
    const next = [...records];
    for (let at = next.pop(); at !== undefined; at = next.pop()) {
      if (reached.has(at)) continue;
      reached.add(at);
      for (const mate of this.#strings(this.#matesOf, [at], "record"))
        if (!reached.has(mate)) next.push(mate);
      for (const same of this.#strings(this.#samesOf, [at], "iri")) {
        if (sames.has(same)) continue;
        sames.add(same);
        for (const member of this.#strings(this.#membersOf, [same], "member"))
          if (!reached.has(member)) next.push(member);
      }
    }
    return { records: reached, sames };
  }

  #strings(
    statement: ReturnType<Database["prepare"]>,
    parameters: readonly string[],
    column: string,
  ): string[] {
    return statement.all(...parameters).map((row) => String(row[column]));
  }
}

/** An entry's name: from the least of its members, so that the same records always make the same entry. */
export function named(least: string): string {
  return `urn:cascade:entry:${createHash("sha256").update(long(least)).digest("hex")}`;
}
