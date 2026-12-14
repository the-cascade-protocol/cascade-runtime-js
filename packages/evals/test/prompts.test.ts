import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { configureTables } from "cascade-runtime";
import { checkInput } from "cascade-runtime/check";
import { schemaOf } from "cascade-runtime/tools";
import { toolsFor } from "cascade-runtime/tools/propose";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { replayKit } from "cascade-runtime/fixtures";
import { mcpServer } from "../src/pod-client.js";
import { ARM_PARTS, type Arm, sessionPrompt } from "../src/prompts.js";

// Else the open's background check of the feeds writes `.tables` into the folder after `after` has removed it.
configureTables({ checkOnOpen: false });

const command = "node cli.js pod --run run --job job";
const escaped = command.replaceAll(".", "\\.");

const arms = Object.keys(ARM_PARTS) as Arm[];

const promptOf = (arm: Arm) =>
  sessionPrompt({
    arm,
    tag: "t",
    name: "Tamsin Vale",
    pronoun: "her",
    today: "2026-01-01",
    ask: "ask",
    command,
    pod: "alex-rivera",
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
    for (const arm of arms) {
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
    for (const arm of arms) {
      for (const [what, pattern] of given)
        assert.doesNotMatch(promptOf(arm), pattern, `${arm} names ${what}`);
    }
  });

  describe("the call the pod arm's prompt shows, run on a pod", () => {
    let folder: string;
    let client: Client;
    const read = async (input: Record<string, unknown>) => {
      const result = await client.callTool({
        name: "list_entries",
        arguments: input,
      });
      const [first] = result.content as { text: string }[];
      return JSON.parse(first!.text) as {
        items: { id: string }[];
        next?: string;
      };
    };

    before(
      async () => {
        folder = await mkdtemp(join(tmpdir(), "cascade-evals-prompts-"));
        await replayKit("alex-rivera", join(folder, "alex-rivera"));
        client = new Client({ name: "test", version: "0.0.0" });
        await client.connect(
          new StdioClientTransport(mcpServer({ mcp: undefined, pods: folder })),
        );
      },
      { timeout: 120_000 },
    );

    after(async () => {
      await client?.close();
      await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    });

    it("answers with items whose id is a `urn:cascade:entry:` IRI and a `next` that `cursor` takes", async () => {
      const [, shown] = promptOf("pod").match(/ list_entries '([^']*)'/)!;
      const input = JSON.parse(shown!) as Record<string, unknown>;
      const first = await read({ ...input, limit: 1 });
      assert.match(first.items[0]!.id, /^urn:cascade:entry:/);
      assert.ok(first.next !== undefined, "a page of one has a next");
      const second = await read({ ...input, limit: 1, cursor: first.next });
      assert.match(second.items[0]!.id, /^urn:cascade:entry:/);
      assert.notEqual(second.items[0]!.id, first.items[0]!.id);
    });
  });
});
