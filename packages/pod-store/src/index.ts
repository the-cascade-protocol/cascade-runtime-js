import {
  type Database,
  type Statement,
  type Term,
  type Triple,
} from "@cascade-runtime/runtime";
import { type Column, layoutOf, type Table } from "./layout.js";
import { instantKey } from "./instant.js";
import { type Cell, PendingRows, type Said } from "./pending.js";
import { fileScope, kept, long, short, thing } from "./terms.js";

export * from "./current.js";
export * from "./export.js";
export * from "./facts.js";
export * from "./meanings.js";
export * from "./held.js";
export * from "./diagram.js";
export * from "./layout.js";
export * from "./reads.js";
export type { AdapterGap, DocumentGaps } from "./adapter-gaps.js";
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

type ValueColumn = Extract<Column, { holds: "value" }>;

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
  /** The column that holds a row's class, in a table whose rows hold one. */
  readonly classColumn: string | undefined;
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

/** What one file says, by subject, and the tables each has a row in by its own words. */
interface Stated {
  readonly file: number;
  readonly bySubject: ReadonlyMap<string, readonly Said[]>;
  readonly own: ReadonlyMap<string, ReadonlySet<Filled>>;
}

function listed<T>(lists: Map<string, T[]>, under: string, each: T): void {
  const list = lists.get(under);
  if (list === undefined) lists.set(under, [each]);
  else list.push(each);
}

/**
 * A pod's files as rows of the tables a layout describes (sql/layout.sql). `load` puts one file's statements in:
 * each in the column that holds it, or in `other` when none does. `statements` gives every file's statements back.
 */
export class PodStore {
  readonly #tables: Filled[];
  readonly #byName: ReadonlyMap<string, Filled>;
  /** The tables a subject has a row in by a class it is said to be, and by a property it states. */
  readonly #ofClass = new Map<string, Filled[]>();
  readonly #stating = new Map<string, Filled[]>();
  readonly #pending: PendingRows;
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
    this.#tables = layout.map((table) => ({
      table,
      properties: new Set([
        ...table.columns.flatMap((column) =>
          column.holds === "value" ? [column.property] : [],
        ),
        ...table.repeating.map((each) => each.property),
      ]),
      classColumn: table.columns.find(({ holds }) => holds === "class")?.name,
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
    for (const filled of this.#tables) {
      for (const each of filled.table.classes)
        listed(this.#ofClass, each, filled);
      for (const each of filled.table.stating)
        listed(this.#stating, each, filled);
    }
    this.#pending = new PendingRows(db, layout);
    this.#lastFile = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM file");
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

  /**
   * Loads each file, as `load` does, in one transaction: all of them land, or none of them does. The store is what it
   * would be had each been loaded alone, in this order. `reindexing` is for a load of at least as many files as the store
   * holds, by a caller that measures it after (`PendingRows.write`).
   */
  loadAll(
    files: Iterable<readonly [path: string, triples: Iterable<Triple>]>,
    { reindexing = false }: { readonly reindexing?: boolean } = {},
  ): void {
    this.transaction(() => {
      const pending = this.#pending;
      try {
        pending.begin();
        // Read before any row is pending, and kept as rows are added.
        for (const held of this.#names.keys()) this.#namesIn(held);
        // The properties and datatypes of a load are few, each said many times.
        const known = new Map<string, string>();
        const shorts = (iri: string): string => {
          let name = known.get(iri);
          if (name === undefined) known.set(iri, (name = short(iri)));
          return name;
        };
        const stated = Array.from(files, ([path, triples]) =>
          this.#stated(path, triples, shorts),
        );
        this.#read(stated);
        for (const { file, bySubject, own } of stated) {
          const tables = this.#tablesOf(bySubject, own);
          for (const [subject, said] of bySubject)
            this.#place(subject, said, file, tables.get(subject) ?? []);
          this.#placeNamedElsewhere(bySubject, tables);
        }
        pending.write(reindexing);
      } finally {
        pending.clear();
      }
    });
  }

  /** What a file says, by subject, a statement it makes twice once. */
  #stated(
    path: string,
    triples: Iterable<Triple>,
    shorts: (iri: string) => string,
  ): Stated {
    const bySubject = new Map<string, Said[]>();
    const seen = new Set<string>();
    // Only a file that names a blank node needs its scope, a digest.
    let scope: string | undefined;
    const name = (each: Triple[0]): string =>
      each.termType === "BlankNode"
        ? kept(each, (scope ??= fileScope(path)))
        : short(each.value);
    for (const [subject, predicate, object] of triples) {
      const named = name(subject);
      const literal = object.termType === "Literal";
      const said: Said = {
        property: shorts(predicate.value),
        object: literal ? object.value : name(object),
        datatype: literal ? shorts(object.datatype.value) : "",
        lang: literal ? object.language : "",
      };
      // No name, datatype or language holds a NUL, so only the object's text, the last, may.
      const key = `${named}\0${said.property}\0${said.datatype}\0${said.lang}\0${said.object}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const each = bySubject.get(named);
      if (each === undefined) bySubject.set(named, [said]);
      else each.push(said);
    }
    const own = new Map<string, Set<Filled>>();
    for (const [subject, said] of bySubject) {
      if (onlyRepeats(said)) continue;
      const tables = new Set<Filled>();
      for (const { property, object, datatype } of said) {
        if (property === TYPE && datatype === "")
          for (const each of this.#ofClass.get(object) ?? []) tables.add(each);
        for (const each of this.#stating.get(property) ?? []) tables.add(each);
      }
      own.set(subject, tables);
    }
    return { file: this.#pending.file(path), bySubject, own };
  }

  /** Reads what the store holds of the subjects the files describe, and of those they name into a table. */
  #read(stated: readonly Stated[]): void {
    const classed = new Set<string>();
    const wanted = new Map<Table, Set<string>>(
      this.#tables.map(({ table }) => [table, new Set()]),
    );
    /** What the files name by each property that names a subject into a table. */
    const named = new Map(
      this.#tables.flatMap(({ namedIn }) =>
        namedIn.map(({ property }) => [property, new Set<string>()] as const),
      ),
    );
    for (const { bySubject, own } of stated)
      for (const [subject, said] of bySubject) {
        for (const { table } of own.get(subject) ?? [])
          wanted.get(table)?.add(subject);
        for (const { property, object, datatype } of said) {
          if (datatype !== "") continue;
          if (property === TYPE) classed.add(subject);
          else named.get(property)?.add(object);
        }
      }
    // Of a subject named into a table, which tables before it have a row for it is asked too (`#placeAgain`).
    for (const [at, { namedIn }] of this.#tables.entries())
      for (const { property } of namedIn)
        for (const { table } of this.#tables.slice(0, at + 1))
          for (const object of named.get(property) ?? [])
            wanted.get(table)?.add(object);
    this.#pending.read(
      classed,
      wanted,
      new Set([...named.values()].flatMap((names) => [...names])),
    );
  }

  /**
   * The tables each subject of a file has a row in: `own`, by its classes and by what it states, and by what names it, in
   * this file or in a row already loaded. A subject named into a table may name others into tables in turn, so this
   * goes round until nothing more is found.
   */
  #tablesOf(
    bySubject: ReadonlyMap<string, readonly Said[]>,
    own: ReadonlyMap<string, ReadonlySet<Filled>>,
  ): Map<string, Filled[]> {
    const found = new Map<string, Set<Filled>>();
    const add = (subject: string, filled: Filled): boolean => {
      const set = found.get(subject) ?? new Set();
      found.set(subject, set);
      if (set.has(filled)) return false;
      set.add(filled);
      return true;
    };
    for (const [subject, tables] of own) {
      found.set(subject, new Set(tables));
      for (const filled of this.#tables)
        if (filled.namedIn.some(({ held }) => this.#namesIn(held).has(subject)))
          add(subject, filled);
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
        set.size === 0 ? [] : this.#tables.filter((each) => set.has(each)),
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
        if (!this.#pending.isA(subject, each.object, file))
          this.#pending.restated(subject, "is_a", TYPE, each.object, file);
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
      if (!held.has(each)) this.#pending.other(subject, each, file);
  }

  /** Fills, or restates, one table's row for a subject from the properties given it; gives what it held. */
  #fill(
    subject: string,
    said: readonly Said[],
    file: number,
    { table, classColumn }: Filled,
    properties: ReadonlySet<string>,
  ): Said[] {
    const held: Said[] = [];
    const pending = this.#pending;
    const existing = pending.row(table, subject);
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
      classColumn !== undefined &&
      said.some(
        ({ property, object }) =>
          property === TYPE &&
          object !== existing.cells[classColumn] &&
          table.classes.includes(object),
      )
    )
      pending.reclass(
        existing,
        table,
        subject,
        classColumn,
        this.#classOf(subject, table),
      );

    if (existing === undefined) {
      const cells = new Map<string, Said>();
      for (const column of values) {
        const only = single(column);
        if (only === undefined) continue;
        cells.set(column.name, only);
        held.push(only);
      }
      const added: Record<string, Cell> = { iri: subject, file };
      for (const column of table.columns) {
        const only = cells.get(
          column.holds === "value" || column.holds === "class"
            ? column.name
            : column.of,
        );
        if (column.holds === "class")
          added[column.name] = this.#classOf(subject, table);
        else if (only === undefined) added[column.name] = null;
        else if (column.holds === "value")
          added[column.name] = cell(only, column.integer);
        else
          added[column.name] =
            column.holds === "datatype"
              ? only.datatype
              : instantOf(only.object, only.datatype);
      }
      const row = pending.add(table, subject, added);
      for (const [name, only] of cells)
        this.#named(`${table.name}.${name}`, only.object);
      for (const each of table.repeating)
        if (properties.has(each.property))
          for (const value of said)
            if (value.property === each.property && fits(value, each)) {
              const at = cell(value, each.integer);
              pending.addValue(
                row,
                each,
                subject,
                at,
                each.instant === undefined
                  ? null
                  : instantOf(at, each.datatype),
              );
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
        existing.cells[column.name] === cell(only, column.integer) &&
        (datatype === undefined ||
          existing.cells[datatype.name] === only.datatype)
      ) {
        pending.restated(subject, table.name, column.property, "", file);
        held.push(only);
      }
    }
    for (const each of table.repeating)
      if (properties.has(each.property))
        for (const value of said)
          if (
            value.property === each.property &&
            fits(value, each) &&
            pending.hasValue(existing, each, subject, cell(value, each.integer))
          ) {
            pending.restated(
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
    const classes = this.#pending.classes(subject);
    return table.classes.filter((each) => classes.has(each)).sort()[0] ?? null;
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
                this.#pending.row(filled.table, each.object) === undefined
              )
                this.#placeAgain(each.object, filled);
      }
  }

  /** Puts what earlier files said of a subject, kept whole in `other`, into its row of one more table. */
  #placeAgain(subject: string, filled: Filled): void {
    const byFile = this.#pending.othersOf(subject);
    if (byFile.length === 0) return;
    // What a table before it, which the subject already has a row in, holds stays there.
    const before = new Set(
      this.#tables
        .slice(0, this.#tables.indexOf(filled))
        .filter((each) => this.#pending.row(each.table, subject) !== undefined)
        .flatMap((each) => [...each.properties]),
    );
    const mine = new Set(
      [...filled.properties].filter((each) => !before.has(each)),
    );
    for (const [file, said] of byFile) {
      if (onlyRepeats(said)) continue;
      for (const each of this.#fill(subject, said, file, filled, mine))
        this.#pending.unother(subject, each, file);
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
