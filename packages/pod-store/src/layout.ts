/** A column of a table that has a row for each subject. */
export type Column =
  | {
      readonly name: string;
      readonly holds: "value";
      readonly property: string;
      /** The datatype of the literal it holds; none when it holds an IRI or a blank node. */
      readonly datatype?: string;
      /** That it holds a literal of any datatype, kept in the column that holds its datatype. */
      readonly anyLiteral?: true;
      readonly integer: boolean;
      /** The tables whose rows it names, where the layout says. */
      readonly names: readonly string[];
    }
  | { readonly name: string; readonly holds: "instant"; readonly of: string }
  | { readonly name: string; readonly holds: "datatype"; readonly of: string }
  | { readonly name: string; readonly holds: "class" };

/** A table with one row for each value of a property that repeats. */
export interface Repeating {
  readonly name: string;
  readonly property: string;
  readonly datatype?: string;
  readonly integer: boolean;
  readonly subject: string;
  readonly object: string;
  /** The column that holds its value's instant, where it has one. */
  readonly instant?: string;
  /**
   * The column that holds the file that stated each value, where the table has one: a later file may then state a value
   * of a subject an earlier file gave the row, and each value is kept as its own file's.
   */
  readonly file?: string;
  /** The tables whose rows its values name, where the layout says. */
  readonly names: readonly string[];
}

/** That a subject has a row in a table because a row of another names it by a property. */
interface NamedBy {
  readonly property: string;
  readonly table: string;
}

/** A table with a row for each subject of some classes, or that states some properties. */
export interface Table {
  readonly name: string;
  readonly classes: readonly string[];
  /** The table that lists its classes, and that table's columns, where the layout names one in place of a list. */
  readonly classesIn?: {
    readonly name: string;
    readonly columns: readonly string[];
  };
  readonly stating: readonly string[];
  readonly namedBy: readonly NamedBy[];
  readonly columns: readonly Column[];
  readonly repeating: readonly Repeating[];
}

/** The tables the loader fills itself, which the layout says nothing more of. */
const FIXED = new Set(["file", "is_a", "restated", "other"]);
const TABLE = /((?:^--.*\n)*)^CREATE TABLE (\w+) \(\n([\s\S]*?)\n\) STRICT/gm;
const COLUMN = /^\s+(\w+)\s+(TEXT|INTEGER)\b[^-\n]*(?:--\s*(.*))?$/;
const TERM = String.raw`[A-Za-z][\w.+-]*:[\w.#/-]*`;

function refused(table: string, what: string): Error {
  return new Error(`layout: table ${table}: ${what}`);
}

/** The words after `rows:` above a table, with the comment lines that continue them. */
function rowsOf(comment: string): string | undefined {
  const lines = comment.split("\n").map((line) => line.replace(/^--\s?/, ""));
  const start = lines.findIndex((line) => line.startsWith("rows:"));
  if (start < 0) return undefined;
  let words = (lines[start] ?? "").slice("rows:".length);
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break;
    words += ` ${line.trim()}`;
  }
  return words.trim();
}

/** The tables named in `(a <table>, an <table>)`, or none. */
function namesOf(list: string | undefined): string[] {
  return list === undefined
    ? []
    : list.split(",").map((each) => each.trim().replace(/^an? /, ""));
}

function terms(list: string, table: string): string[] {
  const found = list.split(",").map((each) => each.trim());
  for (const term of found)
    if (!new RegExp(`^${TERM}$`).test(term))
      throw refused(table, `"${term}" is no class or property`);
  return found;
}

/**
 * Reads the tables of a layout from its SQL: for each, which subjects get a row and what each column holds. A table
 * or a column whose comment does not say is refused, so nothing is in the schema that the loader does not fill and
 * the export does not write.
 */
export function layoutOf(sql: string): Table[] {
  const tables = new Map<
    string,
    { -readonly [K in keyof Table]: Table[K] } & { repeating: Repeating[] }
  >();
  const own = new Map<string, string[]>();
  for (const [, comment = "", name = "", body = ""] of sql.matchAll(TABLE)) {
    if (FIXED.has(name)) continue;
    const rows = rowsOf(comment);
    if (rows === undefined) throw refused(name, "no `rows:` above it");
    const columns = body
      .split("\n")
      .map((line) => COLUMN.exec(line))
      .filter((found) => found !== null)
      .map(([, column = "", type = "", says]) => ({ column, type, says }));

    if (rows === "the layout's own") {
      own.set(
        name,
        columns.map(({ column }) => column),
      );
      continue;
    }

    const each = new RegExp(
      `^each (${TERM}) of an? (\\w+)(?:, (${TERM}))?(?: \\(((?:an? \\w+(?:, )?)+)\\))?$`,
    ).exec(rows);
    if (each !== null) {
      const [, property = "", parent = "", datatype, names] = each;
      const owner = tables.get(parent);
      if (owner === undefined)
        throw refused(name, `${parent} is no table above it`);
      const [subject, object, third] = columns;
      const stated =
        third !== undefined &&
        third.type === "INTEGER" &&
        third.says === "the file that stated it";
      const instant =
        third === undefined || stated
          ? undefined
          : /^the instant of (\w+)$/.exec(third.says ?? "");
      if (
        subject === undefined ||
        object === undefined ||
        columns.length > 3 ||
        (third !== undefined &&
          !stated &&
          (instant === null ||
            instant === undefined ||
            instant[1] !== object.column ||
            datatype === undefined))
      )
        throw refused(
          name,
          "a repeating property's table has two columns, and a third only for the instant of a time or the file that stated it",
        );
      owner.repeating.push({
        name,
        property,
        ...(datatype === undefined ? {} : { datatype }),
        ...(third === undefined
          ? {}
          : stated
            ? { file: third.column }
            : { instant: third.column }),
        names: namesOf(names),
        integer: object.type === "INTEGER",
        subject: subject.column,
        object: object.column,
      });
      continue;
    }

    const table: {
      -readonly [K in keyof Table]: Table[K];
    } & {
      classes: string[];
      stating: string[];
      namedBy: NamedBy[];
      columns: Column[];
      repeating: Repeating[];
    } = {
      name,
      classes: [],
      stating: [],
      namedBy: [],
      columns: [],
      repeating: [],
    };
    for (const part of rows.split(";").map((each) => each.trim())) {
      const [, listed] = /^a class of (\w+)$/.exec(part) ?? [];
      if (listed !== undefined) {
        const columns = own.get(listed);
        if (columns === undefined || columns[0] !== "class")
          throw refused(name, `${listed} lists no classes above it`);
        table.classesIn = { name: listed, columns };
        continue;
      }
      const named = new RegExp(`^named by (${TERM}) of an? (\\w+)$`).exec(part);
      if (named !== null) {
        table.namedBy.push({
          property: named[1] ?? "",
          table: named[2] ?? "",
        });
        continue;
      }
      const [, kind, list = ""] = /^(an?|with) (.*)$/.exec(part) ?? [];
      if (kind === undefined) throw refused(name, `rows: "${part}"`);
      (kind === "with" ? table.stating : table.classes).push(
        ...terms(list, name),
      );
    }
    for (const { column, type, says } of columns) {
      if (column === "iri" || column === "file") continue;
      if (says === undefined) throw refused(name, `${column} says nothing`);
      const derived = /^the (instant|datatype) of (\w+)$/.exec(says);
      const value = new RegExp(
        `^(${TERM})(?:, (a literal|${TERM}))?(?: \\(((?:an? \\w+(?:, )?)+)\\))?$`,
      ).exec(says);
      if (says === "the class it is a row for")
        table.columns.push({ name: column, holds: "class" });
      else if (derived !== null)
        table.columns.push({
          name: column,
          holds: derived[1] === "instant" ? "instant" : "datatype",
          of: derived[2] ?? "",
        });
      else if (value !== null)
        table.columns.push({
          name: column,
          holds: "value",
          property: value[1] ?? "",
          ...(value[2] === undefined
            ? {}
            : value[2] === "a literal"
              ? { anyLiteral: true as const }
              : { datatype: value[2] }),
          names: namesOf(value[3]),
          integer: type === "INTEGER",
        });
      else throw refused(name, `${column}: "${says}"`);
    }
    for (const column of table.columns) {
      if (column.holds !== "instant" && column.holds !== "datatype") continue;
      const of = table.columns.find(
        (other) => other.holds === "value" && other.name === column.of,
      );
      if (
        of?.holds !== "value" ||
        (column.holds === "instant"
          ? of.datatype === undefined
          : of.anyLiteral !== true)
      )
        throw refused(
          name,
          `${column.name} is the ${column.holds} of no column`,
        );
    }
    for (const column of table.columns)
      if (
        column.holds === "value" &&
        column.anyLiteral === true &&
        !table.columns.some(
          (other) => other.holds === "datatype" && other.of === column.name,
        )
      )
        throw refused(name, `${column.name} has no column for its datatype`);
    tables.set(name, table);
  }
  for (const { name, columns, repeating, namedBy } of tables.values()) {
    for (const each of [...columns, ...repeating])
      for (const named of "names" in each ? each.names : [])
        if (!tables.has(named))
          throw refused(name, `${each.name} names ${named}, no table`);
    for (const { property, table } of namedBy) {
      const by = tables.get(table);
      if (by === undefined) throw refused(name, `named by ${table}, no table`);
      if (
        !by.columns.some(
          (column) => column.holds === "value" && column.property === property,
        ) &&
        !by.repeating.some((each) => each.property === property)
      )
        throw refused(name, `${table} holds no ${property}`);
    }
  }
  return [...tables.values()];
}
