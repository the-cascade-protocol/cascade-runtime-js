import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { fixtureStore, loadTurtle, workOutAll } from "./derived.js";
import { statementsOfCall } from "./statements-run.js";

type Loose = Record<string, unknown>;

/** A name that has a reference: the pod gives a short one only to a UUID, by its first twelve digits. */
const ID: Readonly<Record<string, string>> = {
  first: "a1000000-0000-4000-8000-000000000001",
  question: "a2000000-0000-4000-8000-000000000001",
  both: "a3000000-0000-4000-8000-000000000001",
  drafted: "a4000000-0000-4000-8000-000000000001",
  taken: "a5000000-0000-4000-8000-000000000001",
  untimed: "a6000000-0000-4000-8000-000000000001",
  "about-a-note": "a7000000-0000-4000-8000-000000000001",
  ben: "b0000000-0000-4000-8000-000000000001",
};
const named = (name: string): string =>
  ID[name] === undefined ? `:${name}` : `<urn:uuid:${ID[name]}>`;

const note = (
  name: string,
  about: readonly string[],
  text: string,
  {
    purpose = "commenting",
    by = "sally",
    at = "2026-03-15T09:00:00Z",
    model = "",
  } = {},
) =>
  `${named(name)} a oa:Annotation ; oa:motivatedBy oa:${purpose} ; oa:hasTarget ${about.map(named).join(" , ")} ;
     oa:hasBody [ a oa:TextualBody ; rdf:value "${text}" ] ;
     prov:wasAttributedTo ${named(by)} ;
     prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent ${named(by)} ; prov:hadRole cascade:RelatedPersonRole ]${model} ] ;
     ${at === "" ? "" : `prov:generatedAtTime "${at}"^^xsd:dateTime`} .`;

const retraction = (name: string, of: string) =>
  `:${name} a prov:Activity ; prov:invalidated ${named(of)} ; prov:wasAssociatedWith :sally ;
     prov:startedAtTime "2026-03-20T00:00:00Z"^^xsd:dateTime .`;

const PREFIXES = `@prefix oa: <http://www.w3.org/ns/oa#> . @prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n`;

// The vocabulary's a-persons-answer-beside-the-status: seven medications, Albuterol and Ventolin in one entry.
let store: PodStore;
let calls: EntryCalls;

before(async () => {
  store = await fixtureStore("a-persons-answer-beside-the-status");
  await loadTurtle(
    store,
    "notes.ttl",
    `${PREFIXES}
     :sally a prov:Person .
     ${named("ben")} a cascade:RelatedPerson , prov:Person .
     :assistant a prov:SoftwareAgent ; rdfs:label "Helper" ; pav:version "2" .
     ${note("first", ["albuterol"], "Takes it before gym.", { at: "2026-03-15T09:00:00Z" })}
     ${note("question", ["ventolin"], "Is the blue one the same?", { purpose: "questioning", by: "ben", at: "2026-03-16T09:00:00Z" })}
     ${note("both", ["albuterol", "warfarin"], "Both of these.", { at: "2026-03-10T09:00:00Z" })}
     ${note("drafted", ["warfarin"], "Check the dose.", { at: "2026-03-17T09:00:00Z", model: ` , [ prov:agent :assistant ; prov:hadRole cascade:ModelProposerRole ]` })}
     ${note("taken", ["lisinopril"], "Written by mistake.")}
     ${retraction("taking-it-back", "taken")}
     ${note("untimed", ["lisinopril"], "No time stated.", { at: "" })}
     ${note("about-a-note", ["first"], "A note on a note.")}
     ${note("zone-later", ["atorvastatin"], "Written second, said first.", { at: "2026-03-15T10:00:00+02:00" })}
     ${note("zone-earlier", ["atorvastatin"], "Written first, said second.", { at: "2026-03-15T09:00:00Z" })}
     ${note("zone-none", ["atorvastatin"], "Said with no zone.", { at: "2026-03-15T08:30:00" })}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  calls = new EntryCalls(store.db);
});

const entry = (name: string, include: unknown = ["notes"]): Loose => {
  const [found] = calls.entries({
    kind: "medication",
    q: name,
    limit: 5,
    fields: ["id"],
    include: include as never,
  }).items;
  return found as unknown as Loose;
};

describe("include: notes gives an entry the notes that stand about its records", () => {
  it("gives each note's ref, text, purpose, who said it, when and the model that drafted it, in the order they were said, over every record of the entry", () => {
    const albuterol = entry("albuterol")["notes"] as Loose[];
    assert.deepEqual(
      albuterol.map(({ text }) => text),
      ["Both of these.", "Takes it before gym.", "Is the blue one the same?"],
      "a note about Ventolin is about Albuterol's entry, and is in the order it was said",
    );
    const [both, first, question] = albuterol as [Loose, Loose, Loose];
    assert.match(String(first["ref"]), /^annotation:/);
    assert.equal(first["purpose"], "comment");
    assert.equal(first["at"], "2026-03-15T09:00:00Z");
    assert.equal(
      first["saidBy"],
      "urn:x:sally",
      "a name with no reference is given whole",
    );
    assert.match(String(question["saidBy"]), /^person:/);
    assert.equal(question["purpose"], "question");
    assert.equal("draftedByModel" in first, false);
    assert.equal(both["text"], "Both of these.");
    const warfarin = entry("warfarin")["notes"] as Loose[];
    assert.deepEqual(
      warfarin.map(({ text }) => text),
      ["Both of these.", "Check the dose."],
      "one note about two entries is in both",
    );
    assert.deepEqual(warfarin[1]?.["draftedByModel"], {
      id: "urn:x:assistant",
      label: "Helper",
      version: "2",
    });
  });

  it("orders notes by the instant each states, whatever zone it is written in", () => {
    assert.deepEqual(
      (entry("atorvastatin")["notes"] as Loose[]).map(({ at, text }) => [
        text,
        at,
      ]),
      [
        ["Written second, said first.", "2026-03-15T10:00:00+02:00"],
        ["Said with no zone.", "2026-03-15T08:30:00"],
        ["Written first, said second.", "2026-03-15T09:00:00Z"],
      ],
      "08:00Z, 08:30 read as UTC, then 09:00Z: not the order of their text",
    );
  });

  it("leaves out a note that was taken back, a note about a note, and the key of an entry that has none, and gives a note with no time none", () => {
    const lisinopril = entry("lisinopril")["notes"] as Loose[];
    assert.deepEqual(
      lisinopril.map(({ text }) => text),
      ["No time stated."],
      "the retracted note is not shown",
    );
    assert.equal("at" in (lisinopril[0] as Loose), false);
    assert.equal("notes" in entry("metformin"), false);
  });

  it("gives the fields asked, beside the ref, and refuses a word it does not give", () => {
    const some = entry("albuterol", [
      { name: "notes", fields: ["text", "at"] },
    ])["notes"] as Loose[];
    for (const each of some)
      assert.deepEqual(Object.keys(each).sort(), ["at", "ref", "text"]);
    const id = entry("albuterol", [{ name: "notes", fields: ["id"] }])[
      "notes"
    ] as Loose[];
    assert.match(String(id[0]?.["id"]), /^urn:uuid:/);
    assert.throws(
      () => entry("albuterol", [{ name: "notes", fields: ["status"] }]),
      (error) =>
        error instanceof Refusal &&
        /status is not a field include notes gives: id, text, purpose, saidBy, at, draftedByModel/.test(
          error.message,
        ),
    );
  });

  it("is the same on entry(id) as on the list, and with the other includes beside it", () => {
    const listed = entry("warfarin", ["notes", "from"]);
    const read = calls.entry(String(listed["id"]), {
      include: ["notes", "from"],
    }) as unknown as Loose;
    assert.deepEqual(read["notes"], listed["notes"]);
    assert.ok(read["from"] !== undefined);
  });

  it("runs as many queries for a page of one as for a page of six", () => {
    const run = (limit: number) =>
      statementsOfCall(store, (each) =>
        each.entries({
          kind: "medication",
          sort: "name",
          order: "desc",
          limit,
          include: ["notes"],
        }),
      );
    assert.equal(
      run(1),
      run(6),
      "both pages hold Warfarin, whose note a model drafted",
    );
  });
});
