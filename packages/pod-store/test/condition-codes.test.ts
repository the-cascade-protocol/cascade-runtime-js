import assert from "node:assert/strict";
import { test } from "node:test";
import { type Pick, seeded } from "./befores.js";
import { brought, type File, type Joining, orders } from "./joining.js";

// Conditions whose codes name two illnesses under one broader code or one number (the vocabulary's
// runtime/matcher.feature, M14, M27 and M28), in files brought in in every order.

const KNEE = "http://snomed.info/id/239873007";
const KNEE_OA = "http://snomed.info/id/396275006";
const ICD10 = "https://ns.cascadeprotocol.org/codes/icd10cm/";
const ICD9 = "https://ns.cascadeprotocol.org/codes/icd9cm/";
const LEFT = `${ICD10}M17.12`;
const RIGHT = `${ICD10}M17.11`;

const ACTIVE = `; cascade:onsetDate "2019-01-01"^^xsd:date ; cascade:clinicalStatus "active"`;
const OVER = `; cascade:onsetDate "2020-01-01"^^xsd:date ; cascade:abatementDate "2022-01-01"^^xsd:date ; cascade:clinicalStatus "resolved"`;
const UNDATED = `; cascade:clinicalStatus "active"`;

const condition = (
  codes: readonly string[],
  says: string,
  number?: string,
): readonly [string, string] => [
  "ProblemOrDiagnosis",
  `${codes.map((code) => `; cascade:conditionCode <${code}>`).join(" ")}
   ${number === undefined ? "" : `; dct:identifier "${number}"^^<urn:oid:2.16.840.1.113883.19.5.99999.5>`} ${says}`,
];

const file = (
  day: number,
  states: File["states"],
  from = "hospital",
): File => ({ from, made: `2026-06-0${String(day)}`, states });

const answers = (pod: Joining) => ({
  entries: pod.entries(),
  asked: pod.review(),
});

const CASES: Readonly<
  Record<string, { files: readonly File[]; entries: readonly string[] }>
> = {
  "an active left knee and a right knee that is over, of one number": {
    files: [
      file(1, { left: condition([KNEE, LEFT], ACTIVE, "K") }),
      file(2, { right: condition([KNEE, RIGHT], OVER, "K") }),
    ],
    entries: ["left", "right"],
  },
  "the same with no day for the left one, which asks nothing": {
    files: [
      file(1, { left: condition([KNEE, LEFT], UNDATED, "K") }),
      file(2, { right: condition([KNEE, RIGHT], OVER, "K") }),
    ],
    entries: ["left", "right"],
  },
  "the same from two hospitals, with two of no side": {
    files: [
      file(1, { left: condition([KNEE, LEFT], ACTIVE) }),
      file(2, { right: condition([KNEE, RIGHT], OVER) }, "clinic"),
      file(3, {
        some: condition([KNEE], ACTIVE),
        another: condition([KNEE], ACTIVE),
      }),
    ],
    entries: ["another some", "left", "right"],
  },
  "two of the left knee beside one of the right": {
    files: [
      file(1, { left: condition([KNEE, LEFT], ACTIVE) }),
      file(2, { again: condition([KNEE, LEFT], ACTIVE) }, "clinic"),
      file(3, { right: condition([KNEE, RIGHT], OVER) }),
    ],
    entries: ["again left", "right"],
  },
  "a right knee the hospital later corrects to the left": {
    files: [
      file(1, { left: condition([KNEE, LEFT], ACTIVE) }),
      file(2, { other: condition([KNEE, RIGHT], ACTIVE) }, "clinic"),
      file(3, { some: condition([KNEE], ACTIVE) }),
      file(4, { other: condition([KNEE, LEFT], ACTIVE) }, "clinic"),
    ],
    entries: ["left other some"],
  },
  "one ICD-10-CM code beside two SNOMED CT codes, both active": {
    files: [
      file(1, { one: condition([KNEE, LEFT], ACTIVE) }),
      file(2, { two: condition([KNEE_OA, LEFT], ACTIVE) }, "clinic"),
    ],
    entries: ["one two"],
  },
  "the same when one of the two comes to be over": {
    files: [
      file(1, { one: condition([KNEE, LEFT], ACTIVE) }),
      file(2, { two: condition([KNEE_OA, LEFT], ACTIVE) }, "clinic"),
      file(3, { two: condition([KNEE_OA, LEFT], OVER) }, "clinic"),
    ],
    entries: ["one", "two"],
  },
  "one ICD-10-CM code beside two ICD-9-CM codes": {
    files: [
      file(1, { one: condition([LEFT, `${ICD9}715.16`], ACTIVE) }),
      file(2, { two: condition([LEFT, `${ICD9}715.96`], OVER) }, "clinic"),
      file(3, { two: condition([LEFT, `${ICD9}715.96`], ACTIVE) }, "clinic"),
    ],
    entries: ["one two"],
  },
};

for (const [what, { files, entries }] of Object.entries(CASES))
  test(`${what}: the same entries in every order of import, and nothing asked`, async () => {
    for (const order of orders(files)) {
      const pod = await brought(order);
      const at = order.map(({ made }) => made.slice(-1)).join("");
      assert.deepEqual(answers(pod), { entries, asked: [] }, at);
    }
  });

test("a person's Same keeps the two knees joined, and their Different parts two records of one knee", async () => {
  const same = await brought([
    file(1, { left: condition([KNEE, LEFT], ACTIVE, "K") }),
  ]);
  await same.bring(
    file(2, { right: condition([KNEE, RIGHT], OVER, "K") }, "hospital"),
  );
  await same.judge("Same", "left", "right");
  assert.deepEqual(same.entries(), ["left right"]);
  await same.bring(file(3, { some: condition([KNEE], ACTIVE) }));
  assert.ok(same.entries().some((entry) => entry.includes("left right")));

  const apart = await brought([
    file(1, { left: condition([KNEE, LEFT], ACTIVE) }),
    file(2, { again: condition([KNEE, LEFT], ACTIVE) }, "clinic"),
  ]);
  await apart.judge("Different", "left", "again");
  assert.deepEqual(apart.entries(), ["again", "left"]);
});

/** What a made-up condition says, to ask of it what the rule asks, written again from the rule. */
interface Made {
  readonly codes: readonly string[];
  readonly says: string;
}
const system = (code: string) => code.slice(0, code.lastIndexOf("/"));
const agreeIn = (a: Made, b: Made, of: string) =>
  a.codes.some((one) =>
    b.codes.some(
      (two) =>
        system(one) === of &&
        (one === two ||
          (of.includes("icd") && (one.startsWith(two) || two.startsWith(one)))),
    ),
  );
const contradict = (a: Made, b: Made) => {
  const both = [...new Set(a.codes.map(system))].filter((of) =>
    b.codes.some((code) => system(code) === of),
  );
  const not = both.filter((of) => !agreeIn(a, b, of));
  const icd = ["icd10cm", "icd9cm"]
    .map((each) => both.find((of) => of.endsWith(each)))
    .find((of) => of !== undefined);
  return (
    not.length > 0 &&
    (not.length === both.length ||
      (icd !== undefined && not.includes(icd)) ||
      [a, b].filter(({ says }) => says.includes('"active"')).length *
        [a, b].filter(({ says }) => says.includes('"resolved"')).length ===
        1)
  );
};

test("random conditions of one broad code, in every order: one set of entries, and no two joined that contradict", async (t) => {
  const counts: Record<string, number> = {};
  for (let seed = 1; seed <= 8; seed++) {
    const next = seeded(seed);
    const pick: Pick = (...of) => of[Math.floor(next() * of.length)] as never;
    const files: File[] = [1, 2, 3].map((day) =>
      file(day, {}, pick("hospital", "hospital", "clinic")),
    );
    const now: Record<string, Made> = {};
    for (let n = 0; n < 12; n++) {
      const broad = `http://snomed.info/id/${String(1000 + n)}`;
      const narrow = `http://snomed.info/id/${String(5000 + n)}`;
      const category = `${ICD10}Q${String(10 + n)}`;
      for (let k = 0; k < pick(2, 3, 3, 4); k++) {
        const record = `c${String(n)}x${String(k)}`;
        const made = (): Made => ({
          codes: pick(
            [broad, `${category}.1`],
            [broad, `${category}.2`],
            [broad],
            [broad, category],
            [`${category}.1`],
            [narrow, `${category}.1`],
            [broad, `${ICD9}7${String(10 + n)}.1`],
            [broad, `${ICD9}7${String(10 + n)}.2`],
          ),
          says: pick(ACTIVE, ACTIVE, OVER, UNDATED, ""),
        });
        const number = pick("K", "K", undefined);
        const days = pick([0], [1], [2], [0, 2], [1, 2]);
        for (const day of days) {
          const each = made();
          (files[day]!.states as Record<string, readonly [string, string]>)[
            record
          ] = condition(
            each.codes,
            each.says,
            number && `${number}${String(n)}`,
          );
          now[record] = each;
        }
      }
    }
    const pods = [];
    for (const order of orders(files)) pods.push(answers(await brought(order)));
    for (const each of pods)
      assert.deepEqual(each, pods[0], `seed ${String(seed)}`);
    for (const entry of pods[0]!.entries) {
      const members = entry.split(" ");
      const apart = members.some((a) =>
        members.some((b) => contradict(now[a]!, now[b]!)),
      );
      // Three may be joined by two things: one by a number with the second, and the second by a code with the third.
      if (apart)
        assert.ok(members.length > 2, `seed ${String(seed)}: ${entry}`);
      const what = apart
        ? "two that contradict, through a third"
        : members.length > 1
          ? "joined"
          : "alone";
      counts[what] = (counts[what] ?? 0) + 1;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok((counts["joined"] ?? 0) > 40);
});
