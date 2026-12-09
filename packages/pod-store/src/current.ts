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
    this.#revisions = db.prepare(
      `SELECT iri, version, source_changed_instant AS changed, observed_as_of_instant AS observed
       FROM revision WHERE record = ?`,
    );
    this.#erroneous = db.prepare(
      `SELECT DISTINCT member.member AS revision
       FROM revision JOIN judgment_member member ON member.member = revision.iri
       JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'
       WHERE revision.record = ?`,
    );
    this.#befores = db.prepare(
      `SELECT DISTINCT judgment.earlier_member AS earlier, member.member AS later
       FROM revision earlier
       JOIN persons_judgment judgment ON judgment.earlier_member = earlier.iri AND judgment.verdict = 'cascade:Before'
       JOIN judgment_member member ON member.judgment = judgment.iri AND member.member <> judgment.earlier_member
       JOIN revision later ON later.iri = member.member AND later.record = earlier.record
       WHERE earlier.record = ?`,
    );
    this.#discounted = db.prepare(
      `SELECT DISTINCT made.revision
       FROM revision JOIN revision_activity made ON made.revision = revision.iri
       JOIN judgment_member member ON member.member = made.activity
       JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:ClockDiscounted'
       WHERE revision.record = ?`,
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
      for (const record of records) {
        const picked = this.pick(record);
        if (picked?.version == null) this.#drop.run(record);
        else this.#keep.run(record, picked.iri, picked.version);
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
    const all = this.#revisions.all(record) as unknown as Revision[];
    if (all.length === 0) return undefined;
    const erroneous = this.#strings(this.#erroneous, record, "revision");
    const befores = this.#befores.all(record) as unknown as {
      earlier: string;
      later: string;
    }[];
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
    const discounted = this.#strings(this.#discounted, record, "revision");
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
