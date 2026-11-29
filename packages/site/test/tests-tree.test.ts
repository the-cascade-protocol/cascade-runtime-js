import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import type { Suite } from "../src/hub/context.js";
import { described, FILE, leafOf, report } from "./report.js";
import { NODE, PYTEST, VITEST } from "./runner-reports.js";
import {
  barOf,
  casesOf,
  DESCRIBED,
  FOUR_PACKAGES,
  GROUPED,
  groupedWith,
  levelsOf,
  OTHER_RUN,
  packagesOf,
  pageWith,
  partOf,
  pod,
  R,
  RUN,
  RUNTIME,
  rowsOf,
  suite,
  text,
  THREE_PACKAGES,
  V,
  versioned,
  WIDE_PACKAGE,
} from "./tests-page.js";
import { SCRIPT } from "../src/hub/tests.js";

const A = FILE("cascade-runtime", "a.test");
const BASE = `https://github.com/the-cascade-protocol/cascade-runtime-js/blob/${RUN.commit}/packages/cascade-runtime/test/`;

/**
 * A page reads top to bottom as a specification: each package, its capabilities in the order they are written, the
 * situations under each, and the cases. Build checks come last, closed, since they are not part of the specification.
 */
describe("Packages, capabilities and situations as a tree · testsSection, spec.json", () => {
  describe("with cases in several packages", () => {
    const LISTING: Suite = {
      ...RUNTIME,
      packages: ["cascade-runtime", "site"],
    };

    it("shows a package that holds a failed case first", async () => {
      const unlisted = await pageWith({ runtime: { report: NODE, ...RUN } });
      assert.deepEqual(packagesOf(unlisted.markup, R), ["site", "runtime"]);

      const listed = await pageWith(
        { runtime: { report: FOUR_PACKAGES("runtime"), ...RUN } },
        [],
        LISTING,
      );
      assert.equal(packagesOf(listed.markup, R)[0], "runtime");
    });
  });

  describe("with several packages: the table that opens the page", () => {
    let markup: string;
    let rows: ReturnType<typeof rowsOf>;

    before(async () => {
      ({ markup } = await pageWith({
        runtime: { report: THREE_PACKAGES(), ...RUN },
      }));
      rows = rowsOf(markup, R);
    });

    it("has one row for each package, the one holding a failure first", () => {
      assert.deepEqual(
        rows.map((row) => row.package),
        ["beta", "alpha", "gamma"],
      );
    });

    it("turns the row of a package holding a failure red and says how many failed, and opens only that package", () => {
      assert.deepEqual(
        rows.map((row) => [row.failing, row.failed]),
        [
          [true, 1],
          [false, 0],
          [false, 0],
        ],
      );
      assert.match(rows[0]?.cases ?? "", /^2 .*1 failed/);
      assert.doesNotMatch(rows[1]?.cases ?? "", /failed/);
      const open = (href: string) =>
        partOf(markup, R).includes(
          `id="${href}" data-failed="${rows.find((row) => row.href === href)?.failed}"><details open>`,
        );
      assert.deepEqual(
        rows.map((row) => open(row.href)),
        [true, false, false],
      );
    });

    it("links each capability, in the order they are written, to its id on the page", () => {
      assert.deepEqual(
        rows[1]?.capabilities.map((one) => one.label),
        ["Reading a record", "Writing a record"],
      );
      for (const { id } of rows.flatMap((row) => row.capabilities))
        assert.ok(
          markup.includes(`<li class="capability" id="${id}"`),
          `${id} is a capability of the page`,
        );
      assert.deepEqual(
        rows[1]?.capabilities.map((one) => one.id),
        [
          "capability-alpha-reading-a-record",
          "capability-alpha-writing-a-record",
        ],
      );
    });
  });

  describe("with a package of more capabilities than a row shows", () => {
    const shown = async (failing?: number) => {
      const rows = rowsOf(
        (
          await pageWith({
            runtime: { report: WIDE_PACKAGE(failing), ...RUN },
          })
        ).markup,
        R,
      );
      return {
        wide: rows.find((row) => row.package === "wide"),
        narrow: rows.find((row) => row.package === "narrow"),
      };
    };

    it("shows the first six, and says how many more there are, linking the package", async () => {
      const { wide, narrow } = await shown();
      assert.deepEqual(
        wide?.capabilities.map((one) => one.label),
        Array.from({ length: 6 }, (_, n) => `Capability ${n + 1}`),
      );
      assert.deepEqual(wide?.more, {
        href: "package-wide",
        said: "and 3 more",
      });
      assert.equal(narrow?.capabilities.length, 2);
      assert.equal(narrow?.more, undefined);
    });

    it("shows a capability that failed, before the others, though it is beyond the sixth", async () => {
      const { wide } = await shown(9);
      assert.deepEqual(
        wide?.capabilities.map((one) => [one.label, one.failed]),
        [
          ["Capability 9", true],
          ["Capability 1", false],
          ["Capability 2", false],
          ["Capability 3", false],
          ["Capability 4", false],
          ["Capability 5", false],
        ],
      );
      assert.equal(wide?.more?.said, "and 3 more");
    });
  });

  describe("with one package", () => {
    it("has no table and no package level: the page starts at the capabilities", async () => {
      const { markup } = await pageWith({
        runtime: { report: GROUPED, ...RUN },
      });
      const part = partOf(markup, R);
      assert.doesNotMatch(part, /<table class="packages">/);
      assert.deepEqual(packagesOf(markup, R), []);
      assert.match(text(part), /The library an app calls\./);
      assert.match(part, /<li class="capability"/);
    });
  });

  describe("with a package's `spec.json`", () => {
    let markup: string;
    let levels: string[];
    const placeOfCapability = (name: string): number =>
      levels.findIndex((level) => level.startsWith(`${name} `));

    before(async () => {
      ({ markup } = await pageWith({ runtime: { report: GROUPED, ...RUN } }));
      levels = levelsOf(markup, R);
    });

    it("groups a capability's cases from several files under one heading", () => {
      assert.equal(
        levels.filter((level) => level === "Importing a health export 2 passed")
          .length,
        1,
      );
    });

    it("orders the capabilities as they are written, by file and then line, not as the report lists them or by name", () => {
      const written = [
        "Importing a health export",
        "Zebra capability",
        "Looking up a term",
        "Apple capability",
      ];
      assert.ok(written.every((name) => placeOfCapability(name) >= 0));
      assert.deepEqual(
        [...written].sort(
          (a, b) => placeOfCapability(a) - placeOfCapability(b),
        ),
        written,
        levels.join("\n"),
      );
    });

    it("shows a top-level heading, a situation and a case however they are worded", async () => {
      const { markup: worded } = await pageWith({
        runtime: {
          report: report(
            "",
            described(
              "A heading no list names",
              {},
              described(
                "under Node's permission model",
                {},
                leafOf("the widget", A, 3),
              ),
            ),
          ),
          ...RUN,
        },
      });
      const shown = levelsOf(worded, R).join("\n");
      assert.match(shown, /A heading no list names/);
      assert.match(shown, /under Node's permission model/);
      assert.deepEqual(
        casesOf(worded, R).map(([name]) => name),
        ["the widget"],
      );
    });

    it("opens the build section when a case in it failed", async () => {
      const failed = await pageWith({
        runtime: { report: groupedWith("broke"), ...RUN },
      });
      assert.ok(
        partOf(failed.markup, R).includes('<details class="build" open>'),
      );
    });
  });

  describe("with a package's version", () => {
    const said = async (version: string): Promise<string> =>
      (await pageWith({ runtime: { report: versioned(version), ...RUN } })).page
        .said;
    const UNRELEASED =
      /unreleased: what main does today, not a compatibility promise/;

    it('says "unreleased" for 0.0.0', async () => {
      assert.match(await said("0.0.0"), UNRELEASED);
    });

    it('says "unreleased" for a prerelease', async () => {
      assert.match(await said("1.2.0-rc.1"), UNRELEASED);
    });

    it("says no more than the version for a release", async () => {
      const line = await said("1.2.0");
      assert.match(line, /cascade-runtime 1\.2\.0/);
      assert.doesNotMatch(line, /unreleased/);
    });
  });

  describe("with a capability", () => {
    let groupedPage: Awaited<ReturnType<typeof pageWith>>;
    let describedPage: Awaited<ReturnType<typeof pageWith>>;

    before(async () => {
      groupedPage = await pageWith({ runtime: { report: GROUPED, ...RUN } });
      describedPage = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
    });

    it("links each file it comes from, at the line it starts on there", () => {
      assert.ok(groupedPage.page.hrefs.includes(`${BASE}pod.test.ts#L4`));
      assert.ok(groupedPage.page.hrefs.includes(`${BASE}pod-more.test.ts#L30`));
    });

    it("counts the passed and failed cases under each level", () => {
      const said = text(partOf(describedPage.markup, R));
      assert.match(
        said.slice(said.indexOf("a pod")),
        /^a pod\b.{0,40}1 passed.{0,20}1 failed/,
      );
    });
  });

  describe("with a case", () => {
    it("shows a failed case before a passed one", async () => {
      const { markup } = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
      assert.deepEqual(
        casesOf(markup, R).map(([name]) => name),
        ["rejects a gap", "accepts a record"],
        "the file writes the passed case first",
      );
    });

    it("links the case to its line at the commit run", async () => {
      const { page } = await pageWith({
        runtime: { report: DESCRIBED, ...RUN },
      });
      assert.ok(
        page.hrefs.includes(`${BASE}pod.test.ts#L20`),
        "the failed case",
      );
      assert.ok(
        page.hrefs.includes(`${BASE}pod.test.ts#L10`),
        "the passed case",
      );
    });
  });

  describe("with more than 30 cases directly under one level", () => {
    const FIRST = FILE("cascade-runtime", "one.test");
    const SECOND = FILE("cascade-runtime", "two.test");
    /** `n` cases of one test run with different parameters, as a parametrized test reports them. */
    const params = (
      name: string,
      file: string,
      line: number,
      n: number,
      failing = 0,
    ) =>
      Array.from({ length: n }, (_, at) =>
        leafOf(
          `${name} [p${at + 1}]`,
          file,
          line,
          at + 1 === failing ? { failure: "broke" } : {},
        ),
      ).join("");
    const pageOfLevel = async (inner: string) =>
      (
        await pageWith({
          runtime: {
            report: report(
              "",
              described("Cap", {}, described("when many", {}, inner)),
            ),
            ...RUN,
          },
        })
      ).markup;

    it("folds the cases of each test run with parameters under a level of that test's name", async () => {
      const markup = await pageOfLevel(
        params("does a", FIRST, 3, 12) +
          params("does b", FIRST, 9, 12) +
          params("does c", FIRST, 15, 12),
      );
      assert.deepEqual(levelsOf(markup, R), [
        "Cap 36 passed",
        "when many 36 passed",
        "does a 12 passed",
        "does b 12 passed",
        "does c 12 passed",
      ]);
      assert.equal(casesOf(markup, R).length, 36);
    });

    it("leaves 30 cases as they are", async () => {
      const markup = await pageOfLevel(
        params("does a", FIRST, 3, 15) + params("does b", FIRST, 9, 15),
      );
      assert.deepEqual(levelsOf(markup, R), [
        "Cap 30 passed",
        "when many 30 passed",
      ]);
    });

    it("opens, and shows first, the folded level that holds a failed case", async () => {
      const markup = await pageOfLevel(
        params("does a", FIRST, 3, 12) +
          params("does b", FIRST, 9, 12, 5) +
          params("does c", FIRST, 15, 12),
      );
      assert.deepEqual(levelsOf(markup, R).slice(2), [
        "does b 11 passed, 1 failed",
        "does a 12 passed",
        "does c 12 passed",
      ]);
      assert.match(
        markup,
        /<details open><summary><span class="level-name">does b</,
      );
      assert.match(
        markup,
        /<details><summary><span class="level-name">does a</,
      );
    });

    it("folds the cases of different tests by their file when none is run with parameters", async () => {
      const once = (file: string, from: number, n: number) =>
        Array.from({ length: n }, (_, at) =>
          leafOf(`does ${file.slice(-9)} ${at}`, file, from + at),
        ).join("");
      const markup = await pageOfLevel(
        once(FIRST, 1, 16) + once(SECOND, 1, 15),
      );
      assert.deepEqual(levelsOf(markup, R).slice(2), [
        "one.test.ts 16 passed",
        "two.test.ts 15 passed",
      ]);
    });
  });

  describe("with a repository other than the runtime's", () => {
    it("reads the whole repository as one package, which has no level of its own", async () => {
      const { markup } = await pageWith({}, [
        {
          suite: suite("someone/host-thing", "vitest"),
          run: {
            ...RUN,
            report: VITEST.replaceAll(
              "test/a.test.ts",
              "packages/a/test/a.test.ts",
            ),
            url: "https://github.com/someone/host-thing/actions/runs/7",
          },
        },
      ]);
      assert.deepEqual(packagesOf(markup, "host-thing"), []);
      assert.doesNotMatch(
        partOf(markup, "host-thing"),
        /<table class="packages">/,
      );
    });
  });

  describe("with a test file outside `packages/<name>/test/`", () => {
    it("shows its cases in one package named for the repository, the other cases staying under `runtime`", async () => {
      const outside = NODE.replace(
        /\/home\/runner\/work\/cascade-runtime-js\/cascade-runtime-js\/packages\/site\/dist\/test\/links\.test\.js/g,
        "/home/runner/work/cascade-runtime-js/cascade-runtime-js/scripts/x.test.js",
      );
      const { markup } = await pageWith({
        runtime: { report: outside, ...RUN },
      });
      assert.deepEqual(packagesOf(markup, R), [R, "runtime"]);
      assert.equal(
        levelsOf(markup, R).filter((level) => level.includes("x.test.js"))
          .length,
        1,
        "both cases are under one level",
      );
    });
  });
});

/**
 * A `@rule` tag in a describe's doc comment names a rule of the vocabulary that the API's behaviour bears on. The page shows it as a
 * link to the rule, so a reader can go from what the package does to the requirement behind it.
 */
describe("Linking a capability to the rules it bears on · @rule", () => {
  describe("with a `@rule` tag that names a feature and a rule", () => {
    it("links the rule on the feature's page", async () => {
      const { page } = await pageWith({
        runtime: { report: GROUPED, ...RUN },
      });
      assert.ok(
        page.hrefs.includes("spec/pod-import.html#r19"),
        page.hrefs.join("\n"),
      );
    });
  });

  describe("with a `@rule` tag that names a kit's feature and one of its checks", () => {
    it("links the kit check on the kit's page", async () => {
      const kit = report(
        "",
        described(
          "Kits",
          { rules: ["conformance/some-kit/some-kit.feature Check 3"] },
          leafOf("runs", pod, 3),
        ),
      );
      const { page } = await pageWith({ runtime: { report: kit, ...RUN } });
      assert.ok(page.hrefs.includes("spec/some-kit.html#check-3"));
    });
  });

  describe("with a description that carries tags", () => {});
});

/**
 * The bar stays at the top of a page while it scrolls: which run this is, how it went and how long it took. Its three
 * buttons need script, so they are hidden until script runs and the page reads whole without them.
 */
describe("The summary bar and its controls · testsSection", () => {
  describe("with a run's cases", () => {
    let markup: string;

    before(async () => {
      ({ markup } = await pageWith({
        runtime: { report: NODE, ...RUN },
        vocabulary: { report: PYTEST, ...OTHER_RUN },
      }));
    });

    it("counts the passed, failed and skipped cases", () => {
      assert.deepEqual(barOf(markup, R).tallies, {
        passed: 2,
        failed: 1,
        skipped: 1,
      });
      assert.deepEqual(barOf(markup, V).tallies, {
        passed: 1,
        failed: 1,
        skipped: 1,
      });
    });

    it("adds up the cases' times for a report that declares none", () => {
      assert.match(barOf(markup, V).said, /212 ms/);
    });
  });

  describe("with a run's cases", () => {});

  describe("with one failing case", () => {
    it("opens that case's capability and situation and no other", async () => {
      const { markup } = await pageWith({
        runtime: {
          report: report(
            "",
            described(
              "Cap one",
              { line: 1 },
              described(
                "when x",
                { line: 3 },
                leafOf("bad", A, 9, { failure: "broke" }),
              ) + described("when y", { line: 11 }, leafOf("fine", A, 12)),
            ) +
              described(
                "Cap two",
                { line: 20 },
                described("when z", { line: 21 }, leafOf("ok", A, 22)),
              ),
          ),
          ...RUN,
        },
      });
      const part = partOf(markup, R);
      assert.equal(part.match(/<details open>/g)?.length, 2);
      assert.match(
        part,
        /<details open><summary><span class="cap-name">Cap one</,
      );
      assert.match(
        part,
        /<details open><summary><span class="level-name">when x</,
      );
      assert.match(part, /<details><summary><span class="cap-name">Cap two</);
    });
  });

  describe("with capabilities", () => {
    it("gives each a readable id, unique on the page", async () => {
      const { markup } = await pageWith({
        runtime: { report: GROUPED, ...RUN },
      });
      const part = partOf(markup, R);
      const ids = [
        ...part.matchAll(/<li class="capability"[^>]* id="([^"]+)"/g),
      ].map((one) => one[1]);
      const all = part.match(/<li class="capability"/g) ?? [];
      assert.ok(ids.length > 0);
      assert.equal(ids.length, all.length, "every capability has an id");
      assert.equal(new Set(ids).size, ids.length, "ids are unique");
      assert.ok(ids.includes("capability-cascade-runtime-looking-up-a-term"));
    });
  });

  describe("with the page's script", () => {
    interface Node {
      readonly tagName: string;
      open?: boolean;
      readonly parentElement: Node | null;
      scrollIntoView?: () => void;
    }
    const run = (hash: string) => {
      const closed: Node = {
        tagName: "DETAILS",
        open: false,
        parentElement: null,
      };
      let scrolled = 0;
      const entry: Node = {
        tagName: "LI",
        parentElement: closed,
        scrollIntoView: () => {
          scrolled++;
        },
      };
      const heard: Record<string, () => void> = {};
      const location = { hash };
      new Function("document", "location", "window", SCRIPT)(
        {
          querySelectorAll: () => [],
          addEventListener: () => undefined,
          getElementById: (id: string) => (id === "entry" ? entry : null),
        },
        location,
        {
          addEventListener: (type: string, fn: () => void) => {
            heard[type] = fn;
          },
        },
      );
      return { closed, heard, location, scrolled: () => scrolled };
    };

    it("opens every closed part around a link's target on load", () => {
      const loaded = run("#entry");
      assert.equal(loaded.closed.open, true);
      assert.equal(loaded.scrolled(), 1);
    });

    it("opens them again when the hash changes", () => {
      const loaded = run("");
      assert.equal(loaded.closed.open, false);
      loaded.location.hash = "#entry";
      assert.ok(loaded.heard["hashchange"], "listens for hashchange");
      loaded.heard["hashchange"]?.();
      assert.equal(loaded.closed.open, true);
    });
  });
});
