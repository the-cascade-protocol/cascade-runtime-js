import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { FolderPack } from "@cascade-runtime/runtime";
import { checkouts, findRoot } from "@cascade-runtime/runtime/node";
import { openPod, Refusal } from "cascade-runtime";
import {
  kitDownload,
  kitStory,
  replayKit,
  type KitHookStep,
} from "cascade-runtime/fixtures";
import {
  loadSample,
  sampleExport,
  samplePeople,
} from "cascade-runtime/samples";
// `samplesToPublish` throws outside a packed package; `samplesOf` is the body it hands the packed components to.
import { samplesOf } from "../src/node/samples.js";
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

  it("builds a pod that `openPod` opens without matching it again", async () => {
    const pod = await openPod(at());
    try {
      assert.equal(await pod.opened, undefined);
    } finally {
      await pod.close();
    }
  });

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

describe("Hooks around each step of a kit's replay · replayKit(kit, folder, { beforeStep, afterStep })", () => {
  /** The steps of sam-rivera's story the replay performs: the kit's own `reference` and `open` steps are left out. */
  const performed = async (through: string) =>
    (await kitStory("sam-rivera", { through })).steps.filter(
      ({ happened }) =>
        happened.kind !== "reference" && happened.kind !== "open",
    );

  it("calls both hooks once per step in the story's order, with the story's names and kinds, through the step named", async () => {
    const folder = join(pods, "hooked");
    const calls: string[] = [];
    const seen: { folder?: string; address?: string; subject?: string }[] = [];
    const steps = await replayKit("sam-rivera", folder, {
      through: "S6",
      beforeStep: async (step, pod) => {
        calls.push(`before ${step.name} ${step.kind}`);
        seen.push(pod);
      },
      afterStep: async (step, result, pod) => {
        calls.push(`after ${step.name} ${step.kind} ${result.step}`);
        seen.push(pod);
      },
    });
    const story = await performed("S6");
    assert.deepEqual(
      calls,
      story.flatMap(({ name, happened }) => [
        `before ${name} ${happened.kind}`,
        `after ${name} ${happened.kind} ${name}`,
      ]),
    );
    assert.deepEqual(
      steps.map(({ step }) => step),
      story.map(({ name }) => name),
    );
    assert.equal(story.at(-1)?.name, "S6");
    assert.ok(story.some(({ happened }) => happened.kind === "import"));
    const { person } = await kitStory("sam-rivera", { through: "S6" });
    for (const pod of seen)
      assert.deepEqual(pod, {
        folder,
        address: person.address,
        subject: person.subject,
      });
  });

  it("gives a step as `kitStory` lists it, with its kind, who did it, and for an import the download's path in the kit; and an after hook what the step wrote", async () => {
    const before: Record<string, KitHookStep> = {};
    const after: Record<string, readonly string[]> = {};
    await replayKit("sam-rivera", join(pods, "described"), {
      through: "S4",
      beforeStep: async (step) => {
        before[step.name] = step;
      },
      afterStep: async (step, result) => {
        after[step.name] = result.wrote;
      },
    });
    const told = (await kitStory("sam-rivera", { through: "S4" })).steps;
    for (const { name, when, happened } of told) {
      const given = before[name];
      if (given === undefined) continue;
      assert.deepEqual(
        [given.name, given.when, given.happened, given.kind],
        [name, when, happened, happened.kind],
      );
    }
    assert.deepEqual(
      Object.keys(before),
      told
        .filter(
          ({ happened }) => !["reference", "open"].includes(happened.kind),
        )
        .map(({ name }) => name),
    );
    assert.equal(before.pod?.by, undefined);
    assert.equal(before.S4?.by, "Alex");
    assert.match(before.S2?.download ?? "", /downloads\/x-s2\//);
    assert.equal(before.S4?.download, undefined);
    assert.ok((after.S2 ?? []).length > 0, JSON.stringify(after));
  });

  it("stops the replay at a hook that throws, naming the step and the hook, and leaves the pod as it stands", async () => {
    const folder = join(pods, "thrown");
    const after: string[] = [];
    const failure = new Error("the app's own work failed");
    await assert.rejects(
      replayKit("sam-rivera", folder, {
        through: "S6",
        afterStep: async (step) => {
          after.push(step.name);
          if (step.name === "S1") throw failure;
        },
      }),
      (error: Error) => {
        assert.match(
          error.message,
          /S1.*afterStep.*the app's own work failed/s,
        );
        assert.equal(error.cause, failure);
        return true;
      },
    );
    assert.equal(after.at(-1), "S1");
    assert.ok((await readdir(folder)).length > 0);
    await assert.rejects(
      replayKit("sam-rivera", join(pods, "thrown-before"), {
        through: "S6",
        beforeStep: async (step) => {
          if (step.name === "S1") throw new Error("not ready");
        },
      }),
      /S1.*beforeStep.*not ready/s,
    );
  });

  it("changes nothing of the replay when none is given or when they do nothing", async () => {
    const plain = await replayKit("sam-rivera", join(pods, "plain"), {
      through: "J1",
    });
    const quiet = await replayKit("sam-rivera", join(pods, "quiet"), {
      through: "J1",
      beforeStep: async () => {},
      afterStep: async () => {},
    });
    // An import's and a matcher run's random IDs name their files and records: the run-dependent names, nothing else.
    const unnamed = (text: string) =>
      text.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
        "<id>",
      );
    const told = (steps: typeof plain) =>
      steps.map(({ wrote, ...rest }) => ({
        ...rest,
        wrote: wrote.map(unnamed).sort(),
      }));
    assert.deepEqual(told(quiet), told(plain));
    const held = async (name: string) =>
      (await readdir(join(pods, name), { recursive: true }))
        .map(unnamed)
        // A file is in a folder of its name's first two characters: random too, for a matcher run's.
        .filter((path) => !/[\\/][0-9a-f]{2}$/.test(path))
        .map((path) =>
          path.replace(/[0-9a-f]{2}(?=[\\/]<id>\.ttl$)/, "<folder>"),
        )
        .sort();
    assert.deepEqual(await held("quiet"), await held("plain"));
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
  it("makes the person's pod, performing their story through the step named, and returns the steps", async () => {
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
  });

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

/** A site offers the kits' pods as samples a browser copies: each pod's files, their list and pack, and what a copy reads without the engine. */
describe("Publishing the kits' pods as samples · samplesToPublish({ kits })", () => {
  const components = () =>
    checkouts(findRoot(dirname(fileURLToPath(import.meta.url))));
  const vocabulary = async () => {
    const found = await components();
    return (await found.resolve(found.config.vocabulary)).folder;
  };
  let samples: Awaited<ReturnType<typeof samplesOf>>;
  before(async () => {
    samples = await samplesOf(
      { components: await components(), runtime: "copying" },
      { kits: ["tamsin-vale"], lookups: async () => undefined },
    );
  });

  it("returns the name and title of every kit the vocabulary carries, when one kit is asked for", async () => {
    const carried = (
      await readdir(join(await vocabulary(), "conformance"), {
        withFileTypes: true,
      })
    )
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name)
      .sort();
    assert.deepEqual([...samples.kits.keys()].sort(), carried);
    for (const title of samples.kits.values()) assert.ok(title.length > 0);
    assert.match(samples.kits.get("tamsin-vale") ?? "", /Tamsin/);
  });

  it("returns a kit's sample as the pod's files, a list of them and one pack of them, beside its `pod.json` and `lookups.json`", () => {
    const text = (path: string): string =>
      new TextDecoder().decode(samples.files.get(path));
    const POD = "tamsin-vale/pod/";
    const listed = JSON.parse(text(`${POD}files.json`)) as string[];
    assert.ok(listed.length > 0);
    assert.deepEqual(
      [...samples.files.keys()].sort(),
      [
        "tamsin-vale/lookups.json",
        "tamsin-vale/pod.json",
        "tamsin-vale/pod.pack.json",
        `${POD}files.json`,
        ...listed.map((path) => POD + path),
      ].sort(),
    );
    const pack = JSON.parse(text("tamsin-vale/pod.pack.json")) as FolderPack;
    assert.deepEqual(pack.paths, listed);
    assert.deepEqual(
      Object.keys({ ...pack.text, ...pack.base64 }).sort(),
      [...listed].sort(),
    );
  });

  it("throws `Refusal`, naming the kits there are, for a kit the vocabulary doesn't carry", async () => {
    await assert.rejects(
      samplesOf(
        { components: await components(), runtime: "copying" },
        { kits: ["no-such-kit"] },
      ),
      refusedFor(/there are .*alex-rivera/),
    );
  });

  it("throws a plain `Error`, naming the kit and the step, when a file the kit needs is missing", async () => {
    const whole = await components();
    const found = await whole.resolve(whole.config.vocabulary);
    const copy = join(pods, "lacking");
    await cp(found.folder, copy, {
      recursive: true,
      filter: (path) =>
        !/(^|[\\/])(\.[^\\/]+|node_modules)([\\/]|$)/.test(
          relative(found.folder, path),
        ),
    });
    await rm(
      join(
        copy,
        "conformance/tamsin-vale/scripted-input/tamsin/judgments/J1.ttl",
      ),
    );
    const lacking = {
      ...whole,
      resolve: async (component: Parameters<typeof whole.resolve>[0]) =>
        component === whole.config.vocabulary
          ? { ...found, folder: copy }
          : whole.resolve(component),
    };
    await assert.rejects(
      samplesOf(
        { components: lacking, runtime: "copying" },
        { kits: ["tamsin-vale"] },
      ),
      (error) =>
        error instanceof Error &&
        !(error instanceof Refusal) &&
        /tamsin-vale/.test(error.message) &&
        /J1/.test(error.message),
    );
  });
});
