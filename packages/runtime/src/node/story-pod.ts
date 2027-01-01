import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdaptersOf } from "../adapter.js";
import { featureStory } from "../conformance.js";
import type { Files } from "../files.js";
import { ofMediaType } from "../load-adapter.js";
import { OxigraphStore } from "../oxigraph-store.js";
import {
  importing,
  PERFORMERS,
  type Replayed,
  replay,
  type StepHooks,
  titleOf,
} from "../replay.js";
import { importersNamed } from "../importers.js";
import type { References } from "../references.js";
import { checkouts } from "./components.js";
import {
  type LocalVocabulary,
  findRoot,
  thisApp,
  thisRuntime,
} from "./runtime.js";
import { loadSharedAdapters } from "./adapters.js";
import { type KeptStore, storeKept } from "./store-kept.js";

let checkedOut: Promise<AdaptersOf> | undefined;

/**
 * The adapters `cascade-runtime.json` names, from the checkouts this runtime runs in, loaded once for the process.
 */
export function adaptersOfCheckouts(): Promise<AdaptersOf> {
  if (checkedOut !== undefined) return checkedOut;
  const loading = (async () => {
    const components = await checkouts(
      findRoot(dirname(fileURLToPath(import.meta.url))),
    );
    return ofMediaType(
      await loadSharedAdapters(components.config.adapters, components),
    );
  })();
  checkedOut = loading;
  loading.catch(() => {
    if (checkedOut === loading) checkedOut = undefined;
  });
  return loading;
}

/**
 * The steps of a feature file of the vocabulary replayed into the pod through the step named, all of them when none
 * is: its background's, a kit's story, or those of the example named. Given `tables`, the pod is given those instead of the story's own, and the
 * story's `reference` and `open` steps, which name the story's own versions, are left out. An import step whose folder
 * under `bridge/` saves no converted output is converted by the `adapters` given, or else by those the checkouts name, loaded when a step
 * first needs them. Given `beforeStep` or `afterStep`, they are awaited around each step the replay performs (not the
 * `reference` and `open` steps left out for `tables`); a hook that throws stops the replay, naming the step, and the
 * pod is left as it stands.
 */
export async function featurePod(
  vocabulary: LocalVocabulary,
  path: string,
  pod: Files,
  options: {
    readonly example?: string;
    readonly through?: string;
    readonly tables?: () => Promise<References>;
    readonly adapters?: () => Promise<AdaptersOf>;
    /** The store kept beside the pod, which the matcher runs over; the pod store's own when none is given. */
    readonly keptStore?: KeptStore;
    /** Whether the pod is then given the matcher runs the story leaves it owed. */
    readonly settled?: boolean;
  } & StepHooks = {},
): Promise<Replayed> {
  const newStore = () => new OxigraphStore();
  const {
    tables,
    adapters,
    keptStore,
    settled = false,
    beforeStep,
    afterStep,
    ...which
  } = options;
  const { feature, person, steps } = await featureStory(
    vocabulary.files,
    path,
    newStore,
    which,
  );
  const replayed = await replay({
    story: {
      address: person.address,
      subject: person.subject,
      steps:
        tables === undefined
          ? steps
          : steps.filter(
              ({ happened }) =>
                happened.kind !== "reference" && happened.kind !== "open",
            ),
    },
    source: vocabulary.files,
    vocabulary: vocabulary.files,
    folder: person.folder,
    title: await titleOf(vocabulary.files, feature.folder),
    pod,
    layout: vocabulary.layout,
    newStore,
    runtime: await thisRuntime(),
    app: await thisApp(),
    importers: importersNamed(vocabulary.config.importers),
    performers: {
      ...PERFORMERS,
      import: importing(adapters ?? adaptersOfCheckouts),
    },
    ...(tables === undefined ? {} : { references: tables }),
    keptStore: keptStore ?? (await storeKept()),
    settled,
    ...(beforeStep === undefined ? {} : { beforeStep }),
    ...(afterStep === undefined ? {} : { afterStep }),
  });
  if (replayed.stopped !== undefined)
    throw new Error(
      `the replay of ${path} stopped at step ${replayed.stopped.step.name}: ${replayed.stopped.why}`,
    );
  return replayed;
}
