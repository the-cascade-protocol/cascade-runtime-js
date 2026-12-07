import {
  type Database,
  instantKey,
  type Statement,
  type Term,
  type Triple,
} from "@cascade-runtime/runtime";
import { type Column, layoutOf, type Repeating, type Table } from "./layout.js";
import { kept, long, short, thing } from "./terms.js";

export * from "./diagram.js";
export * from "./layout.js";
export * from "./terms.js";

const TYPE = "rdf:type";
/** `kind` of a literal, as the runtime's SQL functions number a term's. */
const LITERAL = 3;
const WHOLE_NUMBER = /^(0|-?[1-9][0-9]{0,14})$/;

type Cell = string | number | null;
type ValueColumn = Extract<Column, { holds: "value" }>;

/** Whether a column, or a repeating property's table, holds this object as it is written. */
function fits(
  object: Term,
  { datatype, integer }: { datatype?: string; integer: boolean },
): boolean {
  if (object.termType !== "Literal") return datatype === undefined;
  return (
    object.language === "" &&
    short(object.datatype.value) === datatype &&
    (!integer || WHOLE_NUMBER.test(object.value))
  );
}

function cell(object: Term, integer: boolean, file: number): string | number {
  if (object.termType !== "Literal") return kept(object, file);
  return integer ? Number(object.value) : object.value;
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

interface Filled {
  readonly table: Table;
  readonly insert: Statement;
  readonly repeating: ReadonlyMap<Repeating, Statement>;
}

/**
 * A pod's files as rows of the tables a layout describes (sql/layout.sql). `load` puts one file's statements in:
 * each in the column that holds it, or in `other` when none does. `statements` gives every file's statements back.
 */
export class PodStore {
  readonly #tables: Filled[];
  readonly #newFile: Statement;
  readonly #isA: Statement;
  readonly #other: Statement;

  /** Over a database the layout has been run in. */
  constructor(
    readonly db: Database,
    readonly layout: readonly Table[],
  ) {
    this.#tables = layout.map((table) => ({
      table,
      insert: db.prepare(
        `INSERT OR IGNORE INTO ${table.name} (iri, file${table.columns.map(({ name }) => `, ${name}`).join("")}) VALUES (?, ?${", ?".repeat(table.columns.length)})`,
      ),
      repeating: new Map(
        table.repeating.map((each) => [
          each,
          db.prepare(
            `INSERT INTO ${each.name} (${each.subject}, ${each.object}) VALUES (?, ?)`,
          ),
        ]),
      ),
    }));
    this.#newFile = db.prepare(
      "INSERT INTO file (path) VALUES (?) RETURNING id",
    );
    this.#isA = db.prepare(
      "INSERT OR IGNORE INTO is_a (subject, class, file) VALUES (?, ?, ?)",
    );
    this.#other = db.prepare(
      "INSERT INTO other (subject, predicate, object, datatype, lang, file) VALUES (?, ?, ?, ?, ?, ?)",
    );
  }

  /** A new store: the layout's SQL run in an empty database. */
  static made(db: Database, layoutSql: string): PodStore {
    db.exec(layoutSql);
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

  /** Puts the statements of the file at `path` in. A path is loaded once: a second file at it is refused. */
  load(path: string, triples: Iterable<Triple>): void {
    this.db.transaction(() => {
      const file = Number(this.#newFile.get(path)?.["id"]);
      const bySubject = new Map<string, Triple[]>();
      for (const triple of triples) {
        const subject = kept(triple[0], file);
        const said = bySubject.get(subject);
        if (said === undefined) bySubject.set(subject, [triple]);
        else said.push(triple);
      }
      for (const [subject, said] of bySubject) this.#place(subject, said, file);
    });
  }

  #place(subject: string, said: readonly Triple[], file: number): void {
    const leftOver: Triple[] = [];
    const classes: string[] = [];
    const stated = new Map<string, Triple[]>();
    for (const triple of said) {
      const [, predicate, object] = triple;
      const property = short(predicate.value);
      if (property !== TYPE) {
        const same = stated.get(property);
        if (same === undefined) stated.set(property, [triple]);
        else same.push(triple);
      } else if (object.termType !== "NamedNode") leftOver.push(triple);
      else {
        const named = short(object.value);
        classes.push(named);
        // Another file already said so: this one's saying it is kept as it is.
        if (this.#isA.run(subject, named, file).changes === 0)
          leftOver.push(triple);
      }
    }

    const filled = this.#tables.find(
      ({ table }) =>
        table.classes.some((each) => classes.includes(each)) ||
        table.stating.some((each) => stated.has(each)),
    );
    const held = new Set<Triple>();
    if (filled !== undefined) {
      const { table, insert, repeating } = filled;
      const cells = new Map<string, Cell>();
      const placed: Triple[] = [];
      for (const column of table.columns) {
        if (column.holds !== "value") continue;
        const same = stated.get(column.property) ?? [];
        const [only] = same;
        if (same.length !== 1 || only === undefined || !fits(only[2], column))
          continue;
        cells.set(column.name, cell(only[2], column.integer, file));
        placed.push(only);
      }
      const row = table.columns.map((column): Cell => {
        if (column.holds === "value") return cells.get(column.name) ?? null;
        if (column.holds === "class")
          return (
            table.classes.filter((each) => classes.includes(each)).sort()[0] ??
            null
          );
        const of = table.columns.find(
          (other): other is ValueColumn =>
            other.holds === "value" && other.name === column.of,
        );
        const value = cells.get(column.of);
        return of?.datatype === undefined || value === undefined
          ? null
          : instantKey({
              kind: LITERAL,
              value: String(value),
              datatype: long(of.datatype),
            });
      });
      // A row another file made stays that file's: what this file says of the subject is kept as it is.
      if (insert.run(subject, file, ...row).changes === 1) {
        for (const triple of placed) held.add(triple);
        for (const [each, add] of repeating)
          for (const triple of stated.get(each.property) ?? [])
            if (fits(triple[2], each)) {
              add.run(subject, cell(triple[2], each.integer, file));
              held.add(triple);
            }
      }
    }

    for (const triple of said)
      if (short(triple[1].value) !== TYPE && !held.has(triple))
        leftOver.push(triple);
    for (const [, predicate, object] of leftOver)
      if (object.termType === "Literal")
        this.#other.run(
          subject,
          short(predicate.value),
          object.value,
          short(object.datatype.value),
          object.language,
          file,
        );
      else
        this.#other.run(
          subject,
          short(predicate.value),
          kept(object, file),
          "",
          "",
          file,
        );
  }

  /** Every statement the loaded files made, each with the path of its file. */
  *statements(): IterableIterator<readonly [path: string, Triple]> {
    const rows = (sql: string): IterableIterator<Record<string, Cell>> =>
      this.db.prepare(sql).iterate() as IterableIterator<Record<string, Cell>>;
    const named = (name: string): Term & { termType: "NamedNode" } => ({
      termType: "NamedNode",
      value: long(name),
    });
    const subjectOf = (value: Cell): Triple[0] =>
      thing(String(value)) as Triple[0];

    for (const row of rows(
      "SELECT subject, class, file.path AS file_path FROM is_a JOIN file ON file.id = is_a.file",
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
      for (const row of rows(
        `SELECT t.*, file.path AS file_path FROM ${table.name} t JOIN file ON file.id = t.file`,
      ))
        for (const column of values) {
          const value = row[column.name] ?? null;
          if (value !== null)
            yield [
              String(row["file_path"]),
              [
                subjectOf(row["iri"] ?? null),
                named(column.property),
                term(value, column.datatype),
              ],
            ];
        }
      for (const each of table.repeating)
        for (const row of rows(
          `SELECT r.${each.subject} AS subject, r.${each.object} AS object, file.path AS file_path FROM ${each.name} r JOIN ${table.name} t ON t.iri = r.${each.subject} JOIN file ON file.id = t.file`,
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
      "SELECT subject, predicate, object, datatype, lang, file.path AS file_path FROM other JOIN file ON file.id = other.file",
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
