import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MemoryFiles,
  OxigraphStore,
  readFeature,
  iri,
  literal,
  type Row,
  type Term,
  written,
} from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { explorerData, rowAt } from "../src/explorer.js";
import { aboutOf, answered } from "../src/import-page.js";
import { navOf } from "../src/pages.js";
import { when } from "../src/terms.js";
import { escape, PLAIN } from "../src/html.js";
import { Site } from "../src/site.js";
import { controlsBelowRows } from "./page.js";

const KIT = "alex-rivera";
const FEATURE = `conformance/${KIT}/${KIT}.feature`;
const HISTORY = "pod/What happened, in order";
const IMPORTED = "pod/What each import brought in";
const FILED = "pod/What each matcher run filed";
const REVISIONS = "record/Its revisions, in the order they arrived";
const NAMING = "profile/Which records name it";
const WHOSE = "profile/Whose it is counted as";
const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const text = (bytes: Uint8Array | undefined): string =>
  new TextDecoder().decode(bytes);

let vocabulary: LocalVocabulary;
let site: Site;
let files: Map<string, Uint8Array>;
/** The feature's Background steps: each one's label, as `E2`, and its sentence less the label. */
let sentences: { name: string; sentence: string }[];

before(async () => {
  vocabulary = await localVocabulary(ROOT);
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, FEATURE, pod, {});
  site = await Site.build({
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    build: vocabulary.build,
    pod,
    lens: vocabulary.config.lens,
    defaultLens: vocabulary.config.lens,
    newStore: () => new OxigraphStore(),
    name: KIT,
    at: "2026-03-03T08:00:00Z",
    ask: `npm run ask -- ${KIT}`,
    chrome: PLAIN,
    kit: KIT,
  });
  files = await site.files();
  const { background } = await readFeature(vocabulary.files, FEATURE);
  const { kit } = await explorerData(site);
  sentences = (kit?.steps ?? []).flatMap(({ name }) => {
    const stated =
      background.find(({ text: step }) => step.endsWith(` (${name})`)) ??
      background.find(({ text: step }) => step.includes(`"${name}"`));
    return stated === undefined
      ? []
      : [
          {
            name,
            sentence: stated.text.replace(/ \([A-Za-z0-9][\w-]*\)$/, ""),
          },
        ];
  });
});

const rowsOf = (name: string): readonly Row[] => site.question(name).rows;
const valueOf = (row: Row, column: string): string | undefined =>
  row.get(column)?.value;
const at = (path: string | undefined): string =>
  text(files.get(path ?? "no such page"));
const pageOf = (act: string | undefined): string | undefined => {
  const thing = site.things.get("import")?.find(({ value }) => value === act);
  return thing === undefined ? undefined : site.page(thing);
};
/** The markup of the section of an import page with the id, to the next section. */
const section = (page: string, id: string): string => {
  const start = page.indexOf(`id="${id}"`);
  assert.ok(start >= 0, `a section ${id}`);
  const end = page.indexOf('<details class="group"', start);
  return page.slice(start, end < 0 ? undefined : end);
};
/** The SPARQL each Query control in `html` shows, with the path of the question it belongs to. */
const controls = (html: string): { path: string; sparql: string }[] =>
  [
    ...html.matchAll(
      /<code class="query-path">([^<]*)<\/code>[\s\S]*?<div class="tab-panel" data-tab="sparql">\s*<pre><code>([\s\S]*?)<\/code><\/pre>/g,
    ),
  ].map(([, path, sparql]) => ({
    path: path ?? "",
    sparql: (sparql ?? "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#34;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&"),
  }));
const cells = (row: Row, columns: readonly string[]): string =>
  columns
    .map((column) => {
      const value = row.get(column);
      return `${column}=${value === undefined ? "" : written(value)}`;
    })
    .join(" ");
/** What the SPARQL gives, as `cells` of the question's own columns, sorted. */
const asked = async (name: string, sparql: string): Promise<string[]> => {
  const { columns } = site.question(name);
  const { rows } = await site.pod.store.select(sparql);
  return rows.map((row) => cells(row, columns)).sort();
};
const shownOf = (name: string, keep: (row: Row) => boolean): string[] =>
  rowsOf(name)
    .filter(keep)
    .map((row) => cells(row, site.question(name).columns))
    .sort();

/**
 * An import has a page of its own, which History links, and the story has one: each step's sentence, labelled as from the
 * story, beside what the step left in the pod. Nothing of the story is on any other page of the site.
 */
describe("An import page and the story page · Site.files()", () => {
  describe("given alex-rivera's first import", () => {
    let act: string | undefined;
    let page: string;
    let own: Row[];

    before(() => {
      act = valueOf(rowsOf(IMPORTED)[0] as Row, "import");
      own = rowsOf(IMPORTED).filter((row) => valueOf(row, "import") === act);
      page = at(pageOf(act));
    });

    it("has a page, which the front page's History row for the import links", () => {
      const path = pageOf(act);
      assert.ok(path, "the import is a page of the site");
      assert.ok(files.has(path), path);
      const row = new RegExp(
        `<tr class="act" data-act="${act?.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}">[\\s\\S]*?</tr>`,
      ).exec(text(files.get("index.html")))?.[0];
      assert.ok(row?.includes(`href="${path}"`), "History links the page");
    });

    it("puts each part's Query control above its table", () => {
      assert.ok(page.includes('<details class="query-control">'));
      assert.deepEqual(controlsBelowRows(page), []);
    });

    it("lists each record it brought, how it arrived and the entry it landed in, or says no entry shows it", () => {
      const brought = section(page, "brought");
      assert.ok(own.length > 5, "an import of several records");
      for (const row of own) {
        const label = valueOf(row, "recordLabel") ?? "?";
        assert.ok(brought.includes(escape(label)), label);
        const entry = valueOf(row, "entryLabel");
        assert.ok(
          brought.includes(escape(entry ?? "no entry shows it")),
          `${label}: ${entry}`,
        );
      }
      assert.ok(
        own.some((row) => row.get("entry") === undefined),
        "a record no entry shows, in this import",
      );
      assert.match(brought, /a new record/);
    });

    it("says what the download was: where it is from, when it was retrieved and its documents, each linked to its bytes", () => {
      const download = section(page, "download");
      const revisions = rowsOf(REVISIONS).filter(
        (row) => valueOf(row, "import") === act,
      );
      const documents = [
        ...new Set(revisions.map((row) => valueOf(row, "document") ?? "")),
      ].filter((document) => document !== "");
      assert.ok(documents.length > 1, "an import of several documents");
      assert.ok(
        download.includes(
          escape(valueOf(revisions[0] as Row, "hospital") ?? "?"),
        ),
      );
      assert.ok(download.includes("Retrieved"));
      assert.ok(!download.includes("<dl"), "a table, not a list of terms");
      const table = /<table class="download">[\s\S]*?<\/table>/.exec(download);
      assert.ok(table, "the download is a table");
      assert.equal(
        [...table[0].matchAll(/<tr\b/g)].length,
        2,
        "its heading row and one row",
      );
      for (const document of documents) {
        const link = site.href({
          termType: "NamedNode",
          value: document,
        } as Term);
        assert.ok(link, `${document} has its bytes in the pod`);
        assert.ok(download.includes(`href="../${link}"`), document);
      }
    });

    it("says what happened next: the matcher run informed by the import and the judgments it filed", () => {
      const next = section(page, "next");
      const run = rowsOf(HISTORY).find(
        (row) =>
          valueOf(row, "cause") === act &&
          valueOf(row, "channel") === "Matcher",
      );
      assert.ok(run, "a matcher run informed by the first import");
      const runPage = valueOf(run, "act");
      assert.ok(next.includes(`data-act="${runPage}"`), "the run is listed");
      const filed = rowsOf(FILED).filter(
        (row) => valueOf(row, "run") === runPage,
      );
      for (const row of filed)
        assert.ok(
          next.includes(escape(valueOf(row, "memberLabel") ?? "?")),
          valueOf(row, "memberLabel"),
        );
    });

    it("says what happened next: the About that says whose the profile is, with who said it", () => {
      const next = section(page, "next");
      const profiles = rowsOf("profile/Whose it is counted as");
      const about = profiles.find((row) =>
        valueOf(row, "aboutLabel")?.includes("2026-09-01"),
      );
      assert.ok(about, "the About of the first import's profile");
      assert.ok(next.includes(escape(valueOf(about, "aboutLabel") ?? "?")));
      assert.ok(next.includes(escape(valueOf(about, "hospital") ?? "?")));
    });

    it("shows no blank node's identifier and none of the story's text", () => {
      assert.ok(page.length > 0, "a page");
      assert.ok(!/_:\w/.test(page.replace(/<pre>[\s\S]*?<\/pre>/g, "")));
      for (const { sentence } of sentences)
        assert.ok(!page.includes(escape(sentence)), sentence);
    });

    it("has pages for every import, each named for its own", () => {
      const imports = new Set(
        rowsOf(IMPORTED).map((row) => valueOf(row, "import")),
      );
      assert.ok(imports.size > 4);
      const paths = new Set([...imports].map((one) => pageOf(one)));
      assert.equal(paths.size, imports.size, "a page each");
      for (const path of paths) assert.ok(path && files.has(path), path);
    });
  });

  describe("given every import page", () => {
    const imports = (): string[] => [
      ...new Set(rowsOf(IMPORTED).map((row) => valueOf(row, "import") ?? "")),
    ];
    const startOf = (act: string): number =>
      Date.parse(
        valueOf(
          rowsOf(HISTORY).find((row) => valueOf(row, "act") === act) as Row,
          "started",
        ) ?? "",
      );
    const aboutsOf = (act: string): Row[] => {
      const mine = new Set(
        rowsOf(IMPORTED)
          .filter((row) => valueOf(row, "import") === act)
          .map((row) => valueOf(row, "record")),
      );
      const profiles = new Set(
        rowsOf(NAMING)
          .filter((row) => mine.has(valueOf(row, "record")))
          .map((row) => valueOf(row, "profile")),
      );
      return rowsOf(WHOSE).filter((row) =>
        profiles.has(valueOf(row, "profile")),
      );
    };
    const aboutStarted = (about: Row): number =>
      Date.parse(
        valueOf(
          rowsOf(HISTORY).find(
            (row) => valueOf(row, "act") === valueOf(about, "about"),
          ) as Row,
          "started",
        ) ?? "",
      );
    const entrySession = (): string =>
      imports().find((act) => {
        const channel = valueOf(
          rowsOf(HISTORY).find((row) => valueOf(row, "act") === act) as Row,
          "channel",
        );
        return !/import$/.test(channel ?? "");
      }) ?? "";

    it("shows what happened next as History rows, with no sentence", () => {
      let withCaused = 0;
      for (const act of imports()) {
        const page = at(pageOf(act));
        const next = section(page, "next");
        const caused = rowsOf(HISTORY).filter(
          (row) => valueOf(row, "cause") === act,
        );
        withCaused += caused.length > 0 ? 1 : 0;
        const wanted = [act, ...caused.map((row) => valueOf(row, "act") ?? "")];
        const shown = [...next.matchAll(/<tr data-act="([^"]*)"/g)].map(
          ([, one]) => one,
        );
        assert.deepEqual([...shown].sort(), [...wanted].sort(), act);
        for (const one of wanted) {
          const row = rowsOf(HISTORY).find(
            (each) => valueOf(each, "act") === one,
          ) as Row;
          const own = next.slice(next.indexOf(`<tr data-act="${one}"`));
          assert.ok(own.includes(escape(valueOf(row, "channel") ?? "?")), one);
          assert.ok(own.includes(escape(when(valueOf(row, "started")))), one);
        }
        const controlPaths = controls(next).map(({ path }) => path);
        assert.equal(controlPaths.length, 1, act);
        assert.ok(controlPaths[0]?.includes(HISTORY), act);
        assert.deepEqual(controlsBelowRows(next), [], act);
        assert.ok(!/class="next"/.test(page), act);
        for (const sentence of [
          "informed by this import",
          "said whose",
          "No About says",
          "This import started",
          "This session started",
        ])
          assert.ok(!page.includes(sentence), `${act}: ${sentence}`);
        for (const id of ["already", "about"])
          assert.ok(!page.includes(`id="${id}"`), `${act}: ${id}`);
      }
      assert.ok(withCaused > 0, "an import a matcher run was informed by");
    });

    it("lists as what happened next only the Abouts started at or after the import, the earlier ones under Already said", () => {
      let later = 0;
      let earlier = 0;
      for (const act of imports()) {
        const page = at(pageOf(act));
        const next = section(page, "next");
        for (const about of aboutsOf(act)) {
          const label = escape(valueOf(about, "aboutLabel") ?? "?");
          if (aboutStarted(about) >= startOf(act)) {
            later += 1;
            assert.ok(next.includes(label), `${act} lists ${label} as next`);
          } else {
            earlier += 1;
            assert.ok(!next.includes(label), `${act} lists ${label} as next`);
            assert.ok(
              section(page, "already").includes(label),
              `${act} says ${label} was already said`,
            );
          }
        }
      }
      assert.ok(later > 0 && earlier > 0, `${later} later, ${earlier} earlier`);
    });

    it("puts the two Query controls that answer an About under a heading of their own, not under what happened next or already said", () => {
      let checked = 0;
      for (const act of imports()) {
        if (aboutsOf(act).length === 0) continue;
        checked += 1;
        const page = at(pageOf(act));
        const paths = (id: string): string[] =>
          controls(section(page, id)).map(({ path }) => path);
        for (const question of [NAMING, WHOSE]) {
          assert.ok(
            paths("about").some((path) => path.includes(question)),
            `${act} answers ${question} under its own heading`,
          );
          for (const id of ["next", "already"].filter((one) =>
            page.includes(`id="${one}"`),
          ))
            assert.ok(
              !paths(id).some((path) => path.includes(question)),
              `${act} has ${question} under ${id}`,
            );
        }
      }
      assert.ok(checked > 0, "an import with an About");
    });

    it("sends every About to what happened next when the import's start is unknown", () => {
      const act = imports().find((one) => aboutsOf(one).length > 0) ?? "";
      const records = rowsOf(IMPORTED)
        .filter((row) => valueOf(row, "import") === act)
        .flatMap((row) => row.get("record") ?? []);
      const about = aboutOf(site, records, undefined);
      assert.ok(about, "an About of the import's records");
      assert.equal(about.already.length, 0);
      assert.ok(about.next.length > 0, "the Abouts are next");
    });

    it("says no About is needed for the pod's own person: the entry session page prints no `No About` line", () => {
      const page = at(pageOf(entrySession()));
      assert.ok(entrySession() !== "", "an entry session");
      assert.ok(!/No About says/.test(section(page, "next")));
      for (const act of imports())
        assert.ok(!/whose The /.test(at(pageOf(act))), act);
    });

    it("drops the empty download and source-answered parts on an entry session page, and keeps them on an import's", () => {
      const page = at(pageOf(entrySession()));
      assert.ok(!page.includes('id="download"'));
      assert.ok(!page.includes('id="answered"'));
      assert.ok(at(pageOf(imports()[0])).includes('id="download"'));
    });

    it("counts only the acts it lists, in the order of their times", () => {
      for (const act of imports()) {
        const next = section(at(pageOf(act)), "next");
        const listed = [...next.matchAll(/<div class="next"/g)].length;
        const said = /<span class="about">(\d+) acts?<\/span>/.exec(next)?.[1];
        assert.equal(Number(said), listed, act);
        const times = [
          ...next.matchAll(
            /<div class="next"[^>]*>\s*<p><time datetime="([^"]*)"/g,
          ),
        ].map(([, time]) => Date.parse(time ?? ""));
        assert.deepEqual(
          times,
          [...times].sort((a, b) => a - b),
          act,
        );
      }
    });

    it("says `0 searches`, and does not strand a full stop after `records`", () => {
      let none = false;
      for (const act of imports()) {
        const page = at(pageOf(act));
        assert.ok(!page.includes("searchs"), act);
        assert.ok(!/records \./.test(page), act);
        none ||= page.includes("0 searches");
      }
      assert.ok(none, "an import page with no search");
    });

    it("says who withdrew an About and when", () => {
      let seen = 0;
      for (const act of imports()) {
        const next = section(at(pageOf(act)), "next");
        for (const about of aboutsOf(act)) {
          for (const row of rowsOf("judgment/Who judged what")) {
            if (valueOf(row, "retracts") !== valueOf(about, "about")) continue;
            const withdrawal = rowsOf(HISTORY).find(
              (one) => valueOf(one, "act") === valueOf(row, "judgment"),
            );
            if (!next.includes(escape(valueOf(about, "aboutLabel") ?? "?")))
              continue;
            seen += 1;
            assert.ok(next.includes("withdrawn by"), act);
            assert.ok(
              next.includes(
                escape(when(valueOf(withdrawal as Row, "started"))),
              ),
              act,
            );
          }
        }
      }
      assert.ok(seen > 0, "a withdrawn About on an import page");
    });
  });

  describe("given each control on an import page", () => {
    it("gives the rows the table shows, for each question the page asks", async () => {
      let opened = 0;
      for (const act of new Set(
        rowsOf(IMPORTED).map((row) => valueOf(row, "import")),
      )) {
        const page = at(pageOf(act));
        for (const control of controls(page)) {
          const name = control.path.replace(
            /^queries\/questions\/(.*)\.rq$/,
            "$1",
          );
          if (name === IMPORTED) {
            opened += 1;
            assert.deepEqual(
              await asked(name, control.sparql),
              shownOf(name, (row) => valueOf(row, "import") === act),
              act,
            );
          }
          if (name === FILED) {
            opened += 1;
            const runs = new Set(
              rowsOf(HISTORY)
                .filter((row) => valueOf(row, "cause") === act)
                .map((row) => valueOf(row, "act")),
            );
            assert.deepEqual(
              await asked(name, control.sparql),
              shownOf(name, (row) => runs.has(valueOf(row, "run"))),
              act,
            );
          }
          const mine = new Set(
            rowsOf(IMPORTED)
              .filter((row) => valueOf(row, "import") === act)
              .map((row) => valueOf(row, "record")),
          );
          if (name === NAMING) {
            opened += 1;
            assert.deepEqual(
              await asked(name, control.sparql),
              shownOf(name, (row) => mine.has(valueOf(row, "record"))),
              act,
            );
          }
          if (name === WHOSE) {
            opened += 1;
            const profiles = new Set(
              rowsOf(NAMING)
                .filter((row) => mine.has(valueOf(row, "record")))
                .map((row) => valueOf(row, "profile")),
            );
            assert.deepEqual(
              await asked(name, control.sparql),
              shownOf(name, (row) => profiles.has(valueOf(row, "profile"))),
              act,
            );
          }
          if (name === REVISIONS) {
            opened += 1;
            const found = await asked(name, control.sparql);
            const shown = shownOf(
              name,
              (row) => valueOf(row, "import") === act,
            );
            assert.deepEqual(found, shown, act);
          }
        }
      }
      assert.ok(opened > 10, `controls were opened: ${opened}`);
    });
  });

  describe("given the story page", () => {
    let story: string;
    const row = (name: string): string => {
      const start = story.indexOf(`<tr data-step="${name}"`);
      assert.ok(start >= 0, `a row for ${name}`);
      return story.slice(start, story.indexOf("</tr>", start));
    };

    before(() => {
      story = at("story.html");
    });

    it("is linked from every page's nav and labels its column as from the story", () => {
      assert.ok(story.length > 0, "a story page");
      assert.match(story, /From the story/);
      assert.match(story, /Left in the pod/);
      assert.ok(text(files.get("index.html")).includes('href="story.html"'));
      assert.ok(
        at(pageOf(valueOf(rowsOf(IMPORTED)[0] as Row, "import"))).includes(
          'href="../story.html"',
        ),
      );
    });

    it("puts its Query control above its table", () => {
      const control = story.indexOf('<details class="query-control">');
      assert.ok(control >= 0, "a Query control");
      assert.ok(control < story.indexOf('<table class="story">'));
    });

    it("shows each step's sentence from the feature beside what it left", () => {
      assert.ok(sentences.length > 20);
      for (const { name, sentence } of sentences)
        assert.ok(row(name).includes(escape(sentence)), name);
    });

    it("shows an import step beside the page of the import it left, and its records", () => {
      const first = valueOf(rowsOf(IMPORTED)[0] as Row, "import");
      const second = row("E2");
      assert.ok(second.includes(`href="${pageOf(first)}"`), "links its import");
    });

    it("says a step the kit says wrote nothing left nothing", () => {
      assert.match(row("E7"), /Nothing/);
      assert.match(row("M2"), /Nothing/);
    });

    it("gives the rows the table shows when its Query control's SPARQL is run", async () => {
      const own = controls(story).filter(({ path }) => path.includes(HISTORY));
      assert.equal(own.length, 1);
      const found = await asked(HISTORY, own[0]?.sparql ?? "");
      const listed = new Set(
        [...story.matchAll(/data-act="([^"]*)"/g)].map(([, act]) => act),
      );
      assert.ok(listed.size > 10, "acts left by the steps");
      assert.deepEqual(
        found,
        shownOf(HISTORY, (one) => listed.has(valueOf(one, "act"))),
      );
    });

    it("says a step that shares its time with an earlier one lists its acts with that step's", () => {
      assert.match(
        story,
        /Its acts are listed with J\d+, which shares its time/,
      );
      assert.ok(!story.includes("Left together"));
    });

    it("shows no blank node's identifier", () => {
      assert.ok(story.length > 0, "a page");
      assert.ok(!/_:\w/.test(story.replace(/<pre>[\s\S]*?<\/pre>/g, "")));
    });
  });

  describe("given every page and file of the site", () => {
    it("holds the story's sentences on the story page and nowhere else", () => {
      assert.ok(sentences.length > 20);
      const elsewhere = [...files].filter(([path]) => path !== "story.html");
      assert.ok(elsewhere.length > 40, `a site of files: ${elsewhere.length}`);
      for (const { name, sentence } of sentences) {
        for (const [path, bytes] of elsewhere) {
          const own = text(bytes);
          const unescaped = own.replace(/\\(["\\/])/g, "$1");
          assert.ok(
            ![own, unescaped].some(
              (held) =>
                held.includes(sentence) || held.includes(escape(sentence)),
            ),
            `${path} holds the story's ${name}`,
          );
        }
      }
    });
  });

  describe("given a site built from a kit, before its story page is written", () => {
    it("links the story page from no page's nav until the page is a file of the site", async () => {
      const pod = new MemoryFiles("https://pod.example/");
      await featurePod(vocabulary, FEATURE, pod, {});
      const own = await Site.build({
        vocabulary: vocabulary.files,
        layout: vocabulary.layout,
        build: vocabulary.build,
        pod,
        lens: vocabulary.config.lens,
        defaultLens: vocabulary.config.lens,
        newStore: () => new OxigraphStore(),
        name: KIT,
        at: "2026-03-03T08:00:00Z",
        ask: `npm run ask -- ${KIT}`,
        chrome: PLAIN,
        kit: KIT,
      });
      assert.ok(!navOf(own).text.includes('href="story.html"'), "no page yet");
      const made = await own.files();
      assert.ok(made.has("story.html"), "the story page");
      assert.ok(navOf(own).text.includes('href="story.html"'), "the page");
    });
  });

  describe("`rowAt()`", () => {
    const times = [
      undefined,
      Date.parse("2026-01-02T00:00:00Z"),
      Date.parse("2026-01-05T00:00:00Z"),
    ];

    it("places a step on the row of exactly its time, as performed", () => {
      assert.deepEqual(rowAt(times, "2026-01-05T00:00:00Z"), {
        row: 2,
        performed: true,
      });
    });

    it("places a step before every row on row 0, and one between rows on the last row before it, not performed", () => {
      assert.deepEqual(rowAt(times, "2025-12-01T00:00:00Z"), {
        row: 0,
        performed: true,
      });
      assert.deepEqual(rowAt(times, "2026-01-03T00:00:00Z"), {
        row: 1,
        performed: false,
      });
    });
  });

  describe("`answered()`", () => {
    const row = (recordClass: string, answer: string, hospital?: string): Row =>
      new Map<string, Term>([
        [
          "recordClass",
          iri(`https://ns.cascadeprotocol.org/cascade#${recordClass}`),
        ],
        ["answer", literal(answer)],
        ...(hospital === undefined
          ? []
          : [["hospital", literal(hospital)] as const]),
      ]);

    it("shows a row for each class a pull searched, answered or refused, and none for a pull that says nothing", () => {
      const own = answered(site, [
        row("ProblemOrDiagnosis", "answered", "Larkspur"),
        row("AllergyOrIntolerance", "refused"),
      ]).text;
      assert.equal((own.match(/<tr><td/g) ?? []).length, 2);
      assert.match(own, /answered/);
      assert.match(own, /refused/);
      assert.equal((answered(site, []).text.match(/<tr><td/g) ?? []).length, 0);
    });
  });
});
