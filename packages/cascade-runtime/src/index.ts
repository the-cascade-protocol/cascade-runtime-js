import { dirname, join, resolve as absolute } from "node:path";
import { appPackageUrl, type AppPackage } from "@cascade-runtime/runtime";
import { argon2id } from "@cascade-runtime/runtime/node";
import { resolved } from "./node/resolved.js";
import { acceptOptions } from "./options.js";
import { checkedOutcome, startedOutcome } from "./outcomes.js";
import type { Phase } from "./phase.js";
import type { HarmedFile, UnlockMethod } from "@cascade-runtime/runtime";
import type { MethodChanged, Unlocking } from "./encrypted.js";
import {
  changeFolderMethods,
  clearFolderLock,
  checkFolderPod,
  checkFolderSecret,
  folderMethods,
  openFolderPod,
} from "./node/folder-pod.js";
import type { KeepStore, Pod } from "./pod.js";
import { CHECK_ON_OPEN_MS, type Tables } from "./tables.js";

export type {
  Done,
  Exported,
  ExportSource,
  ImportProgress,
  KeepStore,
  Looked,
  LookedPatient,
  LookOptions,
  PatientMatch,
  Unread,
  UnreadFile,
  StoreBeside,
  Opened,
  Pod,
  Row,
  TextRow,
} from "./pod.js";
export { ownerAbout, textRow } from "./pod.js";
export { API_VERSION } from "./api.generated.js";
export type { Session, SessionImportOptions } from "./session.js";
export type {
  AnnotateBody,
  ConnectAnswer,
  Act,
  ActsAnswer,
  ConnectWritten,
  EnterBody,
  ImportAnswer,
  ImportWritten,
  JudgeBody,
  JudgeVerdict,
  NotWritten,
  Purpose,
  RetractBody,
  SessionWrites,
} from "./writes.js";
export type { AppPackage } from "@cascade-runtime/runtime";
export type { AuditRow } from "@cascade-runtime/pod-store";
export { readPod, readStore } from "./read-store.js";
export type {
  ReadAnswer,
  ReadAnswers,
  ReadAsk,
  ReadName,
  Refused,
} from "./reads.js";
export { type PodRefs } from "./refs.js";
export type { Checked, Tables } from "./tables.js";
export type { Agreement, AgreementVerdict } from "./table-checks.js";
export type {
  About,
  ClassificationRow,
  Coded,
  Codes,
  Concept,
  Fact,
  Facts,
  Found,
  HeldSeries,
  HeldVersion,
  Searched,
  VariantAsked,
  Watched,
  WhatClinVarSays,
} from "./tables.js";
export type { TablesSettings } from "@cascade-runtime/runtime";
export * from "./changes.js";
export * from "./connect/index.js";
export * from "./tools.js";
export {
  type Diagnostics,
  enteredRecordName,
  type HarmedFile,
  newPodKey,
  Refusal,
  type RefusalCode,
  Unconfirmed,
  type UnlockMethod,
  type UnlockRefusal,
  Unopened,
  type UnopenedOutcome,
  UnreadablePath,
} from "@cascade-runtime/runtime";
export {
  type Absence,
  type Backing,
  checkAbsence,
  checkCitation,
  checkRecordsAbsence,
  type Call,
  callsFor,
  type Cite,
  type Citation,
  type DateKind,
  type Fields,
  holdsRecords,
  isoDate,
  type Pointed,
  podRowsSource,
  type Ran,
  type Source,
  type Tie,
  type Verdict,
} from "./citations.js";
export {
  heldInWords,
  heldSaysNo,
  type HeldField,
  type HeldItem,
  type HeldPart,
} from "./held.js";
export { downloadsSource } from "./node/downloads.js";
export {
  type CheckedAbsence,
  type CheckedFact,
  type CheckedItem,
  type CheckedReply,
  checkReply,
  type CitedRecord,
  type FactField,
  type FilledFact,
  type PodFacts,
  podFactsOf,
  podEntryRows,
  podPersonRows,
  type PodReplyFact,
  pointsAtEntry,
  type RecordsReplyFact,
  type Reply,
  type ReplyChecking,
  type ReplyContract,
  type ReplyFact,
  numberedReply,
  replyErrors,
} from "./reply.js";
export {
  filled,
  podReplyParts,
  PRONOUNS,
  RECORDS_REPLY_CONTRACT,
  REPLY_CONTRACT,
  replyContract,
  replyExample,
  type ReplyParts,
} from "./reply-prompt.js";
export {
  FACT_FIELDS,
  recordsReplySchema,
  replySchema,
} from "./reply-schema.js";
export { sixWords, typedWords } from "./six-words.js";
export { codeStems, type CodeStems, terms, type Terms } from "./terms.js";
export { loopbackSignIn, type LoopbackOptions } from "./node/loopback.js";
export { configureTables } from "./node/resolved.js";

const beside = new Map<string, Promise<Tables>>();

function tablesFolder(pods: string): string {
  return join(absolute(pods), ".tables");
}

/**
 * The tables an app keeps for the pods in the folder: `.tables/` in it, beside `.answers/`, which holds the app's state
 * only (what it holds, which is current, which each pod opened with). Each version's files are in one folder for the
 * user, shared by every pods folder and app on the machine (`configureTables({ store })`, `CASCADE_TABLES_STORE`, else
 * the system's folder for an app's local data). The versions the package ships are read where it is installed, from the
 * databases it carries; any other version's rows are written there once, and its database built once, the first time
 * any process asks for it; the tables are checked against the
 * feeds in the background when first asked for, unless `cascade-runtime.json` turns `checkOnOpen` off; the first use
 * answers with the tables held, and a later one with what the check kept. With a `phase`, the copy, the builds and the
 * check are waited for and reported. The same tables are returned for the folder for as long as the process lives, and
 * are never copied or checked again; their lookups are answered from the databases, opened once and held, so there is
 * nothing to let go of when the last pod closes.
 */
export function tablesBeside(pods = "pods", phase?: Phase): Promise<Tables> {
  const folder = tablesFolder(pods);
  let found = beside.get(folder);
  if (found === undefined) {
    const finding = resolved().then(async (parts) => {
      const tables = parts.tablesIn(folder);
      if (phase === undefined) {
        void tables.start().catch(() => undefined);
        if (parts.local.config.tables.checkOnOpen)
          void tables.checkOnOpen().catch(() => undefined);
        return tables;
      }
      await phase(
        "Reading the reference tables the package carries into the shared tables folder…",
        () => tables.start(),
        async (bytes) =>
          startedOutcome(bytes, bytes === 0 ? [] : await tables.held()),
      );
      if (parts.local.config.tables.checkOnOpen) {
        let signal = new AbortController().signal;
        await phase(
          `Checking ${parts.local.config.tables.feeds.join(", ")} for newer tables…`,
          () => {
            signal = AbortSignal.timeout(CHECK_ON_OPEN_MS);
            return tables.check({ signal });
          },
          async (checked) =>
            checkedOutcome(checked, await tables.held(), signal.aborted),
        );
      }
      return tables;
    });
    found = finding;
    beside.set(folder, finding);
    finding.catch(() => beside.delete(folder));
  }
  return found;
}

/**
 * The pod in a folder on disk, given the tables of the folder it is in, or, with none, in memory, given the
 * package's starter copies; `options.title` is used only when the pod is new. With `options.secret`, a new pod is made
 * encrypted under it, and an encrypted pod opens with it, as typed or as `typedWords` cleans it; an encrypted pod that
 * does not open, or a secret given for a plaintext pod, throws `Unopened`. An app that holds a key of its own, 32
 * random bytes in a `Uint8Array`, gives it as `options.key` in place of a secret: the pod is sealed under it with no
 * Argon2id, and opens with it alone. A key that is not 32 random bytes, a string among
 * them, throws a TypeError, so that a passphrase is never taken for one.
 */
export async function openPod(
  folder?: string,
  options: {
    title?: string;
    secret?: string;
    key?: Uint8Array;
    /**
     * Opens an encrypted pod though the mark of its last commit is missing, when nothing else of it is harmed
     * (`Unopened.harmed`), and writes the mark again once the pod is open. The mark shows when changes
     * were taken away: without it the newest may be missing, so warn the person first, and give this only when they choose
     * it. The pod's `newestMayBeMissing` is then true.
     */
    acceptMissingMark?: boolean;
    /**
     * The store kept beside the pod (#1124), which its matcher runs over: `keptStore` of `@cascade-runtime/pod-store/node`
     * unless given. Any other keeps an encrypted pod's store in memory: only that one seals it.
     */
    store?: KeepStore;
    /** The app, as its package.json names it, `{ name, version }`, that every session on the pod writes through. */
    app?: AppPackage;
  } = {},
): Promise<Pod> {
  acceptOptions("openPod", options, {
    title: true,
    secret: true,
    key: true,
    acceptMissingMark: true,
    store: true,
    app: true,
  });
  const { store, app, ...rest } = options;
  const opening =
    app === undefined ? rest : { ...rest, app: appPackageUrl(app) };
  const resolvedParts = await resolved();
  const parts = {
    ...resolvedParts,
    ...(store === undefined
      ? {}
      : { keepStore: sealedOnlyByOurs(store, resolvedParts.keepStore) }),
  };
  if (folder === undefined) return openFolderPod(parts, folder, opening);
  return openFolderPod(
    { ...parts, tables: await tablesBeside(dirname(absolute(folder))) },
    folder,
    opening,
  );
}

/**
 * `store`, unless it is the runtime's own (`ours`), given no place beside an encrypted pod: a store that does not know to
 * seal it under the key would write it there in the clear, so it is kept in memory.
 */
function sealedOnlyByOurs(store: KeepStore, ours: KeepStore): KeepStore {
  if (store === ours) return store;
  return (pod, address, beside, inputs) =>
    store(pod, address, beside?.key === undefined ? beside : undefined, inputs);
}

/**
 * Whether `secret` opens the encrypted pod in `folder`, as typed or as `typedWords` cleans it, as `openPod` takes it:
 * true for the right secret, false for a wrong one. It reads only the pod's header and derives one key; it writes
 * nothing, loads no tables or records and opens no pod, so a pod open on the folder is left as it is. Throws `Unopened`
 * with `not encrypted` for a folder with no header, and with `malformed` or `unsupported version` for a header that is.
 */
export async function checkSecret(
  folder: string,
  secret: string,
): Promise<boolean> {
  return checkFolderSecret({ derive: argon2id }, folder, secret);
}

export type { Unlocking } from "./encrypted.js";

/**
 * Each harmed file of the encrypted pod in `folder`, opened with `opening`; none for a whole pod. It reads every file the
 * pod's sealed index names, so a changed one shows while the pod still opens, and a good copy may still exist. It writes
 * nothing and opens no pod, so a pod open on the folder is left as it is. In a folder that is still syncing, a file that
 * may not have arrived yet is told as `missing`: check again once it has finished. Files that are never sealed, as the
 * README, are not looked at. Throws `Unopened` for an `opening` that does not open the pod's header, and, with `not encrypted`, for a
 * folder with no header; a `Refusal` while the pod is written too often to be read.
 */
export function checkPod(
  folder: string,
  opening: Unlocking,
): Promise<readonly HarmedFile[]> {
  return checkFolderPod(folder, opening);
}

/**
 * The ways the encrypted pod in `folder` opens, in its header's order: each its `id`, whether it is a `passphrase` or a
 * `key`, its label, and when it was made. Reads only the pod's header, which is in the clear, so it asks for no secret.
 * Throws `Unopened`, `not encrypted`, for a folder with no header.
 */
export function unlockMethods(folder: string): Promise<UnlockMethod[]> {
  return folderMethods(folder);
}

/** What an app may say of the method it adds or puts in place. */
export interface UnlockLabel {
  /**
   * What tells the method from another of its kind, such as `keyring` or `passkey`: 1 to 100 characters. It is in the
   * pod's header in the clear, so it never names a person.
   */
  readonly label?: string;
}

/**
 * Adds a second way into the encrypted pod in `folder`, opened with `opening`, and gives it: `adding` opens the pod from
 * then on, beside what opened it before. Adding what opens the pod already changes nothing and gives that method, its
 * label as it was, so a run over many pods that stopped can be run again. As `replaceUnlockMethod` and
 * `removeUnlockMethod`, it writes the pod's header alone, whole or not at all, once `opening` is shown to open the pod's
 * files and the new header to open. Close the pod first: an opening made before the change refuses its next write,
 * saying to open the pod again.
 *
 * One change to a pod is made at a time: another refuses at once with the code `change-in-progress`. It returns only when
 * the change is in the pod, and can be called again whatever it threw. It throws `Unconfirmed` when the change may be in
 * the pod or not: the same call again settles it. After any other error the change is not in the pod. Every error has a
 * `code` and `diagnostics`, which hold nothing of the person's. The other two are the same.
 */
export async function addUnlockMethod(
  folder: string,
  opening: Unlocking,
  adding: Unlocking,
  { label }: UnlockLabel = {},
): Promise<UnlockMethod> {
  return made(
    await changeFolderMethods("addUnlockMethod", folder, opening, {
      add: adding,
      label,
    }),
  );
}

/**
 * Puts `replacement` in place of the method `id` of the encrypted pod in `folder`, as when a person changes their words,
 * and gives the new one, which keeps the label of the one replaced unless given another. `opening` may be the method
 * replaced or any other. Called again once the change is in the pod, it changes nothing and gives the method that
 * `replacement` opens, though `opening` be what it replaced. A copy of the pod made before still opens with the old one,
 * and so does this pod for whoever kept its old header: the data key is the same.
 */
export async function replaceUnlockMethod(
  folder: string,
  opening: Unlocking,
  id: string,
  replacement: Unlocking,
  { label }: UnlockLabel = {},
): Promise<UnlockMethod> {
  return made(
    await changeFolderMethods("replaceUnlockMethod", folder, opening, {
      replace: id,
      with: replacement,
      label,
    }),
  );
}

/**
 * Removes the method `id` from the encrypted pod in `folder`, and gives whether it removed it: false when the pod holds
 * no method of that id, as after a call that stopped, or for the id of another pod's. `opening` must be a method that stays, which shows that one works; so the last is never removed. An
 * earlier copy still opens with it, as `replaceUnlockMethod` says.
 */
export async function removeUnlockMethod(
  folder: string,
  opening: Unlocking,
  id: string,
): Promise<boolean> {
  const { wrote } = await changeFolderMethods(
    "removeUnlockMethod",
    folder,
    opening,
    { remove: id },
  );
  return wrote;
}

/**
 * Clears the lock of the encrypted pod in `folder`, which `opening` must open: for a person to choose, when
 * `change-in-progress` persists and no other app or device is changing the pod. The runtime takes over by itself only
 * the lock of a process it knows has ended. Nothing of the pod is written, and a lock cleared under a change
 * that was only slow loses no other change: that one refuses, with `header-changed`, if the header is no longer the one
 * it read. Does nothing when there is no lock.
 */
export function clearUnlockMethodsLock(
  folder: string,
  opening: Unlocking,
): Promise<void> {
  return clearFolderLock(folder, opening);
}

function made({ method }: MethodChanged): UnlockMethod {
  if (method === undefined)
    throw new Error("a change that adds gave no method");
  return method;
}
