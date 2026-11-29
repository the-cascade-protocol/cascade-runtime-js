import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve as absolute } from "node:path";
import {
  featureStory,
  kitsOf,
  OxigraphStore,
  Refusal,
  savesBridgeOutput,
} from "@cascade-runtime/runtime";
import {
  featurePod,
  FolderFiles,
  type LocalVocabulary,
} from "@cascade-runtime/runtime/node";
import { tablesBeside } from "../index.js";
import type { Phase } from "../phase.js";
import type { LoadedBridge } from "../pod.js";
import { shipped, Tables } from "../tables.js";
import { installedParts, resolved, type ResolvedParts } from "./resolved.js";
import { acceptOptions } from "../options.js";

const KITS = "conformance/";

export interface KitStep {
  /** The story's name for it, as `E2`. */
  readonly step: string;
  /** creation, import, entry, judgment, reference or matcher. */
  readonly kind: string;
  readonly wrote: readonly string[];
  readonly refused?: string;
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

/** The tables held in a folder, as an app's `pods/.tables`, read as they stand: nothing is copied in and no feed is asked. */
export async function heldTables(folder: string): Promise<Tables> {
  const { local, newStore } = await installedParts();
  return new Tables({
    files: new FolderFiles(absolute(folder)),
    feeds: [],
    vocabulary: local.files,
    newStore,
    preference: local.config.tables.preference,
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
 * story's address and subject. Each import step is converted with the Bridge and the adapters the package carries, unless
 * the step's folder saves its Bridge output. It is given the tables it is told, by default those of
 * the app beside the folder, which `openPod` gives it there, and is recorded as opened with them; the story's own
 * `reference` and `open` steps, which name the kit's own versions, are not performed.
 */
export async function replayKit(
  kit: string,
  folder: string,
  options: { through?: string; tables?: Tables } = {},
): Promise<readonly KitStep[]> {
  acceptOptions("replayKit", options, { through: true, tables: true });
  const parts = await resolved();
  await withKit(parts.local, kit);
  return replayKitFrom(parts, kit, folder, options);
}

/** `replayKit` from the parts given, whose vocabulary carries the kit. */
export async function replayKitFrom(
  parts: Pick<ResolvedParts, "local" | "loadBridge">,
  kit: string,
  folder: string,
  options: { through?: string; tables?: Tables } = {},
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
  let bridge: Promise<LoadedBridge> | undefined;
  try {
    const saved = await Promise.all(
      told.flatMap(({ happened }) =>
        happened.kind === "import"
          ? [
              savesBridgeOutput(
                local.files,
                `${person.folder}/${happened.converted}`,
              ),
            ]
          : [],
      ),
    );
    if (saved.includes(false)) {
      bridge = parts.loadBridge();
      bridge.catch(() => undefined);
    }
    const tables = options.tables ?? (await tablesBeside(dirname(target)));
    const references = await tables.references();
    const { steps } = await featurePod(
      local,
      path,
      new FolderFiles(target, person.address),
      {
        ...through,
        tables: () => Promise.resolve(references),
        adapters: async () => (await (bridge ??= parts.loadBridge())).adapters,
      },
    );
    await tables.recordOpen(
      person.address,
      shipped(references),
      basename(target),
    );
    return steps.map(({ step, wrote, refused }) => ({
      step: step.name,
      kind: step.happened.kind,
      wrote,
      ...(refused === undefined ? {} : { refused }),
    }));
  } finally {
    await (await bridge?.catch(() => undefined))?.close();
  }
}
