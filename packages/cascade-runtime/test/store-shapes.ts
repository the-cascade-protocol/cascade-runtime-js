import { pullFiles } from "cascade-runtime";
import { loadDataset, pullOf } from "./perf-data.js";

/**
 * The shapes of pod the store's work is counted and timed on, all made up. A query can be right on one record and slow on
 * another: what a pod holds many of, and how many of them share a code, is what a plan turns on (#1578).
 */
export const SHAPES = {
  prescriptions:
    "a third prescriptions of 80 medicines, the rest results of 300 tests",
  results: "results of five tests",
  "one code": "conditions, one in ten of one code and the rest each of its own",
  "small first": "the mixed record, twenty of it imported before the rest",
  mixed: "one Synthea patient's record, as it comes",
} as const;
export type Shape = keyof typeof SHAPES;

/** How many records the small first import holds. */
export const FIRST = 20;

type Pull = ReadonlyMap<string, Uint8Array>;

const FHIR_BASE = "https://fhir.example.invalid/R4";
const PATIENT = "p1";
const subject = { reference: `Patient/${PATIENT}` };

const coded = (system: string, code: string, text: string) => ({
  coding: [{ system, code }],
  text,
});

const prescription = (id: string, at: string, medicine: number) => ({
  resourceType: "MedicationRequest",
  id,
  status: "active",
  intent: "order",
  medicationCodeableConcept: coded(
    "http://www.nlm.nih.gov/research/umls/rxnorm",
    String(100_000 + medicine),
    `Made-up medicine ${medicine}`,
  ),
  subject,
  authoredOn: at,
});

const result = (id: string, at: string, test: number, value: number) => ({
  resourceType: "Observation",
  id,
  status: "final",
  category: [
    {
      coding: [
        {
          system: "http://terminology.hl7.org/CodeSystem/observation-category",
          code: "laboratory",
        },
      ],
    },
  ],
  code: coded("http://loinc.org", `${20_000 + test}-0`, `Made-up test ${test}`),
  subject,
  effectiveDateTime: at,
  valueQuantity: {
    value,
    unit: "1",
    system: "http://unitsofmeasure.org",
    code: "1",
  },
});

const condition = (id: string, at: string, code: number) => ({
  resourceType: "Condition",
  id,
  clinicalStatus: {
    coding: [
      {
        system: "http://terminology.hl7.org/CodeSystem/condition-clinical",
        code: "active",
      },
    ],
  },
  code: coded(
    "http://snomed.info/sct",
    String(900_000_000 + code),
    `Made-up condition ${code}`,
  ),
  subject,
  onsetDateTime: at,
});

/** The `n`-th record of each made-up shape: two and a half hours after the one before. */
const RECORDS: Partial<
  Record<Shape, (n: number, id: string, at: string) => object>
> = {
  prescriptions: (n, id, at) =>
    n % 3 === 0
      ? prescription(id, at, n % 80)
      : result(id, at, n % 300, 60 + (n % 90)),
  results: (n, id, at) => result(id, at, n % 5, 60 + (n % 90)),
  "one code": (n, id, at) => condition(id, at, n % 10 === 0 ? 0 : n),
};

interface Entry {
  readonly resource: { readonly resourceType: string };
}

/** The entries with the first result among them, or where there is none the first condition, changed: the rest as they were. */
function oneChanged<E extends Entry>(entries: readonly E[]): E[] {
  const first = (type: string) =>
    entries.find(({ resource }) => resource.resourceType === type);
  const result = first("Observation");
  const changed = result ?? first("Condition");
  if (changed === undefined) throw new Error("no record to change");
  const now =
    result === undefined
      ? { clinicalStatus: { text: "resolved" } }
      : { status: "amended" };
  return entries.map((each) =>
    each === changed
      ? { ...each, resource: { ...each.resource, ...now } }
      : each,
  );
}

/**
 * The pull of a shape's first `count` records, or all it has when it has fewer, with the person they are of; with
 * `changed`, the same pulled later, one record of it changed and the rest as they were (#1565).
 */
export async function pullOfShape(
  shape: Shape,
  count: number,
  changed = false,
): Promise<Pull> {
  const retrievedAt = `2026-11-01T09:${changed ? "20" : "00"}:00Z`;
  const make = RECORDS[shape];
  if (make === undefined) {
    const data = await loadDataset("synthea-lifetime");
    const bundle = data.bundle as { entry: Entry[] };
    const isPatient = (each: Entry) => each.resource.resourceType === "Patient";
    const entry = [
      ...bundle.entry.filter(isPatient),
      ...bundle.entry.filter((each) => !isPatient(each)).slice(0, count),
    ];
    return pullOf(
      data,
      { ...bundle, entry: changed ? oneChanged(entry) : entry },
      retrievedAt,
    );
  }
  const resources = [
    {
      resourceType: "Patient",
      id: PATIENT,
      name: [{ family: "Example", given: ["Synthetic"] }],
      birthDate: "2014-01-01",
    },
    ...Array.from({ length: count }, (_, n) =>
      make(
        n,
        `r${n}`,
        new Date(Date.UTC(2015, 0, 1) + n * 150 * 60_000).toISOString(),
      ),
    ),
  ] as { resourceType: string; id: string }[];
  const entry = resources.map((resource) => ({
    fullUrl: `${FHIR_BASE}/${resource.resourceType}/${resource.id}`,
    resource,
  }));
  return pullFiles(
    {
      fhirBase: FHIR_BASE,
      patient: PATIENT,
      source: "Example Hospital",
      retrievedAt,
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: changed ? oneChanged(entry) : entry,
      },
    },
    "pull",
  );
}
