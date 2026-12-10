import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { priyasPod } from "./priyas-pod.js";

// Priya's kit (the vocabulary's conformance/priya-natarajan) imported into a pod with no build, its files taken into
// the store as each import writes them. Kestrel Harbor's lisinopril is a prescription in its FHIR (E2,
// KHF-MED-LISINOPRIL, status active, written 2023-06-15) and an entry on the list of what she takes in its C-CDA (E3,
// KHC-MED-LISINOPRIL, status active, started 2023-06-15). The matcher's medication rules (M15, M16) read each record's
// lifecycle and exposure from the store, so taking the files in works them out: L1 classes "active" as active, and an
// active medication with a start and no end is exposed from its start on.

describe("medications imported into the store, as the matcher's medication rules read them", () => {
  let priya: Awaited<ReturnType<typeof priyasPod>>;
  before(async () => {
    priya = await priyasPod();
    await priya.imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
    await priya.imported(
      "kestrel-harbor-health-summary.xml",
      "2025-04-03T09:20:04Z",
    );
  });

  it("gives each source's lisinopril its lifecycle and its exposure from 2023-06-15, ongoing", () => {
    const rows = priya.index.store.db
      .prepare(
        `SELECT medication.lifecycle, medication.exposure_start AS start, medication.ongoing
         FROM medication JOIN current ON current.record = medication.record
         JOIN other drug ON drug.subject = current.version AND drug.predicate = 'cascade:drugName'
         WHERE lower(drug.object) LIKE 'lisinopril%'`,
      )
      .all()
      .map((row) => ({
        lifecycle: row["lifecycle"],
        start: String(row["start"]).slice(0, 10),
        ongoing: row["ongoing"],
      }));
    assert.deepEqual(rows, [
      {
        lifecycle: "cascade:MedicationActive",
        start: "2023-06-15",
        ongoing: 1,
      },
      {
        lifecycle: "cascade:MedicationActive",
        start: "2023-06-15",
        ongoing: 1,
      },
    ]);
  });
});
