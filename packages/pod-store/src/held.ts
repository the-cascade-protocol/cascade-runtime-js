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
import { instantKey } from "./instant.js";
import { CurrentRevisions } from "./current.js";
import { PodMatcher, takeable } from "./matcher.js";
import { lensBasisOf, SCHEMA as TABLES, takeTables } from "./tables.js";
import { heldBackProfiles } from "./profiles.js";
import { long, short } from "./terms.js";

const DATE_TIME = "http://www.w3.org/2001/XMLSchema#dateTime";

/** Several rows of a query as cells. */
type Rows = readonly Record<string, unknown>[];

/**
 * Of the groups what an act brought is kept in (`brought_group`), what makes one's records the subject's, each worked out
 * once for a query:
 *
 * - `claimed`: the patients that are the subject, or a profile a counting About claims that no counting NotAbout denies
 *   them (M2, M2a);
 * - `named`: the imports a counting ImportedFor names for the subject, each with each patient of a record it makes theirs:
 *   none, or a profile the pod holds no revision of that no counting NotAbout denies them (M2c, `imported_for`).
 *
 * Each goes from the few patients and imports to the judgments that name them (CROSS JOIN keeps the order).
 */
const DENIED = `EXISTS (
    SELECT 1 FROM judgment_member denied
    CROSS JOIN counting_judgment not_about ON not_about.iri = denied.judgment AND not_about.verdict = 'cascade:NotAbout'
    WHERE denied.member = each.patient AND not_about.about IS said.about)`;
const WHOSE = `claimed (patient) AS MATERIALIZED (
    SELECT each.patient FROM (SELECT DISTINCT patient FROM brought_group WHERE patient <> '') each
    WHERE EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = each.patient AND is_a.class = 'cascade:Subject')
      OR EXISTS (
        SELECT 1 FROM judgment_member member
        CROSS JOIN counting_judgment said ON said.iri = member.judgment AND said.verdict = 'cascade:About'
        WHERE member.member = each.patient AND NOT ${DENIED})),
  named (import, patient) AS MATERIALIZED (
    SELECT DISTINCT each.import, each.patient
    FROM (SELECT DISTINCT import FROM brought_group WHERE import <> '') act
    CROSS JOIN judgment_member member ON member.member = act.import
    CROSS JOIN counting_judgment said ON said.iri = member.judgment AND said.verdict = 'cascade:ImportedFor'
      AND said.about IS NOT NULL
    CROSS JOIN brought_group each ON each.import = act.import
    WHERE each.patient = ''
      OR (NOT EXISTS (SELECT 1 FROM revision held WHERE held.record = each.patient) AND NOT ${DENIED}))`;
/**
 * What a matcher run names of whose records it took (M1), each by the patient or import it is about, `fact`, and how:
 *
 * - `used`: each About, NotAbout and ImportedFor no act invalidated, counting or not;
 * - `influenced`: each retraction of a NotAbout. An invalidated judgment is no longer there to be used (PROV-O), and one
 *   taken back gives a record to the subject only when it was a NotAbout.
 *
 * And `taken`: each arrival with each of those a run informed by it, or by a sync informed by it, names.
 */
const TAKEN = `each_member (iri) AS MATERIALIZED (
    SELECT patient FROM brought_group WHERE patient <> '' UNION SELECT import FROM brought_group WHERE import <> ''),
  fact (about, iri, how) AS MATERIALIZED (
    SELECT each.iri, said.iri, 'used' FROM each_member each
    CROSS JOIN judgment_member member ON member.member = each.iri
    CROSS JOIN judgment said ON said.iri = member.judgment
      AND said.verdict IN ('cascade:About', 'cascade:NotAbout', 'cascade:ImportedFor')
    WHERE NOT EXISTS (SELECT 1 FROM activity_invalidated undone WHERE undone.thing = said.iri)
    UNION
    SELECT each.iri, undone.activity, 'influenced' FROM each_member each
    CROSS JOIN judgment_member member ON member.member = each.iri
    CROSS JOIN judgment said ON said.iri = member.judgment AND said.verdict = 'cascade:NotAbout'
    CROSS JOIN activity_invalidated undone ON undone.thing = said.iri),
  naming (run, fact) AS MATERIALIZED (
    SELECT used.activity, fact.iri FROM fact CROSS JOIN activity_used used ON used.used = fact.iri
    CROSS JOIN is_a ran ON ran.subject = used.activity AND ran.class = 'cascade:MatcherRun'
    WHERE fact.how = 'used'
    UNION
    SELECT said.subject, fact.iri FROM fact
    CROSS JOIN other said INDEXED BY other_value ON said.predicate = 'prov:wasInfluencedBy' AND said.object = fact.iri
    CROSS JOIN is_a ran ON ran.subject = said.subject AND ran.class = 'cascade:MatcherRun'
    WHERE fact.how = 'influenced'),
  taken (arrival, fact) AS MATERIALIZED (
    SELECT run.earlier, naming.fact FROM naming CROSS JOIN activity_informed_by run ON run.activity = naming.run
    UNION
    SELECT act.earlier, naming.fact FROM naming CROSS JOIN activity_informed_by run ON run.activity = naming.run
    CROSS JOIN is_a sync ON sync.subject = run.earlier AND sync.class = 'cascade:SyncFromAnotherWriter'
    CROSS JOIN activity_informed_by act ON act.activity = run.earlier)`;

/** Whether a group's records are the subject's. */
const THEIRS = `(of.patient IN (SELECT patient FROM claimed)
    OR (of.import, of.patient) IN (SELECT import, patient FROM named))`;

/** Whether a group's records are the subject's, and no run of the act that brought them names all there is to name of whose they are. */
const UNTAKEN = `${THEIRS} AND EXISTS (
    SELECT 1 FROM fact WHERE fact.about IN (of.patient, of.import)
      AND (of.activity, fact.iri) NOT IN (SELECT arrival, fact FROM taken))`;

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
  readonly #kinds: Statement;
  readonly #current: Statement;
  readonly #shownFrom: Statement;
  readonly #named: Statement;
  readonly #syncOf: Statement;
  readonly #made: Statement;
  readonly #changed: Statement;
  readonly #synced: Statement;
  readonly #informed: Statement;
  readonly #untaken: Statement;
  readonly #toName: Statement;
  readonly #told: Statement;
  readonly #notTaken: Statement;
  readonly #namedOverUsed: Statement;
  readonly #standing: Statement;
  readonly #patients: Statement;
  readonly #filedUnanswered: Statement;
  readonly #sources: Statement;
  readonly #retrievedAnew: Statement;
  readonly #notCurrentIn: Statement;
  readonly #seenChanged: Statement;
  readonly #store: PodStore;
  /** What `matchOwed` last found, and the files the store held then. */
  #owed:
    | {
        readonly loads: number;
        readonly undoings: number;
        readonly owed: boolean;
      }
    | undefined;
  /** The rule list version and tables the store's lens check was last worked out under. */
  #lensBasis: string | undefined;
  /** The matcher the last step ran, for the next step that runs the same rule list, layout and tables. */
  #matcher:
    | {
        readonly rules: StoreRuleList;
        readonly layout: Layout;
        readonly index: StoreTables["index"] | undefined;
        readonly matcher: PodMatcher;
        /** How often the store had undone what it wrote when the matcher was made: its temporary tables may be gone with that. */
        readonly undoings: number;
      }
    | undefined;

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
    // The records the acts brought a revision of that says something else than another of theirs (M28): another version,
    // since the one current before may be any of them, or a document of another organization, which the rules that
    // compare a source's own numbers read. A record each of whose files says the same is not compared again, nor is a medication.
    this.#changed = db.prepare(
      `SELECT DISTINCT revision.record FROM revision_activity made
       CROSS JOIN revision ON revision.iri = made.revision AND revision.record IS NOT NULL
       CROSS JOIN record ON record.iri = revision.record AND record.kind <> 'cascade:PrescribedOrReportedMedication'
       WHERE made.activity IN (SELECT value FROM json_each(?)) AND EXISTS (
         SELECT 1 FROM revision held INDEXED BY revision_record
         WHERE held.record = revision.record AND held.iri <> revision.iri
           AND (held.version IS NOT revision.version OR EXISTS (
             SELECT 1 FROM revision_document came
             CROSS JOIN document_attributed_to said ON said.document = came.document
             WHERE came.revision = revision.iri AND NOT EXISTS (
               SELECT 1 FROM revision_document before
               CROSS JOIN document_attributed_to by ON by.document = before.document
               WHERE before.revision = held.iri AND by.agent = said.agent))))`,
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
    // Of an act a run has taken, the records it brought that are the subject's, with something said of whose they are
    // that none of its runs names.
    this.#untaken = db.prepare(
      `WITH ${WHOSE}, ${TAKEN}
       SELECT DISTINCT held.record FROM brought_group of CROSS JOIN brought held ON held.grp = of.id
       WHERE of.activity = ? AND ${UNTAKEN}`,
    );
    // What a run that takes the records asked about names of whose they are.
    this.#toName = db.prepare(
      `WITH ${WHOSE}, ${TAKEN},
       asked (grp) AS MATERIALIZED (
         SELECT DISTINCT held.grp FROM json_each(?) asked CROSS JOIN brought held ON held.record = asked.value)
       SELECT DISTINCT fact.iri, fact.how FROM asked CROSS JOIN brought_group of ON of.id = asked.grp
       CROSS JOIN fact ON fact.about IN (of.patient, of.import)
       WHERE ${THEIRS} ORDER BY fact.iri`,
    );
    this.#told = db.prepare(
      `WITH ${TAKEN} SELECT fact FROM taken WHERE arrival = ?`,
    );
    // An arrival brought the revisions it generated, and a sync those of the acts it names. Asked of the acts, which are
    // few, and of what one brought only until a record the matcher takes is found: joined, SQLite starts from every
    // revision of the pod once it knows the tables' sizes.
    // An entry said on a day no one knows has no start, and waits for its run as any other.
    // Whether something was said since its runs of whose the records it brought are is asked of the groups its records are in.
    this.#notTaken = db.prepare(
      `WITH ${WHOSE}, ${TAKEN},
       late (activity) AS MATERIALIZED (
         SELECT of.activity FROM brought_group of
         WHERE ${UNTAKEN} AND EXISTS (SELECT 1 FROM brought held WHERE held.grp = of.id))
       SELECT arrival.iri, arrival.started_at_instant FROM activity arrival
       WHERE (arrival.started_at IS NOT NULL OR EXISTS (
           SELECT 1 FROM is_a typed WHERE typed.subject = arrival.iri AND typed.class = 'cascade:HandEntrySession'))
         AND EXISTS (SELECT 1 FROM is_a kind WHERE kind.subject = arrival.iri AND kind.class IN
           ('cascade:DocumentImport', 'cascade:HandEntrySession', 'cascade:ConnectToServer', 'cascade:SyncFromAnotherWriter'))
         AND (arrival.iri IN (SELECT activity FROM late) OR (arrival.iri NOT IN (
           SELECT run.earlier FROM activity_informed_by run
           CROSS JOIN is_a ran ON ran.subject = run.activity AND ran.class = 'cascade:MatcherRun')
         AND EXISTS (
           SELECT 1 FROM (SELECT arrival.iri AS act
                          UNION ALL SELECT earlier FROM activity_informed_by WHERE activity = arrival.iri) brought
           CROSS JOIN revision_activity made ON made.activity = brought.act
           CROSS JOIN revision ON revision.iri = made.revision
           WHERE ${takeable("revision.record")})))
       ORDER BY arrival.started_at_instant, arrival.iri`,
    );
    // Each goes from the records asked about to what is held of them, by its index (CROSS JOIN keeps the order): told that a
    // table holds a row or two, as a store measured while nearly empty is, SQLite reads the whole table for each record (#1565).
    const asked = "SELECT value AS iri FROM json_each(?)";
    this.#revisions = db.prepare(
      `SELECT revision.iri AS revision, revision.record, revision.version, revision.source_changed AS changed,
              revision.observed_as_of AS observed
       FROM (${asked}) asked CROSS JOIN revision ON revision.record = asked.iri AND revision.version IS NOT NULL`,
    );
    this.#follows = db.prepare(
      `SELECT follows.revision, follows.earlier FROM (${asked}) asked
       CROSS JOIN revision ON revision.record = asked.iri CROSS JOIN revision_follows follows ON follows.revision = revision.iri`,
    );
    this.#documents = db.prepare(
      `SELECT document.revision, document.document FROM (${asked}) asked
       CROSS JOIN revision ON revision.record = asked.iri CROSS JOIN revision_document document ON document.revision = revision.iri`,
    );
    // By the revision's name: by the property alone, SQLite reads every source version the pod holds.
    this.#sourceVersions = db.prepare(
      `SELECT other.subject AS revision, other.object AS version FROM (${asked}) asked
       CROSS JOIN revision ON revision.record = asked.iri
       CROSS JOIN other INDEXED BY other_subject ON other.subject = revision.iri AND other.predicate = 'pav:version'`,
    );
    this.#kinds = db.prepare(
      `SELECT asked.iri AS record, is_a.class FROM (${asked}) asked CROSS JOIN is_a ON is_a.subject = asked.iri`,
    );
    this.#current = db.prepare(
      `SELECT current.record, current.version FROM (${asked}) asked CROSS JOIN current ON current.record = asked.iri`,
    );
    // A record's current revision's documents; a revision's own.
    this.#shownFrom = db.prepare(
      `SELECT current.record AS member, document.document FROM (${asked}) asked
         CROSS JOIN current ON current.record = asked.iri
         LEFT JOIN revision_document document ON document.revision = current.revision
       UNION ALL
       SELECT revision.iri, document.document FROM (${asked}) asked
         CROSS JOIN revision ON revision.iri = asked.iri
         LEFT JOIN revision_document document ON document.revision = revision.iri`,
    );
    db.exec(TABLES);
    // A matcher Same an assertion no act invalidated keeps, and a version of a series it used that is not the one named.
    this.#namedOverUsed = db.prepare(
      `SELECT DISTINCT named.version FROM judgment same
       JOIN judgment_derived_from used ON used.judgment = same.iri
       JOIN version ON version.iri = used.source
       JOIN pod_named_version named ON named.series = version.record AND named.version <> version.iri
       JOIN is_a ON is_a.subject = named.series AND is_a.class = 'cascade:ReferenceSeries'
       WHERE same.attributed_to = 'cascade:CascadeMatcher' AND same.verdict = 'cascade:Same'
         AND EXISTS (SELECT 1 FROM matcher_assertion asserted WHERE asserted.judgment = same.iri
                     AND NOT EXISTS (SELECT 1 FROM activity_invalidated taken WHERE taken.thing = asserted.iri))
       ORDER BY named.version`,
    );
    // The matcher's judgments under the rules asked, and each assertion of one that no act invalidates.
    this.#standing = db.prepare(
      `SELECT DISTINCT assertion.iri AS assertion, judgment.matcher_rule AS rule, assertion.rule_list_version AS version
       FROM judgment JOIN matcher_assertion assertion ON assertion.judgment = judgment.iri
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher'
         AND judgment.matcher_rule IN (SELECT value FROM json_each(?))
         AND assertion.rule_list_version IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM activity_invalidated taken WHERE taken.thing = assertion.iri)
       ORDER BY assertion.iri`,
    );
    // A judgment stands when no act invalidates it and no judgment replaces it that no act invalidates.
    this.#filedUnanswered = db.prepare(
      `WITH RECURSIVE line (snapshot) AS (
         SELECT ? UNION SELECT snapshot.first_parent FROM line JOIN snapshot ON snapshot.iri = line.snapshot
         WHERE snapshot.first_parent IS NOT NULL)
       SELECT 1 FROM line
       JOIN snapshot ON snapshot.iri = line.snapshot
       JOIN snapshot_file added ON added.snapshot = snapshot.iri AND added.path IN (SELECT value FROM json_each(?))
       WHERE NOT EXISTS (
         SELECT 1 FROM judgment_member named JOIN judgment answer ON answer.iri = named.judgment
         JOIN is_a person ON person.subject = answer.attributed_to AND person.class = 'prov:Person'
         WHERE named.member = snapshot.activity
           AND ((answer.verdict = 'cascade:Acknowledged' AND answer.answers_warning_of_kind = 'cascade:ClockBehind')
                OR answer.verdict = 'cascade:ClockDiscounted')
           AND NOT EXISTS (SELECT 1 FROM activity_invalidated taken WHERE taken.thing = answer.iri)
           AND NOT EXISTS (
             SELECT 1 FROM judgment_replaces replacing WHERE replacing.replaced = answer.iri
               AND NOT EXISTS (SELECT 1 FROM activity_invalidated undone WHERE undone.thing = replacing.judgment)))
       LIMIT 1`,
    );
    this.#patients = db.prepare(
      `SELECT DISTINCT version.patient FROM revision_activity made
       JOIN revision ON revision.iri = made.revision
       JOIN version ON version.iri = revision.version
       WHERE made.activity = ? AND version.patient IS NOT NULL AND substr(version.patient, 1, 2) <> '_:'
       ORDER BY version.patient`,
    );
    this.#retrievedAnew = db.prepare(
      `SELECT (EXISTS (SELECT 1 FROM revision_document read JOIN revision ON revision.iri = read.revision
                      WHERE read.document = ? AND revision.source_changed IS NULL)
           OR EXISTS (SELECT 1 FROM other said INDEXED BY other_subject
                      LEFT JOIN revision ON revision.iri = said.object
                      LEFT JOIN repeated_state state ON state.iri = said.object
                      WHERE said.subject = ? AND said.predicate = 'cascade:repeatsState'
                        AND revision.source_changed IS NULL AND state.source_changed IS NULL)) AS undated,
          EXISTS (SELECT 1 FROM document_retrieved_on WHERE document = ? AND retrieved_on_instant = ?)
          OR EXISTS (SELECT 1 FROM activity_used used JOIN activity ON activity.iri = used.activity
                          WHERE used.used = ? AND activity.retrieved_again_on_instant = ?) AS known`,
    );
    // The states a document gave, a revision of its own or one it repeats, that are not their record's current one.
    this.#notCurrentIn = db.prepare(
      `WITH given (version) AS (
         SELECT revision.version FROM revision_document read JOIN revision ON revision.iri = read.revision WHERE read.document = ?
         UNION
         SELECT coalesce(revision.version, state.version) FROM other said INDEXED BY other_subject
         LEFT JOIN revision ON revision.iri = said.object
         LEFT JOIN repeated_state state ON state.iri = said.object
         WHERE said.subject = ? AND said.predicate = 'cascade:repeatsState')
       SELECT version.record, version.iri AS version FROM given
       CROSS JOIN version ON version.iri = given.version
       CROSS JOIN current ON current.record = version.record AND current.version <> version.iri`,
    );
    const undated = (state: string): string =>
      `EXISTS (SELECT 1 FROM other said INDEXED BY other_value
               WHERE said.predicate = 'cascade:repeatsState' AND said.object = ${state}
                 AND NOT EXISTS (SELECT 1 FROM other made INDEXED BY other_subject
                                 WHERE made.subject = said.subject AND made.predicate = 'dct:created'))`;
    this.#seenChanged = db.prepare(
      `SELECT EXISTS (SELECT 1 FROM version CROSS JOIN revision INDEXED BY revision_record ON revision.record = version.record
                        AND revision.version = version.iri
                      WHERE version.iri = ? AND revision.source_changed_instant = ?
                        AND (revision.observed_as_of_basis = 'cascade:ObservedFromSourceChanged' OR ${undated("revision.iri")}))
           OR EXISTS (SELECT 1 FROM repeated_state state
                      WHERE state.version = ? AND state.source_changed_instant = ? AND ${undated("state.iri")}) AS found`,
    );
    // The documents the subject's records' revisions came from, a record being the subject's when its current version
    // names a patient the matcher takes (M2: not_the_subjects leaves it out): the server each names, and of one that
    // names none, who it is attributed to, by that agent's label or the name a version of its record states.
    this.#sources = db.prepare(
      `WITH documents (iri) AS (
         SELECT DISTINCT document.document FROM current
         JOIN version ON version.iri = current.version AND version.patient IS NOT NULL
         JOIN revision ON revision.record = current.record
         JOIN revision_document document ON document.revision = revision.iri
         WHERE current.record NOT IN (SELECT record FROM not_the_subjects)),
       unserved (iri) AS (
         SELECT iri FROM documents WHERE NOT EXISTS (SELECT 1 FROM document_base_url url WHERE url.document = documents.iri))
       SELECT url.base_url AS server, NULL AS author FROM documents JOIN document_base_url url ON url.document = documents.iri
       UNION
       SELECT NULL, agent.label FROM unserved
         JOIN document_attributed_to by ON by.document = unserved.iri JOIN agent ON agent.iri = by.agent
         WHERE agent.label IS NOT NULL
       UNION
       SELECT NULL, name.object FROM unserved
         JOIN document_attributed_to by ON by.document = unserved.iri
         JOIN version ON version.record = by.agent
         JOIN other name ON name.subject = version.iri AND name.predicate = 'foaf:name' AND name.datatype <> ''`,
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
    return {
      revisions,
      kinds: new Map(
        [...grouped(this.#kinds.all(names), "record", "class")].map(
          ([record, kinds]) => [long(record), kinds.map(long)],
        ),
      ),
    };
  }

  async match(
    activity: string,
    ruleList: () => Promise<StoreRuleList | undefined>,
    layout: Layout,
    tables?: StoreTables,
    owedOnly = false,
  ): ReturnType<NonNullable<HeldState["match"]>> {
    const act = short(activity);
    const ran = this.#informed.get(act) !== undefined;
    const synced = this.#syncOf.all(act);
    const acts =
      synced.length === 0
        ? [act]
        : synced.flatMap((row) =>
            row["earlier"] == null ? [] : [String(row["earlier"])],
          );
    const names = (rows: Rows) => rows.map((row) => String(row["record"]));
    // Of an arrival a run has taken already, a run made because it is owed takes only the records something was said of
    // since, where there are any (M1). One asked for the act by name takes all it brought: a later file may have given one
    // of them its patient, and no run of the act says it took that one without.
    const since =
      owedOnly && ran && synced.length === 0
        ? names(this.#untaken.all(act))
        : [];
    const brought =
      since.length > 0
        ? since
        : names(
            (synced.length === 0 ? this.#made : this.#synced).all(
              JSON.stringify(acts),
            ),
          );
    const first = new Set(brought);
    const changed =
      since.length > 0
        ? []
        : names(this.#changed.all(JSON.stringify(acts))).filter(
            (record) => !first.has(record),
          );
    const records = brought.map(long);
    const facts = this.#toName.all(JSON.stringify(brought));
    const told = new Set(this.#told.all(act).map((row) => String(row["fact"])));
    const how = (named: string) =>
      facts
        .filter((row) => row["how"] === named)
        .map((row) => long(String(row["iri"])));
    const said = {
      used: how("used"),
      influencedBy: how("influenced"),
      informed: ran && facts.every((row) => told.has(String(row["iri"]))),
    };
    const rules =
      records.length + changed.length === 0 ? undefined : await ruleList();
    if (rules === undefined) return { files: [], ...said };
    const matcher = this.matcherOf(layout, rules, tables);
    if (tables !== undefined) await this.#takeTables(tables, rules, matcher);
    const written = await matcher.run(records, undefined, changed);
    return {
      files: written.map(({ path, triples }) => ({ path, triples })),
      ...said,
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
    const written = await this.matcherOf(layout, rules, tables).recheck();
    this.#lensBasis = lensBasisOf(rules, tables);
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
    const now = lensBasisOf(rules, tables);
    if (now === this.#lensBasis) return;
    await matcher.recheck(false);
    this.#lensBasis = now;
  }

  /** The matcher for the rule list, layout and tables, the one the last step ran where they are the same. */
  matcherOf(
    layout: Layout,
    rules: StoreRuleList,
    tables: StoreTables | undefined,
  ): PodMatcher {
    const index = tables?.index;
    const held = this.#matcher;
    if (
      held?.rules === rules &&
      held.layout === layout &&
      held.index === index &&
      held.undoings === this.#store.undoings
    )
      return held.matcher;
    const matcher = new PodMatcher(
      this.#store,
      layout,
      rules,
      index === undefined ? undefined : { index },
    );
    this.#matcher = {
      rules,
      layout,
      index,
      matcher,
      undoings: this.#store.undoings,
    };
    return matcher;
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
    const written = await this.matcherOf(layout, rules, tables).open(
      described.map(({ path, triples }) => ({ path, triples: [...triples] })),
      named,
      () => takeTables(this.#store, tables),
    );
    this.#lensBasis = lensBasisOf(rules, tables);
    return { files: written.map(({ path, triples }) => ({ path, triples })) };
  }

  /**
   * The arrivals the matcher has not taken, oldest first (M1): each import, session of hand entry, connect to a server or
   * sync that no matcher run is informed by and that brought a revision of a record the matcher takes, one of the
   * subject's or a server's; and each but a sync that brought a record that is the subject's now, where something said of
   * whose it is, as a claim or a denial taken back, is named by none of its runs.
   */
  notTaken(): readonly string[] {
    return this.#notTaken.all().map((row) => long(String(row["iri"])));
  }

  /**
   * Whether an arrival waits for a matcher run (`notTaken`): until the run, two sources' records of one thing are two
   * entries. Asked at every read, so it is worked out again only once the store took a file in or undid one.
   */
  matchOwed(): boolean {
    const { loads, undoings } = this.#store;
    if (this.#owed?.loads !== loads || this.#owed.undoings !== undoings)
      this.#owed = { loads, undoings, owed: this.notTaken().length > 0 };
    return this.#owed.owed;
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
    return this.#with(files, () => {
      new CurrentRevisions(this.#store.db).workOut(records.map(short));
      return this.currentOf(records);
    });
  }

  /** What `read` gives with the files the store does not hold yet taken in, which are then undone. */
  #with<T>(
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
    read: () => T,
  ): T {
    const held = this.#store.db.prepare("SELECT 1 FROM file WHERE path = ?");
    return this.#store.undone(() => {
      for (const { path, triples } of files)
        if (held.get(path) === undefined) this.#store.load(path, triples);
      return read();
    });
  }

  namedOverUsed(): readonly string[] {
    return this.#namedOverUsed.all().map((row) => long(String(row["version"])));
  }

  statedOf(subjects: readonly string[]): readonly Triple[] {
    return [...this.#store.statementsOf(subjects)].map(([, triple]) => triple);
  }

  standingAssertions(
    rules: readonly string[],
  ): ReturnType<HeldState["standingAssertions"]> {
    return this.#standing.all(JSON.stringify(rules.map(short))).map((row) => ({
      assertion: long(String(row["assertion"])),
      rule: long(String(row["rule"])),
      version: long(String(row["version"])),
    }));
  }

  filedUnanswered(head: string, paths: readonly string[]): boolean {
    return (
      this.#filedUnanswered.get(short(head), JSON.stringify(paths)) !==
      undefined
    );
  }

  heldBackProfiles(): readonly string[] {
    return heldBackProfiles(this.#store.db).map(long);
  }

  patientsNamedBy(activity: string): readonly string[] {
    return this.#patients
      .all(short(activity))
      .map((row) => long(String(row["patient"])));
  }

  sourcesOf(): ReturnType<HeldState["sourcesOf"]> {
    const servers = new Set<string>();
    const authors = new Set<string>();
    for (const row of this.#sources.all()) {
      const server = text(row["server"]);
      const author = text(row["author"]);
      if (server !== undefined) servers.add(server);
      if (author !== undefined) authors.add(author);
    }
    return { servers: [...servers], authors: [...authors] };
  }

  seenChanged(version: string, changed: string): boolean {
    const asked = short(version);
    const at = instantKey(changed, DATE_TIME);
    return Boolean(this.#seenChanged.get(asked, at, asked, at)?.["found"]);
  }

  retrievedAnew(document: string, retrieved: string): boolean {
    const asked = short(document);
    const at = instantKey(retrieved, DATE_TIME);
    const { undated, known } =
      this.#retrievedAnew.get(asked, asked, asked, at, asked, at) ?? {};
    if (known) return false;
    if (undated) return true;
    const given = this.#notCurrentIn.all(asked, asked);
    if (given.length === 0) return false;
    const unheard = new CurrentRevisions(this.#store.db).notGivenSinceWithdrawn(
      given.map((row) => String(row["record"])),
    );
    return given.some((row) =>
      unheard.get(String(row["record"]))?.has(String(row["version"])),
    );
  }

  notGivenSinceWithdrawn(
    records: readonly string[],
    files: readonly {
      readonly path: string;
      readonly triples: readonly Triple[];
    }[],
  ): ReadonlyMap<string, ReadonlySet<string>> {
    const read = () =>
      new Map(
        [
          ...new CurrentRevisions(this.#store.db).notGivenSinceWithdrawn(
            records.map(short),
          ),
        ].map(([record, versions]) => [
          long(record),
          new Set([...versions].map(long)),
        ]),
      );
    return files.length === 0 ? read() : this.#with(files, read);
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
