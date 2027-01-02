import assert from "node:assert/strict";
import { test } from "node:test";
import { brought, orders } from "./joining.js";
import { allergy, done, file, given, made, plan } from "./joins-made-up.js";

// A join the matcher made holds only while what its records say now would still make it, and a record that changes is
// compared again (the vocabulary's runtime/matcher.feature, M28).

// The hospital's record `a` is a plan in one file and the shot it gave in another; the doctor's is `b`.
const DOSE = file("hospital", "2026-03-11", { a: given("2026-03-10") });
for (const [what, planned, doctors, expected, asked] of [
  [
    "another clinic's plan for the same later day",
    "2026-10-01",
    { b: plan("2026-10-01") },
    ["a", "b"],
    [],
  ],
  [
    "another clinic's record of the same shot",
    "2026-03-10",
    { b: given("2026-03-10") },
    ["a b"],
    [],
  ],
  [
    "another clinic's word that it was not given",
    "2026-03-10",
    { b: given("2026-03-10", "not-done") },
    ["a", "b"],
    ["says-no: a b"],
  ],
] as const)
  test(`a shot its hospital planned and gave, beside ${what}: every order of import gives the same entries and asks ${asked.length === 0 ? "nothing" : "about the two"}`, async () => {
    const files = [
      file("hospital", "2026-03-01", { a: plan(planned) }),
      DOSE,
      file("doctor", "2026-06-01", doctors),
    ];
    for (const order of orders(files)) {
      const pod = await brought(order);
      const told = order.map(({ made }) => made).join(", ");
      assert.deepEqual(pod.entries(), expected, told);
      assert.deepEqual(pod.review(), asked, told);
    }
  });

// The entry's status is then the completed record's (status-member-candidates.rq, C6), whichever file came last.
test("a shot one clinic planned and gave, another planned and a third broke off reads completed in every order of import, and the plan stands apart", async () => {
  const files = [
    file("hospital", "2026-03-01", { a: plan("2026-03-10") }),
    DOSE,
    file("doctor", "2026-02-01", { b: plan("2026-03-10") }),
    file("clinic", "2026-06-01", { c: given("2026-03-10", "stopped") }),
  ];
  for (const order of orders(files)) {
    const pod = await brought(order);
    const told = order.map(({ made }) => made).join(", ");
    assert.deepEqual(pod.entries(), ["a c", "b"], told);
    const { items } = pod.index.calls.entries({
      kind: "immunization",
      include: ["members"],
      limit: 9,
    });
    assert.deepEqual(
      items.map(({ members, status }) => [members?.length, status]).sort(),
      [
        [1, undefined],
        [2, "completed"],
      ],
      told,
    );
  }
});

// A record that says no is an entry of its own, and the one that says yes is marked beside it: no order decides it (C6h).
for (const [what, yes, no] of [
  ["an allergy", allergy("confirmed"), allergy("refuted")],
  ["a shot", given("2026-03-10"), given("2026-03-10", "not-done")],
  ["a procedure", done("2026-03-10"), done("2026-03-10", "not-done")],
] as const)
  test(`${what} two clinics give, which one then says no to: every order of import gives two entries and asks about the two`, async () => {
    for (const order of orders([
      file("hospital", "2026-03-01", { a: yes }),
      file("hospital", "2026-05-01", { a: no }),
      file("doctor", "2026-06-01", { b: yes }),
    ])) {
      const pod = await brought(order);
      const told = order.map(({ made }) => made).join(", ");
      assert.deepEqual(pod.entries(), ["a", "b"], told);
      assert.deepEqual(pod.review(), ["says-no: a b"], told);
    }
  });

// What joins four records goes by their names, so each way to name them is tried, each on a code of its own.
for (const [what, says, no, later] of [
  ["an allergy", "confirmed", "refuted", "corrects its code"],
  ["an allergy", "confirmed", "refuted", "entered it in error"],
  ["a shot", "completed", "not-done", "corrects its code"],
  ["a shot", "completed", "not-done", "entered it in error"],
] as const)
  test(`${what} four clinics give, which one says no to and another ${later}: the two that still say yes stay one entry and the person is asked`, async () => {
    const state = (said: string, code: string) =>
      what === "an allergy"
        ? allergy(said, code)
        : given("2026-03-10", said, code);
    const names = orders(["p", "q", "r", "s"]);
    /** One clinic's file, which says of its record of every code the same. */
    const from = (clinic: number, day: number, said: string, more = "") =>
      file(
        `clinic${String(clinic)}`,
        `2026-05-${String(day)}`,
        Object.fromEntries(
          names.map((named, at) => [
            `n${String(at + 100)}${named[clinic] ?? ""}`,
            state(said, `${String(at + 100)}${more}`),
          ]),
        ),
      );
    // Clinic 1 says no; clinic 0 is the one that changes.
    for (const arrived of [
      [0, 1, 2, 3],
      [2, 0, 1, 3],
    ]) {
      const pod = await brought([
        ...arrived.map((clinic, at) => from(clinic, at + 10, says)),
        from(1, 20, no),
        later === "corrects its code"
          ? from(0, 21, says, "9")
          : from(0, 21, "entered-in-error"),
      ]);
      const stay = names.map((named, at) =>
        [2, 3]
          .map((clinic) => `n${String(at + 100)}${named[clinic] ?? ""}`)
          .sort()
          .join(" "),
      );
      const entries = pod.entries();
      assert.deepEqual(
        stay.filter((each) => !entries.includes(each)),
        [],
        `clinics in the order ${arrived.join(", ")}`,
      );
      assert.equal(
        pod.review().filter((each) => each.startsWith("says-no: ")).length,
        names.length,
      );
    }
  });

test("two records joined while both said no are apart, marked, once one says yes, as are two shots planned and given when one is then said not to be", async () => {
  const pod = await brought([
    file("hospital", "2026-05-01", { a: allergy("refuted") }),
    file("doctor", "2026-05-02", { b: allergy("refuted") }),
  ]);
  assert.deepEqual(pod.entries(), ["a b"]);
  await pod.bring(file("doctor", "2026-05-03", { b: allergy("confirmed") }));
  assert.deepEqual(
    [pod.entries(), pod.review()],
    [["a", "b"], ["says-no: a b"]],
  );

  const shots = await brought([
    file("hospital", "2026-03-01", { a: plan("2026-03-10") }),
    file("doctor", "2026-03-02", { b: plan("2026-03-10") }),
    file("hospital", "2026-03-11", { a: given("2026-03-10") }),
    file("doctor", "2026-03-12", { b: given("2026-03-10") }),
    file("doctor", "2026-03-13", { b: given("2026-03-10", "not-done") }),
  ]);
  assert.deepEqual(
    [shots.entries(), shots.review()],
    [["a", "b"], ["says-no: a b"]],
  );
});

const seeds = Number(process.env["JOIN_SEEDS"] ?? 4);

test("files made up at random: every order of import gives the same entries and the same says-no, and a person is asked of no join the app made", async () => {
  const differs: string[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const files = made(seed);
    let first: { entries: string[]; told: string } | undefined;
    let asked: string[] | undefined;
    for (const order of orders(files)) {
      const pod = await brought(order);
      const told = `seed ${String(seed)}: ${order.map(({ made }) => made).join(", ")}`;
      const entries = pod.entries();
      first ??= { entries, told };
      const no = pod.review().filter((each) => each.startsWith("says-no: "));
      asked ??= no;
      assert.deepEqual(no, asked, told);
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
    assert.deepEqual(pod.review(), at % 2 === 0 ? ["says-no: a b"] : []);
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
