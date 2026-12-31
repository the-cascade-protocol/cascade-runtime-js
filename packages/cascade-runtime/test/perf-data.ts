import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  type ImportWritten,
  type Pod,
  pullFiles,
  type SessionImportOptions,
} from "cascade-runtime";
import { componentsOf } from "@cascade-runtime/runtime/node";
import { claimProfiles } from "./claiming.js";
import { refusal, subjectSession } from "./writing.js";

/**
 * A person's record the fhir-r4 adapter commits, by the id a row names it with: its gzipped Bundle's path in the
 * adapter, and the sha256 of the uncompressed Bundle.
 */
export const DATASETS = {
  "synthea-10y": {
    path: "bench/syn-c521b4f4b8f5b303.json.gz",
    sha256: "2703dc1e7e920fa1e45d16c58f8338ef13b3cc1916ee40ffa461112d54dce5de",
  },
  "synthea-lifetime": {
    path: "bench/synthea-lifetime-a8b18ea4.json.gz",
    sha256: "f20b86408066ece2d25a7b02d380b7652f22d16df9dab613a0c73c9969b17da8",
  },
} as const;
export type DatasetId = keyof typeof DATASETS;

/** The size every build runs, and the sizes a nightly or on-demand run adds. */
export const PER_BUILD: DatasetId = "synthea-10y";
export const LARGE: DatasetId = "synthea-lifetime";

export interface Dataset {
  readonly id: DatasetId;
  /** The sha256 of the uncompressed Bundle, verified. */
  readonly sha256: string;
  readonly records: number;
  readonly bundle: object;
  readonly fhirBase: string;
  readonly patient: string;
}

async function adapterFolder(): Promise<string> {
  const given = process.env.PERF_INPUTS_DIR;
  if (given !== undefined) return given;
  const components = await componentsOf(
    fileURLToPath(new URL("../../", import.meta.url)),
  );
  const adapter = components.config.adapters.find(({ repository }) =>
    repository.endsWith("cascade-bridge-adapter-fhir-r4"),
  );
  if (adapter === undefined)
    throw new Error("cascade-runtime.json names no fhir-r4 adapter");
  return (await components.resolve(adapter)).folder;
}

/** Where the adapter commits a record's gzipped Bundle, and the digest of the uncompressed one. */
export async function inputOf(
  id: DatasetId,
): Promise<{ path: string; sha256: string }> {
  const { path, sha256 } = DATASETS[id];
  return { path: join(await adapterFolder(), path), sha256 };
}

/** One Synthea patient's record, read from the adapter's committed input and checked against its digest. */
export async function loadDataset(id: DatasetId): Promise<Dataset> {
  const input = await inputOf(id);
  const bytes = gunzipSync(await readFile(input.path));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== input.sha256)
    throw new Error(`${input.path} is ${sha256}, not ${input.sha256}`);
  const bundle = JSON.parse(new TextDecoder().decode(bytes)) as {
    entry: {
      fullUrl: string;
      resource: { resourceType: string; id: string };
    }[];
  };
  const patient = bundle.entry.find(
    ({ resource }) => resource.resourceType === "Patient",
  );
  if (patient === undefined) throw new Error(`${input.path} has no Patient`);
  // A Bundle whose entries are named urn:uuid:… has no server; the pull is given one, as a hospital's would be.
  const served = patient.fullUrl.startsWith("https://");
  const fhirBase = served
    ? patient.fullUrl.slice(
        0,
        patient.fullUrl.lastIndexOf(`/Patient/${patient.resource.id}`),
      )
    : "https://synthea.demo.invalid/fhir";
  return {
    id,
    sha256,
    records: bundle.entry.length,
    bundle: served ? bundle : atServer(bundle, fhirBase),
    fhirBase,
    patient: patient.resource.id,
  };
}

/**
 * The Bundle as a server's pull of it would be, made in place: each entry's `fullUrl`, where it is a `urn:uuid:` (a generator's
 * name, which a Bundle holds before any server has the resource), becomes `<fhirBase>/<ResourceType>/<id>`, and each
 * `reference` that named an entry by its `urn:uuid:` becomes the relative `<ResourceType>/<id>`, as a HAPI-style server's pull
 * writes it. Nothing else is touched: an Identifier's `value` that happens to be a `urn:uuid:` is the source's identifier, not an
 * address, and a reference to a resource of no entry is left as it was. The Bundle stays a `transaction` with its `entry.request`
 * and keeps its conditional (`Practitioner?identifier=...`) and `#` references, which a server pull would not carry, so the pod
 * links to practitioners, locations and organizations less than a real pull's. It changes the Bundle given, which `loadDataset`
 * has just parsed, so a Bundle of 50 MB is not held twice.
 */
export function atServer<B extends object>(bundle: B, fhirBase: string): B {
  const { entry } = bundle as unknown as {
    entry: {
      fullUrl?: string;
      resource: { resourceType: string; id: string };
    }[];
  };
  const address = new Map<string, string>();
  const relative = new Map<string, string>();
  for (const { fullUrl, resource } of entry)
    if (fullUrl?.startsWith("urn:uuid:")) {
      const local = `${resource.resourceType}/${resource.id}`;
      address.set(fullUrl, `${fhirBase}/${local}`);
      relative.set(fullUrl, local);
    }
  const rename = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const member of value) rename(member);
      return;
    }
    const object = value as Record<string, unknown>;
    for (const [key, member] of Object.entries(object))
      if (key === "reference" && typeof member === "string")
        object[key] = relative.get(member) ?? member;
      else rename(member);
  };
  for (const each of entry) {
    rename(each.resource);
    if (each.fullUrl !== undefined)
      each.fullUrl = address.get(each.fullUrl) ?? each.fullUrl;
  }
  return bundle;
}

export function pullOf(
  data: Dataset,
  bundle: object,
  retrievedAt = "2026-11-01T09:00:00Z",
): ReadonlyMap<string, Uint8Array> {
  return pullFiles(
    {
      fhirBase: data.fhirBase,
      patient: data.patient,
      source: "Synthea",
      retrievedAt,
      bundle,
    },
    "pull",
  );
}

/**
 * An import as an app does it for a person's own record: one call files the pull without matching and has the owner file an
 * About for each patient profile it names, the pod rebuilding once for both, and the matcher then runs on the import. The
 * profile is named by what the import holds, so it is known only once the import is made: a profile worked out beforehand
 * from some of the entries is another profile, and a pod that claims none shows no one's results, since every record is left
 * out for having no known subject.
 */
export async function importedAsTheApp(
  pod: Pod,
  pull: ReadonlyMap<string, Uint8Array>,
  onProgress?: SessionImportOptions["onProgress"],
): Promise<ImportWritten> {
  const session = await subjectSession(pod);
  const filed = await session.import(pull, {
    match: false,
    ...(onProgress !== undefined && { onProgress }),
  });
  const refused = refusal(filed);
  if (refused !== undefined)
    throw new Error(`the import was refused: ${refused}`);
  const done = filed as ImportWritten;
  if (done.activity === undefined) return done;
  await claimProfiles(pod, session, done.unclaimedProfiles);
  // An import that does not match marks no `judging`; the match is a step of it all the same.
  await onProgress?.({ part: "judging", done: 0, of: 1 });
  const matched = await pod.match(done.activity);
  return { ...done, matched: { ...matched, wrote: [...matched.wrote] } };
}
