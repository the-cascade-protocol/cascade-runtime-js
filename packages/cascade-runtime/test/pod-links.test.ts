import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime";
import { besideFolder, filesBeside, resolved } from "../src/node/resolved.js";

// A pod's folder, and the folder of what is kept beside it, `.answers/<name>`, each hold a link to a folder outside
// them. The files a pod is opened with refuse to follow either link, so nothing outside is read or written.

let base: string;
let pod: string;
let outside: string;

before(async () => {
  base = await mkdtemp(join(tmpdir(), "pod-links-"));
  pod = join(base, "pod");
  outside = join(base, "outside");
  await mkdir(join(pod, "subject"), { recursive: true });
  await mkdir(besideFolder(pod), { recursive: true });
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "outside secret");
  await symlink(outside, join(pod, "subject", "linked"), "junction");
  await symlink(outside, join(besideFolder(pod), "linked"), "junction");
});

after(() => rm(base, { recursive: true, force: true }));

const bytes = (value: string) => new TextEncoder().encode(value);

describe("Refusing links out of a pod's folders · resolved().folder(), filesBeside()", () => {
  const cases = [
    [
      "the pod's folder",
      async () => (await resolved()).folder(pod).files,
      "subject/linked",
    ],
    ["the folder kept beside the pod", async () => filesBeside(pod), "linked"],
  ] as const;

  for (const [where, filesOf, link] of cases) {
    it(`throws Refusal for a read through a link in ${where}`, async () => {
      const files = await filesOf();
      await assert.rejects(files.read(`${link}/secret.txt`), Refusal);
    });

    it(`throws Refusal for a write through a link in ${where}, and writes nothing outside`, async () => {
      const files = await filesOf();
      await assert.rejects(
        files.write(`${link}/new.txt`, bytes("HIJACKED")),
        Refusal,
      );
      assert.deepEqual(await readdir(outside), ["secret.txt"]);
    });
  }
});
