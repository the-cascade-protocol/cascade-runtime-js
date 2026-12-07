/** A column of a table that has a row for each subject. */
export type Column =
  | {
      readonly name: string;
      readonly holds: "value";
      readonly property: string;
      /** The datatype of the literal it holds; none when it holds an IRI or a blank node. */
      readonly datatype?: string;
      readonly integer: boolean;
      /** The table whose rows it names, where the layout says. */
      readonly names?: string;
    }
  | { readonly name: string; readonly holds: "instant"; readonly of: string }
  | { readonly name: string; readonly holds: "class" };

/** A table with one row for each value of a property that repeats. */
export interface Repeating {
  readonly name: string;
  readonly property: string;
  readonly datatype?: string;
  readonly integer: boolean;
  readonly subject: string;
  readonly object: string;
  /** The table whose rows its values name, where the layout says. */
  readonly names?: string;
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
  readonly columns: readonly Column[];
  readonly repeating: readonly Repeating[];
}

/** The tables the loader fills itself, which the layout says nothing more of. */
const FIXED = new Set(["file", "is_a", "other"]);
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
      `^each (${TERM}) of an? (\\w+)(?:, (${TERM}))?(?: \\(an? (\\w+)\\))?$`,
    ).exec(rows);
    if (each !== null) {
      const [, property = "", parent = "", datatype, names] = each;
      const owner = tables.get(parent);
      if (owner === undefined)
        throw refused(name, `${parent} is no table above it`);
      const [subject, object] = columns;
      if (subject === undefined || object === undefined || columns.length !== 2)
        throw refused(name, "a repeating property's table has two columns");
      owner.repeating.push({
        name,
        property,
        ...(datatype === undefined ? {} : { datatype }),
        ...(names === undefined ? {} : { names }),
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
      columns: Column[];
      repeating: Repeating[];
    } = {
      name,
      classes: [],
      stating: [],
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
      const [, kind, list = ""] = /^(an?|with) (.*)$/.exec(part) ?? [];
      if (kind === undefined) throw refused(name, `rows: "${part}"`);
      (kind === "with" ? table.stating : table.classes).push(
        ...terms(list, name),
      );
    }
    for (const { column, type, says } of columns) {
      if (column === "iri" || column === "file") continue;
      if (says === undefined) throw refused(name, `${column} says nothing`);
      const instant = /^the instant of (\w+)$/.exec(says);
      const value = new RegExp(
        `^(${TERM})(?:, (${TERM}))?(?: \\(an? (\\w+)\\))?$`,
      ).exec(says);
      if (says === "the class it is a row for")
        table.columns.push({ name: column, holds: "class" });
      else if (instant !== null)
        table.columns.push({
          name: column,
          holds: "instant",
          of: instant[1] ?? "",
        });
      else if (value !== null)
        table.columns.push({
          name: column,
          holds: "value",
          property: value[1] ?? "",
          ...(value[2] === undefined ? {} : { datatype: value[2] }),
          ...(value[3] === undefined ? {} : { names: value[3] }),
          integer: type === "INTEGER",
        });
      else throw refused(name, `${column}: "${says}"`);
    }
    for (const column of table.columns)
      if (
        column.holds === "instant" &&
        !table.columns.some(
          (other) => other.holds === "value" && other.name === column.of,
        )
      )
        throw refused(name, `${column.name} is the instant of no column`);
    tables.set(name, table);
  }
  for (const { name, columns, repeating } of tables.values())
    for (const each of [...columns, ...repeating])
      if (
        "names" in each &&
        each.names !== undefined &&
        !tables.has(each.names)
      )
        throw refused(name, `${each.name} names ${each.names}, no table`);
  return [...tables.values()];
}
