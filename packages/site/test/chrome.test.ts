import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { MemoryFiles, OxigraphStore } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import { hubFiles } from "../src/front-page.js";
import type { Chrome } from "../src/html.js";
import { Site } from "../src/site.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const WEBSITE = "https://website.example";
const HUB = "https://hub.example";
const GITHUB = "https://github.com/the-cascade-protocol";
const BUILT = "2026-10-02";

type Pages = Map<string, string>;

let pages: Pages;
let off: Pages;

async function built(chrome: Chrome): Promise<Pages> {
  const vocabulary = await localVocabulary(ROOT);
  const pod = new MemoryFiles("https://pod.example/");
  await featurePod(vocabulary, "runtime/matcher.feature", pod, {
    example:
      "the matcher joins the pair a person called different, and not the pair a person called the same",
    through: "entry",
  });
  const site = await Site.build({
    vocabulary: vocabulary.files,
    layout: vocabulary.layout,
    build: vocabulary.build,
    pod,
    lens: vocabulary.config.lens,
    defaultLens: vocabulary.config.lens,
    newStore: () => new OxigraphStore(),
    name: "matching",
    at: "2026-03-03T08:00:00Z",
    ask: "npm run ask -- matching",
    blob: "https://github.com/the-cascade-protocol/cascade-vocabulary/blob/0123abc/",
    terms: "../terms/",
    spec: "../spec/",
    chrome,
  });
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return new Map(
    [...(await site.files())]
      .filter(([path]) => path.endsWith(".html"))
      .map(([path, bytes]) => [path, text(bytes)]),
  );
}

// The store epic (#1124) replaces what this file tests. Each test here is kept, replaced
// or deleted when its area is rebuilt.
describe("chrome.test.ts", { skip: "legacy: replaced by #1124" }, () => {
  before(async () => {
    pages = await built({ website: WEBSITE, hub: HUB, built: BUILT });
    off = await built({ built: BUILT });
  });

  /** The header and the footer of a page: its chrome. */
  const chromeOf = (html: string) =>
    html.slice(html.indexOf("<header"), html.indexOf("</header>")) +
    html.slice(html.indexOf("<footer"));

  const hrefs = (html: string) =>
    [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map(
      ([, href]) => href ?? "",
    );

  describe("Every hub page carries the website's header, footer and tokens", () => {
    describe("given the pages of a pod's site", () => {
      it("has a header and footer on every page, every link of them under the website, the hub or the organization, and the build date", () => {
        assert.ok(pages.size > 4);
        for (const [path, html] of pages) {
          assert.ok(html.includes("<header"), `${path} has no header`);
          assert.ok(html.includes("<footer"), `${path} has no footer`);
          const chrome = chromeOf(html);
          assert.ok(!chrome.includes("cascadeprotocol.org"), path);
          assert.ok(chrome.includes(`Built on ${BUILT}.`), path);
          const links = hrefs(chrome);
          assert.ok(links.length > 20, path);
          for (const href of links)
            assert.ok(
              href.startsWith(`${WEBSITE}/`) ||
                href === `${HUB}/` ||
                href === GITHUB,
              `${path}: ${href} is neither under the website address nor the hub's address nor the organization's`,
            );
        }
      });

      it("has no link to the hub's front page in a page's nav, which stays inside the pod", () => {
        for (const [path, html] of pages) {
          const nav = html.split('<nav class="hub-nav"')[1]?.split("</nav>")[0];
          assert.ok(nav !== undefined, `${path} has a pod nav`);
          for (const href of hrefs(nav))
            assert.ok(
              !posix.join(posix.dirname(path), href).startsWith(".."),
              `${path} links ${href} out of the pod from its nav`,
            );
        }
      });

      it("links nothing at the website with no website address, and still writes the build date", () => {
        assert.ok(off.size > 4);
        for (const [path, html] of off) {
          const chrome = chromeOf(html);
          assert.ok(!chrome.includes(WEBSITE), `${path} links the website`);
          assert.ok(!chrome.includes("cascadeprotocol.org"), path);
          assert.deepEqual(
            hrefs(chrome),
            [],
            `${path} links from its header or footer`,
          );
          assert.ok(chrome.includes(`Built on ${BUILT}.`), path);
        }
      });

      it("gives the hub's front page the chrome it was built with", () => {
        const front = (chrome: Chrome) =>
          new TextDecoder().decode(
            hubFiles(["Records"], new Map(), chrome).get("index.html"),
          );
        const on = front({ website: WEBSITE, hub: HUB, built: BUILT });
        assert.ok(on.includes(`Built on ${BUILT}.`));
        assert.ok(hrefs(on).some((href) => href.startsWith(`${WEBSITE}/`)));
        assert.ok(hrefs(on).includes(`${HUB}/`));
        assert.ok(!front({ built: BUILT }).includes(WEBSITE));
      });
    });

    describe("with the build command's options", () => {
      const cli = join(
        dirname(fileURLToPath(import.meta.url)),
        "..",
        "src",
        "node",
        "cli.js",
      );
      const spec = (...options: string[]) => {
        const out = mkdtempSync(join(tmpdir(), "chrome-"));
        const run = spawnSync(
          process.execPath,
          [cli, "build-spec", "--out", out, ...options],
          { encoding: "utf8", cwd: ROOT },
        );
        return { run, out };
      };

      it("builds every page's links and build date from --website, --hub and --built, a trailing slash dropped", () => {
        const { run, out } = spec(
          "--built",
          BUILT,
          "--website",
          `${WEBSITE}/`,
          "--hub",
          `${HUB}/`,
        );
        try {
          assert.equal(run.status, 0, run.stderr);
          const html = readdirSync(out).filter((name) =>
            name.endsWith(".html"),
          );
          assert.ok(html.length > 0);
          for (const name of html) {
            const chrome = chromeOf(readFileSync(join(out, name), "utf8"));
            assert.ok(chrome.includes(`Built on ${BUILT}.`), name);
            assert.ok(hrefs(chrome).includes(`${HUB}/`), name);
            assert.ok(
              hrefs(chrome).includes(`${WEBSITE}/community/contribute/`),
              name,
            );
          }
        } finally {
          rmSync(out, { recursive: true, force: true });
        }
      });

      it("refuses a --website or a --hub that is not an http(s) address", () => {
        for (const flag of ["--website", "--hub"]) {
          const { run, out } = spec(flag, "cascadeprotocol.org");
          rmSync(out, { recursive: true, force: true });
          assert.equal(run.status, 1);
          assert.match(
            run.stderr,
            new RegExp(`${flag} is cascadeprotocol\\.org, not an http`),
          );
        }
      });

      it("refuses a --built that is not a date as YYYY-MM-DD", () => {
        const { run, out } = spec("--built", "13-11-2026");
        rmSync(out, { recursive: true, force: true });
        assert.equal(run.status, 1);
        assert.match(run.stderr, /--built is 13-11-2026, not a date/);
      });
    });
  });
});
