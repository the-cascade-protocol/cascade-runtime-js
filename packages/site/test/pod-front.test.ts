import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  iri,
  literal,
  MemoryFiles,
  OxigraphStore,
  readFeature,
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
import { escape, markup, PLAIN } from "../src/html.js";
import { historyOf, whatTheyAre } from "../src/pod-front.js";
import { Site } from "../src/site.js";
import { controlsBelowRows } from "./page.js";

const KIT = "alex-rivera";
const HISTORY = "pod/What happened, in order";
const PEOPLE = "pod/Who said what, by maker";
const IMPORTED = "pod/What each import brought in";
const FILED = "pod/What each matcher run filed";
const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const text = (bytes: Uint8Array | undefined): string =>
  new TextDecoder().decode(bytes);

let vocabulary: LocalVocabulary;
let site: Site;
let files: Map<string, Uint8Array>;
let front: string;

// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("pod-front.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  before(async () => {
    vocabulary = await localVocabulary(ROOT);
    const pod = new MemoryFiles("https://pod.example/");
    await featurePod(vocabulary, `conformance/${KIT}/${KIT}.feature`, pod, {});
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
    front = text(files.get("index.html"));
  });

  /** The rows of the History table, each with the markup from its own `<tr>` to the next row's. */
  function actRows(): {
    act: string;
    classes: string[];
    at: string;
    cause: string | undefined;
    markup: string;
  }[] {
    const starts = [
      ...front.matchAll(
        /<tr class="([^"]*)" data-act="([^"]*)"(?: data-cause="([^"]*)")?>/g,
      ),
    ];
    return starts.map((start, at) => {
      const markup = front.slice(start.index, starts[at + 1]?.index);
      return {
        act: start[2] ?? "",
        classes: (start[1] ?? "").split(" "),
        cause: start[3],
        at: /<time datetime="([^"]*)"/.exec(markup)?.[1] ?? "",
        markup,
      };
    });
  }

  const rowsOf = (name: string): readonly Row[] => site.question(name).rows;
  const valueOf = (row: Row, column: string): string | undefined =>
    row.get(column)?.value;

  /**
   * A pod site's front page is its `index.html`; the explorer is `files.html`. The page keeps what the story says apart from
   * what the pod holds, and reads the pod's history from the vocabulary's questions.
   */
  describe("A pod's front page · Site.files(), historyOf()", () => {
    describe("given alex-rivera's pod", () => {
      it("opens with the feature's whole first paragraph, labelled as from the story", async () => {
        const { introduction } = await readFeature(
          vocabulary.files,
          `conformance/${KIT}/${KIT}.feature`,
        );
        assert.ok(
          introduction.length > 300,
          "a paragraph longer than a few words, so a cut would show",
        );
        assert.match(
          front,
          new RegExp(
            `From the story</[a-z]+>\\s*<p class="story">${escape(introduction).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</p>`,
          ),
        );
      });

      it("is the front page, with the explorer at `files.html`", () => {
        assert.ok(!front.includes("explorer.js"), "index.html is no explorer");
        assert.ok(text(files.get("files.html")).includes("explorer.js"));
        assert.ok(front.includes('href="files.html"'));
      });

      it("lists every act of the History question once, a matcher run that filed judgments under its cause", () => {
        const asked = rowsOf(HISTORY).map((row) => valueOf(row, "act"));
        const listed = actRows().map(({ act }) => act);
        assert.ok(asked.length > 20, "the pod has a history");
        assert.deepEqual(
          [...new Set(listed)].sort(),
          [...new Set(asked)].sort(),
        );
        assert.equal(listed.length, new Set(listed).size, "each act once");
        const shown = actRows().filter(
          ({ classes }) => !classes.includes("folded"),
        );
        const top = shown.filter(({ classes }) => !classes.includes("sub"));
        assert.deepEqual(
          top.map(({ at }) => at),
          top.map(({ at }) => at).sort(),
          "in date order",
        );
        const filed = new Set(rowsOf(FILED).map((row) => valueOf(row, "run")));
        assert.ok(filed.size > 0);
        shown.forEach((one, at) => {
          if (!one.classes.includes("sub")) return;
          const parent = shown
            .slice(0, at)
            .reverse()
            .find(({ classes }) => !classes.includes("sub"));
          assert.equal(one.cause, parent?.act, "under its cause");
          assert.ok(filed.has(one.act), "only a run that filed something");
        });
        for (const run of filed)
          assert.ok(
            shown.some(
              ({ act, classes }) => act === run && classes.includes("sub"),
            ),
            `${run} sits under its cause`,
          );
      });

      it("folds the matcher runs that filed nothing, and counts them", () => {
        const filed = new Set(rowsOf(FILED).map((row) => valueOf(row, "run")));
        const quiet = rowsOf(HISTORY).filter(
          (row) =>
            valueOf(row, "channel") === "Matcher" &&
            !filed.has(valueOf(row, "act")),
        );
        assert.ok(quiet.length > 0, "some run filed nothing");
        const folded = actRows().filter(({ classes }) =>
          classes.includes("folded"),
        );
        assert.equal(folded.length, quiet.length);
        assert.match(
          front,
          new RegExp(`${quiet.length} matcher runs? filed nothing`),
        );
      });

      it("says each matcher run by the Cascade matcher", () => {
        const runs = rowsOf(HISTORY).filter(
          (row) => valueOf(row, "channel") === "Matcher",
        );
        assert.ok(runs.length > 0, "the pod has matcher runs");
        for (const run of runs) {
          const act = valueOf(run, "act");
          assert.equal(
            valueOf(run, "saidBy"),
            "https://ns.cascadeprotocol.org/cascade#CascadeMatcher",
            act,
          );
          assert.equal(valueOf(run, "saidByName"), "Cascade matcher", act);
          const shown = actRows().find((one) => one.act === act);
          assert.ok(
            shown?.markup.includes(
              '<td data-label="Said by">Cascade matcher</td>',
            ),
            act,
          );
        }
      });

      it("opens an import to each record it brought, how it arrived and the entry it landed in", () => {
        const brought = rowsOf(IMPORTED);
        const act = valueOf(brought[0] as Row, "import");
        const row = actRows().find((one) => one.act === act);
        assert.ok(row, "the first import is in History");
        const own = brought.filter((one) => valueOf(one, "import") === act);
        assert.ok(own.length > 0);
        for (const one of own) {
          assert.ok(
            row.markup.includes(escape(valueOf(one, "recordLabel") ?? "?")),
            "its record",
          );
          assert.ok(
            row.markup.includes(escape(valueOf(one, "arrivedAs") ?? "?")),
          );
          const entry = valueOf(one, "entryLabel");
          if (entry !== undefined)
            assert.ok(row.markup.includes(escape(entry)));
        }
      });

      it("opens an import's records and a matcher run's judgments in a row of their own, as wide as the table, not in the Records cell", () => {
        const header =
          /<table class="history">\s*<thead>([\s\S]*?)<\/thead>/.exec(
            front,
          )?.[1] ?? "";
        const columns = header.match(/<th>/g)?.length ?? 0;
        assert.ok(columns > 1, "a header");
        const imported = valueOf(rowsOf(IMPORTED)[0] as Row, "import");
        const run = valueOf(rowsOf(FILED)[0] as Row, "run");
        for (const act of [imported, run]) {
          const row = actRows().find((one) => one.act === act);
          assert.ok(row, `${act} is in History`);
          const [own = "", expansion = ""] = row.markup.split(
            /(?=<tr class="expansion")/,
          );
          const cells = own.split("<td").slice(1);
          assert.equal(cells.length, columns, "the act's own cells");
          assert.ok(
            !/<table|<details/.test(cells.at(-1) ?? ""),
            "nothing opens inside the Records cell",
          );
          assert.match(
            expansion,
            new RegExp(
              `<tr class="expansion"[^>]*>\\s*<td colspan="${columns}"[^>]*>\\s*<details class="expand">`,
            ),
          );
          assert.equal(
            expansion.slice(0, expansion.indexOf("<details")).split("<td")
              .length,
            2,
            "one cell before what it opens",
          );
          assert.match(expansion, /<table class="(brought|judged)">/);
          assert.match(expansion, /class="query-path"/);
        }
      });

      it("says, under an import's records, that the SQL gives the rows of these records from every import that brought them", () => {
        const act = valueOf(rowsOf(IMPORTED)[0] as Row, "import");
        const row = actRows().find((one) => one.act === act);
        assert.match(
          row?.markup ?? "",
          /rows of these records from every import that brought them/,
        );
      });

      it("opens a matcher run to the pairs it judged and the label of its rule list version", () => {
        const filed = rowsOf(FILED);
        const run = valueOf(filed[0] as Row, "run");
        const row = actRows().find((one) => one.act === run);
        assert.ok(row, "the run is in History");
        const version = filed[0]?.get("ruleListVersion") as Term;
        assert.notEqual(
          site.name(version),
          version.value,
          "the version has a label",
        );
        assert.ok(row.markup.includes(escape(site.name(version))));
        for (const one of filed.filter((each) => valueOf(each, "run") === run))
          assert.ok(
            row.markup.includes(escape(valueOf(one, "memberLabel") ?? "?")),
          );
      });

      it("has a row for each maker of the people question, showing no blank node", () => {
        const table =
          /<table class="people">[\s\S]*?<\/table>/.exec(front)?.[0] ?? "";
        assert.ok(table !== "", "a people table");
        const makers = rowsOf(PEOPLE);
        assert.ok(makers.some((row) => valueOf(row, "maker") === undefined));
        for (const row of makers)
          assert.ok(
            table.includes(escape(valueOf(row, "name") ?? "?")),
            valueOf(row, "name"),
          );
        assert.ok(!/_:\w/.test(table));
        assert.ok(!/_:\w/.test(front.replace(/<pre>[\s\S]*?<\/pre>/g, "")));
      });

      it("has the Query control of each question under its table", () => {
        for (const name of [PEOPLE, HISTORY, IMPORTED, FILED])
          assert.ok(
            front.includes(
              `<code class="query-path">queries/questions/${name}.rq</code>`,
            ),
            name,
          );
      });
    });

    describe("given the explorer beside it", () => {
      it("carries no story text in `files.html`, its data or its script", async () => {
        const { introduction } = await readFeature(
          vocabulary.files,
          `conformance/${KIT}/${KIT}.feature`,
        );
        assert.ok(introduction.length > 300);
        const words = introduction.slice(0, 60);
        for (const path of ["files.html", "explorer.json", "explorer.js"]) {
          const own = text(files.get(path));
          assert.ok(own.length > 0, path);
          assert.ok(!own.includes(words), `${path} holds the story`);
          assert.ok(!own.includes(escape(words)), `${path} holds the story`);
          assert.ok(!/introduction|class="intro"/.test(own), path);
        }
      });
    });

    describe("given each control on the front page", () => {
      it("puts each section's and each expansion's Query control above its table", () => {
        assert.ok(front.includes('<details class="query-control">'));
        assert.deepEqual(controlsBelowRows(front), []);
      });

      /** The SPARQL each Query control in `markup` shows, with the path of the question it belongs to. */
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
      const asked = async (
        name: string,
        sparql: string,
      ): Promise<{ found: string[]; columns: readonly string[] }> => {
        const { columns } = site.question(name);
        const { rows } = await site.pod.store.select(sparql);
        return {
          found: rows.map((row) => cells(row, columns)).sort(),
          columns,
        };
      };

      it("gives the rows the table shows, for History, People and each import and matcher run opened under History", async () => {
        for (const name of [HISTORY, PEOPLE]) {
          const own = controls(front).filter(({ path }) => path.includes(name));
          assert.equal(own.length, 1, name);
          const { found, columns } = await asked(name, own[0]?.sparql ?? "");
          assert.deepEqual(
            found,
            rowsOf(name)
              .map((row) => cells(row, columns))
              .sort(),
            name,
          );
        }
        let opened = 0;
        for (const [name, column] of [
          [IMPORTED, "import"],
          [FILED, "run"],
        ] as const) {
          for (const one of actRows()) {
            const own = controls(one.markup).filter(({ path }) =>
              path.includes(name),
            );
            if (own.length === 0) continue;
            opened += 1;
            assert.equal(own.length, 1);
            const { found, columns } = await asked(name, own[0]?.sparql ?? "");
            const shown = rowsOf(name)
              .filter((row) => valueOf(row, column) === one.act)
              .map((row) => cells(row, columns))
              .sort();
            assert.ok(shown.length > 0, one.act);
            assert.deepEqual(found, shown, one.act);
          }
        }
        assert.ok(opened > 1, "an import and a run are opened");
      });
    });

    describe("`whatTheyAre()`", () => {
      const NS = "https://ns.cascadeprotocol.org/cascade#";
      const someone = iri("https://pod.example/someone");
      const shown = (row: Row): string =>
        markup`${whatTheyAre(site, row)}`.text;

      it("says a maker with no IRI is named in a document", () => {
        assert.equal(shown(new Map()), "Named in a document");
      });

      it("names a maker with an IRI by its kind's own label when the kind is none of the four", () => {
        const kind = iri(`${NS}Judgment`);
        const own = shown(
          new Map<string, Term>([
            ["maker", someone],
            ["kind", kind],
          ]),
        );
        assert.ok(!own.includes("Named in a document"), own);
        assert.ok(own.includes("Judgment"), own);
      });

      it("never says a maker with an IRI and no kind is named in a document", () => {
        assert.ok(
          !shown(new Map<string, Term>([["maker", someone]])).includes(
            "Named in a document",
          ),
        );
      });

      it("still names the four kinds", () => {
        assert.ok(
          shown(
            new Map<string, Term>([
              ["maker", someone],
              ["kind", iri(`${NS}Subject`)],
            ]),
          ).includes("The patient"),
        );
      });
    });

    describe("`historyOf()`", () => {
      const act = (
        id: string,
        at: string,
        channel: string,
        cause?: string,
      ): Row =>
        new Map<string, Term>([
          ["act", iri(id)],
          ["started", literal(at)],
          ["channel", literal(channel)],
          ...(cause === undefined ? [] : [["cause", iri(cause)] as const]),
        ]);

      it("puts a matcher run with no cause, or a cause the pod has no act for, at the top, where it started", () => {
        const rows = [
          act("urn:a", "2026-03-01T10:00:00Z", "FHIR import"),
          act("urn:m1", "2026-03-01T10:00:00Z", "Matcher", "urn:a"),
          act("urn:m2", "2026-03-02T10:00:00Z", "Matcher"),
          act("urn:m3", "2026-03-03T10:00:00Z", "Matcher", "urn:gone"),
          act("urn:m4", "2030-01-01T00:00:00Z", "Matcher"),
        ];
        const { shown } = historyOf(
          rows,
          new Set(["urn:m1", "urn:m2", "urn:m3", "urn:m4"]),
        );
        assert.deepEqual(
          shown.map(({ act: one }) => one.value),
          ["urn:a", "urn:m2", "urn:m3", "urn:m4"],
        );
        assert.deepEqual(
          shown[0]?.children.map(({ act: one }) => one.value),
          ["urn:m1"],
        );
      });

      it("folds a matcher run that filed nothing, whatever its cause", () => {
        const rows = [
          act("urn:a", "2026-03-01T10:00:00Z", "FHIR import"),
          act("urn:m1", "2026-03-01T10:00:00Z", "Matcher", "urn:a"),
          act("urn:m2", "2026-03-02T10:00:00Z", "Matcher"),
        ];
        const { shown, folded } = historyOf(rows, new Set());
        assert.deepEqual(
          shown.map(({ act: one }) => one.value),
          ["urn:a"],
        );
        assert.deepEqual(
          folded.map(({ act: one }) => one.value),
          ["urn:m1", "urn:m2"],
        );
      });

      it("puts a matcher run whose cause is itself a matcher run at the top, not under it", () => {
        const rows = [
          act("urn:a", "2026-03-01T10:00:00Z", "FHIR import"),
          act("urn:m1", "2026-03-01T11:00:00Z", "Matcher", "urn:a"),
          act("urn:m2", "2026-03-01T12:00:00Z", "Matcher", "urn:m1"),
        ];
        const { shown } = historyOf(rows, new Set(["urn:m1", "urn:m2"]));
        assert.deepEqual(
          shown.map(({ act: one }) => one.value),
          ["urn:a", "urn:m2"],
        );
        assert.deepEqual(
          shown[0]?.children.map(({ act: one }) => one.value),
          ["urn:m1"],
          "m1 sits under a, and m2 is not under m1",
        );
        assert.deepEqual(shown[1]?.children, []);
      });

      it("keeps a sayer or a recorder that has no name, as `(no name)`", () => {
        const rows = [
          new Map<string, Term>([
            ["act", iri("urn:a")],
            ["channel", literal("Entered in an app")],
            ["saidBy", iri("urn:nameless")],
            ["writtenDownBy", iri("urn:also-nameless")],
          ]),
          new Map<string, Term>([
            ["act", iri("urn:a")],
            ["channel", literal("Entered in an app")],
            ["saidBy", iri("urn:named")],
            ["saidByName", literal("Sam")],
          ]),
        ];
        const [one] = historyOf(rows, new Set()).shown;
        assert.deepEqual(one?.saidBy, ["(no name)", "Sam"]);
        assert.deepEqual(one?.writtenDownBy, ["(no name)"]);
      });

      it("joins the names of an act that more than one row names", () => {
        const rows = [
          new Map<string, Term>([
            ["act", iri("urn:a")],
            ["channel", literal("FHIR import")],
            ["saidByName", literal("A")],
          ]),
          new Map<string, Term>([
            ["act", iri("urn:a")],
            ["channel", literal("FHIR import")],
            ["saidByName", literal("B")],
          ]),
        ];
        const { shown } = historyOf(rows, new Set());
        assert.equal(shown.length, 1);
        assert.deepEqual(shown[0]?.saidBy, ["A", "B"]);
      });
    });
  });
});
