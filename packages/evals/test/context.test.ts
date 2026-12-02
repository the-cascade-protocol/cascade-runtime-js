import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FENCE, type Page, sliceOf } from "../src/context.js";
import type { Plan } from "../src/plan.js";
import {
  askCommand,
  CONTEXT_MARK,
  sessionPrompt,
  TOOLS,
} from "../src/prompts.js";
import { childOf } from "../src/run.js";

const view = (question: string, header: string[], rows: string[][]) => ({
  question,
  total: rows.length,
  offset: 0,
  shown: rows.length,
  text:
    rows.length === 0
      ? ""
      : [header, ...rows].map((row) => row.join("\t")).join("\n"),
});

/** Today is 2026-12-01: the medication window opens 2024-12-01, the results' 2024-12-01 too. */
const page: Page = {
  format: "compact",
  about: "a",
  sources: "s",
  views: [
    view(
      "pod/My medication history",
      ["id", "medication", "ended"],
      [
        ["M1", "current", ""],
        ["M2", "stopped last year", "2025-06-01"],
        ["M3", "stopped long ago", "2024-04-15"],
      ],
    ),
    view(
      "pod/My lab results",
      ["id", "performed", "test"],
      [
        ["L1", "2026-02-16T16:00:00Z", "A1c"],
        ["L2", "2025-01-10T16:00:00Z", "A1c"],
        ["L3", "2025-03-01T16:00:00Z", "Potassium"],
        ["L4", "2023-03-01T16:00:00Z", "Sodium"],
      ],
    ),
    view("pod/My procedures", ["id"], [["P1"]]),
    view("pod/My condition history", ["id", "condition"], [["C1", "x"]]),
  ],
};

describe("A context arm gives the model the pod in its prompt · sessionPrompt(), childOf(), sliceOf()", () => {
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

  describe("sliceOf(pages, today), the pod-slice fence", () => {
    const slice = sliceOf([page], "2026-12-01");
    const text = (question: string) =>
      slice.views.find((it) => it.question === question)?.text ?? "";

    it("keeps current medications and those stopped in the 24 months before today", () => {
      assert.deepEqual(
        text("pod/My medication history")
          .split("\n")
          .slice(1)
          .map((row) => row.split("\t")[0]),
        ["M1", "M2"],
      );
    });

    it("keeps the newest result of each test in the 24 months before today, and only those", () => {
      assert.deepEqual(
        text("pod/My lab results")
          .split("\n")
          .slice(1)
          .map((row) => row.split("\t")[0]),
        ["L1", "L3"],
      );
    });

    it("drops every view the fence does not name, and says each kept view's count", () => {
      assert.deepEqual(
        slice.views.map((it) => it.question),
        [...FENCE.views],
      );
      assert.equal(
        slice.views.find((it) => it.question === "pod/My lab results")?.total,
        2,
      );
    });
  });
});
