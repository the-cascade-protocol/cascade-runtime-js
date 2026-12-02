import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryFiles, OxigraphStore } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  type LocalVocabulary,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { EXPLORER_FILE, type ExplorerData } from "../src/explorer.js";
import { PLAIN } from "../src/html.js";
import { Site, type SiteOptions } from "../src/site.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const SAM = "conformance/sam-rivera/sam-rivera.feature";
const FIXTURE = "a-note-and-a-question-are-acts-in-the-history";
const STORAGE = "http://www.w3.org/ns/pim/space#storage";
const text = (bytes: Uint8Array | undefined): string =>
  new TextDecoder().decode(bytes);

let vocabulary: LocalVocabulary;
let sam: { site: Site; data: ExplorerData; files: Map<string, Uint8Array> };
let notes: { site: Site; files: Map<string, Uint8Array> };

const optionsFor = (pod: MemoryFiles, name: string): SiteOptions => ({
  vocabulary: vocabulary.files,
  layout: vocabulary.layout,
  build: vocabulary.build,
  pod,
  lens: vocabulary.config.lens,
  defaultLens: vocabulary.config.lens,
  newStore: () => new OxigraphStore(),
  name,
  at: "2026-03-30T08:00:00Z",
  ask: `npm run ask -- ${name}`,
  chrome: PLAIN,
});

/** A pod of one of the vocabulary's fixtures: its Turtle files but its manifest, an owner's profile and empty preferences. */
async function fixturePod(name: string): Promise<MemoryFiles> {
  const pod = new MemoryFiles("https://pod.example/");
  const folder = `tests/fixtures/${name}`;
  await pod.write(
    vocabulary.layout.card,
    new TextEncoder().encode(`<#me> <${STORAGE}> <https://pod.example/> .\n`),
  );
  await pod.write(vocabulary.layout.preferences, new Uint8Array());
  for (const path of await vocabulary.files.list(folder))
    if (path.endsWith(".ttl") && !path.endsWith("/manifest.ttl")) {
      const bytes = await vocabulary.files.read(path);
      assert.ok(bytes, path);
      await pod.write(`fixture/${path.slice(folder.length + 1)}`, bytes);
    }
  return pod;
}

before(async () => {
  vocabulary = await localVocabulary(ROOT);
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, SAM, pod, {});
  const site = await Site.build({
    ...optionsFor(pod, "sam-rivera"),
    kit: "sam-rivera",
  });
  const files = await site.files();
  sam = {
    site,
    data: JSON.parse(text(files.get(EXPLORER_FILE))) as ExplorerData,
    files,
  };
  const small = await Site.build(
    optionsFor(await fixturePod(FIXTURE), FIXTURE),
  );
  notes = { site: small, files: await small.files() };
});

/** The markup of the page of the judgment the site names so. */
const pageOf = (built: typeof notes, startsWith: string): string => {
  const thing = built.site.things
    .get("judgment")
    ?.find((one) => built.site.name(one).startsWith(startsWith));
  assert.ok(thing, `no judgment is named ${startsWith}`);
  return text(built.files.get(built.site.page(thing) ?? "no page"));
};

/**
 * A note or a question a person files is an act of its own time in the pod's log and on the story page, and has a page
 * that says what it is, what it is about and what it says. Sam's pod holds a note (N1) and a question (N2, step S9), and a
 * vocabulary fixture holds one of each about one thing.
 */
describe("A note in the explorer · Site.files(), explorerData()", () => {
  describe("given Sam's pod", () => {
    it("puts a question on the row of the log at its time, so the story's step for it is performed there", () => {
      const step = sam.data.kit?.steps.find(({ name }) => name === "S9");
      assert.equal(step?.performed, true);
      const row = sam.data.log[step?.row ?? 0];
      assert.equal(Date.parse(row?.time ?? ""), Date.parse(step?.when ?? ""));
      assert.ok(row?.kitSteps.some(({ name }) => name === "S9"));
    });

    it("says on a question's page what it is about, as the pod's label for it names it", () => {
      const page = pageOf(sam, "Question · Alex");
      assert.match(page, /Alex asked a question about [^<]+ on 15 March 2026/);
    });

    it("lists the act a note left in its step's row of the story page, and not Nothing yet", () => {
      const story = text(sam.files.get("story.html"));
      const start = story.indexOf('<tr data-step="S9"');
      assert.ok(start >= 0, "a row for S9");
      const row = story.slice(start, story.indexOf("</tr>", start));
      assert.match(row, /data-act="/);
      assert.ok(!row.includes("Nothing yet"), row);
    });
  });

  describe("given a pod of one note and one question about a thing", () => {
    it("says on the note's page that it is a note, what it is about and what it says", () => {
      const page = pageOf(notes, "Note · ");
      assert.match(page, /<p class="kind">Note<\/p>/);
      assert.match(
        page,
        /the patient wrote a note about Left knee pain on 15 March 2026, and Alex Rivera wrote it down\./i,
      );
      assert.ok(page.includes("Started after the swim meet."), "its text");
    });

    it("says on the question's page that it is a question, and shows no Verdict or Member column", () => {
      const asked = pageOf(notes, "urn:x:question");
      assert.ok(asked.includes("Is it safe to swim?"), "its text");
      assert.match(asked, /<p class="kind">Question<\/p>/);
      assert.match(asked, /The patient asked a question on 16 March 2026\./);
      assert.doesNotMatch(asked, /data-column="verdict"/);
      assert.doesNotMatch(asked, /data-column="member"/);
    });
  });
});
