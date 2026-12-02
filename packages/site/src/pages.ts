import {
  LENSES,
  type Term,
  type Triple,
  written,
} from "@cascade-runtime/runtime";
import { type Answer, withoutSqlComment } from "./answer.js";
import { foldScript, tabScript } from "./fold-script.js";
import { type Content, Html, markup, shell } from "./html.js";
import { namedInQuery } from "./term-reference.js";
import {
  fileHref,
  QUERIES_FOLDER,
  ruleHref,
  sharedPageOf,
  termHref,
} from "./links.js";
import type { Site } from "./site.js";
import {
  CALLED,
  code,
  codePage,
  COPY,
  FILED,
  HISTORY,
  IMPORTED,
  PEOPLE,
  prefixed,
  shown,
  STATED,
  terms,
} from "./terms.js";

const FOLDERS = "pod/What each folder holds";
const VIEWS = "pod/Which view lists each kind";
const COUNTED = "pod/How many judgments count";
const HIDDEN = "record/Why it is in no view";
const SHOWS = "entry/What it shows";
const ELSEWHERE = [
  FOLDERS,
  VIEWS,
  CALLED,
  COUNTED,
  STATED,
  HISTORY,
  PEOPLE,
  IMPORTED,
  FILED,
];
const COMPARED = [COUNTED, "pod/My immunizations"];

function term(site: Site, value: Term, label?: Term, linked = true): Html {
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
    known !== undefined && site.options.terms !== undefined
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
        ? markup`${known} <code>${prefixed(value.value) ?? value.value}</code>`
        : value.termType === "NamedNode" && value.value.startsWith(address)
          ? markup`<code>${value.value.slice(address.length)}</code>`
          : markup`<code>${plain}</code>`;
  const [href, page, turtle] = linked
    ? [site.href(value), site.page(value), site.turtle(value)]
    : [];
  const main = href ?? reference;
  return data([
    main === undefined ? said : markup`<a href="${main}">${said}</a>`,
    page !== undefined &&
      page !== main &&
      markup` <a class="also" href="${page}">page</a>`,
    turtle !== undefined &&
      turtle !== main &&
      markup` <a class="also" href="${turtle}">Turtle</a>`,
    reference !== undefined &&
      reference !== main &&
      markup` <a class="also" href="${reference}">term</a>`,
  ]);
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
 * The Query control under a table, folded: the query's SPARQL bound to what the table is about, so it gives the table's
 * rows, and its SQL with the `asked` table and the named parameters it takes, each in a tab, and what each is asked with.
 */
export function queryControl(site: Site, answer: Answer): Html {
  const { defaultLens, name, blob, terms } = site.options;
  const { question, about, thing, records } = answer;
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
      thing !== undefined &&
      parameter(`?${about}`, "SPARQL, as VALUES", listed([thing])),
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
<summary>Query · SPARQL${sql !== undefined && " / SQL"}</summary>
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
  const body = markup`${answer.question === undefined && markup`<p class="prose">${answer.prose}</p>\n`}${inner}
${queryControl(site, answer)}`;
  return markup`
<section class="query"${id !== undefined && markup` id="${id}"`}>
${
  fold
    ? markup`<details class="fold">
<summary><h2>${answer.title}</h2> <span class="about">${count} ${count === 1 ? "row" : "rows"}</span></summary>
${body}
</details>`
    : markup`<h2>${answer.title}</h2>
${body}`
}
</section>`;
}

function rowsTable(site: Site, answer: Answer): Html {
  const linked = answer.lens === site.options.lens;
  const columns = answer.shown;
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

export function question(
  site: Site,
  answer: Answer,
  lensed = false,
  fold = false,
): Html {
  if (answer.rows.length === 0) return none(site, answer, lensed);
  return block(
    site,
    answer,
    [
      lensed && markup`<p class="lens">Under the ${answer.lens} lens.</p>\n`,
      rowsTable(site, answer),
    ],
    undefined,
    fold,
  );
}

/** The links at the head of every page of the site. */
export function navOf(site: Site): Html {
  return markup`${
    site.options.front !== undefined &&
    markup`<a href="${site.options.front}">Cascade Protocol reference</a>
`
  }<a href="index.html">The pod</a>
<a href="files.html">The explorer</a>
<a href="layout.html">How the pod is laid out</a>
<a href="pipeline.html">How a view is built</a>
<a href="not-shown.html">Not shown</a>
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
    after: [after, markup`<script>${new Html(tabScript())}</script>\n`],
  });
}

function home(site: Site): Html {
  const whole = [...site.questions]
    .filter(([name]) => name.startsWith("pod/") && !ELSEWHERE.includes(name))
    .map(([, answer]) => question(site, answer, false, true));
  return layout(
    site,
    "How the pod is laid out",
    markup`<p class="kind">${site.pod.title}</p>
<h1>How this pod is laid out</h1>
<p>A pod is a person's own store of data on a Solid server, at an address of its own: this one is at
<code>${site.pod.address}</code>. It is a tree of files, and every file but the stored documents is Turtle, statements of
the form <em>subject property value</em>. Everything on this site was asked of those files with SPARQL, and every section
shows the question it asked: open <em>Query</em> under any table to read it in SPARQL or SQL, and run it yourself.</p>
<dl class="layout">
<dt><code>records/</code></dt>
<dd>What each source told the pod, one folder per type. A record's own file says only what it is; each time its source sends
it, a revision arrives in a file of its own, carrying a version, the content, in another.</dd>
<dt><code>provenance/</code></dt>
<dd>Where records came from: each source document, each import that brought documents in, and each time the person entered
something themselves.</dd>
<dt><code>attachments/</code></dt>
<dd>The source documents' own bytes, such as a hospital's FHIR file, each named by the hash of its bytes.</dd>
<dt><code>judgments/</code></dt>
<dd>Decisions about records: that two are the same thing, that they differ, that one is wrong, or whose a patient profile
is.</dd>
<dt><code>references/</code></dt>
<dd>The code tables the matcher compares codes with, one file per table and per version.</dd>
<dt><code>subject/</code></dt>
<dd>The person the pod is about.</dd>
<dt><code>clinical/</code></dt>
<dd>The views: one file per type, listing entries an app can show. The build writes them and can always write them again.</dd>
<dt><code>profile/</code>, <code>settings/</code>, <code>manifest.ttl</code></dt>
<dd>Solid's own files: the owner's profile, which names the pod's root and the preferences file; the preferences file,
which names the type index; and the type index, which says which view lists each type. The build writes the type index
from the pod's layout, beside the manifest, which says what built the pod.</dd>
</dl>
<p>Some folders have two-character folders inside them. Those only spread the files out, so no folder holds too many.</p>
${question(site, site.question(FOLDERS), false, true)}

<h2 class="part">The views</h2>
<p>An app does not read records. It reads a view: one file per type, whose entries each join the records judged to be the
same thing. <a href="pipeline.html">How a view is built</a> shows each step from records to views, and
<a href="not-shown.html">Not shown</a> lists the records no view shows, and why.</p>
${question(site, site.question(VIEWS), false, true)}

<h2 class="part">Questions about the whole pod</h2>
<p>Each record, entry, judgment and patient profile has a page of its own with the questions about it. These are the
questions about the pod as a whole.</p>
${whole}`,
  );
}

function addedTable(site: Site, added: readonly Triple[]): Html {
  if (added.length === 0)
    return markup`<p class="count">It added nothing to this pod.</p>`;
  return markup`<div class="answer">
<table>
<thead><tr><th>Term</th><th>Statements added</th></tr></thead>
<tbody>
${terms(added).map(([value, count]) => markup`<tr><td data-label="Term">${term(site, value)}</td><td data-label="Statements added">${count}</td></tr>\n`)}</tbody>
</table>
</div>`;
}

function pipeline(site: Site): Html {
  const { lens } = site.options;
  const isLens = (answer: Answer): boolean =>
    answer.query.path.startsWith(LENSES);
  const otherLenses = [...site.pipeline]
    .filter(([other]) => other !== lens)
    .flatMap(([, steps]) => steps.filter(({ answer }) => isLens(answer)))
    .map(({ answer, added }) =>
      block(
        site,
        answer,
        [
          markup`<p class="lens">The other lens. Had the pod been built with it, it would have added this instead.</p>\n`,
          addedTable(site, added),
        ],
        answer.title,
      ),
    );
  const ran = site.pipeline.get(lens) ?? [];
  const phases: { title: string; steps: Content[] }[] = [];
  for (const { answer, added } of ran) {
    const title = site.sections.find(({ steps }) =>
      steps.includes(answer.query.path),
    )?.name;
    if (title === undefined)
      throw new Error(
        `${answer.query.path} sits in no section of the vocabulary's ro-crate-metadata.json, which the pipeline page folds its steps under`,
      );
    if (phases.at(-1)?.title !== title) phases.push({ title, steps: [] });
    phases
      .at(-1)
      ?.steps.push([
        block(
          site,
          answer,
          [
            isLens(answer) &&
              markup`<p class="lens">This step is the lens.</p>\n`,
            addedTable(site, added),
          ],
          answer.title,
        ),
        isLens(answer) && otherLenses,
      ]);
  }
  const steps = phases.map(
    ({ title, steps: held }) => markup`
<details class="group">
<summary>${title} <span class="about">${held.length}</span></summary>
${held}</details>`,
  );
  const compared = COMPARED.map(
    (name) => markup`
<div class="lenses">
${[...site.answers.values()].map((answers) => {
  const answer = answers.get(name);
  return (
    answer !== undefined && markup`<div>${question(site, answer, true)}</div>\n`
  );
})}</div>`,
  );
  const called = site.question(CALLED);
  const built = [...site.built].map(([file, { answer, statements }]) => {
    const path = file.slice(site.pod.address.length);
    const view = site.views.find(({ value }) => value === file);
    const page = view === undefined ? undefined : site.page(view);
    return block(
      site,
      answer,
      markup`<p class="answer">It wrote <a href="${COPY}${path}"><code>${path}</code></a>, ${statements} statements.
${page !== undefined && markup`<a href="${page}">The view's page</a> shows its entries.`}</p>`,
      answer.title,
    );
  });
  return layout(
    site,
    "How a view is built",
    markup`<h1>How a view is built</h1>
<p>The pod's own files hold only what arrived and what was decided: records, their revisions and versions, the documents
they came from, and judgments. Everything an app shows is worked out from those by queries that run in a fixed order. Each
is a CONSTRUCT: it reads the store and adds statements to it, and the next one can read them.</p>
<p>Together the statements they add are the derived state. It is never written into the pod. A store that loads the pod
runs the queries again and keeps their statements as a graph of its own, <code>${site.derivedGraph}</code>; the GraphDB
loader loads it the same way, so every question can read it.</p>
<p>One step, the lens, decides which judgments count. It is the only step that can be swapped; this site is built with the
${lens} lens, and the other lens is shown beside it. Under each step is what it added to this pod: each term, and how
many statements.</p>
${steps}

<h2 class="part" id="what-the-lens-changes">What the lens changes</h2>
<p>The same questions, asked of the pod built under each lens, side by side. A judgment that counts under one lens and not
the other can join records into one entry or leave them apart, so a view can change with the lens. Compare the two
counts of judgments row by row: a row one lens has and the other lacks is a kind of judgment only one counts, and the view
below them shows what that does to the entries.</p>
${compared}

<h2 class="part">The files it writes</h2>
<p>Last, a query for each view reads the pod and the derived state and writes one file, and one more writes a name for
everything. These are the pod's only files the build writes, and each says it is a view.</p>
<details class="group">
<summary>Each of the ${built.length} files</summary>
${built}</details>
<p>Every page of this site names a thing by the label the labels file gives it.
<a href="labels.html">${called.title}</a> lists them: ${called.rows.length} labels.</p>`,
    markup`<script>${new Html(foldScript())}</script>\n`,
  );
}

function labels(site: Site): Html {
  const called = site.question(CALLED);
  return layout(
    site,
    called.title,
    markup`<h1>${called.title}</h1>
<p>Every page of this site names a thing by the label the labels file gives it. The labels file is written with this question.</p>
${question(site, called)}`,
  );
}

function notShown(site: Site): Html {
  return layout(
    site,
    "Not shown",
    markup`<h1>Not shown</h1>
<p>Not every record a source sends ends up in a view. Nothing is deleted to hide it: the record stays in the pod, exactly as
it arrived, and the derivations leave it out of every entry. When the reason no longer holds, the next build shows it again.</p>
${question(site, site.question(HIDDEN))}`,
  );
}

function viewPage(site: Site, view: Term): Html {
  const path = view.value.slice(site.pod.address.length);
  const built = site.built.get(view.value);
  const wrote =
    built !== undefined &&
    block(
      site,
      built.answer,
      markup`<p class="answer">It wrote <a href="${COPY}${path}"><code>${path}</code></a>, ${built.statements} statements, after the
derivations of the <a href="pipeline.html#${site.options.lens}">${site.options.lens} lens</a> had run.</p>`,
    );
  const { spec } = site.options;
  const rules = spec === undefined ? [] : (site.rules.get(view.value) ?? []);
  const ruled =
    spec !== undefined &&
    rules.length > 0 &&
    markup`<p>The rules of the spec that name this view: ${rules.map(
      ({ path: feature, number, name }, index) =>
        markup`${index === 0 ? "" : "; "}<a href="${ruleHref(feature, number, spec)}">${name}</a>`,
    )}.</p>\n`;
  return layout(
    site,
    path,
    markup`<p class="kind">View</p>
<h1>${path}</h1>
<p class="iri"><code>${view.value}</code></p>
<p>A view is a file the build writes. An app reads it to show a list, and never needs to know about records, revisions or
judgments. Nobody edits a view: delete it and the build writes the same file again from the pod's records and judgments.
Below are the files that state it, the query that wrote it, and every entry it lists.</p>
${ruled}${site.about(view).map((answer) => question(site, answer))}
${wrote}
${question(site, site.question(VIEWS).of("view", view))}
${question(site, site.question(SHOWS).of("view", view))}`,
  );
}

const KIND_PROSE: Readonly<Record<string, string>> = {
  entry:
    "An entry is what an app shows: one allergy, one condition, one vaccination. The build makes it in a view by joining the records judged to be the same thing, and takes each of its values from one of them. Follow a member to see where it came from.",
  record:
    "A record is one thing a source told the pod about, such as one hospital's note of a penicillin allergy. Its file says only what type it is. Each time the source sends it, a revision arrives: it carries a version, which is the content, and names the document it was derived from. A document whose bytes the pod keeps links to them.",
  judgment:
    "A judgment is a decision about records or patient profiles: that two are the same, that they differ, that one is wrong, or whose a profile is. A machine or a person makes it. It is never edited; a later judgment supersedes or retracts it.",
  profile:
    "A patient profile is how one hospital names the person. Each record names a profile as its patient, and an About judgment says whose the profile is. Until one counts, the records naming it stay out of every view.",
};

function thingPage(site: Site, kind: string, thing: Term): Html {
  const name = site.name(thing);
  const prose = KIND_PROSE[kind];
  return layout(
    site,
    name,
    markup`<p class="kind">${kind.charAt(0).toUpperCase()}${kind.slice(1)}</p>
<h1>${name}</h1>
<p class="iri"><code>${thing.value}</code></p>
${prose !== undefined && markup`<p>${prose}</p>\n`}<p>Every section below is one question with only the rows about this ${kind}. The first lists the files of the pod
that say something about it or name it. A <em>Turtle</em> link beside a thing opens the file it arrived in; a thing only ever named, or written by the build, has none.</p>
${site.about(thing, kind).map((answer) => question(site, answer))}`,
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
    ["layout.html", home(site)],
    ["pipeline.html", pipeline(site)],
    ["labels.html", labels(site)],
    ["not-shown.html", notShown(site)],
  ]);
  for (const view of site.views) {
    const page = site.page(view);
    if (page !== undefined) found.set(page, viewPage(site, view));
  }
  for (const [kind, things] of site.things) {
    for (const thing of things) {
      const page = site.page(thing);
      if (page !== undefined && !found.has(page))
        found.set(page, thingPage(site, kind, thing));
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
