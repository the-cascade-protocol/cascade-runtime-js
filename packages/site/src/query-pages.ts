import { type Files, parseCrate, readText } from "@cascade-runtime/runtime";
import {
  type Chrome,
  type Content,
  escape,
  Html,
  markup,
  shell,
} from "./html.js";
import {
  frontPageLink,
  QUERIES_FOLDER,
  queryAddresses,
  queryPlace,
  ruleHref,
  slugOf,
  termHref,
} from "./links.js";
import { STYLESHEET_FILE } from "./stylesheet.js";
import {
  namedInQuery,
  type QueryNaming,
  queryFacts,
  TERMS_FOLDER,
} from "./term-reference.js";
import { prefixed } from "./terms.js";

export { QUERIES_FOLDER };

/** A query's text less its leading comment block. */
const withoutComment = (text: string): string =>
  text.replace(/^(?:#[^\n]*\r?\n)+\s*/, "");

export const QUERIES_PAGE = `${QUERIES_FOLDER}index.html`;

/** The example pod whose rows the pages show. */
export const ROWS_OF = { folder: "alex-rivera", name: "Alex Rivera" } as const;
/** How many rows of a question or entries of a view a page shows, enough to see the shape of an answer; the rest are in the pod's explorer and `answers.json`. */
export const ROWS_SHOWN = 10;
/** How many of an entry's fields a view's row says. */
const FIELDS_SHOWN = 6;

const encoder = new TextEncoder();

interface Group {
  readonly id: string;
  readonly title: string;
  /** What one query of the group is, for the page's kind line and title. */
  readonly one: string;
  readonly about: string;
}

/** The kinds of query, in the order the index lists them; a folder this list lacks follows, by its name. */
const GROUPS: readonly Group[] = [
  {
    id: "questions",
    title: "Named questions",
    one: "Named question",
    about:
      "What a person asks of a pod, by the kind of thing the question is about. Each is answered from the views alone.",
  },
  {
    id: "views",
    title: "Views",
    one: "View",
    about:
      "The queries that make each view file of a pod, which an app reads without the records behind it.",
  },
  {
    id: "labels",
    title: "Labels",
    one: "Labels query",
    about: "The query that gives every record, entry and judgment a name.",
  },
  {
    id: "matcher",
    title: "Matcher rules",
    one: "Matcher rule",
    about:
      "The query each rule of the matcher runs to say when two records match.",
  },
  {
    id: "derivations",
    title: "Derivations",
    one: "Derivation",
    about:
      "The queries that derive statements from a pod's records, for the questions and views to read.",
  },
  {
    id: "lenses",
    title: "Lenses",
    one: "Lens",
    about: "The queries that decide which judgments count.",
  },
  {
    id: "tables",
    title: "Tables",
    one: "Table query",
    about:
      "The queries that read the reference tables an app holds against a pod's entries.",
  },
];

/** One query of the vocabulary, as its path places it. */
interface Query {
  /** Its path in the vocabulary. */
  readonly path: string;
  readonly text: string;
  readonly group: string;
  /** The kind of thing a named question is about. */
  readonly subject?: string;
  /** Its name: its file's, less `.rq`. */
  readonly name: string;
  /** Its page, from the tree's root. */
  page: string;
}

function placed(path: string, text: string): Query {
  const { group, subject, name } = queryPlace(path);
  return {
    path,
    text,
    group,
    ...(subject === undefined ? {} : { subject }),
    name,
    page: "",
  };
}

/** A query's leading comment, which says what it is for, as one paragraph; nothing when it has none. */
function purposeOf(text: string): string {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("#")) break;
    lines.push(line.replace(/^#+/, "").trim());
  }
  return lines.join(" ").trim();
}

/** A line of a numbered step: its words after the number and its stop. */
const STEP = /^\s*\d+[.)]\s+(.*)$/;

/**
 * A query's leading comment as paragraphs and numbered lists: a blank comment line ends a paragraph, a line that begins
 * with a number and a stop begins a step, and an indented line after it goes on with it. Nothing when it has no comment.
 */
function purposeHtml(text: string): Html | undefined {
  const blocks: Html[] = [];
  let paragraph: string[] = [];
  let steps: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0)
      blocks.push(markup`<p class="prose">${paragraph.join(" ")}</p>\n`);
    if (steps.length > 0)
      blocks.push(
        markup`<ol class="prose">\n${steps.map((step) => markup`<li>${step}</li>\n`)}</ol>\n`,
      );
    paragraph = [];
    steps = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.startsWith("#")) break;
    const line = raw.replace(/^#+ ?/, "");
    const step = STEP.exec(line)?.[1];
    if (line.trim() === "") flush();
    else if (step !== undefined) {
      if (paragraph.length > 0) flush();
      steps.push(step.trim());
    } else if (steps.length > 0 && /^\s{2,}/.test(line))
      steps[steps.length - 1] += ` ${line.trim()}`;
    else {
      if (steps.length > 0) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return blocks.length === 0 ? undefined : markup`${blocks}`;
}

/** The comment's first sentence, whole: up to the first stop followed by a capital letter or a bracket. */
function firstSentence(comment: string): string {
  return /^[\s\S]*?[.?!](?=\s+[A-Z(]|$)/.exec(comment)?.[0] ?? comment;
}

/** The line a query has on the index: its comment's first sentence, or its name as a phrase when it has no comment. */
const summaryOf = ({ text, name }: Query): string => {
  const purpose = purposeOf(text);
  return purpose === "" ? name.replace(/[-_]+/g, " ") : firstSentence(purpose);
};

const SPARQL_TOKEN =
  /<[^<>"{}|^`\\\s]*>|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|#[^\n]*|[?$][A-Za-z_]\w*|(?<![\w:?$.-])(?:SELECT|CONSTRUCT|ASK|DESCRIBE|WHERE|PREFIX|BASE|FROM|NAMED|GRAPH|FILTER|OPTIONAL|UNION|MINUS|BIND|VALUES|SERVICE|AS|GROUP|ORDER|BY|HAVING|LIMIT|OFFSET|DISTINCT|REDUCED|NOT|IN|EXISTS|ASC|DESC|COUNT|SUM|MIN|MAX|AVG|SAMPLE|GROUP_CONCAT|COALESCE|IF|STR|LANG|DATATYPE|BOUND|REGEX|CONCAT|REPLACE|SUBSTR|STRLEN|STRSTARTS|STRENDS|CONTAINS|ISIRI|ISBLANK|ISLITERAL|SAMETERM|STRDT|STRLANG|IRI|URI|BNODE|LCASE|UCASE|ABS|CEIL|FLOOR|ROUND|YEAR|MONTH|DAY|NOW)(?![\w:-])/gi;

const CLASS_OF = (token: string): string =>
  token.startsWith("#")
    ? "c"
    : token.startsWith("<")
      ? "i"
      : token.startsWith('"') || token.startsWith("'")
        ? "s"
        : /^[?$]/.test(token)
          ? "v"
          : "k";

/** A query's text as markup, its comments, IRIs, strings, variables and keywords each in a span of their own. */
export function highlighted(text: string): Html {
  const parts: Content[] = [];
  let at = 0;
  for (const found of text.matchAll(SPARQL_TOKEN)) {
    const token = found[0];
    const start = found.index ?? 0;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(markup`<span class="tk-${CLASS_OF(token)}">${token}</span>`);
    at = start + token.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return markup`${parts}`;
}

/** Alex Rivera's built site as far as the pages read it: each question's rows, and each view's entries. */
interface Says {
  readonly label: string;
  readonly page?: string;
  readonly says: string;
}

interface Rows {
  readonly answers: Readonly<
    Record<
      string,
      {
        readonly rows: readonly Record<string, string | readonly string[]>[];
      }
    >
  >;
  readonly views: ReadonlyMap<string, readonly Says[]>;
  readonly folder: string;
}

interface ExplorerShape {
  readonly pod?: { readonly lens?: string };
  readonly queries?: readonly { readonly path: string }[];
  readonly views?: readonly {
    readonly query: number;
    readonly entries?: readonly {
      readonly label: string;
      readonly page?: string;
      readonly fields?: readonly {
        readonly term: string;
        readonly entry: string;
      }[];
    }[];
  }[];
}

type Answers = Record<
  string,
  Record<
    string,
    { rows: readonly Record<string, string | readonly string[]>[] }
  >
>;

/** What a built example's site says of its questions and views, or nothing when it is not Alex Rivera's or lacks them. */
export function rowsOf(
  example:
    | {
        readonly folder: string;
        readonly site: ReadonlyMap<string, Uint8Array>;
      }
    | undefined,
): Rows | undefined {
  if (example === undefined || example.folder !== ROWS_OF.folder)
    return undefined;
  const json = <T>(name: string): T | undefined => {
    const bytes = example.site.get(name);
    return bytes === undefined
      ? undefined
      : (JSON.parse(new TextDecoder().decode(bytes)) as T);
  };
  const explorer = json<ExplorerShape>("explorer.json");
  const answers = json<Answers>("answers.json");
  if (explorer === undefined || answers === undefined) return undefined;
  const lens = explorer.pod?.lens ?? Object.keys(answers)[0] ?? "";
  const views = new Map<string, readonly Says[]>();
  for (const { query, entries = [] } of explorer.views ?? []) {
    const path = explorer.queries?.[query]?.path;
    if (path === undefined) continue;
    views.set(path, [
      ...(views.get(path) ?? []),
      ...entries.map(({ label, page, fields = [] }) => ({
        label,
        ...(page === undefined ? {} : { page }),
        says: fields
          .slice(0, FIELDS_SHOWN)
          .map(({ term, entry }) => `${term} ${entry}`)
          .join("; "),
      })),
    ]);
  }
  return { answers: answers[lens] ?? {}, views, folder: example.folder };
}

const phrase = (iri: string): string => prefixed(iri) ?? iri;

/**
 * The columns a reader sees: every column any shown row has, in the order each first appears, each label folded into the
 * column it labels. A row omits a variable it leaves unbound, so the first row alone misses some.
 */
function shownColumns(
  rows: readonly Readonly<Record<string, string | readonly string[]>>[],
): string[] {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return columns.filter(
    (column) =>
      !(
        column.endsWith("Label") &&
        columns.includes(column.slice(0, -"Label".length))
      ),
  );
}

const cellOf = (
  row: Readonly<Record<string, string | readonly string[]>>,
  column: string,
): Html => {
  const label = row[`${column}Label`];
  const said =
    label === undefined
      ? [row[column] ?? ""].flat().map(phrase).join("; ")
      : [label].flat().join("; ");
  return new Html(
    said
      .split(/(?<=[/#])/)
      .map(escape)
      .join("<wbr>"),
  );
};

function table(
  head: readonly string[],
  rows: readonly (readonly Content[])[],
): Html {
  return markup`<div class="answer"><table class="results rows">
<thead><tr>${head.map((name) => markup`<th scope="col">${name}</th>`)}</tr></thead>
<tbody>
${rows.map((cells) => markup`<tr>${cells.map((cell, at) => markup`<td data-label="${head[at]}">${cell}</td>`)}</tr>\n`)}</tbody>
</table></div>
`;
}

const noun = (query: Query): string =>
  query.group === "questions"
    ? "question"
    : query.group === "views"
      ? "view"
      : "query";

/** What a page says of the query's rows on the example pod; none for a query that is neither a question nor a view. */
function rowsSection(
  query: Query,
  rows: Rows | undefined,
  up: string,
): Html | undefined {
  const isQuestion = query.group === "questions";
  if (!isQuestion && query.group !== "views" && query.group !== "labels")
    return undefined;
  const who = ROWS_OF.name;
  const heading = markup`<h2>Its rows on ${who}'s pod</h2>\n`;
  if (rows === undefined)
    return markup`${heading}<p class="prose">${who}'s pod is not built here, so its rows are not shown.</p>\n`;
  const pod = `${up}${rows.folder}/`;
  const explorer = markup`<a href="${pod}files.html">${who}'s explorer</a>`;
  const key = query.path.slice("queries/questions/".length, -".rq".length);
  const asked = isQuestion ? (rows.answers[key]?.rows ?? []) : undefined;
  const entries = isQuestion ? undefined : (rows.views.get(query.path) ?? []);
  const count = asked?.length ?? entries?.length ?? 0;
  if (count === 0)
    return markup`${heading}<p class="prose">${who}'s pod gives this ${noun(query)} no rows. Open it in ${explorer}.</p>\n`;
  const shown = Math.min(count, ROWS_SHOWN);
  const body =
    asked !== undefined && asked.length > 0
      ? (() => {
          const showing = asked.slice(0, shown);
          const columns = shownColumns(showing);
          return table(
            columns,
            showing.map((row) => columns.map((column) => cellOf(row, column))),
          );
        })()
      : table(
          ["Entry", "What it says"],
          (entries ?? [])
            .slice(0, shown)
            .map(({ label, page, says }) => [
              page === undefined
                ? label
                : markup`<a href="${pod}${page}">${label}</a>`,
              says,
            ]),
        );
  return markup`${heading}<p class="about">${count > shown ? markup`The first ${shown} of ${count} rows` : markup`${count} ${count === 1 ? "row" : "rows"}`}, as ${explorer} shows them.${
    isQuestion && count > shown
      ? markup` Every row of every question is in <a href="${pod}answers.json">answers.json</a>.`
      : ""
  }</p>
${body}`;
}

const list = (items: readonly Html[]): Html =>
  markup`<ul>\n${items.map((item) => markup`<li>${item}</li>\n`)}</ul>\n`;

/** The page of one query: what it is for, its text, what it reads, what names it, its rows, and its source last. */
function queryPage(
  query: Query,
  group: Group,
  facts: {
    readonly terms: ReadonlySet<string>;
    readonly properties: ReadonlySet<string>;
    readonly naming: QueryNaming | undefined;
  },
  rows: Rows | undefined,
  blob: string,
  chrome: Chrome,
): string {
  const depth = query.page.split("/").length - 1;
  const up = "../".repeat(depth);
  const purpose = purposeHtml(query.text);
  const read = [...namedInQuery(query.text)]
    .filter((iri) => facts.terms.has(iri))
    .map((iri) => [phrase(iri), iri] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const rules = facts.naming?.rules ?? [];
  const kind =
    query.subject === undefined
      ? group.one
      : `${group.one} about ${query.subject}`;
  return shell({
    chrome,
    title: `${query.name} · ${kind} · Cascade query`,
    stylesheet: `${up}${STYLESHEET_FILE}`,
    hubRoot: up,
    nav: markup`${frontPageLink(depth)}
<a href="${up}${QUERIES_PAGE}">Queries</a>
`,
    main: markup`<p class="kind">${kind}</p>
<h1>${query.name}</h1>
${purpose ?? markup`<p class="about">The file states no purpose.</p>\n`}<h2>The query</h2>
<pre class="code"><code>${highlighted(withoutComment(query.text))}</code></pre>
<h2>Terms it reads</h2>
${read.length === 0 ? markup`<p class="about">It names no term of the vocabulary.</p>\n` : markup`<p class="terms">${read.map(([name, iri], at) => markup`${at === 0 ? "" : " · "}<a href="${termHref(iri, `${up}${TERMS_FOLDER}`, facts.properties.has(iri))}"><code>${name}</code></a>`)}</p>\n`}<h2>Rules that name it</h2>
${
  rules.length === 0
    ? markup`<p class="about">No rule writes its path.</p>\n`
    : list(
        rules.map(
          ({ path, number, name }) =>
            markup`<a href="${ruleHref(path, number, `${up}spec/`)}">${name}</a> <span class="about">${path}</span>`,
        ),
      )
}${rowsSection(query, rows, up) ?? ""}<p class="also"><a href="${blob}${encodeURI(query.path)}">${query.path} on GitHub ↗</a></p>
`,
  }).text;
}

const fold = (text: string): string => text.toLowerCase();

export const CRATE = "ro-crate-metadata.json";

export interface CrateEntity {
  readonly "@id"?: string;
  readonly "@type"?: string;
  readonly about?: { readonly "@id"?: string };
  readonly name?: string;
  readonly position?: number;
  readonly mentions?: readonly { readonly "@id"?: string }[];
  readonly itemListElement?: readonly { readonly "@id"?: string }[];
}

/** One section of the build: its name and the paths of its queries, in the order the vocabulary lists them. */
export interface PipelineSection {
  readonly name: string;
  readonly steps: readonly string[];
}

/** The build's sections: the HowToSection entities the crate's root mentions, by position; none where the vocabulary has no crate. */
export async function pipelineSections(
  vocabulary: Files,
): Promise<PipelineSection[]> {
  let text: string;
  try {
    text = await readText(vocabulary, CRATE);
  } catch {
    return [];
  }
  const { "@graph": graph } = parseCrate<{ "@graph": readonly CrateEntity[] }>(
    text,
  );
  const mentioned = new Set(
    graph
      .find((one) => one["@id"] === "./")
      ?.mentions?.map((one) => one["@id"]),
  );
  return graph
    .filter(
      (one) => one["@type"] === "HowToSection" && mentioned.has(one["@id"]),
    )
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((one) => ({
      name: one.name ?? "",
      steps: (one.itemListElement ?? []).flatMap((step) => step["@id"] ?? []),
    }));
}

/** The groups whose queries are steps of the build, which the index lists in one table in the order the build runs them. */
const BUILD_STEPS = new Set(["derivations", "lenses"]);

/** The text from `start`, just after an opening brace, to its closing brace. */
function braced(code: string, start: number): string {
  let depth = 1;
  let at = start;
  for (; at < code.length && depth > 0; at++)
    depth += code[at] === "{" ? 1 : code[at] === "}" ? -1 : 0;
  return code.slice(start, at - 1);
}

/** A VALUES block's variables: `?one` or `(?one ?two)`. */
const VALUES = /VALUES\s*(\([^)]*\)|\?\w+)\s*\{/gi;
const VALUE = /<[^>]*>|"[^"]*"|[^\s()]+/g;

/**
 * The terms a query's CONSTRUCT template writes: those it names, and those the VALUES blocks give the variables the
 * template uses, which is how a step writes a predicate it takes from a table; none for a query with no template.
 */
function writtenBy(text: string): string[] {
  const code = withoutComment(text);
  const open = /CONSTRUCT\s*\{/i.exec(code);
  if (open === null) return [];
  const template = braced(code, open.index + open[0].length);
  const prefixes = code.match(/^\s*PREFIX\s.*$/gim) ?? [];
  const bound: string[] = [];
  for (const block of code.matchAll(VALUES)) {
    const variables = block[1]?.match(/\?\w+/g) ?? [];
    const used = variables.map((one) =>
      new RegExp(`\\${one}\\b`).test(template),
    );
    const body = braced(code, block.index + block[0].length);
    const rows =
      variables.length === 1
        ? [body]
        : (body.match(/\([^()]*\)/g) ?? []).map((row) => row.slice(1, -1));
    for (const row of rows)
      (row.match(VALUE) ?? []).forEach((value, at) => {
        if (used[at] === true) bound.push(value);
      });
  }
  const written = namedInQuery(
    `${prefixes.join("\n")}\n${template}\n${bound.join(" ")}`,
  );
  const namespaces = new Set(
    prefixes.flatMap((line) => /<([^>]*)>/.exec(line)?.[1] ?? []),
  );
  return [...written].filter((iri) => !namespaces.has(iri));
}

/** The rows of the build's table: each step in the order the build runs it, its section, the terms its template writes by label, and its page. */
function buildRows(
  queries: readonly Query[],
  sections: readonly PipelineSection[],
  facts: { label: (iri: string) => string },
): Content[][] {
  const steps = queries.filter(({ group }) => BUILD_STEPS.has(group));
  const byPath = new Map(steps.map((query) => [query.path, query]));
  const ordered: [string, Query][] = sections.flatMap(
    ({ name, steps: paths }) =>
      paths.flatMap((path) => {
        const query = byPath.get(path);
        byPath.delete(path);
        return query === undefined ? [] : [[name, query] as [string, Query]];
      }),
  );
  for (const query of byPath.values()) ordered.push(["", query]);
  return ordered.map(([section, query], at) => [
    String(at + 1),
    section,
    writtenBy(query.text).map(facts.label).join("; "),
    markup`<a href="${query.page.slice(QUERIES_FOLDER.length)}">${query.name}</a>`,
  ]);
}

/** What the matcher rules that apply to no class are listed under. */
const OTHER = "Other";

/**
 * Matcher rules, sorted by name, by the class each applies to, the classes by label and `Other` last: a rule that applies to
 * two classes is under each, and one the rule lists name none of is under `Other`.
 */
function classesOf(
  sorted: readonly Query[],
  appliesTo: ReadonlyMap<string, readonly string[]>,
): [string, Query[]][] {
  const classes = new Map<string, Query[]>();
  for (const query of sorted) {
    const labels = appliesTo.get(query.path) ?? [];
    for (const label of labels.length === 0 ? [OTHER] : labels)
      classes.set(label, [...(classes.get(label) ?? []), query]);
  }
  const order = (label: string): string =>
    label === OTHER ? "￿" : fold(label);
  return [...classes].sort(([a], [b]) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
  );
}

function indexPage(
  queries: readonly Query[],
  groups: readonly Group[],
  tree: string,
  chrome: Chrome,
  appliesTo: ReadonlyMap<string, readonly string[]>,
  build: readonly (readonly Content[])[],
): string {
  const first = groups.find(({ id }) => BUILD_STEPS.has(id))?.id;
  const shown = groups.flatMap((group) =>
    !BUILD_STEPS.has(group.id)
      ? [group]
      : group.id === first
        ? [
            {
              ...group,
              id: "derivations",
              title: "Build steps",
              about:
                "The queries the build runs over a pod, in the order it runs them.",
            },
          ]
        : [],
  );
  const by = (group: string): Query[] =>
    queries
      .filter((query) => query.group === group)
      .sort((a, b) =>
        fold(a.name) < fold(b.name) ? -1 : fold(a.name) > fold(b.name) ? 1 : 0,
      );
  const line = (query: Query): Html =>
    markup`<li><a href="${query.page.slice(QUERIES_FOLDER.length)}">${query.name}</a> <span class="about">${summaryOf(query)}</span></li>\n`;
  const family = ([label, rules]: [string, Query[]]): Html =>
    markup`<li><details class="family"><summary>${label} · ${rules.length} ${rules.length === 1 ? "rule" : "rules"}</summary>
<ul class="queries">
${rules.map(line)}</ul>
</details></li>
`;
  return shell({
    chrome,
    title: "Cascade queries",
    stylesheet: `../${STYLESHEET_FILE}`,
    hubRoot: "../",
    nav: markup`${frontPageLink(1)}\n`,
    main: markup`<h1>Cascade queries</h1>
<p class="prose">Every query cascade-vocabulary publishes, by kind: what it is for, as its file says, its text, the terms
it reads, and, for a named question or a view, its rows on ${ROWS_OF.name}'s example pod. The queries are read from
<a href="${tree}${QUERIES_FOLDER}">${QUERIES_FOLDER}</a>.</p>
<p class="terms">${shown.map(({ id, title }, at) => markup`${at === 0 ? "" : " · "}<a href="#${id}">${title}</a>`)}</p>
${shown.map(({ id, title, about }) => {
  if (id === "derivations")
    return markup`<h2 class="part" id="${id}"><span id="lenses"></span>${title}</h2>
<p class="prose">${about}</p>
${table(["Step", "Section", "Adds", "Query"], build)}`;
  if (id !== "questions")
    return markup`<h2 class="part" id="${id}">${title}</h2>
<p class="prose">${about}</p>
<ul class="queries">
${id === "matcher" ? classesOf(by(id), appliesTo).map(family) : by(id).map(line)}</ul>
`;
  const subjects = [
    ...new Set(by(id).map(({ subject }) => subject ?? "")),
  ].sort();
  return markup`<h2 class="part" id="${id}">${title}</h2>
<p class="prose">${about}</p>
${subjects.map(
  (
    subject,
  ) => markup`<h3 id="${id}-${slugOf(subject)}">About ${subject === "" ? "no kind of thing" : `the ${subject}`}</h3>
<ul class="queries">
${by(id)
  .filter((query) => (query.subject ?? "") === subject)
  .map(line)}</ul>
`,
)}`;
})}<p class="about">Read from cascade-vocabulary at <a href="${tree}">${tree}</a>; the example pod may have been built from another commit.</p>
`,
  }).text;
}

/** What the pages are made of. */
export interface QueryPages {
  readonly vocabulary: Files;
  /** The example whose rows the pages show; none when the build has not made it. */
  readonly example?: {
    readonly folder: string;
    readonly site: ReadonlyMap<string, Uint8Array>;
  };
  readonly chrome: Chrome;
}

/**
 * `queries/index.html`, which lists every `.rq` under the vocabulary's `queries/` by kind, and a page for each below it:
 * `queries/<kind>/<slug>.html`, a named question's under its subject (`queries/questions/pod/`). Its rows are those of
 * the example pod.
 */
export async function queryPages({
  vocabulary,
  example,
  chrome,
}: QueryPages): Promise<ReadonlyMap<string, Uint8Array>> {
  const paths = (await vocabulary.list("queries"))
    .filter((path) => path.endsWith(".rq"))
    .sort();
  const queries = await Promise.all(
    paths.map(async (path) => placed(path, await readText(vocabulary, path))),
  );
  const known = new Set(GROUPS.map(({ id }) => id));
  const groups = [
    ...GROUPS.filter(({ id }) => queries.some(({ group }) => group === id)),
    ...[...new Set(queries.map(({ group }) => group))]
      .filter((id) => !known.has(id))
      .sort()
      .map((id) => ({
        id,
        title: id,
        one: "Query",
        about: `The queries under ${QUERIES_FOLDER}${id}/.`,
      })),
  ];
  const addresses = await queryAddresses(paths);
  for (const query of queries) query.page = addresses.get(query.path) ?? "";
  const { terms, properties, naming, appliesTo, label } =
    await queryFacts(vocabulary);
  const build = buildRows(queries, await pipelineSections(vocabulary), {
    label,
  });
  const rows = rowsOf(example);
  const tree = vocabulary.iri;
  const blob = tree.includes("/tree/")
    ? tree.replace("/tree/", "/blob/")
    : tree;
  const files = new Map<string, Uint8Array>([
    [
      QUERIES_PAGE,
      encoder.encode(
        indexPage(queries, groups, tree, chrome, appliesTo, build),
      ),
    ],
  ]);
  for (const query of queries)
    files.set(
      query.page,
      encoder.encode(
        queryPage(
          query,
          groups.find(({ id }) => id === query.group) as Group,
          { terms, properties, naming: naming.get(query.path) },
          rows,
          blob,
          chrome,
        ),
      ),
    );
  return files;
}
