import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkInput } from "cascade-runtime/check";
import { schemaOf } from "cascade-runtime/tools";
import { toolsFor } from "cascade-runtime/tools/propose";
import { type Arm, sessionPrompt } from "../src/prompts.js";

const command = "node cli.js pod --run run --job job";
const escaped = command.replaceAll(".", "\\.");

const promptOf = (arm: Arm) =>
  sessionPrompt({
    arm,
    tag: "t",
    name: "Tamsin Vale",
    pronoun: "her",
    today: "2026-01-01",
    ask: "ask",
    command,
    pod: "tamsin-vale",
    folder: "records",
    files: ["a.json"],
  });

/** What a session's prompt tells the model to run is what the door offers it: a prompt that names a tool main does not register sends the model after a tool that answers "unknown tool". */
describe("What the prompts tell the model to run · sessionPrompt(), toolsFor()", () => {
  const offered = new Map(
    toolsFor({ canAsk: false }).map((tool) => [tool.name, tool]),
  );

  it("names, in each arm's prompt, only tools the door offers, and calls them with input their schema accepts", () => {
    const named: string[] = [];
    for (const arm of ["pod", "records"] as const) {
      const prompt = promptOf(arm);
      const called = [
        ...prompt.matchAll(new RegExp(`${escaped} (\\w+)(?: '([^']*)')?`, "g")),
      ];
      const mentioned = [
        ...prompt.matchAll(/`([a-z]+(?:_[a-z]+)*)`|\b([a-z]+(?:_[a-z]+)+)\b/g),
      ].map((it) => it[1] ?? it[2]!);
      for (const name of [...called.map((it) => it[1]!), ...mentioned]) {
        assert.ok(
          offered.has(name),
          `${arm}: "${name}" is a tool the door offers`,
        );
        named.push(name);
      }
      for (const [, name, input] of called) {
        assert.ok(input !== undefined, `${arm}: ${name} is shown with input`);
        checkInput(schemaOf(offered.get(name!)!), JSON.parse(input));
      }
    }
    assert.ok(named.length > 0, "the pod arm names a tool");
  });

  it("names, in each arm's prompt, nothing a read gives that no tool gives", () => {
    const given = [
      ["a legend", /legend/i],
      [
        "a short name or handle for a source or an entry",
        /short (name|handle)/i,
      ],
      ["a compact read", /compact/i],
      ["a column of the entry's facts", /\bcolumn\b/i],
    ] as const;
    for (const arm of ["pod", "records"] as const) {
      for (const [what, pattern] of given)
        assert.doesNotMatch(promptOf(arm), pattern, `${arm} names ${what}`);
    }
  });
});
