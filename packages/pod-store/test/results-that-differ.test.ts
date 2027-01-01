import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newPodStore, PodIndex } from "../src/node.js";
import {
  type Case,
  CASES,
  CRITICAL_CODES,
  filesOf,
  FLAG,
  randomCases,
} from "./differing-results.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";
import { meanings } from "./meanings.js";

// A result's row shows the flags of the value it shows, and says when another record gives another value (the vocabulary's
// C6i, #1564): a 7.1 never reads as normal by the flag of a 4.1, and a critical flag of a number not shown is said.

const unread = { read: () => Promise.resolve(undefined) };

/** A store that took each file in turn. */
async function taking(
  files: readonly (readonly [path: string, turtle: string])[],
): Promise<PodIndex> {
  const index = new PodIndex(
    newPodStore(),
    unread,
    ADDRESS,
    undefined,
    meanings,
  );
  for (const [path, turtle] of files)
    await index.take([{ path, triples: await parsed(turtle, path) }]);
  return index;
}

const IN_WORDS = "a newer final record with a reason in words alone";

describe("the row of a result whose records a Same joins", () => {
  for (const [name, case_] of Object.entries<Case>({
    ...CASES,
    [`${IN_WORDS}, which the matcher joined`]: {
      ...CASES[IN_WORDS]!,
      matched: true,
    },
  }))
    it(`of ${name}, shows ${(case_.flags ?? ["no flag"]).join(", ")} and says ${(case_.words ?? ["nothing"]).join(", ")}, in either order`, async () => {
      const files = filesOf(case_);
      for (const order of [files, [...files].reverse()]) {
        const index = await taking(order);
        const { items } = index.calls.entries({
          kind: "lab-result",
          fields: ["id", "flag"],
        });
        assert.equal(items.length, 1);
        const [row] = items;
        assert.deepEqual(
          {
            flags: [row?.flag ?? []].flat(),
            words: row?.disagreements ?? [],
          },
          {
            flags: (case_.flags ?? []).map((flag) => FLAG + flag),
            words: case_.words ?? [],
          },
        );
        const entry = index.calls.entry(
          String((row as unknown as Record<string, unknown>)["id"]),
        );
        assert.deepEqual(entry?.disagreements ?? [], case_.words ?? []);
        // What the review asks of two results is the matcher's finding of them, and no item of these words.
        assert.deepEqual(
          index.reads
            .review()
            .map(({ kind }) => kind)
            .filter((kind) => kind !== "says-no"),
          [],
        );
      }
    });

  it("says of an allergy no word of a result, nor of a result a word of an allergy, whatever their records state", async () => {
    const states = (version: string, status: string, value: string) =>
      `${version} cascade:clinicalStatus "${status}" ; cascade:resultValueKind cascade:TextResultValue ;
         cascade:resultValueText "${value}" ; cascade:resultInterpretationCode <${FLAG}HH> .`;
    const said = [
      ["north", "active", "7.1"],
      ["south", "resolved", "4.1"],
    ] as const;
    const files = [
      ...filesOf({
        records: [
          { of: "north", day: 1, number: "7.1", flags: ["HH"] },
          { of: "south", day: 5, number: "4.1" },
        ],
      }).map(
        ([path, turtle], at) =>
          [
            path,
            at < 2
              ? `${turtle}\n:${said[at]![0]}V cascade:clinicalStatus "${said[at]![1]}" .`
              : turtle,
          ] as const,
      ),
      ...said.map(
        ([of, status, value], at) =>
          [
            `records/allergy-${of}.ttl`,
            `${PREFIXES}:a${of} a cascade:AllergyOrIntolerance .
             :a${of}V prov:specializationOf :a${of} ; cascade:patient :subject ; cascade:allergenName "Latex" .
             ${states(`:a${of}V`, status, value)}
             :a${of}R a cascade:Revision ; cascade:revisionOf :a${of} ; cascade:version :a${of}V ; prov:wasDerivedFrom :a${of}D ;
               cascade:observedAsOf "2026-03-0${at + 1}T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
          ] as const,
      ),
      [
        "judgments/allergies.ttl",
        `${PREFIXES}:allergies a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :anorth , :asouth ;
           prov:wasAttributedTo :person ; prov:generatedAtTime "2026-04-01T00:00:00Z"^^xsd:dateTime .`,
      ] as const,
    ];
    for (const order of [files, [...files].reverse()]) {
      const { calls } = await taking(order);
      const words = (kind: "allergy" | "lab-result") =>
        calls
          .entries({ kind, status: "all" })
          .items.map(({ disagreements }) => disagreements);
      assert.deepEqual(words("allergy"), [["still-active"]]);
      assert.deepEqual(words("lab-result"), [
        ["different-result-values", "critical-value-not-shown"],
      ]);
    }
  });

  it("never has N beside a number whose record did not say it, nor loses a critical flag without a word, whatever the records and the order of their files", async () => {
    const cases = randomCases(1564, 200);
    const files = cases.map((each, at) => filesOf(each, `c${at}`));
    // The nth record of every case is one file, and the judgments the last.
    const taken = [0, 1, 2].map((nth) =>
      files.flatMap((of) =>
        of.slice(0, -1).flatMap((file, at) => (at === nth ? [file] : [])),
      ),
    );
    const judged = files.map((of) => of.at(-1)!);
    const told: string[] = [];
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const index = new PodIndex(
        newPodStore(),
        unread,
        ADDRESS,
        undefined,
        meanings,
      );
      for (const each of [...order.map((nth) => taken[nth]!), judged])
        await index.take(
          await Promise.all(
            each.map(async ([path, turtle]) => ({
              path,
              triples: await parsed(turtle, path),
            })),
          ),
        );
      const { items } = index.calls.entries({
        kind: "lab-result",
        status: "all",
        limit: 500,
        fields: ["name", "value", "flag"],
      });
      const rows = new Map(
        items.map((row) => [
          row.name,
          {
            value: row.value,
            flags: [row.flag ?? []]
              .flat()
              .map((flag) => String(flag).slice(FLAG.length)),
            words: row.disagreements ?? [],
          },
        ]),
      );
      told.push(
        JSON.stringify([...rows].sort(([a], [b]) => (a! < b! ? -1 : 1))),
      );
      const wrong = cases.flatMap(({ records }, at) => {
        const row = rows.get(`Potassiumc${at}`);
        if (row === undefined) return [];
        const live = records.filter(
          ({ status }) => status !== "entered-in-error",
        );
        const faults = [
          ...(row.value !== undefined &&
          row.flags.includes("N") &&
          !live.some(
            ({ number, words, flags }) =>
              flags?.includes("N") &&
              (words === row.value ||
                (number !== undefined && Number(number) === Number(row.value))),
          )
            ? ["N beside a number whose record did not say it"]
            : []),
          ...(live.some(
            ({ flags, absent }) =>
              absent === undefined &&
              flags?.some(
                (flag) =>
                  CRITICAL_CODES.includes(flag) && !row.flags.includes(flag),
              ),
          ) && !row.words.includes("critical-value-not-shown")
            ? ["a critical flag vanished"]
            : []),
        ];
        return faults.map(
          (fault) =>
            `${fault}: ${JSON.stringify(records)} gives ${JSON.stringify(row)}`,
        );
      });
      assert.deepEqual(wrong, []);
    }
    assert.equal(new Set(told).size, 1, "the order of the files decides");
  });

  it("is said again where a report lists its results", async () => {
    const index = await taking([
      ...filesOf(
        CASES["an ordinary number beside an older one flagged critical"]!,
      ),
      [
        "records/report.ttl",
        `${PREFIXES}:report a cascade:DiagnosticReport .
         :reportV prov:specializationOf :report ; cascade:patient :subject ; <http://purl.obolibrary.org/obo/RO_0002351> :south .
         :reportR a cascade:Revision ; cascade:revisionOf :report ; cascade:version :reportV ;
           cascade:observedAsOf "2026-03-06T00:00:00Z"^^xsd:dateTime .`,
      ],
    ]);
    const { items } = index.calls.entries({
      kind: "report",
      include: [{ name: "results", fields: ["value", "flag"] }],
    });
    const results = (
      items[0] as unknown as { results: readonly Record<string, unknown>[] }
    ).results;
    assert.deepEqual(
      results.map(({ value, flag, disagreements }) => ({
        value,
        flag,
        disagreements,
      })),
      [
        {
          value: "4.1",
          flag: undefined,
          disagreements: [
            "different-result-values",
            "critical-value-not-shown",
          ],
        },
      ],
    );
  });
});
