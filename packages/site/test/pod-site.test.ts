import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type Files,
  literal,
  MemoryFiles,
  OxigraphStore,
  questions,
  tableTerms,
  type Term,
  written,
} from "@cascade-runtime/runtime";
import {
  featurePod,
  FolderFiles,
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { withoutSqlComment } from "../src/answer.js";
import { PLAIN } from "../src/html.js";
import { termHref } from "../src/links.js";
import { QUERIES_PAGE, queryPages } from "../src/query-pages.js";
import { Site, type SiteOptions, viewRules } from "../src/site.js";
import { namedInQuery } from "../src/term-reference.js";
import { type Block, controlsBelowRows, type Page, readPage } from "./page.js";

const FEATURE = "runtime/matcher.feature";
const EXAMPLE =
  "the matcher joins the pair a person called different, and not the pair a person called the same";
const THROUGH = "entry";
const ENTRY_MEMBER = "https://ns.cascadeprotocol.org/cascade#entryMember";
const JUDGED_PATH = "queries/questions/judgment/Who judged what.rq";
const BLOB =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/blob/0123abc/";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));

/** Each page of a site, its local links read as paths from the site's root. */
function readPages(built: ReadonlyMap<string, Uint8Array>): Map<string, Page> {
  return new Map(
    [...built]
      .filter(([path]) => path.endsWith(".html"))
      .map(([path, bytes]) => [
        path,
        readPage(new TextDecoder().decode(bytes), path),
      ]),
  );
}

const CRATE = "ro-crate-metadata.json";

interface CrateSection {
  readonly "@id": string;
  readonly name: string;
  readonly itemListElement: readonly { readonly "@id": string }[];
}

/** The pipeline's sections as the vocabulary's crate gives them: the root's mentions that are a HowToSection, by position. */
async function crateSections(files: Files): Promise<CrateSection[]> {
  const { "@graph": graph } = JSON.parse(
    new TextDecoder().decode(await files.read(CRATE)),
  ) as {
    "@graph": (CrateSection & {
      "@type"?: string;
      position?: number;
      mentions?: { "@id": string }[];
    })[];
  };
  const mentioned = new Set(
    graph.find(({ "@id": id }) => id === "./")?.mentions?.map((m) => m["@id"]),
  );
  return graph
    .filter(
      (one) => one["@type"] === "HowToSection" && mentioned.has(one["@id"]),
    )
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
}

let vocabulary: LocalVocabulary;
let options: SiteOptions;
let site: Site;
let files: Map<string, Uint8Array>;
let pages: Map<string, Page>;
/** Each query's page from the site's root, read off the query pages as they are built, by the query's path. */
const queryPageOf = new Map<string, string>();

/**
 * The pod is built from the matcher's example in which two records a person called different are joined and two called the
 * same are not. It leaves a joined view entry (for the entry's page and the view's rows), a record no view shows (for the
 * page of what is not shown) and things that share a name (for the page that lists them). If a change to that example takes
 * one of these away, the tests that need it fail on a guard before they assert anything else.
 */
before(async () => {
  vocabulary = await localVocabulary(ROOT);
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, FEATURE, pod, {
    example: EXAMPLE,
    through: THROUGH,
  });
  options = {
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    build: vocabulary.build,
    pod,
    lens: vocabulary.config.lens,
    defaultLens: vocabulary.config.lens,
    newStore: () => new OxigraphStore(),
    name: "matching",
    at: "2026-03-03T08:00:00Z",
    ask: "npm run ask -- matching",
    blob: BLOB,
    terms: "../terms/",
    queries: "../queries/",
    spec: "../spec/",
    chrome: PLAIN,
  };
  site = await Site.build(options);
  files = await site.files();
  pages = readPages(files);
  const paths = [...(await questions(vocabulary.files)).values()].map(
    ({ path }) => path,
  );
  const built = await queryPages({
    vocabulary: vocabulary.files,
    chrome: PLAIN,
  });
  for (const [page, bytes] of built) {
    if (page === QUERIES_PAGE) continue;
    const source = readPage(new TextDecoder().decode(bytes), page).hrefs.at(-1);
    for (const path of paths)
      if (decodeURI(source ?? "").endsWith(`/${path}`))
        queryPageOf.set(path, page);
  }
});

const page = (path: string | undefined): Page => {
  const found = pages.get(path ?? "");
  assert.ok(found, `the site has no page ${path}`);
  return found;
};

const blockOf = (on: Page, title: string) => {
  const found = on.blocks.find((block) => block.title === title);
  assert.ok(found, `${on.h1} has no block ${title}`);
  return found;
};

/**
 * A pod's site shows what one pod holds, for a person learning the format: a home page, a page for each view, view entry
 * and record, and every named question of the vocabulary with its query and its answer. It is built from the pod alone,
 * so each page is what the runtime reads, not a drawing of it.
 */
describe("The pages of a pod · Site.build(), Site.files()", () => {
  describe("given a pod in which the matcher found two records to be one thing", () => {
    it("shows every named question of the vocabulary with its query's text less its comment, or in one line when it has no rows", async () => {
      const shown = new Map(
        [...pages.values()].flatMap(({ controls }) =>
          controls.map(({ path, sparql, asked }) => {
            const bound = [...asked.keys()].find((named) =>
              named.startsWith("?"),
            );
            const line = sparql
              .split("\n")
              .find((one) => one.startsWith(`  VALUES ${bound} {`));
            return [
              path,
              bound === undefined || line === undefined
                ? sparql
                : sparql.replace(`\n${line}`, ""),
            ] as const;
          }),
        ),
      );
      const lines = new Set(
        [...pages.values()].flatMap(({ nones }) =>
          nones.map(({ href }) => href),
        ),
      );
      assert.ok(
        shown.size > 0 && lines.size > 0,
        "rows and no rows both occur",
      );
      for (const { path, text } of (
        await questions(vocabulary.files)
      ).values()) {
        const given = shown.get(path);
        if (given !== undefined) {
          assert.equal(given, text.replace(/^(?:#[^\n]*\n)+\s*/, ""), path);
          continue;
        }
        const page = queryPageOf.get(path);
        assert.ok(page, `${path} has no page among the query pages`);
        assert.ok(
          lines.has(`../${page}`),
          `${path} is shown neither with rows nor in one line`,
        );
      }
    });
  });

  describe("with the pages that explained the pod", () => {
    it("builds no page at layout.html, pipeline.html, labels.html or not-shown.html, and no page links one", () => {
      const gone = [
        "layout.html",
        "pipeline.html",
        "labels.html",
        "not-shown.html",
      ];
      for (const path of gone) assert.ok(!files.has(path), path);
      const text = (path: string) =>
        new TextDecoder().decode(files.get(path) ?? new Uint8Array());
      for (const [path, { hrefs }] of pages)
        for (const href of hrefs)
          assert.ok(
            !gone.some((one) => href.split("#")[0]?.endsWith(one)),
            `${path} links ${href}`,
          );
      for (const one of gone)
        assert.ok(!text("explorer.js").includes(one), one);
    });
  });

  describe("with `layout.html`", () => {
    it("shows each folder of the pod that holds a record", () => {
      const folders = blockOf(
        page("layout.html"),
        "What each folder holds",
      ).rows.map((row) => row.get("folder")?.value);
      const filed = vocabulary.layout.recordPlacements.filter(({ folder }) =>
        site.pod.files.some((path) => path.startsWith(folder ?? "")),
      );
      assert.ok(filed.length > 0);
      for (const { folder } of filed)
        assert.ok(folders.includes(written(literal(`/${folder}`))), folder);
    });
  });

  describe("with a view's page", () => {
    it("lists the view entries its question returns, column for column", async () => {
      const [view] = site.views.filter((view) =>
        (
          site.pod.built.get(view.value.slice(site.pod.address.length)) ?? []
        ).some(([, predicate]) => predicate.value === ENTRY_MEMBER),
      );
      assert.ok(view, "no view lists an entry");
      const shows = blockOf(page(site.page(view)), "What it shows");
      const query = (await questions(vocabulary.files)).get(
        "entry/What it shows",
      );
      const { rows } = await site.pod.store.select(query?.text ?? "");
      const shown = site.question("entry/What it shows").of("view", view).shown;
      const expected = rows
        .filter((row) => row.get("view")?.value === view.value)
        .map((row) =>
          [...row]
            .filter(([column]) => shown.includes(column))
            .map(([column, term]) => `${column}=${written(term)}`)
            .sort(),
        );
      const found = shows.rows.map((row) =>
        [...row].map(([column, cell]) => `${column}=${cell.value}`).sort(),
      );
      assert.ok(found.length > 0);
      assert.deepEqual(found, expected);
    });
  });

  describe("with the explorer's page links", () => {
    it("lists the terms and the rules the site was given, and no page of the hub besides", () => {
      const { links } = JSON.parse(
        new TextDecoder().decode(files.get("explorer.json")),
      ).pod as { links: Record<string, string> };
      assert.deepEqual(links, { terms: "../terms/", spec: "../spec/" });
      assert.ok(
        !new TextDecoder()
          .decode(files.get("explorer.js"))
          .includes("Cascade Protocol reference"),
      );
    });
  });

  describe("with a view entry's page", () => {
    it("puts each section's Query control above its table", () => {
      const entry = [...site.pod.built.values()]
        .flat()
        .find(([, predicate]) => predicate.value === ENTRY_MEMBER)?.[0];
      assert.ok(entry);
      const html = new TextDecoder().decode(files.get(site.page(entry) ?? ""));
      assert.ok(html.includes('<details class="query-control">'));
      assert.deepEqual(controlsBelowRows(html), []);
    });

    it("links the page of each record the view entry is made of", () => {
      const joined = [...site.pod.built.values()]
        .flat()
        .filter(([, predicate]) => predicate.value === ENTRY_MEMBER);
      assert.ok(joined.length > 0);
      for (const [entry, , record] of joined)
        assert.ok(
          page(site.page(entry)).hrefs.includes(site.page(record) ?? ""),
          `${entry.value} ${record.value}`,
        );
    });
  });

  describe("with every table's Query control", () => {
    /** The tables of the home page, the page of what is not shown, each view's page and one page of each kind, then one more for each question none of those shows with rows. */
    let tables: { readonly path: string; readonly block: Block }[];

    before(() => {
      const chosen = [
        "layout.html",
        "not-shown.html",
        ...site.views.map((view) => site.page(view) ?? ""),
        ...[...site.things.values()].flatMap(([thing]) =>
          thing === undefined ? [] : [site.page(thing) ?? ""],
        ),
      ];
      const tablesOf = (path: string) =>
        page(path)
          .blocks.filter(
            ({ columns, said }) =>
              columns.length > 0 && !said.includes("--lens"),
          )
          .map((block) => ({ path, block }));
      tables = chosen.flatMap(tablesOf);
      const covered = new Set(tables.map(({ block }) => block.path));
      for (const [path] of pages)
        for (const table of tablesOf(path))
          if (!covered.has(table.block.path)) {
            tables.push(table);
            covered.add(table.block.path);
          }
      assert.ok(tables.length > 0);
    });

    it("gives the table's rows when the SPARQL it shows is run against the same pod", async () => {
      const cells = (pairs: readonly (readonly [string, string?])[]) =>
        pairs
          .flatMap(([column, value]) =>
            value === undefined ? [] : [`${column}=${value}`],
          )
          .join(" ");
      for (const { path, block } of tables) {
        const { rows } = await site.pod.store.select(block.sparql);
        const expected = rows
          .map((row) =>
            cells(
              block.columns.map((column) => {
                const value = row.get(column);
                return [column, value && written(value)] as const;
              }),
            ),
          )
          .sort();
        const found = block.rows
          .map((row) =>
            cells(
              block.columns.map(
                (column) => [column, row.get(column)?.value] as const,
              ),
            ),
          )
          .sort();
        assert.deepEqual(found, expected, `${path}: ${block.title}`);
      }
    });

    it("heads each column with words, not the query's variable", () => {
      for (const { path, block } of tables) {
        assert.equal(block.headings.length, block.columns.length);
        for (const heading of block.headings)
          assert.ok(
            !heading.startsWith("?") && !/[a-z][A-Z]/.test(heading),
            `${path}: ${block.title}: ${heading}`,
          );
      }
    });

    it("holds in its SQL tab the question's SQL, the records its `asked` table holds and its named parameters", async () => {
      const sqlOf = new Map(
        [...(await questions(vocabulary.files)).values()].map(
          ({ path, sql }) => [path, sql ?? ""] as const,
        ),
      );
      const record = site.things.get("record")?.[0];
      assert.ok(record);
      const revisions = blockOf(
        page(site.page(record)),
        "Its revisions, in the order they arrived",
      );
      assert.equal(
        revisions.sql,
        withoutSqlComment(sqlOf.get(revisions.path) ?? ""),
      );
      assert.deepEqual(revisions.asked.get("?record")?.values, [
        written(record),
      ]);
      assert.deepEqual(revisions.asked.get("asked")?.values, [written(record)]);

      const members = new Map<string, string[]>();
      for (const [entry, predicate, member] of [
        ...site.pod.built.values(),
      ].flat())
        if (predicate.value === ENTRY_MEMBER)
          members.set(written(entry), [
            ...(members.get(written(entry)) ?? []),
            written(member),
          ]);
      const [joined, records] =
        [...members].find(([, of]) => of.length > 1) ?? [];
      assert.ok(joined && records, "no entry joins two records");
      const entry = [...(site.things.get("entry") ?? [])].find(
        (thing) => written(thing) === joined,
      );
      assert.ok(entry);
      const came = blockOf(page(site.page(entry)), "Where it came from");
      assert.deepEqual(
        [...(came.asked.get("asked")?.values ?? [])].sort(),
        [...records].sort(),
      );

      const list = page("layout.html").blocks.find(({ asked }) =>
        asked.has(":page_size"),
      );
      assert.ok(list, "no question on the home page takes :page_size");
      assert.match(list.asked.get(":page_size")?.said ?? "", /every row/);
      assert.match(list.asked.get(":after")?.said ?? "", /every row/);
      assert.match(list.asked.get("asked")?.said ?? "", /the whole pod/);

      const judgment = site.things.get("judgment")?.[0];
      assert.ok(judgment);
      const counts = blockOf(page(site.page(judgment)), "Whether it counts");
      assert.match(counts.asked.get("asked")?.said ?? "", /runs whole/);
    });

    it("asks an entry's SQL of its members, also when a member is not a record, and a profile's of the records that name it", async () => {
      const { rows: notRecords } = await site.pod.store.select(
        `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
SELECT DISTINCT ?entry ?member WHERE {
  GRAPH ?view { ?entry cascade:entryMember ?member }
  FILTER NOT EXISTS { ?member a cascade:Record }
}`,
      );
      assert.ok(
        notRecords.length > 0,
        "no entry has a member that is no record",
      );
      for (const row of notRecords) {
        const entry = row.get("entry");
        const member = row.get("member");
        assert.ok(entry && member);
        for (const answer of site.about(entry, "entry"))
          assert.ok(
            answer.records.map(written).includes(written(member)),
            `${answer.query.path}: asked lacks ${written(member)}`,
          );
      }

      const profile = site.things.get("profile")?.[0];
      assert.ok(profile);
      const { rows: naming } = await site.pod.store.select(
        `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
PREFIX pav: <http://purl.org/pav/>
SELECT DISTINCT ?record WHERE { ?record pav:hasCurrentVersion/cascade:patient ${written(profile)} }`,
      );
      assert.ok(naming.length > 0, "no record names the profile");
      assert.deepEqual(
        site.recordsOf(profile, "profile").map(written).sort(),
        naming.map((row) => written(row.get("record") as Term)).sort(),
      );
    });
  });

  describe("with `npm run ask -- <name> --pod <folder> --query <file>`", () => {
    it("prints the rows of the SPARQL a table's Query control shows", async () => {
      const record = site.things.get("record")?.[0];
      assert.ok(record);
      const { sparql } = blockOf(
        page(site.page(record)),
        "Its revisions, in the order they arrived",
      );
      const folder = mkdtempSync(join(tmpdir(), "ask-"));
      try {
        const pod = new FolderFiles(join(folder, "pod"));
        for (const path of await options.pod.list(""))
          await pod.write(
            path,
            (await options.pod.read(path)) ?? new Uint8Array(),
          );
        writeFileSync(join(folder, "query.rq"), sparql);
        const run = spawnSync(
          process.execPath,
          [
            join(
              dirname(fileURLToPath(import.meta.url)),
              "..",
              "src",
              "node",
              "cli.js",
            ),
            "ask",
            "matching",
            "--pod",
            join(folder, "pod"),
            "--query",
            join(folder, "query.rq"),
          ],
          { encoding: "utf8", cwd: ROOT },
        );
        assert.equal(run.status, 0, run.stderr);
        const { rows } = await site.pod.store.select(sparql);
        assert.ok(rows.length > 0);
        assert.deepEqual(
          run.stdout
            .split("\n")
            .filter((line) => line !== "")
            .sort(),
          rows
            .map((row) =>
              [...row]
                .map(([column, term]) => `?${column}=${written(term)}`)
                .join("\t"),
            )
            .sort(),
        );
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
  });

  describe("with the page of anything the pod holds", () => {
    it("lists the files of the pod that state it, each linked to its copy in the site", () => {
      const things = [...site.things.values()].flat();
      assert.ok(things.length > 0);
      for (const thing of things) {
        const stated = blockOf(
          page(site.page(thing)),
          "Which file states each thing",
        );
        assert.ok(stated.rows.length > 0, thing.value);
        for (const row of stated.rows) {
          const [href] = row.get("file")?.hrefs ?? [];
          assert.ok(href?.startsWith("pod/") && files.has(href), thing.value);
        }
      }
    });
  });

  describe("with `pipeline.html`", () => {
    let pipeline: Page;
    const cellsOf = (blocks: Page["blocks"]) =>
      blocks.flatMap(({ rows }) => rows.flatMap((row) => [...row.values()]));

    before(() => {
      pipeline = page("pipeline.html");
    });

    it("is not built when a step it shows sits in no section of the crate", async () => {
      const [first] = await crateSections(vocabulary.files);
      assert.ok(first);
      const step = first.itemListElement[0]?.["@id"];
      assert.ok(step);
      const crate = JSON.parse(
        new TextDecoder().decode(await vocabulary.files.read(CRATE)),
      ) as { "@graph": { "@id": string; itemListElement?: unknown[] }[] };
      const held = crate["@graph"].find(({ "@id": id }) => id === first["@id"]);
      assert.ok(held?.itemListElement);
      held.itemListElement = held.itemListElement.filter(
        (one) => (one as { "@id": string })["@id"] !== step,
      );
      const bytes = new TextEncoder().encode(JSON.stringify(crate));
      const trimmed: Files = {
        iri: vocabulary.files.iri,
        read: async (path) =>
          path === CRATE ? bytes : vocabulary.files.read(path),
        write: (path, written) => vocabulary.files.write(path, written),
        list: (folder) => vocabulary.files.list(folder),
      };
      await assert.rejects(
        Site.build({ ...options, vocabulary: trimmed }).then((built) =>
          built.files(),
        ),
        new RegExp(`${step} sits in no section`),
      );
    });

    it("links no page from an answer under another lens", () => {
      const otherLens = pipeline.blocks.filter(({ said }) =>
        said.includes("--lens"),
      );
      assert.ok(otherLens.length > 0);
      assert.ok(
        !cellsOf(otherLens).some(({ hrefs }) =>
          hrefs.some(
            (href) => href.endsWith(".html") && !href.startsWith("../terms/"),
          ),
        ),
      );
    });
  });

  describe("with `not-shown.html`", () => {
    let hidden: ReturnType<typeof blockOf>;

    before(() => {
      hidden = blockOf(page("not-shown.html"), "Why it is in no view");
      assert.ok(hidden.rows.length > 0);
    });

    it("lists each record no view shows, with why", () => {
      for (const row of hidden.rows) assert.ok(row.get("why")?.value);
    });
  });

  describe("with a lens other than the default", () => {
    let run: Page["blocks"];
    let other: string;
    let fallback: string;

    before(async () => {
      fallback = vocabulary.config.lens;
      const found = [...site.pipeline.keys()].find((lens) => lens !== fallback);
      assert.ok(found);
      other = found;
      const built = await (
        await Site.build({ ...options, lens: other, defaultLens: fallback })
      ).files();
      run = readPage(
        new TextDecoder().decode(built.get("layout.html")),
      ).blocks.filter(({ said }) => said.includes("Run it yourself"));
      assert.ok(run.length > 0);
    });

    it("names that lens in every command a page prints", () => {
      for (const { title, said } of run)
        assert.ok(said.includes(`--lens ${other}`), title);
    });
  });
});

/**
 * From an answer a reader can reach the query that gave it, each rule that governs it and each vocabulary term it
 * names; this holds every link of a pod's site to an address that exists.
 */
describe("Where a pod's pages link · Site.files(), Site.page(), viewRules()", () => {
  describe("`Site.files()`", () => {
    it("links each query's file on GitHub at the commit built", () => {
      const blocks = [...pages].flatMap(([path, { blocks }]) =>
        blocks.map((block) => [path, block] as const),
      );
      assert.ok(blocks.length > 0);
      for (const [path, { title, path: query, hrefs }] of blocks)
        assert.ok(
          hrefs.some(
            (href) =>
              !/\s/.test(href) && decodeURIComponent(href) === BLOB + query,
          ),
          `${path}: ${title}`,
        );
    });

    it("links, from a named question, a vocabulary term its query names", () => {
      const used = page("views/allergies.html").blocks.flatMap(({ hrefs }) =>
        hrefs.filter((href) => href.startsWith("../terms/")),
      );
      assert.ok(
        used.length > 0,
        "no question block links a term its query names",
      );
      const block = site.question("pod/Which view lists each kind");
      const [first] = [...namedInQuery(block.query.text)].filter((one) =>
        site.labels.has(one),
      );
      assert.ok(first);
      assert.ok(
        page("layout.html").blocks.some(
          ({ path, hrefs }) =>
            path === block.query.path &&
            hrefs.includes(
              termHref(first, "../terms/", site.properties.has(first)),
            ),
        ),
      );
    });

    it("links, from a view's page, a rule that names the view", () => {
      // Rule A15 of `runtime/arrivals.feature` names `clinical/allergies.ttl` today; if the feature renumbers, change this.
      assert.ok(
        page("views/allergies.html").hrefs.includes(
          "../spec/arrivals.html#a15",
        ),
      );
    });
  });

  describe("with things that share a name", () => {
    it("lists them on a page at the plain address, each linked, saying how many there are", () => {
      const things = [...site.views, ...[...site.things.values()].flat()];
      const addressed = things.map((thing) => site.page(thing) ?? "");
      const shared = addressed.filter((path) => path.includes("--"));
      assert.ok(shared.length > 1);
      for (const path of shared) {
        const plain = path.replace(/--[0-9a-f]+\.html$/, ".html");
        assert.ok(!addressed.includes(plain), plain);
        const listing = pages.get(plain);
        assert.ok(listing, `no page ${plain} lists the things named alike`);
        assert.ok(
          listing.hrefs.includes(path),
          `${plain} does not list ${path}`,
        );
        assert.match(listing.said, /\d+ things are called this/);
      }
    });
  });

  describe("`viewRules()`", () => {
    let ruled: (end: string) => string[];

    before(async () => {
      const placed = vocabulary.layout.views.flatMap(({ file, writtenBy }) =>
        file === undefined || writtenBy === undefined
          ? []
          : [{ iri: file, names: [file, writtenBy] }],
      );
      const named = await viewRules(vocabulary.files, placed);
      ruled = (end) =>
        (
          named.get(
            placed.find(({ iri: one }) => one.endsWith(end))?.iri ?? "",
          ) ?? []
        ).map(({ path, number }) => `${path}#${number}`);
    });

    it("finds the rules whose text names a view's file or the query that writes it", () => {
      // Rule C9 names `clinical/conditions.ttl` today; if the feature renumbers, change this.
      assert.ok(ruled("conditions.ttl").some((rule) => rule.endsWith("#C9")));
    });
  });
});

describe("Text, times and codes as a page shows them · markup, shown(), code(), codePage()", () => {
  describe("`Site.codeSystems`", () => {
    it("holds the code systems the vocabulary's tables register", async () => {
      const { codeSystems } = await tableTerms(
        vocabulary.files,
        options.newStore,
      );
      assert.ok(codeSystems.length > 0);
      assert.deepEqual(site.codeSystems, codeSystems);
    });
  });
});

const ALEX = "conformance/alex-rivera/alex-rivera.feature";
const STORAGE = "http://www.w3.org/ns/pim/space#storage";
const KINDS_WITH_PAGES = ["entries/", "records/", "judgments/", "profiles/"];

/** A site built over the pod, under the vocabulary's lens, and its pages. */
async function siteOf(
  pod: MemoryFiles,
  name: string,
  kit?: string,
): Promise<{ site: Site; pages: Map<string, Page> }> {
  const built = await Site.build({
    ...options,
    pod,
    name,
    ask: `npm run ask -- ${name}`,
    ...(kit === undefined ? {} : { kit }),
  });
  return { site: built, pages: readPages(await built.files()) };
}

/**
 * A pod of one of the vocabulary's fixtures: its Turtle files but its manifest, an owner's profile naming the pod, and
 * an empty preferences file.
 */
async function fixturePod(name: string): Promise<MemoryFiles> {
  const pod = new MemoryFiles("https://pod.example/");
  const folder = `tests/fixtures/${name}`;
  await pod.write(
    vocabulary.layout.card,
    new TextEncoder().encode(`<#me> <${STORAGE}> <https://pod.example/> .\n`),
  );
  await pod.write(vocabulary.layout.preferences, new Uint8Array());
  for (const path of await vocabulary.files.list(folder))
    if (path.endsWith(".ttl") && !path.endsWith("/manifest.ttl")) {
      const bytes = await vocabulary.files.read(path);
      assert.ok(bytes, path);
      await pod.write(`fixture/${path.slice(folder.length + 1)}`, bytes);
    }
  return pod;
}

/** The page of the thing of the kind the site names so. */
function pageNamed(
  built: { site: Site; pages: Map<string, Page> },
  kind: string,
  name: string,
): Page {
  const thing = built.site.things
    .get(kind)
    ?.find((one) => built.site.name(one) === name);
  assert.ok(thing, `no ${kind} is named ${name}`);
  const found = built.pages.get(built.site.page(thing) ?? "");
  assert.ok(found, `${name} has no page`);
  return found;
}

/** The sentences of a feature file, each of five words or more, its keywords and its tables left out. */
function sentencesOf(feature: string): string[] {
  return feature
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(
          /^(?:Feature|Background|Rule|Example|Scenario|Given|When|Then|And|But)\b:?\s*/,
          "",
        ),
    )
    .filter((line) => line !== "" && !line.startsWith("|"))
    .flatMap((line) => line.split(/(?<=[.:;])\s+/))
    .map((sentence) => sentence.replace(/\s+/g, " ").trim())
    .filter((sentence) => sentence.split(" ").length >= 5);
}

/**
 * The page of an entry, a record, a judgment or a patient profile says what it is and who said it before any table: a
 * sentence written from the page's own rows, then its tables folded under what it says, who said it, its versions and
 * what was said about it. It is written from the pod alone, so a kit's story never appears on it. Alex Rivera's pod has
 * a hospital's records, joined, and her own entry; a pod of one of the vocabulary's fixtures has a parent's entry, a
 * model's claim that people agreed to or declined, and a withdrawn claim.
 */
describe("What a page of the pod says first · Site.files()", () => {
  let alex: { site: Site; pages: Map<string, Page> };
  const fixtures = new Map<string, { site: Site; pages: Map<string, Page> }>();
  const fixture = (name: string) => {
    const found = fixtures.get(name);
    assert.ok(found, name);
    return found;
  };

  before(async () => {
    const pod = new MemoryFiles("https://pod.example/");
    await featurePod(vocabulary, ALEX, pod, {});
    alex = await siteOf(pod, "alex-rivera", "alex-rivera");
    for (const name of [
      "two-parents-each-enter-a-medicine",
      "a-models-claim-a-parent-agreed-to",
      "a-withdrawn-statement-reads-back-with-who-withdrew-it",
      "a-withdrawn-claim-of-every-kind-reads-back-with-its-withdrawer",
      "a-replacement-that-was-taken-back",
      "a-profiles-hospital-is-its-organizations-current-name",
      "a-model-proposed-judgment-reads-as-a-persons",
    ])
      fixtures.set(name, await siteOf(await fixturePod(name), name));
  });

  describe("given Alex Rivera's pod", () => {
    it("opens an entry's page with a sentence naming, from its rows, who said each of its records and who wrote it down", () => {
      const entries = alex.site.things.get("entry") ?? [];
      assert.ok(entries.length > 0);
      for (const entry of entries) {
        const opens = (
          alex.pages.get(alex.site.page(entry) ?? "")?.opens ?? ""
        ).toLowerCase();
        assert.ok(opens !== "", `${alex.site.name(entry)} opens with nothing`);
        for (const row of alex.site
          .question("entry/Where it came from")
          .of("entry", entry).rows) {
          const who = row.get("asserterName") ?? row.get("hospital");
          if (who !== undefined)
            assert.ok(
              opens.includes(who.value.toLowerCase()),
              `${alex.site.name(entry)}: ${opens} names no ${who.value}`,
            );
          const recorder = row.get("recorderName");
          if (recorder !== undefined)
            assert.ok(
              opens.includes(`${recorder.value.toLowerCase()} wrote`),
              `${alex.site.name(entry)}: ${opens} names no ${recorder.value} as writing it down`,
            );
        }
      }
      assert.match(
        pageNamed(alex, "entry", "Allergy entry · Peanuts").opens,
        /^The patient said it on 1 September 2026, and the patient wrote it down\./,
      );
    });

    it("shows no sentence of the kit's feature on the page of any entry, record, judgment or profile", async () => {
      const sentences = sentencesOf(
        new TextDecoder().decode(await vocabulary.files.read(ALEX)),
      );
      assert.ok(sentences.length > 20);
      const shown = [...alex.pages].filter(([path]) =>
        KINDS_WITH_PAGES.some((folder) => path.startsWith(folder)),
      );
      assert.ok(shown.length > 0);
      for (const [path, { said }] of shown)
        for (const sentence of sentences)
          assert.ok(!said.includes(sentence), `${path} says ${sentence}`);
    });

    it("folds an entry's tables under what it says, who said it, its versions and what was said about it, then where it is in the pod", () => {
      const { groups } = pageNamed(alex, "entry", "Allergy entry · Penicillin");
      assert.deepEqual(
        groups.map(({ said }) => said.replace(/ \d+ tables?$/, "")),
        [
          "What it says",
          "Who said it",
          "Versions",
          "What was said about it",
          "Where it is in the pod",
        ],
      );
      assert.deepEqual(
        groups.map(({ open }) => open),
        [true, true, true, true, false],
      );
    });
    it("says which version of a record is the current one and when it arrived, never calling a newer version that is not current the latest", () => {
      assert.match(
        pageNamed(alex, "entry", "Condition entry · Low back pain · 2026-06-01")
          .opens,
        /It has 2 versions; the current one arrived on 20 August 2027\./,
      );
    });
  });

  describe("given a pod of one of the vocabulary's fixtures", () => {
    it("names, on the page of a record or an entry, each withdrawal of it by whoever withdrew it, whoever made the record", () => {
      const pod = fixture(
        "a-withdrawn-claim-of-every-kind-reads-back-with-its-withdrawer",
      );
      const opens = (kind: string, name: string) =>
        pageNamed(pod, kind, name).opens;
      assert.equal(
        opens(
          "record",
          "Procedure · Colonoscopy · Kestrel Harbor Hospital · received 2026-02-01",
        ),
        "Kestrel Harbor Hospital said it, in a document that arrived on 1 February 2026. The patient withdrew it on 1 March 2026. Someone the pod does not name withdrew it on 3 March 2026.",
      );
      assert.equal(
        opens("entry", "Condition entry · Asthma"),
        "Bay Area Health Exchange and Fernhill Clinic said it, in a document that arrived on 1 January 2026. The patient withdrew it on 1 March 2026. The patient withdrew it on 2 March 2026.",
      );
      assert.equal(
        opens("entry", "Procedure entry · Biopsy"),
        "Kestrel Harbor Hospital said it, in a document that arrived on 1 February 2026. The patient withdrew it.",
      );
      assert.equal(
        opens("entry", "Procedure entry · Appendectomy"),
        "Kestrel Harbor Hospital said it, in a document that arrived on 1 February 2026. Someone the pod does not name withdrew it on 1 March 2026.",
      );
      assert.match(
        opens(
          "record",
          "Allergy · Peanut · Fernhill Clinic · received 2026-01-01",
        ),
        /The patient withdrew it on 1 March 2026\. Avery Lind withdrew it on 4 March 2026\.$/,
      );
      assert.match(
        opens("entry", "Lab result entry · Glucose"),
        /The patient withdrew one on 1 March 2026\.$/,
      );
    });

    it("names one withdrawal on the page of each record it invalidates, when one activity invalidates two", async () => {
      const pod = await fixturePod(
        "a-withdrawn-claim-of-every-kind-reads-back-with-its-withdrawer",
      );
      await pod.write(
        "fixture/one-withdrawal-of-two.ttl",
        new TextEncoder().encode(
          [
            "@prefix : <urn:x:> .",
            "@prefix prov: <http://www.w3.org/ns/prov#> .",
            "@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .",
            ':both a prov:Activity ; prov:invalidated :peanut, :biopsy ; prov:wasAssociatedWith :subject ; prov:startedAtTime "2026-03-10T09:00:00Z"^^xsd:dateTime .',
            "",
          ].join("\n"),
        ),
      );
      const built = await siteOf(pod, "one-withdrawal-of-two");
      const pages: [string, string][] = [
        ["record", "Allergy · Peanut · Fernhill Clinic · received 2026-01-01"],
        ["entry", "Procedure entry · Biopsy"],
      ];
      for (const [kind, name] of pages)
        assert.match(
          pageNamed(built, kind, name).opens,
          /The patient withdrew it on 10 March 2026\./,
          name,
        );
    });

    it("says nothing of what a record is made of when the pod holds no row about it", () => {
      const { pages } = fixture("a-model-proposed-judgment-reads-as-a-persons");
      const records = [...pages].filter(([path]) =>
        path.startsWith("records/"),
      );
      assert.ok(records.length > 0);
      for (const [path, { opens }] of records)
        assert.doesNotMatch(opens, /made of/, path);
    });

    it("says who withdrew a judgment, and who replaced it, on the page of a judgment", () => {
      const { site, pages } = fixture("a-replacement-that-was-taken-back");
      const opens = (site.things.get("judgment") ?? [])
        .filter((one) =>
          site
            .name(one)
            .startsWith("Different · the patient · 2026-03-01 · Latex"),
        )
        .map((one) => pages.get(site.page(one) ?? "")?.opens)
        .sort();
      const same =
        "Someone the pod does not name judged Allergy · Latex · unknown source and Allergy · Peanut · unknown source different on 1 March 2026.";
      assert.deepEqual(opens, [
        `${same} Someone the pod does not name replaced it on 1 April 2026. It does not count under the everyday lens.`,
        `${same} Someone the pod does not name withdrew it on 1 April 2026. It does not count under the everyday lens.`,
      ]);
    });

    it("says how many records name a patient profile as theirs, from which hospital, and who said whose it is", () => {
      const { site, pages } = fixture(
        "a-profiles-hospital-is-its-organizations-current-name",
      );
      const opens = (site.things.get("profile") ?? [])
        .map((one) => pages.get(site.page(one) ?? "")?.opens)
        .sort();
      assert.deepEqual(opens, [
        "One record names it as their patient, from Fernhill Family Clinic. Someone the pod does not name said who it is about on 1 February 2026. It is counted as the patient's.",
        "One record names it as their patient. No About judgment that counts says whose it is.",
      ]);
    });

    it("names a parent who entered a medicine as the one who said it and the one who wrote it down", () => {
      assert.match(
        pageNamed(
          fixture("two-parents-each-enter-a-medicine"),
          "entry",
          "Medication entry · Ibuprofen",
        ).opens,
        /^Sally said it on 2 January 2026, and Sally wrote it down\./,
      );
    });

    it("names a model with its version, and each person who agreed to its claim or declined it", () => {
      const pod = fixture("a-models-claim-a-parent-agreed-to");
      const apnea = pageNamed(pod, "entry", "Condition entry · Sleep apnea");
      assert.match(
        apnea.opens,
        /^Example assistant model \(version 2026-11\) said it on 4 January 2026, and Example assistant model wrote it down\./,
      );
      assert.match(apnea.opens, /Sally agreed with it on 5 January 2026\./);
      assert.match(
        apnea.opens,
        /The patient agreed with it on 5 January 2026\./,
      );
      assert.match(
        pageNamed(pod, "entry", "Condition entry · Anemia").opens,
        /Sally declined it on 5 January 2026\./,
      );
    });

    it("lists a note and a question about a record under what was said about its page and its entry's, each page's table the rows its Query control would give", () => {
      const pod = fixture(
        "a-withdrawn-statement-reads-back-with-who-withdrew-it",
      );
      const asked = (kind: string, name: string) => {
        const block = pageNamed(pod, kind, name).blocks.find(
          ({ path }) => path === JUDGED_PATH,
        );
        assert.ok(block, `${name} shows no Who judged what`);
        return block;
      };
      const cough = pod.site.things
        .get("record")
        ?.find(({ value }) => value === "urn:x:cough");
      assert.ok(cough);
      for (const [kind, name] of [
        ["entry", "Condition entry · Cough"],
        ["record", pod.site.name(cough)],
      ] as const) {
        const block = asked(kind, name);
        assert.ok(
          block.rows.some(
            (row) => row.get("judgment")?.value === "<urn:x:question>",
          ),
          `${name} lists no question`,
        );
        assert.match(block.sparql, /VALUES \?about \{/);
        assert.ok(block.asked.has("?about"), name);
      }
    });

    it("names who withdrew a claim and when", () => {
      assert.match(
        pageNamed(
          fixture("a-withdrawn-statement-reads-back-with-who-withdrew-it"),
          "entry",
          "Condition entry · Cough",
        ).opens,
        /Sally withdrew it on 6 January 2026\./,
      );
    });
  });
});
