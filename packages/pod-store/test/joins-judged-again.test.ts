import assert from "node:assert/strict";
import { test } from "node:test";
import { type Pick, seeded } from "./befores.js";
import { brought, type File, orders } from "./joining.js";

// A join the matcher made holds only while what its records say now would still make it, and a record that changes is
// compared again (the vocabulary's runtime/matcher.feature, M28).

type State = readonly [string, string];
const flu = `; cascade:vaccineCode <http://hl7.org/fhir/sid/cvx/150> ; cascade:vaccineName "Influenza"`;
const plan = (day: string): State => [
  "Vaccination",
  `${flu} ; cascade:planned true ; cascade:plannedTime "${day}"^^xsd:date`,
];
const given = (day: string, status = "completed"): State => [
  "Vaccination",
  `${flu} ; cascade:workflowStatus "${status}" ; cascade:vaccinationOccurrenceTime "${day}"^^xsd:date`,
];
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

// Made-up people: a few records of a few kinds, what each came to say over a few files, each record's own file days in
// order. What is joined is what the last words of each join, so every order of import gives the same.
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
    `; cascade:procedureName "p" ; cascade:procedureCode ${snomed(pick(1, 2))} ; cascade:procedureDate "2026-03-10"^^xsd:date ${pick("", "", "; cascade:planned true")}`,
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

function made(seed: number): File[] {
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

const seeds = Number(process.env["JOIN_SEEDS"] ?? 4);

test("files made up at random: every order of import gives the same entries, and a person is asked of no join the app made", async () => {
  const differs: string[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const files = made(seed);
    let first: { entries: string[]; told: string } | undefined;
    for (const order of orders(files)) {
      const pod = await brought(order);
      const told = `seed ${String(seed)}: ${order.map(({ made }) => made).join(", ")}`;
      const entries = pod.entries();
      first ??= { entries, told };
      if (entries.join("\n") !== first.entries.join("\n"))
        differs.push(
          `${told}: ${entries.filter((each) => !first?.entries.includes(each)).join(" | ")} beside ${first.entries.filter((each) => !entries.includes(each)).join(" | ")}`,
        );
      assert.deepEqual(
        pod.review().filter((each) => each.startsWith("changed-since-judged")),
        [],
        told,
      );
    }
  }
  assert.deepEqual(differs, []);
});

test("two records that swap back and forth over ten imports end where they began, and the matcher writes nothing after the first round", async () => {
  const shot = given("2026-03-10");
  const pod = await brought([
    file("doctor", "2026-05-01", { b: shot }),
    file("hospital", "2026-05-02", { a: shot }),
  ]);
  const seen: string[] = [];
  for (let at = 0; at < 10; at++) {
    await pod.bring(
      file("hospital", `2026-06-${String(at + 10)}`, {
        a: at % 2 === 0 ? given("2026-03-10", "not-done") : shot,
      }),
    );
    seen.push(pod.entries().join(" | "));
    assert.deepEqual(pod.review(), []);
  }
  assert.deepEqual(
    seen,
    Array.from({ length: 10 }, (_, at) => (at % 2 === 0 ? "a | b" : "a b")),
  );
  assert.deepEqual(pod.wrote.slice(3), Array(9).fill(0));
});

test("what a person joined or kept apart stays, whatever its records come to say", async () => {
  const shot = given("2026-03-10");
  const not = given("2026-03-10", "not-done");
  for (const [verdict, states] of [
    ["Same", [not, shot, not]],
    ["Different", [shot, not, shot]],
  ] as const) {
    const pod = await brought([
      file("doctor", "2026-05-01", { b: shot }),
      file("hospital", "2026-05-02", { a: states[0] }),
    ]);
    await pod.judge(verdict, "a", "b");
    for (const [at, state] of states.entries()) {
      await pod.bring(
        file("hospital", `2026-06-0${String(at + 1)}`, { a: state }),
      );
      assert.deepEqual(
        pod.entries(),
        verdict === "Same" ? ["a b"] : ["a", "b"],
      );
    }
  }
});

test("two records joined through a third stay one entry when the third leaves", async () => {
  const shot = given("2026-03-10");
  const pod = await brought([
    file("doctor", "2026-05-01", { a: shot }),
    file("clinic", "2026-05-02", { b: shot }),
    file("hospital", "2026-05-03", { c: shot }),
    file("doctor", "2026-05-04", { a: given("2026-03-10", "not-done") }),
  ]);
  assert.deepEqual(pod.entries(), ["a", "b c"]);
});
