// The packed package's browser build of `cascade-runtime/app`, as `cascadeRuntime()` serves it beside a page, opened in
// Chromium by a page with nothing installed: `npm run build:package`, then `npm run test:pod-browser`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { PACKAGE, serving } from "./serving.js";

/** The kit the published sample is made of, which the page copies as a sample person. */
const PERSON = "alex-rivera";

/** What the page of the app imports from the browser build, as much of it as the cases use. */
interface AppBuild {
  Refusal: new (...rest: never[]) => Error;
  browserHost(options?: {
    samples: { names: readonly string[]; at: string };
    store?: boolean;
  }): object;
  worthALook(
    answers: object,
    about?: undefined,
    said?: undefined,
    sections?: readonly object[],
  ): { sentence: string; tag?: string }[];
  podApi(
    host: object,
    options?: { sections?: readonly object[] },
  ): {
    makePod(input: { person: string }): Promise<unknown>;
    pods(): Promise<{ pods: { name: string }[] }>;
    pod(input: { pod: string }): Promise<unknown>;
    ask(input: {
      pod: string;
      question: string;
    }): Promise<{ rows: Record<string, unknown>[] }>;
    answers(input: { pod: string }): Promise<{
      answers: Record<string, unknown[]>;
    }>;
    entries(input: {
      pod: string;
      kind: string;
      status?: string;
    }): Promise<{ entries: { name: string | null }[] }>;
    counts(input: { pod: string }): Promise<{ kinds: unknown[] }>;
    close(): Promise<void>;
  };
}

/** The sample's files as the packed package publishes them, by the paths a page beside the samples' root reads. */
async function published(): Promise<Map<string, Uint8Array>> {
  const { samplesToPublish } = (await import(
    pathToFileURL(join(PACKAGE, "dist", "src", "node", "published.js")).href
  )) as typeof import("../src/node/published.js");
  const { files } = await samplesToPublish({ kits: [PERSON] });
  return new Map([...files].map(([path, bytes]) => [`/${path}`, bytes]));
}

/**
 * An app's page imports the browser build of `cascade-runtime/app` from the packed package and nothing else: the pod is a
 * copy of a sample published beside the app, kept in the browser's IndexedDB, and what PodApi answers of it is what Node's
 * host answers of the same sample.
 */
describe("Opening a sample pod in a browser through cascade-runtime/app · browserHost(), podApi()", () => {
  let server: Server;
  let browser: Browser;
  let page: Page;

  before(async () => {
    assert.ok(
      existsSync(join(PACKAGE, "dist", "browser", "index.js")),
      `${PACKAGE} holds no packed browser build: run npm run build:package`,
    );
    server = await serving(await published());
    browser = await chromium.launch();
    page = await (await browser.newContext()).newPage();
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  describe("given Alex Rivera's sample published beside the app", () => {
    it("copies it into IndexedDB with a store beside it, which lists Alex's allergies and her active ones, and opens again as it was kept", async (t) => {
      const seen = await page.evaluate(async (person) => {
        const url = "/dist/browser/app.js";
        const { browserHost, podApi } = (await import(url)) as AppBuild;
        const host = () =>
          browserHost({
            samples: { names: [person], at: new URL("/", location.href).href },
            store: true,
          });
        const allergens = (page: { entries: { name: string | null }[] }) =>
          page.entries.map(({ name }) => String(name)).sort();
        const first = podApi(host(), { sections: [] });
        let at = performance.now();
        const made = await first.makePod({ person });
        const listed = await first.entries({
          pod: person,
          kind: "allergy",
          status: "active",
        });
        const madeMs = performance.now() - at;
        const all = await first.entries({ pod: person, kind: "allergy" });
        const { kinds } = await first.counts({ pod: person });
        await first.close();
        const again = podApi(host(), { sections: [] });
        at = performance.now();
        const reopened = await again.entries({
          pod: person,
          kind: "allergy",
          status: "active",
        });
        const reopenMs = performance.now() - at;
        at = performance.now();
        await again.entries({ pod: person, kind: "allergy", status: "active" });
        const listMs = performance.now() - at;
        await again.close();
        return {
          made,
          allergens: allergens(all),
          active: allergens(listed),
          reopened: allergens(reopened),
          counted: kinds.length > 0,
          ms: { madeMs, reopenMs, listMs },
        };
      }, PERSON);
      const { ms, ...read } = seen;
      t.diagnostic(
        `copy, open and make the store, then list: ${ms.madeMs.toFixed(0)} ms; open again from the kept store, then list: ${ms.reopenMs.toFixed(0)} ms; list once open: ${ms.listMs.toFixed(1)} ms`,
      );
      // The peanut allergy Alex entered herself supplies no status (P16), so it is an allergy but not an active one.
      assert.deepEqual(read, {
        made: { pod: PERSON, loaded: true },
        allergens: ["Latex", "Peanuts", "Penicillin", "Sulfamethoxazole"],
        active: ["Latex", "Penicillin", "Sulfamethoxazole"],
        reopened: ["Latex", "Penicillin", "Sulfamethoxazole"],
        counted: true,
      });
    });

    it("lists her active allergies from the store while the engine is held back", async () => {
      // A second page of the same browser, which shares its IndexedDB, opens the pod the case above copied and kept.
      const held = await page.context().newPage();
      try {
        await held.route("**/web_bg.wasm", () => undefined);
        await held.goto(page.url());
        const active = await held.evaluate(async (person) => {
          const url = "/dist/browser/app.js";
          const { browserHost, podApi } = (await import(url)) as AppBuild;
          const api = podApi(
            browserHost({
              samples: {
                names: [person],
                at: new URL("/", location.href).href,
              },
              store: true,
            }),
            { sections: [] },
          );
          const { entries } = await api.entries({
            pod: person,
            kind: "allergy",
            status: "active",
          });
          return entries.map(({ name }) => String(name)).sort();
        }, PERSON);
        assert.deepEqual(active, ["Latex", "Penicillin", "Sulfamethoxazole"]);
      } finally {
        await held.close();
      }
    });

    it("makes her store again from the pod's files, on a fresh page, when no store was kept", async () => {
      const fresh = await page.context().newPage();
      try {
        await fresh.goto(page.url());
        const active = await fresh.evaluate(async (person) => {
          await new Promise((done, failed) => {
            const deleting = indexedDB.deleteDatabase(
              `cascade-store:${person}`,
            );
            deleting.onsuccess = done;
            deleting.onerror = failed;
          });
          const url = "/dist/browser/app.js";
          const { browserHost, podApi } = (await import(url)) as AppBuild;
          const api = podApi(
            browserHost({
              samples: {
                names: [person],
                at: new URL("/", location.href).href,
              },
              store: true,
            }),
            { sections: [] },
          );
          const { entries } = await api.entries({
            pod: person,
            kind: "allergy",
            status: "active",
          });
          await api.close();
          return entries.map(({ name }) => String(name)).sort();
        }, PERSON);
        assert.deepEqual(active, ["Latex", "Penicillin", "Sulfamethoxazole"]);
      } finally {
        await fresh.close();
      }
    });

    it("throws the `Refusal` it exports, the one the package's root build exports, for a pod it has not", async () => {
      const seen = await page.evaluate(async () => {
        const app = "/dist/browser/app.js";
        const root = "/dist/browser/index.js";
        const { browserHost, podApi, Refusal } = (await import(
          app
        )) as AppBuild;
        const { Refusal: rootRefusal } = (await import(root)) as Pick<
          AppBuild,
          "Refusal"
        >;
        const api = podApi(browserHost());
        try {
          await api.pod({ pod: "nobody" });
        } catch (error) {
          return Refusal === rootRefusal && error instanceof Refusal;
        }
        return "took it";
      });
      assert.equal(seen, true);
    });
  });
});
