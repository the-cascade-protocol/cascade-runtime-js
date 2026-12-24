import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tellListeners } from "../src/revision-listeners.js";

describe("Telling a pod's listeners of its revision", () => {
  it("tells each in turn, and a listener's throw or rejected promise neither escapes nor keeps the next from being told", async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => void unhandled.push(reason);
    process.on("unhandledRejection", note);
    try {
      const heard: string[] = [];
      tellListeners(
        [
          () => {
            throw new Error("a listener's own");
          },
          async () => {
            throw new Error("an async listener's own");
          },
          (revision) => void heard.push(revision),
        ],
        "r1",
      );
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(heard, ["r1"]);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", note);
    }
  });
});
