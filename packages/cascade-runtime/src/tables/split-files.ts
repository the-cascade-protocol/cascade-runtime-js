import { CODES, type Files, relative } from "@cascade-runtime/runtime";
import { HELD, INDEX } from "./constants.js";
import type { Derivations } from "./derived-names.js";
import { LISTED } from "./starter.js";

/** What follows a version's file stem in its rows' file, the one file of a version that is named by its content alone. */
const ROWS = ".ttl";

/**
 * The files of an app's tables as `Tables` reads them, in two places: the app's state, `references.ttl` and
 * `tables.json`, in `state`, beside the app's pods; and every other file, each version's rows, listings and indexes, in
 * `shared`, one folder for every app, test run and baseline on the machine.
 *
 * What `shared` holds is published reference data in files named by the hash of their content: no person data, nothing
 * mutable, no pointer to which version is current (that is `references.ttl`, beside the pods). Sharing it therefore
 * carries no state from one app, run or baseline to another. A version's rows are written once and never changed; a
 * listing or an index beside them is derived from them for the vocabulary the writer holds, and its name carries what
 * it is derived from (`<stem>.<derivation>.listed.json`), so two vocabularies never write the same file. Callers name
 * those files without the derivation, as `<stem>.listed.json` and `<stem>.codes.json`.
 *
 * On Node no listing or index is written: each version's database, built from its rows, is kept in the same folder by
 * `versionDatabases`, named the same way, and answers the lookups.
 *
 * A pods folder kept before the shared folder existed holds its versions' files in `state`: they are read when `shared`
 * has none, and listed with what `shared` holds, so a version is never copied from them or written again.
 */
export class SplitFiles implements Files {
  readonly iri: string;

  #derived: Promise<Derivations> | undefined;

  /**
   * `derivations` gives what the files derived from rows are named by; without it they are named as callers name them,
   * which is right only where no other vocabulary reads the folder.
   */
  constructor(
    readonly state: Files,
    readonly shared: Files,
    private readonly derivations?: () => Promise<Derivations>,
  ) {
    this.iri = state.iri;
  }

  /** The path in the shared folder: a derived file's name with its derivation, any other as it is. */
  async #named(path: string): Promise<string> {
    if (this.derivations === undefined) return path;
    const derived = (this.#derived ??= this.derivations());
    derived.catch(() => {
      if (this.#derived === derived) this.#derived = undefined;
    });
    for (const [suffix, kind] of [
      [CODES, "codes"],
      [LISTED, "listed"],
    ] as const)
      if (path.endsWith(suffix))
        return `${path.slice(0, -suffix.length)}.${(await derived)[kind]}${suffix}`;
    return path;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    if (isState(path)) return this.state.read(path);
    return (
      (await this.shared.read(await this.#named(path))) ?? this.state.read(path)
    );
  }

  async readRange(
    pathOrIri: string,
    start: number,
    length: number,
  ): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    for (const [files, at] of isState(path)
      ? [[this.state, path] as const]
      : [
          [this.shared, await this.#named(path)] as const,
          [this.state, path] as const,
        ]) {
      const bytes =
        files.readRange === undefined
          ? rangeOf(await files.read(at), start, length)
          : await files.readRange(at, start, length);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }

  /**
   * A version's rows are written only when there are none, whole and flushed to storage before they are at their path,
   * or not at all: of two processes filling the same version at once one wins and the other's file is deleted. Rows
   * already there that are not these (a file cut short, or changed) are replaced whole, as the name of a version is the
   * hash of its rows and the caller has verified these. Where the link fails for any reason but a full disk (the folder has no hard links),
   * the rows are written as the other files are, which two processes write the same bytes to.
   */
  async write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    const path = relative(this, pathOrIri);
    if (isState(path)) return this.state.write(path, bytes);
    const at = await this.#named(path);
    if (path.endsWith(ROWS) && this.shared.writeNew !== undefined) {
      try {
        if (await this.shared.writeNew(at, bytes, true)) return;
        if (sameBytes(await this.shared.read(at), bytes)) return;
      } catch (error) {
        if (!withoutLinks(error)) throw error;
      }
      return (this.shared.writeFlushed ?? this.shared.write).call(
        this.shared,
        at,
        bytes,
      );
    }
    return this.shared.write(at, bytes);
  }

  async list(folder: string): Promise<string[]> {
    const [shared, state] = await Promise.all([
      this.shared.list(folder),
      this.state.list(folder),
    ]);
    return [...new Set([...shared, ...state])].sort();
  }
}

/**
 * The codes of an error that says the write cannot go on: a full disk or a quota is the same for a second attempt, so
 * it is thrown at once. Any other error from the hard link (the volume has none, and says so by a code that varies by
 * system) leaves one attempt of the rows written like the other files, whose own error is thrown if it fails.
 */
const STOPS = new Set(["ENOSPC", "EDQUOT"]);

function withoutLinks(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === undefined || !STOPS.has(code);
}

function sameBytes(held: Uint8Array | undefined, bytes: Uint8Array): boolean {
  return (
    held !== undefined &&
    held.length === bytes.length &&
    held.every((byte, at) => byte === bytes[at])
  );
}

function isState(path: string): boolean {
  return path === INDEX || path === HELD;
}

/** The part of the bytes `readRange` names, as a file's own `readRange` gives it. */
function rangeOf(
  bytes: Uint8Array | undefined,
  start: number,
  length: number,
): Uint8Array | undefined {
  if (bytes === undefined) return undefined;
  const from = start < 0 ? Math.max(0, bytes.length + start) : start;
  return bytes.subarray(from, from + length);
}
