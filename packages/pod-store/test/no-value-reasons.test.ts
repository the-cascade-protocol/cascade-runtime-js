import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { meanings } from "./meanings.js";

// A result with no number shows the laboratory's own reason (the vocabulary's cascade:absentReasonText and C6g): its words
// as written, or the code's own label, wherever the result is read, and never beside another record's number.

const DAR = "https://ns.cascadeprotocol.org/codes/data-absent-reason/";
const VALUE = "https://ns.cascadeprotocol.org/cascade#resultValueKind";
const SPOILED = "Sample spoiled, please repeat";

interface Why {
  readonly words?: string;
  readonly code?: string;
}

interface Result {
  readonly of: string;
  readonly day: number;
  readonly status?: string;
  readonly number?: string;
  readonly why?: Why;
  readonly parts?: readonly {
    readonly name: string;
    readonly code: string;
    readonly number?: string;
    readonly why?: Why;
  }[];
}

type File = readonly [path: string, turtle: string];

/** What a version or a component says of its value: a number, or why there is none. */
const says = (
  node: string,
  { number, why }: Pick<Result, "number" | "why">,
): string =>
  [
    ...(number === undefined
      ? []
      : [
          `${node} cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity ${node}Q . ${node}Q cascade:writtenValue "${number}" ; cascade:unitText "mm[Hg]" .`,
        ]),
    ...(why === undefined
      ? []
      : [
          `${node} cascade:valueAbsentForReason ${node}Absent . ${node}Absent cascade:absentValueProperty cascade:resultValueKind .`,
          ...(why.words === undefined
            ? []
            : [`${node}Absent cascade:absentReasonText "${why.words}" .`]),
          ...(why.code === undefined
            ? []
            : [`${node}Absent cascade:absentReasonCode <${DAR}${why.code}> .`]),
        ]),
  ].join("\n");

const file = (result: Result): File => {
  const [record, version] = [`:${result.of}`, `:${result.of}V`];
  return [
    `records/${result.of}.ttl`,
    `${PREFIXES}:subject a cascade:Subject . ${record} a cascade:LaboratoryTestResult .
     ${version} prov:specializationOf ${record} ; cascade:patient :subject ; cascade:testName "Test" ;
       cascade:workflowStatus "${result.status ?? "final"}" .
     ${says(version, result)}
     ${(result.parts ?? []).map((part, at) => `${version} cascade:component ${version}-${at} . ${version}-${at} cascade:testName "${part.name}" ; cascade:testCode <http://loinc.org/rdf/${part.code}> . ${says(`${version}-${at}`, part)}`).join("\n")}
     ${record}R a cascade:Revision ; cascade:revisionOf ${record} ; cascade:version ${version} ;
       cascade:observedAsOf "2026-03-0${result.day}T00:00:00Z"^^xsd:dateTime .`,
  ];
};

const same = (results: readonly Result[]): File => [
  "judgments/same.ttl",
  `${PREFIXES}:subject a cascade:Subject . :person a prov:Person .
   :same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember ${results.map(({ of }) => `:${of}`).join(" , ")} ;
     prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
];

async function taking(files: readonly File[]): Promise<PodIndex> {
  const index = new PodIndex(
    newPodStore(),
    { read: () => Promise.resolve(undefined) },
    ADDRESS,
    undefined,
    meanings,
  );
  for (const [path, turtle] of files)
    await index.take([{ path, triples: await parsed(turtle, path) }]);
  return index;
}

const MEMBERS = { include: [{ name: "members" }] } as const;

const notKnown = (shown: unknown): unknown =>
  (shown as { notKnown?: unknown }).notKnown;

const spoiled = { property: VALUE, reasons: [], words: [SPOILED] };
const notPerformed = {
  property: VALUE,
  reasons: [`${DAR}not-performed`],
  labels: ["Not Performed"],
};

describe("a result with no number", () => {
  for (const [name, why, said] of [
    ["in words alone", { words: SPOILED }, spoiled],
    ["by a code alone", { code: "not-performed" }, notPerformed],
    [
      "in words and by a code",
      { words: SPOILED, code: "not-performed" },
      { ...notPerformed, words: [SPOILED] },
    ],
  ] as const)
    it(`says why, ${name}, wherever it is read`, async () => {
      const { calls } = await taking([
        file({ of: "north", day: 1, why }),
        [
          "records/report.ttl",
          `${PREFIXES}:subject a cascade:Subject . :report a cascade:DiagnosticReport .
           :reportV prov:specializationOf :report ; cascade:patient :subject ; <http://purl.obolibrary.org/obo/RO_0002351> :north .
           :reportR a cascade:Revision ; cascade:revisionOf :report ; cascade:version :reportV ;
             cascade:observedAsOf "2026-03-06T00:00:00Z"^^xsd:dateTime .`,
        ],
      ]);
      const kind = "lab-result" as const;
      const [asked] = calls.entries({ kind, fields: ["value"] }).items;
      const [whole] = calls.entries({ kind }, "whole").items;
      const [report] = calls.entries({
        kind: "report",
        include: [{ name: "results", fields: ["value"] }],
      }).items;
      const entry = calls.entry(whole!.id, MEMBERS);
      for (const row of [
        asked,
        whole,
        entry,
        entry?.members[0],
        (report as unknown as { results: readonly unknown[] }).results[0],
      ])
        assert.deepEqual(notKnown(row), [said]);
    });

  it("says nothing when its source gave no reason", async () => {
    const { calls } = await taking([file({ of: "north", day: 1 })]);
    const [row] = calls.entries({ kind: "lab-result" }, "whole").items;
    assert.ok(row);
    for (const shown of [row, calls.entry(row.id, MEMBERS)?.members[0]])
      assert.equal("notKnown" in (shown as object), false);
  });

  it("names the part that has no number, beside the part that has one", async () => {
    const { calls } = await taking([
      file({
        of: "north",
        day: 1,
        parts: [
          { name: "Systolic", code: "8480-6", number: "120" },
          { name: "Diastolic", code: "8462-4", why: { words: "Cuff slipped" } },
        ],
      }),
    ]);
    const [row] = calls.entries({ kind: "lab-result" }, "whole").items;
    const reason = { property: VALUE, reasons: [], words: ["Cuff slipped"] };
    assert.deepEqual(notKnown(row), [
      {
        ...reason,
        component: {
          name: "Diastolic",
          codes: ["http://loinc.org/rdf/8462-4"],
        },
      },
    ]);
    const member = calls.entry(row!.id, MEMBERS)?.members[0] as unknown as {
      components: readonly unknown[];
    };
    assert.deepEqual(member.components.map(notKnown), [undefined, [reason]]);
    assert.equal(notKnown(member), undefined);
  });
});

describe("the row of results whose records a Same joins", () => {
  const older = { of: "older", day: 1, number: "7.1" };
  for (const [name, results, value, said] of [
    [
      "a newer one with a reason in words alone beside a 7.1",
      [older, { of: "newer", day: 2, why: { words: SPOILED } }],
      "7.1",
      undefined,
    ],
    [
      "a newer 7.1 beside an older one with a reason",
      [
        { ...older, day: 3 },
        { of: "other", day: 2, why: { words: SPOILED } },
      ],
      "7.1",
      undefined,
    ],
    [
      "a newer one whose test was not performed beside a 7.1",
      [older, { of: "newer", day: 2, why: { code: "not-performed" } }],
      undefined,
      [notPerformed],
    ],
    [
      "a newest one that waits, with words, and one not performed, beside a 7.1",
      [
        older,
        { of: "newer", day: 2, why: { code: "not-performed" } },
        {
          of: "waits",
          day: 3,
          status: "registered",
          why: { words: "Pending" },
        },
      ],
      undefined,
      [notPerformed],
    ],
    [
      "a newest one with words, and one corrected with no reason, beside a 7.1",
      [
        older,
        { of: "newer", day: 2, status: "corrected" },
        { of: "newest", day: 3, why: { words: SPOILED } },
      ],
      undefined,
      [spoiled],
    ],
    [
      "two with no number, each with its reason",
      [
        { of: "older", day: 1, why: { code: "not-performed" } },
        { of: "newer", day: 2, why: { words: SPOILED } },
      ],
      undefined,
      [spoiled],
    ],
    [
      "two with no number, of which the newer waits with no reason",
      [
        { of: "older", day: 1, why: { words: SPOILED } },
        { of: "newer", day: 2, status: "registered" },
      ],
      undefined,
      undefined,
    ],
  ] as const satisfies readonly (readonly [
    string,
    readonly Result[],
    string | undefined,
    unknown,
  ])[])
    it(`of ${name}, shows ${value ?? "no number"} and ${said === undefined ? "no reason" : "the reason of the record that has none"}, in either order`, async () => {
      const files = [...results.map(file), same(results)];
      for (const order of [files, [...files].reverse()]) {
        const index = await taking(order);
        const { items } = index.calls.entries({
          kind: "lab-result",
          fields: ["value"],
        });
        assert.equal(items.length, 1);
        const row = items[0] as unknown as Record<string, unknown>;
        assert.deepEqual(
          { value: row["value"], notKnown: row["notKnown"] },
          { value, notKnown: said },
        );
        assert.deepEqual(row["disagreements"], undefined);
      }
    });
});
