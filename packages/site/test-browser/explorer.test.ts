import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type Browser, type Page } from "playwright";
import { findRoot } from "@cascade-runtime/runtime/node";
import type { ExplorerData } from "../src/explorer.js";
import { type Served, servePages } from "../src/node/serve.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const KIT = "tamsin-vale";
const SITE_CLI = join(
  ROOT,
  "packages",
  "site",
  "dist",
  "src",
  "node",
  "cli.js",
);
const RUNTIME_CLI = join(
  ROOT,
  "packages",
  "runtime",
  "dist",
  "src",
  "node",
  "cli.js",
);

/**
 * A small kit's site, built from the store and run in Chromium: no unit test can say whether the explorer's script opens
 * an entry, hides the files a later act wrote, follows a story step's link, or fits a phone's width.
 */
describe("The explorer and the story of a pod read from the store, in a browser", () => {
  let folder: string;
  let served: Served;
  let browser: Browser;
  let tab: Page;
  let data: ExplorerData;
  const errors: string[] = [];

  before(async () => {
    const run = promisify(execFile);
    await run(process.execPath, [RUNTIME_CLI, "build-example-pod", KIT], {
      cwd: ROOT,
    });
    folder = mkdtempSync(join(tmpdir(), "explorer-"));
    await run(
      process.execPath,
      [SITE_CLI, "build-example-site", KIT, "--out", folder],
      { cwd: ROOT },
    );
    data = JSON.parse(
      readFileSync(join(folder, "explorer.json"), "utf8"),
    ) as ExplorerData;
    served = await servePages(folder);
    browser = await chromium.launch();
    tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    tab.on("pageerror", (error) => errors.push(error.message));
  });

  after(async () => {
    await browser?.close();
    await served?.close();
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
  });

  it("opens with the pod's files listed and no script error", async () => {
    await tab.goto(`${served.url}files.html`);
    await tab.waitForSelector("#tree .row");
    assert.deepEqual(errors, []);
  });

  it("opens an entry's panel when the entry is clicked", async () => {
    const entry = data.entries[0];
    assert.ok(entry !== undefined, "the kit's pod has an entry");
    await tab.goto(`${served.url}files.html`);
    await tab.waitForSelector('#ins a[data-go="e:0"]');
    await tab.click('#ins a[data-go="e:0"]');
    const shown = await tab.textContent("#ins");
    assert.ok(shown?.includes(entry.name ?? entry.id), shown ?? "");
  });

  it("shows only the files written by the first act when the log is moved to it", async () => {
    await tab.goto(`${served.url}files.html#p:&step=0`);
    await tab.waitForSelector("#stepline");
    const line = (await tab.textContent("#stepline")) ?? "";
    const first = data.files.filter((file) => file.writer <= 0).length;
    assert.match(line, new RegExp(` ${first} / ${data.files.length}`));
  });

  it("opens the act a story step links to", async () => {
    await tab.goto(`${served.url}story.html`);
    const link = tab.locator('td[data-label="act"] a').first();
    const href = (await link.getAttribute("href")) ?? "";
    const step = /step=(\d+)/.exec(href)?.[1];
    assert.ok(step !== undefined, href);
    await link.click();
    await tab.waitForSelector("#stepline");
    assert.match(
      (await tab.textContent("#stepline")) ?? "",
      new RegExp(`^${step} `),
    );
  });

  it("has no sideways scroll at a phone's width", async () => {
    await tab.setViewportSize({ width: 375, height: 800 });
    for (const page of ["index.html", "files.html", "story.html"]) {
      await tab.goto(`${served.url}${page}`);
      const wide = await tab.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      );
      assert.equal(wide, false, page);
    }
  });
});
