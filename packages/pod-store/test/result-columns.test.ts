import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  MemoryFiles,
  podRevision,
  type Triple,
} from "@cascade-runtime/runtime";
import { type Kept, keptStore, newPodStore, PodIndex } from "../src/node.js";
import { ADDRESS, parsed, vocabulary } from "./fixtures.js";
import { PREFIXES } from "./derived.js";
import { meanings } from "./meanings.js";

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

const RANGE = [
  "rangeLow",
  "rangeLowUnit",
  "rangeHigh",
  "rangeHighUnit",
  "rangeText",
  "rangeCount",
];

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

/** Takes each file given into a store, and gives what the store shows then, after checking it is what a store built whole shows. */
function following() {
  const taken: File[] = [];
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  return async (path: string, turtle: string) => {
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
}

test("a result's value, unit and flag follow a new version, a Same and a Before that change the lead, and a retraction, as a store built whole shows them", async () => {
  const take = following();
  const said = (value: string, unit: string, flag?: string | string[]) =>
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
         cascade:referenceRange :arange .
       ${aq2.node}
       :arange cascade:referenceRangeLow :alo ; cascade:referenceRangeHigh :ahi .
       :alo cascade:writtenValue "3" ; cascade:unitText "mg/dl" ; cascade:ucumUnit "mg/dL" .
       :ahi cascade:writtenValue "8" ; cascade:ucumUnit "mg/dL" .
       :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ;
         cascade:observedAsOf "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
    ),
    [again],
  );
  // Another record, observed later, joined to it by a Same: it leads, and the flag holds both records' codes (#1420).
  const joined = said("9", "mmol/l", ["A", "H", "L"]);
  const againJoined = JSON.stringify({
    ...(JSON.parse(again) as object),
    flag: ["A", "H", "L"],
  });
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
    [joined],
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
  assert.deepEqual(placed, [againJoined]);
  // Its retraction gives the lead back to b.
  assert.deepEqual(
    await take(
      "retractions/before.ttl",
      `:retraction a prov:Activity ; prov:invalidated :before ; prov:wasAssociatedWith :person ;
         prov:startedAtTime "2026-04-03T00:00:00Z"^^xsd:dateTime .`,
    ),
    [joined],
  );
  // A record's own retraction withdraws it and leaves it shown.
  assert.deepEqual(
    await take(
      "retractions/b.ttl",
      `:retractionOfB a prov:Activity ; prov:invalidated :b ; prov:wasAssociatedWith :person ;
         prov:startedAtTime "2026-04-04T00:00:00Z"^^xsd:dateTime .`,
    ),
    [joined],
  );
});

/** What a lab result entry shows of a value and the reference range `range` says, as `shown` writes it. */
const rowOf = (value: string, range: Record<string, string> = {}) =>
  JSON.stringify({ value, ...range });

/** A reference range of two bounds, one normal range for everyone, each of its nodes named `id` and `range`, `lo` or `hi`. */
const bounds = (id: string, low: string, high: string) => ({
  link: `cascade:referenceRange :${id}range`,
  nodes: `:${id}range cascade:referenceRangeLow :${id}lo ; cascade:referenceRangeHigh :${id}hi . :${id}lo cascade:writtenValue "${low}" ; cascade:unitText "mg/dl" . :${id}hi cascade:writtenValue "${high}" ; cascade:ucumUnit "mg/dL" .`,
});

test("a result's reference range follows a version that drops it, one that states part of it, a Same, and the retraction of the lead that has it, as a store built whole shows it", async () => {
  const take = following();
  const first = bounds("a1", "3", "8");
  assert.deepEqual(
    await take(
      "records/a.ttl",
      `:subject a cascade:Subject .
       ${lab("a", `cascade:resultValueText "4.1" ; ${first.link}`, 1, first.nodes)}`,
    ),
    [
      rowOf("4.1", {
        rangeLow: "3",
        rangeLowUnit: "mg/dl",
        rangeHigh: "8",
        rangeHighUnit: "mg/dL",
      }),
    ],
  );
  // A newer version of the record that states none: the range goes with it.
  assert.deepEqual(
    await take(
      "records/a-drops.ttl",
      `:aV2 prov:specializationOf :a ; cascade:patient :subject ; cascade:testName "Potassium" ; cascade:resultValueText "4.4" .
       :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ;
         cascade:observedAsOf "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
    ),
    [rowOf("4.4")],
  );
  // A newer version again, that states one bound.
  assert.deepEqual(
    await take(
      "records/a-high.ttl",
      `:aV3 prov:specializationOf :a ; cascade:patient :subject ; cascade:testName "Potassium" ; cascade:resultValueText "4.6" ;
         cascade:referenceRange :a3range .
       :a3range cascade:referenceRangeHigh :a3hi .
       :a3hi cascade:writtenValue "9" ; cascade:ucumUnit "mg/dL" .
       :aR3 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV3 ;
         cascade:observedAsOf "2026-03-03T00:00:00Z"^^xsd:dateTime .`,
    ),
    [rowOf("4.6", { rangeHigh: "9", rangeHighUnit: "mg/dL" })],
  );
  // A record observed earlier, with no range, joined to it by a Same: a still leads and keeps its range.
  await take("records/b.ttl", lab("b", `cascade:resultValueText "9"`, 1));
  const joined = await take(
    "judgments/same.ttl",
    `:person a prov:Person .
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.deepEqual(joined, [
    rowOf("4.6", { rangeHigh: "9", rangeHighUnit: "mg/dL" }),
  ]);
  // The retraction of a, the lead that has the range: whatever the store shows then, a store built whole shows (`take`
  // checks it), and its range is the one its lead's version states.
  const retracted = await take(
    "retractions/a.ttl",
    `:retractionOfA a prov:Activity ; prov:invalidated :a ; prov:wasAssociatedWith :person ;
       prov:startedAtTime "2026-04-04T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(retracted.length, 1);
});

// A store kept beside a pod takes in the files that arrived from outside when it opens, rather than being made again.

const folder = mkdtempSync(join(tmpdir(), "result-columns-"));
after(() => rmSync(folder, { recursive: true, force: true }));

test("a store kept before a result's files arrived from outside takes in its reference range at open, and shows what a store made whole shows", async () => {
  const pod = new MemoryFiles(ADDRESS);
  const write = (path: string, turtle: string) =>
    pod.write(path, new TextEncoder().encode(PREFIXES + turtle));
  const first = bounds("a1", "3", "8");
  await write(
    "records/a.ttl",
    `:subject a cascade:Subject .
     ${lab("a", `cascade:resultValueText "4.1" ; ${first.link}`, 1, first.nodes)}`,
  );
  const inputs = { layout: vocabulary.layout };
  const beside = {
    path: join(folder, "store.db"),
    revision: () => podRevision(pod, vocabulary.layout, ADDRESS),
  };
  const asked = (kept: Kept) =>
    (
      kept.reads.entries({
        kind: "lab-result",
        fields: ["value", ...RANGE],
      }).items as unknown as Record<string, unknown>[]
    )
      .map((item) => JSON.stringify(item))
      .sort();
  const kept = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(kept.made, true);
  assert.equal(asked(kept).length, 1);
  assert.ok(asked(kept)[0]?.includes('"rangeLow":"3"'));
  await kept.close?.();

  // From outside: a new version of a that states another range, and another result that states one.
  const again = bounds("a2", "2", "7");
  await write(
    "records/a-again.ttl",
    `:aV2 prov:specializationOf :a ; cascade:patient :subject ; cascade:testName "Potassium" ;
       cascade:resultValueText "4.9" ; ${again.link} .
     ${again.nodes}
     :aR2 a cascade:Revision ; cascade:revisionOf :a ; cascade:version :aV2 ;
       cascade:observedAsOf "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
  );
  const other = bounds("c1", "10", "20");
  await write(
    "records/c.ttl",
    lab("c", `cascade:resultValueText "15" ; ${other.link}`, 4, other.nodes),
  );
  const whole = await keptStore(pod, ADDRESS, undefined, inputs);
  const taken = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(taken.made, false, "the files were taken in");
  assert.equal(asked(taken).length, 2);
  assert.ok(asked(taken).some((row) => row.includes('"rangeLow":"2"')));
  assert.ok(asked(taken).some((row) => row.includes('"rangeLow":"10"')));
  assert.deepEqual(asked(taken), asked(whole));
  await taken.close?.();
  const next = await keptStore(pod, ADDRESS, beside, inputs);
  assert.equal(next.made, false, "kept as taken in");
  assert.deepEqual(asked(next), asked(whole));
  await next.close?.();
  await whole.close?.();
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

test("a result's flag joins the interpretation codes every member's current version states, not the lead's alone (#1420)", async () => {
  const take = following();
  const flagged = (flag?: string | string[]) =>
    JSON.stringify({ ...(flag === undefined ? {} : { flag }) });
  /** Two records joined by a Same: `a`, and `b`, observed later, which leads. */
  const joined = (a: string, b: string) =>
    `:subject a cascade:Subject .
     ${lab("a", a, 1)}
     ${lab("b", b, 5)}
     :person a prov:Person .
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`;
  // Only the record that does not lead states H: the row says H.
  const items = (
    await take(
      "records/joined.ttl",
      joined(
        `cascade:resultInterpretationCode "H"`,
        `cascade:resultValueText "5.9"`,
      ),
    )
  ).map((each) => JSON.parse(each) as Record<string, unknown>);
  assert.deepEqual(
    items.map(({ value, flag }) => ({ value, flag })),
    [{ value: "5.9", flag: "H" }],
  );
  // Each states its own: both are returned, once each.
  const both = following();
  assert.deepEqual(
    await both(
      "records/joined.ttl",
      joined(
        `cascade:resultInterpretationCode "H"`,
        `cascade:resultInterpretationCode "N" , "H"`,
      ),
    ),
    [flagged(["H", "N"])],
  );
  // A member that states no code but a plain flag gives its flag.
  const plain = following();
  assert.deepEqual(
    await plain(
      "records/joined.ttl",
      joined(`cascade:flag "L"`, `cascade:resultInterpretationCode "N"`),
    ),
    [flagged(["L", "N"])],
  );
});

test("a waiting record that leads shows the value, unit, range and status of the record joined to it that has a value, in the list, the lab results and the entry alone, in either order (#1564)", async () => {
  const q = quantity("fq", "7.1", "mmol/L");
  const range = bounds("f", "3.5", "5.1");
  const files = [
    [
      "records/final.ttl",
      lab(
        "final",
        `cascade:workflowStatus "final" ; cascade:resultValueKind cascade:QuantityResultValue ; ${q.link} ; ${range.link} ;
         cascade:resultInterpretationCode "HH"`,
        1,
        `${q.node} ${range.nodes}`,
      ),
    ],
    [
      "records/waiting.ttl",
      lab("waiting", `cascade:workflowStatus "registered"`, 2),
    ],
    [
      "judgments/same.ttl",
      `:subject a cascade:Subject . :person a prov:Person .
       :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :final , :waiting ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
    ],
  ] as const;
  for (const order of [files, [...files].reverse()]) {
    const index = new PodIndex(newPodStore(), unread, ADDRESS);
    for (const [path, turtle] of order)
      await index.take([
        { path, triples: await parsed(PREFIXES + turtle, path) },
      ]);
    const [row] = index.calls.entries({
      kind: "lab-result",
      fields: [
        "id",
        "status",
        "value",
        "unit",
        "rangeLow",
        "resultValueKind",
        "workflowStatus",
        "flag",
      ],
    }).items as unknown as Record<string, string>[];
    assert.partialDeepStrictEqual(row, {
      status: "final",
      value: "7.1",
      unit: "mmol/L",
      rangeLow: "3.5",
      resultValueKind:
        "https://ns.cascadeprotocol.org/cascade#QuantityResultValue",
      workflowStatus: "final",
      flag: "HH",
    });
    assert.partialDeepStrictEqual(index.facts.labResults()[0], {
      lead: "urn:x:waiting",
      status: "final",
      value: "7.1",
      unit: "mmol/L",
      rangeLow: "3.5",
    });
    assert.partialDeepStrictEqual(index.calls.entry(String(row?.["id"])), {
      status: "final",
      statusFrom: "urn:x:final",
      valueFrom: "urn:x:final",
    });
  }
});

const absent = (code?: string) => ({
  link: "cascade:valueAbsentForReason :why",
  node: `:why cascade:absentValueProperty cascade:resultValueKind${code === undefined ? "" : ` ; cascade:absentReasonCode <https://ns.cascadeprotocol.org/codes/data-absent-reason/${code}>`} .`,
});
const notObservedRange = bounds("n", "8", "9");

for (const [says, status, reason, taken] of [
  ["corrected", "corrected", undefined, false],
  ["amended", "amended", undefined, false],
  ["cancelled", "cancelled", undefined, false],
  ["not observed, with a value and a range", undefined, undefined, false],
  ["final, its value absent for an error", "final", absent("error"), false],
  ["final, its value absent in words alone", "final", absent(), false],
  [
    "registered, its value absent as the test was not performed",
    "registered",
    absent("not-performed"),
    false,
  ],
  ["final, with no proper value", "final", absent("not-applicable"), false],
  ["final, its value unknown", "final", absent("unknown"), true],
  ["final, with no reason", "final", undefined, true],
  ["registered, its value unknown", "registered", absent("unknown"), true],
] as const)
  test(`a newer record with no value of its own, ${says}, ${taken ? "shows the older record's 7.1" : "shows no value and no range, and its own status"}, in either order (C6g, #1564)`, async () => {
    const q = quantity("fq", "7.1", "mmol/L");
    const range = bounds("f", "3.5", "5.1");
    const files = [
      [
        "records/older.ttl",
        lab(
          "older",
          `cascade:workflowStatus "final" ; cascade:resultValueKind cascade:QuantityResultValue ; ${q.link} ; ${range.link}`,
          1,
          `${q.node} ${range.nodes}`,
        ),
      ],
      [
        "records/newer.ttl",
        lab(
          "newer",
          status === undefined
            ? `cascade:statedAbsent true ; cascade:resultValueKind cascade:TextResultValue ; cascade:resultValueText "9.9" ; ${notObservedRange.link}`
            : `cascade:workflowStatus "${status}"${reason === undefined ? "" : ` ; ${reason.link}`}`,
          2,
          reason?.node ?? (status === undefined ? notObservedRange.nodes : ""),
        ),
      ],
      [
        "judgments/same.ttl",
        `:subject a cascade:Subject . :person a prov:Person .
         :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :older , :newer ;
           prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
      ],
    ] as const;
    const own = status ?? "stated-absent";
    for (const order of [files, [...files].reverse()]) {
      const index = new PodIndex(
        newPodStore(),
        unread,
        ADDRESS,
        undefined,
        meanings,
      );
      for (const [path, turtle] of order)
        await index.take([
          { path, triples: await parsed(PREFIXES + turtle, path) },
        ]);
      const [row] = index.calls.entries({
        kind: "lab-result",
        fields: [
          "id",
          "status",
          "value",
          "rangeLow",
          "rangeCount",
          "resultValueText",
          "resultQuantity",
          "referenceRange",
        ],
      }).items as unknown as Record<string, unknown>[];
      assert.ok(row);
      const entry = index.calls.entry(String(row["id"]));
      const facts = index.facts.labResults()[0];
      assert.deepEqual(
        {
          lead: facts?.lead,
          list: [row["status"], row["value"], row["rangeLow"]],
          labs: [facts?.status, facts?.value, facts?.rangeLow],
          entry: [entry?.status, entry?.statusFrom, entry?.valueFrom],
        },
        taken
          ? {
              lead: "urn:x:newer",
              list: ["final", "7.1", "3.5"],
              labs: ["final", "7.1", "3.5"],
              entry: ["final", "urn:x:older", "urn:x:older"],
            }
          : {
              lead: "urn:x:newer",
              list: [own, undefined, undefined],
              labs: [own, undefined, undefined],
              entry: [own, "urn:x:newer", undefined],
            },
      );
      if (!taken)
        for (const field of [
          "rangeCount",
          "resultValueText",
          "resultQuantity",
          "referenceRange",
        ])
          assert.equal(row[field], undefined, field);
    }
  });

/** Every order of the items. */
const ordersOf = <T>(items: readonly T[]): T[][] =>
  items.length < 2
    ? [[...items]]
    : items.flatMap((each, at) =>
        ordersOf(items.filter((_, other) => other !== at)).map((rest) => [
          each,
          ...rest,
        ]),
      );

// Each holds three records of one test, the oldest first and the newest waiting; `byPerson` are those the person entered.
for (const [says, [first, second], byPerson, from] of [
  ["corrected", ["7.1", "corrected"], [], undefined],
  ["amended", ["7.1", "amended"], [], undefined],
  ["cancelled", ["7.1", "cancelled"], [], undefined],
  ["final, its value absent for an error", ["7.1", "error"], [], undefined],
  ["not observed, with a value", ["7.1", "not observed"], [], undefined],
  ["final, its value unknown", ["7.1", "unknown"], [], "a"],
  ["the 7.1, after a corrected one", ["corrected", "7.1"], [], "b"],
  [
    "corrected, and the waiting one is the person's",
    ["7.1", "corrected"],
    ["c"],
    undefined,
  ],
  [
    "corrected, and the other two are the person's",
    ["7.1", "corrected"],
    ["a", "c"],
    "a",
  ],
  [
    "the 7.1, and the other two are the person's, the older cancelled",
    ["cancelled", "7.1"],
    ["a", "c"],
    undefined,
  ],
] as const)
  test(`a waiting record that leads, after one that is ${says}, shows ${from === undefined ? "no number" : "the 7.1"}, in every order of import (C6g, #1564)`, async () => {
    const stating = (name: string, what: string): [string, string] => {
      if (what === "7.1") {
        const q = quantity(`${name}q`, "7.1", "mmol/L");
        const range = bounds(name, "3.5", "5.1");
        return [
          `cascade:workflowStatus "final" ; cascade:resultValueKind cascade:QuantityResultValue ; ${q.link} ; ${range.link}`,
          `${q.node} ${range.nodes}`,
        ];
      }
      if (what === "not observed")
        return [
          `cascade:statedAbsent true ; cascade:resultValueKind cascade:TextResultValue ; cascade:resultValueText "9.9" ; ${notObservedRange.link}`,
          notObservedRange.nodes,
        ];
      if (what === "error" || what === "unknown") {
        const reason = absent(what);
        return [`cascade:workflowStatus "final" ; ${reason.link}`, reason.node];
      }
      return [`cascade:workflowStatus "${what}"`, ""];
    };
    const files = [
      ...[first, second, "registered"].map((what, at) => {
        const name = ["a", "b", "c"][at] as string;
        const [said, nodes] = stating(name, what);
        const derived = (byPerson as readonly string[]).includes(name)
          ? ""
          : `:${name}R prov:wasDerivedFrom :doc .`;
        return [
          `records/${name}.ttl`,
          lab(name, said, at + 1, `${nodes} ${derived}`),
        ] as const;
      }),
      [
        "judgments/same.ttl",
        `:subject a cascade:Subject . :person a prov:Person .
         :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b , :c ;
           prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
      ] as const,
    ];
    for (const order of ordersOf(files)) {
      const index = new PodIndex(
        newPodStore(),
        unread,
        ADDRESS,
        undefined,
        meanings,
      );
      for (const [path, turtle] of order)
        await index.take([
          { path, triples: await parsed(PREFIXES + turtle, path) },
        ]);
      const [row] = index.calls.entries({
        kind: "lab-result",
        fields: ["id", "status", "value", "rangeLow", "resultValueText"],
      }).items as unknown as Record<string, unknown>[];
      assert.ok(row);
      const entry = index.calls.entry(String(row["id"]));
      const facts = index.facts.labResults()[0];
      assert.deepEqual(
        {
          lead: facts?.lead,
          list: [row["status"], row["value"], row["rangeLow"]],
          words: row["resultValueText"],
          labs: [facts?.status, facts?.value, facts?.rangeLow],
          entry: [entry?.statusFrom, entry?.valueFrom],
        },
        from === undefined
          ? {
              lead: "urn:x:c",
              list: ["registered", undefined, undefined],
              words: undefined,
              labs: ["registered", undefined, undefined],
              entry: ["urn:x:c", undefined],
            }
          : {
              lead: "urn:x:c",
              list: ["final", "7.1", "3.5"],
              words: undefined,
              labs: ["final", "7.1", "3.5"],
              entry: [`urn:x:${from}`, `urn:x:${from}`],
            },
        order.map(([path]) => path).join(", "),
      );
    }
  });
