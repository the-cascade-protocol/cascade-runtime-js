import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Disagreements } from "../src/disagreements.js";
import { long } from "../src/index.js";
import { keepNegatives } from "../src/negatives.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { derived, PEOPLE } from "./befores.js";
import { PREFIXES, reads } from "./derived.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";
import { asHeld, asRuled, type Kind, madeUp } from "./made-up-states.js";
import { meanings } from "./meanings.js";

// An act one source gives under one number both as done and as a plan (the vocabulary's runtime/currency.feature, C2, step
// 2c, and C6h): what was done stays done, and the entry says that the number names a plan too.

const WORD = "same-number-plan";

/** What a version says in each state, by its name; an act in the states `done` and `active` was done. */
const STATES = {
  active: 'cascade:workflowStatus "completed"',
  "done-no-status": "",
  "a-plan": "cascade:planned true",
  planned: "cascade:planned true",
  "not-to-be": "cascade:doNotPerform true",
  never: 'cascade:workflowStatus "not-done"',
  "none-known": "cascade:noneKnownCode <http://snomed.info/id/787481004>",
  gone: 'cascade:workflowStatus "entered-in-error"',
  "gone-plan":
    'cascade:planned true ; cascade:workflowStatus "entered-in-error"',
};
/** A visit's: its source can state the status planned. */
const VISIT_STATES = {
  ...STATES,
  booked: 'cascade:planned true ; cascade:workflowStatus "planned"',
};
const ACTS: readonly Kind[] = [
  ["Vaccination", STATES],
  ["MedicalProcedure", STATES],
  ["HealthcareEncounter", VISIT_STATES],
];
const KINDS: readonly Kind[] = [
  ...ACTS,
  ...ACTS,
  ["PrescribedOrReportedMedication", STATES],
];

const unread = { read: () => Promise.resolve(undefined) };
/** An empty store that knows which statements say no. */
function empty(): PodIndex {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  keepNegatives(index.store.db, meanings.negatives);
  return index;
}

const day = (text: string) => `"${text}T00:00:00Z"^^xsd:dateTime`;

/** An entry's words, as `record word record`. */
const wordsIn = ({ store }: PodIndex): string[] =>
  new Disagreements(store.db)
    .all()
    .map(({ record, word, other }) =>
      [long(record), word, long(other)].join(" "),
    )
    .sort();

// PLANNED_SEEDS runs more of them than a change to the rule needs kept.
const seeds = Number(process.env["PLANNED_SEEDS"] ?? 3);

test("C2, C6h: acts given as done and as planned under one number, made up at random, read, are listed and say what the vocabulary's queries say", async () => {
  let said = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { turtle, records } = madeUp(seed, KINDS);
    // Each record of a class and the one before it of that class are one thing, for a third of them.
    const last = new Map<string, string>();
    let same = "";
    for (const [record, kind] of records) {
      const before = last.get(kind);
      if (before !== undefined && Number(record.slice(1)) % 3 === 0)
        same += `:${record}-same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :${before} , :${record} ;
          prov:wasAttributedTo :person ; prov:generatedAtTime ${day("2026-12-01")} .\n`;
      last.set(kind, record);
    }
    const index = empty();
    index.store.load(
      "files/all.ttl",
      await parsed(PREFIXES + turtle + same, "files/all.ttl"),
    );
    index.workOutAll();
    const union = await derived(index.store);
    const held = asHeld(index.store, records.keys());
    assert.deepEqual(
      [...held].sort(),
      [...(await asRuled(union))].sort(),
      `seed ${String(seed)}`,
    );
    const { rows } = await union.select(
      await readText(vocabulary.files, "queries/reads/disagreements.rq"),
    );
    const words = wordsIn(index);
    assert.deepEqual(
      words,
      rows
        .map((row) =>
          ["record", "disagreement", "other"]
            .map((name) => row.get(name)?.value)
            .join(" "),
        )
        .sort(),
      `seed ${String(seed)}`,
    );
    const flagged = words.filter((each) => each.includes(WORD));
    said += flagged.length;
    for (const each of flagged)
      assert.match(String(held.get(each.split(" ")[0] ?? "")), /-v\d|-entered/);
    const asked = reads(index.store)
      .review()
      .filter(({ kind }) => String(kind) === WORD);
    assert.deepEqual(asked, [], "asks nothing");
  }
  assert.ok(said > 2 * seeds, String(said));
});

/** A store that takes one file after another, and what it says of `:act`. */
function arriving() {
  const index = empty();
  const whole = empty();
  let count = 0;
  const take = async (turtle: string): Promise<[string, number]> => {
    const path = `files/${String(count++)}.ttl`;
    const triples = await parsed(PREFIXES + turtle, path);
    whole.store.load(path, triples);
    await index.take([{ path, triples }]);
    whole.workOutAll();
    assert.deepEqual(wordsIn(index), wordsIn(whole), path);
    const { version } = index.store.db
      .prepare("SELECT version FROM current WHERE record = 'urn:x:act'")
      .get() as { version: string };
    return [version.replace("urn:x:", ""), wordsIn(index).length];
  };
  return {
    start: () =>
      take(`${PEOPLE[1]} :act a cascade:Vaccination .
        :done prov:specializationOf :act ; cascade:patient :subject ; cascade:workflowStatus "completed" .
        :planned prov:specializationOf :act ; cascade:patient :subject ; cascade:planned true .
        ${document("planned", "2026-03-10")}`),
    take,
  };
}

const document = (state: string, made: string) =>
  `:${state}-document a prov:Entity ; dct:created ${day(made)} .
   :${state}-revision a cascade:Revision ; cascade:revisionOf :act ; cascade:version :${state} ;
     prov:wasDerivedFrom :${state}-document ; prov:wasGeneratedBy :${state}-import ;
     cascade:observedAsOf ${day(made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .
   :${state}-import a cascade:Import ; prov:used :${state}-document ; prov:startedAtTime ${day("2026-12-01")} .`;

test("C6h: a plan that was carried out and is given again says so from then on, and no more once the person says it was wrong", async () => {
  const { start, take } = arriving();
  assert.deepEqual(await start(), ["planned", 0]);
  assert.deepEqual(await take(document("done", "2026-06-10")), ["done", 0]);
  // The same state given again changes no current revision.
  assert.deepEqual(
    await take(`:again a prov:Entity ; dct:created ${day("2026-08-10")} ; cascade:repeatsState :planned-revision .
      :again-import a cascade:Import ; prov:used :again ; prov:startedAtTime ${day("2026-12-02")} .`),
    ["done", 1],
  );
  assert.deepEqual(
    await take(`:wrong a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:hadMember :planned-revision ;
      prov:wasAttributedTo :person ; prov:generatedAtTime ${day("2026-12-03")} .`),
    ["done", 0],
  );
});

test("C2: a visit whose source sets its status back to planned reads as planned, in both orders of import", async () => {
  const visit = `${PEOPLE[1]} :act a cascade:HealthcareEncounter .
    :held prov:specializationOf :act ; cascade:patient :subject ; cascade:workflowStatus "finished" .
    :booked prov:specializationOf :act ; cascade:patient :subject ; cascade:planned true ; cascade:workflowStatus "planned" .`;
  const held = document("held", "2026-03-10");
  const booked = document("booked", "2026-06-10");
  for (const [first, then] of [
    [held, booked],
    [booked, held],
  ] as const) {
    const { take } = arriving();
    await take(visit + first);
    assert.deepEqual(await take(then), ["booked", 0]);
  }
});

test("C2: an act done and planned by documents of one day reads as done", async () => {
  const { start, take } = arriving();
  await start();
  assert.deepEqual(await take(document("done", "2026-03-10")), ["done", 1]);
});
