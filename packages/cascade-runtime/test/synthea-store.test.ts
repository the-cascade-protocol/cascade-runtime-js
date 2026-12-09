import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { keptStore } from "@cascade-runtime/pod-store/node";
import { openPod, type Pod } from "cascade-runtime";
import {
  atServer,
  inputOf,
  LARGE,
  loadDataset,
  oneMoreBundle,
  pullOf,
} from "./perf-report.js";

// The Synthea records (the ten-year one and the lifetime one) imported into a pod that keeps a store (#1124): what the
// skipped pull tests asked of them through the old questions, asked of the store's calls.

interface Entry {
  readonly name: string | null;
  readonly status: string | null;
  readonly date: string | null;
}
interface Page {
  readonly entries: readonly Entry[];
  readonly next?: string;
}
interface Count {
  readonly kind: string;
  readonly entries: number;
}

/** Every entry of a kind, page after page, as name, status and date: the fields that do not name the pod or the source. */
function entriesOf(pod: Pod, kind: string): string[] {
  const all: string[] = [];
  let cursor: string | undefined;
  do {
    const page = pod.store?.entries?.({
      kind,
      limit: 500,
      ...(cursor !== undefined && { cursor }),
    }) as Page;
    for (const { name, status, date } of page.entries)
      all.push(JSON.stringify([name, status, date]));
    cursor = page.next;
  } while (cursor !== undefined);
  return all.sort();
}

/** The number of entries of each kind the store counts. */
const counts = (pod: Pod): Map<string, number> =>
  new Map(
    (pod.store?.counts() as Count[]).map(({ kind, entries }) => [
      kind,
      entries,
    ]),
  );

describe("the ten-year Synthea record imported into a pod that keeps a store", () => {
  it("lists the person's three observations once the owner claims the profile the import names, and none when no profile is claimed", async () => {
    // A record about no one known to be the subject is in no entry; claimed, each observation is an entry of its own (A12).
    const data = await loadDataset("synthea-10y");
    const { entry } = data.bundle as {
      entry: { resource: { resourceType: string } }[];
    };
    const few = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        ...entry.filter(({ resource }) => resource.resourceType === "Patient"),
        ...entry
          .filter(({ resource }) => resource.resourceType === "Observation")
          .slice(0, 3),
      ],
    };
    const observations = async (claiming: boolean): Promise<number> => {
      const pod = await openPod(undefined, { store: keptStore });
      try {
        const imported = await pod.import(pullOf(data, few), {
          match: false,
          claimProfiles: (named) => (claiming ? named : []),
        });
        assert.equal(imported.refused, undefined, imported.refused);
        const kinds = counts(pod);
        return (kinds.get("lab-result") ?? 0) + (kinds.get("observation") ?? 0);
      } finally {
        await pod.close();
      }
    };
    assert.equal(await observations(false), 0);
    assert.equal(await observations(true), 3);
  });
});

describe("the lifetime Synthea record, whose Bundle names its entries urn:uuid:, imported as a hospital's pull is into a pod that keeps a store", () => {
  interface Source {
    entry: {
      fullUrl: string;
      resource: { resourceType: string; id: string };
    }[];
  }
  const BASE = "https://synthea.demo.invalid/fhir";
  /** The first 300 entries of the Bundle as the adapter commits it, with the urn:uuid: names it was generated with. */
  let generated: Source;
  before(async () => {
    const whole = JSON.parse(
      new TextDecoder().decode(
        gunzipSync(await readFile((await inputOf(LARGE)).path)),
      ),
    ) as Source;
    generated = { ...whole, entry: whole.entry.slice(0, 300) };
  });

  /** A pod that keeps a store, with the Bundle imported into it and its profiles claimed. */
  const podOf = async (bundle: object): Promise<Pod> => {
    const patient = generated.entry[0]!.resource.id;
    const pod = await openPod(undefined, { store: keptStore });
    const imported = await pod.import(
      pullOf(
        { fhirBase: BASE, patient } as Awaited<ReturnType<typeof loadDataset>>,
        bundle,
      ),
      { match: false, claimProfiles: (named) => named },
    );
    assert.equal(imported.refused, undefined, imported.refused);
    return pod;
  };

  describe("given it imported with its entries named at the server, then again with one entry more", () => {
    let pod: Pod;
    let wrote: number;
    before(async () => {
      const served = atServer(structuredClone(generated), BASE);
      pod = await podOf(served);
      const more = await pod.import(
        pullOf(
          {
            fhirBase: BASE,
            patient: generated.entry[0]!.resource.id,
          } as Awaited<ReturnType<typeof loadDataset>>,
          oneMoreBundle(served).bundle,
        ),
        { match: false, claimProfiles: (named) => named },
      );
      wrote = more.wrote.length;
    });
    after(() => pod.close());

    it("writes a handful of files for the entry more, where a record named from the document is named again whole", () => {
      assert.ok(wrote <= 12, `one entry more wrote ${String(wrote)} files`);
    });
  });

  describe("given it imported as it was generated, and with its entries named at the server", () => {
    let before_: Pod;
    let after_: Pod;
    before(async () => {
      before_ = await podOf(generated);
      after_ = await podOf(atServer(structuredClone(generated), BASE));
    });
    after(async () => {
      await before_.close();
      await after_.close();
    });

    it("counts as many entries of each kind either way, and some lab results", () => {
      const was = counts(before_);
      assert.ok((was.get("lab-result") ?? 0) > 0);
      assert.deepEqual(counts(after_), was);
    });

    it("lists the same lab results, immunizations and medications, by name, status and date, either way", () => {
      for (const kind of ["lab-result", "immunization", "medication"])
        assert.deepEqual(
          entriesOf(after_, kind),
          entriesOf(before_, kind),
          kind,
        );
    });
  });
});
