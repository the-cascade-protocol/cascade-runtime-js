import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Refusal } from "@cascade-runtime/runtime/refusal";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows } from "../src/node.js";
import { toCursor } from "../src/paging.js";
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
  // A file that says a note again, as a sync from another device does.
  await loadTurtle(
    store,
    "again.ttl",
    `${PREFIXES}
     ${note("both", ["albuterol", "warfarin"], "Both of these.", { at: "2026-03-10T09:00:00Z" })}`,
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

const listed = (asked: Record<string, unknown> = {}) =>
  calls.notes({ limit: 500, ...asked }) as unknown as {
    items: Loose[];
    next?: string;
  };

describe("notes lists the notes that stand, newest first, a page at a time, without reading every kind", () => {
  it("gives each standing note about an entry's records, newest instant first, a note stating none last, and none that was taken back or is about a note", () => {
    const all = listed().items;
    assert.deepEqual(
      all.map(({ text }) => text),
      [
        "Check the dose.",
        "Is the blue one the same?",
        "Written first, said second.",
        "Takes it before gym.",
        "Said with no zone.",
        "Written second, said first.",
        "Both of these.",
        "No time stated.",
      ],
      "by the instant each states in UTC, equal instants by the note's name, last first; not the taken-back note, not the note on a note",
    );
    const [drafted, question, , first] = all as [Loose, Loose, Loose, Loose];
    assert.match(String(first["ref"]), /^annotation:/);
    assert.match(String(first["id"]), /^urn:uuid:/);
    assert.equal(first["purpose"], "comment");
    assert.equal(first["at"], "2026-03-15T09:00:00Z");
    assert.equal(first["saidBy"], "urn:x:sally");
    assert.equal(question["purpose"], "question");
    assert.match(String(question["saidBy"]), /^person:/);
    assert.equal((drafted["draftedByModel"] as Loose)["label"], "Helper");
    assert.equal("at" in (all.at(-1) as Loose), false);
  });

  it("says which records and entries a note is about, each record once, and a note about two entries is about both", () => {
    const byText = new Map(listed().items.map((row) => [row["text"], row]));
    const both = byText.get("Both of these.")?.["about"] as Loose[];
    assert.deepEqual(
      both.map(({ record }) => record),
      ["urn:x:albuterol", "urn:x:warfarin"],
    );
    assert.deepEqual(
      both.map(({ entry }) => entry),
      [entry("albuterol")["id"], entry("warfarin")["id"]],
    );
    for (const each of both)
      assert.match(String(each["entryRef"]), /^medication@e:/);
    const question = byText.get("Is the blue one the same?")?.[
      "about"
    ] as Loose[];
    assert.deepEqual(
      question.map(({ record, entry }) => [record, entry]),
      [["urn:x:ventolin", entry("albuterol")["id"]]],
      "a note about Ventolin is about the entry Albuterol is in",
    );
  });

  it("is, for each entry, the notes include: notes gives it", () => {
    const rows = listed().items;
    for (const name of [
      "albuterol",
      "warfarin",
      "lisinopril",
      "atorvastatin",
    ]) {
      const found = entry(name);
      const standing = (found["notes"] as Loose[]).map(({ ref }) => ref).sort();
      const said = rows
        .filter(({ about }) =>
          (about as Loose[]).some(({ entry }) => entry === found["id"]),
        )
        .map(({ ref }) => ref)
        .sort();
      assert.deepEqual(said, standing, name);
    }
  });

  it("pages: any limit continues from its next, the pages hold the whole list once, and the last has no next", () => {
    const whole = listed().items.map(({ id }) => id);
    assert.equal(listed().next, undefined);
    for (const limit of [1, 3, 8]) {
      const seen: unknown[] = [];
      let cursor: string | undefined;
      for (let pages = 0; pages < 20; pages++) {
        const page = listed({
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        });
        assert.ok(page.items.length <= limit);
        seen.push(...page.items.map(({ id }) => id));
        cursor = page.next;
        if (cursor === undefined) break;
      }
      assert.deepEqual(seen, whole, `pages of ${limit}`);
    }
    assert.equal(
      listed({ limit: 8 }).next,
      undefined,
      "a page that holds the rest has none after it",
    );
  });

  it("gives an empty last page for a cursor past the oldest note, as when the note it was given at has since been taken back", () => {
    assert.deepEqual(listed({ cursor: toCursor({}, ["", ""]) }), { items: [] });
  });

  it("refuses a limit that is no whole number above 0 and a cursor that is none", () => {
    for (const asked of [{ limit: 0 }, { limit: 1.5 }, { cursor: "no" }])
      assert.throws(
        () => listed(asked),
        (error) => error instanceof Refusal,
      );
  });

  it("runs as many queries for a page of one as for a page of six", () => {
    const run = (limit: number) =>
      statementsOfCall(store, (each) => void each.notes({ limit }));
    assert.equal(run(1), run(6));
  });
});
