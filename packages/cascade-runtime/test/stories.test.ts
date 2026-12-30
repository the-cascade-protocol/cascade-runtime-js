import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Story, StoryFinding } from "@the-cascade-protocol/sandbox";
import { loadHospital, loadStories } from "@the-cascade-protocol/sandbox/node";
import {
  findChanges,
  type LabChange,
  openPod,
  type Pod,
  type Pull,
  pullFiles,
  textRow,
} from "cascade-runtime";
import { kitDownload, replayKit } from "cascade-runtime/fixtures";
import { importClaimingEveryProfile } from "./claiming.js";
import { pulled } from "./hospitals.js";
import { settled } from "./settled.js";
import { APP, refusal } from "./writing.js";

// The sandbox's stories, each written to show the lab changes in its `findings`, pulled from the demo hospital and
// imported end to end: what `findChanges` gives of the pod is what the story says. The rules each change follows are
// tested one by one in `changes.test.ts`.

const day = (time: string | undefined) => (time ?? "").slice(0, 10);

const keyOf = ({ kind, medication, test }: StoryFinding) =>
  `${kind === "after start" ? "start" : "stop"}:${medication}:${test}`;

/** The pairs of records the matcher's standing judgments join, by the kind of their entry: a result by either of its words. */
function pairsOf(pod: Pod): Record<string, number> {
  const pairs: Record<string, number> = {};
  const { items, next } = pod.store.entries({
    limit: 500,
    fields: ["kind"],
    include: ["judgments"],
  });
  assert.equal(next, undefined);
  const judgments = new Map(
    items.flatMap(({ kind, judgments: named }) =>
      (named ?? []).flatMap(({ judgments: each }) =>
        each.map(({ id, members }) => [id, { kind, members }] as const),
      ),
    ),
  );
  for (const { kind, members } of judgments.values()) {
    const word =
      kind === "lab-result" || kind === "observation" ? "result" : String(kind);
    const count = members?.length ?? 0;
    pairs[word] = (pairs[word] ?? 0) + (count * (count - 1)) / 2;
  }
  return pairs;
}

let stories: Story[];
let north: Awaited<ReturnType<typeof loadHospital>>;
const pulls = new Map<string, Promise<Pull>>();

/** A story patient's pull from the demo hospital, made once. */
function pullOf(patient: string): Promise<Pull> {
  let pull = pulls.get(patient);
  if (pull === undefined) {
    pull = pulled(north, patient).then((made) => made.pull);
    pulls.set(patient, pull);
  }
  return pull;
}

before(async () => {
  stories = await loadStories();
  north = await loadHospital("cascade-north");
});

describe("Finding each story's lab changes in its pull, imported · findChanges()", () => {
  const pods: Pod[] = [];
  const found = new Map<string, LabChange[]>();

  /** The lab change a story was written to show, as `findChanges` returns it. */
  const returned = (story: Story, gold: StoryFinding): LabChange => {
    const change = found
      .get(story.patient)!
      .find((each) => each.key === keyOf(gold));
    assert.ok(change, `${story.patient}: ${keyOf(gold)}`);
    return change;
  };

  before(async () => {
    for (const { patient } of stories) {
      const pod = await openPod(undefined, { app: APP });
      pods.push(pod);
      const imported = await importClaimingEveryProfile(
        pod,
        pullFiles(await pullOf(patient), "north"),
      );
      assert.equal(refusal(imported), undefined, patient);
      found.set(patient, await findChanges(pod, { limit: 20 }));
    }
  });

  after(() => Promise.all(pods.map((pod) => pod.close())));

  it("returns exactly the lab changes each story was written to show, and none for a story written to show none", () => {
    assert.deepEqual(
      stories.map(({ patient }) => [
        patient,
        found
          .get(patient)!
          .map(({ key }) => key)
          .sort(),
      ]),
      stories.map(({ patient, findings }) => [
        patient,
        findings.map(keyOf).sort(),
      ]),
    );
  });

  it("gives each change the kind, medication, day, test, direction and unit the story states", () => {
    for (const story of stories)
      for (const gold of story.findings) {
        const change = returned(story, gold);
        assert.deepEqual(
          {
            kind: change.kind,
            medication: change.medication.notation,
            date: change.medication.date,
            test: change.test.notation,
            direction: change.direction,
            unit: change.unit,
          },
          {
            kind: gold.kind,
            medication: gold.medication,
            date: gold.date,
            test: gold.test,
            direction: gold.direction,
            unit: gold.unit,
          },
          keyOf(gold),
        );
      }
  });

  it("gives each change, before and after, the results the story lists, by day and value", () => {
    for (const story of stories)
      for (const gold of story.findings)
        for (const side of ["before", "after"] as const)
          assert.deepEqual(
            returned(story, gold)
              .rows[side].map(textRow)
              .map((row) => ({
                date: day(row.taken),
                value: Number(row.value),
              })),
            gold[side],
            `${story.patient} ${side}`,
          );
  });
});

describe("Finding a story's lab change in its pull and its C-CDA document, imported into one pod · findChanges()", () => {
  let story: Story;
  let pod: Pod;

  before(async () => {
    story = stories.find(({ ccdaFile }) => ccdaFile !== undefined)!;
    pod = await openPod(undefined, { app: APP });
    for (const files of [
      pullFiles(await pullOf(story.patient), "n"),
      story.ccdaFile!,
    ]) {
      const imported = await importClaimingEveryProfile(pod, files);
      assert.equal(refusal(imported), undefined);
    }
  });

  after(() => pod.close());

  it("joins each lab result and medication of the two sources into one entry of two records", () => {
    for (const kind of ["lab-result", "medication"]) {
      const { items } = pod.store.entries({
        kind,
        limit: 500,
        fields: ["sources"],
      });
      assert.ok(items.length > 0, kind);
      assert.deepEqual(
        items.filter(({ sources }) => sources !== 2).map(({ name }) => name),
        [],
        kind,
      );
    }
  });

  it("pairs as many records as when each C-CDA result was a lab result whatever its source said", () => {
    assert.deepEqual(pairsOf(pod), { result: 6, medication: 1 });
  });

  it("gives the story's one lab change, each result counted once", async () => {
    assert.deepEqual(
      (await findChanges(pod)).map((change) => ({
        key: change.key,
        before: change.before.count,
        after: change.after.count,
      })),
      story.findings.map((gold) => ({
        key: keyOf(gold),
        before: gold.before.length,
        after: gold.after.length,
      })),
    );
  });
});

describe("Matching the records of a person's FHIR and C-CDA downloads from two hospitals", () => {
  it("pairs as many records as when each C-CDA result was a lab result whatever its source said", async () => {
    const pod = await openPod(undefined, { app: APP });
    try {
      const download = (name: string) => kitDownload("priya-natarajan", name);
      for (const files of [
        join(await download("x-e2"), "apple_health_export"),
        join(await download("x-e8"), "apple_health_export"),
        await download("kestrel-harbor-health-summary.xml"),
        await download("kestrel-harbor-health-summary-2.xml"),
        await download("kestrel-harbor-health-summary-3.xml"),
        await download("fernhill-family-clinic-summary.xml"),
        await download("fernhill-family-clinic-summary-3.xml"),
      ])
        assert.equal(
          refusal(await importClaimingEveryProfile(pod, files)),
          undefined,
        );
      assert.deepEqual(pairsOf(pod), { allergy: 2, condition: 1, result: 2 });
    } finally {
      await pod.close();
    }
  });
});

describe("Finding the lab change of a kit replayed from two saved pulls · replayKit(), findChanges()", () => {
  let folder: string;
  let pod: Pod;

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "stories-"));
    await replayKit("tamsin-vale", join(folder, "tamsin-vale"));
    pod = await openPod(join(folder, "tamsin-vale"));
  });

  after(async () => {
    await pod.close();
    await settled(folder);
    await rm(folder, { recursive: true, force: true });
  });

  it("gives tamsin-vale's pod the lab change of the story its pulls were saved from", async () => {
    const story = stories.find(({ pulls: saved }) => saved?.length)!;
    assert.deepEqual(
      (await findChanges(pod)).map(({ key, direction }) => ({
        key,
        direction,
      })),
      story.findings.map((gold) => ({
        key: keyOf(gold),
        direction: gold.direction,
      })),
    );
  });
});
