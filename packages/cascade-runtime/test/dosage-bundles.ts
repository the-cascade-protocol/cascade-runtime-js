import { pullFiles } from "cascade-runtime";

export const BASE = "https://fhir.example/r4";
export const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

/** A FHIR MedicationRequest of atorvastatin with the dosages given. */
const request = (id: string, dosages: object[]) => ({
  fullUrl: `${BASE}/MedicationRequest/${id}`,
  resource: {
    resourceType: "MedicationRequest",
    id,
    status: "active",
    intent: "order",
    medicationCodeableConcept: {
      coding: [
        {
          system: "http://www.nlm.nih.gov/research/umls/rxnorm",
          code: "617312",
          display: "atorvastatin calcium 10 MG Oral Tablet",
        },
      ],
    },
    subject: { reference: "Patient/pat-1" },
    authoredOn: "2026-03-02",
    dosageInstruction: dosages,
  },
});

/** The files an import of one prescription `rx-<n>` for each of `prescribed` takes, each with its dosages. */
export const prescriptions = (prescribed: readonly object[][]) =>
  pullFiles(
    {
      fhirBase: BASE,
      patient: "pat-1",
      source: "Dosage Hospital",
      retrievedAt: "2026-11-01T09:00:00Z",
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: prescribed.map((dosages, i) => request(`rx-${i + 1}`, dosages)),
      },
    },
    "pull",
  );

/** A dosage taken `frequency` times a day from `start`, and `dose` of a unit each time when given. */
export const dosage = (
  frequency: number,
  start: string,
  dose?: { value: number; unit: string },
) => ({
  text: `Take ${frequency} a day`,
  timing: {
    repeat: {
      boundsPeriod: { start },
      frequency,
      period: 1,
      periodUnit: "d",
    },
  },
  ...(dose === undefined ? {} : { doseAndRate: [{ doseQuantity: dose }] }),
});
