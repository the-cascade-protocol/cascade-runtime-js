import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  iri,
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
import { Site, type SiteOptions } from "../src/site.js";
import { namedInQuery } from "../src/term-reference.js";
import { type Block, controlsBelowRows, type Page, readPage } from "./page.js";

const FEATURE = "runtime/matcher.feature";
const EXAMPLE =
  "the matcher joins the pair a person called different, and not the pair a person called the same";
const THROUGH = "entry";
const ENTRY_MEMBER = "https://ns.cascadeprotocol.org/cascade#entryMember";
const INDEX = ["records.html", "judgments.html", "entries.html"];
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
// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("pod-site.test.ts", { skip: "legacy: replaced by #1124" }, () => {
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
      const source = readPage(new TextDecoder().decode(bytes), page).hrefs.at(
        -1,
      );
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
   * A pod's site shows what one pod holds, for a person learning the format: a page for each view, view entry
   * and record, and every named question about a thing with its query and its answer. It is built from the pod alone,
   * so each page is what the runtime reads, not a drawing of it.
   */
  describe("The pages of a pod · Site.build(), Site.files()", () => {
    describe("given a pod in which the matcher found two records to be one thing", () => {
      it("shows every named question under a thing's kind with its query's text less its comment, or a page of its own among the query pages when no page of a thing has a row of it", async () => {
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
        const kinds = ["record/", "entry/", "judgment/", "profile/"];
        for (const [name, { path, text }] of await questions(
          vocabulary.files,
        )) {
          if (!kinds.some((kind) => name.startsWith(kind))) continue;
          const given = shown.get(path);
          if (given !== undefined) {
            assert.equal(given, text.replace(/^(?:#[^\n]*\n)+\s*/, ""), path);
            continue;
          }
          const page = queryPageOf.get(path);
          assert.ok(page, `${path} has no page among the query pages`);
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
        const shown = site
          .question("entry/What it shows")
          .of("view", view).shown;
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
        const html = new TextDecoder().decode(
          files.get(site.page(entry) ?? ""),
        );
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
      /** The tables of each view's page, one page of each kind and every index page, then one more for each question none of those shows with rows. */
      let tables: { readonly path: string; readonly block: Block }[];

      before(() => {
        const chosen = [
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
        tables = [...chosen, ...INDEX].flatMap(tablesOf);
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
        /** What a cell holds: a list's values each, and one that is an address as the address it names. */
        const address = /^(?:https?:\/\/|urn:)\S+$/;
        const held = (value: Term | undefined): string[] =>
          value === undefined
            ? []
            : value.termType !== "Literal" ||
                !(value.value.includes("\u001f") || address.test(value.value))
              ? [written(value)]
              : value.value
                  .split("\u001f")
                  .filter((one) => one !== "")
                  .map((one) =>
                    address.test(one)
                      ? written(iri(one))
                      : written(literal(one)),
                  );
        const cells = (pairs: readonly (readonly [string, string[]])[]) =>
          pairs
            .flatMap(([column, values]) =>
              values.length === 0
                ? []
                : [`${column}=${[...new Set(values)].sort().join(" ")}`],
            )
            .join(" ; ");
        for (const { path, block } of tables) {
          const { rows } = await site.pod.store.select(block.sparql);
          const placed = new Map<string, Map<string, string[]>>();
          rows.forEach((row, at) => {
            const own =
              block.group === undefined ? undefined : row.get(block.group);
            const key = own === undefined ? `#${at}` : written(own);
            const made = placed.get(key) ?? new Map<string, string[]>();
            for (const column of block.columns)
              made.set(column, [
                ...(made.get(column) ?? []),
                ...held(row.get(column)),
              ]);
            placed.set(key, made);
          });
          const expected = [...placed.values()]
            .map((made) =>
              cells(
                block.columns.map((column) => [column, made.get(column) ?? []]),
              ),
            )
            .sort();
          const found = block.rows
            .map((row) =>
              cells(
                block.columns.map(
                  (column) =>
                    [column, [...(row.get(column)?.values ?? [])]] as const,
                ),
              ),
            )
            .sort();
          assert.deepEqual(found, expected, `${path}: ${block.title}`);
        }
      });

      it("checks the tables of the Records, Judgments and Entries pages too", () => {
        const checked = INDEX.map(
          (path) => tables.filter((one) => one.path === path).length,
        );
        assert.ok(
          checked.every((count) => count > 0),
          String(checked),
        );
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

      it("shows a term once, by its label, linked", () => {
        let labelled = 0;
        for (const [path, bytes] of files) {
          if (!path.endsWith(".html")) continue;
          const html = new TextDecoder().decode(bytes);
          assert.ok(
            !/<td[^>]*>(?:(?!<\/td>)[^])*class="also"/.test(html),
            `${path}: a cell links a term's page, Turtle or term besides its label`,
          );
          for (const [, cell] of html.matchAll(
            /<data value="[^"]*">((?:(?!<\/data>)[^])*)<\/data>/g,
          )) {
            const links = [...(cell ?? "").matchAll(/<a /g)].length;
            assert.ok(links <= 1, `${path}: ${cell}`);
            assert.ok(
              !/[^<>\s]\s*<code>/.test(cell ?? ""),
              `${path}: a label and its CURIE: ${cell}`,
            );
            if (/^<a href="[^"]*">[^<]+<\/a>$/.test(cell ?? "")) labelled += 1;
          }
        }
        assert.ok(labelled > 0, "a linked label is shown");
      });

      it("hides a column no row fills", () => {
        let checked = 0;
        for (const [path, bytes] of files) {
          if (!path.endsWith(".html")) continue;
          const html = new TextDecoder().decode(bytes);
          for (const [, table] of html.matchAll(
            /<div class="answer">\s*<table[^>]*>([^]*?)<\/table>/g,
          )) {
            const rows = [...(table ?? "").matchAll(/<tr>([^]*?)<\/tr>/g)].map(
              ([, row]) =>
                [...(row ?? "").matchAll(/<td[^>]*>([^]*?)<\/td>/g)].map(
                  ([, cell]) => cell ?? "",
                ),
            );
            const width = (table ?? "").match(/<th /g)?.length ?? 0;
            for (let column = 0; column < width; column += 1) {
              checked += 1;
              assert.ok(
                rows.some((row) => row[column] !== ""),
                `${path}: column ${column} is empty on every row`,
              );
            }
          }
        }
        assert.ok(checked > 0);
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
        assert.deepEqual(revisions.asked.get("asked")?.values, [
          written(record),
        ]);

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

    describe("with a lens other than the default", () => {
      let run: Page["blocks"];
      let other: string;
      let fallback: string;

      before(async () => {
        fallback = vocabulary.config.lens;
        const found = [...site.pipeline.keys()].find(
          (lens) => lens !== fallback,
        );
        assert.ok(found);
        other = found;
        const built = await (
          await Site.build({ ...options, lens: other, defaultLens: fallback })
        ).files();
        run = readPage(
          new TextDecoder().decode(built.get("views/allergies.html")),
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
  describe("Where a pod's pages link · Site.files(), Site.page()", () => {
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
          page("views/allergies.html").blocks.some(
            ({ path, hrefs }) =>
              path === block.query.path &&
              hrefs.includes(
                termHref(first, "../terms/", site.properties.has(first)),
              ),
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
   * The page of an entry, a record, a judgment or a patient profile is its name under its kind, the IRI, and then one section
   * for each question of its kind with only the rows about it: no sentence, and a question with no row is left out.
   * Alex Rivera's pod has a hospital's records, joined, and her own entry; a pod of one of the vocabulary's fixtures has a
   * parent's entry, a model's claim that people agreed to or declined, and a withdrawn claim.
   */
  describe("What a page of the pod says first · Site.files()", () => {
    let alex: { site: Site; pages: Map<string, Page> };
    const fixtures = new Map<
      string,
      { site: Site; pages: Map<string, Page> }
    >();
    const fixture = (name: string) => {
      const found = fixtures.get(name);
      assert.ok(found, name);
      return found;
    };
    const WITHDRAWN =
      "a-withdrawn-claim-of-every-kind-reads-back-with-its-withdrawer";
    const WHO = "Who judged what";
    /** The row's cell as its term in N-Triples, or "" where the row leaves it empty. */
    const cellOf = (
      row: ReadonlyMap<string, { readonly value: string }>,
      column: string,
    ): string => row.get(column)?.value ?? "";

    before(async () => {
      const pod = new MemoryFiles("https://pod.example/");
      await featurePod(vocabulary, ALEX, pod, {});
      alex = await siteOf(pod, "alex-rivera", "alex-rivera");
      for (const name of [
        "two-parents-each-enter-a-medicine",
        "a-models-claim-a-parent-agreed-to",
        "a-withdrawn-statement-reads-back-with-who-withdrew-it",
        WITHDRAWN,
        "a-replacement-that-was-taken-back",
        "a-profiles-hospital-is-its-organizations-current-name",
      ])
        fixtures.set(name, await siteOf(await fixturePod(name), name));
    });

    describe("given Alex Rivera's pod", () => {
      it("opens an entry, record, judgment or profile page with its kind and name, and no sentence", () => {
        let seen = 0;
        for (const kind of ["entry", "record", "judgment", "profile"])
          for (const thing of alex.site.things.get(kind) ?? []) {
            const name = alex.site.name(thing);
            const page = alex.pages.get(alex.site.page(thing) ?? "");
            assert.ok(page, `${name} has no page`);
            assert.equal(page.h1, name);
            assert.equal(page.opens, "", `${name} opens with a sentence`);
            assert.equal(
              page.groups.length,
              0,
              `${name} folds its tables in groups`,
            );
            if (kind !== "judgment")
              assert.ok(
                ["Entry", "Record", "Profile"].some((word) =>
                  page.said.includes(`${word} ${name}`),
                ),
                `${name} names no kind above it`,
              );
            seen++;
          }
        assert.ok(seen > 10, "the pod has pages of each kind");
      });

      it("shows who said each record of an entry and who wrote it down in the rows of Where it came from", () => {
        const entries = alex.site.things.get("entry") ?? [];
        assert.ok(entries.length > 0);
        let named = 0;
        for (const entry of entries) {
          const page = alex.pages.get(alex.site.page(entry) ?? "");
          assert.ok(page);
          for (const row of alex.site
            .question("entry/Where it came from")
            .of("entry", entry).rows) {
            const said = blockOf(page, "Where it came from").said;
            for (const column of [
              "saidByLabel",
              "hospital",
              "writtenDownByLabel",
            ]) {
              const who = row.get(column);
              if (who === undefined) continue;
              assert.ok(
                said.includes(who.value),
                `${alex.site.name(entry)}: Where it came from names no ${who.value}`,
              );
              named++;
            }
          }
        }
        assert.ok(named > 0);
        assert.match(
          blockOf(
            pageNamed(alex, "entry", "Allergy entry · Peanuts"),
            "Where it came from",
          ).said,
          /the patient/,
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

      it("lists an entry's sections in the order of what it shows, where it came from, its revisions and what was said about it, with no group and the rest folded shut", () => {
        const page = pageNamed(alex, "entry", "Allergy entry · Penicillin");
        const titles = [
          "What it shows",
          "Where it came from",
          "Its revisions, in the order they arrived",
          "Which judgments name it",
          WHO,
        ];
        const at = titles.map((title) => page.said.indexOf(title));
        assert.ok(
          at.every((place) => place >= 0),
          `${at}`,
        );
        assert.deepEqual(
          at,
          [...at].sort((a, b) => a - b),
        );
        assert.equal(page.groups.length, 0);
        assert.ok(page.folds.length > 0);
        assert.ok(page.folds.every(({ open }) => !open));
      });

      it("leaves out a question with no row on the page of an entry, record, judgment or profile: no None line, no fold of 0 rows, no section twice", () => {
        let left = 0;
        for (const kind of ["entry", "record", "judgment", "profile"])
          for (const thing of alex.site.things.get(kind) ?? []) {
            const page = alex.pages.get(alex.site.page(thing) ?? "");
            assert.ok(page);
            assert.deepEqual(page.nones, [], `${page.h1} has a None line`);
            assert.ok(
              page.folds.every(({ said }) => !/\b0 rows\b/.test(said)),
              `${page.h1} has a fold of 0 rows`,
            );
            assert.doesNotMatch(page.said, /None in this pod/, page.h1);
            for (const block of page.blocks)
              assert.ok(block.rows.length > 0, `${page.h1}: ${block.title}`);
            const titles = page.blocks.map(({ title }) => title);
            assert.deepEqual(titles, [...new Set(titles)], page.h1);
            for (const answer of alex.site.about(thing, kind))
              if (answer.rows.length === 0) {
                assert.ok(
                  !page.blocks.some(({ path }) => path === answer.query.path),
                  `${page.h1} shows ${answer.title}, which has no row`,
                );
                left++;
              }
          }
        assert.ok(left > 0, "a page has a question with no row");
      });

      it("names the class of an entry, record, judgment or profile after its IRI, with its Definition and its Turtle on GitHub, above the first table", () => {
        const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
        const classes: Record<string, [string, string][]> = {
          entry: [[`${CASCADE}View`, "cascade:View"]],
          record: [[`${CASCADE}Record`, "cascade:Record"]],
          judgment: [[`${CASCADE}Judgment`, "cascade:Judgment"]],
          profile: [[`${CASCADE}PatientProfile`, "cascade:PatientProfile"]],
        };
        for (const [kind, named] of Object.entries(classes)) {
          const [thing] = alex.site.things.get(kind) ?? [];
          assert.ok(thing, `the pod has a ${kind}`);
          const on = alex.pages.get(alex.site.page(thing) ?? "");
          assert.ok(on);
          const head = on.said.slice(
            0,
            on.said.indexOf(on.blocks[0]?.title ?? ""),
          );
          assert.ok(
            head.includes(thing.value),
            `${on.h1}: no IRI before a table`,
          );
          for (const [address, curie] of named) {
            assert.ok(
              head.indexOf(curie) > head.indexOf(thing.value),
              `${on.h1} names no ${curie} after its IRI`,
            );
            assert.ok(
              on.hrefs.includes(termHref(address, "../terms/")),
              `${on.h1} links no Definition of ${curie}`,
            );
            const turtle = alex.site.definitions.get(address);
            assert.ok(turtle !== undefined, `the vocabulary defines ${curie}`);
            assert.ok(
              on.hrefs.includes(`${BLOB}${turtle}`),
              `${on.h1} links no Turtle of ${curie}`,
            );
          }
          assert.equal(on.opens, "", `${on.h1} opens with a sentence`);
        }
      });

      it("names oa:Annotation alone on a note's page and cascade:Judgment alone on a verdict's", () => {
        const built = [alex, ...fixtures.values()];
        let notes = 0;
        let verdicts = 0;
        for (const { site, pages } of built)
          for (const thing of site.things.get("judgment") ?? []) {
            const page = pages.get(site.page(thing) ?? "");
            assert.ok(page);
            const head = page.said.slice(
              0,
              page.said.indexOf(page.blocks[0]?.title ?? ""),
            );
            const verdict = head.includes(`Judgment ${page.h1}`);
            assert.equal(head.includes("cascade:Judgment"), verdict, page.h1);
            assert.equal(head.includes("oa:Annotation"), !verdict, page.h1);
            if (verdict) verdicts++;
            else notes++;
          }
        assert.ok(notes > 0, "a pod has a note");
        assert.ok(verdicts > 0, "a pod has a verdict");
      });

      it("leaves out of Its revisions the columns that Where it came from shows above it, on an entry's page and a record's", () => {
        const repeated = ["document", "retrieved", "hospital"];
        const kept = ["import", "arrived"];
        const shown = new Set<string>();
        let seen = 0;
        for (const kind of ["entry", "record"])
          for (const thing of alex.site.things.get(kind) ?? []) {
            const on = alex.pages.get(alex.site.page(thing) ?? "");
            assert.ok(on);
            const revisions = on.blocks.find(
              ({ title }) =>
                title === "Its revisions, in the order they arrived",
            );
            if (revisions === undefined) continue;
            for (const column of repeated)
              assert.ok(
                !revisions.columns.includes(column),
                `${on.h1}: Its revisions repeats ${column}`,
              );
            for (const column of kept)
              assert.ok(
                revisions.columns.includes(column),
                `${on.h1}: Its revisions lacks ${column}`,
              );
            for (const column of ["saidBy", "writtenDownBy"])
              if (revisions.columns.includes(column)) shown.add(column);
            seen++;
          }
        assert.ok(seen > 10, "pages have revisions");
        assert.deepEqual([...shown].sort(), ["saidBy", "writtenDownBy"]);
        assert.ok(
          blockOf(
            pageNamed(alex, "entry", "Allergy entry · Penicillin"),
            "Where it came from",
          ).columns.includes("hospital"),
          "Where it came from keeps its columns",
        );
      });

      it("shows every version of a record as a row, saying which is current and when it arrived", () => {
        const page = pageNamed(
          alex,
          "entry",
          "Condition entry · Low back pain · 2026-06-01",
        );
        const { rows, said } = blockOf(
          page,
          "Its revisions, in the order they arrived",
        );
        assert.ok(rows.length >= 2, "a row for each revision");
        const current = rows.filter((row) =>
          cellOf(row, "current").startsWith('"true"'),
        );
        assert.equal(current.length, 1);
        assert.ok(
          cellOf(current[0] ?? new Map(), "arrived").startsWith('"2027-08-20'),
        );
        assert.match(said, /20 Aug 2027 /);
      });

      it("writes every date of a page of a thing as `2 Mar 2026`, never in words", () => {
        for (const [path, { said }] of [...alex.pages].filter(([path]) =>
          KINDS_WITH_PAGES.some((folder) => path.startsWith(folder)),
        ))
          assert.doesNotMatch(
            said,
            /\b\d{1,2} (January|February|March|April|June|July|August|September|October|November|December) \d{4}\b/,
            path,
          );
      });
    });

    describe("given a pod of one of the vocabulary's fixtures", () => {
      it("shows each withdrawal of a record or an entry as a row of Who judged what, with its author and its date, whoever made the record", () => {
        const pod = fixture(WITHDRAWN);
        const rows = (kind: string, name: string) =>
          blockOf(pageNamed(pod, kind, name), WHO).rows;
        const colonoscopy = rows(
          "record",
          "Procedure · Colonoscopy · Kestrel Harbor Hospital · received 2026-02-01",
        );
        assert.deepEqual(
          colonoscopy.map((row) => [
            cellOf(row, "retracts"),
            cellOf(row, "made").slice(0, 22),
          ]),
          [
            ["<urn:x:colonoscopy>", '"2026-03-01T09:00:00Z"'],
            ["<urn:x:colonoscopy>", '"2026-03-03T09:00:00Z"'],
          ],
        );
        assert.equal(
          cellOf(colonoscopy[0] ?? new Map(), "author"),
          "<urn:x:subject>",
        );
        assert.ok(
          cellOf(colonoscopy[1] ?? new Map(), "author").startsWith("_:"),
          "the withdrawal of someone the pod does not name",
        );
        assert.deepEqual(
          rows("entry", "Condition entry · Asthma").map((row) =>
            cellOf(row, "made").slice(0, 22),
          ),
          ['"2026-03-01T09:00:00Z"', '"2026-03-02T09:00:00Z"'],
        );
        const biopsy = rows("entry", "Procedure entry · Biopsy");
        assert.equal(biopsy.length, 1);
        assert.equal(cellOf(biopsy[0] ?? new Map(), "made"), "");
        assert.equal(
          cellOf(biopsy[0] ?? new Map(), "author"),
          "<urn:x:subject>",
        );
        assert.deepEqual(
          rows(
            "record",
            "Allergy · Peanut · Fernhill Clinic · received 2026-01-01",
          ).map((row) => cellOf(row, "author")),
          ["<urn:x:subject>", "<urn:x:twoLabels>", "<urn:x:twoLabels>"],
        );
        assert.ok(
          rows("entry", "Lab result entry · Glucose").some(
            (row) => cellOf(row, "retracts") === "<urn:x:glucoseCopy>",
          ),
          "the withdrawal of the one record of the two",
        );
      });

      it("shows one withdrawal on the page of each record it invalidates, when one activity invalidates two", async () => {
        const pod = await fixturePod(WITHDRAWN);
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
          [
            "record",
            "Allergy · Peanut · Fernhill Clinic · received 2026-01-01",
          ],
          ["entry", "Procedure entry · Biopsy"],
        ];
        for (const [kind, name] of pages)
          assert.ok(
            blockOf(pageNamed(built, kind, name), WHO).rows.some(
              (row) =>
                cellOf(row, "judgment") === "<urn:x:both>" &&
                cellOf(row, "made").startsWith('"2026-03-10T09:00:00Z"'),
            ),
            name,
          );
      });

      it("shows who withdrew a judgment, and who replaced it, as rows of Who judged what on the page of the judgment", () => {
        const { site, pages } = fixture("a-replacement-that-was-taken-back");
        const found = (site.things.get("judgment") ?? [])
          .filter((one) =>
            site
              .name(one)
              .startsWith("Different · the patient · 2026-03-01 · Latex"),
          )
          .map((one) => pages.get(site.page(one) ?? ""));
        assert.equal(found.length, 2);
        const how = found.map((page) => {
          assert.ok(page);
          assert.equal(page.opens, "");
          const rows = blockOf(page, WHO).rows;
          return [
            rows.some(
              (row) => cellOf(row, "replaces") === "<urn:x:benReplacesS>",
            ),
            rows.some(
              (row) => cellOf(row, "retracts") === "<urn:x:benReplacesR>",
            ),
            blockOf(page, "Whether it counts").rows.map((row) =>
              cellOf(row, "counts").slice(0, 7),
            ),
          ];
        });
        assert.deepEqual(how.sort(), [
          [false, true, ['"false"', '"false"']],
          [true, false, ['"false"', '"false"']],
        ]);
      });

      it("shows a patient profile's hospital and who it is counted as in the rows of Whose it is counted as, and no section where no judgment counts", () => {
        const { site, pages } = fixture(
          "a-profiles-hospital-is-its-organizations-current-name",
        );
        const profiles = (site.things.get("profile") ?? []).flatMap((one) => {
          const page = pages.get(site.page(one) ?? "");
          assert.ok(page);
          assert.equal(page.opens, "");
          return page.blocks.filter(
            ({ title }) => title === "Whose it is counted as",
          );
        });
        assert.equal(profiles.length, 1);
        const [counted] = profiles;
        assert.ok(counted);
        assert.equal(counted.rows.length, 1);
        const row = counted.rows[0];
        assert.ok(row);
        assert.equal(cellOf(row, "hospital"), '"Fernhill Family Clinic"');
        assert.ok(cellOf(row, "counts").startsWith('"true"'));
        assert.equal(cellOf(row, "subject"), "<urn:x:subject>");
        const unjudged = (site.things.get("profile") ?? []).filter((one) => {
          const page = pages.get(site.page(one) ?? "");
          assert.ok(page);
          assert.deepEqual(page.nones, [], page.h1);
          return !page.blocks.some(
            ({ title }) => title === "Whose it is counted as",
          );
        });
        assert.ok(unjudged.length > 0, "a profile no judgment counts");
      });

      it("shows a parent who entered a medicine as the one who said it and the one who wrote it down", () => {
        const came = blockOf(
          pageNamed(
            fixture("two-parents-each-enter-a-medicine"),
            "entry",
            "Medication entry · Ibuprofen",
          ),
          "Where it came from",
        );
        const [row] = came.rows;
        assert.ok(row);
        assert.equal(cellOf(row, "saidBy"), "<urn:x:sally>");
        assert.equal(cellOf(row, "writtenDownBy"), "<urn:x:sally>");
        assert.match(came.said, /Sally/);
      });

      it("gives Where it came from no column of names: the maker's name is in its Said by cell", () => {
        const came = blockOf(
          pageNamed(
            fixture("two-parents-each-enter-a-medicine"),
            "entry",
            "Medication entry · Ibuprofen",
          ),
          "Where it came from",
        );
        assert.ok(came.columns.includes("saidBy"));
        assert.deepEqual(
          came.columns.filter((column) => /name|label/i.test(column)),
          [],
        );
      });

      it("shows a model with its version, and each person who agreed to its claim or declined it, as rows", () => {
        const pod = fixture("a-models-claim-a-parent-agreed-to");
        const apnea = pageNamed(pod, "entry", "Condition entry · Sleep apnea");
        const [said] = blockOf(apnea, "Where it came from").rows;
        assert.ok(said);
        assert.equal(cellOf(said, "saidBy"), "<urn:x:model>");
        assert.equal(cellOf(said, "asserterVersion"), '"2026-11"');
        assert.deepEqual(
          blockOf(apnea, WHO).rows.map((row) => [
            cellOf(row, "author"),
            cellOf(row, "verdict").slice(-8),
          ]),
          [
            ["<urn:x:sally>", "#Agreed>"],
            ["<urn:x:subject>", "#Agreed>"],
          ],
        );
        assert.deepEqual(
          blockOf(
            pageNamed(pod, "entry", "Condition entry · Anemia"),
            WHO,
          ).rows.map((row) => [
            cellOf(row, "author"),
            cellOf(row, "verdict").slice(-10),
          ]),
          [["<urn:x:sally>", "#Declined>"]],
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

      it("shows who withdrew a claim and when as a row of Who judged what", () => {
        const rows = blockOf(
          pageNamed(
            fixture("a-withdrawn-statement-reads-back-with-who-withdrew-it"),
            "entry",
            "Condition entry · Cough",
          ),
          WHO,
        ).rows.filter((row) => cellOf(row, "retracts") === "<urn:x:cough>");
        assert.equal(rows.length, 1);
        assert.equal(cellOf(rows[0] ?? new Map(), "author"), "<urn:x:sally>");
        assert.ok(
          cellOf(rows[0] ?? new Map(), "made").startsWith(
            '"2026-01-06T09:00:00Z"',
          ),
        );
      });
    });
  });
});
