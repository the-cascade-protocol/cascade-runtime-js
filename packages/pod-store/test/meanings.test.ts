import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { meanings } from "./meanings.js";

describe("a result's flags mean what the vocabulary's hierarchy of them says", () => {
  const table: [string, string[], string | string[] | undefined][] = [
    ["a code is its own meaning", ["H"], "high"],
    ["a narrower meaning drops the one above it", ["H", "HH"], "critical-high"],
    ["a meaning above no other is kept beside it", ["H", "L"], ["high", "low"]],
    ["A and H are high", ["A", "H"], "high"],
    ["AA alone is critical-abnormal", ["AA"], "critical-abnormal"],
    ["LL is critical-low, never abnormal", ["LL"], "critical-low"],
    ["a code under one that a meaning matches takes it", ["N"], "normal"],
    [
      "a flag that is an IRI is its code",
      ["https://ns.cascadeprotocol.org/codes/observationinterpretation/H"],
      "high",
    ],
    ["a code with no meaning gives none", ["POS"], undefined],
    ["an off-scale code, percent-encoded, gives none", ["<", ">"], undefined],
    ["no flag gives none", [], undefined],
  ];
  for (const [name, flags, meaning] of table)
    it(name, () => assert.deepEqual(meanings.flagMeaning(flags), meaning));
});

describe("a condition's status groups are the vocabulary's", () => {
  it("each takes its statuses and those under them", () => {
    assert.deepEqual(meanings.statusGroups, [
      "current",
      "past",
      "says-no",
      "unstated",
    ]);
    assert.deepEqual([...(meanings.statusesOf("current") ?? [])].sort(), [
      "active",
      "recurrence",
      "relapse",
    ]);
    assert.deepEqual([...(meanings.statusesOf("past") ?? [])].sort(), [
      "inactive",
      "remission",
      "resolved",
    ]);
    assert.deepEqual([...(meanings.statusesOf("says-no") ?? [])].sort(), [
      "entered-in-error",
      "refuted",
      "stated-absent",
    ]);
    assert.deepEqual([...(meanings.statusesOf("unstated") ?? [])], []);
    assert.deepEqual(
      meanings.statusGroups.filter((group) => meanings.takesTheRest(group)),
      ["unstated"],
    );
    assert.equal(meanings.statusesOf("active"), undefined);
  });
});
