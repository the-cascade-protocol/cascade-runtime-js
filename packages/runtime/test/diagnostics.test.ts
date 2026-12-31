import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import { Unopened } from "../src/encryption.js";
import {
  diagnosticsOf,
  fileSystemOf,
  shortHash,
  systemCodeOf,
} from "../src/node/diagnostics.js";
import { Refusal } from "../src/refusal.js";

/** A failure is told apart by its `code`, and says of itself only what a person can share. */
describe("Telling a failure by its code, and what can be shared of it · Refusal, diagnosticsOf()", () => {
  it("gives a refusal the code it was made with, none when it has none, and an `Unopened` its outcome's", () => {
    assert.equal(
      new Refusal("why", { code: "last-method" }).code,
      "last-method",
    );
    assert.equal("code" in new Refusal("why"), false);
    assert.equal(
      new Unopened("changed outside the runtime", "why").code,
      "changed-outside-the-runtime",
    );
  });

  it("names the call, the step, the system and the sync service, each failure by an id of its own, and nothing of the folder's path", async () => {
    const root = await mkdtemp(join(tmpdir(), "diagnostics-"));
    try {
      const folder = join(root, "Mobile Documents", "Maya Sorrel", "pod");
      await mkdir(folder, { recursive: true });
      const error = await readFile(join(folder, "none")).catch(
        (failure: unknown) => failure,
      );
      const systemCode = systemCodeOf(error);
      const failure = {
        code: "storage-failed",
        call: "add",
        step: "write",
      } as const;
      const [one, other] = [
        await diagnosticsOf({ ...failure, systemCode }, folder, {
          more: 1,
          id: "more's",
          code: "more's",
          runtime: "more's",
          systemCode: "more's",
        }),
        await diagnosticsOf(failure, root),
      ];
      const { id, runtime, system, fileSystem, ...said } = one;
      assert.deepEqual(said, {
        ...failure,
        synced: "iCloud",
        systemCode: "ENOENT",
        more: 1,
      });
      assert.ok(runtime !== "" && system !== "" && fileSystem !== "");
      assert.notEqual(id, other.id);
      assert.ok(id !== "more's" && runtime !== "more's");
      assert.deepEqual([other.synced, "systemCode" in other], [null, false]);
      const text = JSON.stringify([one, other]);
      for (const part of [root, "Maya", "Sorrel", "none"])
        assert.ok(!text.includes(part), `${part}: ${text}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("tells the disk a Mac starts from as APFS, and another kind by its number", async (t) => {
    if (process.platform !== "darwin") return t.skip("not a Mac");
    assert.equal(await fileSystemOf("/"), "apfs");
    assert.notEqual(await fileSystemOf("/dev"), "apfs");
  });

  it("takes a system's code from the system's errors alone, and a hash too short to stand for what it is of", () => {
    for (const error of [
      undefined,
      new Refusal("why", { code: "last-method" }),
      Object.assign(new Error("why"), { code: "/Users/maya", syscall: "open" }),
    ])
      assert.equal(systemCodeOf(error), undefined);
    assert.match(shortHash("a header"), /^[0-9a-f]{12}$/);
  });
});
