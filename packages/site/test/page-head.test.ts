import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryFiles, OxigraphStore, readText } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { PLAIN } from "../src/html.js";
import { countChips, pageHead } from "../src/pages.js";
import { Site } from "../src/site.js";

const KIT = "alex-rivera";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const BLOB =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/blob/0123abc/";
const HISTORY = "pod/What happened, in order";
const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));

let site: Site;
let vocabulary: LocalVocabulary;

before(async () => {
  vocabulary = await localVocabulary(ROOT);
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, `conformance/${KIT}/${KIT}.feature`, pod, {});
  site = await Site.build({
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    build: vocabulary.build,
    pod,
    lens: vocabulary.config.lens,
    defaultLens: vocabulary.config.lens,
    newStore: () => new OxigraphStore(),
    name: KIT,
    at: "2026-03-03T08:00:00Z",
    ask: `npm run ask -- ${KIT}`,
    blob: BLOB,
    terms: "../terms/",
    chrome: PLAIN,
    kit: KIT,
  });
});

/**
 * Every page that is a table of one kind of thing opens the same way, and a table's rows can be narrowed by a count chip.
 */
describe("A page's head and count chips · pageHead(), countChips()", () => {
  describe("`pageHead()`", () => {
    it("links the class's Turtle at the line that defines it", async () => {
      const lines = (
        await readText(vocabulary.files, "ontologies/cascade.ttl")
      ).split("\n");
      const line = lines.findIndex((one) =>
        one.startsWith("cascade:Record a "),
      );
      assert.ok(line >= 0, "the ontology defines cascade:Record");
      const head = pageHead(site, {
        title: "Records",
        sentence: "A record is one thing one source said.",
        classes: [`${CASCADE}Record`],
        questions: ["record"],
      }).text;
      assert.ok(
        head.includes(`href="${BLOB}ontologies/cascade.ttl#L${line + 1}"`),
        head,
      );
      assert.ok(head.includes("cascade:Record"));
      assert.ok(
        head.includes(
          `href="${BLOB.replace("/blob/", "/tree/")}queries/questions/record"`,
        ),
        head,
      );
      assert.ok(head.includes("<h1>Records</h1>"));
      assert.ok(head.includes(site.pod.title));
    });
  });

  describe("`countChips()`", () => {
    it("has one chip for each value the column holds, with how many rows hold it, and none for a value no row holds", () => {
      const answer = site.question(HISTORY);
      const counts = new Map<string, number>();
      for (const row of answer.rows) {
        const value = row.get("channel")?.value;
        if (value !== undefined)
          counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      assert.ok(counts.size > 1);
      const chips = countChips(answer, "channel", "Channel").text;
      assert.equal([...chips.matchAll(/<button /g)].length, counts.size);
      for (const [value, count] of counts)
        assert.ok(chips.includes(`${value} ${count}`), value);
      const none = countChips(
        answer.ofAny("channel", []),
        "channel",
        "Channel",
      );
      assert.equal(none.text, "");
    });
  });
});
