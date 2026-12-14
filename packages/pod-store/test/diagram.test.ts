import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { diagramPage, layoutOf } from "../src/index.js";
import { layoutSql } from "../src/node.js";

test("the diagram that is checked in is the one the layout gives", () => {
  const kept = readFileSync(
    fileURLToPath(new URL("../../layout.md", import.meta.url)),
    "utf8",
  );
  assert.equal(
    kept.replaceAll("\r\n", "\n"),
    diagramPage(layoutOf(layoutSql())),
    "run node packages/pod-store/dist/test/write-diagram.js",
  );
});
