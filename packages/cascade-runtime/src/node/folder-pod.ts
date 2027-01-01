import { realpath } from "node:fs/promises";
import { resolve as absolute } from "node:path";
import {
  type ChangeSeen,
  type HarmedFile,
  headerSeen,
  Refusal,
  type RefusalCode,
  SealedIndex,
  Unconfirmed,
  type UnlockMethod,
  unlockMethods,
} from "@cascade-runtime/runtime";
import {
  argon2id,
  diagnosticsOf,
  FolderFiles,
  headerIn,
  lockCleared,
  locked,
  type SeesLock,
  shortHash,
  systemCodeOf,
} from "@cascade-runtime/runtime/node";
import {
  changeMethods,
  givenSecret,
  harmedTold,
  headerHeld,
  type MethodChange,
  type MethodChanged,
  methodShown,
  podHarmed,
  podKey,
  secretChecked,
  type Unlocking,
} from "../encrypted.js";
import { openPodWith, type Parts, type Pod } from "../pod.js";
import { besideFolder } from "./resolved.js";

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
    acceptMissingMark?: boolean;
    app?: string;
  } = {},
): Promise<Pod> {
  const { secret: words, key: appKey, acceptMissingMark, ...rest } = options;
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
  return harmedTold(files, key, async () => {
    const index = await SealedIndex.open(files, key, {
      listing,
      acceptMissingMark: acceptMissingMark === true,
    });
    return openPodWith(parts, folder, { ...rest, key: index.key, index });
  });
}

/** Each harmed file of the encrypted pod in the folder; nothing is written, loaded or opened. See `harmedFiles`. */
export async function checkFolderPod(
  folder: string,
  opening: Unlocking,
): Promise<readonly HarmedFile[]> {
  const at = absolute(folder);
  return podHarmed(beneath(at), await headerIn(at), opening, argon2id);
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

/** The lock a change to a pod's unlock methods holds, in the folder kept beside the pod, so that no pod's listing has it. */
const LOCK = "unlock-methods.lock";

type Seen = ChangeSeen & SeesLock & { method?: string };

/**
 * The failure as the package throws it: a `code` and `diagnostics` on every one. An error of the system names the folder
 * in its message, so it is never passed on: its own code is in the diagnostics. No other error is one the calls expect,
 * and it is told by its kind alone; where it came once the header may have been written, the change is `unconfirmed`.
 */
async function told(
  error: unknown,
  call: string,
  at: string,
  seen: Seen,
): Promise<Error> {
  const cause =
    error instanceof Unconfirmed || error instanceof Refusal
      ? error.cause
      : error;
  const systemCode = systemCodeOf(cause);
  let failure: Error;
  if (error instanceof Unconfirmed) failure = new Unconfirmed(error.message);
  else if (error instanceof Refusal && error.cause !== undefined)
    failure = new Refusal(
      error.message,
      error.code === undefined ? {} : { code: error.code },
    );
  else if (error instanceof Refusal || error instanceof TypeError)
    failure = error;
  else if (systemCode !== undefined)
    failure = new Refusal(
      `the pod's folder, or the one kept beside it, could not be read or written (${systemCode}): the pod's unlock methods are as they were`,
      { code: "storage-failed" },
    );
  else if (seen.step === "write" || seen.step === "read back")
    failure = new Unconfirmed(
      "The change to the pod's unlock methods may be in it or not: something the runtime did not expect stopped it. Keep what opened it before and make the same call again.",
    );
  else
    failure = new Refusal(
      "something the runtime did not expect stopped the call: the pod's unlock methods are as they were",
      { code: "unexpected" },
    );
  const { code = "invalid-change" } = failure as {
    code?: RefusalCode;
  };
  const there = await headerIn(at).catch(() => undefined);
  const header = (() => {
    const bytes = seen.before ?? there;
    try {
      return bytes === undefined ? undefined : headerSeen(bytes);
    } catch {
      return undefined;
    }
  })();
  const hashOf = (bytes: Uint8Array | undefined) =>
    bytes === undefined ? null : shortHash(bytes);
  const diagnostics = await diagnosticsOf(
    { code, call, step: seen.step, systemCode },
    at,
    {
      header: {
        ...header,
        before: hashOf(seen.before),
        after: hashOf(seen.after),
        there: hashOf(there),
      },
      ...(seen.method === undefined ? {} : { method: shortHash(seen.method) }),
      ...(seen.lock === undefined ? {} : { lock: seen.lock }),
      ...(code === "unexpected" && error instanceof Error
        ? { thrown: error.name }
        : {}),
    },
  );
  return Object.assign(failure, { code, diagnostics });
}

/** Runs a call on the pod in the folder, resolved, so that one pod reached by two paths is one; a failure is `told`. */
async function onPod<T>(
  call: string,
  folder: string,
  seen: Seen,
  run: (at: string) => Promise<T>,
): Promise<T> {
  const given = absolute(folder);
  const at = await realpath(given).catch(() => given);
  try {
    return await run(at);
  } catch (error) {
    throw await told(error, call, at, seen);
  }
}

const beneath = (at: string) =>
  new FolderFiles(at, undefined, { refuseLinks: true });

/**
 * The pod's files, read only while the lock stands: a header is looked at again just before it is replaced, and a change
 * whose lock another process may have taken over stops there.
 */
function whileHeld(at: string, stands: () => Promise<boolean>): FolderFiles {
  const files = beneath(at);
  const read = files.read.bind(files);
  files.read = async (path) => {
    if (!(await stands()))
      throw new Refusal(
        "the lock on this change no longer stands, as when the pod's drive was pulled out and put back: make the same call again",
        { code: "change-in-progress" },
      );
    return read(path);
  };
  return files;
}

/** The ways the encrypted pod in the folder opens, from its header alone. */
export const folderMethods = (folder: string): Promise<UnlockMethod[]> =>
  onPod("unlockMethods", folder, { step: "read" }, async (at) =>
    unlockMethods(headerHeld(await headerIn(at))),
  );

/**
 * Changes how the encrypted pod in the folder opens: only its header is written, read, written and read back under the
 * pod's lock. See `changeMethods`.
 */
export function changeFolderMethods(
  call: string,
  folder: string,
  opening: Unlocking,
  change: MethodChange,
): Promise<MethodChanged> {
  const seen: Seen = { step: "read" };
  if ("replace" in change) seen.method = String(change.replace);
  if ("remove" in change) seen.method = String(change.remove);
  return onPod(call, folder, seen, async (at) => {
    // Looked at first, so that no lock is left beside a folder that holds no encrypted pod.
    headerHeld(await headerIn(at));
    seen.step = "lock";
    return locked(besideFolder(at), LOCK, seen, async (stands) => {
      seen.step = "read";
      const header = headerHeld(await headerIn(at));
      return changeMethods(
        whileHeld(at, stands),
        header,
        opening,
        change,
        argon2id,
        seen,
      );
    });
  });
}

/** Clears the lock of the encrypted pod in the folder, once `opening` is shown to open it; nothing when there is none. */
export function clearFolderLock(
  folder: string,
  opening: Unlocking,
): Promise<void> {
  const seen: Seen = { step: "read" };
  return onPod("clearUnlockMethodsLock", folder, seen, async (at) => {
    const header = headerHeld(await headerIn(at));
    seen.before = header;
    seen.step = "check the opener";
    await methodShown(beneath(at), header, opening, argon2id);
    seen.step = "lock";
    await lockCleared(besideFolder(at), LOCK);
  });
}
