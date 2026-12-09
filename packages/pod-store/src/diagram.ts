import type { Table } from "./layout.js";

/**
 * The layout as a Mermaid entity-relationship diagram: each table with its columns and the property each holds, a
 * line from a table to each table of a property of its that repeats, and a line from a column to the table whose
 * rows it names, and from a table to the table that lists its classes. Every table's `file` is left out, as are
 * `file`, `is_a` and `other`, which every table would have a line to.
 */
export function diagramOf(layout: readonly Table[]): string {
  const lines = ["erDiagram"];
  const said = (words: string): string => `"${words.replaceAll('"', "'")}"`;
  for (const { name, classesIn, columns, repeating } of layout) {
    if (classesIn !== undefined)
      lines.push(
        `  ${classesIn.name} {`,
        ...classesIn.columns.map(
          (column, at) => `    TEXT ${column}${at === 0 ? " PK" : ""}`,
        ),
        "  }",
      );
    lines.push(`  ${name} {`, "    TEXT iri PK");
    for (const column of columns)
      lines.push(
        column.holds === "value"
          ? `    ${column.integer ? "INTEGER" : "TEXT"} ${column.name} ${said(column.anyLiteral === true ? `${column.property}, a literal` : column.datatype === undefined ? column.property : `${column.property}, ${column.datatype}`)}`
          : `    TEXT ${column.name} ${said(column.holds === "class" ? "the class it is a row for" : `the ${column.holds} of ${column.of}`)}`,
      );
    lines.push("  }");
    for (const each of repeating)
      lines.push(
        `  ${each.name} {`,
        `    TEXT ${each.subject} PK`,
        `    ${each.integer ? "INTEGER" : "TEXT"} ${each.object} PK ${said(each.datatype === undefined ? each.property : `${each.property}, ${each.datatype}`)}`,
        ...(each.instant === undefined
          ? []
          : [
              `    TEXT ${each.instant} ${said(`the instant of ${each.object}`)}`,
            ]),
        "  }",
      );
  }
  for (const { name, classesIn, columns, repeating } of layout) {
    const kind = columns.find((column) => column.holds === "class");
    if (classesIn !== undefined && kind !== undefined)
      lines.push(`  ${name} }o--|| ${classesIn.name} : ${kind.name}`);
    for (const each of repeating) {
      lines.push(`  ${name} ||--o{ ${each.name} : ${said(each.property)}`);
      for (const named of each.names)
        lines.push(`  ${each.name} }o--o| ${named} : ${each.object}`);
    }
    for (const column of columns)
      if (column.holds === "value")
        for (const named of column.names)
          lines.push(`  ${name} }o--o| ${named} : ${column.name}`);
  }
  return `${lines.join("\n")}\n`;
}

/** The page the diagram is kept on. */
export function diagramPage(layout: readonly Table[]): string {
  return `# The tables of a pod

Made from \`sql/layout.sql\` by \`node dist/test/write-diagram.js\`. Do not edit it: change the layout and run that.

A line from a table to a smaller one is a property that repeats, with one row for each value. A line from a column
to a table says the thing the column names has its row there. Nothing enforces that: a file may name what no file
states. Each table's \`iri\` is its subject, and every table also has a \`file\` column, left out here, naming the
file its row came from. A subject may have a row in several tables. Four tables are left out because every table
would have a line to them: \`file\`, \`is_a\` (every class a subject is said to be), \`restated\` (what a later file
says again) and \`other\` (each statement no column holds).

\`\`\`mermaid
${diagramOf(layout)}\`\`\`
`;
}
