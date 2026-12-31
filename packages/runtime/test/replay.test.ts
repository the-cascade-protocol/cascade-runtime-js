import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { AdapterError, type Adapter } from "../src/adapter.js";
import { MemoryFiles } from "../src/files.js";
import { importersNamed } from "../src/importers.js";
import { checkouts } from "../src/node/components.js";
import { localVocabulary } from "../src/node/runtime.js";
import { featurePod } from "../src/node/story-pod.js";
import { storeKept } from "../src/node/store-kept.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import {
  importing,
  PERFORMERS,
  type Performers,
  replay,
  type Replayed,
} from "../src/replay.js";
import type { Step, Story } from "../src/story.js";
import { APP, layout, ROOT, RUNTIME, vocabulary } from "./vocabulary.js";

// A story is a pod's address, its owner, and the dated steps that happened to it. `replay()` performs the steps in order
// on a pod and returns what each wrote or why it was refused.

const ADDRESS = "https://pod.example/";
const SUBJECT = "urn:uuid:7c2d9e41-5a8b-4f36-b0e2-9d1a4c6f8e53";

const storyOf = (...steps: Step[]): Story => ({
  address: ADDRESS,
  subject: SUBJECT,
  steps,
});

const creation = (name: string, when: string): Step => ({
  name,
  when,
  happened: { kind: "creation" },
});

/** The options every replay here shares, apart from its performers. */
async function replaying(story: Story, pod: MemoryFiles) {
  return {
    runtime: RUNTIME,
    app: APP,
    story,
    source: new MemoryFiles("https://vocabulary.example/"),
    vocabulary: await vocabulary(),
    folder: "",
    title: "",
    pod,
    layout: await layout(),
    newStore: () => new OxigraphStore(),
    keptStore: await storeKept(),
  };
}

/** An entry that states a version of no draft, which A-rules refuse. */
const refusedEntry: NonNullable<Performers["entry"]> = (
  pod,
  step,
  { time },
) => {
  time.begin(step.when);
  return pod.enter({
    bytes: new TextEncoder().encode(
      `@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:1e6c3a8d-5f27-4b90-9d4e-a7b2c8f0e513> a prov:Activity .
<urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  <https://ns.cascadeprotocol.org/cascade#patient> <${SUBJECT}> .
<urn:cascade:zz-version> prov:specializationOf <urn:cascade:no-draft> .`,
    ),
    base: ADDRESS,
    name: "entry.ttl",
  });
};

describe("Replaying a story whose step is refused · replay()", () => {
  const pod = new MemoryFiles(ADDRESS);
  let replayed: Replayed;

  before(async () => {
    const story = storyOf(
      creation("create", "2026-02-01T08:00:00Z"),
      {
        name: "refused",
        when: "2026-02-01T08:30:00Z",
        happened: { kind: "entry", file: "entry.ttl" },
      },
      {
        name: "export",
        when: "2026-02-02T08:00:00Z",
        happened: { kind: "import", export: "e", converted: "c" },
      },
    );
    replayed = await replay({
      ...(await replaying(story, pod)),
      performers: {
        creation: PERFORMERS.creation,
        entry: refusedEntry,
      },
    });
  });

  it("returns the refused step with the sentence refusing it and no file written", () => {
    const [, refused] = replayed.steps;
    assert.deepEqual(
      [refused?.step.name, refused?.wrote, refused?.refused],
      [
        "refused",
        [],
        "entry.ttl: urn:cascade:zz-version is the version of no draft",
      ],
    );
  });

  it("leaves the pod holding only the files the steps before the refused one wrote, and the manifest and type index every step writes (A13, A15)", async () => {
    const [created] = replayed.steps;
    const { manifest, typeIndex } = await layout();
    assert.equal(created?.refused, undefined);
    assert.deepEqual(
      await pod.list(""),
      [...(created?.wrote ?? []), manifest, typeIndex].sort(),
    );
  });

  it("goes on to the step after the refused one", () => {
    assert.equal(replayed.stopped?.step.name, "export");
  });

  it("stops at a step whose kind it is given no performer for, naming the kind", () => {
    assert.ok(
      replayed.stopped?.why.includes("kind import"),
      replayed.stopped?.why,
    );
  });

  it("returns only the steps it performed before it stopped", () => {
    assert.deepEqual(
      replayed.steps.map(({ step }) => step.name),
      ["create", "refused"],
    );
  });
});

describe("Hooks around the steps of a replay that refuses one and stops at another � replay({ beforeStep, afterStep })", () => {
  it("calls afterStep for a refused step, with why, and beforeStep but not afterStep for the step it stops at", async () => {
    const story = storyOf(
      creation("create", "2026-02-01T08:00:00Z"),
      {
        name: "refused",
        when: "2026-02-01T08:30:00Z",
        happened: { kind: "entry", file: "entry.ttl" },
      },
      {
        name: "export",
        when: "2026-02-02T08:00:00Z",
        happened: { kind: "import", export: "e", converted: "c" },
      },
    );
    const calls: string[] = [];
    const replayed = await replay({
      ...(await replaying(story, new MemoryFiles(ADDRESS))),
      performers: { creation: PERFORMERS.creation, entry: refusedEntry },
      beforeStep: async ({ name }) => {
        calls.push(`before ${name}`);
      },
      afterStep: async ({ name }, { refused }) => {
        calls.push(`after ${name} ${refused ?? "done"}`);
      },
    });
    assert.deepEqual(calls, [
      "before create",
      "after create done",
      "before refused",
      "after refused entry.ttl: urn:cascade:zz-version is the version of no draft",
      "before export",
    ]);
    assert.equal(replayed.stopped?.step.name, "export");
  });
});

describe("Replaying an import of a download its only adapter does not read · replay(), importing()", () => {
  let refused: string | undefined;
  let kept: MemoryFiles;

  before(async () => {
    const local = await localVocabulary(ROOT);
    const source = new MemoryFiles("https://vocabulary.example/");
    const cda = await local.files.read(
      "runtime/scripted-input/finn/downloads/not-a-ccda.xml",
    );
    assert.ok(cda !== undefined);
    await source.write("s/downloads/not-a-ccda.xml", cda);
    kept = new MemoryFiles(source.iri);
    const declining: Adapter = {
      accepts: () => Promise.resolve(false),
      convert: () =>
        Promise.reject(new AdapterError("document", "it is not read")),
      free: () => Promise.resolve(),
    };
    const replayed = await replay({
      ...(await replaying(
        storyOf(creation("create", "2026-06-01T09:00:00Z"), {
          name: "cda",
          when: "2026-06-04T11:00:00Z",
          happened: {
            kind: "import",
            export: "downloads/not-a-ccda.xml",
            converted: "bridge/cda",
          },
        }),
        new MemoryFiles(ADDRESS),
      )),
      source,
      folder: "s",
      importers: importersNamed((await checkouts(ROOT)).config.importers),
      performers: {
        ...PERFORMERS,
        import: importing(() => Promise.resolve(() => [declining]), kept),
      },
    });
    refused = replayed.steps.find(({ step }) => step.name === "cda")?.refused;
  });

  it("refuses the step, saying no adapter accepts the document", () => {
    assert.match(refused ?? "", /no adapter of .* accepts it/);
  });

  it("keeps no conversion of it", async () => {
    assert.deepEqual(await kept.list(""), []);
  });
});

/**
 * An import step reads the converted output its person saves in the step's own `bridge/<step>/` folder, and converts its
 * download with the adapters where that folder holds nothing. Finn saves the output of three hand-made failure inputs
 * that no adapter produces, and of no other step.
 * @rule runtime/the-kit.feature Check 3
 */
describe("Replaying an import step by what its folder under `bridge/` saves · featurePod()", () => {
  const ARRIVALS = "runtime/arrivals.feature";

  it("converts the download of a step whose folder saves nothing, and writes what it holds", async () => {
    const { steps } = await featurePod(
      await localVocabulary(ROOT),
      ARRIVALS,
      new MemoryFiles(ADDRESS),
      {
        example:
          "a pulled lab result's version is attributed to the organization its performer names",
      },
    );
    const pulled = steps.find(
      ({ step }) => step.name === "hospital-pull-with-a-lab",
    );
    assert.equal(pulled?.refused, undefined);
    assert.ok((pulled?.wrote.length ?? 0) > 0, "the pull wrote files");
  });

  it("reads the hand-made graph a step's folder saves, never asking the adapters", async () => {
    const { steps } = await featurePod(
      await localVocabulary(ROOT),
      ARRIVALS,
      new MemoryFiles(ADDRESS),
      {
        example:
          "a Bridge graph holding a statement about nothing the pod files",
        adapters: () => Promise.reject(new Error("the adapters were asked")),
      },
    );
    const stray = steps.find(({ step }) => step.name === "stray-statement");
    assert.match(
      stray?.refused ?? "",
      /AllergyIntolerance-stray\.json's graph holds a statement about no record/,
    );
  });
});

const MESSAGE = "urn:uuid:6a1f0d84-2c3b-4e97-8b5a-d4c2f9e1a736";

/** A file of Turtle stating `body`, which a story's folder holds as the file `name`. */
const said = (body: string): string =>
  `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
${body}`;

/** A message named `name` that says `words`. */
const message = (name: string, words = "I wheezed"): string =>
  said(`<${name}> a cascade:ConversationMessage ; rdf:value "${words}" .`);

/** The message `MESSAGE` with an act, written with blank nodes in the given layout, whose agent has `role`. */
const acted = (role: string, layout: "inline" | "labelled"): string =>
  said(
    layout === "inline"
      ? `@prefix prov: <http://www.w3.org/ns/prov#> .
[] a prov:Activity ; prov:generated <${MESSAGE}> ;
  prov:qualifiedAssociation [ prov:agent <urn:x:ben> ; prov:hadRole cascade:${role} ] .
<${MESSAGE}> a cascade:ConversationMessage ; rdf:value "I wheezed" .`
      : `@prefix prov: <http://www.w3.org/ns/prov#> .
<${MESSAGE}> rdf:value "I wheezed" ; a cascade:ConversationMessage .
_:b2 prov:agent <urn:x:ben> ; prov:hadRole cascade:${role} .
_:b1 prov:qualifiedAssociation _:b2 ; prov:generated <${MESSAGE}> ; a prov:Activity .`,
  );

/** Each input a message step is refused, by the story's file that holds it and what the refusal says. */
const REFUSED_MESSAGES = {
  "no Turtle": ["<a> <b>", /^messages\/no-turtle\.ttl is no Turtle: /],
  "no message": [
    said(`<${MESSAGE}> rdf:value "I wheezed" .`),
    /^messages\/no-message\.ttl holds 0 messages, not one$/,
  ],
  "two messages": [
    said(`<${MESSAGE}> a cascade:ConversationMessage .
<urn:uuid:d07b52e9-91a6-4f3c-b8e2-5c7a3f10d6e4> a cascade:ConversationMessage .`),
    /^messages\/two-messages\.ttl holds 2 messages, not one$/,
  ],
  "a web address": [
    message("https://app.example/messages/wheezed"),
    /^messages\/a-web-address\.ttl names its message https:\/\/app\.example\/messages\/wheezed: a message is named by a lower-case urn:uuid:$/,
  ],
  "an upper-case urn:uuid:": [
    message(MESSAGE.toUpperCase().replace("URN:UUID:", "urn:uuid:")),
    /a message is named by a lower-case urn:uuid:$/,
  ],
  "the name the pod holds for its subject": [
    message(SUBJECT),
    /^urn:uuid:7c2d9e41-.* is the name of something else in the pod already: a message is named with an IRI nothing else has$/,
  ],
  "the name of a message the pod holds, its act with another role": [
    acted("AuthorRole", "inline"),
    /^urn:uuid:6a1f0d84-.* names a message the pod holds already, and this one states something else: a message kept again states the same$/,
  ],
  "the name of a message the pod holds, with other words": [
    message(MESSAGE, "I was out of breath"),
    /^urn:uuid:6a1f0d84-.* names a message the pod holds already, and this one states something else: a message kept again states the same$/,
  ],
} as const satisfies Record<string, readonly [string, RegExp]>;

/**
 * A message is kept under the name its input gives it, in the conversations folder, and no act or audit record
 * comes of it; kept again, it writes nothing; and what the rules refuse is refused, writing nothing.
 * @rule runtime/arrivals.feature A22
 */
describe("Keeping a message · PERFORMERS.message, CorePod.keep()", () => {
  const pod = new MemoryFiles(ADDRESS);
  let replayed: Replayed;
  const stepOf = (name: string) =>
    replayed.steps.find(({ step }) => step.name === name);

  before(async () => {
    const source = new MemoryFiles("https://story.example/");
    const write = (path: string, text: string) =>
      source.write(path, new TextEncoder().encode(text));
    await write("messages/kept.ttl", acted("PatientRole", "inline"));
    await write("messages/kept-again.ttl", acted("PatientRole", "labelled"));
    for (const [name, [text]] of Object.entries(REFUSED_MESSAGES))
      await write(`messages/${slug(name)}.ttl`, text);
    const kept = (name: string, file: string, by?: string): Step => ({
      name,
      when: "2026-02-04T18:00:00Z",
      happened: {
        kind: "message",
        file: `messages/${file}.ttl`,
        ...(by === undefined ? {} : { by }),
      },
    });
    const story = storyOf(
      creation("create", "2026-02-01T08:00:00Z"),
      kept("kept", "kept"),
      kept("kept-again", "kept-again"),
      ...Object.keys(REFUSED_MESSAGES).map((name) => kept(name, slug(name))),
      kept("by-a-stranger", "kept", "Cleo"),
    );
    replayed = await replay({
      ...(await replaying(story, pod)),
      source,
    });
  });

  it("files it under its name in the conversations folder, and leaves no act and no audit record", async () => {
    assert.deepEqual(
      [stepOf("kept")?.wrote, stepOf("kept")?.refused],
      [
        [`conversations/6a/6a1f0d84-2c3b-4e97-8b5a-d4c2f9e1a736.ttl`],
        undefined,
      ],
    );
    assert.equal(stepOf("kept")?.activity, undefined);
    assert.equal(stepOf("kept")?.audited, undefined);
    assert.deepEqual(await pod.list("audit/"), []);
  });

  it("writes nothing when kept again", () => {
    assert.deepEqual(
      [stepOf("kept-again")?.wrote, stepOf("kept-again")?.refused],
      [[], undefined],
    );
  });

  it("refuses each input the rules refuse, saying why, and writes no file", () => {
    for (const [name, [, says]] of Object.entries(REFUSED_MESSAGES)) {
      assert.match(stepOf(name)?.refused ?? "", says, name);
      assert.deepEqual(stepOf(name)?.wrote, [], name);
    }
  });

  it("stops the replay at a message kept by someone who is no person of the pod", () => {
    assert.equal(replayed.stopped?.step.name, "by-a-stranger");
    assert.match(
      replayed.stopped?.why ?? "",
      /the pod holds no related persons named Cleo/,
    );
  });
});

/** A step's name from a table's key: its words, lower-case, joined by "-". */
function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

describe("Replaying a sync of a file that holds a document replacing another · replay()", () => {
  it("files it as no judgment: only a cascade:Judgment's dct:replaces makes a file a judgment's", async () => {
    const file = "judgments/document.ttl";
    const source = new MemoryFiles("https://vocabulary.example/");
    await source.write(
      file,
      new TextEncoder().encode(
        `<urn:uuid:c41d7e90-2b6a-4f3c-8d15-a9e0b7f26c48> a <https://ns.cascadeprotocol.org/cascade#ClinicalNoteOrDocument> ;
  <http://purl.org/dc/terms/replaces> <urn:uuid:8d4f1b36-5a07-4e92-b3c8-6f2a9e0d7b15> .`,
      ),
    );
    const story = storyOf(
      creation("created", "2026-01-01T00:00:00Z"),
      {
        name: "second device",
        when: "2026-01-02T00:00:00Z",
        writer: 1,
        happened: { kind: "writer" },
      },
      {
        name: "sync",
        when: "2026-01-03T00:00:00Z",
        happened: { kind: "sync", from: 1, file },
      },
    );
    const { stopped } = await replay({
      ...(await replaying(story, new MemoryFiles(ADDRESS))),
      source,
    });
    assert.match(stopped?.why ?? "", /replaces or retracts nothing/);
  });
});
