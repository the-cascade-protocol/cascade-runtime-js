import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve as absolute } from "node:path";
import {
  type Files,
  featureStory,
  kitsOf,
  OxigraphStore,
  Refusal,
  type ReplayedStep,
  type Step,
  type StoreFactory,
} from "@cascade-runtime/runtime";
import {
  featurePod,
  FolderFiles,
  type LocalVocabulary,
} from "@cascade-runtime/runtime/node";
import { tablesBeside } from "../index.js";
import type { Phase } from "../phase.js";
import type { LoadedAdapters } from "../pod.js";
import { shipped, Tables, type TablesOptions } from "../tables.js";
import {
  configuredTablesStore,
  installedParts,
  resolved,
  type ResolvedParts,
  STARTER,
  tablesFilesIn,
} from "./resolved.js";
import { acceptOptions } from "../options.js";
import { tablesStoreFolder } from "./shared-tables.js";
import { versionDatabases } from "./version-databases.js";

const KITS = "conformance/";

export interface KitStep {
  /** The story's name for it, as `E2`. */
  readonly step: string;
  /** creation, import, entry, judgment, reference or matcher. */
  readonly kind: string;
  readonly wrote: readonly string[];
  readonly refused?: string;
}

/**
 * A step of a kit's story as a hook is given it: `kitStory`'s own step (`name`, `when`, `happened`, and `writer` where it
 * has one), so an app matches it to a step of `kitStory`'s list by `name`, with what a hook adds to it.
 */
export interface KitHookStep extends Step {
  /** creation, import, entry, judgment, reference or matcher, as `KitStep.kind`; the same as `happened.kind`. */
  readonly kind: string;
  /** Who did it, by the name their record has, where the story names one: the subject does it when absent. */
  readonly by?: string;
  /** For an import, the path of the download it brings in, in the vocabulary, as `downloadsImportedBy` gives it. */
  readonly download?: string;
}

/** The pod a replay writes: its folder (absolute), and the address and subject its story gives it. */
export interface KitPod {
  readonly folder: string;
  readonly address: string;
  readonly subject: string;
}

/**
 * Hooks around each step a kit's replay performs, so an app can do its own work at a step of the story: make its keyring,
 * keep a copy of a download, save a snapshot after a named step. Each is awaited, in the story's order, once per step
 * the replay performs: a `through` stops the hooks with the replay, and the kit's own `reference` and `open` steps,
 * which are not performed, are not given. A hook that throws stops the replay, which throws an error naming the step and
 * the hook, with the hook's error as its `cause`; the pod is left as it stands, not rolled back, and the tables are not
 * recorded as opened. `afterStep` is called for a step the rules refuse (its `result` says why), but not for one that
 * stopped the replay.
 */
export interface KitHooks {
  readonly beforeStep?: (step: KitHookStep, pod: KitPod) => Promise<void>;
  readonly afterStep?: (
    step: KitHookStep,
    result: KitStep,
    pod: KitPod,
  ) => Promise<void>;
}

/** The step of a story as a hook is given it. */
function hookStep(
  person: { readonly folder: string },
  step: Step,
): KitHookStep {
  const { happened } = step;
  const by =
    "by" in happened
      ? happened.by
      : happened.kind === "runs"
        ? happened.person
        : undefined;
  return {
    ...step,
    kind: happened.kind,
    ...(by === undefined ? {} : { by }),
    ...(happened.kind === "import"
      ? { download: `${person.folder}/${happened.export}` }
      : {}),
  };
}

/** What a step wrote, or why it was refused, as `replayKit` returns it. */
function kitStep({ step, wrote, refused }: ReplayedStep): KitStep {
  return {
    step: step.name,
    kind: step.happened.kind,
    wrote,
    ...(refused === undefined ? {} : { refused }),
  };
}

async function holdsAnything(folder: string): Promise<boolean> {
  try {
    return (await readdir(folder)).length > 0;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "ENOTDIR") return true;
    throw error;
  }
}

/** The names of the folders in a folder, and of its XML files too where `files` is set: a C-CDA a portal handed out. */
async function entries(path: string, files = false): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter(
        (entry) =>
          entry.isDirectory() ||
          (files &&
            entry.isFile() &&
            entry.name.toLowerCase().endsWith(".xml")),
      )
      .map(({ name }) => name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The names of the kits the vocabulary carries, as `alex-rivera`, each with its folder under `conformance/`. */
export async function kitsIn(
  local: LocalVocabulary,
): Promise<{ readonly name: string; readonly folder: string }[]> {
  return (await kitsOf(local.files)).map((folder) => ({
    name: folder.slice(KITS.length),
    folder,
  }));
}

/** The vocabulary, which carries the kit; a kit it does not carry is refused, naming those it does. */
export async function withKit(
  local: LocalVocabulary,
  kit: string,
): Promise<LocalVocabulary> {
  const kits = (await kitsIn(local)).map(({ name }) => name);
  if (!kits.includes(kit))
    throw new Refusal(`there is no kit ${kit}; there are ${kits.join(", ")}`);
  return local;
}

/**
 * The downloads a kit's story imports, each once, in the order it first imports it: the name the kit gives the
 * download (its folder, or the C-CDA file, in the person's `downloads`) and the path of what is imported in the
 * vocabulary, which is a folder for an Apple Health export or a saved pull and a file for a C-CDA document.
 */
export async function downloadsImportedBy(
  local: LocalVocabulary,
  kit: string,
): Promise<{ readonly name: string; readonly path: string }[]> {
  const { person, steps } = await featureStory(
    local.files,
    `${KITS}${kit}/${kit}.feature`,
    () => new OxigraphStore(),
  );
  const downloads = new Map<string, string>();
  for (const { happened } of steps)
    if (happened.kind === "import") {
      const [, name] = happened.export.split("/") as [string, string];
      if (!downloads.has(name))
        downloads.set(name, `${person.folder}/${happened.export}`);
    }
  return [...downloads].map(([name, path]) => ({ name, path }));
}

async function kitVocabulary(kit: string): Promise<LocalVocabulary> {
  return withKit((await resolved()).local, kit);
}

/** A kit's story as the package carries its feature file, through the step named or to the end. */
export async function kitStory(
  kit: string,
  options: { through?: string } = {},
) {
  acceptOptions("kitStory", options, { through: true });
  return featureStory(
    (await withKit((await installedParts()).local, kit)).files,
    `${KITS}${kit}/${kit}.feature`,
    () => new OxigraphStore(),
    options.through === undefined ? {} : { through: options.through },
  );
}

/**
 * The tables held in a folder, as an app's `pods/.tables`, with the version files in the shared folder, read as they
 * stand: nothing is copied in and no feed is asked.
 */
export async function heldTables(folder: string): Promise<Tables> {
  const { local, newStore } = await installedParts();
  return heldTablesIn(folder, {
    vocabulary: local.files,
    newStore,
    preference: local.config.tables.preference,
    store: configuredTablesStore(),
    installed: existsSync(STARTER) ? STARTER : undefined,
  });
}

/**
 * The tables held in `folder`, over the shared `store`, as `heldTables` makes them. Given the package's starter copies in
 * `installed`, a version's database is read there in place, and its rows are read from there to build one when that file
 * is damaged or does not match.
 */
export function heldTablesIn(
  folder: string,
  {
    vocabulary,
    newStore,
    preference,
    store,
    installed,
  }: {
    readonly vocabulary: Files;
    readonly newStore: StoreFactory;
    readonly preference?: TablesOptions["preference"];
    readonly store?: string | undefined;
    readonly installed?: string | undefined;
  },
): Tables {
  return new Tables({
    files: tablesFilesIn(folder, vocabulary, newStore, store),
    feeds: [],
    vocabulary,
    newStore,
    ...(preference === undefined ? {} : { preference }),
    databases: versionDatabases(
      tablesStoreFolder(store === undefined ? {} : { configured: store }),
      installed,
    ),
    ...(installed === undefined ? {} : { starter: new FolderFiles(installed) }),
  });
}

/** The folder of a kit in the vocabulary the package carries; a kit it does not carry is refused, naming those it does. */
export async function kitFolder(kit: string): Promise<string> {
  return join((await kitVocabulary(kit)).files.folder, `${KITS}${kit}`);
}

/**
 * The path of a kit's download: a folder, as `x-e12`, which holds what a person's phone exported, or a file, as a
 * C-CDA a portal handed out.
 */
export async function kitDownload(
  kit: string,
  download: string,
): Promise<string> {
  const input = join(
    (await kitVocabulary(kit)).files.folder,
    `${KITS}${kit}`,
    "scripted-input",
  );
  const downloads = [];
  for (const person of await entries(input))
    for (const name of await entries(join(input, person, "downloads"), true))
      downloads.push({ name, folder: join(input, person, "downloads", name) });
  if (downloads.length === 0)
    throw new Error(`the kit ${kit} carries no downloads`);
  const found = downloads.filter(({ name }) => name === download);
  if (found.length === 0)
    throw new Refusal(
      `the kit ${kit} has no download ${download}; it has ${[...new Set(downloads.map(({ name }) => name))].join(", ")}`,
    );
  if (found.length > 1)
    throw new Error(
      `the kit ${kit} carries several downloads ${download}, one a person`,
    );
  return found[0]!.folder;
}

/**
 * The app's tables set up as their own step, which the kits then use: read into the pods' `.tables` and the feed
 * checked, each reported through `phase`.
 */
export async function setUpTables(pods: string, phase: Phase): Promise<Tables> {
  return tablesBeside(pods, phase);
}

/**
 * A kit's story replayed into a missing or empty folder, through the step named or to the end: the pod keeps the
 * story's address and subject. Each import step is converted with the adapters the package carries.
 * It is given the tables it is told, by default those of
 * the app beside the folder, which `openPod` gives it there, and is recorded as opened with them; the story's own
 * `reference` and `open` steps, which name the kit's own versions, are not performed.
 * What the story leaves the matcher owing, as where it claims a profile after the match, is then matched, so the pod opens
 * with nothing to do; that is no step, and is in none of those returned.
 * Given `beforeStep` or `afterStep`, they are awaited around each step performed (see `KitHooks`); a hook that throws
 * stops the replay, naming the step, and the pod stays as it stands. Without them the replay is the same.
 */
export async function replayKit(
  kit: string,
  folder: string,
  options: { through?: string; tables?: Tables } & KitHooks = {},
): Promise<readonly KitStep[]> {
  acceptOptions("replayKit", options, {
    through: true,
    tables: true,
    beforeStep: true,
    afterStep: true,
  });
  const parts = await resolved();
  await withKit(parts.local, kit);
  return replayKitFrom(parts, kit, folder, options);
}

/** `replayKit` from the parts given, whose vocabulary carries the kit. */
export async function replayKitFrom(
  parts: Pick<ResolvedParts, "local" | "loadAdapters">,
  kit: string,
  folder: string,
  options: { through?: string; tables?: Tables } & KitHooks = {},
): Promise<readonly KitStep[]> {
  const target = absolute(folder);
  if (await holdsAnything(target))
    throw new Refusal(`${folder} must be an empty or absent folder`);
  const path = `${KITS}${kit}/${kit}.feature`;
  const through =
    options.through === undefined ? {} : { through: options.through };
  const { local } = parts;
  const { person, steps: told } = await featureStory(
    local.files,
    path,
    () => new OxigraphStore(),
    through,
  );
  let loading: Promise<LoadedAdapters> | undefined;
  try {
    if (told.some(({ happened }) => happened.kind === "import")) {
      loading = parts.loadAdapters();
      loading.catch(() => undefined);
    }
    const tables = options.tables ?? (await tablesBeside(dirname(target)));
    const references = await tables.references();
    const { beforeStep, afterStep } = options;
    const pod: KitPod = {
      folder: target,
      address: person.address,
      subject: person.subject,
    };
    const { steps } = await featurePod(
      local,
      path,
      new FolderFiles(target, person.address),
      {
        ...through,
        ...(beforeStep === undefined
          ? {}
          : {
              beforeStep: (step: Step) =>
                beforeStep(hookStep(person, step), pod),
            }),
        ...(afterStep === undefined
          ? {}
          : {
              afterStep: (step: Step, result: ReplayedStep) =>
                afterStep(hookStep(person, step), kitStep(result), pod),
            }),
        tables: () => Promise.resolve(references),
        settled: true,
        adapters: async () =>
          (await (loading ??= parts.loadAdapters())).adapters,
      },
    );
    await tables.recordOpen(
      person.address,
      shipped(references),
      basename(target),
    );
    return steps.map(kitStep);
  } finally {
    await (await loading?.catch(() => undefined))?.close();
  }
}
