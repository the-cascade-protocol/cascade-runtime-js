import { type Files, relative } from "@cascade-runtime/runtime";
import { HELD, INDEX } from "./constants.js";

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
 * listing or an index beside them is derived from them for the vocabulary the writer holds, and replaced whole when a
 * reader finds it built for another.
 *
 * A pods folder kept before the shared folder existed holds its versions' files in `state`: they are read when `shared`
 * has none, and listed with what `shared` holds, so a version is never copied from them or written again.
 */
export class SplitFiles implements Files {
  readonly iri: string;

  constructor(
    readonly state: Files,
    readonly shared: Files,
  ) {
    this.iri = state.iri;
  }

  async read(pathOrIri: string): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    if (isState(path)) return this.state.read(path);
    return (await this.shared.read(path)) ?? this.state.read(path);
  }

  async readRange(
    pathOrIri: string,
    start: number,
    length: number,
  ): Promise<Uint8Array | undefined> {
    const path = relative(this, pathOrIri);
    for (const files of isState(path)
      ? [this.state]
      : [this.shared, this.state]) {
      const bytes =
        files.readRange === undefined
          ? rangeOf(await files.read(path), start, length)
          : await files.readRange(path, start, length);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }

  /**
   * A version's rows are written only when there are none, whole or not at all: of two processes filling the same
   * version at once one wins and the other's file is deleted. Where the shared folder cannot do that (it has no hard
   * links), the rows are written as the other files are, which two processes write the same bytes to.
   */
  async write(pathOrIri: string, bytes: Uint8Array): Promise<void> {
    const path = relative(this, pathOrIri);
    if (isState(path)) return this.state.write(path, bytes);
    if (path.endsWith(ROWS) && this.shared.writeNew !== undefined) {
      try {
        await this.shared.writeNew(path, bytes);
        return;
      } catch {
        // Written below, as any other file is.
      }
    }
    return this.shared.write(path, bytes);
  }

  async list(folder: string): Promise<string[]> {
    const [shared, state] = await Promise.all([
      this.shared.list(folder),
      this.state.list(folder),
    ]);
    return [...new Set([...shared, ...state])].sort();
  }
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
