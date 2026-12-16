import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findRoot } from "@cascade-runtime/runtime/node";
import {
  agentFiles,
  apiPages,
  SEARCH_FILE,
  type SearchRow,
} from "../src/agents.js";
import { hubFiles } from "../src/front-page.js";
import { PLAIN } from "../src/html.js";
import type { PagesContext } from "../src/hub/context.js";
import { apiSection } from "../src/node/hub/api.js";
import { callNames } from "../src/node/hub/calls.js";
import { buildTree } from "../src/sections.js";
import { readPage } from "./page.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const GUIDE = join(ROOT, "packages", "cascade-runtime", "guide", "AGENTS.md");
const read = (tree: ReadonlyMap<string, Uint8Array>, path: string) =>
  new TextDecoder().decode(tree.get(path));

/** The `##` headings of Markdown, and its first heading. */
const headingsOf = (markdown: string) => ({
  first: /^# (.+)$/m.exec(markdown)?.[1] ?? "",
  second: [...markdown.matchAll(/^## (.+)$/gm)].map(
    ([, heading]) => heading ?? "",
  ),
});

/**
 * The API page shows the guide and the README of the `cascade-runtime` package as pages, so a developer reads on the site
 * what a coding agent reads as `AGENTS.md`.
 */
describe("The API page · apiSection", () => {
  let tree: ReadonlyMap<string, Uint8Array>;
  let guide: ReturnType<typeof headingsOf>;

  before(async () => {
    ({ tree } = await buildTree({
      sections: [
        {
          path: "start.html",
          title: "Quick start",
          want: "see",
          build: async () =>
            new Map([
              ["start.html", new TextEncoder().encode("<title>Start</title>")],
            ]),
          rows: async () => [],
        },
        apiSection,
      ],
      ctx: { root: ROOT, chrome: PLAIN } as PagesContext,
      front: (rows) => hubFiles(["Records"], rows, PLAIN),
      finishers: [agentFiles],
    }));
    guide = headingsOf(await readFile(GUIDE, "utf8"));
  });

  describe("with `api/index.html`", () => {
    let api: ReturnType<typeof readPage>;

    before(() => {
      api = readPage(read(tree, "api/index.html"));
    });

    it("shows every `##` heading of the guide", () => {
      assert.ok(guide.second.length > 5);
      for (const heading of guide.second)
        assert.ok(api.said.includes(heading), heading);
    });

    it("links `AGENTS.md` and the page of the package's README", () => {
      assert.ok(api.hrefs.includes("../AGENTS.md"));
      assert.ok(api.hrefs.includes("package.html"));
    });

    it("opens with a contents list that links each `##` heading once, at a heading of that id", () => {
      const html = read(tree, "api/index.html");
      const list = /<ul class="contents">[^]*?<\/ul>/.exec(html)?.[0] ?? "";
      const anchors = [...list.matchAll(/href="(#[^"]*)"/g)].map(
        ([, href]) => href ?? "",
      );
      assert.equal(anchors.length, guide.second.length, "one for each heading");
      assert.equal(new Set(anchors).size, anchors.length);
      for (const anchor of anchors)
        assert.ok(api.ids.has(anchor.slice(1)), `${anchor} has a heading`);
      for (const href of api.hrefs.filter((href) => href.startsWith("#")))
        assert.ok(api.ids.has(href.slice(1)), `${href} has a heading`);
      assert.ok(html.indexOf('href="#') < html.indexOf("<h2"));
    });
  });

  describe("with `search.json`", () => {
    let rows: SearchRow[];
    let calls: SearchRow[];
    let api: string;

    before(() => {
      rows = JSON.parse(read(tree, SEARCH_FILE)) as SearchRow[];
      calls = rows.filter(({ kind }) => kind === "call");
      api = read(tree, "api/index.html");
    });

    it("has a row for each call the page names bare, at an anchor the page holds once", () => {
      for (const name of ["look", "session", "match", "close"]) {
        const row = calls.find(({ title }) => title === name);
        assert.equal(row?.path, `api/index.html#call-${name}`, name);
        assert.equal(api.split(`id="call-${name}"`).length, 2, name);
      }
    });

    it("has a row for a call the page names only as an argument of another", () => {
      assert.ok(calls.some(({ title }) => title === "pullFiles"));
    });

    it("has each call of the session and of `session.write` at the part of the guide that describes it", () => {
      const sectionOf = (name: string): string => {
        const at = api.indexOf(`id="call-${name}"`);
        assert.ok(at > 0, `no anchor for ${name}`);
        const headings = [...api.slice(0, at).matchAll(/<h2 id="([^"]+)"/g)];
        return headings.at(-1)?.[1] ?? "";
      };
      const described = {
        import: "bring-in-an-export",
        connect: "connect-to-a-hospital",
        enter: "enter-what-the-person-wrote",
        judge: "judge",
        annotate: "judge",
        retract: "judge",
      };
      for (const [name, section] of Object.entries(described)) {
        const row = calls.find(({ title }) => title === name);
        assert.equal(row?.path, `api/index.html#call-${name}`, name);
        assert.equal(api.split(`id="call-${name}"`).length, 2, name);
        assert.equal(sectionOf(name), section, name);
      }
    });
  });

  describe("given the package as it stands, `callNames()`", () => {
    it("holds the functions the index exports and the methods of `Pod` and of `Session`, and no class, property or helper", async () => {
      const names = await callNames(ROOT);
      for (const name of [
        "openPod",
        "pullFiles",
        "look",
        "retitle",
        "agreement",
        "import",
        "connect",
        "enter",
        "judge",
        "annotate",
        "retract",
        "write",
      ])
        assert.ok(names.has(name), name);
      for (const name of ["Refusal", "titled", "text", "iri"])
        assert.ok(!names.has(name), name);
    });
  });

  describe("given calls named in code spans, `apiPages()`", () => {
    const named = new Set(["look", "import", "pullFiles", "ask", "judge"]);
    const session = new Set(["import", "judge"]);
    const html = new TextDecoder().decode(
      apiPages(
        "# T\n\n## A\n\nThe session's `import` and `judge`, named bare, are not where they are described. `look` first, `await pod.ask(q)`, then `session.import(pullFiles(pull, name), { x })`, then `look()` again, and `pod.titled`.\n\n```ts\nawait pod.look(x);\n```\n\n## Judge\n\nNo span names it.\n",
        "# R\n",
        PLAIN,
        named,
        session,
      ).get("api/index.html"),
    );

    it("puts an empty anchor before the first span that names each call, bare, with a parenthesis or as an argument, and in a heading that is the call alone, but a session's call only where a span writes it on `session`", () => {
      assert.deepEqual(
        [...html.matchAll(/<span id="call-([^"]+)"><\/span>/g)].map(
          ([, name]) => name,
        ),
        ["look", "ask", "import", "pullFiles", "judge"],
      );
    });
  });
});
