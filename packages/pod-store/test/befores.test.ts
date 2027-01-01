import assert from "node:assert/strict";
import { test } from "node:test";
import { chainsOfBefores, Kept, PEOPLE } from "./befores.js";

// Which member of an entry a person's Befores leave in the running (runtime/currency.feature C4, C6 and C6e): they order
// the states of two records, through records outside the entry too.

/** Two prescriptions of one entry, June's changed last and November's written last, and two others in none. */
async function prescriptions(): Promise<Kept> {
  const kept = new Kept();
  await kept.file(PEOPLE[1]);
  const june = { written: "2026-06-01", changed: "2026-12-05", dose: "1" };
  const november = { written: "2026-11-02", changed: "2026-11-02", dose: "2" };
  await kept.state("june", "june-1", june);
  await kept.state("nov", "nov-1", november);
  for (const other of ["z1", "z2"]) await kept.state(other, `${other}-1`, june);
  await kept.same("same", "june", "nov");
  return kept;
}

test("C6e: a Before between two records outside an entry, filed last, taken back or ended, orders the entry's prescriptions again", async () => {
  const kept = await prescriptions();
  await kept.before("first", "nov-1", "z1-1");
  await kept.before("last", "z2-1", "june-1");
  assert.equal(kept.leadOf("june"), "nov");

  await kept.before("middle", "z1-1", "z2-1");
  assert.equal(kept.leadOf("june"), "june");
  kept.asWhole("the middle Before filed last");

  await kept.retract("middle");
  assert.equal(kept.leadOf("june"), "nov");
  kept.asWhole("the middle Before taken back");

  await kept.before("again", "z1-1", "z2-1");
  assert.equal(kept.leadOf("june"), "june");
  await kept.enter("z1", "z1-entered", { version: "z1-1-version" });
  assert.equal(kept.leadOf("june"), "nov");
  kept.asWhole("the state placed first entered since");
});

test("C4: Befores in a cycle through a record outside the entry order none of its members", async () => {
  for (const kind of ["PrescribedOrReportedMedication", "ProblemOrDiagnosis"]) {
    const kept = new Kept();
    await kept.file(PEOPLE[1]);
    await kept.state("a", "a-1", { kind, changed: "2026-05-02" });
    for (const other of ["b", "z"])
      await kept.state(other, `${other}-1`, { kind, changed: "2026-05-01" });
    await kept.same("same", "a", "b");
    await kept.before("ab", "a-1", "b-1");
    await kept.before("bz", "b-1", "z-1");
    assert.equal(kept.leadOf("a"), "b");

    await kept.before("za", "z-1", "a-1");
    assert.equal(kept.leadOf("a"), "a");
    kept.asWhole(`${kind}: the cycle closed`);
    await kept.asSaid(`${kind}: the cycle closed`);

    // The state z was placed in is given as changed since, so its Before ends, and no longer closes the cycle.
    await kept.again("z-later", "z-1-version", { changed: "2026-07-01" });
    assert.equal(kept.leadOf("a"), "b");
    kept.asWhole(`${kind}: the cycle open again`);
  }
});

test("C6: of records none of whose sightings is left to order them by, the one whose name sorts first leads, whatever the order of the files", async () => {
  // A change time beside the day a file was brought in, which no import writes: the other's sighting goes for its
  // earlier change time, and this one's because the other's first state has a date.
  for (const kind of ["PrescribedOrReportedMedication", "ProblemOrDiagnosis"])
    for (const [dated, undated] of [
      ["b", "a"],
      ["a", "b"],
    ] as const) {
      const writes: ((kept: Kept) => Promise<void>)[] = [
        (kept) => kept.state(dated, "first", { kind, made: "2026-02-01" }),
        (kept) => kept.state(dated, "second", { kind, changed: "2026-03-10" }),
        (kept) =>
          kept.broughtIn(undated, "other", { kind, changed: "2026-03-11" }),
        (kept) => kept.same("same", "a", "b"),
      ];
      for (const order of [writes, [...writes].reverse()]) {
        const kept = new Kept();
        await kept.file(PEOPLE[1]);
        for (const write of order) await write(kept);
        assert.deepEqual(kept.orderOf("a"), ["a", "b"]);
        kept.asWhole(kind);
        await kept.asSaid(kind);
      }
    }
});

test("C6: a Before holds whatever becomes of the later record, until the person says the state named was wrong, or places its new one before the first's", async () => {
  // What the person says since, and when the later record's new state was changed: a day that leads without the Before,
  // or one that leads without what they say.
  const said = {
    wrong: [
      "2026-05-01",
      (kept: Kept) => kept.judge("since", "Erroneous", "prov:hadMember :b-1"),
    ],
    before: ["2026-05-03", (kept: Kept) => kept.before("since", "b-2", "a-1")],
  } as const;
  const kind = "ProblemOrDiagnosis";
  for (const [what, [changed, say]] of Object.entries(said)) {
    const kept = new Kept();
    await kept.file(PEOPLE[1]);
    await kept.state("a", "a-1", { kind, changed: "2026-05-02" });
    await kept.state("b", "b-1", { kind, changed: "2026-04-30" });
    await kept.same("same", "a", "b");
    await kept.before("placed", "a-1", "b-1");
    const leads = [kept.leadOf("a")];
    await kept.state("b", "b-2", { kind, changed, status: "completed" });
    leads.push(kept.leadOf("a"));
    await say(kept);
    leads.push(kept.leadOf("a"));
    kept.asWhole(what);
    await kept.asSaid(what);
    await kept.retract("since");
    leads.push(kept.leadOf("a"));
    kept.asWhole(`${what}, taken back`);
    assert.deepEqual(leads, ["b", "b", "a", "b"], what);
  }
});

test("C6: a medicine or a dispense in error is passed over by class, whichever words say so, and a Before through it still orders the others", async () => {
  for (const [kind, status, words] of [
    ["PrescribedOrReportedMedication", "active", "nullified"],
    ["MedicationDispense", "completed", "Entered in error"],
  ] as const) {
    const kept = new Kept();
    await kept.file(PEOPLE[1]);
    const day = { kind, status, written: "2026-06-01" };
    await kept.state("a", "a-1", { ...day, changed: "2026-05-03" });
    await kept.state("b", "b-1", { ...day, changed: "2026-05-01" });
    await kept.state("x", "x-1", { ...day, changed: "2026-05-02" });
    await kept.same("same", "a", "b", "x");
    const read = async (what: string) => {
      kept.asWhole(`${kind}: ${what}`);
      await kept.asSaid(`${kind}: ${what}`);
      return kept.orderOf("a");
    };
    assert.deepEqual(await read("none in error"), ["a", "x", "b"]);
    await kept.state("a", "a-2", {
      ...day,
      status: words,
      changed: "2026-05-04",
    });
    assert.deepEqual(await read("the first in error"), ["x", "b", "a"]);
    await kept.state("a", "a-3", { ...day, changed: "2026-05-05" });
    assert.deepEqual(await read("restored"), ["a", "x", "b"]);

    await kept.state("x", "x-2", {
      ...day,
      status: words,
      changed: "2026-05-06",
    });
    await kept.before("ax", "a-3", "x-2");
    await kept.before("xb", "x-2", "b-1");
    assert.deepEqual(await read("placed through it"), ["b", "a", "x"]);
  }
});

test("chains of Befores made at random, through records in an entry and outside it, whose states documents and the person give again: each write leaves what a store built whole holds and what the vocabulary's queries give", async () => {
  let [judged, given] = [0, 0];
  // Seeds that move the entry's lead from outside it, which few do.
  for (const seed of [10, 12, 13]) {
    const through = await chainsOfBefores(seed, { steps: 50, compared: 25 });
    judged += through.judged;
    given += through.given;
  }
  assert.ok(judged > 1 && given > 1, `${String(judged)}, ${String(given)}`);
});
