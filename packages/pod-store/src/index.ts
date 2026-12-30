import {
  type Database,
  type Statement,
  type Term,
  type Triple,
} from "@cascade-runtime/runtime";
import { type Column, layoutOf, type Repeating, type Table } from "./layout.js";
import { instantKey } from "./instant.js";
import { fileScope, kept, long, short, thing } from "./terms.js";

export * from "./current.js";
export * from "./export.js";
export * from "./facts.js";
export * from "./meanings.js";
export * from "./held.js";
export * from "./diagram.js";
export * from "./layout.js";
export * from "./reads.js";
export type * from "./person-details.js";
export * from "./terms.js";
export * from "./matcher.js";
export * from "./medications.js";
export * from "./writes.js";
export * from "./short-references.js";
export type { Kept, StoreCalls } from "./kept.js";
export type {
  Candidate,
  CandidateReason,
  EntriesAsked,
  EntriesPage,
  VisitNotSent,
  EntryFact,
  EntryListed,
  EntrySummary,
  TakingAnswer,
} from "./calls.js";

const TYPE = "rdf:type";
/** Thrown to undo what `undone`'s work wrote. */
const UNDONE = Symbol("undone");
const WHOLE_NUMBER = /^(0|-?[1-9][0-9]{0,14})$/;

type Cell = string | number | null;
type ValueColumn = Extract<Column, { holds: "value" }>;

/** What a statement says of its subject, as `other` keeps it: a thing's kept name, or a literal's text. */
interface Said {
  readonly property: string;
  readonly object: string;
  /** '' when the object is an IRI or a blank node. */
  readonly datatype: string;
  readonly lang: string;
}

/** Whether a column, or a repeating property's table, holds this object as it is written. */
function fits(
  said: Said,
  {
    datatype,
    anyLiteral,
    integer,
  }: { datatype?: string; anyLiteral?: true; integer: boolean },
): boolean {
  if (said.datatype === "")
    return datatype === undefined && anyLiteral !== true;
  return (
    said.lang === "" &&
    (anyLiteral === true || said.datatype === datatype) &&
    (!integer || WHOLE_NUMBER.test(said.object))
  );
}

function cell(said: Said, integer: boolean): string | number {
  return integer ? Number(said.object) : said.object;
}

function term(value: Cell, datatype: string | undefined): Term {
  if (datatype === undefined) return thing(String(value));
  return {
    termType: "Literal",
    value: String(value),
    language: "",
    datatype: { termType: "NamedNode", value: long(datatype) },
  };
}

function instantOf(value: Cell, datatype: string | undefined): Cell {
  return datatype === undefined || value === null
    ? null
    : instantKey(String(value), long(datatype));
}

/** Whether a file says of the subject only which states it repeats, as an import's says of a document described in its own file. */
const onlyRepeats = (said: readonly Said[]): boolean =>
  said.every(({ property }) => property === "cascade:repeatsState");

interface Filled {
  readonly table: Table;
  /** The properties its columns and repeating tables hold. */
  readonly properties: ReadonlySet<string>;
  readonly insert: Statement;
  readonly row: Statement;
  /** Puts a row's class, in a table whose rows hold one, in the column named. */
  readonly reclass:
    { readonly column: string; readonly put: Statement } | undefined;
  readonly repeating: ReadonlyMap<
    Repeating,
    { readonly add: Statement; readonly has: Statement }
  >;
  /**
   * Each way a row of another table names a subject into this one: by the property, in a row of the table, whose
   * column `held` (`<table>.<column>`) holds the names.
   */
  readonly namedIn: readonly {
    readonly property: string;
    readonly table: string;
    readonly held: string;
  }[];
}

/**
 * A pod's files as rows of the tables a layout describes (sql/layout.sql). `load` puts one file's statements in:
 * each in the column that holds it, or in `other` when none does. `statements` gives every file's statements back.
 */
export class PodStore {
  readonly #tables: Filled[];
  readonly #byName: ReadonlyMap<string, Filled>;
  readonly #newFile: Statement;
  readonly #isA: Statement;
  readonly #classes: Statement;
  readonly #restated: Statement;
  readonly #other: Statement;
  readonly #othersOf: Statement;
  readonly #unother: Statement;
  readonly #lastFile: Statement;
  /**
   * The names each column that names subjects into a table holds (`<table>.<column>`), read from the database once, on
   * first use, and kept as rows are added: so whether a row names a subject is looked up in memory, not asked per file.
   */
  readonly #names = new Map<string, Set<string> | undefined>();
  /** `#statements`' reads, by their SQL: a few for each table, of every subject or of those asked, prepared once. */
  readonly #reads = new Map<string, Statement>();
  #spoiled = false;
  #undoings = 0;
  #worked: number;

  /** Over a database the layout has been run in. */
  constructor(
    readonly db: Database,
    readonly layout: readonly Table[],
  ) {
    const holding = (table: Table, property: string): string | undefined => {
      const column = table.columns.find(
        (each) => each.holds === "value" && each.property === property,
      );
      if (column !== undefined) return `${table.name}.${column.name}`;
      const each = table.repeating.find((one) => one.property === property);
      return each === undefined ? undefined : `${each.name}.${each.object}`;
    };
    const reclass = (table: Table): Filled["reclass"] => {
      const column = table.columns.find(({ holds }) => holds === "class")?.name;
      return column === undefined
        ? undefined
        : {
            column,
            put: db.prepare(
              `UPDATE ${table.name} SET ${column} = ? WHERE iri = ?`,
            ),
          };
    };
    this.#tables = layout.map((table) => ({
      table,
      properties: new Set([
        ...table.columns.flatMap((column) =>
          column.holds === "value" ? [column.property] : [],
        ),
        ...table.repeating.map((each) => each.property),
      ]),
      insert: db.prepare(
        `INSERT INTO ${table.name} (iri, file${table.columns.map(({ name }) => `, ${name}`).join("")}) VALUES (?, ?${", ?".repeat(table.columns.length)})`,
      ),
      row: db.prepare(`SELECT * FROM ${table.name} WHERE iri = ?`),
      reclass: reclass(table),
      repeating: new Map(
        table.repeating.map((each) => [
          each,
          {
            add: db.prepare(
              `INSERT INTO ${each.name} (${each.subject}, ${each.object}${each.instant === undefined ? "" : `, ${each.instant}`}) VALUES (?, ?${each.instant === undefined ? "" : ", ?"})`,
            ),
            has: db.prepare(
              `SELECT 1 FROM ${each.name} WHERE ${each.subject} = ? AND ${each.object} = ?`,
            ),
          },
        ]),
      ),
      namedIn: table.namedBy.map(({ property, table: by }) => {
        const owner = layout.find((each) => each.name === by);
        const held = owner === undefined ? undefined : holding(owner, property);
        if (held === undefined)
          throw new Error(
            `layout: ${table.name} is named by nothing ${by} holds`,
          );
        this.#names.set(held, undefined);
        return { property, table: by, held };
      }),
    }));
    this.#byName = new Map(this.#tables.map((each) => [each.table.name, each]));
    this.#newFile = db.prepare(
      "INSERT INTO file (path) VALUES (?) RETURNING id",
    );
    this.#isA = db.prepare(
      "INSERT OR IGNORE INTO is_a (subject, class, file) VALUES (?, ?, ?)",
    );
    this.#classes = db.prepare("SELECT class FROM is_a WHERE subject = ?");
    this.#restated = db.prepare(
      "INSERT OR IGNORE INTO restated (subject, tbl, property, object, file) VALUES (?, ?, ?, ?, ?)",
    );
    this.#other = db.prepare(
      "INSERT INTO other (subject, predicate, object, datatype, lang, file) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.#othersOf = db.prepare(
      "SELECT predicate, object, datatype, lang, file FROM other WHERE subject = ? ORDER BY file",
    );
    this.#lastFile = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM file");
    this.#unother = db.prepare(
      "DELETE FROM other WHERE subject = ? AND predicate = ? AND object = ? AND datatype = ? AND lang = ? AND file = ?",
    );
    this.#worked = this.loads;
  }

  /** A new store: the layout's SQL run in an empty database. */
  static made(db: Database, layoutSql: string): PodStore {
    db.exec(layoutSql);
    return PodStore.reopened(db, layoutSql);
  }

  /** A store kept from an earlier session: a database the layout's SQL was run in once already. */
  static reopened(db: Database, layoutSql: string): PodStore {
    return new PodStore(
      db,
      layoutOf(layoutSql).map((table) =>
        table.classesIn === undefined
          ? table
          : {
              ...table,
              classes: db
                .prepare(`SELECT class FROM ${table.classesIn.name}`)
                .all()
                .map((row) => String(row["class"])),
            },
      ),
    );
  }

  /**
   * The number of the last file the store holds: it grows with each file `load` takes in, and a load a transaction undid
   * leaves it as it was. A kept store compares it to see what it has not kept.
   */
  get loads(): number {
    return Number(this.#lastFile.get()?.["id"]);
  }

  /**
   * The number of the last file whose records what is worked out from the rows was worked out for (`workedOut`): the
   * files after it were loaded since, as a matcher run loads what it files. A load a transaction undid lowers it with
   * `loads`. A store opened is taken as worked out for every file it holds.
   */
  get worked(): number {
    return this.#worked;
  }

  /** Notes that what is worked out from the rows is worked out for every file the store holds. */
  workedOut(): void {
    this.#worked = this.loads;
  }

  /**
   * Runs `work` in one transaction. When it throws, what it wrote is undone, and so is what the store keeps in memory of
   * the rows.
   */
  transaction<T>(work: () => T): T {
    try {
      return this.db.transaction(work);
    } catch (error) {
      this.#forget();
      throw error;
    }
  }

  /**
   * Runs a pod's step, whose work waits on the pod's files, in one savepoint: what it wrote to the store is kept, or,
   * when it throws, undone, and so is what the store keeps in memory of the rows. The pod runs one step at a time, so
   * no other step writes meanwhile; but a read made while the step waits, as the model's tools make, is not queued
   * behind it, and sees the rows the step has written so far, which it may yet undo.
   */
  async step<T>(work: () => Promise<T>): Promise<T> {
    this.db.exec("SAVEPOINT step");
    let done: T;
    try {
      done = await work();
    } catch (error) {
      this.#ended("ROLLBACK TO step; RELEASE step");
      this.#forget();
      throw error;
    }
    this.#ended("RELEASE step");
    return done;
  }

  /**
   * Ends a step's savepoint with `sql`. SQLite may have rolled the whole transaction back itself (on SQLITE_FULL, IOERR,
   * NOMEM or BUSY), the savepoint with it, and what the step wrote after that was not in it: then the store is not what
   * it was, and the step still gives what it did, or throws its own error, not the savepoint's.
   */
  #ended(sql: string): void {
    try {
      this.db.exec(sql);
    } catch {
      this.#spoiled = true;
      this.#forget();
    }
  }

  /**
   * Whether a step that threw could not be undone through its savepoint, so the store may hold some of what the step
   * wrote: it is not kept as holding the pod, and is made again at the next open.
   */
  get spoiled(): boolean {
    return this.#spoiled;
  }

  /**
   * How many times what the store wrote was undone: what a statement or a temporary table made since is gone with it, so
   * whatever was prepared against them is made again.
   */
  get undoings(): number {
    return this.#undoings;
  }

  /** Runs `work` and undoes what it wrote, leaving the database and what the store keeps in memory as they were. */
  undone<T>(work: () => T): T {
    let done: { readonly value: T } | undefined;
    try {
      this.transaction(() => {
        done = { value: work() };
        throw UNDONE;
      });
    } catch (error) {
      if (error !== UNDONE) throw error;
    }
    if (done === undefined) throw new Error("undone: the work did not run");
    return done.value;
  }

  /**
   * Forgets the names read from the database, to read them again when next asked, and lowers `worked` to what the store
   * holds once a transaction undid what it loaded.
   */
  #forget(): void {
    this.#undoings += 1;
    for (const held of this.#names.keys()) this.#names.set(held, undefined);
    this.#worked = Math.min(this.#worked, this.loads);
  }

  /**
   * Puts the statements of the file at `path` in, a statement the file makes twice once. A path is loaded once: a second
   * file at it is refused. Load a pod's files in a fixed order, so which file each row came from is fixed too.
   */
  load(path: string, triples: Iterable<Triple>): void {
    this.loadAll([[path, triples]]);
  }

  /** Loads each file, as `load` does, in one transaction: all of them land, or none of them does. */
  loadAll(
    files: Iterable<readonly [path: string, triples: Iterable<Triple>]>,
  ): void {
    this.transaction(() => {
      for (const [path, triples] of files) this.#loadFile(path, triples);
    });
  }

  #loadFile(path: string, triples: Iterable<Triple>): void {
    const file = Number(this.#newFile.get(path)?.["id"]);
    const bySubject = new Map<string, Said[]>();
    const seen = new Set<string>();
    const scope = fileScope(path);
    for (const [subject, predicate, object] of triples) {
      const named = kept(subject, scope);
      const said: Said =
        object.termType === "Literal"
          ? {
              property: short(predicate.value),
              object: object.value,
              datatype: short(object.datatype.value),
              lang: object.language,
            }
          : {
              property: short(predicate.value),
              object: kept(object, scope),
              datatype: "",
              lang: "",
            };
      const key = JSON.stringify([named, said]);
      if (seen.has(key)) continue;
      seen.add(key);
      const each = bySubject.get(named);
      if (each === undefined) bySubject.set(named, [said]);
      else each.push(said);
    }
    const tables = this.#tablesOf(bySubject);
    for (const [subject, said] of bySubject)
      this.#place(subject, said, file, tables.get(subject) ?? []);
    this.#placeNamedElsewhere(bySubject, tables);
  }

  /**
   * The tables each subject of a file has a row in: by its classes, by what it states, and by what names it, in
   * this file or in a row already loaded. A subject named into a table may name others into tables in turn, so this
   * goes round until nothing more is found.
   */
  #tablesOf(
    bySubject: ReadonlyMap<string, readonly Said[]>,
  ): Map<string, Filled[]> {
    const found = new Map<string, Set<Filled>>();
    const add = (subject: string, filled: Filled): boolean => {
      const set = found.get(subject) ?? new Set();
      found.set(subject, set);
      if (set.has(filled)) return false;
      set.add(filled);
      return true;
    };
    for (const [subject, said] of bySubject) {
      if (onlyRepeats(said)) continue;
      const classes = said.flatMap((each) =>
        each.property === TYPE && each.datatype === "" ? [each.object] : [],
      );
      for (const filled of this.#tables) {
        const { classes: of, stating } = filled.table;
        if (
          of.some((each) => classes.includes(each)) ||
          stating.some((each) => said.some((s) => s.property === each)) ||
          filled.namedIn.some(({ held }) => this.#namesIn(held).has(subject))
        )
          add(subject, filled);
      }
    }
    for (let more = true; more;) {
      more = false;
      for (const filled of this.#tables)
        for (const { property, table } of filled.namedIn) {
          const by = this.#filled(table);
          for (const [subject, said] of bySubject)
            if (found.get(subject)?.has(by) === true)
              for (const each of said)
                if (
                  each.property === property &&
                  each.datatype === "" &&
                  !onlyRepeats(bySubject.get(each.object) ?? []) &&
                  add(each.object, filled)
                )
                  more = true;
        }
    }
    return new Map(
      [...found].map(([subject, set]) => [
        subject,
        this.#tables.filter((each) => set.has(each)),
      ]),
    );
  }

  /** The names the column holds, `<table>.<column>`. */
  #namesIn(held: string): Set<string> {
    let names = this.#names.get(held);
    if (names === undefined) {
      const [table, column] = held.split(".") as [string, string];
      names = new Set(
        this.db
          .prepare(`SELECT DISTINCT ${column} AS name FROM ${table}`)
          .all()
          .map((row) => String(row["name"])),
      );
      this.#names.set(held, names);
    }
    return names;
  }

  /** Notes a name a row now holds in a column that names subjects, when the names are kept in memory. */
  #named(held: string, name: string | number | null): void {
    if (name !== null) this.#names.get(held)?.add(String(name));
  }

  #filled(name: string): Filled {
    const filled = this.#byName.get(name);
    if (filled === undefined) throw new Error(`layout: no table ${name}`);
    return filled;
  }

  /**
   * Puts what a subject says in one file into its rows. Each property goes to the first of the subject's tables
   * that holds it. A row another file made stays that file's: a statement of the same value is noted as restated,
   * and any other is kept whole in `other`.
   */
  #place(
    subject: string,
    said: readonly Said[],
    file: number,
    tables: readonly Filled[],
  ): void {
    const held = new Set<Said>();
    for (const each of said)
      if (each.property === TYPE && each.datatype === "") {
        if (this.#isA.run(subject, each.object, file).changes === 0)
          this.#restated.run(subject, "is_a", TYPE, each.object, file);
        held.add(each);
      }

    const claimed = new Set<string>();
    for (const filled of tables) {
      const mine = new Set(
        [...filled.properties].filter((each) => !claimed.has(each)),
      );
      for (const each of mine) claimed.add(each);
      for (const each of this.#fill(subject, said, file, filled, mine))
        held.add(each);
    }

    for (const each of said)
      if (!held.has(each))
        this.#other.run(
          subject,
          each.property,
          each.object,
          each.datatype,
          each.lang,
          file,
        );
  }

  /** Fills, or restates, one table's row for a subject from the properties given it; gives what it held. */
  #fill(
    subject: string,
    said: readonly Said[],
    file: number,
    { table, insert, row, reclass, repeating }: Filled,
    properties: ReadonlySet<string>,
  ): Said[] {
    const held: Said[] = [];
    const existing = row.get(subject) as Record<string, Cell> | undefined;
    const values = table.columns.filter(
      (column): column is ValueColumn =>
        column.holds === "value" && properties.has(column.property),
    );
    const single = (column: ValueColumn): Said | undefined => {
      const same = said.filter((each) => each.property === column.property);
      const [only] = same;
      return same.length === 1 && only !== undefined && fits(only, column)
        ? only
        : undefined;
    };

    // A class a later file gives counts as one the row's own file gave, so the files' order decides nothing.
    if (
      existing !== undefined &&
      reclass !== undefined &&
      said.some(
        ({ property, object }) =>
          property === TYPE &&
          object !== existing[reclass.column] &&
          table.classes.includes(object),
      )
    )
      reclass.put.run(this.#classOf(subject, table), subject);

    if (existing === undefined) {
      const cells = new Map<string, Said>();
      for (const column of values) {
        const only = single(column);
        if (only === undefined) continue;
        cells.set(column.name, only);
        held.push(only);
      }
      insert.run(
        subject,
        file,
        ...table.columns.map((column): Cell => {
          if (column.holds === "class") return this.#classOf(subject, table);
          if (column.holds === "value") {
            const only = cells.get(column.name);
            return only === undefined ? null : cell(only, column.integer);
          }
          const only = cells.get(column.of);
          if (column.holds === "datatype") return only?.datatype ?? null;
          return only === undefined
            ? null
            : instantOf(only.object, only.datatype);
        }),
      );
      for (const [name, only] of cells)
        this.#named(`${table.name}.${name}`, only.object);
      for (const [each, { add }] of repeating)
        if (properties.has(each.property))
          for (const value of said)
            if (value.property === each.property && fits(value, each)) {
              const at = cell(value, each.integer);
              if (each.instant === undefined) add.run(subject, at);
              else add.run(subject, at, instantOf(at, each.datatype));
              this.#named(`${each.name}.${each.object}`, at);
              held.push(value);
            }
      return held;
    }

    for (const column of values) {
      const only = single(column);
      if (only === undefined) continue;
      const datatype = table.columns.find(
        (each) => each.holds === "datatype" && each.of === column.name,
      );
      if (
        existing[column.name] === cell(only, column.integer) &&
        (datatype === undefined || existing[datatype.name] === only.datatype)
      ) {
        this.#restated.run(subject, table.name, column.property, "", file);
        held.push(only);
      }
    }
    for (const [each, { has }] of repeating)
      if (properties.has(each.property))
        for (const value of said)
          if (
            value.property === each.property &&
            fits(value, each) &&
            has.get(subject, cell(value, each.integer)) !== undefined
          ) {
            this.#restated.run(
              subject,
              each.name,
              each.property,
              value.object,
              file,
            );
            held.push(value);
          }
    return held;
  }

  /** Which of a table's classes a subject is, the first in text order where it is several. */
  #classOf(subject: string, table: Table): Cell {
    const classes = this.#classes
      .all(subject)
      .map((each) => String(each["class"]));
    return (
      table.classes.filter((each) => classes.includes(each)).sort()[0] ?? null
    );
  }

  /**
   * A row of this file may name, into a table, a subject only earlier files describe: what they said of it is in
   * `other`, and goes into its new row now.
   */
  #placeNamedElsewhere(
    bySubject: ReadonlyMap<string, readonly Said[]>,
    tables: ReadonlyMap<string, readonly Filled[]>,
  ): void {
    for (const filled of this.#tables)
      for (const { property, table } of filled.namedIn) {
        const by = this.#filled(table);
        for (const [subject, said] of bySubject)
          if (tables.get(subject)?.includes(by) === true)
            for (const each of said)
              if (
                each.property === property &&
                each.datatype === "" &&
                !bySubject.has(each.object) &&
                filled.row.get(each.object) === undefined
              )
                this.#placeAgain(each.object, filled);
      }
  }

  /** Puts what earlier files said of a subject, kept whole in `other`, into its row of one more table. */
  #placeAgain(subject: string, filled: Filled): void {
    const byFile = new Map<number, Said[]>();
    for (const row of this.#othersOf.all(subject)) {
      const file = Number(row["file"]);
      const said: Said = {
        property: String(row["predicate"]),
        object: String(row["object"]),
        datatype: String(row["datatype"]),
        lang: String(row["lang"]),
      };
      const each = byFile.get(file);
      if (each === undefined) byFile.set(file, [said]);
      else each.push(said);
    }
    if (byFile.size === 0) return;
    // What a table before it, which the subject already has a row in, holds stays there.
    const before = new Set(
      this.#tables
        .slice(0, this.#tables.indexOf(filled))
        .filter((each) => each.row.get(subject) !== undefined)
        .flatMap((each) => [...each.properties]),
    );
    const mine = new Set(
      [...filled.properties].filter((each) => !before.has(each)),
    );
    for (const [file, said] of byFile) {
      if (onlyRepeats(said)) continue;
      for (const each of this.#fill(subject, said, file, filled, mine))
        this.#unother.run(
          subject,
          each.property,
          each.object,
          each.datatype,
          each.lang,
          file,
        );
    }
  }

  /** Every statement the loaded files made, each with the path of its file. */
  statements(): IterableIterator<readonly [path: string, Triple]> {
    return this.#statements(undefined);
  }

  /**
   * The statements the loaded files made of these subjects, IRIs, each with the path of its file: read by each table's
   * key, so their cost follows how much is said of them, not the pod's size.
   */
  statementsOf(
    subjects: readonly string[],
  ): IterableIterator<readonly [path: string, Triple]> {
    return this.#statements(JSON.stringify(subjects.map(short)));
  }

  /** The statements of the subjects `asked`, a JSON array of kept names, or of every subject when it is undefined. */
  *#statements(
    asked: string | undefined,
  ): IterableIterator<readonly [path: string, Triple]> {
    const of = (column: string): string =>
      asked === undefined
        ? ""
        : ` AND ${column} IN (SELECT value FROM json_each(?))`;
    const rows = (sql: string): IterableIterator<Record<string, Cell>> => {
      let statement = this.#reads.get(sql);
      if (statement === undefined) {
        statement = this.db.prepare(sql);
        this.#reads.set(sql, statement);
      }
      const times = (sql.match(/json_each\(\?\)/g) ?? []).length;
      return statement.iterate(
        ...Array<string>(times).fill(asked ?? ""),
      ) as IterableIterator<Record<string, Cell>>;
    };
    const named = (name: string): Term & { termType: "NamedNode" } => ({
      termType: "NamedNode",
      value: long(name),
    });
    const subjectOf = (value: Cell): Triple[0] =>
      thing(String(value)) as Triple[0];

    for (const row of rows(
      `SELECT subject, class, file.path AS file_path FROM is_a JOIN file ON file.id = is_a.file WHERE 1${of("subject")}
       UNION ALL
       SELECT subject, object, file.path FROM restated JOIN file ON file.id = restated.file
       WHERE tbl = 'is_a'${of("subject")}`,
    ))
      yield [
        String(row["file_path"]),
        [
          subjectOf(row["subject"] ?? null),
          named(TYPE),
          named(String(row["class"])),
        ],
      ];

    for (const table of this.layout) {
      const values = table.columns.filter(
        (column): column is ValueColumn => column.holds === "value",
      );
      const datatypeOf = (
        column: ValueColumn,
        row: Record<string, Cell>,
      ): string | undefined => {
        if (column.anyLiteral !== true) return column.datatype;
        const each = table.columns.find(
          (one) => one.holds === "datatype" && one.of === column.name,
        );
        return each === undefined ? undefined : String(row[each.name]);
      };
      for (const row of rows(
        `SELECT t.*, file.path AS file_path FROM ${table.name} t JOIN file ON file.id = t.file WHERE 1${of("t.iri")}`,
      ))
        for (const column of values) {
          const value = row[column.name] ?? null;
          if (value !== null)
            yield [
              String(row["file_path"]),
              [
                subjectOf(row["iri"] ?? null),
                named(column.property),
                term(value, datatypeOf(column, row)),
              ],
            ];
        }
      for (const row of rows(
        `SELECT t.*, r.property AS restated_property, file.path AS file_path FROM restated r
         JOIN ${table.name} t ON t.iri = r.subject JOIN file ON file.id = r.file
         WHERE r.tbl = '${table.name}'${of("r.subject")}`,
      ))
        for (const column of values)
          if (column.property === row["restated_property"])
            yield [
              String(row["file_path"]),
              [
                subjectOf(row["iri"] ?? null),
                named(column.property),
                term(row[column.name] ?? null, datatypeOf(column, row)),
              ],
            ];
      for (const each of table.repeating)
        for (const row of rows(
          `SELECT r.${each.subject} AS subject, r.${each.object} AS object, file.path AS file_path FROM ${each.name} r JOIN ${table.name} t ON t.iri = r.${each.subject} JOIN file ON file.id = t.file
           WHERE 1${of(`r.${each.subject}`)}
           UNION ALL
           SELECT subject, object, file.path FROM restated JOIN file ON file.id = restated.file
           WHERE tbl = '${each.name}'${of("subject")}`,
        ))
          yield [
            String(row["file_path"]),
            [
              subjectOf(row["subject"] ?? null),
              named(each.property),
              term(row["object"] ?? null, each.datatype),
            ],
          ];
    }

    for (const row of rows(
      `SELECT subject, predicate, object, datatype, lang, file.path AS file_path FROM other
       JOIN file ON file.id = other.file WHERE 1${of("subject")}`,
    )) {
      const datatype = String(row["datatype"]);
      yield [
        String(row["file_path"]),
        [
          subjectOf(row["subject"] ?? null),
          named(String(row["predicate"])),
          datatype === ""
            ? thing(String(row["object"]))
            : {
                termType: "Literal",
                value: String(row["object"]),
                language: String(row["lang"]),
                datatype: { termType: "NamedNode", value: long(datatype) },
              },
        ],
      ];
    }
  }
}
