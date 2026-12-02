import { QUESTIONS, type Term, written } from "@cascade-runtime/runtime";
import { type Answer, withoutSqlComment } from "./answer.js";
import { thingPage } from "./entry-page.js";
import { importPage } from "./import-page.js";
import { entriesPage, judgmentsPage, recordsPage } from "./index-pages.js";
import { chipScript, tabScript } from "./fold-script.js";
import { type Content, Html, markup, shell } from "./html.js";
import { namedInQuery } from "./term-reference.js";
import { fileHref, QUERIES_FOLDER, sharedPageOf, termHref } from "./links.js";
import type { Site } from "./site.js";
import { code, codePage, COPY, prefixed, shown } from "./terms.js";

const VIEWS = "pod/Which view lists each kind";
const SHOWS = "entry/What it shows";

/** A term as a cell shows it: its label or its value, linked to its page, in a `data` element holding the term. */
export function term(
  site: Site,
  value: Term,
  label?: Term,
  linked = true,
): Html {
  const data = (inner: Content): Html =>
    markup`<data value="${written(value)}">${inner}</data>`;
  if (value.termType === "Literal") return data(shown(value));
  const coded = code(value.value, site.codeSystems);
  if (coded !== undefined) {
    const page = codePage(value.value, site.codeSystems);
    const said = `${coded[0]} ${coded[1]}`;
    return data(
      page === undefined ? said : markup`<a href="${page}">${said}</a>`,
    );
  }
  const address = site.pod.address;
  const known = site.labels.get(value.value);
  const reference =
    (known !== undefined || site.definitions.has(value.value)) &&
    site.options.terms !== undefined
      ? termHref(
          value.value,
          site.options.terms,
          site.properties.has(value.value),
        )
      : undefined;
  const plain =
    value.termType === "BlankNode"
      ? written(value)
      : (prefixed(value.value) ?? value.value);
  const said =
    label !== undefined
      ? label.value
      : known !== undefined
        ? known
        : value.termType === "NamedNode" && value.value.startsWith(address)
          ? markup`<code>${value.value.slice(address.length)}</code>`
          : markup`<code>${plain}</code>`;
  const isFile =
    value.value.startsWith(address) &&
    site.pod.files.includes(value.value.slice(address.length));
  const [first, second] = isFile
    ? [site.href(value), site.page(value)]
    : [site.page(value), site.href(value)];
  const main = (linked ? (first ?? second) : undefined) ?? reference;
  return data(
    main === undefined ? said : markup`<a href="${main}">${said}</a>`,
  );
}

/** A column's heading in words, where splitting its variable's name at each capital letter reads wrong. */
const HEADINGS: Readonly<Record<string, string>> = {
  hgvs: "HGVS",
};

/** A column's heading: its variable's name split into words at each capital letter, the first word capitalised. */
export function heading(column: string): string {
  const said = HEADINGS[column];
  if (said !== undefined) return said;
  const words = column.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/** The query's own page, where the site knows where the query pages are. */
function questionPage(site: Site, answer: Answer): string | undefined {
  const { queries } = site.options;
  const address = site.queryPages.get(answer.query.path);
  return queries === undefined || address === undefined
    ? undefined
    : `${queries}${address.slice(QUERIES_FOLDER.length)}`;
}

/**
 * The Query control above a table, folded: the query's SPARQL bound to what the table is about, so it gives the table's
 * rows, and its SQL with the `asked` table and the named parameters it takes, each in a tab, and what each is asked with.
 * A table that reads other questions besides shows a control for each, named by its question.
 */
export function queryControl(
  site: Site,
  answer: Answer,
  ...joined: readonly Answer[]
): Html {
  return joined.length === 0
    ? controlOf(site, answer, false)
    : markup`${[answer, ...joined].map((each) => controlOf(site, each, true))}`;
}

function controlOf(site: Site, answer: Answer, named: boolean): Html {
  const { defaultLens, name, blob, terms } = site.options;
  const { question, about, things, records } = answer;
  const { sql } = answer.query;
  const file =
    blob !== undefined &&
    markup` <a href="${fileHref(answer.query.path.split("/").map(encodeURIComponent).join("/"), blob)}">Full file on GitHub</a>`;
  const own = questionPage(site, answer);
  const page =
    own !== undefined && markup` <a href="${own}">The question's page</a>`;
  const linked = answer.lens === site.options.lens;
  const parameter = (named: string, language: string, value: Content): Html =>
    markup`<tr><td data-label="Parameter"><code>${named}</code></td><td data-label="Language">${language}</td><td data-label="Value for this page">${value}</td></tr>\n`;
  const listed = (things: readonly Term[]): Html[] =>
    things.map(
      (one, at) =>
        markup`${at === 0 ? "" : "; "}${term(site, one, undefined, linked)}`,
    );
  const asked =
    sql !== undefined &&
    (!answer.readsAsked
      ? parameter(
          "asked",
          "SQL, a table of records",
          about === undefined
            ? "not read: it runs whole, on the whole pod"
            : markup`not read: it runs whole, on the whole pod, and gives the rows of every ${about}`,
        )
      : about === undefined
        ? parameter("asked", "SQL, a table of records", "empty: the whole pod")
        : parameter(
            "asked",
            "SQL, a table of records",
            answer.across === undefined
              ? listed(records)
              : markup`${listed(records)}. The SQL gives the rows of these records from every ${answer.across} that brought them`,
          ));
  const rows = [
    about !== undefined &&
      things.length > 0 &&
      parameter(`?${about}`, "SPARQL, as VALUES", listed(things)),
    asked,
    ...(sql === undefined ? [] : answer.parameters).map((named) =>
      parameter(named, "SQL, named", "none: every row"),
    ),
  ];
  const bind =
    rows.some(Boolean) &&
    markup`<table class="bind">
<caption>Asked with</caption>
<thead><tr><th>Parameter</th><th>Language</th><th>Value for this page</th></tr></thead>
<tbody>
${rows}</tbody>
</table>
`;
  const graphdb =
    question !== undefined &&
    (answer.lens === defaultLens
      ? markup`<p>Or in GraphDB, open the saved query <code>${question}</code> in the repository <code>${name}</code>${about !== undefined && markup`, which gives the rows of every ${about}`}.</p>\n`
      : markup`<p>GraphDB holds the pod under the ${defaultLens} lens only.</p>\n`);
  const runIt =
    question !== undefined &&
    markup`<p>Run it yourself, from the runtime's root: save the SPARQL above as <code>query.rq</code>, then</p>
<pre><code>${site.options.ask} --query query.rq${answer.lens !== defaultLens && ` --lens ${answer.lens}`}</code></pre>
`;
  const uses =
    terms === undefined
      ? []
      : [...namedInQuery(answer.query.text)].filter((iri) =>
          site.labels.has(iri),
        );
  const using =
    uses.length > 0 &&
    markup`<p>The terms it uses: ${uses.map((iri, at) => markup`${at === 0 ? "" : ", "}<a href="${termHref(iri, terms ?? "", site.properties.has(iri))}"><code>${prefixed(iri) ?? iri}</code></a>`)}.</p>\n`;
  return markup`<details class="query-control">
<summary>Query${named && markup` · ${answer.title}`} · SPARQL${sql !== undefined && " / SQL"}</summary>
<div class="tabs"><code class="query-path">${answer.query.path}</code>
<button type="button" class="tab" data-tab="sparql" aria-pressed="true">SPARQL</button>${
    sql !== undefined &&
    markup`
<button type="button" class="tab" data-tab="sql" aria-pressed="false">SQL</button>`
  }${file}${page}</div>
${bind}<div class="tab-panel" data-tab="sparql">
<pre><code>${answer.sparql}</code></pre>
${runIt}${graphdb}</div>
${
  sql !== undefined &&
  markup`<div class="tab-panel" data-tab="sql">
<pre><code>${withoutSqlComment(sql)}</code></pre>
</div>
`
}${using}</details>`;
}

function block(
  site: Site,
  answer: Answer,
  inner: Content,
  id?: string,
  fold = false,
): Html {
  const count = answer.rows.length;
  const control = queryControl(site, answer);
  const body = markup`${answer.question === undefined && markup`<p class="prose">${answer.prose}</p>\n`}${inner}`;
  return markup`
<section class="query"${id !== undefined && markup` id="${id}"`}>
${
  fold
    ? markup`<details class="fold">
<summary><h2>${answer.title}</h2> <span class="about">${count} ${count === 1 ? "row" : "rows"}</span></summary>
${control}
${body}
</details>`
    : markup`<div class="head"><h2>${answer.title}</h2>
${control}</div>
${body}`
}
</section>`;
}

export function rowsTable(site: Site, answer: Answer): Html {
  const linked = answer.lens === site.options.lens;
  const columns = answer.withoutEmpty(...answer.shown).shown;
  const count = answer.rows.length;
  const cell = (row: Answer["rows"][number], column: string): Html => {
    const value = row.get(column);
    return markup`<td data-label="${heading(column)}">${value !== undefined && term(site, value, row.get(`${column}Label`), linked)}</td>`;
  };
  return markup`<div class="answer">
<table>
<thead><tr>${columns.map((column) => markup`<th data-column="${column}">${heading(column)}</th>`)}</tr></thead>
<tbody>
${answer.rows.map((row) => markup`<tr>${columns.map((column) => cell(row, column))}</tr>\n`)}</tbody>
</table>
</div>
<p class="count">${count} ${count === 1 ? "row" : "rows"}</p>`;
}

/** A question that returned no row, in one line: its title, none, and the question's own page when the site knows where the queries are. */
export function none(site: Site, answer: Answer, lensed: boolean): Html {
  const href = questionPage(site, answer);
  return markup`<p class="none"><strong>${answer.title}</strong>: none${lensed && ` under the ${answer.lens} lens`}.${href !== undefined && markup` <a href="${href}">The question</a>`}</p>
`;
}

/**
 * A question's table with its Query control, or, with no rows, its one line. Each of `chips` ({@link countChips}) is put
 * inside its section above the table, where {@link chipScript} finds it.
 */
export function question(
  site: Site,
  answer: Answer,
  lensed = false,
  fold = false,
  chips: readonly Html[] = [],
): Html {
  if (answer.rows.length === 0) return none(site, answer, lensed);
  return block(
    site,
    answer,
    [
      lensed && markup`<p class="lens">Under the ${answer.lens} lens.</p>\n`,
      chips,
      rowsTable(site, answer),
    ],
    undefined,
    fold,
  );
}

/** The links at the head of every page of the site. */
export function navOf(site: Site): Html {
  return markup`<a href="index.html">${site.pod.title}</a>
<a href="records.html">Records</a>
<a href="judgments.html">Judgments</a>
<a href="entries.html">Entries</a>
<a href="files.html">Files</a>
`;
}

/**
 * The head every page of one kind of thing opens with: the pod's title as the kicker, the title, one sentence, then for each
 * class its CURIE with its term page and its Turtle on GitHub at the line that defines it, and the folder of questions on
 * GitHub that the page's tables are asked with. Each link is left out where the site was given nowhere to link it.
 */
export function pageHead(
  site: Site,
  head: {
    readonly title: string;
    readonly sentence: string;
    readonly classes: readonly string[];
    readonly questions: readonly string[];
  },
): Html {
  const { blob, terms } = site.options;
  const classes = head.classes.map((iri) => {
    const turtle = site.definitions.get(iri);
    return markup`<span class="curie"><code>${prefixed(iri) ?? iri}</code></span>${
      terms !== undefined &&
      markup`<a href="${termHref(iri, terms, site.properties.has(iri))}">Definition</a>`
    }${
      blob !== undefined &&
      turtle !== undefined &&
      markup`<a href="${fileHref(turtle, blob)}">Turtle on GitHub</a>`
    }`;
  });
  const questions =
    blob === undefined
      ? []
      : head.questions.map(
          (folder) =>
            markup`<a href="${fileHref(`${QUESTIONS}${folder}`, blob.replace("/blob/", "/tree/"))}">Questions: ${folder}</a>`,
        );
  return markup`<header class="page-head">
<p class="kind">${site.pod.title}</p>
<h1>${head.title}</h1>
<p class="lede">${head.sentence}</p>
<p class="links">${[...classes, ...questions]}</p>
</header>
`;
}

/**
 * The count chips above a table: one for each value its column holds in the answer's rows, with how many rows hold it,
 * the most first. A value no row holds has none. Pressed, a chip shows only the rows of the table after it that hold its
 * value, where the page has {@link chipScript}. A chip reads as the row's `labelColumn` (`<column>Label` unless named), else
 * as the CURIE of an IRI, else as `Unnamed`: never a raw IRI. Chips of several groups above one table all apply at once.
 */
export function countChips(
  answer: Answer,
  column: string,
  label: string,
  labelColumn = `${column}Label`,
): Html {
  const counted = new Map<string, { text: string; count: number }>();
  for (const row of answer.rows) {
    const value = row.get(column);
    if (value === undefined) continue;
    const key = written(value);
    const found = counted.get(key);
    counted.set(key, {
      text:
        found?.text ??
        row.get(labelColumn)?.value ??
        (value.termType === "Literal"
          ? shown(value)
          : (prefixed(value.value) ?? "Unnamed")),
      count: (found?.count ?? 0) + 1,
    });
  }
  if (counted.size === 0) return new Html("");
  const chips = [...counted]
    .sort(([, a], [, b]) => b.count - a.count)
    .map(
      ([key, { text, count }]) =>
        markup`<button type="button" class="chip" data-value="${key}" aria-pressed="false">${text} ${count}</button>\n`,
    );
  return markup`<p class="chips" role="group" aria-label="${label}" data-label="${heading(column)}" hidden>${label}: ${chips}</p>
`;
}

export function layout(
  site: Site,
  title: string,
  main: Content,
  after?: Content,
): Html {
  return shell({
    chrome: site.options.chrome,
    title: markup`${title} · ${site.pod.title}`,
    stylesheet: "site.css",
    nav: navOf(site),
    main: markup`${main}\n`,
    after: [
      after,
      markup`<script>${new Html(tabScript())}</script>\n<script>${new Html(chipScript())}</script>\n`,
    ],
  });
}

function viewPage(site: Site, view: Term): Html {
  const path = view.value.slice(site.pod.address.length);
  const built = site.built.get(view.value);
  const wrote =
    built !== undefined &&
    block(
      site,
      built.answer,
      markup`<p class="answer">It wrote <a href="${COPY}${path}"><code>${path}</code></a>, ${built.statements} statements.</p>`,
    );
  return layout(
    site,
    path,
    markup`<p class="kind">View</p>
<h1>${path}</h1>
<p class="iri"><code>${view.value}</code></p>
${site.about(view).map((answer) => question(site, answer))}
${wrote}
${question(site, site.question(VIEWS).of("view", view))}
${question(site, site.question(SHOWS).of("view", view))}`,
  );
}

/** The page at a plain address that several things share the name of: each of them, linked. */
function sharedPage(site: Site, path: string, things: readonly Term[]): Html {
  const [first] = things;
  const name = first === undefined ? path : site.label(first);
  return layout(
    site,
    name,
    markup`<h1>${name}</h1>
<p>${things.length} things are called this. Each has a page of its own:</p>
<ul>
${things.map(
  (
    thing,
  ) => markup`<li><a href="${site.page(thing)}">${site.label(thing)}</a> <code>${thing.value}</code></li>
`,
)}</ul>`,
  );
}

/** Every page of the site, by its path. */
export function pages(site: Site): Map<string, Html> {
  const found = new Map<string, Html>([
    ["records.html", recordsPage(site)],
    ["judgments.html", judgmentsPage(site)],
    ["entries.html", entriesPage(site)],
  ]);
  for (const view of site.views) {
    const page = site.page(view);
    if (page !== undefined) found.set(page, viewPage(site, view));
  }
  for (const [kind, things] of site.things) {
    for (const thing of things) {
      const page = site.page(thing);
      if (page !== undefined && !found.has(page))
        found.set(
          page,
          kind === "import"
            ? importPage(site, thing)
            : thingPage(site, kind, thing),
        );
    }
  }
  const shared = new Map<string, Term[]>();
  const named = [...site.views, ...[...site.things.values()].flat()];
  for (const thing of named) {
    const plain = sharedPageOf(site.page(thing) ?? "");
    if (plain !== undefined && !found.has(plain))
      shared.set(plain, [...(shared.get(plain) ?? []), thing]);
  }
  for (const [path, things] of shared)
    found.set(path, sharedPage(site, path, things));
  return new Map([...found].map(([path, page]) => [path, from(path, page)]));
}

/**
 * The page with each link written from the site's root made one from the page's own folder. Only a `markup` template's
 * literal text can hold ` href="`: a value put in it has its quotes escaped.
 */
function from(path: string, page: Html): Html {
  const up = "../".repeat(path.split("/").length - 1);
  return up === ""
    ? page
    : new Html(
        page.text.replace(
          / href="(?![a-z][a-z0-9+.-]*:|#|\/)/gi,
          ` href="${up}`,
        ),
      );
}
