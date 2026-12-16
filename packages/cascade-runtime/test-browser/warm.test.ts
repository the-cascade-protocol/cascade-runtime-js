// The packed package's browser build, in Chromium: `npm run build:package`, then `npm run test:pod-browser`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { PACKAGE, serving } from "./serving.js";

/**
 * `pod.warm()` never rejects (the Pod interface says so), also on a page whose engine cannot be loaded: a pod kept in
 * IndexedDB opens from its kept store without the engine, and warm then has the engine to load.
 */
describe("Warming a pod in a browser · pod.warm()", () => {
  let server: Server;
  let browser: Browser;
  let port: number;
  const name = "warm-in-a-browser";

  before(async () => {
    assert.ok(
      existsSync(join(PACKAGE, "dist", "browser", "index.js")),
      `${PACKAGE} holds no packed browser build: run npm run build:package`,
    );
    server = await serving();
    browser = await chromium.launch();
    ({ port } = server.address() as AddressInfo);
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  describe("given a kept pod and a page whose engine does not load", () => {
    it("settles, and does not reject", async () => {
      const context = await browser.newContext();
      const made = await context.newPage();
      await made.goto(`http://127.0.0.1:${port}/`);
      await made.evaluate(async (pod) => {
        const url = "/dist/browser/index.js";
        const { openPod } = (await import(url)) as {
          openPod(name: string): Promise<{ close(): Promise<void> }>;
        };
        await (await openPod(pod)).close();
      }, name);
      await made.close();

      const page = await context.newPage();
      await page.route(/web_bg\.wasm/, (route) => route.abort());
      await page.goto(`http://127.0.0.1:${port}/`);
      const seen = await page.evaluate(async (pod) => {
        const url = "/dist/browser/index.js";
        const { openPod } = (await import(url)) as {
          openPod(name: string): Promise<{ warm(): Promise<void> }>;
        };
        const kept = await openPod(pod);
        try {
          await kept.warm();
          return "settled";
        } catch (error) {
          return `rejected: ${(error as Error).message}`;
        }
      }, name);
      assert.equal(seen, "settled");
      await context.close();
    });
  });
});
