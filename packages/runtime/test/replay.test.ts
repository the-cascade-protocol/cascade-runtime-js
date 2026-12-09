import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { MemoryFiles, relative } from "../src/files.js";
import { FolderFiles } from "../src/node/folder-files.js";
import { localVocabulary } from "../src/node/runtime.js";
import { featurePod } from "../src/node/story-pod.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { AdapterError, type Adapter } from "../src/adapter.js";
import { importersNamed } from "../src/importers.js";
import { checkouts } from "../src/node/components.js";
import { iri, literal, RDF, type Triple } from "../src/rdf.js";
import { importing, PERFORMERS, replay, type Replayed } from "../src/replay.js";
import type { Step, Story } from "../src/story.js";
import { layout, ROOT, RUNTIME, vocabulary } from "./vocabulary.js";

const ADDRESS = "https://pod.example/";
const SUBJECT = "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53";
const text = (bytes: Uint8Array | undefined): string =>
  new TextDecoder().decode(bytes);

/** A story of the owner of the pod at `ADDRESS`, one step to each argument. */
const storyOf = (...steps: Step[]): Story => ({
  address: ADDRESS,
  subject: SUBJECT,
  steps,
});

const creation = (name: string, when: string): Step => ({
  name,
  when,
  happened: { kind: "creation" },
});

/** The options of a replay that every one of these stories shares, apart from its performers and its build. */
async function replaying(story: Story, pod: MemoryFiles) {
  return {
    runtime: RUNTIME,
    story,
    source: new MemoryFiles("https://vocabulary.example/"),
    vocabulary: await vocabulary(),
    folder: "",
    title: "",
    pod,
    layout: await layout(),
    newStore: () => new OxigraphStore(),
  };
}

/**
 * A story is a pod's address, its owner, and the dated steps that happened to it. `replay()` performs the steps in
 * order on a pod and returns what each wrote or why it was refused: a kit's story, a feature's example and an app's
 * demonstration pod are all made this way.
 */
// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("replay.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  describe("Replaying a story into a pod · replay(), PERFORMERS", () => {
    describe("replay(options)", () => {
      const pod = new MemoryFiles(ADDRESS);
      let replayed: Replayed;

      before(async () => {
        const story = storyOf(
          creation("create", "2026-02-01T08:00:00Z"),
          {
            name: "refused",
            when: "2026-02-01T08:30:00Z",
            happened: { kind: "entry", file: "entry.ttl" },
          },
          {
            name: "export",
            when: "2026-02-02T08:00:00Z",
            happened: { kind: "import", export: "e", converted: "c" },
          },
        );
        replayed = await replay({
          ...(await replaying(story, pod)),
          performers: {
            creation: PERFORMERS.creation,
            entry: (pod, step, { time }) => {
              time.begin(step.when);
              return pod.enter({
                bytes: new TextEncoder().encode(
                  `@prefix prov: <http://www.w3.org/ns/prov#> .
            <urn:uuid:1e6c3a8d-5f27-4b90-9d4e-a7b2c8f0e513> a prov:Activity .
            <urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
            <urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
              <https://ns.cascadeprotocol.org/cascade#patient> <${SUBJECT}> .
            <urn:cascade:zz-version> prov:specializationOf <urn:cascade:no-draft> .`,
                ),
                base: ADDRESS,
                name: "entry.ttl",
              });
            },
          },
        });
      });

      it("returns a refused step with the sentence refusing it and no file written", () => {
        const [, refused] = replayed.steps;
        assert.deepEqual(
          [refused?.step.name, refused?.wrote.length, refused?.refused],
          [
            "refused",
            0,
            "entry.ttl: urn:cascade:zz-version is the version of no draft",
          ],
        );
      });

      it("leaves the pod holding only the files the steps before a refused one wrote", async () => {
        const [created] = replayed.steps;
        assert.equal(created?.wrote.length, 3);
        assert.equal(created?.refused, undefined);
        assert.deepEqual(
          await pod.list(""),
          [...(created?.wrote ?? [])].sort(),
        );
      });

      it("tries the step after a refused one", () => {
        assert.equal(replayed.stopped?.step.name, "export");
      });

      it("stops at a step whose kind, here an import, it is given no performer for, naming the kind in `stopped.why`", () => {
        assert.match(replayed.stopped?.why ?? "", /kind import/);
      });

      it("returns only the steps it performed before it stopped", () => {
        assert.deepEqual(
          replayed.steps.map(({ step }) => step.name),
          ["create", "refused"],
        );
      });
    });

    describe("given a build", () => {
      const seen: string[] = [];
      const derivedPod = new MemoryFiles(ADDRESS);
      const viewPod = new MemoryFiles(ADDRESS);
      let replayed: Replayed;
      let viewFile: string;
      let viewTriples: Triple[];

      before(async () => {
        replayed = await replay({
          ...(await replaying(
            storyOf(
              creation("create", "2026-02-01T08:00:00Z"),
              creation("later", "2026-02-02T08:00:00Z"),
            ),
            derivedPod,
          )),
          build: {
            lens: "everyday",
            derive: (_store, lens, { at }) => {
              seen.push(`${lens} ${at}`);
              return Promise.resolve(
                new Map([
                  [
                    "clinical/built.ttl",
                    [[iri(ADDRESS), iri(`${RDF}value`), literal(at)]] as const,
                  ],
                ]),
              );
            },
          },
        });

        [{ file: viewFile = "" } = {}] = (await layout()).views;
        const view = ADDRESS + viewFile;
        viewTriples = [
          [iri(view), iri(`${RDF}type`), iri("urn:example:View")],
          [iri(`${view}#entry`), iri(`${RDF}value`), iri(`${view}#entry`)],
        ];
        await replay({
          ...(await replaying(
            storyOf(creation("create", "2026-02-01T08:00:00Z")),
            viewPod,
          )),
          build: {
            lens: "everyday",
            derive: () => Promise.resolve(new Map([[viewFile, viewTriples]])),
          },
        });
      });

      it("derives once after each step, with the build's lens, as of the step's time", () => {
        assert.deepEqual(seen, [
          "everyday 2026-02-01T08:00:00Z",
          "everyday 2026-02-02T08:00:00Z",
        ]);
      });

      it("leaves a file the build writes out of every step's `wrote`", () => {
        assert.ok(
          !replayed.steps.some(({ wrote }) =>
            wrote.includes("clinical/built.ttl"),
          ),
        );
      });

      it("leaves a built file as the derivation after the last step gives it", async () => {
        const built = await new OxigraphStore().parse(
          (await derivedPod.read("clinical/built.ttl")) ?? new Uint8Array(),
          ADDRESS,
        );
        assert.deepEqual(
          built.map(([, , value]) => value),
          [literal("2026-02-02T08:00:00Z")],
        );
      });

      /**
       * No check of a kit reads the bytes a replay put in the pod: check 5 writes each view again from its triples
       * (`podAddressesIn` over `builtFileBytes`), so these two leaves are where those bytes are read.
       * @rule runtime/the-kit.feature Check 5
       */
      it("writes a view with no pod address in its bytes", async () => {
        assert.ok(
          !text(await viewPod.read(viewFile)).includes(ADDRESS),
          "the view's bytes name the pod's address",
        );
      });

      it("writes a view that parses, against its own address, to the triples derived", async () => {
        const lines = (triples: readonly Triple[]) =>
          triples
            .map((triple) => triple.map(({ value }) => value).join(" "))
            .sort();
        assert.deepEqual(
          lines(
            await new OxigraphStore().parse(
              (await viewPod.read(viewFile)) ?? new Uint8Array(),
              ADDRESS + viewFile,
            ),
          ),
          lines(viewTriples),
        );
      });
    });

    /**
     * Finn's example of A21: one pull of a hospital (a bundle.json and a
     * pull.json through the FHIR pull importer and the fhir-r4 adapter, holding allergies, an organization and a lab
     * result), and nothing else: no tables, no matcher, no finding named by the import's random name.
     */
    const ARRIVALS = "runtime/arrivals.feature";
    const A_PULL =
      "a pulled lab result's version is attributed to the organization its performer names";
    const THE_PULL = "hospital-pull-with-a-lab";
    const FINN = "runtime/scripted-input/finn";
    const FINNS = `${FINN}/bridge/`;

    /** The vocabulary with every file whose path starts as `hidden` does gone. */
    function without(
      local: Awaited<ReturnType<typeof localVocabulary>>,
      hidden: string,
    ): typeof local {
      class Hiding extends FolderFiles {
        override read(path: string): Promise<Uint8Array | undefined> {
          return relative(this, path).startsWith(hidden)
            ? Promise.resolve(undefined)
            : super.read(path);
        }
        override async list(folder: string): Promise<string[]> {
          return (await super.list(folder)).filter(
            (path) => !path.startsWith(hidden),
          );
        }
      }
      return {
        ...local,
        files: new Hiding(local.files.folder, local.files.iri),
      };
    }

    /**
     * An import step reads the converted output its person saves in the step's own `bridge/<step>/` folder, and converts its
     * download with the adapters where that folder holds nothing. Finn saves the output of three hand-made failure inputs
     * that no adapter produces, and of no other step.
     * @rule runtime/the-kit.feature Check 3
     */
    describe("given a person who saves the converted output of some import steps and not of the one replayed", () => {
      let replayed: Replayed["steps"];

      before(async () => {
        ({ steps: replayed } = await featurePod(
          without(await localVocabulary(ROOT), `${FINNS}${THE_PULL}/`),
          ARRIVALS,
          new MemoryFiles(ADDRESS),
          { example: A_PULL },
        ));
      });

      it("converts that step's download and writes what it holds", () => {
        const pulled = replayed.find(({ step }) => step.name === THE_PULL);
        assert.equal(pulled?.refused, undefined);
        assert.ok((pulled?.wrote.length ?? 0) > 0, "the pull wrote files");
      });
    });

    describe("given a step whose own folder saves a hand-made graph", () => {
      it("reads that graph, never asking the adapters", async () => {
        const { steps } = await featurePod(
          await localVocabulary(ROOT),
          ARRIVALS,
          new MemoryFiles(ADDRESS),
          {
            example:
              "a Bridge graph holding a statement about nothing the pod files",
            adapters: () =>
              Promise.reject(new Error("the adapters were asked")),
          },
        );
        const stray = steps.find(({ step }) => step.name === "stray-statement");
        assert.match(
          stray?.refused ?? "",
          /AllergyIntolerance-stray\.json's graph holds a statement about no record/,
        );
      });
    });

    /**
     * A conversion the replay makes is kept where the kit would save it, for the kit's checks to read as the step's converted
     * output. A document its only adapter does not accept is converted all the same, and the step refused: that conversion
     * is no output of the step, so none is kept.
     */
    describe("given a download its only adapter does not read", () => {
      let refused: string | undefined;
      let kept: MemoryFiles;

      before(async () => {
        const local = await localVocabulary(ROOT);
        const source = new MemoryFiles("https://vocabulary.example/");
        const cda = await local.files.read(`${FINN}/downloads/not-a-ccda.xml`);
        assert.ok(cda !== undefined);
        await source.write("s/downloads/not-a-ccda.xml", cda);
        kept = new MemoryFiles(source.iri);
        const declining: Adapter = {
          accepts: () => Promise.resolve(false),
          convert: () =>
            Promise.reject(new AdapterError("document", "it is not read")),
          free: () => Promise.resolve(),
        };
        const replayed = await replay({
          ...(await replaying(
            storyOf(creation("create", "2026-06-01T09:00:00Z"), {
              name: "cda",
              when: "2026-06-04T11:00:00Z",
              happened: {
                kind: "import",
                export: "downloads/not-a-ccda.xml",
                converted: "bridge/cda",
              },
            }),
            new MemoryFiles(ADDRESS),
          )),
          source,
          folder: "s",
          importers: importersNamed((await checkouts(ROOT)).config.importers),
          performers: {
            ...PERFORMERS,
            import: importing(() => Promise.resolve(() => [declining]), kept),
          },
        });
        refused = replayed.steps.find(
          ({ step }) => step.name === "cda",
        )?.refused;
      });

      it("refuses the step and keeps no conversion of it", async () => {
        assert.match(refused ?? "", /no adapter of .* accepts it/);
        assert.deepEqual(await kept.list(""), []);
      });
    });
  });
});
