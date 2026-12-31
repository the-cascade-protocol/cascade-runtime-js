import type { StoreCalls } from "@cascade-runtime/pod-store";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { Pod } from "./pod.js";
import type { ReadAnswer, ReadAsk, ReadName, Refused } from "./reads.js";

const READS: readonly ReadName[] = [
  "entries",
  "entry",
  "record",
  "counts",
  "imports",
  "import",
  "entriesOf",
  "candidates",
  "notes",
];

/**
 * The answer to one read asked by name: the store's own value, verbatim, `null` for an entry, a record or an import the
 * pod does not hold. The arguments go to the store's call as they came, all but `read`, so the store checks them. A
 * read the store refuses, or one it does not have, is `{ refused }` with the refusal's words; any other error is thrown.
 * Unlike `STORE_READS`, which the model's tools read through, it reshapes nothing.
 */
export function readStore<A extends ReadAsk>(
  store: Pick<StoreCalls, ReadName>,
  ask: A,
): ReadAnswer<A> | Refused {
  try {
    return answer(store, ask) as ReadAnswer<A>;
  } catch (error) {
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

/**
 * The answers to `asks`, each as `readStore` gives it, with the pod's revision for all of them. Both are taken inside one
 * call in the pod's queue (`pod.readAtRevision`), behind every call made before it, so no answer is older or newer than
 * the revision it comes with: an app that keeps them keeps that revision, and reads again once `pod.revision()`
 * or `pod.onRevision` says it differs. While `matchOwed` is true none of the answers is final: something brought into the pod
 * is not matched yet, or the pod's open has yet to give it the app's newer tables, so a count may count one thing twice, the review list may lack an item, and a "do not take" may
 * stand apart from an active order of the same medicine.
 */
export async function readPod(
  pod: Pick<Pod, "readAtRevision">,
  asks: readonly ReadAsk[],
): Promise<{
  readonly revision: string;
  readonly matchOwed: boolean;
  readonly answers: readonly (ReadAnswer<ReadAsk> | Refused)[];
}> {
  const { revision, matchOwed, value } = await pod.readAtRevision((store) =>
    asks.map((ask) => readStore(store, ask)),
  );
  return { revision, matchOwed, answers: value };
}

/** An ask's arguments: all but `read`. */
function argumentsOf<T extends { readonly read: string }>(
  ask: T,
): Omit<T, "read"> {
  return Object.fromEntries(
    Object.entries(ask).filter(([name]) => name !== "read"),
  ) as Omit<T, "read">;
}

/** An id as the store takes it: a string, whatever an app that sends untyped JSON put there. */
function idOf(id: unknown, read: ReadName): string {
  if (typeof id !== "string")
    throw new Refusal(`the ${read} read needs an id, a string`);
  return id;
}

/** The records of an `entriesOf` ask: an array of strings. */
function recordsOf(records: unknown): string[] {
  if (
    !Array.isArray(records) ||
    records.some((record) => typeof record !== "string")
  )
    throw new Refusal("the entriesOf read needs records, an array of strings");
  return records as string[];
}

function answer(store: Pick<StoreCalls, ReadName>, ask: ReadAsk): unknown {
  if (typeof ask !== "object" || ask === null)
    throw new Refusal("a read's ask is an object that names its read");
  switch (ask.read) {
    case "entries":
      return store.entries(argumentsOf(ask));
    case "entry": {
      const { id, ...options } = argumentsOf(ask);
      return store.entry(idOf(id, ask.read), options) ?? null;
    }
    case "record": {
      const { id, ...options } = argumentsOf(ask);
      return store.record(idOf(id, ask.read), options) ?? null;
    }
    case "counts":
      return store.counts(argumentsOf(ask));
    case "imports":
      return store.imports(argumentsOf(ask));
    case "import":
      return store.import(idOf(ask.id, ask.read)) ?? null;
    case "entriesOf":
      return store.entriesOf(recordsOf(ask.records));
    case "candidates":
      return store.candidates(argumentsOf(ask));
    case "notes":
      return store.notes(argumentsOf(ask));
  }
  throw new Refusal(
    `there is no read ${JSON.stringify((ask as { read?: unknown }).read)}: the reads are ${READS.join(", ")}`,
  );
}
