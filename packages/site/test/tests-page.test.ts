import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { before, describe, it } from "node:test";
import { suitesOf } from "../src/hub/tests.js";
import { NODE, PYTEST } from "./runner-reports.js";
import { readPage } from "./page.js";
import {
  barOf,
  casesOf,
  CTRF_NAME,
  CTRF_REPORT,
  CTRF_SUITE,
  timedCtrf,
  ctrfOf,
  levelsOf,
  OTHER_RUN,
  PATH,
  pageOf,
  pageWith,
  partOf,
  R,
  RUN,
  suite,
  text,
  V,
  VOCABULARY,
} from "./tests-page.js";

/**
 * The site shows the newest run on `main` of each repository whose tests it lists, a page for each at
 * `conformance/tests/<repository>/`. A suite whose report is missing or cannot be read still gets its page, which says so.
 */
describe("A page of test results for each repository · testsSection", () => {
  describe("testsSection.build(ctx)", () => {
    const NAMES = ["one", "two", "three"];
    let built: Awaited<ReturnType<typeof pageWith>>;

    before(async () => {
      built = await pageWith(
        {},
        NAMES.map((name, at) => ({
          suite: suite(`someone/${name}`, "node:test"),
          ...(at === 2
            ? {}
            : {
                run: {
                  ...RUN,
                  report: NODE,
                  url: `https://github.com/someone/${name}/actions/runs/7`,
                },
              }),
        })),
      );
    });

    it("writes each suite's page at `conformance/tests/<repository's name>/index.html`", () => {
      for (const name of NAMES)
        assert.ok(built.tree.has(pageOf(name)), `${name}'s page is written`);
    });

    it("lists each suite's page on the front page", () => {
      const front = new TextDecoder().decode(built.tree.get("index.html"));
      for (const name of [R, V, ...NAMES])
        assert.ok(
          front.includes(`href="conformance/tests/${name}/"`),
          `the front page links ${name}'s page`,
        );
    });
  });

  describe("with a run's report", () => {
    let built: Awaited<ReturnType<typeof pageWith>>;

    before(async () => {
      built = await pageWith({
        runtime: { report: NODE, ...RUN },
        vocabulary: { report: PYTEST, ...OTHER_RUN },
      });
    });

    it("links the run", () => {
      assert.ok(built.page.hrefs.includes(RUN.url));
      assert.ok(built.page.hrefs.includes(OTHER_RUN.url));
    });
  });

  describe("with skipped cases", () => {
    const SKIPS = `<?xml version="1.0"?><testsuites name="pytest tests"><testsuite name="pytest"><testcase classname="tests.test_a" name="test_message"><skipped type="pytest.skip" message="no cascade-vocabulary checkout &amp; so on"/></testcase><testcase classname="tests.test_a" name="test_text"><skipped type="pytest.skip">only in the text</skipped></testcase><testcase classname="tests.test_a" name="test_bare"><skipped/></testcase></testsuite></testsuites>`;

    it("gives each reason as the CTRF entry's message: the message, else the element's text, else none", async () => {
      const { tree } = await pageWith({
        vocabulary: { report: SKIPS, ...OTHER_RUN },
      });
      assert.deepEqual(
        ctrfOf(tree, V).results.tests.map(({ name, status, message }) => [
          name,
          status,
          message,
        ]),
        [
          ["test_message", "skipped", "no cascade-vocabulary checkout & so on"],
          ["test_text", "skipped", "only in the text"],
          ["test_bare", "skipped", undefined],
        ],
      );
    });
  });

  describe("with a report that is not XML", () => {
    it("says the report cannot be read, beside a link to the run", async () => {
      const { markup } = await pageWith({
        runtime: { report: "not xml at all", ...RUN },
      });
      const part = partOf(markup, R);
      assert.match(text(part), /the report of that run cannot be read/);
      assert.ok(readPage(part, PATH).hrefs.includes(RUN.url));
    });
  });

  describe("with a suite whose report is CTRF", () => {
    const barFor = async (report: string) =>
      barOf(
        (await pageWith({}, [{ suite: CTRF_SUITE, run: { ...RUN, report } }]))
          .markup,
        CTRF_NAME,
      );

    it("shows each case's time and, with no start and stop, their sum as the run time", async () => {
      const report = timedCtrf([2500, 40]);
      const { markup } = await pageWith({}, [
        { suite: CTRF_SUITE, run: { ...RUN, report } },
      ]);
      assert.deepEqual(
        casesOf(markup, CTRF_NAME)
          .map(([name, , time]) => [name, time])
          .sort(),
        [
          ["example-0001", "2.50 s"],
          ["example-0002", "40 ms"],
        ],
      );
      assert.match((await barFor(report)).said, /2.54 s/);
    });

    it("shows the producer's run time in the bar, not the sum of its cases, when it gives start and stop", async () => {
      const { said } = await barFor(timedCtrf([2500, 40], 1000, 9000));
      assert.match(said, /8.00 s/);
    });

    it("shows its cases under the levels the report names", async () => {
      const { markup } = await pageWith({}, [
        { suite: CTRF_SUITE, run: { ...RUN, report: CTRF_REPORT } },
      ]);
      const levels = levelsOf(markup, CTRF_NAME).join("\n");
      assert.match(levels, /synthetic adapter fixture cases/);
      assert.match(levels, /with engine on native/);
      assert.deepEqual(
        casesOf(markup, CTRF_NAME).map(([name, result]) => [name, result]),
        [
          ["example-0001", "failed"],
          ["example-0003", "passed"],
        ],
      );
      assert.ok(
        readPage(partOf(markup, CTRF_NAME), PATH).hrefs.includes(
          `https://github.com/the-cascade-protocol/cascade-bridge-adapter-fhir-r4/blob/${RUN.commit}/fixtures/manifest.ttl#L42`,
        ),
      );
    });
  });
});

/**
 * `packages/site/test-suites.json` lists each repository whose tests get a page: where the site's build finds its newest report,
 * which runner wrote it, and in what order its packages are shown. `suitesOf()` reads the list and refuses an entry the
 * build could not use.
 */
describe("Listing the repositories whose tests are shown · suitesOf(), test-suites.json", () => {
  describe("suitesOf(list)", () => {
    it("keeps the test folder a suite names", () => {
      assert.deepEqual(
        suitesOf([{ ...VOCABULARY, tests: "host/test/" }]).map(
          (one) => one.tests,
        ),
        ["host/test/"],
      );
    });

    it("throws, naming the field, for a suite that lacks one", () => {
      assert.throws(
        () => suitesOf([{ ...VOCABULARY, artifact: undefined }]),
        /suite 1 of the list names no artifact/,
      );
    });

    it("throws for a runner it cannot read", () => {
      assert.throws(
        () => suitesOf([{ ...VOCABULARY, runner: "jest" }]),
        /names the runner jest, which is not one of node:test, pytest, vitest, nextest, ctrf/,
      );
    });

    it("throws for a repository that is not `owner/name`", () => {
      assert.throws(
        () => suitesOf([{ ...VOCABULARY, repository: "cascade-vocabulary" }]),
        /names the repository cascade-vocabulary, which is not owner\/name/,
      );
    });
  });
});

const checkedIn = (): ReturnType<typeof suitesOf> =>
  suitesOf(
    JSON.parse(
      readFileSync(new URL("../../test-suites.json", import.meta.url), "utf8"),
    ),
  );

/**
 * The list as it is in the repository, which the site's build reads to find each repository's newest report: a refusal here
 * would stop the site from building.
 */
describe("The suite list as checked in · test-suites.json", () => {
  describe("suitesOf(list)", () => {
    it("reads the checked-in list without a refusal, the runtime's suite in it", () => {
      const listed = checkedIn();
      assert.ok(
        listed.some(
          (one) => one.repository === "the-cascade-protocol/cascade-runtime-js",
        ),
      );
    });

    it("lists for the runtime's suite exactly the folders of `packages/`", () => {
      const runtime = checkedIn().find(
        (one) => one.repository === "the-cascade-protocol/cascade-runtime-js",
      );
      const folders = readdirSync(new URL("../../../", import.meta.url), {
        withFileTypes: true,
      })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      assert.deepEqual([...(runtime?.packages ?? [])].sort(), folders.sort());
    });
  });
});
