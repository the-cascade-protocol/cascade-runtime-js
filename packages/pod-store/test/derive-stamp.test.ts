import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { DERIVE_STAMP } from "../src/derive-stamp.js";
import { storeSql } from "../src/node.js";

// A store kept beside a pod is made again when what made it changes. What makes it is what the package derives from the
// pod's files: the SQL of its tables and views, and the code that works the rows out, not the code that reads them. A
// version stamp stands for both, so that a release that changes only how the store is read keeps every pod's store
// (#1382); this test is what makes a change to either bump the stamp, since a forgotten bump would serve rows worked out
// by the old code.

const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const SQL = fileURLToPath(new URL("../../sql/", import.meta.url));

/** The source files that put rows in the store or decide what a row is: a change to one changes what a store holds. */
const DERIVING = [
  "batch.ts",
  "current.ts",
  "entries.ts",
  "entry-rows.ts",
  "export.ts",
  "index.ts",
  "instant.ts",
  "kept.ts",
  "layout.ts",
  "matcher.ts",
  "medication-status.ts",
  "medications.ts",
  "node.ts",
  "pod-index.ts",
  "result-value.ts",
  "short-references.ts",
  "tables.ts",
  "terms.ts",
  "wasm-database.ts",
  "wasm-shelf.ts",
  "writes.ts",
];

/** The source files that read the store, or are not code that runs. */
const READING = [
  "browser.ts",
  "calls.ts",
  "conformance.ts",
  "default-fields.generated.ts",
  "derive-stamp.ts",
  "diagram.ts",
  "facts.ts",
  "held.ts",
  "includes.ts",
  "paging.ts",
  "profiles.ts",
  "reads.ts",
  "sql.d.ts",
  "taking-answers.ts",
];

/** What the stamps were, each with the digest of the derived SQL and code it stood for. A change adds the next stamp. */
const STAMPED: Readonly<Record<number, string>> = {
  1: "39209851452835bfb07398e3fbb04d33f1d37384c8c626b6b49f80829fdf4866",
};

/** A digest of the derived SQL and the code that derives, as they run: the code without its comments, types or layout. */
function digest(): string {
  const hash = createHash("sha256");
  for (const name of ["layout.sql", "derived.sql"])
    hash.update(
      `${name}\n${readFileSync(SQL + name, "utf8").replaceAll("\r\n", "\n")}\n`,
    );
  for (const name of DERIVING) {
    const { outputText } = ts.transpileModule(
      readFileSync(SRC + name, "utf8").replaceAll("\r\n", "\n"),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2023,
          module: ts.ModuleKind.NodeNext,
          removeComments: true,
          verbatimModuleSyntax: true,
        },
      },
    );
    hash.update(`${name}\n${outputText.replaceAll("\r\n", "\n")}\n`);
  }
  return hash.digest("hex");
}

test("every source file of the package is derive code or read code, so a new one is placed", () => {
  const found = readdirSync(SRC)
    .filter((name) => name.endsWith(".ts"))
    .sort();
  assert.deepEqual(found, [...DERIVING, ...READING].sort());
});

test("a change to the derived SQL or the code that derives changes the stamp: record the new one beside the digest", () => {
  const now = digest();
  assert.equal(
    STAMPED[DERIVE_STAMP],
    now,
    `the SQL or the code that derives changed: raise DERIVE_STAMP in src/derive-stamp.ts to ${DERIVE_STAMP + 1} and add ${DERIVE_STAMP + 1}: "${now}" to STAMPED`,
  );
});

test("a store is kept by the stamp, not by a digest of the compiled files, so a release that derives the same keeps it", () => {
  assert.equal(storeSql().build, `derived-${DERIVE_STAMP}`);
});
