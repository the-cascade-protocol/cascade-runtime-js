import type { Database, Statement, Triple } from "@cascade-runtime/runtime";
import { kept, short, writtenTerm } from "./terms.js";

export * from "./filing.js";
export * from "./terms.js";

/** What a file added: the records it states a revision of, and each subject it said something new of. */
export interface Added {
  readonly records: string[];
  readonly fresh: ReadonlySet<string>;
}

/** The verdicts a step after the lens reads: a judgment with one of these refreshes every step. */
const STEP_VERDICTS: ReadonlySet<string> = new Set([
  "cascade:Same",
  "cascade:Different",
  "cascade:Erroneous",
  "cascade:About",
  "cascade:NotAbout",
  "cascade:Before",
  "cascade:ClockDiscounted",
]);

/** One row of an answer: each column's text, or null. */
export type SqlRow = Readonly<Record<string, string | number | null>>;

/**
 * A pod's statements in one table, and what the rules work out from them in a table for each step. A write adds
 * rows and then refreshes the steps it feeds; a question reads the tables.
 */
export class PodSql {
  readonly #insert: Statement;
  readonly #restate: Statement;
  readonly #fileId: Statement;
  readonly #newFile: Statement;
  readonly #prepared = new Map<string, Statement>();

  /** Over a database that already holds the schema and the views. */
  constructor(readonly db: Database) {
    this.#insert = db.prepare(
      "INSERT OR IGNORE INTO statement (s, p, o, o_type, o_lang, o_instant, file) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    this.#restate = db.prepare(
      "INSERT OR IGNORE INTO restated (file, s, p, o, o_type, o_lang) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM statement WHERE s = ? AND p = ? AND o = ? AND o_type = ? AND o_lang = ? AND file <> ?)",
    );
    this.#fileId = db.prepare("SELECT id FROM file WHERE path = ?");
    this.#newFile = db.prepare("INSERT INTO file (path) VALUES (?)");
  }

  /** Makes the tables and the views in an empty database: `sql` is each file of the package's `sql` folder, in order. */
  static made(db: Database, sql: readonly string[]): PodSql {
    db.transaction(() => {
      for (const text of sql) db.exec(text);
    });
    return new PodSql(db);
  }

  #file(path: string): number {
    const found = this.#fileId.get(path);
    if (found !== undefined) return found.id as number;
    this.#newFile.run(path);
    return (this.#fileId.get(path) as { id: number }).id;
  }

  /**
   * Adds what one file states, and gives the records it states a revision of and the subjects it said something new
   * of. A statement another file already made is noted as made again, and adds nothing.
   */
  add(path: string, triples: Iterable<Triple>): Added {
    const file = this.#file(path);
    const records: string[] = [];
    const fresh = new Set<string>();
    for (const triple of triples) {
      const row = kept(triple, `f${file}.`);
      const made = this.#insert.run(
        row.s,
        row.p,
        row.o,
        row.o_type,
        row.o_lang,
        row.o_instant,
        file,
      );
      if (made.changes === 0)
        this.#restate.run(
          file,
          row.s,
          row.p,
          row.o,
          row.o_type,
          row.o_lang,
          row.s,
          row.p,
          row.o,
          row.o_type,
          row.o_lang,
          file,
        );
      else {
        fresh.add(row.s);
        if (row.p === "cascade:revisionOf") records.push(row.o);
      }
    }
    return { records, fresh };
  }

  /**
   * Adds what one file states and refreshes the steps it feeds, in one transaction. A note feeds none. A judgment
   * whose verdict no step but the lens reads, as Taking is, feeds the lens alone. Anything else refreshes every step:
   * for the records it states a revision of when it states nothing else the steps read, else for every record. The
   * rule errs towards refreshing: a file it does not know to be a note or such a judgment refreshes everything.
   */
  written(path: string, triples: readonly Triple[]): void {
    this.db.transaction(() => {
      const { records, fresh } = this.add(path, triples);
      const types = new Map<string, Set<string>>();
      const verdicts = new Map<string, string>();
      const undoes = new Set<string>();
      for (const [s, p, o] of triples) {
        if (s.termType === "BlankNode") continue;
        const subject = short(s.value);
        const predicate = short(p.value);
        if (predicate === "rdf:type") {
          const held = types.get(subject) ?? new Set();
          types.set(subject, held.add(short(o.value)));
        } else if (predicate === "cascade:verdict")
          verdicts.set(subject, short(o.value));
        else if (
          predicate === "prov:invalidated" ||
          predicate === "dct:replaces"
        )
          undoes.add(subject);
      }
      let lens = false;
      let every = false;
      // Whether what is new can change a record's current revision other than by being a revision of it.
      let ladder = false;
      for (const subject of fresh) {
        if (subject.startsWith("_:")) continue;
        const verdict = verdicts.get(subject);
        const typed = types.get(subject);
        if (typed?.has("oa:Annotation") && verdict === undefined) continue;
        if (
          typed?.has("cascade:Judgment") &&
          verdict !== undefined &&
          !STEP_VERDICTS.has(verdict) &&
          !undoes.has(subject)
        ) {
          lens = true;
          continue;
        }
        every = true;
        if (
          verdict !== undefined ||
          undoes.has(subject) ||
          typed?.has("prov:Person")
        )
          ladder = true;
      }
      if (every) this.refresh(ladder ? undefined : records);
      else if (lens) this.#fill("counts");
    });
  }

  /**
   * Works out again what the tables keep, in the order of the rules' steps: the current revision of the records
   * given, or of every record, then each later step whole.
   */
  refresh(records?: Iterable<string>): void {
    this.db.transaction(() => {
      this.refreshCurrent(records);
      for (const table of this.#steps()) {
        if (table === "in_entry") this.#groupTheSame();
        this.#fill(table);
      }
    });
  }

  #fill(table: string): void {
    this.db.exec(`DELETE FROM ${table}`);
    this.db.exec(`INSERT INTO ${table} SELECT * FROM ${table}_worked_out`);
  }

  /** Fills `same_group`: each thing a currently-same pair names, with the least thing a chain of such pairs joins it to. */
  #groupTheSame(): void {
    const least = new Map<string, string>();
    const found = (thing: string): string => {
      let root = thing;
      for (
        let next = least.get(root);
        next !== undefined && next !== root;
        next = least.get(root)
      )
        root = next;
      for (let each = thing; each !== root;) {
        const next = least.get(each) ?? root;
        least.set(each, root);
        each = next;
      }
      return root;
    };
    for (const { a, b } of this.rows("SELECT a, b FROM currently_same")) {
      const one = found(String(a));
      const other = found(String(b));
      least.set(one, one);
      least.set(other, other);
      if (one < other) least.set(other, one);
      else if (other < one) least.set(one, other);
    }
    this.db.exec("DELETE FROM same_group");
    const insert = this.#statement(
      "INSERT INTO same_group (thing, least) VALUES (?, ?)",
    );
    for (const thing of least.keys()) insert.run(thing, found(thing));
  }

  /** The tables a refresh fills after `current`, in the order their views were made. */
  #steps(): string[] {
    return this.rows(
      "SELECT name FROM sqlite_schema WHERE type = 'view' AND substr(name, -11) = '_worked_out' ORDER BY rowid",
    )
      .map(({ name }) => String(name).slice(0, -"_worked_out".length))
      .filter((table) => table !== "current");
  }

  /** Works out the current revision of the records given, or of every record, and keeps it. */
  refreshCurrent(records?: Iterable<string>): void {
    this.db.transaction(() => {
      this.db.exec("DELETE FROM asked");
      if (records === undefined)
        this.db.exec(
          "INSERT INTO asked SELECT DISTINCT o FROM statement WHERE p = 'cascade:revisionOf'",
        );
      else {
        const ask = this.#statement(
          "INSERT OR IGNORE INTO asked (record) VALUES (?)",
        );
        for (const record of records) ask.run(record);
      }
      this.db.exec(
        "DELETE FROM current WHERE record IN (SELECT record FROM asked)",
      );
      this.db.exec(
        "INSERT INTO current (record, revision, version) SELECT record, revision, version FROM current_worked_out",
      );
      this.db.exec("DELETE FROM asked");
    });
  }

  #statement(sql: string): Statement {
    let statement = this.#prepared.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.#prepared.set(sql, statement);
    }
    return statement;
  }

  /** The rows a statement answers, prepared once for its text. */
  rows(sql: string, ...parameters: readonly unknown[]): SqlRow[] {
    return this.#statement(sql).all(...parameters) as SqlRow[];
  }

  /** Every statement as a line of N-Quads, its graph the file that made it: the pod as RDF again. */
  *nquads(): IterableIterator<string> {
    const each = this.db.prepare(
      "SELECT s, p, o, o_type, o_lang, path FROM (SELECT s, p, o, o_type, o_lang, file FROM statement UNION ALL SELECT s, p, o, o_type, o_lang, file FROM restated) JOIN file ON file.id = file",
    );
    for (const row of each.iterate() as IterableIterator<
      Record<string, string>
    >)
      yield `${writtenTerm(row.s ?? "")} ${writtenTerm(row.p ?? "")} ${writtenTerm(row.o ?? "", row.o_type || undefined, row.o_lang)} <${encodeURI(row.path ?? "")}> .`;
  }
}
