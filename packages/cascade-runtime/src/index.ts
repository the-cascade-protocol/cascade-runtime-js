import { dirname, join, resolve as absolute } from "node:path";
import { appPackageUrl, type AppPackage } from "@cascade-runtime/runtime";
import { argon2id } from "@cascade-runtime/runtime/node";
import { resolved } from "./node/resolved.js";
import { acceptOptions } from "./options.js";
import { checkedOutcome, startedOutcome } from "./outcomes.js";
import type { Phase } from "./phase.js";
import type { UnlockMethod } from "@cascade-runtime/runtime";
import type { Unlocking } from "./encrypted.js";
import {
  changeFolderMethods,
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
export { readStore } from "./read-store.js";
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
  newPodKey,
  Refusal,
  type UnlockMethod,
  Unopened,
  type UnopenedOutcome,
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

/** How many pods opened by `openPod` from each folder's tables are open or opening, by the folder of the tables. */
const holding = new Map<string, number>();

function tablesFolder(pods: string): string {
  return join(absolute(pods), ".tables");
}

/**
 * Counts a pod opened from the folder's tables until the function returned is called. The call that ends the last
 * count releases the folder's tables, which stay in `beside`, once what they began in the background has ended, unless
 * a pod is opened from them again before then.
 */
function holdTablesBeside(pods: string): () => void {
  const folder = tablesFolder(pods);
  holding.set(folder, (holding.get(folder) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (holding.get(folder) ?? 1) - 1;
    if (left > 0) {
      holding.set(folder, left);
      return;
    }
    holding.delete(folder);
    void beside
      .get(folder)
      ?.then(async (tables) => {
        await tables.idle();
        if (!holding.has(folder)) tables.release();
      })
      .catch(() => undefined);
  };
}

/**
 * The tables an app keeps for the pods in the folder: `.tables/` in it, beside `.answers/`, copied whole from the
 * starter copies and checked against the feeds in the background when first asked for, unless `cascade-runtime.json`
 * turns `checkOnOpen` off; the first use answers with the tables held, and a later one with what the check kept. With a
 * `phase`, the copy and the check are waited for and reported. The same tables are returned for the folder for as long
 * as the process lives, and are never copied or checked again; once the last pod `openPod` opened from the folder has
 * closed and the copy and the check have ended, they let go of what they read and worked out, which the next use reads
 * again from the store.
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
        "Reading the reference tables the package carries into pods/.tables…",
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
 * Argon2id, in a header of version 1.4, and opens with it alone. A key that is not 32 random bytes, a string among
 * them, throws a TypeError, so that a passphrase is never taken for one.
 */
export async function openPod(
  folder?: string,
  options: {
    title?: string;
    secret?: string;
    key?: Uint8Array;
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
  const pods = dirname(absolute(folder));
  const release = holdTablesBeside(pods);
  try {
    const pod = await openFolderPod(
      { ...parts, tables: await tablesBeside(pods) },
      folder,
      opening,
    );
    const close = pod.close.bind(pod);
    pod.close = async () => {
      try {
        await close();
      } finally {
        release();
      }
    };
    return pod;
  } catch (error) {
    release();
    throw error;
  }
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
 * The ways the encrypted pod in `folder` opens, in its header's order: each its `id`, whether it is a `passphrase` or a
 * `key`, and when it was made. Reads only the pod's header, which is in the clear, so it asks for no secret. Throws
 * `Unopened`, `not encrypted`, for a folder with no header.
 */
export function unlockMethods(folder: string): Promise<UnlockMethod[]> {
  return folderMethods(folder);
}

/**
 * Adds a second way into the encrypted pod in `folder`, opened with `opening`, and gives it: `adding` opens the pod from
 * then on, beside what opened it before. Adding what opens the pod already changes nothing and gives that method, so a
 * run over many pods that stopped can be run again. As `replaceUnlockMethod` and `removeUnlockMethod`, it writes the
 * pod's header alone, whole or not at all, once the new header is shown to open. Close the pod first, and change one
 * pod's methods from one process at a time: an opening made before the change refuses its next write, saying to open
 * the pod again.
 */
export async function addUnlockMethod(
  folder: string,
  opening: Unlocking,
  adding: Unlocking,
): Promise<UnlockMethod> {
  return made(await changeFolderMethods(folder, opening, { add: adding }));
}

/**
 * Puts `replacement` in place of the method `id` of the encrypted pod in `folder`, as when a person changes their words,
 * and gives the new one. `opening` may be the method replaced or any other. A copy of the pod made before still opens
 * with the old one, and so does this pod for whoever kept its old header: the data key is the same.
 */
export async function replaceUnlockMethod(
  folder: string,
  opening: Unlocking,
  id: string,
  replacement: Unlocking,
): Promise<UnlockMethod> {
  return made(
    await changeFolderMethods(folder, opening, {
      replace: id,
      with: replacement,
    }),
  );
}

/**
 * Removes the method `id` from the encrypted pod in `folder`. `opening` must be a method that stays, which shows that
 * one works; so the last is never removed. An earlier copy still opens with it, as `replaceUnlockMethod` says.
 */
export async function removeUnlockMethod(
  folder: string,
  opening: Unlocking,
  id: string,
): Promise<void> {
  await changeFolderMethods(folder, opening, { remove: id });
}

function made(method: UnlockMethod | undefined): UnlockMethod {
  if (method === undefined)
    throw new Error("a change that adds gave no method");
  return method;
}
