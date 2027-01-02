import assert from "node:assert/strict";
import { test } from "node:test";
import { brought, orders } from "./joining.js";
import { allergy, done, file, given, plan } from "./joins-made-up.js";

// What a person sees of an allergy, a shot or a procedure beside a record of another entry that says no to it
// (src/says-no-apart.ts). test/rules-sparql.test.ts compares every pair of days with the vocabulary's own query.

const since = (
  [kind, says]: readonly [string, string],
  found: string,
): [string, string] => [
  kind,
  `${says} ; cascade:onsetDate "${found}"^^xsd:date`,
];

for (const [what, kind, yes, no, asked] of [
  [
    "an allergy another hospital rules out",
    "allergy",
    allergy("confirmed"),
    allergy("refuted"),
    true,
  ],
  [
    "a shot another clinic says was not given that day",
    "immunization",
    given("2026-03-10"),
    given("2026-03-10", "not-done"),
    true,
  ],
  [
    "a procedure another clinic says was not done that day",
    "procedure",
    done("2026-03-10"),
    done("2026-03-10", "not-done"),
    true,
  ],
  [
    "a shot not given in March and given in April",
    "immunization",
    given("2026-04-10"),
    given("2026-03-10", "not-done"),
    false,
  ],
  [
    "a shot refused last year and given this year",
    "immunization",
    given("2026-03-10"),
    given("2025-03-10", "not-done"),
    false,
  ],
  [
    "a procedure called off and done a week later",
    "procedure",
    done("2026-03-17"),
    done("2026-03-10", "not-done"),
    false,
  ],
  [
    "a plan replaced by a new plan",
    "immunization",
    plan("2026-10-01"),
    plan("2026-09-01"),
    false,
  ],
  [
    "an allergy ruled out and newly found since",
    "allergy",
    since(allergy("confirmed"), "2026-05-20"),
    allergy("refuted"),
    false,
  ],
] as const)
  test(`${what} ${asked ? "is marked, and asked about once" : "is two entries, with no mark"}, in either order of import`, async () => {
    for (const order of orders([
      file("hospital", "2026-06-01", { yes }),
      file("doctor", "2026-03-20", { no }),
    ])) {
      const pod = await brought(order);
      const told = order.map(({ from }) => from).join(", ");
      const { items } = pod.index.calls.entries({ kind, limit: 9 });
      assert.deepEqual(pod.entries(), ["no", "yes"], told);
      assert.deepEqual(
        items.flatMap(({ disagreements }) => disagreements ?? []),
        asked ? ["says-no"] : [],
        told,
      );
      assert.deepEqual(pod.review(), asked ? ["says-no: no yes"] : [], told);
      if (!asked) continue;
      await pod.judge("Different", "no", "yes");
      assert.deepEqual(pod.review(), [], told);
    }
  });

test("an allergy found since it was ruled out stays unmarked when the file that rules it out is downloaded again, and is asked about once that says so anew", async () => {
  const no = allergy("refuted");
  const pod = await brought([
    file("hospital", "2026-06-01", {
      yes: since(allergy("confirmed"), "2026-05-20"),
    }),
    file("doctor", "2026-03-20", { no }),
  ]);
  for (const made of ["2026-06-20", "2026-07-20", "2026-08-20"]) {
    await pod.bring(file("doctor", made, { no }));
    assert.deepEqual(pod.review(), [], made);
  }
  await pod.bring(file("doctor", "2026-09-20", { no: allergy("confirmed") }));
  await pod.bring(file("doctor", "2026-10-20", { no }));
  assert.deepEqual(pod.review(), ["says-no: no yes"]);
});
