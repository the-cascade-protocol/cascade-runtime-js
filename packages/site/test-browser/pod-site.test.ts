import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  literal,
  MemoryFiles,
  OxigraphStore,
  type Term,
  XSD,
} from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { chromium, type Browser, type Page } from "playwright";
import { Answer } from "../src/answer.js";
import { PLAIN } from "../src/html.js";
import { type Served, servePages } from "../src/node/serve.js";
import { countChips, layout, question } from "../src/pages.js";
import { Site } from "../src/site.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const WINDOW = { width: 1280, height: 600 };
const STORY = "alex-rivera";

/** A pod's pages run in Chromium over a built pod: a table's Query control opens and swaps its tabs, and an entry's page lays out in a narrow window. */
describe("The pages of a pod · Site.build(), Site.files()", () => {
  let folder: string;
  let served: Served;
  let browser: Browser;
  let tab: Page;
  let joined: string;
  const errors: string[] = [];

  before(async () => {
    const vocabulary = await localVocabulary(ROOT);
    const pod = new MemoryFiles("https://pod.example/");
    await featurePod(vocabulary, "runtime/matcher.feature", pod, {
      example:
        "the matcher joins the pair a person called different, and not the pair a person called the same",
      through: "entry",
    });
    const site = await Site.build({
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
      terms: "../terms/",
      queries: "../queries/",
      spec: "../spec/",
      chrome: PLAIN,
    });
    const entry = (site.things.get("entry") ?? []).find(
      (one) => site.recordsOf(one, "entry").length > 1,
    );
    joined = entry === undefined ? "" : (site.page(entry) ?? "");
    folder = mkdtempSync(join(tmpdir(), "pod-"));
    for (const [path, bytes] of await site.files()) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), bytes);
    }
    const storied = new MemoryFiles("https://pod.example/");
    await featurePod(
      vocabulary,
      `conformance/${STORY}/${STORY}.feature`,
      storied,
      {},
    );
    const story = await Site.build({
      vocabulary: vocabulary.files,
      layout: vocabulary.layout,
      build: vocabulary.build,
      pod: storied,
      lens: vocabulary.config.lens,
      defaultLens: vocabulary.config.lens,
      newStore: () => new OxigraphStore(),
      name: STORY,
      at: "2026-03-03T08:00:00Z",
      ask: `npm run ask -- ${STORY}`,
      chrome: PLAIN,
      kit: STORY,
    });
    for (const [path, bytes] of await story.files()) {
      mkdirSync(dirname(join(folder, STORY, path)), { recursive: true });
      writeFileSync(join(folder, STORY, path), bytes);
    }
    const kinds = ["a", "a", "a", "b", "b", "b"];
    const flags = ["x", "y", "x", "x", "y", "y"];
    const history = site.question("pod/What happened, in order");
    const made = new Answer(
      history.query,
      history.lens,
      ["kind", "flag"],
      kinds.map(
        (kind, at) =>
          new Map<string, Term>([
            ["kind", literal(kind, `${XSD}string`)],
            ["flag", literal(flags[at] ?? "", `${XSD}string`)],
          ]),
      ),
    );
    writeFileSync(
      join(folder, "chips.html"),
      layout(
        site,
        "Chips",
        question(site, made, false, false, [
          countChips(made, "kind", "Kind"),
          countChips(made, "flag", "Flag"),
        ]),
      ).text,
    );
    const items = ["one", "one", "two", "three"];
    const tags = ["a", "b", "b", "c"];
    const stacked = new Answer(
      history.query,
      history.lens,
      ["item", "tag"],
      items.map(
        (item, at) =>
          new Map<string, Term>([
            ["item", literal(item, `${XSD}string`)],
            ["tag", literal(tags[at] ?? "", `${XSD}string`)],
          ]),
      ),
    );
    writeFileSync(
      join(folder, "stacked.html"),
      layout(
        site,
        "Stacked",
        question(
          site,
          stacked,
          false,
          false,
          [countChips(stacked, "tag", "Tag", undefined, { group: "item" })],
          { group: "item" },
        ),
      ).text,
    );
    served = await servePages(folder);
    browser = await chromium.launch();
    tab = await browser.newPage({ viewport: WINDOW });
    tab.on("pageerror", (error) => errors.push(error.message));
  });

  after(async () => {
    await browser?.close();
    await served?.close();
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  });

  /** A blank page first: an address that only changes the hash is the same document, so the page would not load again. */
  const opened = async (address: string): Promise<void> => {
    await tab.goto("about:blank");
    await tab.goto(`${served.url}${address}`);
  };

  describe("when a table's Query control is opened", () => {
    /** Whether each panel of the page's first Query control shows, by its tab, and which tab is pressed. */
    const tabs = () =>
      tab.evaluate(() => {
        const control = document.querySelector("details.query-control");
        const shown = [...(control?.querySelectorAll(".tab-panel") ?? [])]
          .filter((panel) => (panel as HTMLElement).offsetParent !== null)
          .map((panel) => panel.getAttribute("data-tab"));
        const pressed = [
          ...(control?.querySelectorAll('button.tab[aria-pressed="true"]') ??
            []),
        ].map((button) => button.getAttribute("data-tab"));
        return { shown, pressed };
      });

    it("shows the SPARQL alone, and the SQL alone once its tab is pressed", async () => {
      assert.ok(joined !== "", "no entry joins two records");
      await opened(joined);
      await tab.click("details.query-control > summary");
      assert.deepEqual(await tabs(), {
        shown: ["sparql"],
        pressed: ["sparql"],
      });
      await tab.click('details.query-control button.tab[data-tab="sql"]');
      assert.deepEqual(await tabs(), { shown: ["sql"], pressed: ["sql"] });
      assert.deepEqual(errors, []);
    });
  });

  describe("when a count chip of a question's table is pressed", () => {
    const visible = () => tab.locator("tbody tr:visible").count();
    const press = (group: string, text: string) =>
      tab.click(
        `.chips[aria-label="${group}"] button.chip:has-text("${text}")`,
      );

    it("shows only the rows that hold its value, and every row once it is pressed again", async () => {
      await opened("chips.html");
      assert.equal(await visible(), 6);
      await press("Kind", "a ");
      assert.equal(await visible(), 3);
      await press("Kind", "a ");
      assert.equal(await visible(), 6);
      assert.deepEqual(errors, []);
    });

    it("shows the rows whose cell holds the value among several, each row once", async () => {
      await opened("stacked.html");
      assert.equal(await visible(), 3);
      await press("Tag", "b ");
      assert.equal(await visible(), 2);
      await press("Tag", "b ");
      await press("Tag", "c ");
      assert.equal(await visible(), 1);
      assert.deepEqual(errors, []);
    });

    it("shows only the rows that every group with a pressed chip lets through", async () => {
      await opened("chips.html");
      await press("Kind", "a ");
      await press("Flag", "x ");
      assert.equal(await visible(), 2);
      await press("Kind", "b ");
      assert.equal(await visible(), 3);
      assert.deepEqual(errors, []);
    });
  });

  describe("when the story page is opened at 700 px", () => {
    it("shows every cell of its table without scrolling the table sideways", async () => {
      await tab.setViewportSize({ width: 700, height: 900 });
      try {
        await opened(`${STORY}/story.html`);
        const laid = await tab.evaluate(() => {
          const answer = document.querySelector(".answer");
          const cell = document.querySelector(
            "td[data-label='Left in the pod']",
          );
          return {
            scrolls: (answer?.scrollWidth ?? 0) - (answer?.clientWidth ?? 0),
            cellRight: cell?.getBoundingClientRect().right ?? null,
            answerRight: answer?.getBoundingClientRect().right ?? null,
          };
        });
        assert.ok(laid.cellRight !== null && laid.answerRight !== null);
        assert.ok(
          laid.scrolls <= 0,
          `the table is ${laid.scrolls} px too wide`,
        );
        assert.ok(
          laid.cellRight <= laid.answerRight,
          "Left in the pod is clipped",
        );
        assert.deepEqual(errors, []);
      } finally {
        await tab.setViewportSize(WINDOW);
      }
    });
  });

  describe("when an entry's page is opened in a narrow window", () => {
    it("shows its head, and no sentence but its IRI, before its first table, and nothing wider than the window", async () => {
      assert.ok(joined !== "", "no entry joins two records");
      await tab.setViewportSize({ width: 500, height: 900 });
      try {
        await opened(joined);
        const laid = await tab.evaluate(() => {
          const head = document.querySelector("header.page-head");
          const table = document.querySelector("section.query table");
          const between: string[] = [];
          for (
            let next = head?.nextElementSibling ?? null;
            next !== null && !next.matches("section.query");
            next = next.nextElementSibling
          )
            if (next.matches("p")) between.push(next.className);
          return {
            head: head?.getBoundingClientRect().bottom ?? null,
            table: table?.getBoundingClientRect().top ?? null,
            between,
            wide: document.documentElement.scrollWidth,
            window: window.innerWidth,
          };
        });
        assert.ok(laid.head !== null && laid.table !== null);
        assert.ok(laid.head < laid.table, "the head is below a table");
        assert.deepEqual(
          laid.between,
          [],
          "a paragraph before the first table",
        );
        assert.ok(laid.wide <= laid.window, `${laid.wide} > ${laid.window}`);
        assert.deepEqual(errors, []);
      } finally {
        await tab.setViewportSize(WINDOW);
      }
    });
  });
});
