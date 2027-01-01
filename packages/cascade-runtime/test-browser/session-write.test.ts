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
    it("takes an enter and an import of a small pull, each body held to its schema, the import waits for a paint after each part it tells, and a read says while a match is owed", async () => {
      const seen = await page.evaluate(async () => {
        const url = "/dist/browser/index.js";
        const { openPod, deletePod, readPod } = (await import(url)) as {
          openPod(
            name: string,
            options: { app: { name: string; version: string } },
          ): Promise<{
            subject: string;
            session(who: { requestingPerson: string | null }): Promise<{
              write: {
                enter(body: object): Promise<object>;
                judge(body: object): Promise<object>;
              };
              import(
                files: ReadonlyMap<string, Uint8Array>,
                options?: object,
              ): Promise<object>;
            }>;
            store: {
              review(): { answers?: { isMe?: object } }[];
              matchOwed(): boolean;
            };
            match(activity?: string): Promise<object>;
            close(): Promise<void>;
          }>;
          readPod(
            pod: object,
            asks: readonly object[],
          ): Promise<{ matchOwed: boolean }>;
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
        // Each part the import tells, with the animation frames requested by the time it is told: the import asks for
        // a frame after each part, so one is requested between one part and the next.
        let frames = 0;
        const request = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (callback) => {
          frames += 1;
          return request(callback);
        };
        const told: { part: string; frames: number }[] = [];
        const pull = (hospital: string, allergy: string, name: string) =>
          new Map([
            [
              "pull/pull.json",
              bytes({
                fhirBase: `https://fhir.${hospital}.invalid/r4`,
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
                      id: allergy,
                      code: { text: name },
                      patient: { reference: "Patient/p1" },
                    },
                  },
                ],
              }),
            ],
          ]);
        const imported = await thrown(() =>
          session.import(pull("example-hospital", "a1", "Peanuts"), {
            onProgress: ({ part }: { part: string }) =>
              void told.push({ part, frames }),
          }),
        );
        // Another hospital's pull, claimed and not matched: read before its match and after.
        const second = (await session.import(
          pull("second-hospital", "a2", "Penicillin"),
          { match: false },
        )) as { activity?: string };
        for (const { answers } of pod.store.review())
          if (answers?.isMe !== undefined)
            await session.write.judge({
              id: `urn:uuid:${crypto.randomUUID()}`,
              ...answers.isMe,
            });
        const owed = async () =>
          (await readPod(pod, [{ read: "counts" }])).matchOwed;
        const unmatched = await owed();
        await pod.match(second.activity);
        const matched = await owed();
        await pod.close();
        // Opened again from its kept store: nothing says whether the tables changed until the engine has opened it.
        const again = await openPod(name, {
          app: { name: "example-health", version: "0.9.0" },
        });
        const early = again.store;
        const drawn = early.matchOwed();
        const read = (await readPod(again, [{ read: "counts" }])).matchOwed;
        const opened = [early.matchOwed(), again.store.matchOwed()];
        await again.close();
        await deletePod(name);
        return {
          entered,
          imported,
          told,
          second,
          owed: { unmatched, matched },
          reopened: { drawn, read, opened },
        };
      });
      assert.ok("records" in (seen.entered as object), String(seen.entered));
      const imported = seen.imported as {
        activity?: string;
        wrote?: string[];
      };
      assert.equal(typeof imported.activity, "string", String(imported));
      assert.ok((imported.wrote ?? []).length > 0, JSON.stringify(imported));
      assert.ok(seen.told.length > 1, JSON.stringify(seen.told));
      assert.deepEqual(
        seen.told.filter(
          ({ frames }, at, all) => frames === all[at - 1]?.frames,
        ),
        [],
        "a part told with no frame painted since the one before",
      );
      assert.equal(
        typeof seen.second.activity,
        "string",
        JSON.stringify(seen.second),
      );
      assert.deepEqual(seen.owed, { unmatched: true, matched: false });
      assert.deepEqual(seen.reopened, {
        drawn: true,
        read: false,
        opened: [false, false],
      });
    });
  });

  describe("given an encrypted pod that lost the mark of its last commit", () => {
    it("names the mark in the check and in the refusal, opens when that is accepted, saying the newest changes may be missing, and then as before; and the check of a name with no pod makes none", async () => {
      const seen = await page.evaluate(async () => {
        const url = "/dist/browser/index.js";
        interface Harmed {
          readonly path: string;
          readonly kind: string;
          readonly why: string;
        }
        const { openPod, checkPod, deletePod } = (await import(url)) as {
          openPod(
            name: string,
            options: { secret: string; acceptMissingMark?: boolean },
          ): Promise<{ newestMayBeMissing: boolean; close(): Promise<void> }>;
          checkPod(
            name: string,
            opening: { secret: string },
          ): Promise<readonly Harmed[]>;
          deletePod(name: string): Promise<void>;
        };
        const name = "encrypted-with-no-mark";
        const secret = "abacus abdomen abdominal abide abiding zoom";
        const opened = async (acceptMissingMark: boolean) => {
          try {
            const pod = await openPod(name, { secret, acceptMissingMark });
            const { newestMayBeMissing } = pod;
            await pod.close();
            return newestMayBeMissing;
          } catch (error) {
            return (error as { harmed?: readonly Harmed[] }).harmed;
          }
        };
        /** Deletes the smallest file under `sealed/`, which is the mark: a sealed number. */
        const lost = async () => {
          const opening = indexedDB.open(`cascade-pod:${name}`);
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            opening.onsuccess = () => resolve(opening.result);
            opening.onerror = () => reject(opening.error);
          });
          const files = database
            .transaction("files", "readwrite")
            .objectStore("files");
          const sizes = new Map<string, number>();
          await new Promise<void>((resolve, reject) => {
            const reading = files.openCursor();
            reading.onerror = () => reject(reading.error);
            reading.onsuccess = () => {
              const cursor = reading.result;
              if (cursor === null) return resolve();
              const path = String(cursor.key);
              if (/^sealed\/[0-9a-f]{2}\//.test(path))
                sizes.set(path, (cursor.value as Uint8Array).byteLength);
              cursor.continue();
            };
          });
          const [mark = ""] = [...sizes.keys()].sort(
            (one, other) => (sizes.get(one) ?? 0) - (sizes.get(other) ?? 0),
          );
          await new Promise<void>((resolve, reject) => {
            const deleting = files.delete(mark);
            deleting.onsuccess = () => resolve();
            deleting.onerror = () => reject(deleting.error);
          });
          database.close();
          return mark;
        };
        try {
          const made = await opened(false);
          const whole = await checkPod(name, { secret });
          const mark = await lost();
          const harmed = await checkPod(name, { secret });
          const answers = [
            await opened(false),
            await opened(true),
            await opened(false),
          ];
          const none = await checkPod("no-such-pod", { secret }).then(
            () => "checked",
            (error: unknown) => (error as { outcome?: string }).outcome,
          );
          const names = (await indexedDB.databases()).map((each) => each.name);
          return {
            made,
            whole,
            mark,
            harmed,
            answers,
            none,
            makes: names.includes("cascade-pod:no-such-pod"),
          };
        } finally {
          await deletePod(name);
        }
      });
      const harmed = [{ path: seen.mark, kind: "mark", why: "missing" }];
      assert.deepEqual(seen, {
        made: false,
        whole: [],
        mark: seen.mark,
        harmed,
        answers: [harmed, true, false],
        none: "not encrypted",
        makes: false,
      });
    });
  });
});
