import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { loadHospital } from "@the-cascade-protocol/sandbox/node";
import {
  type Exported,
  type ImportAnswer,
  openPod,
  type Pod,
  type Pull,
  pullFiles,
} from "cascade-runtime";
import { importClaimingEveryProfile } from "./claiming.js";
import { pulled } from "./hospitals.js";
import { syntheticPull } from "./import-bench.js";
import { pinClock } from "./perf-clock.js";
import { folderFingerprint } from "./perf-fingerprint.js";
import { openedAt } from "./perf-job.js";
import {
  APP,
  openWithSession,
  refusal,
  subjectSession,
  written,
} from "./writing.js";

// `pullFiles` saves a pull as files, which `pod.look()` and `session.import()` take as they take an export. Pulls from two
// hospitals land in one pod, where the matcher joins the records both hold (M14), and a pull the pod holds is not
// filed again (A1).

const HYPERTENSION = "http://snomed.info/id/59621000";

/** The SHA-256 of every file under the folder, by its path in it. */
async function hashed(folder: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(
      path.slice(folder.length),
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
    );
  }
  return files;
}

/** A clock stopped at the time, whose milliseconds end in zeros, as a stored `xsd:dateTime` drops them. */
const stopped = (time: string) => ({ now: () => new Date(time) });

let north: Pull;
let south: Pull;
before(async () => {
  north = (
    await pulled(
      await loadHospital("cascade-north"),
      "pt-1001",
      stopped("2026-10-07T08:04:46.170Z"),
    )
  ).pull;
  south = (
    await pulled(
      await loadHospital("cascade-south"),
      "s-48213",
      stopped("2026-10-07T08:05:00.000Z"),
    )
  ).pull;
});

describe("Looking into a pull · pod.look()", () => {
  it("returns one source for a pull's files: the hospital's name, its FHIR base as `server`, and when it was retrieved", async () => {
    const pod = await openPod();
    const looked = await pod.look(pullFiles(north, "north"));
    await pod.close();
    assert.deepEqual(
      looked.map(({ name, server, received }) => ({ name, server, received })),
      [
        {
          name: north.source,
          server: north.fhirBase,
          received: [north.retrievedAt],
        },
      ],
    );
  });
});

describe("Importing one person's pulls from two hospitals · session.import()", () => {
  let pod: Pod;
  let folder: string;
  const refused: (string | undefined)[] = [];

  before(async () => {
    pod = await openPod(undefined, { app: APP });
    for (const [one, name] of [
      [north, "north"],
      [south, "south"],
    ] as const)
      refused.push(
        refusal(await importClaimingEveryProfile(pod, pullFiles(one, name))),
      );
    folder = await mkdtemp(join(tmpdir(), "pull-"));
  });

  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("refuses neither", () => {
    assert.deepEqual(refused, [undefined, undefined]);
  });

  it("joins a condition both hospitals hold into one entry of two records", () => {
    const { items } = pod.store.entries({
      kind: "condition",
      limit: 500,
      fields: ["codes", "sources"],
    });
    assert.deepEqual(
      items
        .filter(({ codes }) => codes?.includes(HYPERTENSION))
        .map(({ sources }) => sources),
      [2],
    );
  });

  it("files nothing for a pull it holds, imported again from a folder it was saved to", async () => {
    for (const [path, bytes] of pullFiles(north, "north")) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFile(join(folder, path), bytes);
    }
    const again = await (
      await subjectSession(pod)
    ).import(join(folder, "north"));
    assert.deepEqual(
      [refusal(again), written(again).wrote, written(again).activity],
      [undefined, [], undefined],
    );
  });
});

/**
 * A person may hold a pull's Bundle as one file, or its resources as NDJSON, saved from a portal. The Bundle's `fullUrl`s
 * name the server, so its records are named as the pull's are; NDJSON names none, so the runtime names its records
 * by the file.
 */
describe("Importing a FHIR Bundle or NDJSON file a person saved · session.import()", () => {
  const encoder = new TextEncoder();
  const recordsOf = async (files: Map<string, Uint8Array> | Exported) => {
    const { pod, session } = await openWithSession();
    const { activity } = written(await session.import(files, { match: false }));
    const records = (pod.store.import(activity ?? "")?.records ?? []).map(
      ({ record }) => record,
    );
    await pod.close();
    return records.sort();
  };
  let pulledRecords: string[];
  before(async () => {
    pulledRecords = await recordsOf(new Map(pullFiles(north, "north")));
  });

  it("names each record of a Bundle file as the pull of the server its `fullUrl`s name does", async () => {
    const file = encoder.encode(JSON.stringify(north.bundle));
    assert.ok(pulledRecords.length > 5, "the pull brought too few records");
    assert.deepEqual(
      await recordsOf(new Map([["north.json", file]])),
      pulledRecords,
    );
  });

  it("hands the importer the source's name and when the file was received, refusing a time that is none", async () => {
    const file = new Map([
      ["north.json", encoder.encode(JSON.stringify(north.bundle))],
    ]);
    const { pod, session } = await openWithSession();
    const refused = [];
    for (const receivedAt of ["2026-10-06", "2026-02-30T00:00:00Z"])
      refused.push(
        refusal(
          await session.import(file, {
            match: false,
            sourceName: "Cascade North Portal",
            receivedAt,
          }),
        )?.replace(/^.*?: /, ""),
      );
    await pod.close();
    assert.equal(refused.length, 2);
    assert.match(refused[0] ?? "", /a time in UTC/);
    assert.equal(refused[1], "receivedAt is not a time in UTC");
  });

  it("brings in as many records from an NDJSON file of the same resources, named by the file", async () => {
    const lines = north.bundle.entry.map(({ resource }) =>
      JSON.stringify(resource),
    );
    const records = await recordsOf(
      new Map([["north.ndjson", encoder.encode(`${lines.join("\n")}\n`)]]),
    );
    assert.equal(records.length, pulledRecords.length);
    assert.deepEqual(
      records.filter((record) => pulledRecords.includes(record)),
      [],
    );
  });
});

describe("Importing again a pull a pod in a folder holds, after the pod is opened again · session.import()", () => {
  let kept: string;
  let filesBefore: Map<string, string>;
  let filesAfter: Map<string, string>;
  let again: ImportAnswer;

  before(async () => {
    kept = await mkdtemp(join(tmpdir(), "pull-kept-"));
    const first = await openPod(kept, { app: APP });
    await importClaimingEveryProfile(first, pullFiles(north, "north"));
    await first.close();
    filesBefore = await hashed(kept);
    const { pod: reopened, session } = await openWithSession(kept);
    again = await session.import(pullFiles(north, "north"));
    await reopened.close();
    filesAfter = await hashed(kept);
  });

  after(() => rm(kept, { recursive: true, force: true }));

  it("files no activity and runs no matcher", () => {
    assert.deepEqual(
      [
        refusal(again),
        written(again).wrote,
        written(again).activity,
        written(again).matched,
      ],
      [undefined, [], undefined, undefined],
    );
  });

  it("leaves every file of the pod's folder as it was but for the one archive its audit record is kept in and the manifest that lists it", () => {
    assert.ok(filesBefore.size > 0, "the pod's folder holds no file");
    const slashed = (paths: Iterable<string>) =>
      [...paths].map((path) => path.replaceAll("\\", "/"));
    assert.deepEqual(
      slashed([...filesBefore.keys()].filter((path) => !filesAfter.has(path))),
      [],
    );
    assert.deepEqual(
      slashed(
        [...filesBefore]
          .filter(([path, hash]) => filesAfter.get(path) !== hash)
          .map(([path]) => path),
      ),
      ["/manifest.ttl"],
    );
    const [archive, ...others] = slashed(
      [...filesAfter.keys()].filter((path) => !filesBefore.has(path)),
    );
    assert.match(archive ?? "", /^\/archives\/[0-9a-f]+\.zip$/);
    assert.deepEqual(others, []);
  });
});

describe("Importing the same record twice in a process whose clock is pinned · session.import()", () => {
  it("writes the same pod both times, which a clock left running does not", async () => {
    const folder = await mkdtemp(join(tmpdir(), "pinned-"));
    try {
      const imported = async (name: string) => {
        const pod = await openedAt(join(folder, name, "pod"), false);
        // Not matched: a matcher run after the About would hash the About's random blank-node labels into its
        // snapshot's set hash, which the fingerprint's mask does not see.
        const session = await subjectSession(pod);
        const { unclaimedProfiles } = written(
          await session.import(syntheticPull(20), { match: false }),
        );
        for (const profile of unclaimedProfiles)
          written(
            await session.write.judge({
              id: "urn:uuid:7b1d3c52-9e04-4a6f-8c21-d5f0a3e84b17",
              verdict: "about",
              subject: pod.refs.of(pod.subject) ?? pod.subject,
              members: [pod.refs.of(profile) ?? profile],
            }),
          );
        await pod.close();
        return folderFingerprint(join(folder, name, "pod"));
      };
      const pinnedRun = async (name: string) => {
        const unpin = pinClock();
        try {
          return await imported(name);
        } finally {
          unpin();
        }
      };
      const a = await pinnedRun("pinned-1");
      const b = await pinnedRun("pinned-2");
      assert.ok(a.files > 20, "too few files written");
      assert.deepEqual(a, b);
      const running = await imported("running-1");
      assert.notEqual((await imported("running-2")).sha256, running.sha256);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
