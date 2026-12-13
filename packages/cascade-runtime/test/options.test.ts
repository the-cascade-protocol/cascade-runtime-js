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
import type { UnsessionedCalls } from "../src/pod.js";
import "./offline.js";

/**
 * The pod's own import and connect, the calls a host that gives no session makes (they are not on `Pod`): the options
 * they refuse are the pod's own check, which a session's calls do not make (they are held to their schemas, tested in
 * `sessions.test.ts`). They go with the host that needs them (A3b).
 */
const ownCalls = (pod: Pod) => pod as UnsessionedCalls;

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

describe("Refusing an option a call does not know · import(), openPod(), connect(), pull(), serverReport(), findChanges(), samplesToPublish()", () => {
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
      ["pod.import", (options) => ownCalls(pod).import("x", options)],
      ["pod.connect", (options) => ownCalls(pod).connect(new Map(), options)],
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
    it("names the new key and the build that renamed it, for `aboutSubject` of `pod.import()`", async () => {
      assert.equal(
        await refusedWith(() =>
          ownCalls(pod).import("x", { aboutSubject: true } as never),
        ),
        "pod.import does not take aboutSubject: it was renamed claimProfiles in build-6979c2fc.",
      );
    });

    it("names the new key, and no build, for `claim` of `pod.import()`", async () => {
      assert.equal(
        await refusedWith(() =>
          ownCalls(pod).import("x", { claim: true } as never),
        ),
        "pod.import does not take claim: it takes claimProfiles.",
      );
    });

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
          await refusedWith(() => ownCalls(pod).import("x", options as never)),
          /^pod\.import does not take (toString|constructor|__proto__): it takes claimProfiles, match, onProgress, sourceSchema\.$/,
        );
    });
  });

  describe("given an unknown key whose value is undefined", () => {
    it("throws, naming the key", async () => {
      assert.match(
        await refusedWith(() =>
          ownCalls(pod).import("x", { bogus: undefined } as never),
        ),
        /^pod\.import does not take bogus:/,
      );
    });
  });

  describe("given a `sourceSchema` that is neither true nor false", () => {
    it("throws, naming the option, for a string, a number and null", async () => {
      for (const given of ["yes", 1, null])
        assert.match(
          await refusedWith(() =>
            ownCalls(pod).import("x", { sourceSchema: given } as never),
          ),
          /^pod\.import options\.sourceSchema is true or false, not /,
          String(given),
        );
    });
  });

  describe("given a `claimProfiles` that is neither a list of profile IRIs nor a function", () => {
    it("throws, saying it takes the list the person confirmed or a function that returns it, for `true`, `false`, a string, null, an object and a list holding a non-string", async () => {
      for (const given of [true, false, "urn:uuid:p", null, {}, [1], [""]])
        assert.equal(
          await refusedWith(() =>
            ownCalls(pod).import("x", { claimProfiles: given } as never),
          ),
          `pod.import options.claimProfiles takes the list of the profile IRIs the person confirmed, or a function of the profiles the import names that returns it, not ${JSON.stringify(given)}: an import claims no profile by itself.`,
          JSON.stringify(given),
        );
    });

    it("takes an empty list, a list of IRIs, a frozen list and a function", async () => {
      for (const given of [
        [],
        ["urn:uuid:p"],
        Object.freeze(["urn:uuid:p"]),
        (named: readonly string[]) => named,
      ])
        assert.ok(
          (await ownCalls(pod).import("x", { claimProfiles: given })).refused,
          JSON.stringify(given),
        );
    });
  });

  describe("given several keys the call does not take", () => {
    it("names each of them, and the keys the call takes", async () => {
      assert.equal(
        await refusedWith(() =>
          ownCalls(pod).import("x", { aboutSubject: true, bogus: 1 } as never),
        ),
        "pod.import does not take aboutSubject: it was renamed claimProfiles in build-6979c2fc. pod.import does not take bogus: it takes claimProfiles, match, onProgress, sourceSchema.",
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
