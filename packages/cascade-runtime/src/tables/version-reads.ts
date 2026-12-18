import type { Triple } from "@cascade-runtime/runtime";
import { notation, type Row, rowsAbout } from "../rows.js";
import type { TablesContext } from "./types.js";
import type { VersionIndexes } from "./version-indexes.js";

/** A page of the codes a search found, and how many it found. */
export interface Matched {
  readonly total: number;
  readonly codes: readonly string[];
}

/**
 * What the lookups behind `Tables` read of a held version: one seam, which the version's N-Triples and the listing and
 * index kept beside them answer in a browser (`TextReads`), and a SQLite file of the version answers on Node
 * (`SqlReads`). Both answer the same, in the same order.
 */
export interface VersionReads {
  /** Whether a version's index by code and its listing are kept beside its rows, which these reads read. */
  readonly derives: boolean;
  /** The rows whose subject is `subject`, in the order of their N-Triples lines. */
  rowsAbout(version: string, subject: string): Promise<Row[]>;
  /**
   * The row subjects each code finds, by the properties the vocabulary says the version's kind is found by, each list
   * sorted; a code that finds none is left out, and so is every code of a kind found by its rows' subjects alone.
   */
  found(
    version: string,
    codes: readonly string[],
  ): Promise<ReadonlyMap<string, readonly string[]>>;
  /** In a mapping version, the codes the code maps to, sorted; a precise ingredient is not one. */
  mapsTo(version: string, code: string): Promise<readonly string[]>;
  /** In a product ingredients version, the code's precise ingredients, sorted. */
  precise(version: string, code: string): Promise<readonly string[]>;
  /** In a product ingredients version, the first code with a precise ingredient: none when it states none. */
  stating(version: string): Promise<string | undefined>;
  /** In a mapping version, the codes mapped to the code, in the order of their notations. */
  mappedFrom(version: string, target: string): Promise<readonly string[]>;
  /** The code the version lists or maps to written so, the first in the order of notations. */
  codeNamed(version: string, written: string): Promise<string | undefined>;
  /**
   * In the versions, the codes they list that are `wanted` (lowercased), as written or as an IRI, or whose name in the
   * first of `names` that names them holds it; every code for nothing wanted. In the order of their notations, each
   * once, `size` of them after the first `offset`.
   */
  search(
    versions: readonly string[],
    names: readonly string[],
    wanted: string,
    offset: number,
    size: number,
  ): Promise<Matched>;
  /** The rows the codes find, as `References.rows` gives them, with what it needs beside the rows made first. */
  triples(version: string, codes: ReadonlySet<string>): Promise<Triple[]>;
  /** Makes ready what a first lookup of each version would: the bytes written. */
  keep(versions: readonly string[]): Promise<number>;
  /** Drops what was made of a version that is no longer current. */
  forget(version: string): void;
}

/** The reads over a version's N-Triples and the listing and index kept beside them, as `VersionIndexes` makes them. */
export class TextReads implements VersionReads {
  readonly derives = true;
  readonly #context: Pick<TablesContext, "references" | "terms">;
  readonly #indexes: VersionIndexes;

  constructor(
    context: Pick<TablesContext, "references" | "terms">,
    indexes: VersionIndexes,
  ) {
    this.#context = context;
    this.#indexes = indexes;
  }

  async rowsAbout(version: string, subject: string): Promise<Row[]> {
    return rowsAbout(await this.#indexes.text(version), subject);
  }

  async found(
    version: string,
    codes: readonly string[],
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    const index = await this.#indexes.codesIn(version);
    return new Map(
      codes.flatMap((code) => {
        const subjects = index.get(code);
        return subjects === undefined || subjects.length === 0
          ? []
          : [[code, subjects] as const];
      }),
    );
  }

  async mapsTo(version: string, code: string): Promise<readonly string[]> {
    const { mapsTo } = await this.#indexes.listed(version);
    return Object.hasOwn(mapsTo, code) ? mapsTo[code]! : [];
  }

  async precise(version: string, code: string): Promise<readonly string[]> {
    const { precise } = await this.#indexes.listed(version);
    return Object.hasOwn(precise, code) ? precise[code]! : [];
  }

  async stating(version: string): Promise<string | undefined> {
    return Object.keys((await this.#indexes.listed(version)).precise)[0];
  }

  async mappedFrom(
    version: string,
    target: string,
  ): Promise<readonly string[]> {
    return (await this.#indexes.mappedFrom(version)).get(target) ?? [];
  }

  async codeNamed(
    version: string,
    written: string,
  ): Promise<string | undefined> {
    return (await this.#indexes.notationsIn(version)).get(written);
  }

  async search(
    versions: readonly string[],
    names: readonly string[],
    wanted: string,
    offset: number,
    size: number,
  ): Promise<Matched> {
    const [codes, { uriSpaces }] = await Promise.all([
      this.#indexes.mergedCodes(versions),
      this.#context.terms(),
    ]);
    const named =
      wanted === ""
        ? undefined
        : await Promise.all(
            names.map(
              async (version) => (await this.#indexes.listed(version)).names,
            ),
          );
    const matched =
      named === undefined
        ? codes
        : codes.filter(
            (code) =>
              named
                .find((each) => Object.hasOwn(each, code))
                ?.[code]?.includes(wanted) === true ||
              (code.slice(-wanted.length).toLowerCase() === wanted &&
                (code.toLowerCase() === wanted ||
                  notation(uriSpaces, code).toLowerCase() === wanted)),
          );
    return {
      total: matched.length,
      codes: matched.slice(offset, offset + size),
    };
  }

  async triples(
    version: string,
    codes: ReadonlySet<string>,
  ): Promise<Triple[]> {
    // The rows are found by an index beside them, which is made now if the version came without one.
    await this.#indexes.codesIn(version);
    const [references, terms] = await Promise.all([
      this.#context.references(),
      this.#context.terms(),
    ]);
    return references.rows(version, { codes, terms });
  }

  keep(versions: readonly string[]): Promise<number> {
    return this.#indexes.keep(versions);
  }

  forget(version: string): void {
    this.#indexes.forget(version);
  }
}
