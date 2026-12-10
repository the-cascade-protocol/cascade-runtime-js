import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findRoot } from "@cascade-runtime/runtime/node";

// The build command's `--website`, `--hub` and `--built` set the header and footer of every page it writes: every link
// of them to the website or the hub is built from those addresses, and the build date is the one given.

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const CLI = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "node",
  "cli.js",
);
const WEBSITE = "https://website.example";
const HUB = "https://hub.example";
const BUILT = "2026-10-02";

/** `build-spec` run with the options, into a folder of its own. */
function spec(...options: string[]) {
  const out = mkdtempSync(join(tmpdir(), "chrome-"));
  const run = spawnSync(
    process.execPath,
    [CLI, "build-spec", "--out", out, ...options],
    { encoding: "utf8", cwd: ROOT },
  );
  return { run, out };
}

/** The header and the footer of a page: its chrome. */
const chromeOf = (html: string) =>
  html.slice(html.indexOf("<header"), html.indexOf("</header>")) +
  html.slice(html.indexOf("<footer"));

const hrefs = (html: string) =>
  [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map(
    ([, href]) => href ?? "",
  );

describe("Setting every page's chrome from the build command · build-spec --website, --hub, --built", () => {
  describe("given each, with a trailing slash on the addresses", () => {
    let out: string;
    let chromes: [string, string][];

    before(() => {
      const built = spec(
        "--built",
        BUILT,
        "--website",
        `${WEBSITE}/`,
        "--hub",
        `${HUB}/`,
      );
      out = built.out;
      assert.equal(built.run.status, 0, built.run.stderr);
      chromes = readdirSync(out)
        .filter((name) => name.endsWith(".html"))
        .map((name) => [name, chromeOf(readFileSync(join(out, name), "utf8"))]);
      assert.ok(chromes.length > 0, "no page was built");
    });

    after(() => rmSync(out, { recursive: true, force: true }));

    it("says on every page it was built on the date given", () => {
      for (const [name, chrome] of chromes)
        assert.ok(chrome.includes(`Built on ${BUILT}.`), name);
    });

    it("links every page to the hub at its address, the trailing slash dropped", () => {
      for (const [name, chrome] of chromes)
        assert.ok(hrefs(chrome).includes(`${HUB}/`), name);
    });

    it("links every page to the website's pages under its address, the trailing slash dropped", () => {
      for (const [name, chrome] of chromes)
        assert.ok(
          hrefs(chrome).includes(`${WEBSITE}/community/contribute/`),
          name,
        );
    });
  });

  for (const flag of ["--website", "--hub"])
    it(`refuses a ${flag} that is not an http(s) address`, () => {
      const { run, out } = spec(flag, "cascadeprotocol.org");
      rmSync(out, { recursive: true, force: true });
      assert.equal(run.status, 1);
      assert.ok(
        run.stderr.includes(
          `${flag} is cascadeprotocol.org, not an http(s) address`,
        ),
        run.stderr,
      );
    });

  it("refuses a --built that is not a date as YYYY-MM-DD", () => {
    const { run, out } = spec("--built", "13-11-2026");
    rmSync(out, { recursive: true, force: true });
    assert.equal(run.status, 1);
    assert.ok(
      run.stderr.includes("--built is 13-11-2026, not a date as YYYY-MM-DD"),
      run.stderr,
    );
  });
});
