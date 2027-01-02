import assert from "node:assert/strict";
import { test } from "node:test";
import { brought, orders } from "./joining.js";
import { allergy, file, given, made, plan } from "./joins-made-up.js";

// A join the matcher made holds only while what its records say now would still make it, and a record that changes is
// compared again (the vocabulary's runtime/matcher.feature, M28).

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

// The one case the order of import decides: where the two were joined while both said yes, the entry stays, marked.
for (const [what, yes, no] of [
  ["an allergy", allergy("confirmed"), allergy("refuted")],
  ["a shot", given("2026-03-10"), given("2026-03-10", "not-done")],
] as const)
  test(`${what} two clinics give, which one then says no to: joined before, it stays one entry and the person is asked; else the two are apart`, async () => {
    const [first, denied, doctors] = [
      file("hospital", "2026-03-01", { a: yes }),
      file("hospital", "2026-05-01", { a: no }),
      file("doctor", "2026-06-01", { b: yes }),
    ];
    for (const order of orders([first, denied, doctors])) {
      const pod = await brought(order);
      const joined = order[2] === denied;
      const told = order.map(({ made }) => made).join(", ");
      assert.deepEqual(pod.entries(), joined ? ["a b"] : ["a", "b"], told);
      assert.deepEqual(pod.review(), joined ? ["says-no: a b"] : [], told);
    }
  });

test("two records joined while both said no are apart once one says yes, and joined while both were planned, they stay one entry, marked, when both are given and one is then said not to be", async () => {
  const pod = await brought([
    file("hospital", "2026-05-01", { a: allergy("refuted") }),
    file("doctor", "2026-05-02", { b: allergy("refuted") }),
  ]);
  assert.deepEqual(pod.entries(), ["a b"]);
  await pod.bring(file("doctor", "2026-05-03", { b: allergy("confirmed") }));
  assert.deepEqual([pod.entries(), pod.review()], [["a", "b"], []]);

  const shots = await brought([
    file("hospital", "2026-03-01", { a: plan("2026-03-10") }),
    file("doctor", "2026-03-02", { b: plan("2026-03-10") }),
    file("hospital", "2026-03-11", { a: given("2026-03-10") }),
    file("doctor", "2026-03-12", { b: given("2026-03-10") }),
    file("doctor", "2026-03-13", { b: given("2026-03-10", "not-done") }),
  ]);
  assert.deepEqual(
    [shots.entries(), shots.review()],
    [["a b"], ["says-no: a b"]],
  );
});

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

test("a record that swaps back and forth over ten imports ends where it began, and the matcher writes nothing after the first round", async () => {
  const shot = given("2026-03-10");
  const not = given("2026-03-10", "not-done");
  const pod = await brought([
    file("doctor", "2026-05-01", { b: not }),
    file("hospital", "2026-05-02", { a: not }),
  ]);
  const seen: string[] = [];
  for (let at = 0; at < 10; at++) {
    await pod.bring(
      file("hospital", `2026-06-${String(at + 10)}`, {
        a: at % 2 === 0 ? shot : not,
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
    file("doctor", "2026-05-04", { a: given("2026-04-11") }),
  ]);
  assert.deepEqual(pod.entries(), ["a", "b c"]);
});

test("a record that comes to match two a person judged different is joined with neither, and the two stay apart", async () => {
  const shot = given("2026-03-10");
  const pod = await brought([
    file("doctor", "2026-05-01", { a: shot }),
    file("clinic", "2026-05-02", { b: shot }),
    file("hospital", "2026-05-03", { c: given("2026-03-10", "not-done") }),
  ]);
  await pod.judge("Different", "a", "b");
  await pod.bring(file("hospital", "2026-05-04", { c: shot }));
  assert.deepEqual(pod.entries(), ["a", "b", "c"]);
});
