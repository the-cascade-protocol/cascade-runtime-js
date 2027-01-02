import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Answering,
  CHANGED,
  condition,
  madeUp,
  medicine,
  noMedicine,
  type State,
  type Verdict,
} from "./copied-answers.js";
import { type File, orders } from "./joining.js";
import { file } from "./joins-made-up.js";

// What a person said in another pod, put into this one with the day they said it, covers what the sources had said by that
// day and nothing after; and what changed is asked about once (the vocabulary's runtime/naming.feature, N16).

const MARCH = { day: "2026-03-15" };
const ROWS: readonly (readonly [
  what: string,
  verdict: Verdict,
  asked: string,
  a: State,
  b: State,
  later: State,
])[] = [
  [
    "an Acknowledged of a do not take",
    "Acknowledged",
    "do-not-take: a b",
    medicine(),
    noMedicine(),
    noMedicine(CHANGED),
  ],
  [
    "a Same of two medicines",
    "Same",
    "changed-since-judged: a b",
    medicine(),
    medicine(),
    medicine(CHANGED),
  ],
  [
    "a Different of two medicines",
    "Different",
    "possibly-same-medication: a b",
    medicine(),
    medicine(),
    medicine(CHANGED),
  ],
  [
    "a Different of two conditions",
    "Different",
    "dates-cannot-tell: a b",
    condition(),
    condition(),
    condition(`; cascade:narrativeText "worse"`),
  ],
];

const pod = async (files: readonly File[]) => {
  const made = new Answering();
  for (const each of files) await made.bring(each);
  return made;
};

for (const [what, verdict, asked, a, b, changed] of ROWS) {
  const first = [
    file("north", "2026-01-10", { a }),
    file("south", "2026-02-10", { b }),
  ];
  const later = file("south", "2026-05-10", { b: changed });

  test(`${what}, put in as said in March, covers what the sources had said by then, and not what one said in May, in every order of import: that is asked about once`, async () => {
    for (const order of orders(first)) {
      const made = await pod(order);
      await made.says(verdict, ["a", "b"], MARCH);
      assert.deepEqual(made.review(), []);
      await made.bring(later);
      assert.deepEqual(made.review(), [asked], "the file of May comes after");
    }
    for (const order of orders([...first, later])) {
      const told = order.map((each) => each.made).join(", ");
      const made = await pod(order);
      await made.says(verdict, ["a", "b"], MARCH);
      assert.deepEqual(made.review(), [asked], told);
      const entries = made.entries();
      await made.says(verdict, ["a", "b"]);
      assert.deepEqual([made.review(), made.entries()], [[], entries], told);
    }
  });

  test(`${what} is asked about once where no one knows the day it was said, or it was said before a record's only state; said in this pod, it is not`, async () => {
    for (const when of ["unknown", { day: "2026-02-01" }] as const) {
      const made = await pod(first);
      await made.says(verdict, ["a", "b"], when);
      assert.deepEqual(made.review(), [asked]);
      await made.says(verdict, ["a", "b"]);
      assert.deepEqual(made.review(), []);
    }
    const here = await pod(first);
    await here.says(verdict, ["a", "b"]);
    assert.deepEqual(here.review(), []);
  });
}

test("the answer that settles a question may be other than the one that was copied, and is asked about again when a record changes", async () => {
  for (const [copied, now] of [
    ["Same", "Different"],
    ["Different", "Same"],
  ] as const) {
    const made = await pod([
      file("north", "2026-01-10", { a: medicine() }),
      file("south", "2026-05-10", { b: medicine() }),
    ]);
    await made.says(copied, ["a", "b"], MARCH);
    assert.equal(made.review().length, 1, copied);
    await made.says(now, ["a", "b"]);
    assert.deepEqual(made.review(), [], `${copied}, then ${now}`);
    await made.bring(file("south", "2026-06-10", { b: medicine(CHANGED) }));
    assert.deepEqual(made.review(), ["changed-since-judged: a b"]);
  }
});

test("of three records a person joined, a Different of two answers nothing of the third", async () => {
  const made = await pod(
    ["a", "b", "c"].map((each, at) =>
      file("north", `2026-01-1${String(at)}`, { [each]: medicine() }),
    ),
  );
  await made.says("Same", ["a", "b", "c"]);
  await made.bring(file("north", "2026-05-10", { b: medicine(CHANGED) }));
  await made.says("Different", ["a", "b"]);
  const asked = "changed-since-judged: a b c";
  assert.ok(made.review().includes(asked));
  await made.says("Different", ["b", "c"]);
  assert.ok(!made.review().includes(asked));
});

test("two medicines the app and then the person joined are asked about once each time one changes, ten times over", async () => {
  const joined = `; cascade:prescriptionWrittenDate "2026-01-05"^^xsd:date`;
  const made = await pod([
    file("north", "2026-01-10", { a: medicine(joined) }),
    file("south", "2026-02-10", { b: medicine(joined) }),
  ]);
  assert.deepEqual([made.entries(), made.review()], [["a b"], []]);
  for (let at = 10; at < 20; at++) {
    await made.bring(
      file("south", `2026-05-${String(at)}`, {
        b: medicine(
          `${joined} ; cascade:medicationInstructions "${String(at)}"`,
        ),
      }),
    );
    assert.deepEqual(made.review(), ["changed-since-judged: a b"]);
    await made.says("Same", ["a", "b"]);
    assert.deepEqual(made.review(), []);
  }
});

test("of two Sames a person made, the one that holds the other's records asks; where neither does, each asks", async () => {
  const files = ["a", "b", "c"].map((each, at) =>
    file("north", `2026-01-1${String(at)}`, { [each]: medicine() }),
  );
  const change = file("north", "2026-05-10", { b: medicine(CHANGED) });
  const nested = await pod(files);
  await nested.says("Same", ["a", "b"]);
  await nested.says("Same", ["a", "b", "c"]);
  await nested.bring(change);
  assert.deepEqual(nested.review(), ["changed-since-judged: a b c"]);
  const beside = await pod(files);
  await beside.says("Same", ["a", "b"]);
  await beside.says("Same", ["b", "c"]);
  await beside.bring(change);
  assert.deepEqual(beside.review(), [
    "changed-since-judged: a b",
    "changed-since-judged: b c",
  ]);
});

const seeds = Number(process.env["COPIED_SEEDS"] ?? 25);

test("pods made up at random, with answers put in and given: the store asks what the vocabulary's query does", async () => {
  const kinds = new Set<string>();
  for (let seed = 1; seed <= seeds; seed++) {
    const { store, query } = await (await madeUp(seed)).both();
    assert.deepEqual(store, query, `seed ${String(seed)}`);
    for (const each of store) kinds.add(each.split(" ")[0] ?? "");
  }
  for (const kind of [
    "changed-since-judged",
    "possibly-same-medication",
    "do-not-take",
  ])
    assert.ok(kinds.has(kind), kind);
});
