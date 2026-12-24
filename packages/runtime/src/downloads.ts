import { archiveEntryBytes, zipDirectory } from "./archives.js";
import { Refusal } from "./step.js";

/** What `unzipped` throws for a zip with no end of central directory record, as a download cut off is. */
export class TornZip extends Refusal {
  constructor(
    /** The zip, by its path in the files read. */
    readonly file: string,
  ) {
    super(`${file} is no zip: it has no end of central directory record`);
  }
}

/** The most a download's files may come to together: a portal's is tens of megabytes. */
export const MOST_UNZIPPED = 512 * 1024 * 1024;
const ZIP = /\.zip$/i;

/**
 * Each file of a zip a person downloaded, by its path under the zip's own `name`, read as a pod's own archives are
 * (`zipDirectory`): folders and macOS's `__MACOSX/` passed over, each file stored or deflated and checked against its
 * CRC. A zip it holds is read the same way, as a folder of its files under its path; one held in that is a file. A zip
 * that is torn, outside the profile, holds a path that is no path or a path twice, or whose files come to more than
 * `MOST_UNZIPPED` with those of the zips it holds, is refused, naming why.
 */
export async function unzipped(
  name: string,
  bytes: Uint8Array,
): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  await unzipInto(files, name, bytes, MOST_UNZIPPED, true);
  return files;
}

/** Puts each file of the zip into `files`, reading each zip it holds as well when `deeper`; returns what they came to. */
async function unzipInto(
  files: Map<string, Uint8Array>,
  name: string,
  bytes: Uint8Array,
  most: number,
  deeper: boolean,
): Promise<number> {
  const no = (why: string) => new Refusal(`${name} is no zip: ${why}`);
  const range = (start: number, length: number) =>
    bytes.slice(start, start < 0 ? undefined : start + length);
  const entries = await zipDirectory(
    name,
    async (start, length) => range(start, length),
    {
      refused: no,
      torn: () => new TornZip(name),
      mostDeclared: most,
      tooLarge: () =>
        new Refusal(
          `${name} is too large to import: its files come to more than ${MOST_UNZIPPED / 1024 / 1024} MiB`,
        ),
      held: (path) => path.startsWith("__MACOSX/") || undefined,
    },
  );
  const source = {
    read: () => Promise.resolve(bytes),
    readRange: (_: string, start: number, length: number) =>
      Promise.resolve(range(start, length)),
  };
  let total = entries.reduce((sum, { size }) => sum + size, 0);
  for (const entry of entries) {
    const file = await archiveEntryBytes(source, entry);
    const path = `${name}/${entry.path}`;
    if (deeper && ZIP.test(entry.path))
      total += await unzipInto(files, path, file, most - total, false);
    else {
      if (files.has(path)) throw no(`it holds ${entry.path} twice`);
      files.set(path, file);
    }
  }
  return total;
}
