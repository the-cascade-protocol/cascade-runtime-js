import assert from "node:assert/strict";
import { test } from "node:test";
import { fromCursor, oneOf, pageLimit, toCursor } from "../src/paging.js";

// Every list call pages alike: 50 when no limit is named, never more than 500, and a cursor read only by its own query.

test("a page holds 50 when no limit is named, and at most 500", () => {
  assert.equal(pageLimit(undefined), 50);
  assert.equal(pageLimit(7), 7);
  assert.equal(pageLimit(10_000), 500);
});

test("a limit that is no whole number above 0 is refused", () => {
  for (const limit of [0, -1, 2.5])
    assert.throws(() => pageLimit(limit), { name: "Refusal" });
});

test("a cursor gives back its key to the query it was given for", () => {
  const cursor = toCursor({ kind: "allergy", sort: "name" }, ["Aspirin", "x"]);
  assert.deepEqual(fromCursor(cursor, { sort: "name", kind: "allergy" }), [
    "Aspirin",
    "x",
  ]);
});

test("a cursor given for another query, or no cursor at all, is refused", () => {
  const cursor = toCursor({ kind: "allergy" }, ["Aspirin", "x"]);
  assert.throws(() => fromCursor(cursor, { kind: "condition" }), {
    name: "Refusal",
    message: /another query/,
  });
  assert.throws(() => fromCursor("not-one", {}), { name: "Refusal" });
});

test("a word a parameter does not take is refused, naming the ones it does", () => {
  assert.equal(oneOf("sort", "date", ["name", "date"]), "date");
  assert.throws(() => oneOf("sort", "size", ["name", "date"]), {
    name: "Refusal",
    message: "sort is one of name, date, not size",
  });
});
