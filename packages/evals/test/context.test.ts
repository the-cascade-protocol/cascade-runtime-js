import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { toolsFor } from "cascade-runtime/tools/propose";
import { FENCE, readContext } from "../src/context.js";
import type { Plan } from "../src/plan.js";
import {
  askCommand,
  CONTEXT_MARK,
  sessionPrompt,
  TOOLS,
} from "../src/prompts.js";
import { childOf } from "../src/run.js";
import type { ToolCallRecord } from "../src/results.js";

/** Main's own tool names, and a stand-in server that offers only those, with their input schemas. */
const OFFERED = toolsFor({ canAsk: false }).map(({ name }) => name);
const stub = fileURLToPath(
  new URL("../../test/fixtures/stub-mcp.mjs", import.meta.url),
);
const folder = await mkdtemp(join(tmpdir(), "cascade-evals-context-"));
after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));

/** A job's context read at 2026-12-01, so the medication and result windows open 2024-12-01: its text, its logged calls and the entries they name. */
const read = async (arm: "pod-everything" | "pod-slice") => {
  const dir = join(folder, arm);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir);
  const text = await readContext(
    { mcp: stub, pods: dir, pod: "p" },
    dir,
    "j",
    arm,
    "2026-12-01",
  );
  const calls = (await readFile(join(dir, "tool-calls.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as ToolCallRecord);
  return { text, calls, named: new Set(calls.flatMap((it) => it.entries)) };
};
const ids = (...names: string[]) => names.map((it) => `pod://p#${it}`);

describe("A context arm gives the model the pod in its prompt · sessionPrompt(), childOf(), readContext()", () => {
  for (const arm of ["pod-everything", "pod-slice"] as const) {
    describe(`the ${arm} arm`, () => {
      const prompt = sessionPrompt({
        arm,
        tag: "t",
        name: "N",
        pronoun: "her",
        today: "2026-12-01",
        ask: askCommand("C:/run", "j"),
      });

      it("has a place for the context it is given, and no command to read the pod", () => {
        assert.ok(prompt.includes(CONTEXT_MARK));
        assert.ok(!prompt.includes("--list"));
      });

      it("allows Bash only as its ask command, and Write", () => {
        const child = childOf(
          {
            folder: "C:/run",
            run: "r",
            jobs: [],
            cases: [],
          } as unknown as Plan,
          { id: "j", role: "subject", arm, answers: "answers/j" } as never,
          prompt,
        );
        assert.deepEqual([...TOOLS[arm]], ["Bash", "Write"]);
        const at = child.args.indexOf("--allowedTools");
        assert.deepEqual(child.args.slice(at + 1, at + 3), [
          `Bash(${askCommand("C:/run", "j")})`,
          "Write",
        ]);
      });
    });
  }

  describe("readContext(), through the tools main's server offers", () => {
    it("reads the whole pod for pod-everything: every page of every entry, and each entry itself, as calls it logs", async () => {
      const { text, calls, named } = await read("pod-everything");
      assert.deepEqual(
        [...named].sort(),
        ids("C1", "L1", "L2", "L3", "L4", "M1", "M2", "M3", "P1", "S1").sort(),
      );
      assert.deepEqual(calls.filter((it) => it.tool === "get_entry").length, 9);
      assert.ok(calls.every((it) => OFFERED.includes(it.tool) && it.ok));
      assert.deepEqual(
        calls.map((it) => it.call),
        calls.map((_, at) => at + 1),
      );
      for (const entry of named) assert.ok(text.includes(entry));
    });

    it("reads the fenced slice for pod-slice, and logs and gives only what it keeps", async () => {
      const { text, calls, named } = await read("pod-slice");
      assert.deepEqual(
        [...named].sort(),
        ids("C1", "L1", "L3", "M1", "M2", "S1").sort(),
      );
      assert.ok(calls.every((it) => OFFERED.includes(it.tool) && it.ok));
      for (const dropped of ids("M3", "L2", "L4", "P1"))
        assert.ok(!text.includes(dropped));
    });

    it("names in the fence only tools main offers", () => {
      assert.ok(FENCE.reads.every((it) => OFFERED.includes(it.tool)));
    });
  });
});
