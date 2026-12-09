import { builtFileBytes, type Derive, type VocabularyBuild } from "./build.js";
import type { DerivedStep, SamesStillJoined } from "./derive.js";
import type { Files } from "./files.js";
import { type Layout, LAYOUT_GRAPH } from "./layout.js";
import { counted } from "./probe.js";
import { iri, ntriples, type Term, type Triple } from "./rdf.js";
import type { Replayed } from "./replay.js";
import {
  type Dataset,
  type LoadFilesOptions,
  NotTurtle,
  type Store,
  Union,
} from "./store.js";

export const STEPS_GRAPH = "urn:cascade:steps";
export const STEP = "urn:cascade:step:";
const GENERATED = "http://www.w3.org/ns/prov#generated";
const USED = "http://www.w3.org/ns/prov#used";
const BUILD_INPUTS_HASH =
  "https://ns.cascadeprotocol.org/cascade#buildInputsHash";
const STORAGE = "http://www.w3.org/ns/pim/space#storage";
const DCT = "http://purl.org/dc/terms/";
/** The files `podFiles` reads at once: a pod of many revisions read all at once runs out of file descriptors. */
const READ_AT_ONCE = 32;

/** The layout read with each pod's address as its base, as N-Triples, once per address. */
const writtenLayouts = new WeakMap<Layout, Map<string, Promise<Uint8Array>>>();

export async function addLayout(
  union: Union,
  layout: Layout,
  address: string,
): Promise<void> {
  let byAddress = writtenLayouts.get(layout);
  if (byAddress === undefined) {
    byAddress = new Map();
    writtenLayouts.set(layout, byAddress);
  }
  let triples = byAddress.get(address);
  if (triples === undefined) {
    triples = union.store.parse(layout.turtle, address).then(ntriples);
    byAddress.set(address, triples);
  }
  await union.loadTurtle(await triples, LAYOUT_GRAPH);
}

/** The pod's files, in the union, each RDF file a named graph; and what `derive` builds from them at the time given. */
export async function built(
  pod: Files,
  layout: Layout,
  address: string,
  files: readonly string[],
  at: string | undefined,
  title: string | undefined,
  lens: string,
  union: Union,
  derive?: Derive,
  samesStillJoined?: SamesStillJoined,
): Promise<ReadonlyMap<string, readonly Triple[]>> {
  for (const path of files.filter((path) => layout.loads(path))) {
    const bytes = await pod.read(path);
    if (bytes === undefined)
      throw new Error(`${address}${path} was written and is gone`);
    await union.loadTurtle(bytes, address + path);
  }
  if (derive === undefined || at === undefined) return new Map();
  return derive(union, lens, { address, at, title }, samesStillJoined);
}

/**
 * The pod as it stood after the step, in the store: each RDF file a named graph, named by the pod's address plus its
 * path, as the writer that took the step holds it; what `derive` adds for the lens; and `urn:cascade:steps`, outside the
 * union, listing each file new to the pod that each step through this one wrote, the files that arrived from another
 * writer under the step that wrote them there.
 */
export async function dataset(
  replayed: Replayed,
  through: string,
  lens: string,
  store: Store,
  derive?: Derive,
  samesStillJoined?: SamesStillJoined,
): Promise<Union> {
  const index = replayed.steps.findLastIndex(
    ({ step }) => step.name === through,
  );
  if (index < 0) {
    if (replayed.stopped !== undefined) {
      throw new Error(
        `the replay stopped at step ${replayed.stopped.step.name}: ${replayed.stopped.why}`,
      );
    }
    throw new Error(`the story has no step ${through}`);
  }
  const steps = replayed.steps.slice(0, index + 1);
  const address = replayed.story.address;
  const union = new Union(store);
  await built(
    replayed.pod,
    replayed.layout,
    address,
    filesRead(steps),
    steps.at(-1)?.step.when,
    replayed.title,
    lens,
    union,
    derive,
    samesStillJoined,
  );
  await addLayout(union, replayed.layout, address);
  await store.add(
    steps.flatMap(({ step, wrote }) =>
      wrote.map(
        (path) =>
          [iri(STEP + step.name), iri(GENERATED), iri(address + path)] as const,
      ),
    ),
    { graph: STEPS_GRAPH },
  );
  return union;
}

/**
 * The files the writer of the last of the steps reads: every file the steps wrote or brought, but those another writer
 * wrote after this one started.
 */
export function filesRead(steps: Replayed["steps"]): string[] {
  const reader = steps.at(-1)?.step.writer ?? 0;
  const started =
    reader === 0
      ? 0
      : steps.findIndex(
          ({ step }) =>
            step.happened.kind === "writer" && step.writer === reader,
        );
  return steps.flatMap(({ step, wrote, arrived }, at) =>
    at < started || (step.writer ?? 0) === reader
      ? [...wrote, ...(arrived ?? [])]
      : [],
  );
}

/** A pod read from its own files and built under a lens. */
export interface PodBuild {
  readonly address: string;
  readonly title: string;
  /** Every file of the pod, and each file the build writes that the pod lacks. */
  readonly files: readonly string[];
  readonly store: Dataset;
  readonly derived: readonly DerivedStep[];
  /** The files the build wrote again, which the store holds in place of the pod's copies. */
  readonly built: ReadonlyMap<string, readonly Triple[]>;
}

async function triplesOf(
  pod: Files,
  path: string,
  store: Store,
): Promise<readonly Triple[] | undefined> {
  const bytes = await pod.read(path);
  return bytes === undefined ? undefined : store.parse(bytes, pod.iri + path);
}

function valueOf(
  triples: readonly Triple[] | undefined,
  predicate: string,
): Term | undefined {
  return triples?.find(([, p]) => p.value === predicate)?.[2];
}

/** What a pod's own files say of it: the address its owner's profile names, and its manifest's title, time and snapshot. */
export interface PodStated {
  readonly address: string;
  readonly title?: string;
  readonly at?: string;
  readonly snapshot?: string;
  /** The hash of what the manifest's build read (C8). */
  readonly inputsHash?: string;
}

export async function podStated(
  pod: Files,
  layout: Layout,
  store: Store,
): Promise<PodStated> {
  const storage = valueOf(await triplesOf(pod, layout.card, store), STORAGE);
  if (storage?.termType !== "NamedNode")
    throw new Error(`${pod.iri}${layout.card} names no storage for the pod`);
  const manifest = await triplesOf(pod, layout.manifest, store);
  const title = valueOf(manifest, `${DCT}title`)?.value;
  const at = valueOf(manifest, `${DCT}created`)?.value;
  const snapshot = valueOf(manifest, USED)?.value;
  const inputsHash = valueOf(manifest, BUILD_INPUTS_HASH)?.value;
  return {
    address: storage.value,
    ...(title === undefined ? {} : { title }),
    ...(at === undefined ? {} : { at }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(inputsHash === undefined ? {} : { inputsHash }),
  };
}

/**
 * Loads each RDF file of the pod but those the build writes into the union, named by the address plus its path, as
 * `options` says; returns every file the pod holds, as `held` lists them when given.
 */
export async function podFiles(
  pod: Files,
  layout: Layout,
  address: string,
  union: Union,
  held?: readonly string[],
  options?: LoadFilesOptions,
): Promise<readonly string[]> {
  const rebuilt = new Set(layout.rebuilt);
  const listed = held ?? (await pod.list(""));
  const paths = listed.filter(
    (path) => layout.loads(path) && !rebuilt.has(path),
  );
  counted("podFiles.calls");
  counted("podFiles.files", paths.length);
  const read: (Uint8Array | undefined)[] = [];
  for (let start = 0; start < paths.length; start += READ_AT_ONCE)
    read.push(
      ...(await Promise.all(
        paths.slice(start, start + READ_AT_ONCE).map((path) => pod.read(path)),
      )),
    );
  const files = paths.map((path, index) => {
    const bytes = read[index];
    if (bytes === undefined) throw new Error(`${pod.iri}${path} is gone`);
    return { graph: address + path, turtle: bytes };
  });
  try {
    await union.loadFiles(files, options);
  } catch (error) {
    if (!(error instanceof NotTurtle)) throw error;
    const path = error.graph.slice(address.length);
    throw new Error(`${pod.iri}${path} is no Turtle: ${String(error.cause)}`, {
      cause: error,
    });
  }
  return listed;
}

/**
 * Loads the files as `podFiles` does, those in `parsed` without checking their Turtle again: each was loaded into a
 * store that checked it. Any other file is checked as it loads.
 */
export async function podFilesParsed(
  pod: Files,
  layout: Layout,
  address: string,
  union: Union,
  paths: readonly string[],
  parsed: ReadonlySet<string>,
): Promise<void> {
  await podFiles(
    pod,
    layout,
    address,
    union,
    paths.filter((path) => parsed.has(path)),
    { parsedBefore: true },
  );
  await podFiles(
    pod,
    layout,
    address,
    union,
    paths.filter((path) => !parsed.has(path)),
  );
}

/**
 * A pod as a folder holds it, in the store: each RDF file but those the build writes a named graph, by the address its
 * owner's profile names plus its path; the lens's derived state; the files the build writes, written again for the
 * time and title the pod's manifest gives, or else those given; and the layout. Given `samesStillJoined`, the Sames M7 leaves as
 * they were across a table version are derived with it, as a step's dataset derives them.
 */
export async function podDataset(
  pod: Files,
  layout: Layout,
  build: VocabularyBuild,
  lens: string,
  store: Store,
  otherwise: { readonly title: string; readonly at: string },
  samesStillJoined?: SamesStillJoined,
): Promise<PodBuild> {
  const stated = await podStated(pod, layout, store);
  const { address } = stated;
  const title = stated.title ?? otherwise.title;
  const at = stated.at ?? otherwise.at;
  const union = new Union(store);
  const held = await podFiles(pod, layout, address, union);
  const derived = await build.derivations.derive(union, lens, samesStillJoined);
  const built = await build.files(union, {
    address,
    at,
    title,
    ...(stated.snapshot === undefined ? {} : { snapshot: stated.snapshot }),
  });
  await addLayout(union, layout, address);
  return {
    address,
    title,
    files: [...new Set([...held, ...built.keys()])].sort(),
    store: union,
    derived,
    built,
  };
}

/**
 * Writes the view files of the pod into `to`, each at the path the layout gives it, as the build makes them: a build
 * writes none into the pod (#1124), so they are written only when asked for, as an export or to look at. Returns the
 * paths written, in order.
 */
export async function writeViews(
  pod: Files,
  layout: Layout,
  build: VocabularyBuild,
  lens: string,
  store: Store,
  to: Pick<Files, "write">,
  otherwise: { readonly title: string; readonly at: string },
): Promise<string[]> {
  const { address, built } = await podDataset(
    pod,
    layout,
    build,
    lens,
    store,
    otherwise,
  );
  const views = new Set(layout.views.flatMap(({ file }) => file ?? []));
  const written = [...built.keys()].filter((path) => views.has(path)).sort();
  for (const path of written)
    await to.write(
      path,
      builtFileBytes(layout, address, path, built.get(path) ?? []),
    );
  return written;
}
