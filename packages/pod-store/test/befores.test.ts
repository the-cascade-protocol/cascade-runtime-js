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

test("C6e: a Before between two records outside an entry, filed last or taken back, orders the entry's prescriptions again", async () => {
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

test("a Before holds from the later record's state now, until the state placed first is given as changed since or the one it was placed before is judged wrong (C6)", async () => {
  const placed = async (later: "changed" | "wrong" | "changed, then wrong") => {
    const kept = await prescriptions();
    await kept.before("placed", "nov-1", "june-1");
    const leads = [kept.leadOf("june")];
    for (const step of later.split(", then ")) {
      if (step === "changed")
        await kept.state("june", "june-2", {
          written: "2026-06-01",
          changed: "2026-12-06",
          dose: "3",
        });
      else await kept.judge("wrong", "Erroneous", "prov:hadMember :june-1");
      leads.push(kept.leadOf("june"));
      kept.asWhole(`${later}: ${step}`);
    }
    await kept.asSaid(later);
    return leads;
  };
  assert.deepEqual(await placed("changed, then wrong"), [
    "june",
    "june",
    "nov",
  ]);
});

test("chains of Befores made at random, through records in an entry and outside it, whose states documents and the person give again: each write leaves what a store built whole holds and what the vocabulary's queries give", async () => {
  let [judged, given] = [0, 0];
  for (const seed of [1, 2, 3, 4]) {
    const through = await chainsOfBefores(seed, { steps: 50, compared: 25 });
    judged += through.judged;
    given += through.given;
  }
  assert.ok(judged > 1 && given > 0, `${String(judged)}, ${String(given)}`);
});
