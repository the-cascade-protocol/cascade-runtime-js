import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimProfiles } from "./claiming.js";
import { openedAt } from "./perf-job.js";
import { pullOfShape } from "./store-shapes.js";
import { subjectSession, written } from "./writing.js";

/** How many files of an encrypted pod each act wrote: new ones, and ones written again. */
export type FilesWritten = Readonly<
  Record<"import" | "match" | "edit", number>
>;

/** When each file under `folder` was last written, and its size. */
async function filesOf(folder: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const each of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }))
    if (each.isFile()) {
      const path = join(each.parentPath, each.name);
      const { mtimeMs, size } = await stat(path);
      found.set(path, `${mtimeMs} ${size}`);
    }
  return found;
}

/** The files an encrypted pod of a hundred records is written by an import, its match and one judgment of the person's. */
export async function filesWritten(): Promise<FilesWritten> {
  const folder = await mkdtemp(join(tmpdir(), "store-files-"));
  try {
    const at = join(folder, "pod");
    const pod = await openedAt(at, true);
    const session = await subjectSession(pod);
    let before = await filesOf(at);
    const wrote = async (act: () => Promise<unknown>): Promise<number> => {
      await act();
      const after = await filesOf(at);
      const count = [...after].filter(
        ([path, is]) => before.get(path) !== is,
      ).length;
      before = after;
      return count;
    };
    const pull = await pullOfShape("prescriptions", 100);
    let activity: string | undefined;
    let profiles: readonly string[] = [];
    const counts = {
      import: await wrote(async () => {
        const done = written(await session.import(pull, { match: false }));
        ({ activity, unclaimedProfiles: profiles } = done);
      }),
      edit: await wrote(() => claimProfiles(pod, session, profiles)),
      match: await wrote(() => pod.match(activity)),
    };
    await pod.close();
    return counts;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
