import assert from "node:assert/strict";
import { test } from "node:test";
import { brought, type File, orders } from "./joining.js";

// A join the matcher made holds only while what its records say now would still make it, and a record that changes is
// compared again (the vocabulary's runtime/matcher.feature, M28).

const flu = `; cascade:vaccineCode <http://hl7.org/fhir/sid/cvx/150> ; cascade:vaccineName "Influenza"`;
const plan = (day: string) =>
  [
    "Vaccination",
    `${flu} ; cascade:planned true ; cascade:plannedTime "${day}"^^xsd:date`,
  ] as const;
const given = (day: string, status = "completed") =>
  [
    "Vaccination",
    `${flu} ; cascade:workflowStatus "${status}" ; cascade:vaccinationOccurrenceTime "${day}"^^xsd:date`,
  ] as const;
const file = (from: string, made: string, states: File["states"]): File => ({
  from,
  made,
  states,
});

// The hospital's record `a` is a plan in one file and the shot it gave in another; the doctor's is `b`.
const DOSE = file("hospital", "2026-03-11", { a: given("2026-03-10") });
for (const [what, planned, doctors, expected] of [
  [
    "another clinic's plan for the same later day",
    "2026-10-01",
    { b: plan("2026-10-01") },
    ["a", "b"],
  ],
  [
    "another clinic's record of the same shot",
    "2026-03-10",
    { b: given("2026-03-10") },
    ["a b"],
  ],
  [
    "another clinic's word that it was not given",
    "2026-03-10",
    { b: given("2026-03-10", "not-done") },
    ["a", "b"],
  ],
] as const)
  test(`a shot its hospital planned and gave, beside ${what}: every order of import gives the same entries and asks nothing`, async () => {
    const files = [
      file("hospital", "2026-03-01", { a: plan(planned) }),
      DOSE,
      file("doctor", "2026-06-01", doctors),
    ];
    for (const order of orders(files)) {
      const pod = await brought(order);
      const told = order.map(({ made }) => made).join(", ");
      assert.deepEqual(pod.entries(), expected, told);
      assert.deepEqual(pod.review(), [], told);
    }
  });
