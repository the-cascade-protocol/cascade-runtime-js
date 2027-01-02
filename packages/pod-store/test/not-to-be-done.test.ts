import assert from "node:assert/strict";
import { test } from "node:test";
import { brought, orders } from "./joining.js";
import { done, file, given, plan } from "./joins-made-up.js";

// What a person sees of a vaccine or a procedure that one record plans and another asks not to be given or done
// (src/says-no-apart.ts, cascade-vocabulary's C6h). test/rules-sparql.test.ts compares the same with the vocabulary's queries.

const CODES = {
  immunization: `; cascade:vaccineCode <http://hl7.org/fhir/sid/cvx/150> ; cascade:vaccineName "Influenza"`,
  procedure: `; cascade:procedureCode <http://snomed.info/id/1001> ; cascade:procedureName "Colonoscopy"`,
} as const;
const CLASS = {
  immunization: "Vaccination",
  procedure: "MedicalProcedure",
} as const;
type Kind = keyof typeof CODES;
const notToBe = (kind: Kind) =>
  [CLASS[kind], `${CODES[kind]} ; cascade:doNotPerform true`] as const;
const planned = (kind: Kind, day: string) =>
  kind === "immunization"
    ? plan(day)
    : ([
        CLASS[kind],
        `${CODES[kind]} ; cascade:planned true ; cascade:plannedTime "${day}"^^xsd:date`,
      ] as const);

for (const [what, kind, says, no, rows, asked] of [
  [
    "a vaccine that is planned, beside one not to be given",
    "immunization",
    planned("immunization", "2026-10-01"),
    notToBe("immunization"),
    [
      ["no", null, []],
      ["yes", "2026-10-01", ["do-not-take"]],
    ],
    true,
  ],
  [
    "a procedure that is planned, joined with one not to be done",
    "procedure",
    planned("procedure", "2026-10-01"),
    notToBe("procedure"),
    [["no yes", null, ["do-not-take"]]],
    true,
  ],
  [
    "a procedure that is planned, joined with one not done",
    "procedure",
    planned("procedure", "2026-10-01"),
    done("2026-10-02", "not-done"),
    [["no yes", "2026-10-02", []]],
    false,
  ],
  [
    "a shot that was given, beside one not to be given",
    "immunization",
    given("2026-03-10"),
    notToBe("immunization"),
    [
      ["no", null, []],
      ["yes", "2026-03-10", []],
    ],
    false,
  ],
  [
    "two plans of one procedure",
    "procedure",
    planned("procedure", "2026-10-01"),
    planned("procedure", "2026-11-01"),
    [["no yes", "2026-11-01", []]],
    false,
  ],
] as const)
  test(`${what}: ${asked ? "the plan is marked, and asked about once" : "no mark and no question"}, in either order of import`, async () => {
    for (const order of orders([
      file("hospital", "2026-06-01", { yes: says }),
      file("doctor", "2026-09-01", { no }),
    ])) {
      const pod = await brought(order);
      const told = order.map(({ from }) => from).join(", ");
      const names = new Map(
        pod.index.store.db
          .prepare(
            "SELECT entry, group_concat(record, ' ' ORDER BY record) AS of FROM entry_member GROUP BY entry",
          )
          .all()
          .map((row) => [
            String(row["entry"]),
            String(row["of"]).replaceAll("urn:x:", ""),
          ]),
      );
      const { items } = pod.index.calls.entries({ kind, limit: 9 });
      assert.deepEqual(
        items
          .map(({ id, date, disagreements }) => [
            names.get(id),
            date ?? null,
            disagreements ?? [],
          ])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
        rows,
        told,
      );
      assert.deepEqual(
        pod.review(),
        asked ? ["do-not-take: no yes"] : [],
        told,
      );
      if (!asked || rows.length === 1) continue;
      await pod.judge("Different", "no", "yes");
      assert.deepEqual(pod.review(), [], told);
    }
  });
