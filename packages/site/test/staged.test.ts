import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { git } from "@cascade-runtime/runtime/node";
import { assertStagedCurrent } from "../src/node/staged.js";

const as = (email: string): string[] => [
  "-c",
  "user.name=test",
  "-c",
  `user.email=${email}`,
];

describe("A staged package is current · assertStagedCurrent", () => {
  let folder: string;
  let stage: string;
  let first: string;
  let partner: string;

  const stagedAt = async (commit: string): Promise<void> => {
    await writeFile(
      join(stage, "package.json"),
      JSON.stringify({ cascadeRuntime: { commit } }),
    );
  };

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "stg-"));
    stage = join(folder, "stage");
    await mkdir(stage);
    const root = join(folder, "root");
    await mkdir(root);
    await git(root, "init", "--quiet", "--initial-branch=main");
    await writeFile(join(root, "a.txt"), "a\n");
    await git(root, "add", ".");
    await git(root, ...as("a@example.org"), "commit", "--quiet", "-m", "a");
    first = (await git(root, "rev-parse", "HEAD")).trim();
    await git(root, "checkout", "--quiet", "-b", "partner");
    await writeFile(join(root, "b.txt"), "b\n");
    await git(root, "add", ".");
    await git(root, ...as("a@example.org"), "commit", "--quiet", "-m", "b");
    partner = (await git(root, "rev-parse", "HEAD")).trim();
    await git(root, "checkout", "--quiet", "main");
    folder = root;
    stage = join(root, "..", "stage");
  });

  after(() => rm(join(folder, ".."), { recursive: true, force: true }));

  it("is, on a checkout where the tooling merged a partner, for the package built on it, and is not for one built at another commit", async () => {
    await git(
      folder,
      ...as("compatibility@invalid"),
      "merge",
      "--quiet",
      "--no-ff",
      "--no-edit",
      "partner",
    );
    await stagedAt(partner);
    await assertStagedCurrent(stage, folder);
    await stagedAt(first);
    await assert.rejects(
      assertStagedCurrent(stage, folder),
      /was built from .*, not from .*; run npm run build:package first/,
    );
  });
});
