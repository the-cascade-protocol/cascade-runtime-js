import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "@cascade-runtime/runtime/node";
import {
  EntryCalls,
  type EntryRow,
  EntryRows,
  newPodStore,
} from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { PodStore } from "../src/index.js";
import { derivedSql, layoutSql } from "../src/node.js";
import { entryOf, fixtureStore, loadTurtle, workOutAll } from "./derived.js";
import { fixtureNames, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { priyasPod } from "./priyas-pod.js";
import { counting } from "./statements-run.js";

// Each fact of an entry's row on the vocabulary's fixture made for it; the values are those its expected rows give.

/** The row of the entry each record of the fixture is in. */
async function rowOf(
  fixture: string,
): Promise<(record: string) => EntryRow | undefined> {
  const store = await fixtureStore(fixture);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return (record) => rows.row(entryOf(store, record) ?? "");
}

test("an allergy entry shows the highest criticality its members state", async () => {
  const row = await rowOf("highest-criticality");
  assert.equal(row("urn:x:high")?.criticality, "high");
});

test("the lead is the member at the latest source change time, and one the person entered over any pulled", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:older")?.lead, "urn:x:newer");
  assert.equal(row("urn:x:pulled")?.lead, "urn:x:entered");
});

test("an allergy entry takes its status only from a member read from a document", async () => {
  const row = await rowOf("status-from-the-latest-that-states-one");
  assert.equal(row("urn:x:allergyEntered")?.status, "active");
  assert.equal(row("urn:x:allergyEnteredAlone")?.status, null);
});

test("the lead is the member a person's Before does not place before another member's current revision", async () => {
  const row = await rowOf("the-lead-member");
  assert.equal(row("urn:x:clocksFirst")?.lead, "urn:x:shownFirst");
});

test("a member whose act's clock a person discounted stands beside the one observed last, and the least IRI leads", async () => {
  const row = await rowOf("an-act-whose-clock-is-discounted");
  assert.equal(
    row("urn:x:migrainePulledByThemLater")?.lead,
    "urn:x:migraineNotedOnTheSkewedClock",
  );
});

/** The row of the one entry the Turtle's records are joined into by the person's Same of `members`. */
async function joined(
  records: string,
  members: readonly string[],
  more = "",
): Promise<EntryRow | undefined> {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     ${records}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${members.map((each) => `:${each}`).join(" , ")} ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .
     ${more}`,
  );
  workOutAll(store);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return rows.row(entryOf(store, `urn:x:${members[0] ?? ""}`) ?? "");
}

/** A condition, its version and its current revision: `says` of the version, `revision` of the revision. */
const condition = (name: string, says: string, revision: string) =>
  `:${name} a cascade:ProblemOrDiagnosis .
   :${name}Version prov:specializationOf :${name} ; cascade:patient :subject ; cascade:conditionName "Asthma" ${says} .
   :${name}Revision a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}Version ; ${revision} .`;

test("the status comes from the latest change time among the members that state one, not among every member", async () => {
  // entry-picks.rq: a1 states none, so its change time of June 2025 ranks nothing; of a2 (changed January 2024)
  // and a3 (no change time), a2 was observed last.
  const row = await joined(
    [
      condition(
        "a1",
        "",
        `prov:wasDerivedFrom :document ; pav:lastUpdateOn "2025-06-01T00:00:00Z"^^xsd:dateTime ;
         cascade:observedAsOf "2025-06-02T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "a2",
        `; cascade:clinicalStatus "inactive"`,
        `prov:wasDerivedFrom :document ; pav:lastUpdateOn "2024-01-01T00:00:00Z"^^xsd:dateTime ;
         cascade:observedAsOf "2025-07-01T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "a3",
        `; cascade:clinicalStatus "active"`,
        `prov:wasDerivedFrom :document ; cascade:observedAsOf "2023-01-01T00:00:00Z"^^xsd:dateTime`,
      ),
    ].join("\n"),
    ["a1", "a2", "a3"],
  );
  assert.equal(row?.status, "inactive");
  assert.equal(row?.statusFrom, "urn:x:a2");
  // The members newest first: a1 changed last, then of the rest a2, then a3.
  assert.deepEqual(row.order, ["urn:x:a1", "urn:x:a2", "urn:x:a3"]);
});

test("a vaccination or a procedure one record says was completed reads so beside one that says less, whichever is newer", async () => {
  // status-member-candidates.rq (C6): one clinic broke off, and another gave it.
  const act = (cls: string, name: string, says: string, on: string) =>
    `:${name} a cascade:${cls} .
     :${name}Version prov:specializationOf :${name} ; cascade:patient :subject ${says} .
     :${name}Revision a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}Version ;
       prov:wasDerivedFrom :document ; cascade:observedAsOf "${on}T00:00:00Z"^^xsd:dateTime .`;
  const status = (word: string) => `; cascade:workflowStatus "${word}"`;
  const [june, july] = ["2026-06-01", "2026-07-01"];
  const shown = async (
    cls: string,
    done: string,
    other: string,
    isNewer: boolean,
    more = "",
  ) => {
    const row = await joined(
      [
        act(cls, "done", done, isNewer ? july : june),
        act(cls, "other", other, isNewer ? june : july),
      ].join("\n"),
      ["done", "other"],
      more,
    );
    return row?.status;
  };
  for (const cls of ["Vaccination", "MedicalProcedure"])
    for (const isNewer of [true, false])
      for (const word of ["stopped", "on-hold", "in-progress"]) {
        assert.equal(
          await shown(cls, status("completed"), status(word), isNewer),
          "completed",
          `${cls}, ${word}, the completed one ${isNewer ? "newer" : "older"}`,
        );
      }
  assert.equal(
    await shown(
      "Vaccination",
      status("completed"),
      status("stopped"),
      true,
      `:before a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :doneRevision , :otherRevision ;
         cascade:earlierMember :doneRevision ; prov:wasAttributedTo :person ;
         prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
         prov:generatedAtTime "2026-08-01T00:00:00Z"^^xsd:dateTime .`,
    ),
    "stopped",
    "the person placed the completed state first",
  );
});

test("of two members the person entered, a Before places one behind the other in the lead", async () => {
  // lead-member-candidates.rq: e1, observed last, is placed before e2, so e2 leads.
  const row = await joined(
    [
      condition(
        "e1",
        "",
        `cascade:observedAsOf "2026-02-01T00:00:00Z"^^xsd:dateTime`,
      ),
      condition(
        "e2",
        "",
        `cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime`,
      ),
    ].join("\n"),
    ["e1", "e2"],
    `:e1First a cascade:Judgment ; cascade:verdict cascade:Before ;
       prov:hadMember :e1Revision , :e2Revision ; cascade:earlierMember :e1Revision ;
       prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2026-03-02T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(row?.lead, "urn:x:e2");
});

/**
 * The row of the entry each of the records is in, each record one version of its class saying `says`, joined by a
 * person's Same where `same` names them, under the vocabulary's negative statements.
 */
async function said(
  records: Readonly<Record<string, readonly [cls: string, says: string]>>,
  same: readonly string[] = [],
): Promise<(record: string) => EntryRow | undefined> {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "said.ttl",
    `:subject a cascade:Subject . :person a prov:Person . :summary a prov:Entity .
     ${Object.entries(records)
       .map(
         ([name, [cls, says]]) => `:${name} a cascade:${cls} .
           :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
           :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
             prov:wasDerivedFrom :summary ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
       )
       .join("\n")}
     ${
       same.length === 0
         ? ""
         : `:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${same.map((each) => `:${each}`).join(" , ")} ;
              prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`
     }`,
  );
  workOutAll(store);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return (record) => rows.row(entryOf(store, `urn:x:${record}`) ?? "");
}

const allergic = (says: string) =>
  ["AllergyOrIntolerance", `cascade:allergenName "Peanut" ; ${says}`] as const;

test("an allergy stated absent says no: negative, stated-absent, with no criticality or severity of its own", async () => {
  const row = await said({
    no: allergic(
      'cascade:statedAbsent true ; cascade:allergyCriticality "high" ; cascade:severityStatedForAllergy "severe"',
    ),
  });
  assert.equal(row("no")?.negative, true);
  assert.equal(row("no")?.status, "stated-absent");
  assert.equal(row("no")?.criticality, null);
  assert.equal(row("no")?.severity, null);
});

test("a member stated absent never speaks for a member that is positive", async () => {
  const row = await said(
    {
      yes: allergic(
        'cascade:clinicalStatus "active" ; cascade:allergyCriticality "low" ; cascade:severityStatedForAllergy "mild"',
      ),
      no: allergic(
        'cascade:statedAbsent true ; cascade:allergyCriticality "high" ; cascade:severityStatedForAllergy "severe"',
      ),
    },
    ["yes", "no"],
  );
  assert.equal(row("yes")?.negative, false);
  assert.equal(row("yes")?.status, "active");
  assert.equal(row("yes")?.criticality, "low");
  assert.equal(row("yes")?.severity, "mild");
});

/** The date of a record of the class, and what it was read from. */
async function dated(cls: string, says: string) {
  const row = (await said({ one: [cls, says] }))("one");
  return [row?.date ?? null, row?.dateBasis ?? null];
}

const day = (property: string, value: string) =>
  `cascade:${property} "${value}"^^xsd:date`;

test("a medication's date is its start of use, else a time of use, else the day written, and says which", async () => {
  const written = day("prescriptionWrittenDate", "2025-01-01");
  const use = day("medicationUseTime", "2025-02-02");
  const start = day("medicationUseStartDate", "2025-03-03");
  const medication = "PrescribedOrReportedMedication";
  assert.deepEqual(await dated(medication, `${written} ; ${use} ; ${start}`), [
    "2025-03-03",
    "use-start",
  ]);
  assert.deepEqual(await dated(medication, `${written} ; ${use}`), [
    "2025-02-02",
    "use-time",
  ]);
  assert.deepEqual(await dated(medication, written), [
    "2025-01-01",
    "written-date",
  ]);
});

test("a note's date is the day it was written, else the day it was indexed, and says which", async () => {
  const indexed = day("noteOrDocumentIndexedDate", "2025-02-02");
  const note = "ClinicalNoteOrDocument";
  assert.deepEqual(
    await dated(
      note,
      `${indexed} ; ${day("noteOrDocumentDate", "2025-01-01")}`,
    ),
    ["2025-01-01", "written-date"],
  );
  assert.deepEqual(await dated(note, indexed), ["2025-02-02", "indexed-date"]);
});

test("a planned act's date is the time it is planned for, and a planned act with none has no date", async () => {
  const planned = `cascade:planned true ; ${day("plannedTime", "2027-01-01")}`;
  for (const act of ["Vaccination", "MedicalProcedure"])
    assert.deepEqual(await dated(act, planned), ["2027-01-01", "planned-time"]);
  assert.deepEqual(await dated("MedicalProcedure", "cascade:planned true"), [
    null,
    null,
  ]);
});

test("a dispense with no hand-over and an interpretation never issued have no date: another day is not taken for it", async () => {
  assert.deepEqual(
    await dated(
      "MedicationDispense",
      day("dispensePreparedTime", "2025-01-01"),
    ),
    [null, null],
  );
  assert.deepEqual(
    await dated(
      "VariantInterpretation",
      day("variantInterpretationDate", "2025-01-01"),
    ),
    [null, null],
  );
});

test("a value of each kind that is no quantity, code or text is read as that value, on a result and on its component", async () => {
  const nodes = `
    :trace cascade:sampledDataOrigin :traceO ; cascade:sampleIntervalMilliseconds 10 ; cascade:sampledDataDimensions 1 .
    :traceO cascade:writtenValue "2048" .`;
  for (const [says, value, member] of [
    ["cascade:resultValueBoolean true", "true", { valueBoolean: true }],
    ["cascade:resultValueBoolean false", "false", { valueBoolean: false }],
    [
      'cascade:resultValueDateTime "2026-03-01T08:30:00Z"^^xsd:dateTime',
      "2026-03-01T08:30:00Z",
      { valueDateTime: "2026-03-01T08:30:00Z" },
    ],
    [
      'cascade:resultValueTimeOfDay "07:30:00"^^xsd:time',
      "07:30:00",
      { valueTimeOfDay: "07:30:00" },
    ],
    [
      'cascade:resultValuePeriodStart "2026-03-01"^^xsd:date',
      undefined,
      { valuePeriod: { start: "2026-03-01" } },
    ],
    [
      "cascade:sampledData :trace",
      undefined,
      {
        sampledData: {
          node: "urn:x:trace",
          origin: "2048",
          intervalMilliseconds: "10",
          dimensions: "1",
          traceNotSent: true,
        },
      },
    ],
  ] as const) {
    const store = newPodStore();
    await loadTurtle(
      store,
      "value.ttl",
      `:subject a cascade:Subject . :one a cascade:Observation .
       :oneV prov:specializationOf :one ; cascade:patient :subject ; cascade:testName "one" ; ${says} ; cascade:component :part .
       :part cascade:testName "part" ; ${says} . ${nodes}
       :oneR a cascade:Revision ; cascade:revisionOf :one ; cascade:version :oneV ;
         cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    const [row] = new EntryCalls(store.db).entries({
      kind: "observation",
      fields: ["value"],
      include: ["members"],
    }).items as unknown as {
      value?: string;
      members: Record<string, unknown>[];
    }[];
    assert.equal(row?.value, value, says);
    const [shown] = row?.members ?? [];
    const [part] = (shown?.["components"] ?? []) as Record<string, unknown>[];
    for (const [key, want] of Object.entries(member)) {
      assert.deepEqual(shown?.[key], want, says);
      assert.deepEqual(part?.[key], want, `${says}, of a component`);
    }
    assert.equal(part?.["value"], value, says);
  }
});

/** One record of `kind`, its version saying `says`, in an entry of its own. */
async function alone(
  kind: string,
  says: string,
): Promise<EntryRow | undefined> {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `:subject a cascade:Subject .
     :one a cascade:${kind} .
     :oneVersion prov:specializationOf :one ; cascade:patient :subject ; ${says} .
     :oneRevision a cascade:Revision ; cascade:revisionOf :one ; cascade:version :oneVersion ;
       prov:wasDerivedFrom :document ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  const rows = new EntryRows(store.db);
  rows.workOutAll();
  return rows.row(entryOf(store, "urn:x:one") ?? "");
}

const UNKNOWN = `cascade:allergenName "Penicillin" ; cascade:valueAbsentForReason :oneVersion\\#absent-abatementDate .
  :oneVersion\\#absent-abatementDate cascade:absentValueProperty cascade:abatementDate ;
    cascade:absentReasonCode <https://ns.cascadeprotocol.org/codes/nullflavor/UNK> .
  :oneVersion cascade:patient :subject`;

test("an allergy resolved on a date its source does not know reads resolved, date unknown, never as ongoing", async () => {
  for (const status of [
    "",
    ' ; cascade:clinicalStatus "active"',
    ' ; cascade:clinicalStatus "resolved"',
  ]) {
    const row = await alone("AllergyOrIntolerance", UNKNOWN + status);
    assert.deepEqual(
      [row?.status, row?.abatement],
      ["resolved", "date unknown"],
      status,
    );
  }
  // One that states nothing else a list shows too.
  const coded = await alone(
    "AllergyOrIntolerance",
    UNKNOWN.replace(
      'cascade:allergenName "Penicillin"',
      "cascade:allergenCode <https://example.org/penicillin>",
    ),
  );
  assert.deepEqual(
    [coded?.name, coded?.status, coded?.abatement],
    [null, "resolved", "date unknown"],
  );
  // What the source says beyond that stands: inactive is not ongoing, and one it refutes was never theirs.
  const inactive = await alone(
    "AllergyOrIntolerance",
    `${UNKNOWN} ; cascade:clinicalStatus "inactive"`,
  );
  assert.deepEqual(
    [inactive?.status, inactive?.abatement],
    ["inactive", "date unknown"],
  );
  const refuted = await alone(
    "AllergyOrIntolerance",
    `${UNKNOWN} ; cascade:verificationStatus "refuted"`,
  );
  assert.deepEqual([refuted?.status, refuted?.abatement], ["refuted", null]);
});

test("an end absent for any reason but the null flavor UNK does not say an allergy resolved", async () => {
  for (const reason of [
    "nullflavor/NI",
    "nullflavor/NA",
    "nullflavor/PINF",
    "data-absent-reason/masked",
    "data-absent-reason/not-applicable",
    "data-absent-reason/unknown",
  ])
    for (const status of [null, "active"]) {
      const row = await alone(
        "AllergyOrIntolerance",
        UNKNOWN.replace("nullflavor/UNK", reason) +
          (status === null ? "" : ` ; cascade:clinicalStatus "${status}"`),
      );
      assert.deepEqual(
        [row?.status, row?.abatement],
        [status, null],
        `${reason} ${status}`,
      );
    }
  // UNK says it, whatever other reason stands beside it.
  const both = await alone(
    "AllergyOrIntolerance",
    UNKNOWN.replace(
      "nullflavor/UNK>",
      "nullflavor/UNK> , <https://ns.cascadeprotocol.org/codes/nullflavor/NI>",
    ),
  );
  assert.deepEqual(
    [both?.status, both?.abatement],
    ["resolved", "date unknown"],
  );
});

/** An allergy that states an end, and whatever else `more` says of it. */
const ENDED = (date: string, more = "") =>
  `cascade:allergenName "Penicillin" ; cascade:abatementDate "${date}"^^xsd:${date.length === 4 ? "gYear" : date.length === 7 ? "gYearMonth" : "date"}${more}`;

test("an allergy's known resolution date reads resolved, never as ongoing", async () => {
  for (const [more, status] of [
    ["", "resolved"],
    [' ; cascade:clinicalStatus "active"', "resolved"],
    [' ; cascade:clinicalStatus "resolved"', "resolved"],
    [' ; cascade:clinicalStatus "inactive"', "inactive"],
    [' ; cascade:verificationStatus "refuted"', "refuted"],
    [" ; cascade:statedAbsent true", "stated-absent"],
  ] as const) {
    const row = await alone("AllergyOrIntolerance", ENDED("2020-05", more));
    assert.deepEqual([row?.status, row?.abatement], [status, "2020-05"], more);
  }
});

test("an end later than when its source said it does not say an allergy resolved, and the row still has the date", async () => {
  // The document is of 2026-01-01.
  for (const [date, recorded, resolved] of [
    ["2027", "", false],
    ["2026-02", "", false],
    ["2026-01-02", "", false],
    ["2026", "", true],
    ["2026-01-01", "", true],
    ["2026-03-01", ' ; cascade:recordedDate "2026-06-01"^^xsd:date', true],
    ["2026-07-01", ' ; cascade:recordedDate "2026-06-01"^^xsd:date', false],
  ] as const)
    for (const status of [null, "active"]) {
      const row = await alone(
        "AllergyOrIntolerance",
        ENDED(date, recorded) +
          (status === null ? "" : ` ; cascade:clinicalStatus "${status}"`),
      );
      assert.deepEqual(
        [row?.status, row?.abatement],
        [resolved ? "resolved" : status, date],
        `${date} ${recorded} ${status}`,
      );
    }
});

test("of an allergy one document states both as ongoing and as ended, the ongoing one gives the status", async () => {
  // Two records of one document tie on every time, so nothing but their names orders them.
  const allergy = (name: string, says: string, observed: string) =>
    `:${name} a cascade:AllergyOrIntolerance .
     :${name}Version prov:specializationOf :${name} ; cascade:patient :subject ; ${says} .
     :${name}Revision a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}Version ;
       prov:wasDerivedFrom :document ; cascade:observedAsOf "${observed}T00:00:00Z"^^xsd:dateTime .`;
  const active =
    'cascade:allergenName "Penicillin" ; cascade:clinicalStatus "active"';
  const undated = (name: string) =>
    UNKNOWN.replaceAll(":oneVersion", `:${name}Version`);
  const day = "2026-01-01";
  const read = async (a: string, b: string, times = [day, day]) => {
    const row = await joined(
      [allergy("a", a, times[0]!), allergy("b", b, times[1]!)].join("\n"),
      ["a", "b"],
    );
    return [row?.status, row?.abatement];
  };
  const ended = ENDED("2020", ' ; cascade:clinicalStatus "active"');
  assert.deepEqual(await read(ended, active), ["active", null]);
  assert.deepEqual(await read(active, ended), ["active", null]);
  assert.deepEqual(await read(undated("a"), active), ["active", null]);
  assert.deepEqual(await read(active, undated("b")), ["active", null]);
  // Said later, the end stands; and so does an end no tied record speaks against.
  assert.deepEqual(await read(active, ended, [day, "2026-01-02"]), [
    "resolved",
    "2020",
  ]);
  assert.deepEqual(await read(ended, ended), ["resolved", "2020"]);
  // What a source itself calls resolved is ordered as it was.
  const source = ENDED("2020", ' ; cascade:clinicalStatus "resolved"');
  assert.deepEqual(await read(source, active), ["resolved", "2020"]);
});

test("a condition dated only by an age, a period or words has no date", async () => {
  const row = await alone(
    "ProblemOrDiagnosis",
    `cascade:conditionName "Asthma" ; cascade:ageAtOnset :oneVersion\\#age-at-onset-a ;
       cascade:onsetPeriodStart "1999"^^xsd:gYear ; cascade:onsetText "childhood" .
     :oneVersion\\#age-at-onset-a cascade:writtenValue "12" ; cascade:ucumUnit "a" .
     :oneVersion cascade:patient :subject`,
  );
  assert.deepEqual([row?.date, row?.dateBasis], [null, null]);
});

test("a vaccination's row says subpotent when a member's version does, and nothing when none does", async () => {
  const named = 'cascade:vaccineName "Influenza"';
  assert.equal(
    (await alone("Vaccination", `${named} ; cascade:subpotent true`))
      ?.subpotent,
    true,
  );
  for (const says of [named, `${named} ; cascade:subpotent false`])
    assert.equal((await alone("Vaccination", says))?.subpotent, false, says);
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `:subject a cascade:Subject . :person a prov:Person .
     ${["a", "b"]
       .map(
         (name) => `:${name} a cascade:Vaccination .
     :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${named}${name === "b" ? " ; cascade:subpotent true" : ""} .
     :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
       cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .`,
       )
       .join("\n")}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :a , :b ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const [listed] = new EntryCalls(store.db).entries({
    kind: "immunization",
  }).items as unknown as { subpotent?: boolean; sources?: number }[];
  assert.equal(listed?.subpotent, true);
});

test("one more document that confirms a member's state never gives the entry's status to another member (C6)", async () => {
  const lastChanged = (day: string, made: string) =>
    `prov:wasDerivedFrom :${made} ; pav:lastUpdateOn "${day}T09:00:00Z"^^xsd:dateTime ;
     cascade:observedAsOf "${made.slice(1).replaceAll("_", "-")}T09:00:00Z"^^xsd:dateTime ;
     cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated`;
  const document = (made: string, more = "") =>
    `:${made} a prov:Entity ; dct:created "${made.slice(1).replaceAll("_", "-")}T09:00:00Z"^^xsd:dateTime ${more} .`;
  const records = [
    condition(
      "ended",
      `; cascade:clinicalStatus "resolved"`,
      lastChanged("2026-02-10", "d2026_02_11"),
    ),
    condition(
      "lasting",
      `; cascade:clinicalStatus "active"`,
      lastChanged("2026-01-10", "d2026_04_01"),
    ),
    document("d2026_02_11"),
    document("d2026_04_01"),
  ].join("\n");
  const confirmed = document(
    "d2026_03_10",
    "; cascade:repeatsState :endedAgain",
  );
  const states = await Promise.all(
    [
      "",
      `${confirmed} :import a cascade:Import ; prov:startedAtTime "2026-06-01T09:00:00Z"^^xsd:dateTime ; prov:used :d2026_03_10 .
       :endedAgain a cascade:RepeatedState ; cascade:version :endedVersion .`,
      // The document words the state otherwise: a version and a revision of its own, with no change time.
      `${document("d2026_03_10")}
       :otherwise prov:specializationOf :ended ; cascade:patient :subject ; cascade:conditionName "Asthma, mild" ; cascade:clinicalStatus "resolved" .
       :endedOtherwise a cascade:Revision ; cascade:revisionOf :ended ; cascade:version :otherwise ; prov:wasDerivedFrom :d2026_03_10 ;
         cascade:observedAsOf "2026-03-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
      `${document("d2026_03_10")}
       :endedOnceMore a cascade:Revision ; cascade:revisionOf :ended ; cascade:version :endedVersion ; prov:wasDerivedFrom :d2026_03_10 ;
         cascade:observedAsOf "2026-03-10T09:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
    ].map(
      async (more) =>
        (await joined(records, ["ended", "lasting"], more))?.status,
    ),
  );
  assert.deepEqual(states, Array(4).fill("resolved"));
});

test("a Before between members orders those an entry's status and date may come from, and not one placed before a member that states none (C6)", async () => {
  const seen = (day: string) =>
    `prov:wasDerivedFrom :document ; cascade:observedAsOf "${day}T09:00:00Z"^^xsd:dateTime ;
     cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated`;
  const before = `:before a cascade:Judgment ; cascade:verdict cascade:Before ; prov:hadMember :newerRevision , :olderRevision ;
    cascade:earlierMember :newerRevision ; prov:wasAttributedTo :person ; prov:generatedAtTime "2026-03-01T00:00:00Z"^^xsd:dateTime .`;
  const rowWhere = (olderSays: string) =>
    joined(
      [
        condition(
          "newer",
          `; cascade:clinicalStatus "resolved" ; cascade:onsetDate "2026-02-02"^^xsd:date`,
          seen("2026-02-10"),
        ),
        condition("older", olderSays, seen("2026-01-10")),
      ].join("\n"),
      ["newer", "older"],
      before,
    );
  const both = await rowWhere(
    `; cascade:clinicalStatus "active" ; cascade:onsetDate "2026-01-01"^^xsd:date`,
  );
  const silent = await rowWhere("");
  assert.deepEqual(
    [both, silent].map((row) => [row?.lead, row?.status, row?.date]),
    [
      ["urn:x:older", "active", "2026-01-01"],
      ["urn:x:older", "resolved", "2026-02-02"],
    ],
  );
});

/** What the store keeps of its entries: their rows, their members' places and their references. */
const kept = ({ db }: PodStore) =>
  [
    "SELECT * FROM entry ORDER BY iri",
    "SELECT * FROM entry_member ORDER BY record",
    "SELECT * FROM short_reference WHERE what = 'entry' ORDER BY id, kind",
  ].map((sql) => db.prepare(sql).all());

test("the rows of many entries worked out at once are those worked out one entry at a time: every fixture, and a kit's imports", async () => {
  const stores = new Map<string, PodStore>();
  for (const name of await fixtureNames(vocabulary.files))
    stores.set(name, await fixtureStore(name));
  const { index, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
  await imported("kestrel-harbor-health-summary-3.xml", "2025-06-03T09:20:04Z");
  stores.set("the kit", index.store);
  for (const [name, store] of stores) {
    const rows = new EntryRows(store.db);
    rows.workOutAll();
    const together = kept(store);
    store.db.exec(
      "DELETE FROM entry; DELETE FROM short_reference WHERE what = 'entry'; UPDATE entry_member SET place = 0, directions_differ = 0, passed_over = 0",
    );
    for (const { entry } of store.db
      .prepare("SELECT DISTINCT entry FROM entry_member")
      .all())
      rows.workOut([String(entry)]);
    assert.deepEqual(kept(store), together, name);
  }
});

test("rows worked out for many entries run fewer statements than there are entries, new or not, and write none that is as it was", async () => {
  const { db, runs } = counting(openDatabase(":memory:"));
  const store = PodStore.made(db, layoutSql());
  db.exec(derivedSql());
  const RECORDS = 200;
  await loadTurtle(
    store,
    "records.ttl",
    `:subject a cascade:Subject .
     ${Array.from({ length: RECORDS }, (_, n) => condition(`c${n}`, "", "prov:wasDerivedFrom :document")).join("\n")}`,
  );
  workOutAll(store);
  const rows = new EntryRows(db);
  const entries = db
    .prepare("SELECT entry FROM entry_member")
    .all()
    .map((row) => String(row["entry"]));
  assert.equal(entries.length, RECORDS);
  const changes = () =>
    Number(db.prepare("SELECT total_changes() AS n").get()?.["n"]);
  runs();
  rows.workOut(entries);
  const made = runs();
  assert.ok(made < RECORDS / 2, `${made} statements for new entries`);
  const before = changes();
  rows.workOut(entries);
  const again = runs();
  assert.ok(
    again < RECORDS / 2,
    `${again} statements for entries as they were`,
  );
  // Each entry is put in the pass's own table and taken out of it.
  assert.equal(changes() - before, 2 * RECORDS);
});
