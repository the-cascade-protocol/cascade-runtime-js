import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dependedOn } from "../src/node/adapter-build.js";

const FHIR =
  "https://github.com/the-cascade-protocol/cascade-bridge-adapter-fhir-r4";
const CCDA =
  "https://github.com/the-cascade-protocol/cascade-bridge-adapter-ccda";

/**
 * A pull request here that needs one of an adapter names it on a `Depends-On:` line. A run of that pull request with
 * no checkout of the adapter reads the build of the pull request named, not the default branch's.
 */
describe("The adapter pull request a description names · dependedOn()", () => {
  const description = `What changes.\r\n\r\nDepends-On: ${FHIR}/pull/163\r\n  depends-on: ${CCDA}.git/pull/136  \r\n`;

  it("returns the number of the pull request of that repository, on a line of its own", () => {
    assert.equal(dependedOn(description, FHIR), 163);
  });

  it("reads the line whatever its case, its indent, or a `.git` after the repository", () => {
    assert.equal(dependedOn(description, CCDA), 136);
  });

  it("returns none for a repository the description names no pull request of", () => {
    assert.equal(dependedOn(description, `${FHIR}-other`), undefined);
  });

  it("returns none where the line is inside a sentence", () => {
    assert.equal(
      dependedOn(`This has a Depends-On: ${FHIR}/pull/163 in it.`, FHIR),
      undefined,
    );
  });
});
