import {
  type Files,
  type StoreFactory,
  tableTerms,
} from "@cascade-runtime/runtime";
import { LISTING_FORMAT } from "../rows.js";
import { DATABASE_FORMAT } from "./version-database.js";

/**
 * The shape of an index by code. Bump it whenever the output of `rowsByCode` changes shape: an old file is found by its
 * name alone. The test "pins the index shape" in shared-tables.test.ts fails when the shape moves.
 */
export const CODES_FORMAT = 1;

/** What a version's derived files are named by, each a short hash of what the file is derived from. */
export interface Derivations {
  /** Of the properties the vocabulary says each kind's rows are found by. */
  readonly codes: string;
  /** Of the listing's format and the vocabulary's code systems. */
  readonly listed: string;
}

async function shortHash(of: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(of)),
  );
  return [...new Uint8Array(digest).subarray(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * The names the files derived from a version's rows carry, for a vocabulary's terms: two vocabularies that derive a
 * file differently never write the same file, and one that derives it alike shares it.
 */
export async function derivationsOf({
  foundBy,
  uriSpaces,
}: {
  readonly foundBy: ReadonlyMap<string, readonly string[]>;
  readonly uriSpaces: readonly string[];
}): Promise<Derivations> {
  const kinds = [...foundBy]
    .map(([kind, properties]) => [kind, [...properties].sort()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const [codes, listed] = await Promise.all([
    shortHash(["codes", CODES_FORMAT, kinds]),
    shortHash(["listed", LISTING_FORMAT, uriSpaces]),
  ]);
  return { codes, listed };
}

/**
 * What a version's database is named by beside its stem: a short hash of the database's format, the listing's format (the database holds what `listing` and `notation` return) and of what the
 * vocabulary contributes to it, the URI spaces of its code systems and the properties the version's kind is found by.
 */
export function databaseDerivation(
  {
    uriSpaces,
    foundBy,
  }: {
    readonly uriSpaces: readonly string[];
    readonly foundBy: readonly string[];
  },
  listingFormat: number = LISTING_FORMAT,
): Promise<string> {
  return shortHash([
    "sqlite",
    DATABASE_FORMAT,
    listingFormat,
    uriSpaces,
    [...foundBy].sort(),
  ]);
}

/** `derivationsOf` the terms the vocabulary gives, made once per vocabulary. */
export async function derivationsIn(
  vocabulary: Files,
  newStore: StoreFactory,
): Promise<Derivations> {
  return derivationsOf(await tableTerms(vocabulary, newStore));
}
