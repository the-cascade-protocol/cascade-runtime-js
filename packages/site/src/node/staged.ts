import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkout } from "@cascade-runtime/runtime/node";

/**
 * Refuses a staged package built from another commit than the workspace is at, which would run with that commit's code.
 * The workspace's commit is the one `npm run build:package` records, `checkout(root).commit`, so a checkout the
 * compatibility tooling merged partners into is current for a package built on it.
 */
export async function assertStagedCurrent(
  stage: string,
  root: string,
): Promise<void> {
  const built = (
    JSON.parse(readFileSync(join(stage, "package.json"), "utf8")) as {
      cascadeRuntime?: { commit?: string };
    }
  ).cascadeRuntime?.commit;
  const at = (await checkout(root))?.commit;
  if (at === undefined) throw new Error(`${root} is no git checkout`);
  if (built !== at)
    throw new Error(
      `${stage} was built from ${built ?? "an unknown commit"}, not from ${at}; run npm run build:package first`,
    );
}
