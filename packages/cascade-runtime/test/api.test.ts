import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { API_VERSION, VERDICTS } from "../src/api.generated.js";
import { answerProblems, vocabularyApi } from "./answers.js";

// The runtime describes its calls as the vocabulary's api/*.schema.json do: the types, the verdict table, the default
// fields and the schemas a body is held to are written from them by scripts/api.mjs and committed, because the jobs that
// typecheck do not check the vocabulary out.

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

describe("The runtime's description of its calls is the vocabulary's schemas · scripts/api.mjs", () => {
  it("is what the generator writes now from the vocabulary's api/ folder, in every file it writes", async (t) => {
    const found = await vocabularyApi();
    if (found === undefined)
      return t.skip(
        "no cascade-vocabulary with an api/ folder is checked out beside this repository, so there is nothing to regenerate from",
      );
    const { generated } = (await import(
      pathToFileURL(join(ROOT, "scripts", "api.mjs")).href
    )) as { generated(vocabulary: string): Promise<Record<string, string>> };
    const files = await generated(found.folder);
    assert.ok(Object.keys(files).length >= 2, "the generator wrote no files");
    for (const [path, text] of Object.entries(files))
      assert.equal(
        await readFile(join(ROOT, path), "utf8"),
        text,
        `${path} is stale: run node scripts/api.mjs`,
      );
  });

  it("names each verdict's members, how many it takes, and the family it replaces", () => {
    assert.match(API_VERSION, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(VERDICTS.same.members, {
      key: "members",
      named: ["recordReference", "fullName"],
      min: 2,
    });
    assert.deepEqual(VERDICTS.taking.members.named, [
      "medicationReference",
      "fullName",
    ]);
    assert.deepEqual(VERDICTS.declined.replaces, ["agreed", "declined"]);
    assert.deepEqual(VERDICTS.erroneous.replaces, []);
    assert.deepEqual(VERDICTS.same.keys, [
      "id",
      "verdict",
      "saidBy",
      "draftedByModel",
      "members",
    ]);
  });
});

describe("An answer is held to its call's answer schema · answerProblems()", () => {
  it("takes the answer the schema describes and refuses one with a property it does not have or one it lacks", async () => {
    const judgment = "judgment:0123456789ab";
    assert.equal(await answerProblems("judge", { judgment }), undefined);
    assert.match(
      (await answerProblems("judge", { judgment, extra: 1 })) ?? "",
      /extra/,
    );
    assert.match(
      (await answerProblems("judge", { judgement: judgment })) ?? "",
      /judgment/,
    );
    assert.equal(
      await answerProblems("judge", { written: false, refused: "no" }),
      undefined,
    );
  });
});
