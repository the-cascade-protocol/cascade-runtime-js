// How every list call of the store pages (#1124): one page shape, one limit rule, one cursor.
import { Refusal } from "@cascade-runtime/runtime/refusal";

/** A page of a list call: its items, and `next` to pass back as `cursor` for the page after, absent on the last. */
export interface Page<T> {
  readonly items: readonly T[];
  readonly next?: string;
}

/** How many items a page holds when the call names no limit, and the most it holds. */
export const LIMIT = 50;
const MOST = 500;

/** The page size a call asked for: 50 when it names none, at most 500; refused when it is no whole number above 0. */
export function pageLimit(limit: number | undefined): number {
  if (limit === undefined) return LIMIT;
  if (!Number.isInteger(limit) || limit < 1)
    throw new Refusal(
      `limit is a whole number from 1 to ${MOST}, not ${limit}`,
    );
  return Math.min(limit, MOST);
}

/**
 * A cursor: the query it pages, and the sort key of the last item a page held, as JSON in unpadded base64url, the same
 * in a browser as on Node. Opaque to the caller. A list sorted by what a write can change gives `revision`, the pod's, so
 * that a cursor read after a write is refused rather than skipping a row or listing it twice.
 */
export function toCursor(
  query: Readonly<Record<string, unknown>>,
  key: readonly unknown[],
  revision?: number,
): string {
  const text = JSON.stringify({ query: canonical(query), key, revision });
  const binary = String.fromCharCode(...new TextEncoder().encode(text));
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The sort key a cursor carries, refused when it is no cursor or was given for another query. */
export function fromCursor(
  cursor: string,
  query: Readonly<Record<string, unknown>>,
): unknown[] {
  let read: unknown;
  try {
    const binary = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    read = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(binary, (char) => char.charCodeAt(0)),
      ),
    );
  } catch {
    throw new Refusal(`not a cursor: ${cursor}`);
  }
  if (
    typeof read !== "object" ||
    read === null ||
    !Array.isArray((read as { key?: unknown }).key)
  )
    throw new Refusal(`not a cursor: ${cursor}`);
  const { query: of, key } = read as { query?: unknown; key: unknown[] };
  if (JSON.stringify(of) !== JSON.stringify(canonical(query)))
    throw new Refusal(
      "this cursor was given for another query: ask again with the same filters and sort, or without a cursor",
    );
  return key;
}

/** A query's parameters in one order, with the ones not given left out, so one query always reads the same. */
function canonical(
  query: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(query)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** A parameter that takes one of a few words, refused when it is another. */
export function oneOf<T extends string>(
  name: string,
  value: string | undefined,
  words: readonly T[],
): T | undefined {
  if (value === undefined) return undefined;
  if (!(words as readonly string[]).includes(value))
    throw new Refusal(`${name} is one of ${words.join(", ")}, not ${value}`);
  return value as T;
}

/** The pod revision a cursor was cut at, or undefined when it holds none; its shape is read by `fromCursor`. */
export function cursorRevision(cursor: string): unknown {
  const text = new TextDecoder().decode(
    Uint8Array.from(atob(cursor.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    ),
  );
  return (JSON.parse(text) as { revision?: unknown }).revision;
}
