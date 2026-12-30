import {
  type Database,
  type DatabaseRow,
  literal,
  OBSERVED_AS_OF_BASES,
  type ObservedAsOfBasis,
  rankedCreation,
} from "@cascade-runtime/runtime";
import { instantKey } from "./instant.js";
import { long, short } from "./terms.js";

/**
 * A record's current revision, worked out by the ladder of the vocabulary's runtime/currency.feature, rule C2, over the
 * sightings of its states: each time a source gave one, a revision's own arrival and each arrival that repeated a state
 * and wrote no revision (`cascade:repeatsState`, `cascade:retrievedAgainOn`), with the time it is taken to have been
 * given at (C1).
 *
 * 1. the sightings of a revision a person's Erroneous names are out;
 * 2. so are those of one a person's Before places before another revision of the record still in, unless that one is
 *    placed before it in turn, directly or through the record's other revisions (C3, C4);
 * 3. of the rest, those at the latest source change time stay, with every one that carries none;
 * 4. one that rests on the day a file was brought in is out where any other is left;
 * 5. of two live pulls of one source that give no date, the one whose act's snapshot descends from the other's wins;
 * 6. then the revision last seen, one whose every time a person's ClockDiscounted discounts standing beside it (C7);
 * 7. then the least IRI.
 *
 * A person's judgment counts while no act invalidates it and no judgment that stands replaces it.
 */

interface Revision {
  readonly record: string;
  readonly iri: string;
  readonly version: string | null;
  readonly changed: string | null;
  readonly observed: string | null;
  readonly instant: string | null;
  readonly basis: string | null;
}

/** One time a source gave a revision's state. */
interface Sighting {
  readonly revision: Revision;
  readonly documents: readonly string[];
  readonly act: string | undefined;
  readonly changed: string | null;
  readonly observed: string | null;
  /** The time as an instant: `NONE` for a revision that states none. */
  readonly instant: string;
  readonly basis: string | null;
  /** Whether it rests on when a live pull retrieved it. */
  readonly pulled: boolean;
}

/** What the ladder ranks a revision by, of the sightings its steps leave. */
export interface Ranked {
  /** When a source was last seen to give its state (`cascade:lastObservedAsOf`), as written. */
  readonly observed: string | null;
  /** That time as an instant: null when every time is discounted, `NONE` when none was stated. */
  readonly instant: string | null;
  /** What that time was read from, a concept of `cascade:ObservedAsOfBases`. */
  readonly basis: string | null;
  /** The latest source change time given at it, as an instant. */
  readonly changed: string | null;
}

/** A revision the ladder's steps leave a sighting of. */
export interface Candidate extends Ranked {
  readonly iri: string;
  readonly version: string | null;
}

/** Whether what a revision is ranked by is the day a file was brought in, no date of a source's or a pull's. */
export function isDayBroughtIn(basis: string | null): boolean {
  return basis === BASIS.received || basis === BASIS["import-started"];
}

/** The bases, as the store keeps them. */
const BASIS = Object.fromEntries(
  Object.entries(OBSERVED_AS_OF_BASES).map(([word, concept]) => [
    word,
    short(concept),
  ]),
) as Record<ObservedAsOfBasis, string>;

/** The bases a pull that answers with a document's bytes again adds a time to: those no date of its source's gave. */
const SEEN_AGAIN: readonly (string | null)[] = [
  BASIS.retrieved,
  BASIS.received,
  BASIS["import-started"],
];

/** The bases that are the writer's own clock, whatever the document. */
const WRITERS_CLOCK: readonly (string | null)[] = [
  BASIS["import-started"],
  BASIS["entry-session-started"],
  BASIS["connect-started"],
];

const DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";

/** Why the ladder picked a record's current revision, where the review lists it (C4, C5, C7). */
interface PickReview {
  readonly record: string;
  /** Each person's Before that the record's other Befores order the other way, so it removes nothing (C4). */
  readonly cycles: readonly string[];
  /**
   * How a pick among candidates at other versions was decided, when the source's change time and ancestry did not
   * decide it: by the observation time, or by the least IRI (C5, C7).
   */
  readonly how?: "observed-later" | "no-basis";
  /** The revision shown first, then each candidate at another version, by IRI. */
  readonly revisions: readonly string[];
}

interface Before {
  readonly judgment: string;
  readonly earlier: string;
  readonly later: string;
}

/** The first instant an instant column can hold: a revision that carries no time ranks at it. */
const NONE = "";

/** When, by its table's columns, a document was made, answered, gathered, retrieved and received. */
interface DocumentTimes {
  readonly times: readonly (readonly [
    ObservedAsOfBasis,
    text: string,
    instant: string,
  ])[];
  readonly live: boolean;
}

/** An import that used a document. */
interface Import {
  readonly act: string;
  readonly started: string | null;
  readonly startedInstant: string | null;
  readonly again: string | null;
  readonly againInstant: string | null;
}

export class CurrentRevisions {
  readonly #put;
  readonly #revisions;
  readonly #erroneous;
  readonly #befores;
  readonly #acts;
  readonly #documents;
  readonly #repeats;
  readonly #times;
  readonly #created;
  readonly #imports;
  readonly #discounted;
  readonly #sources;
  readonly #followed;
  readonly #was;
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
              revision.observed_as_of AS observed, revision.observed_as_of_instant AS instant,
              revision.observed_as_of_basis AS basis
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
      `SELECT DISTINCT earlier.record, judgment.iri AS judgment, judgment.earlier_member AS earlier, member.member AS later
       FROM temp.current_at at
       CROSS JOIN revision earlier ON earlier.record = at.record
       CROSS JOIN persons_judgment judgment ON judgment.earlier_member = earlier.iri AND judgment.verdict = 'cascade:Before'
       CROSS JOIN judgment_member member ON member.judgment = judgment.iri AND member.member <> judgment.earlier_member
       CROSS JOIN revision later ON later.iri = member.member AND later.record = earlier.record`,
    );
    this.#acts = db.prepare(
      `SELECT made.revision, made.activity AS value FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_activity made ON made.revision = revision.iri`,
    );
    this.#documents = db.prepare(
      `SELECT read.revision, read.document AS value FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN revision_document read ON read.revision = revision.iri`,
    );
    // Each document that repeats a revision's state: one that names the revision, or a state of its own at its version.
    this.#repeats = db.prepare(
      `SELECT revision.iri AS revision, said.subject AS document, revision.source_changed AS stated,
              revision.source_changed_instant AS changed
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'cascade:repeatsState' AND said.object = revision.iri
       UNION
       SELECT revision.iri, said.subject, state.source_changed, state.source_changed_instant
       FROM temp.current_at at
       CROSS JOIN revision ON revision.record = at.record
       CROSS JOIN repeated_state state ON state.version = revision.version
       CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'cascade:repeatsState' AND said.object = state.iri`,
    );
    this.#times = db.prepare(
      `SELECT document.iri, document.retrieved_by, document.answered_as_of, document.answered_as_of_instant,
              document.gathered_on, document.gathered_on_instant, document.received_on, document.received_on_instant,
              (SELECT retrieved_on FROM document_retrieved_on WHERE document = document.iri
               ORDER BY retrieved_on_instant IS NULL, retrieved_on_instant, retrieved_on LIMIT 1) AS retrieved_on,
              (SELECT min(retrieved_on_instant) FROM document_retrieved_on WHERE document = document.iri) AS retrieved_on_instant
       FROM json_each(?) wanted CROSS JOIN document ON document.iri = wanted.value`,
    );
    this.#created = db.prepare(
      `SELECT said.subject AS iri, said.object, said.datatype FROM json_each(?) wanted
       CROSS JOIN other said INDEXED BY other_subject ON said.subject = wanted.value AND said.predicate = 'dct:created'
       ORDER BY said.object DESC`,
    );
    this.#imports = db.prepare(
      `SELECT used.used AS document, used.activity AS act, act.started_at AS started,
              act.started_at_instant AS startedInstant, act.retrieved_again_on AS again,
              act.retrieved_again_on_instant AS againInstant
       FROM json_each(?) wanted
       CROSS JOIN activity_used used ON used.used = wanted.value
       CROSS JOIN activity act ON act.iri = used.activity`,
    );
    this.#discounted = db.prepare(
      `SELECT DISTINCT member.member AS act FROM json_each(?) wanted
       CROSS JOIN judgment_member member ON member.member = wanted.value
       CROSS JOIN persons_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:ClockDiscounted'`,
    );
    // What names each document's source (C2): the transmitters it came by, or where it names none, its servers.
    this.#sources = db.prepare(
      `WITH came (document, agent) AS MATERIALIZED (
         SELECT made.document, association.agent FROM json_each(?) wanted
         CROSS JOIN document_activity made ON made.document = wanted.value
         CROSS JOIN activity_association qualified ON qualified.activity = made.activity
         CROSS JOIN association ON association.iri = qualified.association AND association.agent IS NOT NULL
         CROSS JOIN association_role role ON role.association = association.iri AND role.role = 'cascade:TransmitterRole')
       SELECT document, 'by ' || agent AS source FROM came
       UNION
       SELECT url.document, 'at ' || url.base_url FROM json_each(?) wanted
       CROSS JOIN document_base_url url ON url.document = wanted.value
       WHERE url.document NOT IN (SELECT document FROM came)`,
    );
    // Of the acts named, those whose snapshot another's descends from: one walk up from all of them.
    this.#followed = db.prepare(
      `WITH RECURSIVE act (iri) AS MATERIALIZED (SELECT value FROM json_each(?)),
       above (snapshot) AS (
         SELECT snapshot.first_parent FROM act JOIN snapshot ON snapshot.activity = act.iri
         WHERE snapshot.first_parent IS NOT NULL
         UNION
         SELECT merged.parent FROM act JOIN snapshot ON snapshot.activity = act.iri
         JOIN snapshot_merged_parent merged ON merged.snapshot = snapshot.iri
         UNION
         SELECT snapshot.first_parent FROM above JOIN snapshot ON snapshot.iri = above.snapshot
         WHERE snapshot.first_parent IS NOT NULL
         UNION
         SELECT merged.parent FROM above JOIN snapshot_merged_parent merged ON merged.snapshot = above.snapshot)
       SELECT DISTINCT snapshot.activity AS act FROM above JOIN snapshot ON snapshot.iri = above.snapshot
       WHERE snapshot.activity IN (SELECT iri FROM act)`,
    );
    this.#was = db.prepare("SELECT revision FROM current WHERE record = ?");
    this.#keep = db.prepare(
      `INSERT OR REPLACE INTO current (record, revision, version, observed, observed_instant, observed_basis, changed_instant)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#drop = db.prepare("DELETE FROM current WHERE record = ?");
  }

  /** Works out again the current revision of each record named, and keeps it: gives the records whose revision is another. */
  workOut(records: Iterable<string>): Set<string> {
    return this.db.transaction(() => {
      const named = new Set(records);
      const moved = new Set<string>();
      const picked = this.#pickAll(named);
      for (const record of named) {
        const pick = picked.get(record);
        const now = pick?.version == null ? undefined : pick.iri;
        if (this.#was.get(record)?.["revision"] !== now) moved.add(record);
        if (pick?.version == null) this.#drop.run(record);
        else
          this.#keep.run(
            record,
            pick.iri,
            pick.version,
            pick.observed,
            pick.instant,
            pick.basis,
            pick.changed,
          );
      }
      return moved;
    });
  }

  /** Works out again the current revision of every record. */
  workOutAll(): void {
    // The delete and the refill in one transaction: a refill that throws leaves the rows as they were.
    this.db.transaction(() => {
      this.db.exec("DELETE FROM current");
      this.workOut(
        this.db
          .prepare(
            "SELECT DISTINCT record FROM revision WHERE record IS NOT NULL",
          )
          .all()
          .map((row) => String(row["record"])),
      );
    });
  }

  /** The ladder's pick of the record's revisions, or undefined when none is left. */
  pick(record: string): Candidate | undefined {
    return this.#pickAll(new Set([record])).get(record);
  }

  /** The revisions of the record in the running for current, each with what it is ranked by. */
  candidates(record: string): readonly Candidate[] {
    return this.#ladderAll(new Set([record])).get(record)?.candidates ?? [];
  }

  /** Why the ladder picked each record named, for the ones the review lists. */
  reviewed(records: Iterable<string>): PickReview[] {
    const listed: PickReview[] = [];
    for (const [record, { pick, cycles, how, others }] of this.#ladderAll(
      new Set(records),
    ))
      if (pick !== undefined && (cycles.length > 0 || how !== undefined))
        listed.push({
          record,
          cycles,
          ...(how === undefined ? {} : { how }),
          revisions: [
            pick.iri,
            ...others
              .map(({ iri }) => iri)
              .sort((a, b) => (long(a) < long(b) ? -1 : 1)),
          ],
        });
    return listed;
  }

  /** The ladder's pick for each record named, read in one query a step for all of them. */
  #pickAll(records: ReadonlySet<string>): Map<string, Candidate> {
    const picked = new Map<string, Candidate>();
    for (const [record, { pick }] of this.#ladderAll(records))
      if (pick !== undefined) picked.set(record, pick);
    return picked;
  }

  #ladderAll(records: ReadonlySet<string>): Map<string, Ladder> {
    const { db } = this;
    db.exec("DELETE FROM temp.current_at");
    for (const record of records) this.#put.run(record);
    const revisions = this.#revisions.all() as unknown as Revision[];
    const erroneous = new Set(
      this.#erroneous.all().map((row) => String(row["revision"])),
    );
    const befores = group(
      this.#befores.all() as unknown as (Before & { record: string })[],
      ({ record }) => record,
    );
    const acts = valuesOf(this.#acts.all());
    const documents = valuesOf(this.#documents.all());
    const repeats = this.#repeats.all();
    db.exec("DELETE FROM temp.current_at");
    const sightings = this.#sightings(revisions, acts, documents, repeats);
    const named = JSON.stringify([
      ...new Set(sightings.flatMap(({ act }) => act ?? [])),
    ]);
    const discounted = new Set(
      this.#discounted.all(named).map((row) => String(row["act"])),
    );
    const followed = this.#followedAmong();
    const laddered = new Map<string, Ladder>();
    for (const [record, all] of group(
      sightings,
      ({ revision }) => revision.record,
    ))
      laddered.set(
        record,
        this.#ladder(
          all,
          erroneous,
          befores.get(record) ?? [],
          (sighting) =>
            sighting.act !== undefined &&
            discounted.has(sighting.act) &&
            (sighting.pulled || WRITERS_CLOCK.includes(sighting.basis)),
          followed,
        ),
      );
    return laddered;
  }

  /** Every sighting of the revisions: their own arrivals, and the arrivals that repeated their states. */
  #sightings(
    revisions: readonly Revision[],
    acts: ReadonlyMap<string, readonly string[]>,
    documents: ReadonlyMap<string, readonly string[]>,
    repeats: readonly DatabaseRow[],
  ): Sighting[] {
    const again = revisions.filter(({ basis }) => SEEN_AGAIN.includes(basis));
    const asked = JSON.stringify([
      ...new Set([
        ...repeats.map((row) => String(row["document"])),
        ...again.flatMap(({ iri }) => documents.get(iri) ?? []),
      ]),
    ]);
    const none = asked === "[]";
    const times = none
      ? new Map<string, DocumentTimes>()
      : this.#timesOf(asked);
    const imports = group(
      (none ? [] : this.#imports.all(asked)) as unknown as (Import & {
        document: string;
      })[],
      ({ document }) => document,
    );
    const answeredAgain = new Set(
      [...imports.values()]
        .flat()
        .filter((each) => each.again !== null)
        .map(({ act }) => act),
    );
    const byIri = new Map(revisions.map((each) => [each.iri, each]));
    const found: Sighting[] = [];
    for (const revision of revisions) {
      const { iri, changed, observed, basis } = revision;
      const own = documents.get(iri) ?? [];
      const made = acts.get(iri) ?? [];
      const live = own.some((document) => times.get(document)?.live === true);
      for (const act of made.length === 0 ? [undefined] : made)
        found.push({
          revision,
          documents: own,
          act,
          changed,
          observed,
          instant: revision.instant ?? NONE,
          basis,
          pulled:
            basis === BASIS.retrieved &&
            (live || (act !== undefined && answeredAgain.has(act))),
        });
      if (!SEEN_AGAIN.includes(basis)) continue;
      for (const document of own)
        for (const { act, again, againInstant } of imports.get(document) ?? [])
          if (again !== null && !made.includes(act))
            found.push({
              revision,
              documents: [document],
              act,
              changed: null,
              observed: again,
              instant: againInstant ?? NONE,
              basis: BASIS.retrieved,
              pulled: true,
            });
    }
    for (const row of repeats) {
      const revision = byIri.get(String(row["revision"]));
      if (revision === undefined) continue;
      const document = String(row["document"]);
      const changed = row["changed"] === null ? null : String(row["changed"]);
      const of = times.get(document);
      for (const by of imports.get(document) ?? []) {
        const [basis, observed, instant] = seenAt(
          of,
          by,
          changed === null ? null : [String(row["stated"]), changed],
        );
        found.push({
          revision,
          documents: [document],
          act: by.act,
          changed,
          observed,
          instant,
          basis: BASIS[basis],
          pulled:
            basis === "retrieved" && (of?.live === true || by.again !== null),
        });
      }
    }
    return found;
  }

  /** What each document named, a JSON array, says of when it was made and how it was reached. */
  #timesOf(asked: string): Map<string, DocumentTimes> {
    const created = new Map<string, readonly [string, string]>();
    for (const row of this.#created.all(asked)) {
      const ranked = rankedCreation(
        literal(String(row["object"]), long(String(row["datatype"]))),
      );
      const instant =
        ranked === undefined ? null : instantKey(ranked.value, DATE_TIME);
      if (ranked !== undefined && instant !== null)
        created.set(String(row["iri"]), [ranked.value, instant]);
    }
    const found = new Map<string, DocumentTimes>(
      [...created].map(([iri, [text, instant]]) => [
        iri,
        { times: [["document-created", text, instant]], live: false },
      ]),
    );
    for (const row of this.#times.all(asked)) {
      const iri = String(row["iri"]);
      const time = (
        basis: ObservedAsOfBasis,
        column: string,
      ): DocumentTimes["times"] =>
        row[column] === null || row[`${column}_instant`] === null
          ? []
          : [[basis, String(row[column]), String(row[`${column}_instant`])]];
      found.set(iri, {
        times: [
          ...(found.get(iri)?.times ?? []),
          ...time("answered", "answered_as_of"),
          ...time("gathered", "gathered_on"),
          ...time("retrieved", "retrieved_on"),
          ...time("received", "received_on"),
        ],
        live: row["retrieved_by"] !== null,
      });
    }
    return found;
  }

  /** Of live pulls' sightings, those another of one source descends from: each set of acts walked once a pass. */
  #followedAmong(): (pulls: readonly Sighting[]) => ReadonlySet<Sighting> {
    const sources = new Map<string, readonly string[]>();
    const walked = new Map<string, ReadonlySet<string>>();
    const sourcesOf = (document: string): readonly string[] => {
      let named = sources.get(document);
      if (named === undefined) {
        const asked = JSON.stringify([document]);
        named = this.#sources
          .all(asked, asked)
          .map((row) => String(row["source"]));
        sources.set(document, named);
      }
      return named;
    };
    return (pulls) => {
      const bySource = new Map<string, Sighting[]>();
      for (const pull of pulls)
        for (const source of new Set(pull.documents.flatMap(sourcesOf)))
          bySource.set(source, [...(bySource.get(source) ?? []), pull]);
      const found = new Set<Sighting>();
      for (const of of bySource.values()) {
        const acts = [...new Set(of.flatMap(({ act }) => act ?? []))].sort();
        if (acts.length < 2) continue;
        const key = JSON.stringify(acts);
        let earlier = walked.get(key);
        if (earlier === undefined) {
          earlier = new Set(
            this.#followed.all(key).map((row) => String(row["act"])),
          );
          walked.set(key, earlier);
        }
        for (const pull of of)
          if (pull.act !== undefined && earlier.has(pull.act)) found.add(pull);
      }
      return found;
    };
  }

  /** The ladder over the sightings of one record's states. */
  #ladder(
    all: readonly Sighting[],
    erroneous: ReadonlySet<string>,
    befores: readonly Before[],
    discounted: (sighting: Sighting) => boolean,
    followed: (pulls: readonly Sighting[]) => ReadonlySet<Sighting>,
  ): Ladder {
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
      ({ revision: { iri } }) =>
        !erroneous.has(iri) &&
        !befores.some(
          ({ earlier, later }) =>
            earlier === iri &&
            !erroneous.has(later) &&
            !placedBefore(later, iri),
        ),
    );
    const latest = greatest(kept.map(({ changed }) => changed));
    const atLatest = kept.filter(
      ({ changed }) => changed === null || changed === latest,
    );
    const dated = atLatest.filter(({ basis }) => !isDayBroughtIn(basis));
    const running = dated.length > 0 ? dated : atLatest;
    const pulls = running.filter(({ pulled }) => pulled);
    const earlier = pulls.length < 2 ? undefined : followed(pulls);
    const candidates = [
      ...group(
        running.filter((each) => earlier?.has(each) !== true),
        ({ revision }) => revision.iri,
      ).values(),
    ].map((of): Candidate => {
      const [{ revision }] = of as [Sighting, ...Sighting[]];
      return {
        iri: revision.iri,
        version: revision.version,
        ...rankedBy(of, discounted),
      };
    });
    const standing = lastSeen(candidates);
    let first: Candidate | undefined;
    for (const each of standing)
      if (first === undefined || long(each.iri) < long(first.iri)) first = each;
    // C4: a Before the record's Befores order the other way is in a cycle. C5: a pick among candidates at other
    // versions is decided by the time each was last seen, or by no basis at all where one ties with the pick.
    const cycles = [
      ...new Set(
        befores
          .filter(
            ({ earlier, later }) =>
              !erroneous.has(earlier) &&
              !erroneous.has(later) &&
              placedBefore(later, earlier),
          )
          .map(({ judgment }) => judgment),
      ),
    ].sort();
    const others = candidates.filter(
      ({ version }) => first !== undefined && version !== first.version,
    );
    const how =
      others.length === 0
        ? undefined
        : first?.instant === null ||
            others.some(
              ({ instant }) => instant === null || instant === first?.instant,
            )
          ? ("no-basis" as const)
          : ("observed-later" as const);
    return {
      pick: first,
      cycles,
      others,
      candidates,
      ...(how === undefined ? {} : { how }),
    };
  }
}

/** The time an arrival that repeats a state is taken to have given it at, the first there is (C1), with its basis. */
function seenAt(
  document: DocumentTimes | undefined,
  by: Import,
  changed: readonly [text: string, instant: string] | null,
): readonly [ObservedAsOfBasis, string | null, string] {
  const stated = (basis: ObservedAsOfBasis) =>
    document?.times.find(([each]) => each === basis);
  const again: DocumentTimes["times"][number] | undefined =
    by.again === null || by.againInstant === null
      ? undefined
      : ["retrieved", by.again, by.againInstant];
  return (
    stated("document-created") ??
    (changed === null
      ? undefined
      : (["source-changed", ...changed] as const)) ??
    stated("answered") ??
    stated("gathered") ??
    again ??
    stated("retrieved") ??
    stated("received") ?? [
      "import-started",
      by.started,
      by.startedInstant ?? NONE,
    ]
  );
}

/** What a revision's sightings left rank it by: the greatest time none discounts, with its basis and change time. */
function rankedBy(
  sightings: readonly Sighting[],
  discounted: (sighting: Sighting) => boolean,
): Ranked {
  const counted = sightings.filter((each) => !discounted(each));
  const instant =
    counted.length === 0
      ? null
      : (greatest(counted.map((each) => each.instant)) ?? NONE);
  const at =
    instant === null
      ? sightings
      : counted.filter((each) => each.instant === instant);
  return {
    observed: instant === null ? null : least(at.map((each) => each.observed)),
    instant,
    basis: least(at.map(({ basis }) => basis)),
    changed: greatest(at.map(({ changed }) => changed)),
  };
}

/** Of what is ranked, those last seen, and those whose every time is discounted. */
export function lastSeen<T extends Pick<Ranked, "instant">>(
  ranked: readonly T[],
): T[] {
  const latest = greatest(ranked.map(({ instant }) => instant));
  return ranked.filter(({ instant }) => instant === null || instant === latest);
}

/** The greatest of the values that are not null, in text order; null when none is. */
export function greatest(values: readonly (string | null)[]): string | null {
  return values.reduce(
    (most, value) =>
      value !== null && (most === null || value > most) ? value : most,
    null,
  );
}

function least(values: readonly (string | null)[]): string | null {
  return values.reduce(
    (most, value) =>
      value !== null && (most === null || value < most) ? value : most,
    null,
  );
}

interface Ladder {
  readonly pick: Candidate | undefined;
  readonly cycles: readonly string[];
  readonly others: readonly Candidate[];
  readonly candidates: readonly Candidate[];
  readonly how?: "observed-later" | "no-basis";
}

/** Each revision's values of a query of `revision` and `value`. */
function valuesOf(rows: readonly DatabaseRow[]): Map<string, string[]> {
  return new Map(
    [...group(rows, (row) => String(row["revision"]))].map(([revision, of]) => [
      revision,
      of.map((row) => String(row["value"])),
    ]),
  );
}

/** What is given by its key, in the order given. */
function group<T>(
  all: readonly T[],
  key: (each: T) => string,
): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const each of all) {
    const list = grouped.get(key(each));
    if (list === undefined) grouped.set(key(each), [each]);
    else list.push(each);
  }
  return grouped;
}
