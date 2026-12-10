import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { archivedFiles } from "../src/archives.js";
import { snapshotFaults } from "../src/kit.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { cleosReplay, copied } from "./cleo.js";
import { packed } from "./zip.js";

// A kit's check reads the pod a replay left against N14: the last snapshot's set hash is the hash of the files of the
// set the pod holds. Cleo's replay is an import, an entry session and a matcher run.

const newStore = () => new OxigraphStore();
const bytes = (text: string) => new TextEncoder().encode(text);
const WRONG_HASH =
  "N14: the last snapshot's set hash is not the set hash of the files the pod lists of its set";

describe("Finding where a replayed pod's snapshots fail N14 · snapshotFaults()", () => {
  let faults: (
    changes: Record<string, Uint8Array | undefined>,
  ) => Promise<string[]>;
  let packedFaults: () => Promise<string[]>;
  let record: string;

  before(async () => {
    const { local, replayed } = await cleosReplay();
    faults = async (changes) =>
      snapshotFaults(
        { ...replayed, pod: await copied(replayed.pod, changes) },
        local.layout,
        newStore,
      );
    packedFaults = async () => {
      const { layout } = local;
      const host = await copied(replayed.pod);
      await packed(
        host,
        (await host.list("")).filter(
          (path) => layout.inSnapshotSet(path) && !layout.inStoredBytes(path),
        ),
      );
      return snapshotFaults(
        { ...replayed, pod: archivedFiles(host, layout) },
        layout,
        newStore,
      );
    };
    const first = replayed.steps
      .flatMap(({ wrote }) => wrote)
      .find((path) => path.startsWith("records/"));
    assert.ok(first !== undefined, "no step of the replay wrote a record");
    record = first;
  });

  it("finds no fault in the pod with every file of its set but the stored documents held in one archive", async () => {
    assert.deepEqual(await packedFaults(), []);
  });

  it("finds no fault for a `.DS_Store` and an `._` file beside the pod's files, which are no part of the set", async () => {
    assert.deepEqual(
      await faults({
        ".DS_Store": bytes("junk"),
        "records/._allergies.ttl": bytes("junk"),
      }),
      [],
    );
  });

  it("reports a file of the set missing from the pod, and the last set hash as wrong", async () => {
    assert.deepEqual(await faults({ [record]: undefined }), [
      WRONG_HASH,
      `N14: ${record}, of the set the snapshots hash, is missing from the pod`,
    ]);
  });

  it("reports the last set hash as wrong, and no file missing, for a file of the set whose bytes changed", async () => {
    const found = await faults({ [record]: bytes("# changed\n") });
    assert.ok(found.includes(WRONG_HASH), found.join("\n"));
    assert.deepEqual(
      found.filter((fault) => fault.includes("missing")),
      [],
    );
  });
});
