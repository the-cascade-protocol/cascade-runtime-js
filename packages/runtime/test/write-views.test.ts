import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { writeViews } from "../src/dataset.js";
import { MemoryFiles } from "../src/files.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { type LocalVocabulary, localVocabulary } from "../src/node/runtime.js";
import { featurePod } from "../src/node/story-pod.js";
import { ROOT } from "./vocabulary.js";

const ARRIVALS = "runtime/arrivals.feature";
const FIRST_ARRIVAL =
  "each record's first arrival is its first version and a revision that follows none";

describe("Writing a pod's view files when asked · writeViews()", () => {
  let vocabulary: LocalVocabulary;
  let pod: MemoryFiles;
  let to: MemoryFiles;
  let written: string[];

  before(async () => {
    vocabulary = await localVocabulary(ROOT);
    pod = new MemoryFiles("https://pod.example/");
    const { steps, title } = await featurePod(vocabulary, ARRIVALS, pod, {
      example: FIRST_ARRIVAL,
    });
    const last = steps.at(-1);
    assert.ok(last, `${FIRST_ARRIVAL} performed no step`);
    to = new MemoryFiles("https://elsewhere.example/");
    written = await writeViews(
      pod,
      vocabulary.layout,
      vocabulary.build,
      vocabulary.config.lens,
      new OxigraphStore(),
      to,
      { title, at: last.step.when },
    );
  });

  it("writes a view for each kind of record the pod holds, at the path the layout gives it", async () => {
    const views = new Set(
      vocabulary.layout.views.flatMap(({ file }) => file ?? []),
    );
    assert.ok(written.length > 0, "no view was written");
    for (const path of written) {
      assert.ok(views.has(path), `${path} is no view of the layout`);
      assert.ok((await to.read(path)) !== undefined, `${path} was not written`);
    }
  });

  it("a build writes no view file and no labels into the pod, and its type index lists none", async () => {
    const built = vocabulary.layout.built.flatMap(({ file }) => file ?? []);
    for (const path of built)
      assert.equal(await pod.read(path), undefined, `the pod holds ${path}`);
    const index = await pod.read(vocabulary.layout.typeIndex);
    assert.ok(index !== undefined, "the pod holds no type index");
    assert.doesNotMatch(new TextDecoder().decode(index), /TypeRegistration/);
  });

  it("writes nothing into the pod", async () => {
    for (const path of written)
      assert.equal(await pod.read(path), undefined, `the pod holds ${path}`);
  });
});
