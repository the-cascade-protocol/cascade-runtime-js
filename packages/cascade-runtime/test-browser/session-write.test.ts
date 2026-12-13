// A session's write in the packed package's browser build, opened over IndexedDB in Chromium: `npm run build:package`,
// then `npm run test:pod-browser`. The check that holds a body to the vocabulary's schema loads Ajv, which the bundle
// carries as a module with a default export only.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { PACKAGE, serving } from "./serving.js";

describe("Writing on a session in a browser · pod.session(), session.write.enter(), session.import()", () => {
  let server: Server;
  let browser: Browser;
  let page: Page;

  before(async () => {
    assert.ok(
      existsSync(join(PACKAGE, "dist", "browser", "index.js")),
      `${PACKAGE} holds no packed browser build: run npm run build:package`,
    );
    server = await serving();
    browser = await chromium.launch();
    page = await browser.newPage();
    const { port } = server.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${port}/`);
  });

  after(async () => {
    await browser?.close();
    server?.close();
  });

  describe("given a pod opened with an app", () => {
    it("takes an enter and an import of a small pull, each body held to its schema", async () => {
      const seen = await page.evaluate(async () => {
        const url = "/dist/browser/index.js";
        const { openPod, deletePod } = (await import(url)) as {
          openPod(
            name: string,
            options: { app: { name: string; version: string } },
          ): Promise<{
            subject: string;
            session(who: { requestingPerson: string | null }): Promise<{
              write: { enter(body: object): Promise<object> };
              import(
                files: ReadonlyMap<string, Uint8Array>,
                options?: object,
              ): Promise<object>;
            }>;
            close(): Promise<void>;
          }>;
          deletePod(name: string): Promise<void>;
        };
        const name = "write-on-a-session-in-a-browser";
        const pod = await openPod(name, {
          app: { name: "example-health", version: "0.9.0" },
        });
        const session = await pod.session({ requestingPerson: pod.subject });
        const thrown = async (call: () => Promise<object>) => {
          try {
            return await call();
          } catch (error) {
            return `${(error as Error).name}: ${(error as Error).message}`;
          }
        };
        const entered = await thrown(() =>
          session.write.enter({
            id: `urn:uuid:${crypto.randomUUID()}`,
            records: [
              {
                kind: "medication",
                fields: {
                  drugName: "Loratadine 10 MG Oral Tablet",
                  prescribedOrReported: "reportedUse",
                },
              },
            ],
          }),
        );
        const bytes = (value: object): Uint8Array =>
          new TextEncoder().encode(JSON.stringify(value));
        const imported = await thrown(() =>
          session.import(
            new Map([
              [
                "pull/pull.json",
                bytes({
                  fhirBase: "https://fhir.example-hospital.invalid/r4",
                  patient: "p1",
                  source: "Example Hospital",
                  retrievedAt: "2026-11-01T09:00:00Z",
                }),
              ],
              [
                "pull/bundle.json",
                bytes({
                  resourceType: "Bundle",
                  type: "collection",
                  entry: [
                    {
                      resource: {
                        resourceType: "Patient",
                        id: "p1",
                        name: [{ family: "Example", given: ["Ada"] }],
                      },
                    },
                    {
                      resource: {
                        resourceType: "AllergyIntolerance",
                        id: "a1",
                        code: { text: "Peanuts" },
                        patient: { reference: "Patient/p1" },
                      },
                    },
                  ],
                }),
              ],
            ]),
          ),
        );
        await pod.close();
        await deletePod(name);
        return { entered, imported };
      });
      assert.ok("records" in (seen.entered as object), String(seen.entered));
      const imported = seen.imported as {
        activity?: string;
        wrote?: string[];
      };
      assert.equal(typeof imported.activity, "string", String(imported));
      assert.ok((imported.wrote ?? []).length > 0, JSON.stringify(imported));
    });
  });
});
