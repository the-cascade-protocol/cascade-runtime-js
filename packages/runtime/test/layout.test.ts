import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { layout } from "./vocabulary.js";

// A build loads, and a snapshot hashes, a pod's `.ttl` files and the files the layout gives by itself, and no file an
// operating system, a sync client or a Solid server leaves in a folder.

describe("Choosing the files a build loads · Layout.loads()", () => {
  for (const [what, path] of [
    ["a `._` file, even one named .ttl", "records/._x.ttl"],
    ["a `._` file at the top", "._x.ttl"],
    ["a `Thumbs.db`", "records/Thumbs.db"],
    ["a `.DS_Store`", ".DS_Store"],
    ["a Solid `.acl`", "records/allergies/.acl"],
    ["a Solid `.meta`", "records/allergies/x.ttl.meta"],
    ["an `.icloud` placeholder", "records/.x.ttl.icloud"],
  ] as const)
    it(`refuses ${what}`, async () => {
      assert.equal((await layout()).loads(path), false);
    });

  it("refuses a .ttl file in the stored documents' folder", async () => {
    const laidOut = await layout();
    assert.equal(
      laidOut.loads(`${laidOut.storedBytes.folder ?? ""}x.ttl`),
      false,
    );
  });

  it("takes a .ttl file", async () => {
    assert.equal((await layout()).loads("records/x.ttl"), true);
  });

  it("takes a file the layout gives by itself, which is no .ttl file", async () => {
    const laidOut = await layout();
    assert.equal(laidOut.loads(laidOut.preferences), true);
  });
});

describe("Telling an act's file from another · Layout.inActFolder()", () => {
  it("takes the files of the imports', sessions' and syncs' folders, and no file of the retractions', messages' or records'", async () => {
    const laidOut = await layout();
    const stem = "dd000000-0000-4000-8000-000000000004";
    const folders = [
      "provenance/imports/dd",
      "provenance/activities/dd",
      "provenance/syncs/dd",
      "judgments/retractions/dd",
      "conversations/dd",
      "records/allergies/dd",
    ];
    assert.deepEqual(
      folders.filter((folder) => laidOut.inActFolder(`${folder}/${stem}.ttl`)),
      folders.slice(0, 3),
    );
  });
});
