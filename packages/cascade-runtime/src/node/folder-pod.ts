import { resolve as absolute } from "node:path";
import {
  Refusal,
  SealedIndex,
  type UnlockMethod,
} from "@cascade-runtime/runtime";
import { argon2id, FolderFiles, headerIn } from "@cascade-runtime/runtime/node";
import {
  changeMethods,
  givenSecret,
  type MethodChange,
  methodsOf,
  podKey,
  secretChecked,
  type Unlocking,
} from "../encrypted.js";
import { openPodWith, type Parts, type Pod } from "../pod.js";

/**
 * The pod in the folder, or in memory with none, opened as `openPodWith` opens it; with a secret or a key
 * (`givenSecret`), a new pod is made encrypted and an encrypted one opened. Throws `Unopened` when the pod does not open
 * with what was given, and refuses a secret for a pod in memory.
 */
export async function openFolderPod(
  parts: Parts,
  folder?: string,
  options: {
    title?: string;
    secret?: string;
    key?: Uint8Array;
    app?: string;
  } = {},
): Promise<Pod> {
  const { secret: words, key: appKey, ...rest } = options;
  const secret = givenSecret({ secret: words, key: appKey });
  if (folder === undefined) {
    if (secret !== undefined)
      throw new Refusal(
        "a pod in memory is never encrypted: give it a folder to open it with a secret",
      );
    return openPodWith(parts, undefined, rest);
  }
  const { files } = parts.folder(folder);
  const header = await headerIn(absolute(folder));
  const listing = header === undefined ? undefined : files.list("");
  listing?.catch(() => undefined);
  const key = await podKey(
    {
      files,
      header,
      reread: () => headerIn(absolute(folder)),
      held: async () => (await files.list("")).length > 0,
    },
    secret,
    parts.derive,
  );
  if (key === undefined) return openPodWith(parts, folder, rest);
  const index = await SealedIndex.open(files, key, {
    listing,
    laidOut: (path) => parts.layout.uses(path),
  });
  return openPodWith(parts, folder, { ...rest, key: index.key, index });
}

/**
 * Whether the secret opens the encrypted pod in the folder: only its header is read, and nothing is written, loaded or
 * opened. See `secretChecked`.
 */
export async function checkFolderSecret(
  parts: Pick<Parts, "derive">,
  folder: string,
  secret: string,
): Promise<boolean> {
  return secretChecked(await headerIn(absolute(folder)), secret, parts.derive);
}

/** The ways the encrypted pod in the folder opens, from its header alone. */
export const folderMethods = async (folder: string): Promise<UnlockMethod[]> =>
  methodsOf(await headerIn(absolute(folder)));

/** Changes how the encrypted pod in the folder opens: only its header is read and written. See `changeMethods`. */
export async function changeFolderMethods(
  folder: string,
  opening: Unlocking,
  change: MethodChange,
): Promise<UnlockMethod | undefined> {
  const at = absolute(folder);
  return changeMethods(
    new FolderFiles(at, undefined, { refuseLinks: true }),
    await headerIn(at),
    opening,
    change,
    argon2id,
  );
}
