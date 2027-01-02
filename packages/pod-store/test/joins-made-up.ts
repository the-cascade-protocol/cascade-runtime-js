import { type Pick, seeded } from "./befores.js";
import type { File } from "./joining.js";

// What the made-up files of test/joins-judged-again.test.ts say.

type State = readonly [string, string];
const vaccine = (code: string) =>
  `; cascade:vaccineCode <http://hl7.org/fhir/sid/cvx/${code}> ; cascade:vaccineName "Influenza"`;
export const plan = (day: string): State => [
  "Vaccination",
  `${vaccine("150")} ; cascade:planned true ; cascade:plannedTime "${day}"^^xsd:date`,
];
export const given = (
  day: string,
  status = "completed",
  code = "150",
): State => [
  "Vaccination",
  `${vaccine(code)} ; cascade:workflowStatus "${status}" ; cascade:vaccinationOccurrenceTime "${day}"^^xsd:date`,
];
export const done = (day: string, status = "completed"): State => [
  "MedicalProcedure",
  `; cascade:procedureName "Colonoscopy" ; cascade:procedureCode ${snomed(1)} ; cascade:workflowStatus "${status}" ; cascade:procedureDate "${day}"^^xsd:date`,
];
export const allergy = (verification: string, code = "7980"): State => [
  "AllergyOrIntolerance",
  `; cascade:allergenName "Penicillin G" ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/${code}>
   ; cascade:verificationStatus "${verification}"`,
];
export const file = (
  from: string,
  made: string,
  states: File["states"],
): File => ({
  from,
  made,
  states,
});

// Made-up people: a few records of a few kinds, what each came to say over a few files, each record's own file days in
// order. What is joined is what the last words of each join, so every order of import gives the same: M28 and C6h, of
// an allergy ruled out and of a shot or a procedure not done too.
const DAYS = ["2026-03-10", "2026-04-11"];
const snomed = (n: number) => `<http://snomed.info/id/${String(1000 + n)}>`;
const states: readonly ((pick: Pick) => readonly [string, string])[] = [
  (pick) => pick(plan(pick(...DAYS)), given(pick(...DAYS))),
  (pick) => given(pick(...DAYS), pick("completed", "completed", "not-done")),
  (pick) => [
    "AllergyOrIntolerance",
    `; cascade:allergenName "x" ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/${pick("723", "7980")}>
     ; cascade:clinicalStatus "${pick("active", "resolved")}" ; cascade:verificationStatus "${pick("confirmed", "confirmed", "refuted")}"`,
  ],
  (pick) => [
    "MedicalProcedure",
    `; cascade:procedureName "p" ; cascade:procedureCode ${snomed(pick(1, 2))} ; cascade:procedureDate "2026-03-10"^^xsd:date ${pick("", "", "; cascade:planned true", '; cascade:workflowStatus "not-done"')}`,
  ],
  (pick) => [
    "ProblemOrDiagnosis",
    `; cascade:conditionName "${pick("alpha", "beta")}" ; cascade:conditionCode ${snomed(pick(3, 3, 4))}
     ; dct:identifier "${pick("N1", "N1", "N2")}"^^<urn:oid:2.16.840.1.113883.19.5>
     ; cascade:clinicalStatus "${pick("active", "resolved")}" ; cascade:onsetDate "${pick("2015-03-01", "2026-03-01")}"^^xsd:date ${pick("", "", "", "; cascade:statedAbsent true")}`,
  ],
  (pick) => [
    "LaboratoryTestResult",
    `; cascade:testName "t" ; cascade:testCode <http://loinc.org/rdf/2345-7> ; cascade:resultClinicallyRelevantTime "2026-03-10T08:00:0${pick("0", "1")}Z"^^xsd:dateTime
     ; cascade:workflowStatus "${pick("final", "final", "entered-in-error")}"`,
  ],
];

export function made(seed: number): File[] {
  const next = seeded(seed);
  const pick: Pick = (...of) => of[Math.floor(next() * of.length)] as never;
  const files = ["hospital", "hospital", pick("hospital", "doctor")].map(
    (from, at): { -readonly [key in keyof File]: File[key] } => ({
      from,
      made: `2026-05-0${String(at + 1)}`,
      states: {},
    }),
  );
  for (const [kind, state] of states.entries())
    for (let n = 0; n < 4; n++)
      for (const file of files)
        if (next() < 0.5)
          file.states = {
            ...file.states,
            [`k${String(kind)}r${String(n)}`]: state(pick),
          };
  return files;
}
