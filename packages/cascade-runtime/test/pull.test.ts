import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { loadHospital } from "@the-cascade-protocol/sandbox/node";
import { probing, type Seen } from "@cascade-runtime/runtime/probe";
import {
  type Done,
  type Imported,
  openPod,
  type Pod,
  type Pull,
  pullFiles,
  type Row,
  type ExportSource,
} from "cascade-runtime";
import { importClaimingEveryProfile } from "./claiming.js";
import { pulled } from "./hospitals.js";
import { profileOf, syntheticPull, syntheticPulls } from "./import-bench.js";
import {
  atServer,
  FIRST_SCREEN,
  folderFingerprint,
  importedAsTheApp,
  inputOf,
  LARGE,
  loadDataset,
  oneMoreBundle,
  openedAt,
  pinClock,
  pullOf,
} from "./perf-report.js";

const HYPERTENSION = "http://snomed.info/id/59621000";

/** The SHA-256 of every file under the folder, by its path in it. */
async function hashed(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(
      path.slice(folder.length),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  return files;
}

/** A clock stopped at the time, whose milliseconds end in zeros, as a stored `xsd:dateTime` drops them. */
function stopped(time: string): { now: () => Date } {
  return { now: () => new Date(time) };
}

/**
 * `pullFiles` saves a pull as files, which `pod.look()` and `pod.import()` take as they take an export. Pulls from two
 * hospitals land in one pod, where the matcher joins the records both hold. The files themselves, and the pulls
 * `pullFiles` refuses, are on the fhir-pull page, under "Saving a pull as files" and "Refusing a pull an import cannot
 * state".
 * @rule runtime/arrivals.feature A11
 * @rule runtime/arrivals.feature A1
 * @rule runtime/matcher.feature M14
 */
// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("pull.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  describe("Bringing a pull into a pod · pullFiles(), pod.look(), pod.import()", () => {
    let north: Pull;
    let looked: readonly ExportSource[];
    let imported: Done[];
    let conditions: Row[];
    let again: Done;
    let pod: Pod;
    let folder: string;

    /** Every step in order, once: a leaf run alone must find what the ones before it did. */
    before(async () => {
      north = (
        await pulled(
          await loadHospital("cascade-north"),
          "pt-1001",
          stopped("2026-10-07T08:04:46.170Z"),
        )
      ).pull;
      const south = (
        await pulled(
          await loadHospital("cascade-south"),
          "s-48213",
          stopped("2026-10-07T08:05:00.000Z"),
        )
      ).pull;
      pod = await openPod();
      folder = await mkdtemp(join(tmpdir(), "cascade-pull-"));

      looked = await pod.look(pullFiles(north, "north"));
      imported = [];
      for (const [one, name] of [
        [north, "north"],
        [south, "south"],
      ] as const)
        imported.push(
          await importClaimingEveryProfile(pod, pullFiles(one, name)),
        );
      conditions = await pod.ask("pod/My active conditions");

      for (const [path, bytes] of pullFiles(north, "north")) {
        await mkdir(dirname(join(folder, path)), { recursive: true });
        await writeFile(join(folder, path), bytes);
      }
      again = await pod.import(join(folder, "north"));
    });

    after(async () => {
      await pod.close();
      await rm(folder, { recursive: true, force: true });
    });

    describe("pod.look(files)", () => {
      it("returns one source for a pull's files: the hospital's name, its FHIR base as `server`, and the pull's `retrievedAt` in `received`", () => {
        assert.equal(looked.length, 1);
        assert.equal(looked[0]?.name, north.source);
        assert.equal(looked[0]?.server, north.fhirBase);
        assert.deepEqual(looked[0]?.received, [north.retrievedAt]);
      });
    });

    describe("given one person's pulls from two hospitals, each imported and claimed", () => {
      it("stores both, with neither import `refused`", () => {
        for (const [at, done] of imported.entries()) {
          assert.equal(done.refused, undefined, `import ${at}`);
          assert.ok(done.wrote.length > 0, `import ${at} wrote nothing`);
        }
      });

      it("shows a condition both hospitals hold as one row of `pod/My active conditions`, made of two records", () => {
        const hypertension = conditions.filter(
          ({ conditionCode }) => conditionCode === HYPERTENSION,
        );
        assert.equal(hypertension.length, 1);
        assert.equal(hypertension[0]?.records, "2");
      });
    });

    describe("given a pull the pod already holds, saved to a folder", () => {
      it("writes nothing when it is imported again from the folder's path", () => {
        assert.equal(again.refused, undefined);
        assert.deepEqual(again.wrote, []);
        assert.equal(again.activity, undefined);
      });
    });

    describe("given a pull a pod kept in a folder holds, imported again after the pod is opened again", () => {
      let held: Imported;
      let seen: Seen;
      let first: Seen;
      let filesBefore: Map<string, string>;
      let filesAfter: Map<string, string>;
      let rowsBefore: Row[];
      let rowsAfter: Row[];

      before(async () => {
        const kept = await mkdtemp(join(tmpdir(), "cascade-held-"));
        try {
          let podHere = await openPod(kept);
          ({ seen: first } = await probing(() =>
            importClaimingEveryProfile(podHere, pullFiles(north, "north")),
          ));
          rowsBefore = await podHere.ask("pod/My active conditions");
          await podHere.close();
          filesBefore = await hashed(kept);
          // Opened again and asked nothing yet, so no build is kept for the import to read.
          podHere = await openPod(kept);
          ({ result: held, seen } = await probing(() =>
            podHere.import(pullFiles(north, "north")),
          ));
          filesAfter = await hashed(kept);
          rowsAfter = await podHere.ask("pod/My active conditions");
          await podHere.close();
        } finally {
          await rm(kept, { recursive: true, force: true });
        }
      });

      it("files no activity and runs no matcher, writing nothing", () => {
        assert.equal(held.refused, undefined);
        assert.deepEqual(held.wrote, []);
        assert.equal(held.activity, undefined);
        assert.equal(held.matched, undefined);
      });

      it("performs no step: it reads none of the pod's revisions or its kept build, loads no adapter, rebuilds nothing and asks no matcher", () => {
        // The pod's first import makes these spans, so a span renamed in the source cannot make the absence below pass.
        for (const name of [
          "arrivals.revisionsOf",
          "core-pod.import.adapters",
          "arrivals.convert",
          "matcher.of",
          "core-pod.step.rebuild:import",
        ])
          assert.ok((first.spans.get(name)?.calls ?? 0) > 0, name);
        for (const name of [
          "arrivals.revisionsOf",
          "core-pod.import.adapters",
          "arrivals.convert",
          "kept.readBack",
          "kept.whole",
          "pod.match",
          "matcher.of",
        ])
          assert.equal(seen.spans.get(name)?.calls ?? 0, 0, name);
        assert.deepEqual(
          [...seen.spans.keys()].filter((name) =>
            name.startsWith("core-pod.step.rebuild"),
          ),
          [],
        );
      });

      it("converts the pull on its first import without asking the one adapter of its media type whether it accepts it", () => {
        assert.equal(first.spans.get("arrivals.accepting")?.calls ?? 0, 0);
      });

      it("leaves every file of the pod as it was, and the same rows for a later question", () => {
        assert.ok(filesBefore.size > 0);
        assert.deepEqual(filesAfter, filesBefore);
        assert.deepEqual(rowsAfter, rowsBefore);
        assert.ok(rowsBefore.length > 0);
      });
    });

    describe("given a process whose clock is pinned", () => {
      it("writes the same pod from the same record on two runs, which a clock left running does not", async () => {
        const claimProfiles = await profileOf("first");
        const folder = await mkdtemp(join(tmpdir(), "pinned-"));
        try {
          const imported = async (name: string) => {
            const pod = await openedAt(join(folder, name, "pod"), false);
            // Not matched: a matcher run after the About would hash the About's random blank-node labels into its snapshot's set hash, which the fingerprint's mask does not see.
            await pod.import(syntheticPull(20), {
              claimProfiles,
              match: false,
            });
            await pod.close();
            return folderFingerprint(join(folder, name, "pod"));
          };
          const unpin = pinClock();
          let a, b;
          try {
            a = await imported("pinned-1");
            unpin();
            const unpinAgain = pinClock();
            b = await imported("pinned-2");
            unpinAgain();
          } finally {
            unpin();
          }
          assert.ok(a.files > 20, "files written");
          assert.deepEqual(a, b);
          const running = await imported("running-1");
          assert.notEqual(running.sha256, (await imported("running-2")).sha256);
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
      });
    });

    describe("given the same pull imported into two pods, one probed, one not", () => {
      it("holds the same triples, the probe running the views one at a time and a plain import running them together", async () => {
        const profiles = await profileOf("first");
        const imported = async (probed: boolean) => {
          const folder = await mkdtemp(join(tmpdir(), "import-probed-"));
          const pod = await openPod(folder);
          try {
            const pull = () =>
              pod.import(syntheticPull(40, { hospital: "first" }), {
                claimProfiles: profiles,
              });
            if (probed) await probing(pull);
            else await pull();
            return (await pod.ask("record/Which entry shows it"))
              .map((row) =>
                JSON.stringify([
                  row.recordLabel,
                  row.entryLabel,
                  String(row.view).split("/").at(-1),
                ]),
              )
              .sort();
          } finally {
            await pod.close();
            await rm(folder, { recursive: true, force: true });
          }
        };
        const plain = await imported(false);
        assert.ok(plain.length > 0);
        assert.deepEqual(await imported(true), plain);
      });
    });

    describe("given a pull of 200 resources imported as the app imports it", () => {
      it("rebuilds the pod twice, once for the import and the judgment that claims its patient and once after the matcher's run, not after each of the three steps", async () => {
        const claimProfiles = await profileOf("first");
        const pod = await openPod();
        try {
          const { seen } = await probing(async () => {
            for (const pull of syntheticPulls(200, { hospital: "first" }))
              await pod.import(pull, { claimProfiles });
          });
          assert.deepEqual(
            [...seen.spans]
              .filter(([name]) => name.startsWith("core-pod.step.rebuild:"))
              .map(([name, { calls }]): [string, number] => [name, calls])
              .sort(([a], [b]) => (a < b ? -1 : 1)),
            [
              ["core-pod.step.rebuild:import+judge", 1],
              ["core-pod.step.rebuild:match", 1],
            ],
          );
        } finally {
          await pod.close();
        }
      });
    });

    describe("given the record of a Synthea patient, imported as the person's own", () => {
      it("shows the person's results when the owner claims the profile the import names, where an import that claims none shows nothing", async () => {
        const data = await loadDataset("synthea-10y");
        const bundle = data.bundle as {
          entry: { resource: { resourceType: string } }[];
        };
        const few = {
          resourceType: "Bundle",
          type: "collection",
          entry: [
            ...bundle.entry.filter(
              ({ resource }) => resource.resourceType === "Patient",
            ),
            ...bundle.entry
              .filter(({ resource }) => resource.resourceType === "Observation")
              .slice(0, 3),
          ],
        };
        const results = async (claiming: boolean) => {
          const pod = await openPod();
          try {
            const pull = pullOf(data, few);
            if (claiming) await importedAsTheApp(pod, pull);
            else await pod.import(pull);
            return (await pod.ask("pod/My lab results")).length;
          } finally {
            await pod.close();
          }
        };
        assert.equal(
          await results(false),
          0,
          "a record about no one known to be the subject is left out",
        );
        assert.ok((await results(true)) > 0, "claimed, its results are shown");
      });
    });

    describe("given the lifetime record of a Synthea patient, whose Bundle names its entries urn:uuid:, imported as a hospital's pull is", () => {
      it("writes a handful of files for one entry more, where a record named from the document is named again whole", async () => {
        const data = await loadDataset(LARGE);
        const some = {
          ...(data.bundle as { entry: object[] }),
          entry: (data.bundle as { entry: object[] }).entry.slice(0, 300),
        };
        const pod = await openPod();
        try {
          await importedAsTheApp(pod, pullOf(data, some));
          const more = await importedAsTheApp(
            pod,
            pullOf(data, oneMoreBundle(some).bundle),
          );
          assert.ok(
            more.wrote.length <= 12,
            `one entry more wrote ${more.wrote.length} files`,
          );
        } finally {
          await pod.close();
        }
      });

      interface Source {
        entry: {
          fullUrl: string;
          resource: { resourceType: string; id: string };
        }[];
      }
      const BASE = "https://synthea.demo.invalid/fhir";
      /** The first 300 entries of the Bundle as the adapter commits it, with the urn:uuid: names it was generated with. */
      const generated = async (): Promise<Source> => {
        const whole = JSON.parse(
          new TextDecoder().decode(
            gunzipSync(await readFile((await inputOf(LARGE)).path)),
          ),
        ) as Source;
        return { ...whole, entry: whole.entry.slice(0, 300) };
      };

      it("keeps every question's rows: as many records, and as many rows of each question the first screen asks, as the Bundle with the names it was generated with", async () => {
        const was = await generated();
        const now = atServer(structuredClone(was), BASE);
        const patient = (was.entry[0] as Source["entry"][number]).resource.id;
        const shown = async (bundle: object) => {
          const pod = await openPod();
          try {
            await importedAsTheApp(
              pod,
              pullOf(
                { fhirBase: BASE, patient } as Awaited<
                  ReturnType<typeof loadDataset>
                >,
                bundle,
              ),
            );
            const rows = new Map<string, Awaited<ReturnType<typeof pod.ask>>>();
            for (const question of FIRST_SCREEN)
              rows.set(question, await pod.ask(question));
            return rows;
          } finally {
            await pod.close();
          }
        };
        const [before, after] = [await shown(was), await shown(now)];
        assert.ok((before.get("pod/My lab results") ?? []).length > 0);
        assert.deepEqual(
          [...after].map(([question, rows]) => [question, rows.length]),
          [...before].map(([question, rows]) => [question, rows.length]),
        );
        const records = (rows: typeof before) =>
          new Set(
            (rows.get("entry/Where it came from") ?? []).map(
              ({ record }) => record,
            ),
          ).size;
        assert.equal(records(after), records(before));
        // The columns that name something of the pod or the source (an entry, a record, a source address) are what naming changes.
        const kept = (rows: typeof before, question: string) =>
          (rows.get(question) ?? [])
            .map((row) =>
              JSON.stringify(
                Object.entries(row).filter(
                  ([, value]) =>
                    !/pod:\/\/|urn:uuid:|ni:\/\/\/|synthea\.demo/.test(
                      JSON.stringify(value),
                    ),
                ),
              ),
            )
            .sort();
        for (const question of [
          "pod/My lab results",
          "pod/My immunizations",
          "pod/My medication history",
        ])
          assert.deepEqual(
            kept(after, question),
            kept(before, question),
            question,
          );
      });
    });
  });
});
