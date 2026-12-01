import { Refusal } from "./step.js";

/**
 * What a query's text may hold: long and short strings, comments, IRIs and a prefixed name's escaped character, whose
 * braces and number signs open no group and no comment. An IRI holds no character SPARQL's IRIREF excludes and starts
 * with none that starts an operand or an operator after a less-than sign, so `?x <3&&?y>1` holds no IRI.
 */
export const TOKEN =
  /"""(?:[^"\\]|\\.|"(?!""))*"""|'''(?:[^'\\]|\\.|'(?!''))*'''|#[^\n]*|<(?:[^<>"{}|^`\\\s0-9?$=!&|()+-][^<>"{}|^`\\\s]*)?>|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\\.|\{/g;

/** The comment line that marks a group, and what may stand between it and the group's brace (M4a). */
const MARK = /^#\s*bound:\s*\?record\s*$/;
const BEFORE_BRACE = /^\s*(?:WHERE\s*)?$/i;

/**
 * The comparison with `VALUES ?record { … }` opening its outermost group and each group a `# bound: ?record` line
 * marks: Oxigraph's JavaScript build takes no initial binding, and a comparison binds ?record in those groups before
 * any other sub-select or MINUS reads it, so this evaluates it once with ?record bound to each record given (M4a). A
 * marked group is the record's side of a comparison that works each side out in a sub-select, which would otherwise
 * read every record in the pod.
 */
export function boundToRecords(
  query: string,
  records: readonly string[],
): string {
  const { outermost, marked } = groups(query);
  const block = valuesOf(records);
  return opened(
    query,
    [outermost, ...marked].map((at) => [at, block]),
  );
}

/**
 * The comparison with `VALUES (?record ?other) { … }` opening its outermost group: its rows for those ordered pairs
 * alone, as a join with the whole group gives them wherever the group binds ?other. Each marked group is opened with
 * the pairs' records as well, so the sub-select that reads the record's side reads those records alone.
 */
export function boundToPairs(
  query: string,
  pairs: readonly (readonly [string, string])[],
): string {
  const { outermost, marked } = groups(query);
  const values = pairs
    .map(([record, other]) => `(<${record}> <${other}>)`)
    .join(" ");
  const records = valuesOf([...new Set(pairs.map(([record]) => record))]);
  return opened(query, [
    [outermost, `VALUES (?record ?other) { ${values} }`],
    ...marked.map((at): [number, string] => [at, records]),
  ]);
}

/**
 * The query with `VALUES ?variable { … }` on a line of its own opening its outermost group: its rows whose `?variable` is
 * one of the terms given, each written as N-Triples writes it.
 */
export function boundTo(
  query: string,
  variable: string,
  terms: readonly string[],
): string {
  const { outermost } = groups(query);
  return `${query.slice(0, outermost)}\n  VALUES ?${variable} { ${terms.join(" ")} }${query.slice(outermost)}`;
}

function valuesOf(records: readonly string[]): string {
  return `VALUES ?record { ${records.map((record) => `<${record}>`).join(" ")} }`;
}

/**
 * Whether a runtime binds the question to a record: a `# bound: ?record` line marks a group, or `?record` stands in
 * the outermost group outside any group nested in it; a `?record` only inside a sub-select is not bound.
 */
export function bindsARecord(query: string): boolean {
  if (marks(query) > 0) return true;
  let depth = 0;
  let outer = "";
  for (const character of query.replace(TOKEN, (token) =>
    token === "{" ? "{" : " ",
  )) {
    depth += (character === "{" ? 1 : 0) - (character === "}" ? 1 : 0);
    if (depth === 1) outer += character;
  }
  return /[?$]record\b/.test(outer);
}

/**
 * Whether the question gives a `?record` column, which a binding would not choose: an entry's review names the records a
 * finding is about, and a `?record` bound to one adds it to each row that names none.
 */
export function answersWithARecord(query: string): boolean {
  const stripped = query.replace(TOKEN, (token) => (token === "{" ? "{" : " "));
  return /[?$]record\b/.test(
    stripped.slice(0, Math.max(0, stripped.indexOf("{"))),
  );
}

/** The marks `# bound: ?record` that stand before a group, the outermost among them. */
function marks(query: string): number {
  let count = 0;
  let mark: number | undefined;
  for (const match of query.matchAll(TOKEN)) {
    const token = match[0];
    if (token !== "{") {
      mark =
        token.startsWith("#") && MARK.test(token)
          ? match.index + token.length
          : undefined;
      continue;
    }
    if (mark !== undefined && BEFORE_BRACE.test(query.slice(mark, match.index)))
      count += 1;
    mark = undefined;
  }
  return count;
}

/** Just after the outermost group's brace, and just after each marked group's, the outermost bound once. */
function groups(query: string): { outermost: number; marked: number[] } {
  let outermost: number | undefined;
  const marked: number[] = [];
  let mark: number | undefined;
  for (const match of query.matchAll(TOKEN)) {
    const token = match[0];
    const end = match.index + token.length;
    if (token !== "{") {
      mark = token.startsWith("#") && MARK.test(token) ? end : undefined;
      continue;
    }
    const first = outermost === undefined;
    outermost ??= end;
    if (
      !first &&
      mark !== undefined &&
      BEFORE_BRACE.test(query.slice(mark, match.index))
    )
      marked.push(end);
    mark = undefined;
  }
  if (outermost === undefined)
    throw new Refusal("a comparison query has no group to bind ?record in");
  return { outermost, marked };
}

function opened(
  query: string,
  blocks: readonly (readonly [number, string])[],
): string {
  let text = query;
  for (const [at, block] of [...blocks].sort(([a], [b]) => b - a))
    text = `${text.slice(0, at)} ${block}${text.slice(at)}`;
  return text;
}
