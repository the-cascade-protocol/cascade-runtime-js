import assert from "node:assert/strict";
import { test } from "node:test";
import { priyasPod } from "./priyas-pod.js";

// The store works out again only the records a step's files touch: a file the pod held before the step, which the step
// writes again with the same bytes (a server's record, a stored document, a version named by its content), touches none.
// A record whose state a document of the step gave again is touched, though the step writes no file of it: the state was
// last seen when that document says.

/** Priya's downloads, imported in her kit's order: the later ones bring a few new versions of records she holds. */
const IMPORTS: readonly (readonly [string, string])[] = [
  ["x-e2/apple_health_export", "2025-03-29T18:45:04Z"],
  ["kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z"],
  ["kestrel-harbor-health-summary-2.xml", "2025-04-10T09:20:04Z"],
  ["kestrel-harbor-health-summary-3.xml", "2025-04-17T09:20:04Z"],
  ["fernhill-family-clinic-summary.xml", "2025-04-24T09:20:04Z"],
  ["x-e8/apple_health_export", "2025-06-12T18:45:04Z"],
];

test("each of Priya's imports works out only the records the files it added are of", async () => {
  const { files, index, imported } = await priyasPod();
  /** The records that a record, revision or version in the files at these paths is of, or that they say a state of again. */
  const recordsIn = (paths: ReadonlySet<string>) =>
    new Set(
      index.store.db
        .prepare(
          `SELECT record.iri AS record, file.path FROM record JOIN file ON file.id = record.file
           UNION SELECT revision.record, file.path FROM revision JOIN file ON file.id = revision.file
             WHERE revision.record IS NOT NULL
           UNION SELECT version.record, file.path FROM version JOIN file ON file.id = version.file
             WHERE version.record IS NOT NULL
           UNION SELECT coalesce(revision.record, version.record), file.path FROM other said
             JOIN file ON file.id = said.file
             LEFT JOIN revision ON revision.iri = said.object
             LEFT JOIN repeated_state state ON state.iri = said.object
             LEFT JOIN version ON version.iri = state.version
             WHERE said.predicate = 'cascade:repeatsState'`,
        )
        .all()
        .filter((row) => paths.has(String(row["path"])))
        .map((row) => String(row["record"])),
    );
  for (const [download, when] of IMPORTS) {
    const before = new Set(await files.list(""));
    const { took } = await imported(download, when);
    const added = new Set(
      (await files.list("")).filter((path) => !before.has(path)),
    );
    assert.equal(took.records, recordsIn(added).size, download);
  }
});

test("files the store holds already, given again, work out nothing", async () => {
  const { index, imported } = await priyasPod();
  await imported("x-e2/apple_health_export", "2025-03-29T18:45:04Z");
  await imported("kestrel-harbor-health-summary.xml", "2025-04-03T09:20:04Z");
  const held = index.store.db.prepare("SELECT path FROM file").all();
  const took = await index.take(held.map((row) => String(row["path"])));
  assert.deepEqual([took.files, took.records], [0, 0]);
});
