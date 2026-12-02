/** A cell of an answer: its term in N-Triples, and the links in it. */
interface Cell {
  readonly value: string;
  /** Every term the cell holds, in N-Triples, where it stacks several. */
  readonly values: readonly string[];
  readonly hrefs: readonly string[];
}

/** A block of a page: one query, with its rows by shown column. */
export interface Block {
  readonly id?: string;
  /** The column whose value says which row a row belongs to, where the table stacks the rows of one value into one. */
  readonly group?: string;
  readonly title: string;
  readonly path: string;
  /** The SPARQL its Query control shows. */
  readonly sparql: string;
  /** The SQL its Query control shows, or "" where it shows none. */
  readonly sql: string;
  /** Its Query control's "Asked with" table: each parameter's value, in words and as the terms it names, by the parameter as written. */
  readonly asked: ReadonlyMap<
    string,
    { readonly said: string; readonly values: readonly string[] }
  >;
  /** The variable each column of its table shows, in order. */
  readonly columns: readonly string[];
  /** Each column's heading, in order. */
  readonly headings: readonly string[];
  readonly rows: readonly ReadonlyMap<string, Cell>[];
  /** The block's text, its tags left out. */
  readonly said: string;
  readonly hrefs: readonly string[];
}

export interface Page {
  readonly h1: string;
  /** The words of the paragraph the page opens with, its lede, or "" where it has none. */
  readonly opens: string;
  /** The page's text, its tags left out. */
  readonly said: string;
  /** The text of each preformatted block, as it is. */
  readonly code: readonly string[];
  readonly hrefs: readonly string[];
  readonly ids: ReadonlySet<string>;
  readonly blocks: readonly Block[];
  /** Every Query control on the page, wherever it sits: under a table, or inside a row that expands. Only its path, queries, parameters and links are read. */
  readonly controls: readonly Block[];
  /** The sections folded under their own title: the summary's words and whether it is open. */
  readonly folds: readonly {
    readonly title: string;
    readonly said: string;
    readonly open: boolean;
  }[];
  /** The groups of sections folded together, in page order: the summary's words, whether open, and the id of each section in it. */
  readonly groups: readonly {
    readonly said: string;
    readonly open: boolean;
    readonly ids: readonly string[];
  }[];
  /** The sections that collapsed to one line for want of rows: the line's markup and words, its title and its link. */
  readonly nones: readonly {
    readonly line: string;
    readonly title: string;
    readonly said: string;
    readonly href: string;
  }[];
}

function unescaped(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#34;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function all(pattern: RegExp, text: string): string[] {
  return [...text.matchAll(pattern)].map((match) => unescaped(match[1] ?? ""));
}

/** Where the site sits on its server for {@link rooted}: one folder down, so a link may climb out of it. */
const SERVER = "https://site.example/";
const SITE = `${SERVER}site/`;

/** A page's local link as a path from the site's root, `../` before it when it climbs out; any other as written. */
function rooted(href: string, page: string | undefined): string {
  if (page === undefined || /^[a-z][a-z0-9+.-]*:/i.test(href)) return href;
  const { href: resolved } = new URL(href, SITE + page);
  return resolved.startsWith(SITE)
    ? resolved.slice(SITE.length)
    : `../${resolved.slice(SERVER.length)}`;
}

function links(markup: string, page: string | undefined): string[] {
  return all(/href="([^"]*)"/g, markup).map((href) => rooted(href, page));
}

function first(pattern: RegExp, text: string): string {
  return unescaped(pattern.exec(text)?.[1] ?? "");
}

function block(markup: string, page: string | undefined): Block {
  const id = /^ id="([^"]*)"/.exec(markup)?.[1];
  const table =
    /<div class="answer">\s*<table[^>]*>([\s\S]*?)<\/table>/.exec(
      markup,
    )?.[1] ?? "";
  const group = /<div class="answer">\s*<table data-group="([^"]*)"/.exec(
    markup,
  )?.[1];
  const head = /<thead>([\s\S]*?)<\/thead>/.exec(table)?.[1] ?? "";
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(table)?.[1] ?? "";
  const columns = all(/<th data-column="([^"]*)"/g, head);
  const bind =
    /<table class="bind">([\s\S]*?)<\/table>/.exec(markup)?.[1] ?? "";
  const bound = /<tbody>([\s\S]*?)<\/tbody>/.exec(bind)?.[1] ?? "";
  return {
    ...(id === undefined ? {} : { id }),
    ...(group === undefined ? {} : { group }),
    title: first(/<h2>([\s\S]*?)<\/h2>/, markup),
    path: first(/<code class="query-path">([\s\S]*?)<\/code>/, markup),
    sparql: first(
      /<div class="tab-panel" data-tab="sparql">\s*<pre><code>([\s\S]*?)<\/code><\/pre>/,
      markup,
    ),
    sql: first(
      /<div class="tab-panel" data-tab="sql">\s*<pre><code>([\s\S]*?)<\/code><\/pre>/,
      markup,
    ),
    asked: new Map(
      [...bound.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, row]) => {
        const cells = [...(row ?? "").matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)];
        const value = cells[2]?.[1] ?? "";
        return [
          said(cells[0]?.[1] ?? "").trim(),
          {
            said: said(value).trim(),
            values: all(/<data value="([^"]*)"/g, value),
          },
        ] as const;
      }),
    ),
    columns,
    headings: all(/<th[^>]*>([\s\S]*?)<\/th>/g, head),
    rows: [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(
      ([, row]) =>
        new Map(
          [...(row ?? "").matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].flatMap(
            ([, cell], at) =>
              cell === undefined || cell === ""
                ? []
                : [
                    [
                      columns[at] ?? "",
                      {
                        value: first(/<data value="([^"]*)"/, cell),
                        values: all(/<data value="([^"]*)"/g, cell),
                        hrefs: links(cell, page),
                      },
                    ] as const,
                  ],
          ),
        ),
    ),
    said: said(markup),
    hrefs: links(markup, page),
  };
}

function said(markup: string): string {
  return unescaped(markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "));
}

/**
 * A page of the site as a reader sees it: its heading, its links and anchors, and each block on it. Given the page's
 * path, its local links are read as paths from the site's root. The website's header and footer are not the page's.
 */
export function readPage(whole: string, page?: string): Page {
  const markup = whole
    .replace(/<a class="b-skip"[^>]*>[^<]*<\/a>\s*/, "")
    .replace(/<div class="sx-strip">[\s\S]*?<\/header>\s*/, "")
    .replace(/<div class="sx-subbar">[\s\S]*?<\/div>\s*/, "")
    .replace(/<footer class="sx-footer">[\s\S]*?<\/footer>\s*/, "");
  return {
    h1: first(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/, markup),
    opens: said(
      /<p class="lede">([\s\S]*?)<\/p>/.exec(markup)?.[1] ?? "",
    ).trim(),
    said: said(markup),
    code: all(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/g, markup),
    hrefs: links(markup, page),
    ids: new Set(all(/\sid="([^"]*)"/g, markup)),
    folds: [
      ...markup.matchAll(
        /<details class="fold"( open)?>\s*<summary><h2>([\s\S]*?)<\/h2>([\s\S]*?)<\/summary>/g,
      ),
    ].map(([, open, title, rest]) => ({
      title: unescaped(title ?? ""),
      said: said(`${title}${rest}`).trim(),
      open: open !== undefined,
    })),
    groups: markup
      .split('<details class="group"')
      .slice(1)
      .map((part) => ({
        said: said(
          /<summary>([\s\S]*?)<\/summary>/.exec(part)?.[1] ?? "",
        ).trim(),
        open: /^\s*open/.test(part),
        ids: [...part.matchAll(/<section class="query" id="([^"]*)"/g)].map(
          ([, id]) => unescaped(id ?? ""),
        ),
      })),
    nones: [
      ...markup.matchAll(
        /<p class="none"><strong>([^<]*)<\/strong>([^<]*)<a href="([^"]*)">([^<]*)<\/a><\/p>/g,
      ),
    ].map(([line, title, between, href, link]) => ({
      line: line ?? "",
      title: unescaped(title ?? ""),
      said: unescaped(`${title}${between}${link}`),
      href: rooted(unescaped(href ?? ""), page),
    })),
    controls: markup
      .split('<details class="query-control">')
      .slice(1)
      .map((part) => block(part, page)),
    blocks: markup
      .split('<section class="query"')
      .slice(1)
      .map((part) => block(part.split("</section>")[0] ?? "", page)),
  };
}

/**
 * Where a section's or an expansion's Query control sits in `html`: the headings (or summaries) of those whose first
 * table comes before their first control. The control's own `bind` table is not a table of rows.
 */
export function controlsBelowRows(html: string): string[] {
  const below: string[] = [];
  const chunks = [
    ...html.split(/<section[ >]/).slice(1),
    ...html.split('<details class="expand">').slice(1),
  ];
  for (const chunk of chunks) {
    const own = chunk.split(/<\/section>|<\/details>\s*(?=<\/td>)/)[0] ?? "";
    const control = own.indexOf('<details class="query-control">');
    const table = own.search(/<table(?! class="bind")/);
    if (control >= 0 && table >= 0 && table < control)
      below.push(/<(?:h2|summary)>([^<]*)</.exec(own)?.[1] ?? own.slice(0, 60));
  }
  return below;
}
