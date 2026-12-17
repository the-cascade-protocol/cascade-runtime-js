import type { StoreCalls } from "@cascade-runtime/pod-store";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { ReadAnswer, ReadAsk, ReadName, Refused } from "./reads.js";

const READS: readonly ReadName[] = [
  "entries",
  "entry",
  "record",
  "counts",
  "imports",
  "import",
  "entriesOf",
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

/** An ask's arguments: all but `read`. */
function argumentsOf<T extends { readonly read: string }>(
  ask: T,
): Omit<T, "read"> {
  return Object.fromEntries(
    Object.entries(ask).filter(([name]) => name !== "read"),
  ) as Omit<T, "read">;
}

function answer(store: Pick<StoreCalls, ReadName>, ask: ReadAsk): unknown {
  if (typeof ask !== "object" || ask === null)
    throw new Refusal("a read's ask is an object that names its read");
  switch (ask.read) {
    case "entries":
      return store.entries(argumentsOf(ask));
    case "entry": {
      const { id, ...options } = argumentsOf(ask);
      return store.entry(id, options) ?? null;
    }
    case "record": {
      const { id, ...options } = argumentsOf(ask);
      return store.record(id, options) ?? null;
    }
    case "counts":
      return store.counts(argumentsOf(ask));
    case "imports":
      return store.imports(argumentsOf(ask));
    case "import":
      return store.import(ask.id) ?? null;
    case "entriesOf":
      return store.entriesOf(ask.records);
    case "notes":
      return store.notes(argumentsOf(ask));
  }
  throw new Refusal(
    `there is no read ${JSON.stringify((ask as { read?: unknown }).read)}: the reads are ${READS.join(", ")}`,
  );
}
