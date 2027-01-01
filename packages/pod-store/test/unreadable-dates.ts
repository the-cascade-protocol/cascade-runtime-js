import assert from "node:assert/strict";
import { parentPort } from "node:worker_threads";
import { Kept, PEOPLE } from "./befores.js";

// Run as a worker by unreadable-dates.test.ts, which stops it when a case does not end. Two records of one thing, of every
// kind that has a date of its own, with one date after another that is no date: each case is named before it runs.

const MEDICINE = `cascade:drugName "x" ; cascade:prescribedOrReported`;

/** The dates of its own a record of a kind can carry, with what else its version says. */
const OWN: readonly (readonly [
  kind: string,
  says: string,
  ...dates: string[],
])[] = [
  [
    "PrescribedOrReportedMedication",
    `${MEDICINE} "prescribed" ; cascade:workflowStatus "active"`,
    "cascade:prescriptionWrittenDate",
    "cascade:medicationUseStartDate",
    "cascade:medicationUseEndDate",
  ],
  [
    "PrescribedOrReportedMedication",
    `${MEDICINE} "reported" ; cascade:workflowStatus "unknown"`,
    "cascade:medicationUseStartDate",
    "cascade:medicationUseEndDate",
    "cascade:medicationUseTime",
  ],
  [
    "ProblemOrDiagnosis",
    `cascade:conditionName "x" ; cascade:clinicalStatus "active"`,
    "cascade:onsetDate",
  ],
  ["Vaccination", "", "cascade:vaccinationOccurrenceTime"],
  ["MedicalProcedure", "", "cascade:procedureDate"],
  ["LaboratoryTestResult", "", "cascade:resultClinicallyRelevantTime"],
  ["VariantInterpretation", "", "dct:issued"],
  ["DiagnosticReport", "", "cascade:reportEffectiveTime"],
  [
    "ClinicalNoteOrDocument",
    "",
    "cascade:noteOrDocumentDate",
    "cascade:noteOrDocumentIndexedDate",
  ],
  ["MedicationDispense", "", "cascade:dispenseHandedOverTime"],
  ["HealthcareEncounter", "", "cascade:encounterPeriodStart"],
];

/** The dates that say when a state was given, whatever the record. */
const GIVEN = [
  "dct:created",
  "pav:lastUpdateOn",
  "cascade:observedAsOf",
  "prov:startedAtTime",
  "prov:generatedAtTime",
];

/** The file of a record, each of its dates in `no` being no date. */
function fileOf(
  record: string,
  [kind, says, ...dates]: (typeof OWN)[number],
  no: string | undefined,
  written: string,
): string {
  const at = (date: string) =>
    `${date} "${date === no ? written : "2026-06-01T09:00:00Z"}"^^xsd:dateTime`;
  const own = dates.map(
    (date) => `; ${date} "${date === no ? written : "2026-06-01"}"^^xsd:date `,
  );
  return `:${record} a cascade:${kind} .
    :${record}-version prov:specializationOf :${record} ; cascade:patient :subject
      ${says === "" ? "" : `; ${says}`} ${own.join("")} .
    :${record}-document a prov:Entity ; ${at("dct:created")} .
    :${record}-import a cascade:Import ; prov:used :${record}-document ; ${at("prov:startedAtTime")} .
    :${record}-revision a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}-version ;
      prov:wasDerivedFrom :${record}-document ; prov:wasGeneratedBy :${record}-import ;
      ${GIVEN.slice(1)
        .filter((date) => date !== "prov:startedAtTime")
        .map(at)
        .join(" ; ")} ;
      cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`;
}

/** Every date of its own of each kind, and those of every record for the kinds the ladder orders in its two ways. */
const CASES = OWN.flatMap((of, nth) => [
  ...of.slice(2).map((no) => ({ of, no, own: true })),
  ...([0, 2].includes(nth) ? GIVEN : []).map((no) => ({ of, no, own: false })),
]);

for (const { of, no, own } of CASES)
  for (const written of no === "cascade:prescriptionWrittenDate"
    ? ["unknown", "2026-XX-01"]
    : ["unknown"])
    for (const bad of [["a"], ["a", "b"]])
      for (const turned of [false, true]) {
        const name = `${of[0]}, ${no} "${written}" of ${bad.join(" and ")}${turned ? ", the files in the other order" : ""}`;
        parentPort?.postMessage(name);
        const kept = new Kept();
        await kept.file(PEOPLE[1]);
        const writes = [
          ...["a", "b"].map(
            (record) => () =>
              kept.file(
                fileOf(
                  record,
                  of,
                  bad.includes(record) ? no : undefined,
                  written,
                ),
              ),
          ),
          () => kept.same("same", "a", "b"),
        ];
        for (const write of turned ? writes.reverse() : writes) await write();
        assert.deepEqual(kept.orderOf("a").sort(), ["a", "b"], name);
        // What the queries make of a time of observation that is no time is the engine's order of terms.
        if (own) await kept.asSaid(name);
      }
parentPort?.postMessage("");
