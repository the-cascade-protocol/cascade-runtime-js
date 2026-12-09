import type { Database } from "@cascade-runtime/runtime";
import { long } from "./terms.js";

/**
 * A record's current revision, worked out by the ladder of the vocabulary's runtime/currency.feature, rule C2, over the
 * record's revisions:
 *
 * 1. a revision a person's Erroneous names is out;
 * 2. so is one a person's Before places before another revision of the record still in, unless that one is placed
 *    before it in turn, directly or through the record's other revisions (C3, C4);
 * 3. of the rest, those at the latest source change time stay, with every one that carries none;
 * 4. of two from live pulls of one source, the one whose act's snapshot descends from the other's wins;
 * 5. then the greatest observation time, a revision whose act a person's ClockDiscounted names standing beside it (C7);
 * 6. then the least IRI.
 *
 * A person's judgment counts while no act invalidates it and no judgment that stands replaces it.
 */

interface Revision {
  readonly iri: string;
  readonly version: string | null;
  readonly changed: string | null;
  readonly observed: string | null;
}

/** The first instant an instant column can hold: a revision that carries no time ranks at it. */
const NONE = "";

export class CurrentRevisions {
  readonly #put;
  readonly #revisions;
  readonly #erroneous;
  readonly #befores;
  readonly #discounted;
  readonly #documents;
  readonly #transmitters;
  readonly #acts;
  readonly #descends;
  readonly #keep;
  readonly #drop;

  constructor(readonly db: Database) {
    // The records a pass works out, in a table of their own, so that each step reads all of them in one query.
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS current_at (record TEXT PRIMARY KEY) WITHOUT ROWID",
    );
    this.#put = db.prepare(
      "INSERT OR IGNORE INTO temp.current_at (record) VALUES (?)",
    );
    this.#revisions = db.prepare(
      `SELECT revision.record, revision.iri, revision.version, revision.source_changed_instant AS changed,
              revision.observed_as_of_instant AS observed
       FROM temp.current_at at CROSS JOIN revision ON revision.record = at.record`,
    );
    // Each read goes from the records of the pass to their revisions and the judgments naming those, by their indexes, so
    // that one record costs one record's reads however many judgments the pod holds (CROSS JOIN keeps that order).
    this.#erroneous = db.prepare(
      `SELECT DISTINCT revision.record, member.member AS revision
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN judgment_member member ON member.member = revision.iri
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'`,
    );
    this.#befores = db.prepare(
      `SELECT DISTINCT earlier.record, judgment.earlier_member AS earlier, member.member AS later
       FROM temp.current_at at
       CROSS JOIN revision earlier ON earlier.record = at.record
       CROSS JOIN persons_judgment judgment ON judgment.earlier_member = earlier.iri AND judgment.verdict = 'cascade:Before'
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri AND member.member <> judgment.earlier_member
       CROSS JOIN revision later ON later.iri = member.member AND later.record = earlier.record`,
    );
    this.#discounted = db.prepare(
      `SELECT DISTINCT revision.record, made.revision
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_activity made ON made.revision = revision.iri
       CROSS JOIN judgment_member member ON member.member = made.activity
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:ClockDiscounted'`,
    );
    this.#documents = db.prepare(
      `SELECT read.document,
              EXISTS (SELECT 1 FROM document_retrieved_on WHERE document = read.document)
              AND NOT EXISTS (SELECT 1 FROM document WHERE iri = read.document AND answered_as_of IS NOT NULL) AS live
       FROM revision_document read WHERE read.revision = ?`,
    );
    this.#transmitters = db.prepare(
      `SELECT DISTINCT association.agent
       FROM document_activity made
       JOIN activity_association qualified ON qualified.activity = made.activity
       JOIN association ON association.iri = qualified.association
       JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:TransmitterRole'
       WHERE made.document = ? AND association.agent IS NOT NULL`,
    );
    this.#acts = db.prepare(
      "SELECT activity FROM revision_activity WHERE revision = ?",
    );
    this.#descends = db.prepare(
      `WITH RECURSIVE parent (snapshot, parent) AS (
         SELECT iri, first_parent FROM snapshot WHERE first_parent IS NOT NULL
         UNION ALL SELECT snapshot, parent FROM snapshot_merged_parent),
       above (snapshot) AS (
         SELECT parent.parent FROM snapshot JOIN parent ON parent.snapshot = snapshot.iri WHERE snapshot.activity = ?
         UNION SELECT parent.parent FROM above JOIN parent ON parent.snapshot = above.snapshot)
       SELECT EXISTS (SELECT 1 FROM above JOIN snapshot ON snapshot.iri = above.snapshot AND snapshot.activity = ?) AS found`,
    );
    this.#keep = db.prepare(
      "INSERT OR REPLACE INTO current (record, revision, version) VALUES (?, ?, ?)",
    );
    this.#drop = db.prepare("DELETE FROM current WHERE record = ?");
  }

  /** Works out again the current revision of each record named, and keeps it. */
  workOut(records: Iterable<string>): void {
    this.db.transaction(() => {
      const named = new Set(records);
      const picked = this.#pickAll(named);
      for (const record of named) {
        const pick = picked.get(record);
        if (pick?.version == null) this.#drop.run(record);
        else this.#keep.run(record, pick.iri, pick.version);
      }
    });
  }

  /** Works out again the current revision of every record. */
  workOutAll(): void {
    this.db.exec("DELETE FROM current");
    this.workOut(
      this.db
        .prepare(
          "SELECT DISTINCT record FROM revision WHERE record IS NOT NULL",
        )
        .all()
        .map((row) => String(row["record"])),
    );
  }

  /** The ladder's pick of the record's revisions, or undefined when none is left. */
  pick(record: string): Revision | undefined {
    return this.#pickAll(new Set([record])).get(record);
  }

  /** The ladder's pick for each record named, read in one query a step for all of them. */
  #pickAll(records: ReadonlySet<string>): Map<string, Revision> {
    const { db } = this;
    db.exec("DELETE FROM temp.current_at");
    for (const record of records) this.#put.run(record);
    const revisions = group(
      this.#revisions.all() as unknown as (Revision & { record: string })[],
    );
    const erroneous = new Set(
      this.#erroneous.all().map((row) => String(row["revision"])),
    );
    const befores = group(
      this.#befores.all() as unknown as {
        record: string;
        earlier: string;
        later: string;
      }[],
    );
    const discounted = new Set(
      this.#discounted.all().map((row) => String(row["revision"])),
    );
    db.exec("DELETE FROM temp.current_at");
    const picked = new Map<string, Revision>();
    for (const [record, all] of revisions) {
      const first = this.#ladder(
        all,
        erroneous,
        befores.get(record) ?? [],
        discounted,
      );
      if (first !== undefined) picked.set(record, first);
    }
    return picked;
  }

  /** The ladder over one record's revisions. */
  #ladder(
    all: readonly Revision[],
    erroneous: ReadonlySet<string>,
    befores: readonly { earlier: string; later: string }[],
    discounted: ReadonlySet<string>,
  ): Revision | undefined {
    const placedBefore = (from: string, to: string): boolean => {
      const seen = new Set<string>();
      const next = [from];
      for (let at = next.pop(); at !== undefined; at = next.pop())
        for (const { earlier, later } of befores)
          if (earlier === at && !seen.has(later)) {
            if (later === to) return true;
            seen.add(later);
            next.push(later);
          }
      return false;
    };
    const kept = all.filter(
      ({ iri }) =>
        !erroneous.has(iri) &&
        !befores.some(
          ({ earlier, later }) =>
            earlier === iri &&
            !erroneous.has(later) &&
            !placedBefore(later, iri),
        ),
    );
    const latest = kept.reduce(
      (most, { changed }) =>
        (changed ?? NONE) > most ? (changed ?? NONE) : most,
      NONE,
    );
    const candidates = kept.filter(
      ({ changed }) => changed === null || changed === latest,
    );
    // A revision carrying no observation time is kept, ranked below every one that carries one.
    const ordered = this.#notLaterInAncestry(candidates);
    const seen = ({ iri, observed }: Revision): string =>
      discounted.has(iri) ? NONE : (observed ?? NONE);
    const latestSeen = ordered.reduce(
      (most, each) => (seen(each) > most ? seen(each) : most),
      NONE,
    );
    let first: Revision | undefined;
    for (const each of ordered)
      if (
        (seen(each) === latestSeen || discounted.has(each.iri)) &&
        (first === undefined || long(each.iri) < long(first.iri))
      )
        first = each;
    return first;
  }

  /** The candidates no other candidate is later than in ancestry. */
  #notLaterInAncestry(candidates: readonly Revision[]): Revision[] {
    if (candidates.length < 2) return [...candidates];
    const pulls = new Map(
      candidates.map(({ iri }) => [
        iri,
        {
          acts: this.#strings(this.#acts, iri, "activity"),
          documents: (
            this.#documents.all(iri) as { document: string; live: number }[]
          )
            .filter(({ live }) => live)
            .map(({ document }) =>
              this.#strings(this.#transmitters, document, "agent"),
            ),
        },
      ]),
    );
    const oneSource = (a: Set<string>, b: Set<string>): boolean =>
      a.size === 0 && b.size === 0 ? true : [...a].some((each) => b.has(each));
    const later = (than: Revision, it: Revision): boolean => {
      const earlier = pulls.get(than.iri);
      const latter = pulls.get(it.iri);
      if (earlier === undefined || latter === undefined) return false;
      if (
        !earlier.documents.some((one) =>
          latter.documents.some((other) => oneSource(one, other)),
        )
      )
        return false;
      for (const earlierAct of earlier.acts)
        for (const laterAct of latter.acts)
          if (
            earlierAct !== laterAct &&
            this.#descends.get(laterAct, earlierAct)?.["found"]
          )
            return true;
      return false;
    };
    return candidates.filter(
      (each) =>
        !candidates.some((other) => other !== each && later(each, other)),
    );
  }

  #strings(
    statement: ReturnType<Database["prepare"]>,
    parameter: string,
    column: string,
  ): Set<string> {
    return new Set(statement.all(parameter).map((row) => String(row[column])));
  }
}

/** Rows by their record, in the order read. */
function group<T extends { readonly record: string }>(
  rows: readonly T[],
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const list = grouped.get(row.record);
    if (list === undefined) grouped.set(row.record, [row]);
    else list.push(row);
  }
  return grouped;
}
