import type { Database, Statement } from "@cascade-runtime/runtime";
import { inserter } from "./batch.js";
import type { Repeating, Table } from "./layout.js";

export type Cell = string | number | null;

/** What a statement says of its subject, as `other` keeps it: a thing's kept name, or a literal's text. */
export interface Said {
  readonly property: string;
  readonly object: string;
  /** '' when the object is an IRI or a blank node. */
  readonly datatype: string;
  readonly lang: string;
}

/** A subject's row in one table: one the database holds, or one the load adds, with its repeating properties' values. */
export interface Row {
  readonly cells: Record<string, Cell>;
  readonly added?: ReadonlyMap<Repeating, Set<Cell>>;
}

type Insert = ReturnType<typeof inserter>;

/** Up to this many subjects are looked up one by one, as each is met; more are asked of the database in one statement. */
const FEW = 16;

/** Rows in the order of a table's key, in which SQLite fills it fastest: by the values at `positions`. */
const inOrderOf = (rows: Cell[][], ...positions: number[]): Cell[][] =>
  rows.sort((one, other) => {
    for (const at of positions) {
      const a = one[at] as string;
      const b = other[at] as string;
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  });

/**
 * The rows of one load, kept in memory until `write` puts them in the database, table by table and many to a statement.
 * What is asked of a subject meanwhile is answered from the database's rows and these together, as if each file's had
 * been written before the next was read.
 */
export class PendingRows {
  readonly #lastFile: Statement;
  readonly #classesOf: Statement;
  readonly #manyClasses: Statement;
  readonly #othersOf: Statement;
  readonly #manyOthers: Statement;
  readonly #unother: Statement;
  readonly #indexesOfOther: Statement;
  /** The statements that put a class in its column, by table and column, each prepared when first run. */
  readonly #reclassing = new Map<string, Statement>();
  readonly #tables: ReadonlyMap<
    Table,
    {
      readonly one: Statement;
      readonly many: Statement;
      readonly insert: Insert;
    }
  >;
  readonly #repeating: ReadonlyMap<
    Repeating,
    { readonly has: Statement; readonly insert: Insert }
  >;
  readonly #insert: Readonly<
    Record<"file" | "is_a" | "restated" | "other", Insert>
  >;

  #last = 0;
  #files: Cell[][] = [];
  #isA: Cell[][] = [];
  #restated: Cell[][] = [];
  readonly #values = new Map<Repeating, Cell[][]>();
  /** The rows met, by table and subject: `undefined` for a subject the table has no row for. */
  readonly #rows = new Map<Table, Map<string, Row | undefined>>();
  readonly #classes = new Map<string, Set<string>>();
  /** What `other` holds of the subjects asked for, by file, the earliest first. */
  readonly #heldOthers = new Map<string, Map<number, Said[]>>();
  /** What the load adds to `other`, by subject and file, the earliest first. */
  readonly #others = new Map<string, Map<number, Said[]>>();

  constructor(
    private readonly db: Database,
    private readonly layout: readonly Table[],
  ) {
    // The names asked for are read first, so each is looked up by the table's key whatever the planner believes.
    const many = (columns: string, table: string, key: string): Statement =>
      db.prepare(
        `SELECT ${columns} FROM json_each(?) asked CROSS JOIN ${table} ON ${table}.${key} = asked.value`,
      );
    const others = "subject, predicate, object, datatype, lang, file";
    this.#lastFile = db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM file");
    this.#classesOf = db.prepare("SELECT class FROM is_a WHERE subject = ?");
    this.#manyClasses = many("subject, class", "is_a", "subject");
    this.#othersOf = db.prepare(
      `SELECT ${others} FROM other WHERE subject = ? ORDER BY file`,
    );
    this.#manyOthers = db.prepare(
      `SELECT ${others} FROM json_each(?) asked CROSS JOIN other ON other.subject = asked.value ORDER BY other.file`,
    );
    this.#unother = db.prepare(
      "DELETE FROM other WHERE subject = ? AND predicate = ? AND object = ? AND datatype = ? AND lang = ? AND file = ?",
    );
    this.#indexesOfOther = db.prepare(
      "SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'other' AND sql IS NOT NULL ORDER BY rowid",
    );
    this.#tables = new Map(
      layout.map((table) => {
        const names = ["iri", "file", ...table.columns.map(({ name }) => name)];
        return [
          table,
          {
            one: db.prepare(`SELECT * FROM ${table.name} WHERE iri = ?`),
            many: many(`${table.name}.*`, table.name, "iri"),
            insert: inserter(
              db,
              `INSERT INTO ${table.name} (${names.join(", ")}) VALUES`,
              names.length,
            ),
          },
        ];
      }),
    );
    this.#repeating = new Map(
      layout.flatMap(({ repeating }) =>
        repeating.map((each) => {
          const names = [each.subject, each.object, each.instant ?? []].flat();
          return [
            each,
            {
              has: db.prepare(
                `SELECT 1 FROM ${each.name} WHERE ${each.subject} = ? AND ${each.object} = ?`,
              ),
              insert: inserter(
                db,
                `INSERT INTO ${each.name} (${names.join(", ")}) VALUES`,
                names.length,
              ),
            },
          ];
        }),
      ),
    );
    this.#insert = {
      file: inserter(db, "INSERT INTO file (id, path) VALUES", 2),
      is_a: inserter(db, "INSERT INTO is_a (subject, class, file) VALUES", 3),
      restated: inserter(
        db,
        "INSERT OR IGNORE INTO restated (subject, tbl, property, object, file) VALUES",
        5,
      ),
      other: inserter(db, `INSERT INTO other (${others}) VALUES`, 6),
    };
  }

  /** Starts a load; `clear` ends it, however it went. */
  begin(): void {
    this.#last = Number(this.#lastFile.get()?.["id"]);
  }

  /** Drops the load's rows, written or not. */
  clear(): void {
    this.#files = [];
    this.#isA = [];
    this.#restated = [];
    for (const met of [
      this.#values,
      this.#rows,
      this.#classes,
      this.#heldOthers,
      this.#others,
    ])
      met.clear();
  }

  /** Reads what the database holds of many subjects at once; of a few, nothing, since each is looked up as it is met. */
  read(
    classed: ReadonlySet<string>,
    wanted: ReadonlyMap<Table, ReadonlySet<string>>,
    named: ReadonlySet<string>,
  ): void {
    if (classed.size > FEW) {
      for (const subject of classed) this.#classes.set(subject, new Set());
      for (const row of this.#manyClasses.all(JSON.stringify([...classed])))
        this.#classes.get(String(row["subject"]))?.add(String(row["class"]));
    }
    for (const [table, subjects] of wanted) {
      if (subjects.size <= FEW) continue;
      const rows = this.#rowsOf(table);
      for (const subject of subjects) rows.set(subject, undefined);
      for (const cells of this.#tables
        .get(table)
        ?.many.all(JSON.stringify([...subjects])) ?? [])
        rows.set(String(cells["iri"]), {
          cells: cells as Record<string, Cell>,
        });
    }
    if (named.size > FEW) {
      for (const subject of named) this.#heldOthers.set(subject, new Map());
      this.#keepOthers(this.#manyOthers.all(JSON.stringify([...named])));
    }
  }

  #keepOthers(rows: readonly Record<string, unknown>[]): void {
    for (const row of rows)
      put(this.#heldOthers, String(row["subject"]), Number(row["file"]), {
        property: String(row["predicate"]),
        object: String(row["object"]),
        datatype: String(row["datatype"]),
        lang: String(row["lang"]),
      });
  }

  /** The number of the next file, at `path`. */
  file(path: string): number {
    this.#last += 1;
    this.#files.push([this.#last, path]);
    return this.#last;
  }

  /** The classes a subject is said to be so far. */
  classes(subject: string): ReadonlySet<string> {
    return this.#classesHeld(subject);
  }

  #classesHeld(subject: string): Set<string> {
    let classes = this.#classes.get(subject);
    if (classes === undefined) {
      classes = new Set(
        this.#classesOf.all(subject).map((row) => String(row["class"])),
      );
      this.#classes.set(subject, classes);
    }
    return classes;
  }

  /** Notes a class of a subject; false when it is said to be one already. */
  isA(subject: string, of: string, file: number): boolean {
    const classes = this.#classesHeld(subject);
    if (classes.has(of)) return false;
    classes.add(of);
    this.#isA.push([subject, of, file]);
    return true;
  }

  restated(
    subject: string,
    table: string,
    property: string,
    object: string,
    file: number,
  ): void {
    this.#restated.push([subject, table, property, object, file]);
  }

  #rowsOf(table: Table): Map<string, Row | undefined> {
    let rows = this.#rows.get(table);
    if (rows === undefined) this.#rows.set(table, (rows = new Map()));
    return rows;
  }

  /** The subject's row in the table, if it has one. */
  row(table: Table, subject: string): Row | undefined {
    const rows = this.#rowsOf(table);
    if (rows.has(subject)) return rows.get(subject);
    const cells = this.#tables.get(table)?.one.get(subject) as
      Record<string, Cell> | undefined;
    const row = cells === undefined ? undefined : { cells };
    rows.set(subject, row);
    return row;
  }

  add(table: Table, subject: string, cells: Record<string, Cell>): Row {
    const row = {
      cells,
      added: new Map(table.repeating.map((each) => [each, new Set<Cell>()])),
    };
    this.#rowsOf(table).set(subject, row);
    return row;
  }

  /** Adds a value of a repeating property to a row this load adds. */
  addValue(
    row: Row,
    each: Repeating,
    subject: string,
    value: Cell,
    instant: Cell,
  ): void {
    row.added?.get(each)?.add(value);
    const values = [subject, value];
    if (each.instant !== undefined) values.push(instant);
    const rows = this.#values.get(each);
    if (rows === undefined) this.#values.set(each, [values]);
    else rows.push(values);
  }

  /** Whether the subject's row holds the value of a repeating property. */
  hasValue(row: Row, each: Repeating, subject: string, value: Cell): boolean {
    return (
      row.added?.get(each)?.has(value) ??
      this.#repeating.get(each)?.has.get(subject, value) !== undefined
    );
  }

  /** Puts the class a row is for in its column. */
  reclass(
    row: Row,
    table: Table,
    subject: string,
    column: string,
    to: Cell,
  ): void {
    row.cells[column] = to;
    if (row.added !== undefined) return;
    const key = `${table.name}.${column}`;
    let statement = this.#reclassing.get(key);
    if (statement === undefined) {
      statement = this.db.prepare(
        `UPDATE ${table.name} SET ${column} = ? WHERE iri = ?`,
      );
      this.#reclassing.set(key, statement);
    }
    statement.run(to, subject);
  }

  other(subject: string, said: Said, file: number): void {
    put(this.#others, subject, file, said);
  }

  /** What `other` holds of a subject so far, each file's apart, the earliest first. */
  othersOf(subject: string): (readonly [file: number, said: Said[]])[] {
    if (!this.#heldOthers.has(subject)) {
      this.#heldOthers.set(subject, new Map());
      this.#keepOthers(this.#othersOf.all(subject));
    }
    return [
      ...(this.#heldOthers.get(subject) ?? []),
      ...(this.#others.get(subject) ?? []),
    ].map(([file, said]) => [file, [...said]]);
  }

  /** Takes a statement back out of `other`: a row holds it now. */
  unother(subject: string, said: Said, file: number): void {
    const added = this.#others.get(subject)?.get(file);
    const from = added ?? this.#heldOthers.get(subject)?.get(file);
    from?.splice(from.indexOf(said), 1);
    if (added === undefined)
      this.#unother.run(
        subject,
        said.property,
        said.object,
        said.datatype,
        said.lang,
        file,
      );
  }

  /**
   * Writes the load's rows. `reindexing` drops the indexes of `other` first and makes them again from the whole table,
   * which is faster for a load of as many rows as the table holds, and leaves the planner no statistics of them: the
   * caller measures the store after.
   */
  write(reindexing: boolean): void {
    this.#insert.file(this.#files);
    this.#insert.is_a(inOrderOf(this.#isA, 0, 1));
    this.#insert.restated(inOrderOf(this.#restated, 0, 1, 2, 3, 4));
    for (const table of this.layout) {
      const added: Cell[][] = [];
      for (const [subject, row] of this.#rows.get(table) ?? [])
        if (row?.added !== undefined)
          added.push([
            subject,
            row.cells["file"] ?? null,
            ...table.columns.map(({ name }) => row.cells[name] ?? null),
          ]);
      this.#tables.get(table)?.insert(inOrderOf(added, 0));
      for (const each of table.repeating)
        this.#repeating
          .get(each)
          ?.insert(inOrderOf(this.#values.get(each) ?? [], 0, 1));
    }
    const others: Cell[][] = [];
    for (const [subject, files] of this.#others)
      for (const [file, said] of files)
        for (const { property, object, datatype, lang } of said)
          others.push([subject, property, object, datatype, lang, file]);
    const indexes = reindexing ? this.#indexesOfOther.all() : [];
    for (const { name } of indexes) this.db.exec(`DROP INDEX ${String(name)}`);
    this.#insert.other(inOrderOf(others, 5, 0, 1, 2));
    for (const { sql } of indexes) this.db.exec(String(sql));
  }
}

function put(
  to: Map<string, Map<number, Said[]>>,
  subject: string,
  file: number,
  said: Said,
): void {
  let files = to.get(subject);
  if (files === undefined) to.set(subject, (files = new Map()));
  const held = files.get(file);
  if (held === undefined) files.set(file, [said]);
  else held.push(said);
}
