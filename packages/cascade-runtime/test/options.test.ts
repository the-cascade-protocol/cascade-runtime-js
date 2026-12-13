import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  changesIn,
  connect,
  findChanges,
  loopbackSignIn,
  openPod,
  type Pod,
  pull,
  serverReport,
  type Tool,
  toolRegistry,
} from "cascade-runtime";
import { cascadeRuntime } from "cascade-runtime/vite";
import { kitStory, replayKit } from "cascade-runtime/fixtures";
import { loadSample } from "cascade-runtime/samples";
import { podReads } from "cascade-runtime/tools/node";
import { popupSignIn } from "../src/browser/sign-in.js";
import { besideToPublish, samplesToPublish } from "../src/node/published.js";
import "./offline.js";

const tool: Tool = {
  name: "a",
  description: "a",
  inputSchema: { type: "object" },
  execute: async () => "a",
};

/** The message of what a call throws or rejects with, an async call's refusal and a sync call's alike. */
const refusedWith = async (call: () => unknown): Promise<string> => {
  try {
    await call();
  } catch (error) {
    assert.ok(error instanceof TypeError, String(error));
    return error.message;
  }
  return assert.fail("the call took the option");
};

describe("Refusing an option a call does not know · openPod(), pod.session(), connect(), pull(), serverReport(), findChanges(), samplesToPublish()", () => {
  let pod: Pod;
  const scratch = mkdtempSync(join(tmpdir(), "options-"));

  before(async () => {
    pod = await openPod();
  });

  after(async () => {
    await pod.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  describe("given a key no call takes", () => {
    const calls: [string, (options: never) => unknown][] = [
      ["openPod", (options) => openPod(undefined, options)],
      ["pod.session", (options) => pod.session(options)],
      ["connect", (options) => connect({} as never, {} as never, options)],
      ["serverReport", (options) => serverReport({} as never, options)],
      ["pull", (options) => pull({} as never, {} as never, options)],
      ["loopbackSignIn", (options) => loopbackSignIn(options)],
      ["popupSignIn", (options) => popupSignIn(options)],
      ["findChanges", (options) => findChanges(pod, options)],
      ["changesIn", (options) => changesIn([], [], options)],
      ["podReads", (options) => podReads({} as never, options)],
      ["cascadeRuntime", (options) => cascadeRuntime(options)],
      [
        "replayKit",
        (options) => replayKit("alex-rivera", join(scratch, "x"), options),
      ],
      [
        "loadSample",
        (options) => loadSample("alex-rivera", join(scratch, "y"), options),
      ],
      ["kitStory", (options) => kitStory("alex-rivera", options)],
      ["samplesToPublish", (options) => samplesToPublish(options)],
      [
        "toolRegistry.register",
        (options) => toolRegistry().register(tool, options),
      ],
      [
        "besideToPublish",
        (options) => besideToPublish({} as never, new Map(), options),
      ],
    ];

    for (const [name, call] of calls)
      it(`throws from \`${name}\`, naming the call and the key`, async () => {
        const message = await refusedWith(() => call({ stale: true } as never));
        assert.ok(message.includes(`${name} does not take`), message);
        assert.ok(message.includes("stale"), message);
      });
  });

  describe("given a key a call took under another name", () => {
    it("names `lookups` and the build that renamed it, for `look` of `samplesToPublish()` and `besideToPublish()`", async () => {
      for (const call of [
        (options: never) => samplesToPublish(options),
        (options: never) => besideToPublish({} as never, new Map(), options),
      ])
        assert.match(
          await refusedWith(() => call({ look: () => undefined } as never)),
          /does not take look: it was renamed lookups in build-6979c2fc.$/,
        );
    });

    it("says only that it does not take the key, for a name another call renamed", async () => {
      assert.equal(
        await refusedWith(() => pod.session({ claim: true } as never)),
        "pod.session does not take claim: it takes requestingPerson.",
      );
    });
  });

  describe("given a key that is also a name on every object", () => {
    it("says only that the call does not take it, for `toString`, `constructor` and an own `__proto__`", async () => {
      for (const options of [
        { toString: 1 },
        { constructor: 1 },
        JSON.parse('{"__proto__":{}}'),
      ])
        assert.match(
          await refusedWith(() => pod.session(options as never)),
          /^pod\.session does not take (toString|constructor|__proto__): it takes requestingPerson\.$/,
        );
    });
  });

  describe("given an unknown key whose value is undefined", () => {
    it("throws, naming the key", async () => {
      assert.match(
        await refusedWith(() => pod.session({ bogus: undefined } as never)),
        /^pod\.session does not take bogus:/,
      );
    });
  });

  describe("given several keys the call does not take", () => {
    it("names each of them, and the keys the call takes", async () => {
      assert.equal(
        await refusedWith(() =>
          pod.session({ claim: true, bogus: 1 } as never),
        ),
        "pod.session does not take claim: it takes requestingPerson. pod.session does not take bogus: it takes requestingPerson.",
      );
    });
  });

  describe("given something that is not an options object", () => {
    it("throws, naming the call, for a string, a number, a boolean, an array and null", async () => {
      for (const given of ["match", 1, true, [], null])
        assert.match(
          await refusedWith(() => pod.session(given as never)),
          /^pod\.session takes an options object/,
        );
    });
  });
});
