import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryFiles } from "@cascade-runtime/runtime";
import { FolderFiles, PACKED, packed } from "@cascade-runtime/runtime/node";
import { DESCRIBED, type Described, describedBy } from "../described.js";
import { LOOKUPS, recording } from "../lookups.js";
import { openPodWith, type Parts, type Pod } from "../pod.js";
import { acceptOptions } from "../options.js";
import { shipped, type Tables } from "../tables.js";
import { type SampleOptions, type Samples, samplesOf } from "./samples.js";

const PACKAGE = fileURLToPath(new URL("../../../", import.meta.url));

export { openPodWith, type Pod } from "../pod.js";
export type { Tables } from "../tables.js";
export { partsOf } from "./resolved.js";
export type { SampleOptions, Samples } from "./samples.js";

/**
 * The version of the browser build of the package in `folder`, this installed one by default, as its `package.json`
 * records it when it was packed: the version its lookups are recorded under.
 */
export async function browserBuildVersion(
  folder: string = PACKAGE,
): Promise<string> {
  const manifest = JSON.parse(
    await readFile(join(folder, "package.json"), "utf8"),
  ) as { cascadeRuntime?: { browserBuildVersion?: unknown } };
  const version = manifest.cascadeRuntime?.browserBuildVersion;
  if (typeof version !== "string")
    throw new Error(
      `${folder} is not a packed package: its package.json records no cascadeRuntime.browserBuildVersion`,
    );
  return version;
}

/**
 * The kits' samples to publish, made from what the installed package carries: its components, its starter copies of
 * the feeds' series, and its browser build's version, which its lookups are recorded under. Each sample's files are
 * keyed as a page beside the samples' root reads them: `<kit>/pod/…` with `<kit>/pod/files.json`, `<kit>/pod.pack.json`,
 * `<kit>/pod.json` and, given `lookups`, `<kit>/lookups.json`. A kit the package does not carry is
 * refused.
 */
export async function samplesToPublish(
  options: SampleOptions = {},
): Promise<Samples> {
  acceptOptions("samplesToPublish", options, { kits: true, lookups: true });
  const components = join(PACKAGE, "components");
  try {
    await readFile(join(components, PACKED));
  } catch (error) {
    throw new Error(
      `${PACKAGE} is not a packed package: it carries no components/${PACKED}`,
      { cause: error },
    );
  }
  return samplesOf(
    {
      components: await packed(components),
      starter: new FolderFiles(join(components, "tables")),
      runtime: await browserBuildVersion(),
    },
    options,
  );
}

/**
 * What a browser keeps beside a published pod, `options.name`, whose files are `podFiles`, so that a copy of it opens
 * its kept store without the engine: `pod.json`, which also says which `tables` it was published with. Given
 * `options.lookups`, what it asks of the tables about the pod, as the page that shows it asks, is kept as
 * `lookups.json`, recorded under `options.runtime`, the version of the browser build that copies it.
 */
export async function besideToPublish(
  parts: Parts,
  podFiles: ReadonlyMap<string, Uint8Array>,
  options: {
    readonly name: string;
    readonly runtime: string;
    readonly lookups?: (pod: Pod, tables: Tables) => Promise<unknown>;
  },
): Promise<Map<string, Uint8Array>> {
  acceptOptions("besideToPublish", options, {
    name: true,
    runtime: true,
    lookups: true,
  });
  const { name, runtime, lookups } = options;
  const files = new MemoryFiles("urn:cascade:published/");
  for (const [path, bytes] of podFiles) await files.write(path, bytes);
  const kept = new MemoryFiles("urn:cascade:beside/");
  const opened = await openPodWith(
    {
      ...parts,
      storeBeside: undefined,
      folder: (_path, iri) => ({
        files: iri === undefined ? files : files.at(iri),
        name,
      }),
      beside: () => kept,
    },
    name,
    { adopt: false },
  );
  const beside = new Map<string, Uint8Array>();
  try {
    if (lookups !== undefined) {
      const recorder = recording(parts.tables);
      await lookups(opened, recorder.tables);
      beside.set(
        LOOKUPS,
        new TextEncoder().encode(
          JSON.stringify(await recorder.lookups(runtime)),
        ),
      );
    }
  } finally {
    await opened.close();
  }
  const bytes = await kept.read(DESCRIBED);
  if (bytes === undefined) throw new Error(`${name} kept no ${DESCRIBED}`);
  const described = describedBy(
    JSON.parse(new TextDecoder().decode(bytes)),
  ) as Described;
  const tables = shipped(await parts.tables.references());
  beside.set(
    DESCRIBED,
    new TextEncoder().encode(JSON.stringify({ ...described, tables })),
  );
  return beside;
}
