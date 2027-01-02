import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  codeIri,
  type Database,
  fileStem,
  type StoreRuleList,
  type StoreTables,
  type Triple,
} from "@cascade-runtime/runtime";
import { inserter } from "./batch.js";
import { EntryRows } from "./entry-rows.js";
import type { PodStore } from "./index.js";
import { ingredientsChanged } from "./ingredient-codes.js";
import { Laboratory } from "./laboratory.js";
import { kept, long, short, tableScope } from "./terms.js";

// The rows of reference tables, each version's rows kept apart by the version they are in (the vocabulary's
// runtime/matcher.feature, M4b), and the comparisons of the rules that read them (R3, R4, R7, R10, R11, R13).

const OWL = "http://www.w3.org/2002/07/owl#";
const PROV = "http://www.w3.org/ns/prov#";
const SOURCE = `${OWL}annotatedSource`;
const PROPERTY = `${OWL}annotatedProperty`;
const TARGET = `${OWL}annotatedTarget`;
const OBO = "http://purl.obolibrary.org/obo/";
const CARDINALITY = "https://w3id.org/sssom/mapping_cardinality";
const ICD10CM = "https://ns.cascadeprotocol.org/codes/icd10cm/";
const CLINVAR = "https://identifiers.org/clinvar:";
const HGVS = "https://ns.cascadeprotocol.org/codes/hgvs/";

/** The tables and views of the reference tables a pod is read with, and of the versions the pod names (M10). */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS reference_row (
  origin    TEXT NOT NULL,
  subject   TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object    TEXT NOT NULL,
  datatype  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (origin, subject, predicate, object, datatype)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS reference_row_value ON reference_row (origin, predicate, object);
-- The values of the pod a version's rows were taken in for, when a store takes only what its codes find: a later
-- record's new code takes in the rows it finds, and no value is read for twice.
CREATE TABLE IF NOT EXISTS reference_value_taken (
  origin  TEXT NOT NULL,
  value   TEXT NOT NULL,
  literal INTEGER NOT NULL,
  PRIMARY KEY (origin, value, literal)
) STRICT, WITHOUT ROWID;
-- The values of the pod every version current then was taken in the rows of, noted by the set of those versions
-- (its signature): a value is not asked again under each version, only when the versions current change.
CREATE TABLE IF NOT EXISTS reference_value_done (
  value     TEXT NOT NULL,
  literal   INTEGER NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (value, literal)
) STRICT, WITHOUT ROWID;
-- How far a scan of the pod's current versions for values has got: the set of table versions it asked for (its
-- signature), and the last file the store held then. Under that signature, a later scan reads the values of the files
-- after it, and of the versions made current since (reference_version_scanned), not those of every current version.
CREATE TABLE IF NOT EXISTS reference_value_scanned (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  signature TEXT NOT NULL,
  file      INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS reference_version_scanned (
  version TEXT NOT NULL PRIMARY KEY
) STRICT, WITHOUT ROWID;
-- The current product ingredients versions, and how many of their rows were held, when what a person's answers come to was
-- last worked out under them (src/ingredient-codes.ts).
CREATE TABLE IF NOT EXISTS reference_ingredients_basis (
  id    INTEGER PRIMARY KEY CHECK (id = 1),
  basis TEXT NOT NULL
) STRICT;
-- The version of each series the pod names (M10): of the versions the pod's own files describe, the one no version
-- they describe revises. A tables folder's index, kept under tables/references.ttl, names none.
CREATE VIEW IF NOT EXISTS pod_described_version AS
SELECT version.iri AS version, version.record AS series FROM version
WHERE version.record IS NOT NULL
  AND (EXISTS (SELECT 1 FROM file WHERE file.id = version.file AND file.path NOT LIKE 'tables/references.ttl%')
       OR EXISTS (SELECT 1 FROM restated JOIN file ON file.id = restated.file
                  WHERE restated.subject = version.iri AND restated.tbl = 'version'
                    AND file.path NOT LIKE 'tables/references.ttl%'));
CREATE VIEW IF NOT EXISTS pod_named_version AS
SELECT described.series, described.version FROM pod_described_version described
WHERE NOT EXISTS (SELECT 1 FROM other later JOIN pod_described_version newer ON newer.version = later.subject
                  WHERE later.predicate = 'prov:wasRevisionOf' AND later.object = described.version);`;

/** Keeps the rows of one version of a table, the graph named `origin`, in place of any it held. */
export function loadTableRows(
  db: Database,
  origin: string,
  rows: readonly Triple[],
): void {
  putTableRows(db, origin, rows, true);
}

function putTableRows(
  db: Database,
  origin: string,
  rows: readonly Triple[],
  replace: boolean,
): void {
  db.exec(SCHEMA);
  const name = short(origin);
  const scope = tableScope(name);
  const drop = db.prepare("DELETE FROM reference_row WHERE origin = ?");
  const put = inserter(
    db,
    "INSERT OR IGNORE INTO reference_row (origin, subject, predicate, object, datatype) VALUES",
    5,
  );
  db.transaction(() => {
    if (replace) drop.run(name);
    put(
      rows.map(([subject, predicate, object]) => [
        name,
        kept(subject, scope),
        short(predicate.value),
        object.termType === "Literal" ? object.value : kept(object, scope),
        object.termType === "Literal"
          ? short(
              (object as { datatype?: { value: string } }).datatype?.value ??
                "",
            )
          : "",
      ]),
    );
  });
}

/** Where a tables folder's description of its series and versions is kept in the store: a path no pod file has. */
export const TABLES_INDEX = "tables/references.ttl";

/**
 * Loads a folder of reference tables: its index (`references.ttl`: each series, its kind and default version, and
 * each version) and the rows of every version it lists that `rowsOf` gives, read by the version's file stem.
 */
export async function loadReferences(
  store: PodStore,
  index: readonly Triple[],
  rowsOf: (stem: string) => Promise<readonly Triple[] | undefined>,
): Promise<void> {
  store.load(TABLES_INDEX, index);
  const versions = new Set(
    index
      .filter(([, predicate]) => predicate.value === `${PROV}specializationOf`)
      .map(([version]) => version.value),
  );
  for (const version of versions) {
    let stem: string;
    try {
      stem = fileStem(version);
    } catch {
      continue;
    }
    const rows = await rowsOf(stem);
    if (rows !== undefined) loadTableRows(store.db, version, rows);
  }
}

/** Where the store holds the tables' index as `tables` gives it: the index's digest follows `TABLES_INDEX`. */
export const tablesIndexPath = (tables: Pick<StoreTables, "index">): string =>
  `${TABLES_INDEX}#${digest(tables.index)}`;

/**
 * Takes a pod's tables into the store before a matcher run: their index, when the store does not hold that index
 * already, and the rows of each version it lists that the store holds none of. A version's rows never change, so a
 * version is read once; a new index, as when a version arrives, is taken beside the one held. A version the tables
 * hold no rows of (`rows` gives none) is taken as none, and asked for again at the next run, once they may hold it.
 * The answers read from a table (`Laboratory`), and what a person's answers come to (`EntryRows#settleAgain`), are worked
 * out again when what they are read from changed.
 */
export async function takeTables(
  store: PodStore,
  tables: StoreTables,
): Promise<void> {
  await takeRows(store, tables);
  new Laboratory(store.db, new TableRows(store.db)).refresh();
  store.db.transaction(() => {
    if (ingredientsChanged(store.db)) new EntryRows(store.db).settleAgain();
  });
}

async function takeRows(store: PodStore, tables: StoreTables): Promise<void> {
  const { db } = store;
  db.exec(SCHEMA);
  const path = tablesIndexPath(tables);
  if (db.prepare("SELECT 1 FROM file WHERE path = ?").get(path) === undefined)
    store.load(path, tables.index);
  const held = db.prepare(
    "SELECT 1 FROM reference_row WHERE origin = ? LIMIT 1",
  );
  const versions = new Set(
    tables.index
      .filter(([, predicate]) => predicate.value === `${PROV}specializationOf`)
      .map(([version]) => version.value),
  );
  if (tables.rowsAbout !== undefined) {
    await takeWhatCodesFind(db, versions, tables.rowsAbout.bind(tables));
    return;
  }
  for (const version of versions) {
    if (held.get(short(version)) !== undefined) continue;
    const rows = await tables.rows(version);
    if (rows !== undefined) loadTableRows(db, version, rows);
  }
}

/**
 * Takes in, of the current version of each series (M10), the rows the values of the records' current versions find
 * and that no earlier take read for: the rules compare records by what their codes find, so no other row is read.
 * A value is asked of the store once for all the current versions: `reference_value_done` notes the set of versions it
 * was taken for, so a take asks only for the values no take found under the versions now current, not for each value
 * under each version.
 */
async function takeWhatCodesFind(
  db: Database,
  versions: ReadonlySet<string>,
  rowsAbout: NonNullable<StoreTables["rowsAbout"]>,
): Promise<void> {
  const tableRows = new TableRows(db);
  const origins = [...versions]
    .map((version) => ({ version, origin: short(version) }))
    .filter(({ origin }) => tableRows.current(origin));
  if (origins.length === 0) return;
  const signature = bytesToHex(
    sha256(
      utf8ToBytes(JSON.stringify(origins.map(({ origin }) => origin).sort())),
    ),
  ).slice(0, 32);
  // The values of the pod's strings and IRIs that no take found under these versions. Once a scan has been made under
  // them, the values to look at are those of the files taken since and of the versions made current since: a version
  // already scanned, and its statements, are as they were.
  const upTo = Number(
    db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM file").get()?.["id"],
  );
  const last = db
    .prepare("SELECT signature, file FROM reference_value_scanned")
    .get();
  const since =
    last !== undefined &&
    last["signature"] === signature &&
    Number(last["file"]) <= upTo
      ? Number(last["file"])
      : undefined;
  // A version that left current is read whole again when it comes back: files may have stated more of it meanwhile.
  db.exec(
    since === undefined
      ? "DELETE FROM reference_version_scanned"
      : "DELETE FROM reference_version_scanned WHERE version NOT IN (SELECT version FROM current)",
  );
  const unscanned = db
    .prepare(
      `SELECT current.version FROM current
       WHERE NOT EXISTS (SELECT 1 FROM reference_version_scanned scanned WHERE scanned.version = current.version)`,
    )
    .all()
    .map((row) => String(row["version"]));
  const unseen = `(other.datatype = '' OR other.datatype = 'xsd:string' OR other.datatype LIKE '%#string')
         AND NOT EXISTS (SELECT 1 FROM reference_value_done done WHERE done.value = other.object
                         AND done.literal = (other.datatype <> '') AND done.signature = ?)`;
  const values = (
    since === undefined
      ? db
          .prepare(
            `SELECT DISTINCT other.object AS value, other.datatype <> '' AS literal
             FROM current JOIN other ON other.subject = current.version
             WHERE ${unseen}`,
          )
          .all(signature)
      : db
          .prepare(
            `SELECT DISTINCT other.object AS value, other.datatype <> '' AS literal
             FROM other CROSS JOIN current ON current.version = other.subject
             WHERE other.file > ? AND ${unseen}
             UNION
             SELECT DISTINCT other.object AS value, other.datatype <> '' AS literal
             FROM json_each(?) fresh CROSS JOIN other ON other.subject = fresh.value
             WHERE ${unseen}`,
          )
          .all(since, signature, JSON.stringify(unscanned), signature)
  ).map((row) => ({
    value: String(row["value"]),
    literal: Number(row["literal"]),
  }));
  // The scan up to now is done once the values it found are noted done.
  const scanned = () => {
    db.prepare(
      "INSERT OR REPLACE INTO reference_value_scanned (id, signature, file) VALUES (1, ?, ?)",
    ).run(signature, upTo);
    inserter(
      db,
      "INSERT OR IGNORE INTO reference_version_scanned (version) VALUES",
      1,
    )(unscanned.map((version) => [version]));
  };
  if (values.length === 0) {
    db.transaction(scanned);
    await takeWhatIngredientsFind(db, tableRows, origins, rowsAbout);
    await takeIngredientNames(db, tableRows, origins, rowsAbout);
    return;
  }
  const taken = db.prepare(
    "SELECT 1 FROM reference_value_taken WHERE origin = ? AND value = ? AND literal = ?",
  );
  const takenOf = db.prepare(
    "SELECT value, literal FROM reference_value_taken WHERE origin = ?",
  );
  const take = inserter(
    db,
    "INSERT OR IGNORE INTO reference_value_taken (origin, value, literal) VALUES",
    3,
  );
  const done = inserter(
    db,
    "INSERT OR REPLACE INTO reference_value_done (value, literal, signature) VALUES",
    3,
  );
  let complete = true;
  for (const { version, origin } of origins) {
    // Many values are looked up in what the version holds once; few, one by one.
    const held =
      values.length > FEW
        ? new Set(
            takenOf
              .all(origin)
              .map(
                (row) => `${String(row["literal"])} ${String(row["value"])}`,
              ),
          )
        : undefined;
    const fresh = values.filter(({ value, literal }) =>
      held === undefined
        ? taken.get(origin, value, literal) === undefined
        : !held.has(`${literal} ${value}`),
    );
    if (fresh.length === 0) continue;
    const iris = new Set<string>();
    const literals = new Set<string>();
    for (const { value, literal } of fresh)
      if (literal === 1) literals.add(value);
      else if (!value.startsWith("_:")) iris.add(long(value));
    const rows = await rowsAbout(version, { iris, literals });
    if (rows === undefined) {
      complete = false;
      continue;
    }
    putTableRows(db, version, rows, false);
    grown.add(db);
    db.transaction(() => {
      take(fresh.map(({ value, literal }) => [origin, value, literal]));
    });
  }
  // A version the tables hold no rows of is asked again at the next take, so its values are not noted as done.
  if (complete)
    db.transaction(() => {
      done(values.map(({ value, literal }) => [value, literal, signature]));
      scanned();
    });
  await takeWhatIngredientsFind(db, tableRows, origins, rowsAbout);
  await takeIngredientNames(db, tableRows, origins, rowsAbout);
}

/**
 * Takes in, of each current product ingredients version, the rows of what its own rows map the pod's codes to, which no value of the pod
 * finds: a precise ingredient's ingredient, and what a combination is made of (`cascade:combinesIngredient`), by which a request not to take an
 * ingredient reaches a product (src/do-not-take.ts). Each is asked of a version once, as a value is.
 */
async function takeWhatIngredientsFind(
  db: Database,
  tableRows: TableRows,
  origins: readonly { readonly version: string; readonly origin: string }[],
  rowsAbout: NonNullable<StoreTables["rowsAbout"]>,
): Promise<void> {
  const listed = new Set(tableRows.origins("cascade:ProductIngredients"));
  const found = db.prepare(
    `SELECT DISTINCT target.object AS value FROM reference_row target
     WHERE target.origin = ? AND target.predicate = '${short(TARGET)}' AND target.object NOT LIKE '\\_:%' ESCAPE '\\'
       AND NOT EXISTS (SELECT 1 FROM reference_value_taken taken
                       WHERE taken.origin = target.origin AND taken.value = target.object AND taken.literal = 0)`,
  );
  const take = inserter(
    db,
    "INSERT OR IGNORE INTO reference_value_taken (origin, value, literal) VALUES",
    3,
  );
  for (const { version, origin } of origins) {
    if (!listed.has(origin)) continue;
    // What is found may map to more: a combination to what it is made of.
    for (;;) {
      const fresh = found.all(origin).map((row) => String(row["value"]));
      if (fresh.length === 0) break;
      const rows = await rowsAbout(version, {
        iris: new Set(fresh.map(long)),
        literals: new Set(),
      });
      if (rows === undefined) break;
      putTableRows(db, version, rows, false);
      grown.add(db);
      db.transaction(() => {
        take(fresh.map((value) => [origin, value, 0]));
      });
    }
  }
}

/**
 * Takes in, of each current names version, the rows of the ingredients the current product ingredients versions map the
 * pod's codes to (`RO_0002248`), which no value of the pod finds: a medication's ingredient name (#1366) is read from
 * them. Each ingredient is asked of a version once, as a value is (`reference_value_taken`): once the version gives any
 * rows (`rowsAbout` returns something, even none for an ingredient) every ingredient asked is taken; only a version it
 * gives `undefined` for, which holds no rows yet, is asked again at the next take.
 */
async function takeIngredientNames(
  db: Database,
  tableRows: TableRows,
  origins: readonly { readonly version: string; readonly origin: string }[],
  rowsAbout: NonNullable<StoreTables["rowsAbout"]>,
): Promise<void> {
  const of = (kind: string) => {
    const listed = new Set(tableRows.origins(kind));
    return origins.filter(({ origin }) => listed.has(origin));
  };
  const products = of("cascade:ProductIngredients");
  const names = of("cascade:CodeNames");
  if (products.length === 0 || names.length === 0) return;
  const reached = db
    .prepare(
      `SELECT DISTINCT target.object AS ingredient FROM json_each(?) version
       CROSS JOIN reference_row property ON property.origin = version.value
         AND property.predicate = '${short(PROPERTY)}' AND property.object = '${short(`${OBO}RO_0002248`)}'
       CROSS JOIN reference_row target ON target.origin = property.origin AND target.subject = property.subject
         AND target.predicate = '${short(TARGET)}'`,
    )
    .all(JSON.stringify(products.map(({ origin }) => origin)))
    .map((row) => String(row["ingredient"]))
    .filter((value) => !value.startsWith("_:"));
  if (reached.length === 0) return;
  const taken = db.prepare(
    `SELECT wanted.value FROM json_each(?) wanted
     WHERE EXISTS (SELECT 1 FROM reference_value_taken taken
                   WHERE taken.origin = ? AND taken.value = wanted.value AND taken.literal = 0)`,
  );
  const take = inserter(
    db,
    "INSERT OR IGNORE INTO reference_value_taken (origin, value, literal) VALUES",
    3,
  );
  for (const { version, origin } of names) {
    const held = new Set(
      taken
        .all(JSON.stringify(reached), origin)
        .map((row) => String(row["value"])),
    );
    const fresh = reached.filter((value) => !held.has(value));
    if (fresh.length === 0) continue;
    const rows = await rowsAbout(version, {
      iris: new Set(fresh.map(long)),
      literals: new Set(),
    });
    if (rows === undefined) continue;
    putTableRows(db, version, rows, false);
    grown.add(db);
    db.transaction(() => {
      take(fresh.map((value) => [origin, value, 0]));
    });
  }
}

/** How many values are looked up one by one in what a version holds; more are read from it whole and compared. */
const FEW = 64;

/**
 * What a store took in of the reference tables, in a form kept beside it between sessions: the rows found for the pod's
 * codes and the values each version was asked for. A version's rows never change, so what its rows found for a value
 * does not either: a store made again takes these in and asks for the values it has not asked for.
 */
export interface TakenTables {
  readonly format: 1;
  /** What made the store these were taken in (`madeBy`): rows a build stored one way are no rows to a build that stores them another. */
  readonly madeBy: string;
  /** The values asked, each as `[value, literal]`. */
  readonly values: readonly (readonly [string, number])[];
  /** The values each version was asked for, by their place in `values`. */
  readonly taken: Readonly<Record<string, readonly number[]>>;
  /** Each row, as `[version, subject, predicate, object, datatype]`. */
  readonly rows: readonly (readonly [string, string, string, string, string])[];
}

/** The stores that took tables' rows in since a `TakenTables` was last made or restored from them. */
const grown = new WeakSet<Database>();

/** Whether the store took rows in or noted values taken since it was made or its tables restored, so those kept are old. */
export function tablesGrown(db: Database): boolean {
  return grown.has(db);
}

/** What the store holds of the reference tables, to keep for a store `madeBy` makes; none when it holds none. */
export function dumpTables(
  db: Database,
  madeBy: string,
): TakenTables | undefined {
  db.exec(SCHEMA);
  const index = new Map<string, number>();
  const values: [string, number][] = [];
  const taken: Record<string, number[]> = {};
  for (const row of db
    .prepare("SELECT origin, value, literal FROM reference_value_taken")
    .all()) {
    const value = String(row["value"]);
    const literal = Number(row["literal"]);
    const key = `${literal} ${value}`;
    let at = index.get(key);
    if (at === undefined) {
      at = values.length;
      index.set(key, at);
      values.push([value, literal]);
    }
    (taken[String(row["origin"])] ??= []).push(at);
  }
  const rows = db
    .prepare(
      "SELECT origin, subject, predicate, object, datatype FROM reference_row",
    )
    .all()
    .map(
      (row) =>
        [
          String(row["origin"]),
          String(row["subject"]),
          String(row["predicate"]),
          String(row["object"]),
          String(row["datatype"]),
        ] as const,
    );
  if (rows.length === 0 && values.length === 0) return undefined;
  return { format: 1, madeBy, values, taken, rows };
}

/** Whether `kept` is a `TakenTables` as `dumpTables` makes them: anything else is not taken in. */
function isTaken(kept: unknown): kept is TakenTables {
  if (typeof kept !== "object" || kept === null) return false;
  const { format, madeBy, values, taken, rows } = kept as Record<
    string,
    unknown
  >;
  const text = (each: unknown) => typeof each === "string";
  return (
    format === 1 &&
    text(madeBy) &&
    Array.isArray(values) &&
    values.every(
      (each) =>
        Array.isArray(each) &&
        each.length === 2 &&
        text(each[0]) &&
        (each[1] === 0 || each[1] === 1),
    ) &&
    typeof taken === "object" &&
    taken !== null &&
    Object.values(taken).every(
      (each) =>
        Array.isArray(each) &&
        each.every(
          (at) => Number.isInteger(at) && at >= 0 && at < values.length,
        ),
    ) &&
    Array.isArray(rows) &&
    rows.every(
      (each) => Array.isArray(each) && each.length === 5 && each.every(text),
    )
  );
}

/**
 * Takes in what `dumpTables` made, into a store `madeBy` made that holds none of the reference tables' rows; false for
 * anything else, and for rows kept for a store another build made.
 */
export function restoreTables(
  db: Database,
  kept: unknown,
  madeBy: string,
): boolean {
  if (!isTaken(kept) || kept.madeBy !== madeBy) return false;
  db.exec(SCHEMA);
  const putRows = inserter(
    db,
    "INSERT OR IGNORE INTO reference_row (origin, subject, predicate, object, datatype) VALUES",
    5,
  );
  const putTaken = inserter(
    db,
    "INSERT OR IGNORE INTO reference_value_taken (origin, value, literal) VALUES",
    3,
  );
  db.transaction(() => {
    putRows(kept.rows);
    for (const [origin, at] of Object.entries(kept.taken))
      putTaken(
        at.map((one) => {
          const [value, literal] = kept.values[one] as [string, number];
          return [origin, value, literal];
        }),
      );
  });
  grown.delete(db);
  return true;
}

/** The bases made, by the tables' index and the rule list version: an index does not change, so a step does not sort it again. */
const bases = new WeakMap<object, Map<string, string>>();

/** What the lens check depends on besides the pod: the rule list version and the tables' index. */
export function lensBasisOf(rules: StoreRuleList, tables: StoreTables): string {
  const known = bases.get(tables.index) ?? new Map<string, string>();
  bases.set(tables.index, known);
  let basis = known.get(rules.version);
  if (basis === undefined) {
    basis = `${rules.version} ${tables.index.length} ${tables.index
      .map(([s, p, o]) => `${s.value} ${p.value} ${o.value}`)
      .sort()
      .join(" ; ")}`;
    known.set(rules.version, basis);
  }
  return basis;
}

/** A short name for a set of triples, the same whatever their order. */
function digest(triples: readonly Triple[]): string {
  const lines = triples
    .map(([s, p, o]) => `${s.value} ${p.value} ${o.termType}:${o.value}`)
    .sort();
  let hash = 0x811c9dc5;
  for (const line of lines)
    for (let at = 0; at < line.length; at++)
      hash = Math.imul(hash ^ line.charCodeAt(at), 0x01000193) >>> 0;
  return `${hash.toString(16)}-${lines.length}`;
}

/** The rows of a table's versions, as a comparison reads them. */
export class TableRows {
  readonly #subjects;
  readonly #objects;
  readonly #origins;
  readonly #current;
  readonly #holds;
  readonly #series;
  /** What `current` found, kept: a run reads the same versions many times. */
  readonly #known = new Map<string, boolean>();

  constructor(db: Database) {
    db.exec(SCHEMA);
    this.#subjects = db.prepare(
      "SELECT subject FROM reference_row WHERE origin = ? AND predicate = ? AND object = ?",
    );
    this.#objects = db.prepare(
      "SELECT object FROM reference_row WHERE origin = ? AND subject = ? AND predicate = ?",
    );
    this.#series = db.prepare(
      "SELECT record AS series FROM version WHERE iri = ?",
    );
    this.#holds = db.prepare(
      "SELECT 1 FROM reference_row WHERE origin = ? AND subject = ? LIMIT 1",
    );
    // A version of a series of the kind: prov:specializationOf its series, which gives cascade:tableKind. By series, then
    // version, IRI: of two series that both answer, the one a read keeps is the same at every run.
    this.#origins = db.prepare(
      `SELECT DISTINCT version.record, version.iri FROM version
       JOIN other kind ON kind.subject = version.record AND kind.predicate = 'cascade:tableKind' AND kind.object = ?
       ORDER BY version.record, version.iri`,
    );
    // M10: the version the pod names current (`pod_named_version`), else its series' default, as the newest index the
    // store took gives it, else (an app's) the end of its line.
    this.#current = db.prepare(
      `SELECT
         (SELECT group_concat(named.version, ' ') FROM pod_named_version named
          WHERE named.series = version.record) AS named,
         (SELECT shipped.object FROM other shipped
          WHERE shipped.subject = version.record AND shipped.predicate = 'cascade:defaultTableVersion'
          ORDER BY shipped.file DESC LIMIT 1) AS shipped,
         EXISTS (SELECT 1 FROM other later WHERE later.predicate = 'prov:wasRevisionOf' AND later.object = version.iri)
           AS revised
       FROM version WHERE version.iri = ?`,
    );
  }

  /** Forgets what `current` found, for a run after the pod may have named another version. */
  forget(): void {
    this.#known.clear();
  }

  /** The series a version is of; "" for none, as for a rule reading no table. */
  series(origin: string): string {
    if (origin === "") return "";
    return String(this.#series.get(origin)?.["series"] ?? "");
  }

  /** The versions of every series of a table kind, by series IRI, then version IRI. */
  origins(kind: string): string[] {
    return this.#origins.all(kind).map((row) => String(row["iri"]));
  }

  /**
   * Whether this is its series' current version (M10): the one the pod names, and otherwise the series' default, the
   * version its tables ship with; with neither, as an app's, the newest, which no version revises.
   */
  current(origin: string): boolean {
    let at = this.#known.get(origin);
    if (at === undefined) {
      const row = this.#current.get(origin);
      const named = row?.["named"];
      const shipped = row?.["shipped"];
      at =
        typeof named === "string"
          ? named.split(" ").includes(origin)
          : typeof shipped === "string"
            ? shipped === origin
            : row !== undefined && row["revised"] === 0;
      this.#known.set(origin, at);
    }
    return at;
  }

  /**
   * The name each code has in the current version of a names table (`cascade:CodeNames`, M10): its `skos:prefLabel`,
   * with the version that gives it. A code no current names table names is left out; of two that do, the one of the least series IRI kept.
   */
  codeNames(codes: readonly string[]): {
    readonly code: string;
    readonly label: string;
    readonly origin: string;
  }[] {
    const origins = this.origins("cascade:CodeNames").filter((origin) =>
      this.current(origin),
    );
    const named: { code: string; label: string; origin: string }[] = [];
    for (const code of new Set(codes))
      for (const origin of origins) {
        const [label] = this.objects(origin, short(code), "skos:prefLabel");
        if (label === undefined) continue;
        named.push({ code, label, origin: long(origin) });
        break;
      }
    return named;
  }

  /**
   * Each code a current version of a retired codes table (`cascade:RetiredCodes`, M10) says is retired (`owl:deprecated
   * true`), with each replacement it gives and that version. A code no current version retires is left out; of two that
   * do, the one of the least series IRI kept.
   */
  retiredCodes(codes: readonly string[]): {
    readonly code: string;
    readonly replacedBy: readonly string[];
    readonly origin: string;
  }[] {
    const origins = this.origins("cascade:RetiredCodes").filter((origin) =>
      this.current(origin),
    );
    const deprecated = short(`${OWL}deprecated`);
    const retired: { code: string; replacedBy: string[]; origin: string }[] =
      [];
    for (const code of new Set(codes))
      for (const origin of origins) {
        const row = short(code);
        if (!this.objects(origin, row, deprecated).includes("true")) continue;
        retired.push({
          code,
          replacedBy: this.objects(origin, row, "dct:isReplacedBy").map(long),
          origin: long(origin),
        });
        break;
      }
    return retired;
  }

  /**
   * The rows a variant finds in the current version of every variant classifications series (M10), as
   * `tables/agreement.rq` finds them: by its ClinVar VariationIDs when it has any, by its HGVS expressions only when it
   * has none. Each version comes with the rows it holds for the variant and the classifications each gives; a version
   * holding none is left out.
   */
  variantRows(variant: {
    readonly variations: readonly string[];
    readonly hgvs: readonly string[];
  }): {
    readonly version: string;
    readonly rows: {
      readonly variation: string;
      readonly classification: string[];
    }[];
  }[] {
    const found = [];
    for (const origin of this.origins("cascade:VariantClassifications")) {
      if (!this.current(origin)) continue;
      const subjects = new Set(this.variantFinds(origin, variant));
      if (subjects.size === 0) continue;
      found.push({
        version: long(origin),
        rows: [...subjects].map((row) => ({
          variation: long(row),
          classification: this.objects(
            origin,
            row,
            "cascade:clinvarClassification",
          ).map(long),
        })),
      });
    }
    return found;
  }

  /**
   * The rows of a version a variant finds: those of its ClinVar VariationIDs the version holds when it has any, else
   * those holding one of its HGVS expressions. Each is looked up by its IRI as the tables write it, the value
   * percent-encoded as `ENCODE_FOR_URI` does (`codeIri`), so `*`, `(` and `)` are escaped too.
   */
  variantFinds(
    origin: string,
    variant: {
      readonly variations: readonly string[];
      readonly hgvs: readonly string[];
    },
  ): string[] {
    return variant.variations.length > 0
      ? variant.variations
          .map((id) => codeIri(CLINVAR, id))
          .filter((row) => this.holds(origin, row))
      : variant.hgvs.flatMap((expression) =>
          this.subjects(
            origin,
            "cascade:hgvsExpression",
            codeIri(HGVS, expression),
          ),
        );
  }

  subjects(origin: string, predicate: string, object: string): string[] {
    return this.#subjects
      .all(origin, predicate, object)
      .map((row) => String(row["subject"]));
  }

  objects(origin: string, subject: string, predicate: string): string[] {
    return this.#objects
      .all(origin, subject, predicate)
      .map((row) => String(row["object"]));
  }

  holds(origin: string, subject: string): boolean {
    return this.#holds.get(origin, subject) !== undefined;
  }

  /** The axioms of a version that map `code` from its source by `property`. */
  mapped(origin: string, side: string, code: string, property: string) {
    return this.subjects(origin, side, code).filter((row) =>
      this.objects(origin, row, short(PROPERTY)).includes(property),
    );
  }
}

/** What a version states, by property. */
export type Said = Map<string, readonly { object: string; datatype: string }[]>;

/** A key a version's code finds in a version of a table, and the code that found it. */
export interface Found {
  readonly key: string;
  readonly code: string;
}

/** A comparison that reads a table: the keys each side finds in a version, two sides joined by one key. */
export interface TableCriterion {
  readonly table: string;
  /** The properties of a version a key is found from. */
  readonly properties: readonly string[];
  /** Whether the two codes that find one key must differ (a rule of mapped codes), or may be one (R11, R13). */
  readonly differentCodes: boolean;
  /** The keys a version finds in a version of the table. */
  readonly keys: (rows: TableRows, origin: string, said: Said) => Found[];
  /** The codes that may find a key in a version, which the other records are looked up by. */
  readonly codes: (rows: TableRows, origin: string, key: string) => string[];
}

const codesOf = (said: Said, properties: readonly string[]) =>
  properties.flatMap((property) =>
    (said.get(property) ?? []).map(({ object }) => object),
  );

/** Axioms of one relation, `property`, from a code to its target: R3's ingredient, R4's vaccine group. */
function through(property: string, codeProperty: string): TableCriterion {
  const relation = short(property);
  return {
    table: "",
    properties: [codeProperty],
    differentCodes: true,
    keys: (rows, origin, said) =>
      codesOf(said, [codeProperty]).flatMap((code) =>
        rows
          .mapped(origin, short(SOURCE), code, relation)
          .flatMap((row) => rows.objects(origin, row, short(TARGET)))
          .map((key) => ({ key, code })),
      ),
    codes: (rows, origin, key) =>
      rows
        .mapped(origin, short(TARGET), key, relation)
        .flatMap((row) => rows.objects(origin, row, short(SOURCE))),
  };
}

/** Codes a version of the kind lists, over the current version of each series alone. */
function listedInCurrent(
  rows: TableRows,
  table: string,
  codes: readonly string[],
  listed: (origin: string, code: string) => boolean,
): Set<string> {
  const current = rows.origins(table).filter((origin) => rows.current(origin));
  return new Set(
    codes.filter((code) => current.some((origin) => listed(origin, code))),
  );
}

/** The row a variant finds: by its ClinVar VariationID alone, else the one row holding its HGVS expression (R13). */
function variantRow(rows: TableRows, said: Said): string | undefined {
  const id = said.get("cascade:clinvarVariationId")?.[0]?.object;
  if (id !== undefined) return codeIri(CLINVAR, id);
  const hgvs = codesOf(said, ["cascade:hgvsCodingDnaExpression"]);
  if (hgvs.length !== 1) return undefined;
  const found = new Set(
    rows
      .origins("cascade:VariantClassifications")
      .filter((origin) => rows.current(origin))
      .flatMap((origin) => rows.variantFinds(origin, { variations: [], hgvs })),
  );
  return found.size === 1 ? [...found][0] : undefined;
}

/** What a variant record looks rows up by (R13): its ClinVar VariationID when it states one, else its HGVS expression. */
function lookupsOf(said: Said): { variations: string[]; hgvs: string[] } {
  const id = said.get("cascade:clinvarVariationId")?.[0]?.object;
  return id !== undefined
    ? { variations: [id], hgvs: [] }
    : {
        variations: [],
        hgvs: codesOf(said, ["cascade:hgvsCodingDnaExpression"]),
      };
}

/** The one code of a version that the current drug products versions list, which R11 and R22 join by (M16, M25). */
const PRODUCT_CODE: TableCriterion = {
  table: "cascade:DrugProducts",
  properties: ["cascade:rxNormCode"],
  differentCodes: false,
  // A version finds the one code of its own that the current versions list; one listing two finds none.
  keys: (rows, origin, said) => {
    const listed = listedInCurrent(
      rows,
      "cascade:DrugProducts",
      codesOf(said, ["cascade:rxNormCode"]),
      (at, code) => rows.objects(at, code, "cascade:termType").length > 0,
    );
    const [code] = [...listed];
    return listed.size === 1 &&
      code !== undefined &&
      rows.objects(origin, code, "cascade:termType").length > 0
      ? [{ key: code, code }]
      : [];
  },
  codes: (_rows, _origin, key) => [key],
};

/** The comparisons of the rules that read a table, by the query a rule's row names. */
export const TABLE_CRITERIA: Readonly<Record<string, TableCriterion>> = {
  "matcher/same-active-ingredient-key-joined-first.rq": {
    ...through(`${OBO}RO_0002248`, "cascade:allergenCode"),
    table: "cascade:ProductIngredients",
  },
  "matcher/same-vaccine-group-and-day-or-exact-time-key-joined-first.rq": {
    ...through(`${OBO}RO_0002350`, "cascade:vaccineCode"),
    table: "cascade:VaccineGroups",
  },
  "matcher/same-one-to-one-conversion-key-joined-first.rq": {
    table: "cascade:CodeConversions",
    properties: ["cascade:conditionCode"],
    differentCodes: true,
    keys: (rows, origin, said) =>
      codesOf(said, ["cascade:conditionCode"])
        .filter((code) => code.startsWith(ICD10CM))
        .flatMap((code) =>
          [
            ...rows.mapped(origin, short(SOURCE), code, "dct:isReplacedBy"),
            ...rows.mapped(origin, short(TARGET), code, "dct:isReplacedBy"),
          ]
            .filter((row) =>
              rows.objects(origin, row, short(CARDINALITY)).includes("1:1"),
            )
            .map((key) => ({ key, code })),
        ),
    codes: (rows, origin, key) =>
      [
        ...rows.objects(origin, key, short(SOURCE)),
        ...rows.objects(origin, key, short(TARGET)),
      ].filter((code) => code.startsWith(ICD10CM)),
  },
  "matcher/same-brand-generic-and-overlapping-exposure-periods.rq": {
    table: "cascade:BrandGenerics",
    properties: ["cascade:rxNormCode"],
    differentCodes: true,
    // A brand finds its generic, and a generic itself: so a brand and its generic, and two brands of one, share a key.
    keys: (rows, origin, said) =>
      codesOf(said, ["cascade:rxNormCode"]).flatMap((code) => [
        ...rows
          .subjects(origin, short(SOURCE), code)
          .flatMap((row) => rows.objects(origin, row, short(TARGET)))
          .map((key) => ({ key, code })),
        ...(rows.subjects(origin, short(TARGET), code).length > 0
          ? [{ key: code, code }]
          : []),
      ]),
    codes: (rows, origin, key) => [
      key,
      ...rows
        .subjects(origin, short(TARGET), key)
        .flatMap((row) => rows.objects(origin, row, short(SOURCE))),
    ],
  },
  "matcher/same-product-code-in-current-tables-and-overlapping-exposure-periods.rq":
    PRODUCT_CODE,
  "matcher/same-product-code-in-current-tables-and-prior-prescription.rq":
    PRODUCT_CODE,
  "matcher/same-variation-through-current-tables-key-joined-first.rq": {
    table: "cascade:VariantClassifications",
    properties: [
      "cascade:clinvarVariationId",
      "cascade:hgvsCodingDnaExpression",
    ],
    differentCodes: false,
    keys: (rows, origin, said) => {
      const row = variantRow(rows, said);
      return row !== undefined &&
        rows.variantFinds(origin, lookupsOf(said)).includes(row)
        ? [{ key: row, code: "" }]
        : [];
    },
    codes: (rows, origin, key) => [
      ...(key.startsWith(CLINVAR)
        ? [decodeURIComponent(key.slice(CLINVAR.length))]
        : []),
      ...rows
        .objects(origin, key, "cascade:hgvsExpression")
        .map((lookup) => decodeURIComponent(lookup.slice(HGVS.length))),
    ],
  },
};
