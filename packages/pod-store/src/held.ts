import type {
  HeldRevision,
  HeldState,
  Layout,
  MatcherRule,
  Statement,
  StoreRuleList,
  StoreTables,
  Triple,
} from "@cascade-runtime/runtime";
import type { PodStore } from "./index.js";
import { CurrentRevisions } from "./current.js";
import { PodMatcher } from "./matcher.js";
import { SCHEMA as TABLES, takeTables } from "./tables.js";
import { long, short } from "./terms.js";

/** Several rows of a query as cells. */
type Rows = readonly Record<string, unknown>[];

const text = (cell: unknown): string | undefined =>
  cell === null || cell === undefined ? undefined : String(cell);

/** Each value of `key` in the rows, by the row's `by`, in the order the rows came. */
function grouped(rows: Rows, by: string, key: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const row of rows) {
    const value = text(row[key]);
    if (value === undefined) continue;
    const at = String(row[by]);
    const each = found.get(at) ?? [];
    if (!each.includes(value)) each.push(value);
    found.set(at, each);
  }
  return found;
}

/**
 * What a store holds of the records an import names, each read in one query for the whole batch: the names go in as
 * one JSON array, which SQLite reads as a table and joins through the records' indexes. A batch reads only its own
 * records' rows, so its cost follows the import's size, not the pod's.
 */
export class StoreHeld implements HeldState {
  readonly #revisions: Statement;
  readonly #follows: Statement;
  readonly #documents: Statement;
  readonly #sourceVersions: Statement;
  readonly #files: Statement;
  readonly #kinds: Statement;
  readonly #current: Statement;
  readonly #shownFrom: Statement;
  readonly #named: Statement;
  readonly #syncOf: Statement;
  readonly #made: Statement;
  readonly #synced: Statement;
  readonly #informed: Statement;
  readonly #notTaken: Statement;
  readonly #namedOverUsed: Statement;
  readonly #store: PodStore;
  /** The rule list version and tables the store's lens check was last worked out under. */
  #lensBasis: string | undefined;

  constructor(store: PodStore) {
    this.#store = store;
    const { db } = store;
    this.#syncOf = db.prepare(
      `SELECT informed.earlier FROM is_a
       LEFT JOIN activity_informed_by informed ON informed.activity = is_a.subject
       WHERE is_a.subject = ? AND is_a.class = 'cascade:SyncFromAnotherWriter'`,
    );
    // The records an act made (M1): those with a first revision, one that follows none, from it, and the servers it
    // wrote any revision of, so a reconnect is taken.
    this.#made = db.prepare(
      `SELECT DISTINCT revision.record FROM revision_activity made
       JOIN revision ON revision.iri = made.revision
       WHERE made.activity IN (SELECT value FROM json_each(?)) AND revision.record IS NOT NULL
         AND (NOT EXISTS (SELECT 1 FROM revision_follows follows WHERE follows.revision = revision.iri)
              OR EXISTS (SELECT 1 FROM record WHERE record.iri = revision.record AND record.kind = 'cascade:Server'))`,
    );
    // The records a sync brought (M1): those all of whose first revisions the acts it names made.
    this.#synced = db.prepare(
      `WITH acts (act) AS (SELECT value FROM json_each(?))
       SELECT DISTINCT revision.record FROM revision_activity made
       JOIN revision ON revision.iri = made.revision
       WHERE made.activity IN (SELECT act FROM acts) AND revision.record IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM revision_follows follows WHERE follows.revision = revision.iri)
         AND NOT EXISTS (
           SELECT 1 FROM revision first JOIN revision_activity by ON by.revision = first.iri
           WHERE first.record = revision.record
             AND NOT EXISTS (SELECT 1 FROM revision_follows f WHERE f.revision = first.iri)
             AND by.activity NOT IN (SELECT act FROM acts))`,
    );
    this.#informed = db.prepare(
      `SELECT 1 FROM activity_informed_by informed
       JOIN is_a ON is_a.subject = informed.activity AND is_a.class = 'cascade:MatcherRun'
       WHERE informed.earlier = ? LIMIT 1`,
    );
    // An arrival brought the revisions it generated, and a sync those of the acts it names.
    this.#notTaken = db.prepare(
      `SELECT DISTINCT arrival.iri, arrival.started_at_instant FROM activity arrival
       JOIN is_a kind ON kind.subject = arrival.iri AND kind.class IN
         ('cascade:DocumentImport', 'cascade:HandEntrySession', 'cascade:ConnectToServer', 'cascade:SyncFromAnotherWriter')
       JOIN (SELECT iri AS arrival, iri AS act FROM activity
             UNION SELECT activity, earlier FROM activity_informed_by) brought ON brought.arrival = arrival.iri
       JOIN revision_activity made ON made.activity = brought.act
       JOIN revision ON revision.iri = made.revision
       WHERE arrival.started_at IS NOT NULL
         AND (EXISTS (SELECT 1 FROM other WHERE other.subject = revision.record AND other.predicate = 'cascade:subject')
              OR EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = revision.record AND is_a.class = 'cascade:Server'))
         AND NOT EXISTS (SELECT 1 FROM activity_informed_by run
                         JOIN is_a ran ON ran.subject = run.activity AND ran.class = 'cascade:MatcherRun'
                         WHERE run.earlier = arrival.iri)
       ORDER BY arrival.started_at_instant, arrival.iri`,
    );
    const asked = "SELECT value AS iri FROM json_each(?)";
    this.#revisions = db.prepare(
      `SELECT revision.iri AS revision, revision.record, revision.version, revision.source_changed AS changed,
              revision.observed_as_of AS observed
       FROM (${asked}) asked JOIN revision ON revision.record = asked.iri`,
    );
    this.#follows = db.prepare(
      `SELECT follows.revision, follows.earlier FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri JOIN revision_follows follows ON follows.revision = revision.iri`,
    );
    this.#documents = db.prepare(
      `SELECT document.revision, document.document FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri JOIN revision_document document ON document.revision = revision.iri`,
    );
    // By the revision's name: by the property alone, SQLite reads every source version the pod holds.
    this.#sourceVersions = db.prepare(
      `SELECT other.subject AS revision, other.object AS version FROM (${asked}) asked
       JOIN revision ON revision.record = asked.iri
       JOIN other INDEXED BY other_subject ON other.subject = revision.iri AND other.predicate = 'pav:version'`,
    );
    this.#files = db.prepare(
      `SELECT asked.iri AS record, file.path FROM (${asked}) asked JOIN revision ON revision.record = asked.iri
         JOIN file ON file.id = revision.file
       UNION SELECT asked.iri, file.path FROM (${asked}) asked JOIN is_a ON is_a.subject = asked.iri
         JOIN file ON file.id = is_a.file`,
    );
    this.#kinds = db.prepare(
      `SELECT asked.iri AS record, is_a.class FROM (${asked}) asked JOIN is_a ON is_a.subject = asked.iri`,
    );
    this.#current = db.prepare(
      `SELECT current.record, current.version FROM (${asked}) asked JOIN current ON current.record = asked.iri`,
    );
    // A record's current revision's documents; a revision's own.
    this.#shownFrom = db.prepare(
      `SELECT current.record AS member, document.document FROM (${asked}) asked
         JOIN current ON current.record = asked.iri
         LEFT JOIN revision_document document ON document.revision = current.revision
       UNION ALL
       SELECT revision.iri, document.document FROM (${asked}) asked
         JOIN revision ON revision.iri = asked.iri
         LEFT JOIN revision_document document ON document.revision = revision.iri`,
    );
    db.exec(TABLES);
    // A matcher Same an assertion no act invalidated keeps, and a version of a series it used that is not the one named.
    this.#namedOverUsed = db.prepare(
      `SELECT DISTINCT named.version FROM judgment same
       JOIN judgment_derived_from used ON used.judgment = same.iri
       JOIN version ON version.iri = used.source
       JOIN pod_named_version named ON named.series = version.record AND named.version <> version.iri
       WHERE same.attributed_to = 'cascade:CascadeMatcher' AND same.verdict = 'cascade:Same'
         AND EXISTS (SELECT 1 FROM matcher_assertion asserted WHERE asserted.judgment = same.iri
                     AND NOT EXISTS (SELECT 1 FROM activity_invalidated taken WHERE taken.thing = asserted.iri))
       ORDER BY named.version`,
    );
    // Of a reference series, which a record is not.
    this.#named = db.prepare(
      `SELECT named.series, named.version FROM pod_named_version named
       JOIN is_a ON is_a.subject = named.series AND is_a.class = 'cascade:ReferenceSeries'`,
    );
  }

  shownFrom(
    members: readonly string[],
  ): ReadonlyMap<string, ReadonlySet<string>> {
    const found = new Map<string, Set<string>>();
    const asked = JSON.stringify(members.map(short));
    for (const row of this.#shownFrom.all(asked, asked)) {
      const member = long(String(row["member"]));
      const documents = found.get(member) ?? new Set<string>();
      const document = text(row["document"]);
      if (document !== undefined) documents.add(long(document));
      found.set(member, documents);
    }
    return found;
  }

  namedVersions(): ReadonlyMap<string, readonly string[]> {
    const found = new Map<string, string[]>();
    for (const row of this.#named.all()) {
      const series = long(String(row["series"]));
      found.set(
        series,
        [...(found.get(series) ?? []), long(String(row["version"]))].sort(),
      );
    }
    return found;
  }

  revisionsOf(
    records: readonly string[],
  ): ReturnType<HeldState["revisionsOf"]> {
    const names = JSON.stringify(records.map(short));
    const follows = grouped(this.#follows.all(names), "revision", "earlier");
    const documents = grouped(
      this.#documents.all(names),
      "revision",
      "document",
    );
    const sourceVersions = grouped(
      this.#sourceVersions.all(names),
      "revision",
      "version",
    );
    const revisions = this.#revisions.all(names).map((row): HeldRevision => {
      const revision = String(row["revision"]);
      const changed = text(row["changed"]);
      const observed = text(row["observed"]);
      const sourceVersion = sourceVersions.get(revision)?.[0];
      return {
        revision: long(revision),
        record: long(String(row["record"])),
        version: long(String(row["version"])),
        previous: (follows.get(revision) ?? []).map(long),
        documents: (documents.get(revision) ?? []).map(long),
        ...(sourceVersion === undefined ? {} : { sourceVersion }),
        ...(changed === undefined ? {} : { changed }),
        ...(observed === undefined ? {} : { observed }),
      };
    });
    const relong = (found: Map<string, string[]>, values = false) =>
      new Map(
        [...found].map(([record, each]) => [
          long(record),
          values ? each.map(long) : each,
        ]),
      );
    return {
      revisions,
      files: relong(grouped(this.#files.all(names, names), "record", "path")),
      kinds: relong(grouped(this.#kinds.all(names), "record", "class"), true),
    };
  }

  async match(
    activity: string,
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables?: StoreTables,
  ): ReturnType<NonNullable<HeldState["match"]>> {
    const act = short(activity);
    const informed = this.#informed.get(act) !== undefined;
    const synced = this.#syncOf.all(act);
    const acts =
      synced.length === 0
        ? [act]
        : synced.flatMap((row) =>
            row["earlier"] == null ? [] : [String(row["earlier"])],
          );
    const records = (synced.length === 0 ? this.#made : this.#synced)
      .all(JSON.stringify(acts))
      .map((row) => long(String(row["record"])));
    const rules = records.length === 0 ? undefined : await ruleList();
    if (rules === undefined) return { files: [], informed };
    const matcher = new PodMatcher(
      this.#store,
      layout,
      rules,
      tables === undefined ? undefined : { index: tables.index },
    );
    if (tables !== undefined) await this.#takeTables(tables, rules, matcher);
    const written = await matcher.run(records);
    return {
      files: written.map(({ path, triples }) => ({ path, triples })),
      informed,
    };
  }

  async recheck(
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables: StoreTables,
  ): ReturnType<NonNullable<HeldState["recheck"]>> {
    const rules = await ruleList();
    if (rules === undefined) return { files: [] };
    await takeTables(this.#store, tables);
    const written = await new PodMatcher(this.#store, layout, rules, {
      index: tables.index,
    }).recheck();
    this.#lensBasis = basis(rules, tables);
    return { files: written.map(({ path, triples }) => ({ path, triples })) };
  }

  /**
   * The tables taken in, and the everyday lens's M7 check worked out again when the rule list version or the tables
   * differ from those it was last worked out under, as for a store just filled from the pod's files.
   */
  async #takeTables(
    tables: StoreTables,
    rules: StoreRuleList,
    matcher: PodMatcher,
  ): Promise<void> {
    await takeTables(this.#store, tables);
    const now = basis(rules, tables);
    if (now === this.#lensBasis) return;
    await matcher.recheck(false);
    this.#lensBasis = now;
  }

  async open(
    described: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
    named: readonly MatcherRule[],
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables: StoreTables,
  ): ReturnType<NonNullable<HeldState["open"]>> {
    const rules = await ruleList();
    if (rules === undefined) return { files: [] };
    await takeTables(this.#store, tables);
    const written = await new PodMatcher(this.#store, layout, rules, {
      index: tables.index,
    }).open(
      described.map(({ path, triples }) => ({ path, triples: [...triples] })),
      named,
      () => takeTables(this.#store, tables),
    );
    this.#lensBasis = basis(rules, tables);
    return { files: written.map(({ path, triples }) => ({ path, triples })) };
  }

  /**
   * The arrivals no matcher run is informed by, oldest first: each import, session of hand entry, connect to a server or
   * sync that brought a revision of a record the matcher takes, one of the subject's or a server's (M1).
   */
  notTaken(): readonly string[] {
    return this.#notTaken.all().map((row) => long(String(row["iri"])));
  }

  /**
   * `currentOf` with the files given taken in first, those the store does not hold yet: what the store holds is left as
   * it was.
   */
  currentWith(
    records: readonly string[],
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
  ): ReadonlyMap<string, string> {
    const { db } = this.#store;
    const held = db.prepare("SELECT 1 FROM file WHERE path = ?");
    let found: ReadonlyMap<string, string> = new Map();
    try {
      db.transaction(() => {
        for (const { path, triples } of files)
          if (held.get(path) === undefined) this.#store.load(path, triples);
        new CurrentRevisions(db).workOut(records.map(short));
        found = this.currentOf(records);
        throw LEFT_AS_IT_WAS;
      });
    } catch (error) {
      if (error !== LEFT_AS_IT_WAS) throw error;
    }
    return found;
  }

  namedOverUsed(): readonly string[] {
    return this.#namedOverUsed.all().map((row) => long(String(row["version"])));
  }

  currentOf(records: readonly string[]): ReadonlyMap<string, string> {
    return new Map(
      this.#current
        .all(JSON.stringify(records.map(short)))
        .map((row) => [
          long(String(row["record"])),
          long(String(row["version"])),
        ]),
    );
  }
}

/** Thrown to undo what `currentWith` took in. */
const LEFT_AS_IT_WAS = new Error("left as it was");

/** What the lens check depends on besides the pod: the rule list version and the tables' index. */
function basis(rules: StoreRuleList, tables: StoreTables): string {
  return `${rules.version} ${tables.index.length} ${tables.index
    .map(([s, p, o]) => `${s.value} ${p.value} ${o.value}`)
    .sort()
    .join(" ; ")}`;
}
