import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Database } from "@cascade-runtime/runtime";
import { LAB_RESULT, OBSERVATION } from "./laboratory.js";
import { negativeRecord } from "./negatives.js";
import { long } from "./terms.js";

/**
 * Entries, as the vocabulary's queries/derivations/same-pairs.rq, different-pairs.rq and entries.rq derive them, worked
 * out only for the groups a write touched.
 *
 * Two records are currently different when a counting Different names both, unless no person made it and a person's
 * counting Same names both; and so are two conditions a Same no person made names, while one says no and the other does
 * not (M26), unless a person's names both. A counting Same joins its members, but not a pair of them that is currently different,
 * which may still be joined through another member. Records of one clinical kind that are joined, directly or through
 * each other, make one entry, named from the least of them. The groups come from joining each Same's members by
 * union-find, never by listing every pair a group holds.
 *
 * A record the `left_out` view lists (the vocabulary's excluded-* derivations) is in no entry, and joins nothing: a matcher's
 * Same that names one joins none of its members, and a person's joins the members that are not left out (entry-pairs.rq),
 * so records joined only through a matcher's Same naming it are apart again. Two servers' records are not joined through
 * any Same: a Same naming a record left out does not undo them.
 *
 * Records under two servers that are currently the same are joined too, as same-records-under-same-servers.rq joins
 * them: one of each server's records whose source URL holds, after the server's base URL and a /, what the other's
 * does, and the same source record id; not a pair currently different, nor a pair whose documents name custodians that
 * are neither one nor currently the same.
 */
/** Up to how many records reached `Entries` looks up in the `left_out` view one by one. */
const FEW = 1000;

/** The judgments a lens counts and the table its entries are kept in: everyday, or export (`export.ts`). */
export interface Lens {
  readonly judgments: "counting_judgment" | "export_judgment";
  readonly members: "entry_member" | "export_member";
}

const EVERYDAY: Lens = {
  judgments: "counting_judgment",
  members: "entry_member",
};

/** What a working out changed: the records whose entry changed, and every entry one of them left or joined. */
export interface Moved {
  readonly records: Set<string>;
  readonly entries: Set<string>;
}

export class Entries {
  readonly #person;
  readonly #personsSame;
  readonly #put;
  readonly #mates;
  readonly #sames;
  readonly #differents;
  readonly #denied;
  readonly #kinds;
  readonly #kindsOfFew;
  readonly #clinical;
  readonly #was;
  readonly #dropOne;
  readonly #keep;
  readonly #sameIds;
  readonly #underServers;
  readonly #underCustodians;
  readonly #agentSames;
  readonly #underTheirServers;
  readonly #custodians;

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
      `SELECT DISTINCT judgment.iri AS same, other.member,
              EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person') AS persons
       FROM temp.entries_at at
       CROSS JOIN judgment_member member ON member.member = at.record
       CROSS JOIN ${judgments} judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri`,
    );
    this.#differents = db.prepare(
      `SELECT DISTINCT member.member, other.member AS other, judgment.attributed_to AS maker
       FROM temp.entries_at at
       CROSS JOIN judgment_member member ON member.member = at.record
       CROSS JOIN ${judgments} judgment ON judgment.iri = member.judgment
         AND judgment.verdict IN ('cascade:Different', 'cascade:Separate')
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri AND other.member <> member.member
       WHERE judgment.verdict = 'cascade:Different' OR judgment.from_member IN (member.member, other.member)`,
    );
    // From the conditions that say no, which are few, to those of a Same that do not.
    this.#denied = db.prepare(
      `SELECT DISTINCT member.member, other.member AS other
       FROM temp.entries_at at
       CROSS JOIN record ON record.iri = at.record AND record.kind = 'cascade:ProblemOrDiagnosis'
         AND ${negativeRecord("at.record")}
       CROSS JOIN judgment_member member ON member.member = at.record
       CROSS JOIN ${judgments} judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Same'
         AND NOT EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
       CROSS JOIN judgment_member other ON other.judgment = judgment.iri AND other.member <> member.member
       WHERE NOT ${negativeRecord("other.member")}`,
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
    this.#clinical = db.prepare(kinds("1"));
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
    // What a server's join reaches: the records of a source record id another reached has; a server's records; the
    // records whose documents name an organization as custodian.
    this.#sameIds = db.prepare(
      `SELECT DISTINCT other.iri AS record FROM temp.entries_at at
       CROSS JOIN record ON record.iri = at.record
       CROSS JOIN record other ON other.source_record_id = record.source_record_id
       WHERE record.source_record_id IS NOT NULL`,
    );
    this.#underServers = db.prepare(
      `SELECT DISTINCT revision.record FROM temp.entries_at at
       CROSS JOIN record_base_url server ON server.record = at.record
       CROSS JOIN document_base_url base ON base.base_url = server.base_url
       CROSS JOIN revision_document came ON came.document = base.document
       CROSS JOIN revision ON revision.iri = came.revision
       WHERE revision.record IS NOT NULL`,
    );
    this.#underCustodians = db.prepare(
      `SELECT DISTINCT revision.record FROM temp.entries_at at
       CROSS JOIN association ON association.agent = at.record
       CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:CustodianRole'
       CROSS JOIN activity_association qualified ON qualified.association = association.iri
       CROSS JOIN document_activity generated ON generated.activity = qualified.activity
       CROSS JOIN revision_document came ON came.document = generated.document
       CROSS JOIN revision ON revision.iri = came.revision
       WHERE revision.record IS NOT NULL`,
    );
    // None is asked of any record when the pod names no custodian at all.
    this.#custodians = db.prepare(
      `SELECT DISTINCT revision.record, association.agent
       FROM (SELECT 1 FROM association_role WHERE role = 'cascade:CustodianRole' LIMIT 1) named
       CROSS JOIN temp.entries_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_document came ON came.revision = revision.iri
       CROSS JOIN document_activity generated ON generated.document = came.document
       CROSS JOIN activity_association qualified ON qualified.activity = generated.activity
       CROSS JOIN association ON association.iri = qualified.association
       CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:CustodianRole'
       WHERE association.agent IS NOT NULL`,
    );
    // Every counting Same that names a server or an organization, with its members: few, so read whole.
    this.#agentSames = db.prepare(
      `SELECT DISTINCT judgment.iri AS same, other.member FROM ${judgments} judgment
       JOIN judgment_member other ON other.judgment = judgment.iri
       WHERE judgment.verdict = 'cascade:Same' AND EXISTS (
         SELECT 1 FROM judgment_member member JOIN is_a ON is_a.subject = member.member
         WHERE member.judgment = judgment.iri AND is_a.class IN ('cascade:Server', 'cascade:Organization'))`,
    );
    // Each reached record with a source record id, under each server whose base URL a document it came from has.
    this.#underTheirServers = db.prepare(
      `SELECT DISTINCT record.iri AS record, record.source_record_id AS id, record.source_url AS url,
              server.record AS server, server.base_url AS base
       FROM temp.entries_at at
       CROSS JOIN record ON record.iri = at.record
       CROSS JOIN revision ON revision.record = record.iri
       CROSS JOIN revision_document came ON came.revision = revision.iri
       CROSS JOIN document_base_url base ON base.document = came.document
       JOIN record_base_url server ON server.base_url = base.base_url
       JOIN is_a ON is_a.subject = server.record AND is_a.class = 'cascade:Server'
       WHERE record.source_record_id IS NOT NULL AND record.source_url IS NOT NULL`,
    );
  }

  /**
   * Works out again the entries of the records named and of every record a Same joins to them, or joined before. Gives
   * the records whose entry changed, and the entries they left and joined: every entry whose members changed.
   */
  workOut(records: Iterable<string>): Moved {
    return this.db.transaction(() => {
      const { reached, sames, persons } = this.#reached(records);
      const agents = this.#agents();
      this.#fill(reached);
      const apart = this.#apart();
      // A lab result and an observation are of one kind here: one source says a result is a laboratory's and another
      // sends the same result and does not say.
      const kinds = new Map(
        (reached.size > FEW ? this.#kinds : this.#kindsOfFew)
          .all()
          .map((row) => {
            const kind = String(row["kind"]);
            return [
              String(row["iri"]),
              kind === LAB_RESULT ? OBSERVATION : kind,
            ] as const;
          }),
      );
      const out = new Set(
        this.#clinical
          .all()
          .map((row) => String(row["iri"]))
          .filter((record) => !kinds.has(record)),
      );
      const { find, join } = joined(
        [...sames].flatMap(([same, members]) =>
          persons.has(same)
            ? [members.filter((member) => !out.has(member))]
            : members.every((member) => !out.has(member))
              ? [members]
              : [],
        ),
        apart,
      );
      for (const [a, b] of this.#underSameServers(agents, apart))
        if (!out.has(a) && !out.has(b)) join(a, b);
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
      const moved: Moved = { records: new Set(), entries: new Set() };
      const names = new Map<string, string>();
      for (const [record, kind] of kinds) {
        const lead = least.get(`${find(record)} ${kind}`) ?? record;
        let entry = names.get(lead);
        if (entry === undefined) {
          entry = named(lead);
          names.set(lead, entry);
        }
        const before = was.get(record);
        was.delete(record);
        if (before === entry) continue;
        if (before !== undefined) {
          this.#dropOne.run(record);
          moved.entries.add(before);
        }
        this.#keep.run(record, entry);
        moved.records.add(record);
        moved.entries.add(entry);
      }
      for (const [record, entry] of was) {
        this.#dropOne.run(record);
        moved.records.add(record);
        moved.entries.add(entry);
      }
      return moved;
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

  /** Which servers and organizations are currently the same, directly or through each other: each one's group. */
  #agents(): (agent: string) => string {
    const sames = new Map<string, string[]>();
    for (const row of this.#agentSames.all()) {
      const [same, member] = [String(row["same"]), String(row["member"])];
      sames.set(same, [...(sames.get(same) ?? []), member]);
    }
    this.#fill([...sames.values()].flat());
    return joined(sames.values(), this.#apart()).find;
  }

  /**
   * The pairs of reached records under two servers currently the same that are one record, both ways round: of one
   * source record id and one path after each server's base URL, not currently different, and with no custodians that are
   * neither one nor currently the same.
   */
  *#underSameServers(
    agents: (agent: string) => string,
    apart: ReadonlySet<string>,
  ): Generator<[string, string]> {
    const custodians = new Map<string, Set<string>>();
    for (const row of this.#custodians.all()) {
      const record = String(row["record"]);
      const of = custodians.get(record) ?? new Set<string>();
      of.add(String(row["agent"]));
      custodians.set(record, of);
    }
    const apartByCustodians = (a: string, b: string): boolean =>
      [...(custodians.get(a) ?? [])].some((one) =>
        [...(custodians.get(b) ?? [])].some(
          (other) => one !== other && agents(one) !== agents(other),
        ),
      );
    const under = new Map<string, { record: string; server: string }[]>();
    for (const row of this.#underTheirServers.all()) {
      const [url, base] = [long(String(row["url"])), String(row["base"])];
      const at = url.indexOf(`${base}/`);
      const path = at < 0 ? "" : url.slice(at + base.length + 1);
      const key = `${String(row["id"])}\n${path}`;
      under.set(key, [
        ...(under.get(key) ?? []),
        { record: String(row["record"]), server: String(row["server"]) },
      ]);
    }
    for (const records of under.values())
      for (const a of records)
        for (const b of records)
          if (
            a.server !== b.server &&
            agents(a.server) === agents(b.server) &&
            !apart.has(`${a.record} ${b.record}`) &&
            !apartByCustodians(a.record, b.record)
          )
            yield [a.record, b.record];
  }

  /** Puts the records named, and only those, in the table each step reads. */
  #fill(records: Iterable<string>): void {
    this.db.exec("DELETE FROM temp.entries_at");
    for (const record of records) this.#put.run(record);
  }

  /**
   * The pairs of the records in the step's table that are currently different, as `a b` both ways round: a counting
   * Different names both, or a Same no person made names both, conditions of which one says no and the other does not;
   * unless no person made it and a person's counting Same names both.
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
    for (const row of this.#denied.all()) {
      const [member, other] = [String(row["member"]), String(row["other"])];
      if (this.#personsSame.get(member, other) !== undefined) continue;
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
    persons: Set<string>;
  } {
    const reached = new Set<string>();
    const sames = new Map<string, string[]>();
    const persons = new Set<string>();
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
        if (Number(row["persons"]) === 1) persons.add(same);
        if (!reached.has(member)) next.add(member);
      }
      for (const query of [
        this.#sameIds,
        this.#underServers,
        this.#underCustodians,
      ])
        for (const row of query.all()) {
          const record = String(row["record"]);
          if (!reached.has(record)) next.add(record);
        }
      wave = [...next];
    }
    return { reached, sames, persons };
  }
}

/**
 * Groups by union-find: each Same's members joined, as same-pairs.rq joins them, but a pair currently different, which
 * may still be joined through another member.
 */
function joined(
  sames: Iterable<readonly string[]>,
  apart: ReadonlySet<string>,
): { find: (at: string) => string; join: (a: string, b: string) => void } {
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
  for (const members of sames) {
    const split = members.some((member) =>
      members.some((other) => apart.has(`${member} ${other}`)),
    );
    if (!split) {
      for (const member of members.slice(1)) join(members[0] ?? member, member);
      continue;
    }
    for (const a of members)
      for (const b of members)
        if (a < b && !apart.has(`${a} ${b}`) && !apart.has(`${b} ${a}`))
          join(a, b);
  }
  return { find, join };
}

/** An entry's name: from the least of its members, so that the same records always make the same entry. */
export function named(least: string): string {
  return `urn:cascade:entry:${bytesToHex(sha256(utf8ToBytes(long(least))))}`;
}
