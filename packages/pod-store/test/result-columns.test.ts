import assert from "node:assert/strict";
import { test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { newPodStore, PodIndex } from "../src/node.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { PREFIXES } from "./derived.js";

// A result's value, unit, flag and reference range are columns of its entry's row, worked out with the row. Whichever write moves the
// lead or its current version, a store that took the files one at a time shows what a store built whole from them shows,
// and what the lab results view gives for the value and unit.

type File = readonly [path: string, triples: readonly Triple[]];

const unread = { read: () => Promise.resolve(undefined) };

/** A lab result, its version and its revision, observed on `day` of March 2026: `says` of the version, and `nodes` beside it. */
const lab = (name: string, says: string, day: number, nodes = "") =>
  `:${name} a cascade:LaboratoryTestResult .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "Potassium" ; ${says} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     cascade:observedAsOf "2026-03-${String(day).padStart(2, "0")}T00:00:00Z"^^xsd:dateTime .
   ${nodes}`;

/** What a result states of a quantity: the link, and the node that holds it. */
const quantity = (id: string, written: string, unit: string) => ({
  link: `cascade:resultQuantity :${id}`,
  node: `:${id} cascade:writtenValue "${written}" ; cascade:unitText "${unit}" .`,
});

const RANGE = ["rangeLow", "rangeLowUnit", "rangeHigh", "rangeHighUnit"];

/** The value, unit, flag and range of each lab result entry, by the names of its members. */
function shown(index: PodIndex): string[] {
  return index.calls
    .entries({
      kind: "lab-result",
      fields: ["value", "unit", "flag", ...RANGE],
    })
    .items.map((item) => {
      const row = item as unknown as Record<string, unknown>;
      return JSON.stringify({
        value: row["value"],
        unit: row["unit"],
        flag: row["flag"],
        ...Object.fromEntries(RANGE.map((field) => [field, row[field]])),
      });
    })
    .sort();
}

test("a result's value, unit and flag follow a new version, a Same and a Before that change the lead, and a retraction, as a store built whole shows them", async () => {
  const taken: File[] = [];
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const take = async (path: string, turtle: string) => {
    const file: File = [path, await parsed(PREFIXES + turtle, path)];
    taken.push(file);
    await index.take([{ path, triples: file[1] }]);
    const whole = new PodIndex(newPodStore(), unread, ADDRESS);
    for (const [at, triples] of taken) whole.store.load(at, triples);
    whole.workOutAll();
    assert.deepEqual(shown(index), shown(whole), `after ${path}`);
    const items = index.calls.entries({
      kind: "lab-result",
      fields: ["id", "value", "unit", ...RANGE],
    }).items as unknown as Record<string, unknown>[];
    for (const lab of index.facts.labResults()) {
      const own = items.find((each) => each["id"] === lab.entry);
      assert.equal(own?.["value"], lab.value, `value after ${path}`);
      assert.equal(own?.["unit"], lab.unit, `unit after ${path}`);
      for (const field of RANGE)
        assert.equal(
          own?.[field],
          (lab as unknown as Record<string, unknown>)[field],
          `${field} after ${path}`,
        );
    }
    return shown(index);
  };
  const said = (value: string, unit: string, flag?: string) =>
    JSON.stringify({ value, unit, ...(flag === undefined ? {} : { flag }) });

  const again = JSON.stringify({
    value: "6.2",
    unit: "mg/dl",
    flag: ["A", "H"],
    rangeLow: "3",
    rangeLowUnit: "mg/dl",
    rangeHigh: "8",
    rangeHighUnit: "mg/dL",
  });
  const aq = quantity("aq", "4.1", "mmol/l");
  assert.deepEqual(
    await take(
      "records/a.ttl",
      `:subject a cascade:Subject .
       ${lab("a", `${aq.link} ; cascade:resultInterpretationCode "N"`, 1, aq.node)}`,
    ),
    [said("4.1", "mmol/l", "N")],
  );
  // A newer version of the record.
  const aq2 = quantity("aq2", "6.2", "mg/dl");
  assert.deepEqual(
    await take(
      "records/a-again.ttl",
      `:aV2 prov:specializationOf :a ; cascade:patient :subject ; cascade:testName "Potassium" ;
         ${aq2.link} ; cascade:resultInterpretationCode "H" , "A" ;
         cascade:referenceRangeLow :alo ; cascade:referenceRangeHigh :ahi .
       ${aq2.node}
       :alo cascade:writtenValue "3" ; cascade:unitText "mg/dl" ; cascade:ucumUnit "mg/dL" .
       :ahi cascade:writtenValue "8" ; cascade:ucumUnit "mg/dL" .
       :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ;
         cascade:observedAsOf "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
    ),
    [again],
  );
  // Another record, observed later, joined to it by a Same: it leads.
  const bq = quantity("bq", "9", "mmol/l");
  await take(
    "records/b.ttl",
    lab("b", `${bq.link} ; cascade:resultInterpretationCode "L"`, 5, bq.node),
  );
  assert.deepEqual(
    await take(
      "judgments/same.ttl",
      `:person a prov:Person .
       :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
    ),
    [said("9", "mmol/l", "L")],
  );
  // A Before that places b's revision behind a's: a leads.
  const placed = await take(
    "judgments/before.ttl",
    `:before a cascade:Judgment ; cascade:verdict cascade:Before ;
       prov:hadMember :bR , :aR2 ; cascade:earlierMember :bR ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-04-02T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.deepEqual(placed, [again]);
  // Its retraction gives the lead back to b.
  assert.deepEqual(
    await take(
      "retractions/before.ttl",
      `:retraction a prov:Activity ; prov:invalidated :before ; prov:wasAssociatedWith :person ;
         prov:startedAtTime "2026-04-03T00:00:00Z"^^xsd:dateTime .`,
    ),
    [said("9", "mmol/l", "L")],
  );
  // A record's own retraction withdraws it and leaves it shown.
  assert.deepEqual(
    await take(
      "retractions/b.ttl",
      `:retractionOfB a prov:Activity ; prov:invalidated :b ; prov:wasAssociatedWith :person ;
         prov:startedAtTime "2026-04-04T00:00:00Z"^^xsd:dateTime .`,
    ),
    [said("9", "mmol/l", "L")],
  );
});

test("a result that states no value, unit or flag of its own shows the plain terms of that name its version states", async () => {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  await index.take([
    {
      path: "records/plain.ttl",
      triples: await parsed(
        `${PREFIXES}:subject a cascade:Subject .
         ${lab("plain", `cascade:value "7" ; cascade:unit "u" ; cascade:flag "F"`, 1)}
         ${lab("bare", `cascade:resultValueText "negative"`, 2)}`,
        "records/plain.ttl",
      ),
    },
  ]);
  const items = index.calls.entries({
    kind: "lab-result",
    fields: ["value", "unit", "flag"],
  }).items as unknown as Record<string, unknown>[];
  assert.deepEqual(
    items
      .map(({ value, unit, flag }) => ({ value, unit, flag }))
      .sort((a, b) => String(a.value).localeCompare(String(b.value))),
    [
      { value: "7", unit: "u", flag: "F" },
      { value: "negative", unit: undefined, flag: undefined },
    ],
  );
});
