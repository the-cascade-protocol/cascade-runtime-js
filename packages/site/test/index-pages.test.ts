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
const rowsOf = (page: string): string[] =>
  [...page.matchAll(/<div class="answer">[\s\S]*?<\/table>/g)]
    .flatMap(([answer]) => [...answer.matchAll(/<tr[ >][\s\S]*?<\/tr>/g)])
    .map(([row]) => row)
    .filter((row) => !row.includes("<th"));

/** The row's first cell, where a table names the thing the row is about. */
const firstCell = (row: string): string =>
  /<td[\s\S]*?<\/td>/.exec(row)?.[0] ?? "";
const shownText = (html: string): string =>
  html.replace(/<(pre|details)[\s\S]*?<\/\1>/g, "").replace(/<[^>]*>/g, " ");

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
    const distinct = new Map(records.map((record) => [record?.value, record]));
    assert.equal(distinct.size, 11);
    const rows = rowsOf(page);
    assert.equal(rows.length, 11);
    for (const record of distinct.values()) {
      if (record === undefined) continue;
      const href = site.page(record);
      assert.ok(href !== undefined, `a page for ${record.value}`);
      assert.equal(
        rows.filter((row) => firstCell(row).includes(`href="${href}"`)).length,
        1,
        href,
      );
    }
    assert.match(
      page,
      /A record is one thing one source said about Sam Rivera, kept with every version of it\./,
    );
  });

  it("shows a record's judgments each by its label, linked, and filters its rows by a chip's value", async () => {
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
    assert.ok(!/urn:uuid|cascade:/.test(shownText(chips + kind)));
  });

  it("lists each judgment, note and withdrawal of Sam's pod, a withdrawal as its own row", async () => {
    const site = await siteOf("sam-rivera");
    const page = pageOf("sam-rivera", "judgments.html");
    const rows = rowsOf(page);
    assert.equal(rows.length, 12);
    const judged = site.question("judgment/Who judged what").rows;
    const ids = new Map(judged.map((row) => [row.get("judgment")?.value, row]));
    assert.equal(ids.size, 12);
    for (const [id, row] of ids) {
      const href = site.page(row.get("judgment") ?? (undefined as never));
      assert.ok(href !== undefined, String(id));
      assert.equal(
        rows.filter((one) => firstCell(one).includes(`href="${href}"`)).length,
        1,
        href,
      );
    }
    const retractions = rows.filter((row) => row.includes("Withdr"));
    assert.equal(retractions.length, 2);
    const two = rows.find(
      (row) => row.includes("Albuterol inhaler") && row.includes("Same"),
    );
    assert.ok(
      two?.includes("Larkspur"),
      "About stacks both records of one judgment",
    );
    assert.match(page, /A judgment is something someone said about records/);
    for (const group of ["Kind", "Said by", "Counts"])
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
