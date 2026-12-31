import { createHash, randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";
import { arch, release } from "node:os";
import { platform, versions } from "node:process";
import type { Diagnostics, RefusalCode } from "../refusal.js";
import { thisRuntime } from "./runtime.js";

/** Twelve hex digits of the bytes' SHA-256: enough to tell two apart, and nothing of what they hold. */
export const shortHash = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex").slice(0, 12);

/** The file systems a pod is likely on, by the number `statfs` gives each: `platform:number`. */
const FILE_SYSTEMS: Readonly<Record<string, string>> = {
  "linux:ef53": "ext",
  "linux:9123683e": "btrfs",
  "linux:58465342": "xfs",
  "linux:794c7630": "overlay",
  "linux:1021994": "tmpfs",
  "linux:6969": "nfs",
  "linux:ff534d42": "cifs",
  "linux:fe534d42": "smb2",
  "linux:65735546": "fuse",
};

/** Folders of sync services, by a part of a path each has. */
const SYNCED: readonly (readonly [string, RegExp])[] = [
  ["iCloud", /[\\/]Mobile Documents[\\/]/i],
  ["Dropbox", /[\\/](?:Dropbox|CloudStorage[\\/]Dropbox)[^\\/]*[\\/]/i],
  ["OneDrive", /[\\/](?:OneDrive|CloudStorage[\\/]OneDrive)[^\\/]*[\\/]/i],
  [
    "Google Drive",
    /[\\/](?:Google ?Drive|CloudStorage[\\/]GoogleDrive)[^\\/]*[\\/]/i,
  ],
  ["another", /[\\/](?:CloudStorage|Nextcloud|ownCloud|Syncthing)[\\/]/i],
];

const typeOf = (folder: string): Promise<string> =>
  statfs(folder).then(
    (found) => (found.type >>> 0).toString(16),
    () => "0",
  );

/**
 * The kind of file system the folder is on: its name, or the number the system gives it; null when it gives none. macOS
 * numbers them anew as it starts, so APFS is told by the root's number: a Mac starts from nothing else.
 */
export async function fileSystemOf(folder: string): Promise<string | null> {
  const type = await typeOf(folder);
  if (platform === "darwin" && type !== "0" && type === (await typeOf("/")))
    return "apfs";
  return type === "0" ? null : (FILE_SYSTEMS[`${platform}:${type}`] ?? type);
}

/** What the system called the failure, when it is one of the system's: `EACCES`, never the path its message holds. */
export function systemCodeOf(error: unknown): string | undefined {
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  return typeof syscall === "string" &&
    typeof code === "string" &&
    /^[A-Z][A-Z0-9_]*$/.test(code)
    ? code
    : undefined;
}

/** The diagnostics of a failure of `call`, at `step`, on the pod in the folder, with what `more` the call knows, which replaces none of the rest. */
export async function diagnosticsOf(
  failure: {
    readonly code: RefusalCode;
    readonly call: string;
    readonly step: string;
    readonly systemCode?: string | undefined;
  },
  folder: string,
  more: Readonly<Record<string, unknown>> = {},
): Promise<Diagnostics> {
  const { systemCode, ...rest } = failure;
  return {
    ...more,
    id: randomUUID(),
    ...rest,
    runtime: await thisRuntime().catch(() => "unknown"),
    system: `${platform} ${release()} ${arch()}, Node ${versions.node}`,
    fileSystem: await fileSystemOf(folder),
    synced: SYNCED.find(([, part]) => part.test(`${folder}/`))?.[0] ?? null,
    ...(systemCode === undefined ? {} : { systemCode }),
  };
}
