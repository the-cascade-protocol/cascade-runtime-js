import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryFiles, OxigraphStore } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { PLAIN } from "../src/html.js";
import { Site } from "../src/site.js";
import { readPage } from "./page.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const text = (bytes: Uint8Array | undefined): string =>
  new TextDecoder().decode(bytes);

let vocabulary: LocalVocabulary;
const sites = new Map<string, Site>();
const made = new Map<string, Map<string, Uint8Array>>();

async function siteOf(kit: string): Promise<Site> {
  const known = sites.get(kit);
  if (known !== undefined) return known;
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, `conformance/${kit}/${kit}.feature`, pod, {});
  const site = await Site.build({
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    build: vocabulary.build,
    pod,
    lens: vocabulary.config.lens,
    defaultLens: vocabulary.config.lens,
    newStore: () => new OxigraphStore(),
    name: kit,
    at: "2026-03-03T08:00:00Z",
    ask: `npm run ask -- ${kit}`,
    chrome: PLAIN,
    kit,
  });
  sites.set(kit, site);
  made.set(kit, await site.files());
  return site;
}

const pageOf = (kit: string, path: string): string =>
  text(made.get(kit)?.get(path));
/** The rows of the page's tables, or of its `only`th table. */
const rowsOf = (page: string, only?: number): string[] =>
  [...page.matchAll(/<div class="answer">[\s\S]*?<\/table>/g)]
    .filter((_, at) => only === undefined || at === only)
    .flatMap(([answer]) => [...answer.matchAll(/<tr[ >][\s\S]*?<\/tr>/g)])
    .map(([row]) => row)
    .filter((row) => !row.includes("<th"));

/** The row's first cell, where a table names the thing the row is about. */
const firstCell = (row: string): string =>
  /<td[\s\S]*?<\/td>/.exec(row)?.[0] ?? "";
const shownText = (html: string): string =>
  html.replace(/<(pre|details)[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, " ");

// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("index-pages.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  before(async () => {
    vocabulary = await localVocabulary(ROOT);
    await siteOf("sam-rivera");
    await siteOf("alex-rivera");
  });

  /**
   * A pod's site has a page for each of its records, its judgments and its entries, each a table of what the pod holds.
   */
  describe("The index pages · records.html, judgments.html, entries.html", () => {
    it("has the nav Sam Rivera, Records, Judgments, Entries, Files and no link to the story", () => {
      for (const path of [
        "index.html",
        "records.html",
        "judgments.html",
        "entries.html",
        "files.html",
      ]) {
        const page = pageOf("sam-rivera", path);
        const nav = /<nav class="hub-nav"[\s\S]*?<\/nav>/.exec(page)?.[0] ?? "";
        const hrefs = [...nav.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(
          ([, href, name]) => `${name}=${href}`,
        );
        assert.deepEqual(
          hrefs,
          [
            "Sam Rivera=index.html",
            "Records=records.html",
            "Judgments=judgments.html",
            "Entries=entries.html",
            "Files=files.html",
          ],
          path,
        );
      }
    });

    it("lists every record of Sam's pod once, each linked to its page", async () => {
      const site = await siteOf("sam-rivera");
      const page = pageOf("sam-rivera", "records.html");
      const records = site
        .question("pod/Every record, who said it and how it arrived")
        .rows.map((row) => row.get("record"));
      const distinct = new Map(
        records.map((record) => [record?.value, record]),
      );
      assert.equal(distinct.size, 11);
      const rows = rowsOf(page);
      assert.equal(rows.length, 11);
      for (const record of distinct.values()) {
        if (record === undefined) continue;
        const href = site.page(record);
        assert.ok(href !== undefined, `a page for ${record.value}`);
        assert.equal(
          rows.filter((row) => firstCell(row).includes(`href="${href}"`))
            .length,
          1,
          href,
        );
      }
      assert.match(
        page,
        /A record is one thing one source said about Sam Rivera, kept with every version of it\./,
      );
    });

    it("shows a record's judgments each by its label, linked, and a chip for each value its columns hold", async () => {
      const site = await siteOf("sam-rivera");
      const page = pageOf("sam-rivera", "records.html");
      const knee = rowsOf(page).find((row) => row.includes("Left knee pain"));
      assert.ok(knee !== undefined);
      const label = "Note · Alex · 2026-03-12 · Knee pain";
      const judgment = site
        .question("judgment/Who judged what")
        .rows.find((row) => row.get("judgmentLabel")?.value === label)
        ?.get("judgment");
      assert.ok(judgment !== undefined);
      assert.ok(
        knee.includes(`<a href="${site.page(judgment)}">${label}</a>`),
        knee,
      );
      for (const group of ["Kind", "Category", "Said by", "Channel"])
        assert.ok(page.includes(`data-label="${group}"`), group);
      const chips =
        /<p class="chips"[^>]*data-label="Channel"[\s\S]*?<\/p>/.exec(
          page,
        )?.[0] ?? "";
      assert.match(chips, /Entered in an app 8/);
      assert.match(chips, /FHIR import 3/);
      const kind =
        /<p class="chips"[^>]*data-label="Said by"[\s\S]*?<\/p>/.exec(
          page,
        )?.[0] ?? "";
      assert.match(kind, /Alex \d/);
      assert.match(shownText(kind), /Larkspur Valley Health 3/);
      assert.ok(!/urn:uuid|cascade:/.test(shownText(chips + kind)));
    });

    it("gives the asserter's version and a related person's relationship each its own column, and empties none", () => {
      const [table] = readPage(pageOf("sam-rivera", "records.html")).blocks;
      assert.ok(table !== undefined);
      for (const column of ["saidBy", "saidByVersion", "role", "relationship"])
        assert.ok(table.columns.includes(column), column);
      for (const column of table.columns)
        assert.ok(
          table.rows.some((row) => row.has(column)),
          `${column} is empty on every row`,
        );
    });

    it("heads the Records table with the design's words, one column for each distinction, and links Arrived to the act", async () => {
      const site = await siteOf("sam-rivera");
      const [table] = readPage(pageOf("sam-rivera", "records.html")).blocks;
      assert.ok(table !== undefined);
      for (const heading of [
        "Record",
        "Kind",
        "Category",
        "Said by",
        "How they knew",
        "Written down by",
        "Arrived",
        "Channel",
        "Versions",
        "What others said",
      ])
        assert.ok(table.headings.includes(heading), heading);
      assert.ok(!table.columns.includes("import"));
      const brought = site
        .question("pod/Every record, who said it and how it arrived")
        .rows.flatMap((row) => {
          const act = row.get("import");
          return act === undefined ? [] : [site.page(act)];
        });
      assert.ok(brought.length > 0);
      for (const href of brought)
        assert.ok(
          table.rows.some((row) =>
            row.get("arrived")?.hrefs.includes(href ?? ""),
          ),
          String(href),
        );
    });

    it("shows no table with two columns that say the same on every row", () => {
      for (const kit of ["sam-rivera", "alex-rivera"])
        for (const path of ["records.html", "judgments.html", "entries.html"])
          for (const [answer] of pageOf(kit, path).matchAll(
            /<div class="answer">[\s\S]*?<\/table>/g,
          )) {
            const rows = [...answer.matchAll(/<tr[ >][\s\S]*?<\/tr>/g)]
              .filter(([row]) => !row.includes("<th"))
              .map(([row]) =>
                [...row.matchAll(/<td[\s\S]*?<\/td>/g)].map(([cell]) =>
                  shownText(cell).replace(/\s+/g, " ").trim(),
                ),
              );
            const heads = [
              ...answer.matchAll(/<th data-column="([^"]*)"/g),
            ].map(([, name]) => name);
            if (rows.length < 2) continue;
            for (let one = 0; one < heads.length; one += 1)
              for (let two = one + 1; two < heads.length; two += 1)
                assert.ok(
                  !(
                    rows.some((row) => row[one] !== "") &&
                    rows.every((row) => row[one] === row[two])
                  ),
                  `${kit} ${path}: ${heads[one]} and ${heads[two]} say the same on every row`,
                );
          }
    });

    it("lists each judgment, note and withdrawal of Sam's pod, a withdrawal as its own row", async () => {
      const site = await siteOf("sam-rivera");
      const page = pageOf("sam-rivera", "judgments.html");
      const rows = rowsOf(page, 0);
      assert.equal(rows.length, 12);
      const judged = site.question("judgment/Who judged what").rows;
      const ids = new Map(
        judged.map((row) => [row.get("judgment")?.value, row]),
      );
      assert.equal(ids.size, 12);
      for (const [id, row] of ids) {
        const href = site.page(row.get("judgment") ?? (undefined as never));
        assert.ok(href !== undefined, String(id));
        assert.equal(
          rows.filter((one) => firstCell(one).includes(`href="${href}"`))
            .length,
          1,
          href,
        );
      }
      const [table] = readPage(page).blocks;
      assert.equal(table?.rows.filter((row) => row.has("retracts")).length, 2);
      const two = rows.find(
        (row) => row.includes("Albuterol inhaler") && row.includes("Same"),
      );
      assert.ok(
        two?.includes("Larkspur"),
        "About stacks both records of one judgment",
      );
      assert.match(page, /A judgment is something someone said about records/);
      for (const group of ["Verdict", "Author", "Counts"])
        assert.ok(page.includes(`data-label="${group}"`), group);
    });

    it("lists each entry under its view and says In no view when every record is shown", async () => {
      const site = await siteOf("sam-rivera");
      const page = pageOf("sam-rivera", "entries.html");
      const entries = site.question("pod/Every entry, by view").rows;
      assert.equal(entries.length, 9);
      for (const title of [
        "Conditions",
        "Medications",
        "Observations",
        "Patient profile",
      ])
        assert.ok(page.includes(`<h2>`) && page.includes(title), title);
      for (const row of entries) {
        const entry = row.get("entry");
        const href = entry === undefined ? undefined : site.page(entry);
        assert.ok(href !== undefined);
        assert.equal(page.split(`href="${href}"`).length - 1, 1, href);
      }
      assert.match(page, /In no view/);
      assert.match(page, /None in this pod/);
      const conditions = page.slice(
        page.indexOf("Conditions"),
        page.indexOf("Medications"),
      );
      assert.match(conditions, /data-label="Category"/);
      assert.ok(!/urn:uuid/.test(shownText(page)));
      assert.match(shownText(page), /\bactive\b/);
      assert.match(page, /An entry is what an app shows/);
    });

    it("shows every row of Alex's pod: 27 records, 22 judgments, 12 entries and 6 records in no view", () => {
      const rows = (path: string, ask: string): number =>
        readPage(pageOf("alex-rivera", path))
          .blocks.filter((block) => block.path.endsWith(`${ask}.rq`))
          .reduce((sum, block) => sum + block.rows.length, 0);
      assert.equal(
        rows("records.html", "Every record, who said it and how it arrived"),
        27,
      );
      assert.equal(rows("judgments.html", "Who judged what"), 22);
      assert.equal(rows("entries.html", "Every entry, by view"), 12);
      assert.equal(rows("entries.html", "Why it is in no view"), 6);
    });

    it("builds the three pages for Alex's pod too, with the story linked from the front page", () => {
      for (const path of ["records.html", "judgments.html", "entries.html"])
        assert.ok(pageOf("alex-rivera", path).includes("<h1>"), path);
      assert.ok(
        pageOf("alex-rivera", "index.html").includes('href="story.html"'),
      );
      for (const path of [
        "records.html",
        "judgments.html",
        "entries.html",
        "files.html",
      ])
        assert.ok(
          !pageOf("alex-rivera", path).includes('href="story.html"'),
          path,
        );
    });
  });
});
