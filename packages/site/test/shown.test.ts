import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  type CodeSystem,
  literal,
  OxigraphStore,
  tableTerms,
  XSD,
} from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { markup } from "../src/html.js";
import { code, codePage, shown, when } from "../src/terms.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));

/**
 * Whatever a pod holds reaches a page through these: a pod is written by other software, so its text is never trusted as
 * HTML, a time is shown in one zone, and a code is shown as a person would say it.
 */
describe("Text, times and codes as a page shows them · markup, shown(), code(), codePage()", () => {
  let codeSystems: readonly CodeSystem[];

  before(async () => {
    const vocabulary = await localVocabulary(ROOT);
    ({ codeSystems } = await tableTerms(
      vocabulary.files,
      () => new OxigraphStore(),
    ));
  });

  describe("`markup`", () => {
    it("escapes text put inside an element and inside an attribute", () => {
      const label = `<script>alert(1)</script> " onmouseover="x' & y`;
      const page = markup`<p title="${label}">${label}</p>`.text;
      assert.ok(!page.includes("<script>"));
      assert.ok(!page.includes(`"x`));
      assert.match(
        page,
        /&lt;script&gt;alert\(1\)&lt;\/script&gt; &#34; onmouseover=&#34;x&#39; &amp; y/,
      );
    });
  });

  describe("`shown()`", () => {
    const time = (value: string) => shown(literal(value, `${XSD}dateTime`));

    it("writes a dateTime as 2 Mar 2026 19:00 and a date as 2 Nov 2022", () => {
      assert.equal(time("2026-03-02T19:00:00Z"), "2 Mar 2026 19:00");
      assert.equal(time("2027-01-01T09:00:00+05:00"), "1 Jan 2027 04:00");
      assert.equal(time("2026-03-02T19:00:00"), "2 Mar 2026 19:00");
      assert.equal(shown(literal("2022-11-02", `${XSD}date`)), "2 Nov 2022");
    });

    it("writes any other literal as it was written", () => {
      assert.equal(
        shown(literal("last spring", `${XSD}string`)),
        "last spring",
      );
      assert.equal(time("not a time"), "not a time");
    });
  });

  describe("`when()`", () => {
    it("writes a time with a zone in UTC to the minute, and a date alone as a day", () => {
      assert.equal(when("2026-03-01T10:00:00+02:00"), "1 Mar 2026 08:00");
      assert.equal(when("2026-03-01T10:00:00Z"), "1 Mar 2026 10:00");
      assert.equal(when("2022-11-02"), "2 Nov 2022");
    });

    it("writes a date with a zone as its day", () => {
      assert.equal(when("2022-11-02Z"), "2 Nov 2022");
      assert.equal(when("2022-11-02+05:00"), "2 Nov 2022");
    });

    it("writes a zone `inUtc` does not read as it was written: +0200, +02, a lowercase z", () => {
      for (const value of [
        "2026-03-01T10:00:00+0200",
        "2026-03-01T10:00:00+02",
        "2026-03-01T10:00:00z",
      ])
        assert.equal(when(value), value);
    });

    it("writes a value that is no time, a day that does not exist, or nothing as it was written", () => {
      assert.equal(when("last spring"), "last spring");
      assert.equal(when("2022-02-31"), "2022-02-31");
      assert.equal(when(undefined), "");
    });
  });

  describe("`code()`", () => {
    it("shows a code as its code system's name and the code, for each code system the vocabulary registers", () => {
      assert.ok(codeSystems.length > 0);
      for (const { label, uriSpace } of codeSystems)
        assert.deepEqual(
          code(`${uriSpace}373270004`, codeSystems),
          [label, "373270004"],
          label,
        );
    });

    it("gives nothing for an IRI in no code system", () => {
      assert.equal(code("http://example.org/x/1", codeSystems), undefined);
    });
  });

  describe("`codePage()`", () => {
    it("links a code's page where its code system gives a template for one", () => {
      assert.equal(
        codePage("https://identifiers.org/clinvar:9", codeSystems),
        "https://www.ncbi.nlm.nih.gov/clinvar/variation/9/",
      );
      assert.equal(
        codePage("http://id.nlm.nih.gov/mesh/D010406", codeSystems),
        "https://id.nlm.nih.gov/mesh/D010406.html",
      );
      assert.equal(
        codePage("http://loinc.org/rdf/2345-7", codeSystems),
        "https://loinc.org/2345-7",
      );
    });
  });
});
