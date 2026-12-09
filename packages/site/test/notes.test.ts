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

// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("notes.test.ts", { skip: "legacy: replaced by #1124" }, () => {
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

      it("shows a question's page as a question with the pod's rows: who made it, what it is about, its text", () => {
        const page = pageOf(sam, "Question · Alex");
        assert.match(page, /<p class="kind">Questioning<\/p>/);
        assert.match(page, /<td data-label="Author">[^]*?>Alex<\/a>/);
        assert.match(
          page,
          /<td data-label="About">[^]*?<a href="\.\.\/records\/condition-left-knee-pain-own-entry\.html">/,
        );
        assert.match(page, /<td data-label="Text">[^]*?Why does his knee hurt/);
        assert.doesNotMatch(page, /asked a question|It says/);
      });

      it("gives a note the app's note kind, its motivation, what it is about and its text, and no verdict or counts", () => {
        const held = sam.data.files.filter(({ note }) => note !== undefined);
        assert.ok(held.length >= 2, "a note and a question");
        for (const file of held) {
          assert.equal(file.kind, "note");
          assert.equal(file.judgment, undefined);
          assert.ok((file.note?.about.length ?? 0) > 0, "what it is about");
        }
        assert.ok(
          held.some(({ note }) => note?.motivation === "oa:questioning"),
        );
        assert.ok(
          held.some(({ note }) =>
            note?.text?.includes("Why does his knee hurt"),
          ),
        );
        assert.ok(
          sam.data.files.some(({ kind }) => kind === "judgment"),
          "the judgments are still counted as judgments",
        );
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
      it("shows the note's page as a note with the pod's rows: who made it, who wrote it down, its date, what it is about, its text", () => {
        const page = pageOf(notes, "Note · ");
        assert.match(page, /<p class="kind">Commenting<\/p>/);
        assert.match(page, /<td data-label="Made">[^]*?2026-03-15/);
        assert.match(page, /<td data-label="Recorder">[^]*?Alex Rivera/);
        assert.doesNotMatch(page, /data-label="Recorder name"/);
        assert.match(page, /<td data-label="About">[^]*?<a href="[^"]+">/);
        assert.match(
          page,
          /<td data-label="Text">[^]*?Started after the swim meet\./,
        );
        assert.doesNotMatch(page, /wrote a note|It says/);
      });

      it("shows the question's page as a question with its text, and no Verdict or Member column", () => {
        const asked = pageOf(notes, "urn:x:question");
        assert.ok(asked.includes("Is it safe to swim?"), "its text");
        assert.match(asked, /<p class="kind">Questioning<\/p>/);
        assert.match(asked, /<td data-label="Made">[^]*?2026-03-16/);
        assert.doesNotMatch(asked, /asked a question/);
        assert.doesNotMatch(asked, /data-column="verdict"/);
        assert.doesNotMatch(asked, /data-column="member"/);
      });

      it("shows no column that is empty on a note's page, and no Whether it counts table", () => {
        const page = pageOf(notes, "Note · ");
        assert.doesNotMatch(page, /data-label="(Verdict|Member|Justification)/);
        assert.doesNotMatch(page, /<h2>Whether it counts<\/h2>/);
      });
    });
  });
});
