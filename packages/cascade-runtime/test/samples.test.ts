import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod, Refusal } from "cascade-runtime";
import { kitDownload, kitStory, replayKit } from "cascade-runtime/fixtures";
import {
  loadSample,
  sampleExport,
  samplePeople,
} from "cascade-runtime/samples";
import { removed } from "./settled.js";

// The made-up people the package carries: their exports, by the name of the download in their kit, and a pod made as
// theirs by performing their story. `cascade-runtime/samples` is how an app reaches them; `cascade-runtime/fixtures` is
// for tests.

let pods: string;
before(async () => {
  pods = await mkdtemp(join(tmpdir(), "samples-"));
});
after(() => removed(pods));

/** Whether `some` holds its items in the order `all` does. */
const inOrder = (some: readonly string[], all: readonly string[]) => {
  let at = 0;
  return some.every((each) => (at = all.indexOf(each, at)) !== -1);
};
const refusedFor = (reason: RegExp) => (error: unknown) =>
  error instanceof Refusal && reason.test(error.message);

describe("A kit's exports · kitDownload(kit, name)", () => {
  it("gives the path of an export: a folder for an Apple Health export, a file for a C-CDA document", async () => {
    assert.ok(
      (await readdir(await kitDownload("alex-rivera", "x-e12"))).includes(
        "apple_health_export",
      ),
    );
    assert.match(
      await readFile(
        await kitDownload(
          "priya-natarajan",
          "kestrel-harbor-health-summary.xml",
        ),
        "utf8",
      ),
      /<ClinicalDocument/,
    );
  });

  it("throws `Refusal`, naming the kits or the exports there are, for a name it does not have", async () => {
    await assert.rejects(
      kitDownload("no-such-kit", "x-e12"),
      refusedFor(/there are .*alex-rivera/),
    );
    await assert.rejects(
      kitDownload("alex-rivera", "x-e99"),
      refusedFor(/it has .*x-e12/),
    );
  });
});

describe("Replaying a kit's story into a folder · replayKit(kit, folder, { through })", () => {
  const at = () => join(pods, "alex-rivera");
  let steps: Awaited<ReturnType<typeof replayKit>>;
  let story: readonly string[];
  before(async () => {
    steps = await replayKit("alex-rivera", at(), { through: "E5" });
    story = (await kitStory("alex-rivera", { through: "E5" })).steps.map(
      ({ name }) => name,
    );
  });

  it("returns the steps it performed, in the story's order, from making the pod to the step named", () => {
    assert.deepEqual([steps[0]?.step, steps[0]?.kind], ["E1", "creation"]);
    assert.equal(steps.at(-1)?.step, "E5");
    assert.ok(
      inOrder(
        steps.map(({ step }) => step),
        story,
      ),
      JSON.stringify(steps),
    );
  });

  it(
    "builds a pod that `openPod` opens without matching it again",
    {
      todo: "opening it takes in reference table versions and runs the matcher, though the replay recorded it as opened with the app's tables",
    },
    async () => {
      const pod = await openPod(at());
      try {
        assert.equal(await pod.opened, undefined);
      } finally {
        await pod.close();
      }
    },
  );

  it("throws for a folder that already holds files, a kit it does not carry, or a step the story does not have", async () => {
    const empty = join(pods, "next");
    await assert.rejects(
      replayKit("alex-rivera", at()),
      /must be an empty or absent folder/,
    );
    await assert.rejects(replayKit("no-such-kit", empty), /alex-rivera/);
    await assert.rejects(
      replayKit("alex-rivera", empty, { through: "no such step" }),
      /no such step/,
    );
  });
});

describe("The sample people · samplePeople(), sampleExport(person, name)", () => {
  it("lists each person with their name and the kit's name of each download their story brings in, in order", async () => {
    const people = await samplePeople();
    assert.deepEqual(
      people.find(({ person }) => person === "alex-rivera"),
      {
        person: "alex-rivera",
        title: "Alex Rivera",
        exports: ["x-e2", "x-e4", "x-e6", "x-e10", "x-e12", "x-e15"],
      },
    );
    assert.deepEqual(
      people.find(({ person }) => person === "martin-okafor")?.exports,
      ["harbourline-2022", "st-columba-2024"],
    );
  });

  it("gives every person's every export a path that exists, no two the same", async () => {
    for (const { person, exports } of await samplePeople()) {
      const paths = await Promise.all(
        exports.map((name) => sampleExport(person, name)),
      );
      assert.equal(new Set(paths).size, paths.length, person);
      for (const path of paths) await stat(path);
    }
  });

  it("gives what `look` and `import` take: an Apple Health export's folder, a C-CDA file, a saved pull's folder", async () => {
    assert.ok(
      (await readdir(await sampleExport("alex-rivera", "x-e2"))).includes(
        "export.xml",
      ),
    );
    assert.match(
      await readFile(
        await sampleExport(
          "priya-natarajan",
          "kestrel-harbor-health-summary.xml",
        ),
        "utf8",
      ),
      /<ClinicalDocument/,
    );
    assert.ok(
      (
        await readdir(await sampleExport("martin-okafor", "harbourline-2022"))
      ).includes("bundle.json"),
    );
  });

  for (const [title, person, name, reason] of [
    [
      "a person it does not carry",
      "no-such-person",
      "x-e2",
      /no sample person no-such-person; there are .*alex-rivera/,
    ],
    [
      "a download the person does not have",
      "alex-rivera",
      "first export",
      /alex-rivera has no export first export; alex-rivera has x-e2, x-e4/,
    ],
    [
      "another person's download",
      "alex-rivera",
      "harbourline-2022",
      /has no export harbourline-2022/,
    ],
  ] as const)
    it(`throws \`Refusal\`, naming what there is, for ${title}`, async () => {
      await assert.rejects(sampleExport(person, name), refusedFor(reason));
    });
});

describe("Making a sample person's pod · loadSample(person, folder, { through })", () => {
  it(
    "makes the person's pod, performing their story through the step named, and returns the steps",
    {
      todo: "opening it takes in reference table versions and runs the matcher, though the replay recorded it as opened with the app's tables",
    },
    async () => {
      const at = join(pods, "samples", "alex-rivera");
      const steps = await loadSample("alex-rivera", at, { through: "J1" });
      assert.deepEqual(
        [steps[0]?.step, steps[0]?.kind, steps.at(-1)?.step],
        ["E1", "creation", "J1"],
      );
      const pod = await openPod(at);
      try {
        assert.equal(await pod.opened, undefined);
        assert.deepEqual(
          pod.store
            .entries({ kind: "allergy" })
            .items.map(({ name }) => name)
            .sort(),
          ["Codeine", "Latex", "Penicillin G", "Sulfamethoxazole"],
        );
      } finally {
        await pod.close();
      }
    },
  );

  it("throws `Refusal`, naming the people there are, for a person it does not carry, and writes nothing", async () => {
    const at = join(pods, "samples", "nobody");
    await assert.rejects(
      loadSample("no-such-person", at),
      refusedFor(/there are .*alex-rivera/),
    );
    await assert.rejects(stat(at), { code: "ENOENT" });
  });

  it("throws `Refusal`, naming the path as given, for a folder that holds anything, even only `.DS_Store`, or a file", async () => {
    const held = join(pods, "samples", "held");
    await mkdir(held, { recursive: true });
    await writeFile(join(held, ".DS_Store"), "");
    const file = join(pods, "samples", "a-file");
    await writeFile(file, "");
    for (const path of [held, file])
      await assert.rejects(
        loadSample("alex-rivera", path),
        (error) =>
          error instanceof Refusal &&
          error.message.includes(path) &&
          /empty or absent/.test(error.message),
      );
    assert.deepEqual(await readdir(held), [".DS_Store"]);
  });
});
