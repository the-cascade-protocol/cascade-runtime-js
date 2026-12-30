import assert from "node:assert/strict";
import {
  type AdaptersOf,
  CorePod,
  type Files,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  StoryTime,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { newPodStore, PodIndex } from "../src/node.js";
import { ownerAbout } from "./claims.js";
import { vocabulary } from "./fixtures.js";

// Priya's kit (the vocabulary's conformance/priya-natarajan) imported into a pod, its files taken into the store as
// each import writes them, and each import reading what the pod holds from that store.

const ADDRESS = "https://pod.example/";
const SUBJECT = "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70";

const DOWNLOADS = "conformance/priya-natarajan/scripted-input/priya/downloads/";

/** A pod of Priya's, with nothing imported yet, and its store. */
export async function priyasPod() {
  const files = new MemoryFiles(ADDRESS);
  const time = new StoryTime();
  const taken: WrittenFile[] = [];
  const index = new PodIndex(newPodStore(), files, ADDRESS);
  const pod = new CorePod({
    runtime: await thisRuntime(),
    pod: files,
    address: ADDRESS,
    subject: SUBJECT,
    title: "",
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    newStore: () => new OxigraphStore(),
    time,
    importers: importersNamed(vocabulary.config.importers),
    references: () => Promise.reject(new Error("an import reads no table")),
    keptStore: async () => ({
      held: index.held,
      written: (files) => {
        taken.push(...files);
        return Promise.resolve();
      },
    }),
  });
  const claimed = new Set<string>();
  /**
   * Imports the export or download named at `when`, one of the kit's unless it is read `from` elsewhere, and takes what
   * it wrote into the store: what the import did, and what taking its files took.
   */
  const imported = async (
    folder: string,
    when: string,
    from?: { readonly source: Files; readonly adapters: AdaptersOf },
  ) => {
    time.begin(when);
    const done = await pod.import(
      from?.source ?? vocabulary.files,
      from === undefined ? DOWNLOADS + folder : folder,
      from === undefined
        ? adaptersOfCheckouts
        : () => Promise.resolve(from.adapters),
    );
    assert.equal(done.refused, undefined, done.refused);
    const took = await index.take(taken.splice(0));
    // Priya says each profile the import names is hers, as her kit's J1 to J3 do: her records are the subject's.
    for (const profile of done.profilesNamed ?? []) {
      if (claimed.has(profile)) continue;
      claimed.add(profile);
      const about = await pod.judge(
        ownerAbout(SUBJECT, profile, when, ADDRESS),
      );
      assert.equal(about.refused, undefined, about.refused);
      await index.take(taken.splice(0));
    }
    return { ...done, took };
  };
  /** Takes into the store what a step the pod ran beside `imported` wrote. */
  const took = () => index.take(taken.splice(0));
  return { files, index, imported, pod, took, time };
}
