import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { Disagreements } from "../src/disagreements.js";
import type { PodStore } from "../src/index.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { keepNegatives } from "../src/negatives.js";
import { loadTurtle, workOutAll } from "./derived.js";
import { meanings } from "./meanings.js";

const record = (name: string, cls: string, said: string, at = "2026-01-01") =>
  `:${name} a cascade:${cls} .
   :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; ${said} .
   :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
     prov:wasDerivedFrom :summary ; cascade:observedAsOf "${at}T00:00:00Z"^^xsd:dateTime .`;

const SULFA = "<https://ns.cascadeprotocol.org/codes/rxnorm/10180>";
const allergy = (name: string, said: string) =>
  record(name, "AllergyOrIntolerance", said);
const condition = (name: string, said: string) =>
  record(
    `c${name.replaceAll(" ", "")}`,
    "ProblemOrDiagnosis",
    `cascade:conditionName "${name}" ; ${said}`,
  );
const shot = (name: string, said: string) =>
  record(
    name.replaceAll(" ", ""),
    "Vaccination",
    `cascade:vaccineName "${name}" ; ${said}`,
  );
const medication = (name: string, said: string) =>
  record(
    name,
    "PrescribedOrReportedMedication",
    `cascade:drugName "${name}" ; cascade:prescribedOrReported "reportedUse" ; ${said}`,
  );

let store: PodStore;
let calls: EntryCalls;

before(async () => {
  store = newPodStore();
  // What says no is the vocabulary's scheme, kept in the store; no status code is written in the runtime.
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    "negatives.ttl",
    `:subject a cascade:Subject . :summary a prov:Entity . :person a prov:Person .
     ${allergy("peanut", `cascade:allergenName "Peanut" ; cascade:allergenCode ${SULFA} ; cascade:verificationStatus "confirmed" ; cascade:allergyCriticality "low"`)}
     ${allergy("peanutRefuted", `cascade:allergenName "Peanut, ruled out" ; cascade:allergenCode ${SULFA} ; cascade:verificationStatus "refuted" ; cascade:allergyCriticality "high"`)}
     ${allergy("latex", `cascade:allergenName "Latex" ; cascade:clinicalStatus "active"`)}
     ${allergy("noKnown", 'cascade:noneKnownCode <http://snomed.info/id/716186003> ; cascade:clinicalStatus "active"')}
     ${allergy("noKnownRefuted", 'cascade:noneKnownCode <http://snomed.info/id/716186003> ; cascade:verificationStatus "refuted"')}
     ${allergy("byName", 'cascade:allergenName "NKDA"')}
     ${condition("Asthma", 'cascade:clinicalStatus "active"')}
     ${condition("Gout", 'cascade:verificationStatus "refuted"')}
     ${record("noProblemActive", "ProblemOrDiagnosis", 'cascade:noneKnownCode <http://snomed.info/id/64572001> ; cascade:clinicalStatus "active"')}
     ${record("noProblemUnstated", "ProblemOrDiagnosis", "cascade:noneKnownCode <http://snomed.info/id/64572001>")}
     ${shot("Fluzone", 'cascade:workflowStatus "completed"')}
     ${shot("Fluzone not given", 'cascade:workflowStatus "not-done"')}
     ${shot("Shingrix", "cascade:planned true")}
     ${medication("Ibuprofen", 'cascade:workflowStatus "active"')}
     ${medication("Aspirin", 'cascade:workflowStatus "active" ; cascade:medicationRequestIntent "proposal"')}
     ${medication("Warfarin", 'cascade:workflowStatus "active" ; cascade:doNotPerform true')}
     :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :peanut , :peanutRefuted ;
       prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  calls = new EntryCalls(store.db, meanings);
});

const names = (asked: Parameters<EntryCalls["entries"]>[0]): string[] =>
  (
    calls.entries({ sort: "name", limit: 500, ...asked }).items as unknown as {
      name: string | null;
    }[]
  ).map(({ name }) => name ?? "(none)");

const counted = (kind: string, asked: object = {}): number =>
  calls.counts({ kind, ...asked }).reduce((all, one) => all + one.entries, 0);

describe("a record that says no is kept with its status and never counted as what the person has, takes or was given", () => {
  it("the scheme the store keeps is the vocabulary's: statuses, a boolean and a property of any value, some for some kinds alone", () => {
    const cancelled = [
      "DiagnosticReport",
      "GeneticVariantFinding",
      "HealthcareEncounter",
      "LaboratoryTestResult",
      "MedicationDispense",
      "Observation",
      "PrescribedOrReportedMedication",
      "VariantInterpretation",
    ];
    assert.deepEqual(
      store.db
        .prepare("SELECT property, value, kind FROM negative_statement")
        .all()
        .map((row) =>
          `${String(row["property"])} ${String(row["value"])} ${String(row["kind"])}`.trimEnd(),
        )
        .sort(),
      [
        "cascade:doNotPerform true",
        "cascade:familyHistoryStatus entered-in-error cascade:FamilyMemberHistory",
        "cascade:noneKnownCode",
        "cascade:noteOrDocumentContentStatus entered-in-error cascade:ClinicalNoteOrDocument",
        "cascade:planned true",
        "cascade:statedAbsent true",
        "cascade:verificationStatus entered-in-error",
        "cascade:verificationStatus refuted",
        ...cancelled.map(
          (kind) => `cascade:workflowStatus cancelled cascade:${kind}`,
        ),
        "cascade:workflowStatus declined cascade:MedicationDispense",
        "cascade:workflowStatus entered-in-error",
        "cascade:workflowStatus not-done",
        "cascade:workflowStatus not-taken",
      ].sort(),
    );
  });

  it("counts leaves out the refuted allergy, the none-known statements, the not-done and planned vaccinations, a do-not-perform medication and a proposal", () => {
    // Peanut (joined by a person's Same to the refuted one, which is not the entry's severity or status), Latex and the
    // allergy that says none known by its name alone, which a name never decides.
    assert.equal(counted("allergy"), 3);
    assert.equal(counted("immunization"), 1);
    assert.equal(counted("medication"), 1);
    assert.equal(counted("medication", { status: "active" }), 1);
  });

  it("a vaccination's row gives its status unasked, so one broken off never reads as one given", () => {
    const rows = calls.entries({ kind: "immunization", sort: "name" })
      .items as unknown as { name: string; status?: string }[];
    assert.deepEqual(
      rows.map(({ name, status }) => [name, status]),
      [
        ["Fluzone", "completed"],
        ["Fluzone not given", "not-done"],
        ["Shingrix", undefined],
      ],
    );
  });

  it("an entry joined by a person's Same takes no criticality or status from the member that says no", () => {
    const peanut = calls.entries({
      kind: "allergy",
      q: "peanut",
      limit: 5,
      fields: ["criticality", "status"],
    }).items as unknown as {
      criticality: string | null;
      status: string | null;
    }[];
    assert.equal(peanut.length, 1);
    assert.equal(peanut[0]?.criticality, "low");
    assert.notEqual(peanut[0]?.status, "refuted");
  });

  it("a negative stays reachable: by its own status, by noneKnown, and a list with no status lists every entry", () => {
    assert.deepEqual(names({ kind: "immunization", status: "not-done" }), [
      "Fluzone not given",
    ]);
    assert.deepEqual(
      names({ kind: "immunization", status: ["completed", "not-done"] }),
      ["Fluzone", "Fluzone not given"],
    );
    assert.deepEqual(names({ kind: "immunization", status: "completed" }), [
      "Fluzone",
    ]);
    assert.deepEqual(names({ kind: "immunization", status: "all" }), [
      "Fluzone",
      "Fluzone not given",
      "Shingrix",
    ]);
    assert.equal(counted("immunization", { status: "not-done" }), 1);
    assert.deepEqual(names({ kind: "allergy" }).sort(), [
      "(none)",
      "(none)",
      "Latex",
      "NKDA",
      "Peanut",
    ]);
  });

  it('a "do not take" is listed by that status and by no other, and a proposal is never active', () => {
    const listed = (status: string) => names({ kind: "medication", status });
    assert.deepEqual(listed("do-not-take"), ["Warfarin"]);
    assert.deepEqual(listed("active"), ["Ibuprofen"]);
    assert.deepEqual(listed("unknown"), ["Aspirin"]);
    assert.equal(counted("medication", { status: "unknown" }), 1);
    assert.equal(counted("medication", { status: "do-not-take" }), 1);
    assert.deepEqual(
      calls
        .entries({
          kind: "medication",
          sort: "name",
          limit: 5,
          fields: ["status", "negative"],
        })
        .items.map(({ name, status, negative }) => [name, status, negative]),
      [
        ["Aspirin", "unknown", true],
        ["Ibuprofen", "active", undefined],
        ["Warfarin", "do-not-take", true],
      ],
    );
  });

  // What a person's Same joins, each given as its document's, the second the newer, and then the other way round.
  const TAKEN = 'cascade:workflowStatus "active"';
  const PROPOSED = `cascade:medicationRequestIntent "proposal" ; ${TAKEN}`;
  const NOT = "cascade:doNotPerform true";
  const joined: readonly [
    what: string,
    one: string,
    other: string,
    status: string,
  ][] = [
    [
      "a do not take and a proposal",
      `${NOT} ; ${TAKEN}`,
      PROPOSED,
      "do-not-take",
    ],
    ["a do not take of no status and a proposal", NOT, PROPOSED, "do-not-take"],
    [
      "a proposed do not take and a proposal",
      `${NOT} ; ${PROPOSED}`,
      PROPOSED,
      "do-not-take",
    ],
    [
      "a do not take since stopped and a proposal",
      `${NOT} ; cascade:workflowStatus "stopped"`,
      PROPOSED,
      "unknown",
    ],
    [
      "a do not take on hold and a proposal",
      `${NOT} ; cascade:medicationRequestIntent "order" ; cascade:workflowStatus "on-hold"`,
      PROPOSED,
      "unknown",
    ],
    ...["on-hold", "draft", "completed", "stopped", "cancelled"].map(
      (ended): [string, string, string, string] => [
        `a do not take in force and another that is ${ended}`,
        `${NOT} ; ${TAKEN}`,
        `${NOT} ; cascade:medicationRequestIntent "order" ; cascade:workflowStatus "${ended}"`,
        "do-not-take",
      ],
    ),
    ["two proposals", PROPOSED, PROPOSED, "unknown"],
    [
      "a proposal of no status and another",
      'cascade:medicationRequestIntent "proposal"',
      PROPOSED,
      "unknown",
    ],
    ["a medicine being taken and a proposal", TAKEN, PROPOSED, "active"],
    // One that states no status reads unknown alone too: the proposal takes nothing from it.
    ["a medicine of no status and a proposal", "", PROPOSED, "unknown"],
  ];
  for (const [what, one, other, status] of joined)
    it(`${what}, joined, read ${status} in the list, the count, the entry and its history, whichever is the newer`, async () => {
      for (const [older, newer] of [
        [one, other],
        [other, one],
      ]) {
        const held = newPodStore();
        keepNegatives(held.db, meanings.negatives);
        const prescribed = (name: string, said: string, at: string) =>
          record(
            name,
            "PrescribedOrReportedMedication",
            `cascade:drugName "Aspirin" ; cascade:prescribedOrReported "prescribed" ; ${said}`,
            at,
          );
        await loadTurtle(
          held,
          "joined.ttl",
          `:subject a cascade:Subject . :summary a prov:Entity . :person a prov:Person .
           ${prescribed("older", older!, "2026-01-01")} ${prescribed("newer", newer!, "2026-01-02")}
           :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :older , :newer ;
             prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
        );
        workOutAll(held);
        new EntryRows(held.db).workOutAll();
        const reads = new EntryCalls(held.db, meanings);
        for (const asked of [status, "all"]) {
          const { items } = reads.entries({
            kind: "medication",
            status: asked,
            limit: 5,
            fields: ["id", "status"],
            include: ["history"],
          });
          assert.deepEqual(
            items.map((item) => [item.status, item.history?.status]),
            [[status, status]],
            asked,
          );
          assert.equal(reads.entry(items[0]!.id!)?.status, status);
        }
        for (const asked of ["active", "do-not-take", "unknown", "stopped"])
          assert.equal(
            reads
              .counts({ kind: "medication", status: asked })
              .reduce((all, each) => all + each.entries, 0),
            asked === status ? 1 : 0,
            asked,
          );
      }
    });

  it("noneKnown is true for a version that states the term, never for a name, and for none that is otherwise negative", () => {
    assert.deepEqual(names({ kind: "allergy", noneKnown: true }), ["(none)"]);
    assert.deepEqual(names({ kind: "allergy", noneKnown: false }), [
      "(none)",
      "Latex",
      "NKDA",
      "Peanut",
    ]);
    assert.equal(counted("allergy", { noneKnown: true }), 1);
    assert.deepEqual(
      calls
        .counts({ kind: "allergy", by: ["noneKnown"] })
        .map(({ noneKnown, entries }) => `${String(noneKnown)} ${entries}`)
        .sort(),
      ["false 3", "true 1"],
    );
  });

  it("counts under a status a negative statement gives agree with entries, split by noneKnown too", () => {
    assert.equal(names({ kind: "allergy", status: "refuted" }).length, 1);
    assert.equal(counted("allergy", { status: "refuted" }), 1);
    assert.equal(
      counted("allergy", { status: "refuted", by: ["noneKnown"] }),
      1,
    );
  });
});

describe("an allergy a person joined to a record that none is known", () => {
  const NONE =
    'cascade:noneKnownCode <http://snomed.info/id/716186003> ; cascade:clinicalStatus "active"';
  const REAL =
    'cascade:allergenName "Penicillin" ; cascade:clinicalStatus "active" ; cascade:allergyCriticality "high"';
  const joined = async (
    none: string,
    real: string,
    said = REAL,
    learned = true,
  ) => {
    const store = newPodStore();
    if (learned) keepNegatives(store.db, meanings.negatives);
    await loadTurtle(
      store,
      "none-known.ttl",
      `:subject a cascade:Subject . :summary a prov:Entity . :person a prov:Person .
       ${record("north", "AllergyOrIntolerance", said, real)}
       ${record("south", "AllergyOrIntolerance", NONE, none)}
       :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :north , :south ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    return { store, calls: new EntryCalls(store.db, meanings) };
  };
  const listed = (
    of: EntryCalls,
    asked: Parameters<EntryCalls["entries"]>[0],
  ) => of.entries({ kind: "allergy", limit: 9, ...asked }).items;

  for (const [which, none, real] of [
    ["the newer", "2026-03-01", "2026-01-01"],
    ["the older", "2026-01-01", "2026-03-01"],
  ] as const)
    it(`is the allergy, listed, counted and marked, when that record is ${which}`, async () => {
      const { store, calls } = await joined(none, real);
      const active = listed(calls, {
        status: "active",
        fields: ["criticality", "status"],
      });
      assert.deepEqual(
        active.map(
          ({ name, status, criticality, negative, disagreements }) => ({
            name,
            status,
            criticality,
            negative,
            disagreements,
          }),
        ),
        [
          {
            name: "Penicillin",
            status: "active",
            criticality: "high",
            negative: undefined,
            disagreements: ["says-no"],
          },
        ],
      );
      assert.equal(
        calls.counts({ kind: "allergy", status: "active" })[0]?.entries,
        1,
      );
      assert.equal(calls.counts({ kind: "allergy" })[0]?.entries, 1);
      assert.equal(listed(calls, { noneKnown: true }).length, 0);
      assert.equal(listed(calls, { noneKnown: false }).length, 1);
      assert.deepEqual(
        new Disagreements(store.db)
          .unseen()
          .map(({ word, records }) => [word, records]),
        [["says-no", ["urn:x:north", "urn:x:south"]]],
      );
    });

  it("still says that none is known when every record does", async () => {
    const { calls } = await joined("2026-03-01", "2026-01-01", NONE);
    assert.equal(listed(calls, { noneKnown: true }).length, 1);
    assert.equal(calls.counts({ kind: "allergy" })[0]?.entries ?? 0, 0);
    assert.equal(listed(calls, {})[0]?.disagreements, undefined);
  });

  it("marks no such record against itself before the store learns the terms", async () => {
    const { store, calls } = await joined(
      "2026-03-01",
      "2026-01-01",
      NONE,
      false,
    );
    assert.equal(listed(calls, {})[0]?.disagreements, undefined);
    assert.deepEqual(new Disagreements(store.db).unseen(), []);
  });
});

describe("a split keeps a negative only in the bucket whose own value names it", () => {
  it("by conditionStatus agrees with entries under each group: a none-known condition is in none, a refuted one is in says-no", () => {
    const split = calls
      .counts({ kind: "condition", entered: false, by: ["conditionStatus"] })
      .map(({ conditionStatus, entries }) => `${conditionStatus} ${entries}`)
      .sort();
    assert.deepEqual(split, ["current 1", "says-no 1"]);
    assert.deepEqual(names({ kind: "condition", conditionStatus: "current" }), [
      "Asthma",
    ]);
    assert.deepEqual(names({ kind: "condition", conditionStatus: "says-no" }), [
      "Gout",
    ]);
    assert.deepEqual(
      names({ kind: "condition", conditionStatus: "unstated" }),
      [],
    );
  });

  it("by noneKnown with no status filter counts no refuted allergy under false", () => {
    assert.deepEqual(
      calls
        .counts({ kind: "allergy", by: ["noneKnown"] })
        .map(({ noneKnown, entries }) => `${String(noneKnown)} ${entries}`)
        .sort(),
      ["false 3", "true 1"],
    );
  });

  it("each entry says whether it is negative, additively", () => {
    const rows = calls.entries({ kind: "allergy", sort: "name", limit: 50 })
      .items as unknown as { name: string | null; negative?: true }[];
    assert.ok(rows.length > 0);
    for (const row of rows)
      assert.equal(
        row.negative,
        row.name === null ? true : undefined,
        String(row.name),
      );
    const peanut = rows.find((row) => row.name === "Peanut");
    assert.ok(peanut !== undefined && !("negative" in peanut));
  });
});

describe("each status a negative statement gives filters the entries that show it", () => {
  let said: EntryCalls;
  const listed = (asked: Parameters<EntryCalls["entries"]>[0]): string[] =>
    (
      said.entries({ sort: "name", limit: 50, ...asked }).items as unknown as {
        name: string;
      }[]
    ).map(({ name }) => name);
  const dispense = (name: string, status: string) =>
    record(
      `d${name}`,
      "MedicationDispense",
      `cascade:drugName "${name}" ; cascade:workflowStatus "${status}"`,
    );

  before(async () => {
    const own = newPodStore();
    keepNegatives(own.db, meanings.negatives);
    await loadTurtle(
      own,
      "statuses.ttl",
      `:subject a cascade:Subject . :summary a prov:Entity .
       ${condition("Asthma", 'cascade:clinicalStatus "active"')}
       ${condition("Lupus", 'cascade:statedAbsent true ; cascade:clinicalStatus "active"')}
       ${dispense("Cancelled", "cancelled")}
       ${dispense("Declined", "declined")}
       ${dispense("Stopped", "stopped")}
       ${record("report", "DiagnosticReport", 'cascade:reportName "Cancelled report" ; cascade:workflowStatus "cancelled"')}
       ${shot("Cancelled shot", 'cascade:workflowStatus "cancelled"')}`,
    );
    workOutAll(own);
    new EntryRows(own.db).workOutAll();
    said = new EntryCalls(own.db, meanings);
  });

  it('conditionStatus "says-no" lists a condition stated absent', () => {
    assert.deepEqual(
      listed({ kind: "condition", conditionStatus: "says-no" }),
      ["Lupus"],
    );
    assert.deepEqual(
      listed({ kind: "condition", conditionStatus: "current" }),
      ["Asthma"],
    );
  });

  it('status "stated-absent" lists it', () => {
    assert.deepEqual(listed({ kind: "condition", status: "stated-absent" }), [
      "Lupus",
    ]);
  });

  it("counts by conditionStatus counts it under says-no", () => {
    assert.deepEqual(
      said
        .counts({ kind: "condition", by: ["conditionStatus"] })
        .map(({ conditionStatus, entries }) => `${conditionStatus} ${entries}`)
        .sort(),
      ["current 1", "says-no 1"],
    );
  });

  it('status "not-completed" lists cancelled and declined dispenses with the stopped one, and no status lists them as negative', () => {
    assert.deepEqual(listed({ kind: "dispense", status: "not-completed" }), [
      "Cancelled",
      "Declined",
      "Stopped",
    ]);
    assert.deepEqual(
      said.counts({ kind: "dispense" }).map(({ entries }) => entries),
      [1],
    );
  });

  it("cancelled is negative on a report and no vaccination, whose cancelled statement the scheme does not name", () => {
    assert.deepEqual(
      said.counts({ kind: "report" }).map(({ entries }) => entries),
      [0],
    );
    assert.deepEqual(
      said.counts({ kind: "immunization" }).map(({ entries }) => entries),
      [1],
    );
  });
});

/** The kinds of record an entry is made of, which a statement that names no class applies to. */
const KINDS_OF_ENTRY = [
  "AllergyOrIntolerance",
  "ProblemOrDiagnosis",
  "Vaccination",
  "MedicalProcedure",
  "LaboratoryTestResult",
  "Observation",
  "PrescribedOrReportedMedication",
  "GeneticVariantFinding",
  "VariantInterpretation",
  "DiagnosticReport",
  "ClinicalNoteOrDocument",
  "MedicationDispense",
  "Specimen",
  "HealthcareEncounter",
  "FamilyMemberHistory",
];

describe("the model's whole rows and one entry alone say negative: true of every statement that says no, whatever the kind", () => {
  const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
  const local = (iri: string) => iri.replace(CASCADE, "");
  const statements = [
    ...meanings.negatives.flatMap(({ property, value, classes }) =>
      (classes?.map(local) ?? KINDS_OF_ENTRY).map((cls) => ({
        cls,
        says: `<${property}> ${
          value === undefined
            ? "<http://snomed.info/id/716186003>"
            : value === "true"
              ? "true"
              : `"${value}"`
        }`,
      })),
    ),
    {
      cls: "PrescribedOrReportedMedication",
      says: 'cascade:medicationRequestIntent "proposal"',
    },
  ];
  let all: EntryCalls;
  before(async () => {
    const said = newPodStore();
    keepNegatives(said.db, meanings.negatives);
    await loadTurtle(
      said,
      "every-negative.ttl",
      `:subject a cascade:Subject . :summary a prov:Entity .
       ${statements.map(({ cls, says }, at) => record(`no${at}`, cls, says)).join("\n")}
       ${KINDS_OF_ENTRY.map((cls) => record(`yes${cls}`, cls, 'cascade:addedNoteText "kept"')).join("\n")}`,
    );
    workOutAll(said);
    const rows = new EntryRows(said.db);
    rows.workOutAll();
    all = new EntryCalls(said.db);
  });

  it("each in entries' whole rows and in entry(id), and a positive one of each kind has no such field", () => {
    const listed = new Map(
      all
        .entries({ limit: 500 }, "whole")
        .items.map((row) => [row.id, row] as const),
    );
    const of = (name: string) => {
      const found = [...listed.keys()].find((id) =>
        all.entry(id)?.members.some((it) => it.record === `urn:x:${name}`),
      );
      return found === undefined
        ? undefined
        : [listed.get(found), all.entry(found)];
    };
    assert.ok(statements.length > 40);
    statements.forEach(({ cls, says }, at) => {
      const shown = of(`no${at}`);
      // A record entered in error may be in no entry, so nothing lists it.
      assert.ok(shown !== undefined || says.includes("in-error"), says);
      for (const each of shown ?? [])
        assert.equal(each?.negative, true, `${cls} ${says}`);
    });
    for (const cls of KINDS_OF_ENTRY)
      for (const shown of of(`yes${cls}`)!)
        assert.ok(shown !== undefined && !("negative" in shown), cls);
  });
});
