import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Facts, workOutExport } from "../src/index.js";
import { fixtureStore } from "./derived.js";
import { vocabulary } from "./fixtures.js";

// The export lens (the vocabulary's queries/lenses/export.rq) counts a person's standing judgment, and the matcher's
// only when it rests on the same code, or code and date, or code and period, made with current reference versions.
// Each fixture made for the lens lists the judgments it counts.

/** The judgments a fixture's expected rows list, `urn:x:` left off. */
async function expected(path: string): Promise<string[]> {
  const [, ...rows] = (
    await readText(vocabulary.files, `tests/fixtures/${path}`)
  )
    .replace(/\r/g, "")
    .split("\n")
    .filter((row) => row !== "");
  return rows.map((row) => row.trim().replace(/^<urn:x:(.*)>$/, "$1")).sort();
}

/** The judgments the store counts under the export lens, `urn:x:` left off. */
async function counted(fixture: string): Promise<string[]> {
  const store = await fixtureStore(fixture);
  workOutExport(store.db);
  return store.db
    .prepare("SELECT iri FROM export_judgment ORDER BY iri")
    .all()
    .map((row) => String(row["iri"]).replace("urn:x:", ""))
    .sort();
}

test("under export a matcher's mapped code does not count, its same code does, and a person's standing judgment does", async () => {
  assert.deepEqual(
    await counted("which-judgments-count"),
    await expected("which-judgments-count/export-counts.tsv"),
  );
});

test("under export the matcher's same code and period counts", async () => {
  assert.deepEqual(
    await counted("conditions-whose-dates-cannot-tell"),
    await expected(
      "conditions-whose-dates-cannot-tell/export-counts-the-period-rule.tsv",
    ),
  );
});

test("the export lens call marks the judgments the export lens counts", async () => {
  const store = await fixtureStore("which-judgments-count");
  const rows = new Facts(store.db).exportLens();
  // The everyday column is the store's own counting, which the fixture's recheck (M7) would narrow; it is not read here.
  const under = (lens: "export"): string[] =>
    rows
      .filter((row) => row[lens])
      .map(({ judgment }) => judgment.replace("urn:x:", ""))
      .sort();
  assert.deepEqual(
    under("export"),
    await expected("which-judgments-count/export-counts.tsv"),
  );
});
