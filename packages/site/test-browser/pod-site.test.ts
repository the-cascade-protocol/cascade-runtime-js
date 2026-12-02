import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryFiles, OxigraphStore } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { chromium, type Browser, type Page } from "playwright";
import { PLAIN } from "../src/html.js";
import { type Served, servePages } from "../src/node/serve.js";
import { Site } from "../src/site.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const WINDOW = { width: 1280, height: 600 };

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

  describe("when an entry's page is opened in a narrow window", () => {
    it("shows its sentence before its first table, and nothing wider than the window", async () => {
      assert.ok(joined !== "", "no entry joins two records");
      await tab.setViewportSize({ width: 500, height: 900 });
      try {
        await opened(joined);
        const laid = await tab.evaluate(() => {
          const lede = document.querySelector("p.lede");
          const table = document.querySelector("section.query table");
          return {
            lede: lede?.getBoundingClientRect().bottom ?? null,
            table: table?.getBoundingClientRect().top ?? null,
            wide: document.documentElement.scrollWidth,
            window: window.innerWidth,
          };
        });
        assert.ok(laid.lede !== null && laid.table !== null);
        assert.ok(laid.lede < laid.table, "the sentence is below a table");
        assert.ok(laid.wide <= laid.window, `${laid.wide} > ${laid.window}`);
        assert.deepEqual(errors, []);
      } finally {
        await tab.setViewportSize(WINDOW);
      }
    });
  });
});
