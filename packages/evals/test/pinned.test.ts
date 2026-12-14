import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { configureTables, openPod, pullFiles } from "cascade-runtime";
import type { Prepared } from "../src/cases.js";
import {
  askerOf,
  checkKept,
  cloneAt,
  type Environment,
  PINNABLE,
  pinnedPod,
  resolvePins,
  runtimeRoot,
} from "../src/pinned.js";
import { mcpServer } from "../src/pod-client.js";

const BASE = "https://fhir.example-hospital.invalid/r4";

/** A pull of one allergy of one patient, as an app saves it. */
const PULL = {
  fhirBase: BASE,
  patient: "p1",
  source: "Example Hospital",
  retrievedAt: "2026-11-01T09:00:00Z",
  bundle: {
    resourceType: "Bundle",
    type: "collection",
    timestamp: "2026-11-01T09:00:00Z",
    entry: [
      {
        fullUrl: `${BASE}/AllergyIntolerance/a1`,
        resource: {
          resourceType: "AllergyIntolerance",
          id: "a1",
          code: { text: "Peanuts" },
          patient: { reference: "Patient/p1" },
        },
      },
    ],
  },
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/**
 * A config's `pins` names a commit for each repository the pod arm depends on, so an eval can be run again on the code of
 * an earlier day. The pinned runtime is cloned and built apart, and everything it does runs in its own checkout.
 * `cloneAt()` clones `source`, the folder or address of a repository, into `folder/name` at `pin`.
 */
describe("Running the pod arm at pinned commits · resolvePins(), cloneAt(), checkKept(), pinnedPod(), askerOf()", () => {
  let root: string;
  let source: string;
  let commit: string;

  /** A repository of one commit, which `cloneAt` and `checkKept` clone into folders of their own beside it. */
  before(async () => {
    root = await mkdtemp(join(tmpdir(), "cascade-evals-clone-"));
    source = join(root, "source");
    await mkdir(source);
    git(source, "init", "--quiet");
    await writeFile(join(source, "a.txt"), "a\n");
    git(source, "add", "a.txt");
    git(
      source,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "--quiet",
      "-m",
      "a",
    );
    commit = git(source, "rev-parse", "HEAD");
  });

  after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

  describe("resolvePins(pins)", () => {
    it("returns each repository's pin", () => {
      const pins = Object.fromEntries(
        Object.keys(PINNABLE).map((name, at) => [name, `abc123${at}`]),
      );
      assert.deepEqual(resolvePins(pins), pins);
    });

    it("refuses pins that leave out cascade-runtime-js", () => {
      assert.throws(
        () => resolvePins({ "cascade-vocabulary": "f1ab8ed" }),
        /pins cascade-runtime-js/,
      );
    });

    it("refuses a repository that no run pins, naming it", () => {
      assert.throws(
        () =>
          resolvePins({
            "cascade-runtime-js": "bdd39e5",
            "cascade-site": "abc1234",
          }),
        /cascade-site is no repository a run pins/,
      );
    });
  });

  describe("cloneAt(folder, name, source, pin)", () => {
    it("turns `core.longpaths` on in the clone, so a file whose path passes 260 characters on Windows is checked out", () => {
      cloneAt(root, "cloned", source, commit);
      assert.equal(
        git(
          join(root, "cloned"),
          "config",
          "--local",
          "--get",
          "core.longpaths",
        ),
        "true",
      );
    });
  });

  describe("checkKept(folder, commits)", () => {
    let longpaths: string;
    let thrown: Error | undefined;
    let head: string;

    before(async () => {
      const kept = join(root, "kept");
      cloneAt(root, "kept", source, commit);
      git(kept, "config", "--local", "--unset", "core.longpaths");
      checkKept(root, { kept: commit });
      longpaths = git(kept, "config", "--local", "--get", "core.longpaths");
      await writeFile(join(kept, "a.txt"), "changed\n");
      try {
        checkKept(root, { kept: commit });
      } catch (error) {
        thrown = error as Error;
      }
      head = git(kept, "rev-parse", "HEAD");
    });

    it("turns `core.longpaths` back on in a kept clone that lost it", () => {
      assert.equal(longpaths, "true");
    });

    it("refuses a kept clone whose files were changed, naming it", () => {
      assert.match(thrown?.message ?? "", /pinned clone .*kept is no longer/);
    });

    it("leaves the changed clone at its commit", () => {
      assert.equal(head, commit);
    });
  });

  describe("pinnedPod(environment, command, pod, questions)", () => {
    it("runs the pinned runtime in its own checkout, whatever folder the harness runs in", async () => {
      const root = await mkdtemp(join(tmpdir(), "cascade-evals-pinned-"));
      try {
        const index = join(
          root,
          "packages",
          "cascade-runtime",
          "dist",
          "src",
          "index.js",
        );
        await mkdir(dirname(index), { recursive: true });
        // A stand-in for an older runtime build: its pod's store gives the folder it runs in as its one fact.
        await writeFile(
          index,
          [
            "export const configureTables = () => undefined;",
            "export const openPod = async () => ({ store: { allFacts: () => [process.cwd()], personFacts: () => [] }, close: async () => undefined });",
            "",
          ].join("\n"),
        );
        await mkdir(join(dirname(index), "node"), { recursive: true });
        await writeFile(
          join(dirname(index), "node", "store.js"),
          "export const keptStore = {};",
        );
        const read = pinnedPod(
          { runtime: index } as Environment,
          "facts",
          join(root, "pod"),
          [],
        );
        assert.deepEqual(read, { facts: [root], person: [] });
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    });
  });

  describe("given the current build as the pinned one (`pinned.mjs build`)", () => {
    let built: { records: number; refused?: string }[];
    let facts: number;
    let refusedWrites: unknown[];

    before(async () => {
      const folder = join(root, "download");
      for (const [name, bytes] of pullFiles(PULL, "pull")) {
        await mkdir(dirname(join(folder, name)), { recursive: true });
        await writeFile(join(folder, name), bytes);
      }
      // Else the open's background check of the feeds writes into `.tables` after `after` has removed it.
      configureTables({ checkOnOpen: false });
      const index = fileURLToPath(import.meta.resolve("cascade-runtime"));
      const environment = { runtime: index } as Environment;
      const pod = join(root, "built-pod");
      built = pinnedPod(environment, "build", pod, [
        "Tamsin Vale",
        join(folder, "pull"),
      ]) as typeof built;
      facts = (pinnedPod(environment, "facts", pod, []) as { facts: unknown[] })
        .facts.length;
      const opened = await openPod(pod);
      try {
        refusedWrites = opened.store
          .audit()
          .items.filter(({ outcome }) => outcome === "refused");
      } finally {
        await opened.close();
      }
    });

    it("brings the download in and holds its facts", () => {
      assert.deepEqual(
        built.map(({ refused }) => refused),
        [undefined],
      );
      assert.ok(built[0]!.records > 0);
      assert.ok(facts > 0);
    });

    it("leaves no refused write in the pod's audit: it tells this build from one that takes `claimProfiles` without trying the key", () => {
      assert.deepEqual(refusedWrites, []);
    });
  });

  describe("mcpServer({ mcp, pods })", () => {
    const mcp = join(
      "C:",
      "pinned",
      "cascade-runtime-js",
      "packages",
      "mcp",
      "dist",
      "src",
      "cli.js",
    );

    it("returns a server that runs in the pinned runtime's own checkout", () => {
      assert.equal(
        mcpServer({ mcp, pods: "pods" }).cwd,
        join("C:", "pinned", "cascade-runtime-js"),
      );
      assert.equal(
        runtimeRoot(mcp),
        join("C:", "pinned", "cascade-runtime-js"),
      );
    });

    it("returns a server with no folder of its own for the harness's own `cascade-mcp`, so it runs where the harness does", () => {
      assert.equal("cwd" in mcpServer({ pods: "pods" }), false);
    });
  });

  describe("given a pinned run (`askerOf()`)", () => {
    let starts: number;
    let command: string;
    let reader: Awaited<ReturnType<typeof askerOf>>;
    const fact = {
      entry: "x",
      field: "f",
      value: "v",
      record: "r",
      version: "v1",
      lead: true,
    };

    before(async () => {
      starts = 0;
      reader = await askerOf(
        { runtime: "built/runtime", pods: "pods", pod: "p" } as Prepared,
        ((_env, asked) => {
          starts += 1;
          command = asked;
          return { facts: [fact], person: [] };
        }) as typeof pinnedPod,
      );
    });

    it("reads the pinned runtime's store facts in one start of it", () => {
      assert.equal(starts, 1);
      assert.equal(command, "facts");
    });

    it("gives the facts and the person the pinned runtime returned", async () => {
      assert.deepEqual(await reader.facts(), [fact]);
      assert.deepEqual(await reader.person(), []);
    });
  });
});
