import assert from "node:assert/strict";
import { it } from "node:test";
import { dateKey } from "../src/instant.js";

// `sort=date` orders entries by when, not by the text a source wrote: each date as its start in UTC.

it("orders a date in another zone by its instant, not its text", () => {
  const later = dateKey("2024-03-01T01:00:00+05:00");
  const earlier = dateKey("2024-02-29T23:00:00Z");
  assert.ok(later !== null && earlier !== null && later < earlier);
});

it("reads a year and a year with its month as their first day", () => {
  assert.equal(dateKey("2019"), dateKey("2019-01-01"));
  assert.equal(dateKey("2019-05"), dateKey("2019-05-01"));
});

it("puts a day before a time later that day", () => {
  const day = dateKey("2024-03-01");
  const noon = dateKey("2024-03-01T12:00:00Z");
  assert.ok(day !== null && noon !== null && day < noon);
});

it("orders a year of more than four digits after every year of four", () => {
  const days = ["2026-01-01", "9999-12-31", "10000-01-01", "12026-01-01"];
  const keys = [...days, "100000-01-01"].map((day) => dateKey(day) ?? "");
  assert.deepEqual([...keys].sort(), keys);
  assert.ok(!keys.includes(""));
});

it("gives no key for text that is no date", () => {
  assert.equal(dateKey("last spring"), null);
});
