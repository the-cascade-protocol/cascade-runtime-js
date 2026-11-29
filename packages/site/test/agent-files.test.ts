import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { findRoot } from "@cascade-runtime/runtime/node";
import {
  AGENTS_FILE,
  agentFiles,
  INDEX_FILE,
  LLMS_FILE,
} from "../src/agents.js";
import { hubFiles } from "../src/front-page.js";
import { PLAIN } from "../src/html.js";
import type { PagesContext } from "../src/hub/context.js";
import { apiSection } from "../src/node/hub/api.js";
import { trySection } from "../src/hub/try.js";
import { buildTree, type Section } from "../src/sections.js";
import {} from "./page.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const GUIDE = join(ROOT, "packages", "cascade-runtime", "guide", "AGENTS.md");
const text = (what: string) => new TextEncoder().encode(what);
const read = (tree: ReadonlyMap<string, Uint8Array>, path: string) =>
  new TextDecoder().decode(tree.get(path));
/** A link of a Markdown file, as `[label](address)`. */
const links = (markdown: string) =>
  [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map(([, link]) => link ?? "");
const local = (link: string) => !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(link);
const fileOf = (link: string) => {
  const path = link.replace(/[?#].*$/, "");
  return path === "" || path.endsWith("/") ? `${path}index.html` : path;
};

const page = (title: string, body = "") =>
  text(
    `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`,
  );

/** A section that writes the files it is given and lists the links it is given. */
function made(
  path: string,
  title: string,
  files: Record<string, Uint8Array>,
  more: Partial<Section<object>> = {},
): Section<object> {
  return {
    path,
    title,
    want: "see",
    build: async () => new Map(Object.entries(files)),
    rows: async () => [],
    ...more,
  };
}

const front = (rows: Parameters<typeof hubFiles>[1]) =>
  hubFiles(["Records"], rows, PLAIN);

/** The site `sections` make with `agentFiles` as the finisher, under the context `ctx`. */
const siteOf = (
  sections: Section<object>[],
  ctx: object = {},
  frontOf: typeof front = front,
) => buildTree({ sections, ctx, front: frontOf, finishers: [agentFiles] });

/** The text of `llms.txt` over `sections`. */
const llmsOf = async (
  sections: Section<object>[],
  ctx: object = {},
  frontOf: typeof front = front,
) => read((await siteOf(sections, ctx, frontOf)).tree, LLMS_FILE);

/** The entries of `index.json`. */
const entriesOf = (tree: ReadonlyMap<string, Uint8Array>) =>
  (
    JSON.parse(read(tree, INDEX_FILE)) as {
      files: { path: string; title: string; kind: string; source: string }[];
    }
  ).files;

/** A section with one link of the site's and one of another, to see what a base address does to each. */
const SECTION_WITH_BASE_ADDRESS: Section<object>[] = [
  made(
    "a/index.html",
    "Section A",
    { "a/index.html": page("A"), [AGENTS_FILE]: text("# guide") },
    {
      want: "build",
      rows: async () => [
        { href: "a/", label: "Open A", about: "its line" },
        { href: "https://example.org/x", label: "Elsewhere" },
      ],
    },
  ),
];

/**
 * Three files at the site's root let an agent find its way without reading HTML: `llms.txt` lists the site's links in
 * groups, `index.json` lists every file with its title, kind and source, and `AGENTS.md` is the guide. `agentFiles()` is
 * a finisher: it writes them from what the sections wrote. A group is a `##` part of `llms.txt`.
 */
describe("Files for an agent · agentFiles(), llms.txt, index.json, AGENTS.md", () => {
  describe("given the site's own sections", () => {
    let tree: ReadonlyMap<string, Uint8Array>;

    before(async () => {
      ({ tree } = await buildTree({
        sections: [trySection, apiSection],
        ctx: { root: ROOT, chrome: PLAIN } as PagesContext,
        front,
        finishers: [agentFiles],
      }));
    });

    it("writes `llms.txt`, `index.json` and `AGENTS.md` at the root", () => {
      for (const file of [LLMS_FILE, INDEX_FILE, AGENTS_FILE])
        assert.ok(tree.has(file), `${file} is at the root`);
    });

    it("copies the guide as `AGENTS.md`, byte for byte", async () => {
      assert.deepEqual(
        Buffer.from(tree.get(AGENTS_FILE) ?? []),
        await readFile(GUIDE),
      );
    });

    it("links from `llms.txt` only files the site holds", () => {
      for (const link of links(read(tree, LLMS_FILE)).filter(local))
        assert.ok(tree.has(fileOf(link)), `llms.txt links ${link}`);
    });

    it("lists in `index.json` every file of the site but a stylesheet", () => {
      const listed = entriesOf(tree).map(({ path }) => path);
      for (const path of listed)
        assert.ok(tree.has(path), `index.json lists ${path}`);
      assert.deepEqual(
        [...listed].sort(),
        [...tree.keys()].filter((path) => !path.endsWith(".css")).sort(),
      );
    });
  });

  describe("`llms.txt`", () => {
    let llms: string;

    before(async () => {
      llms = await llmsOf(
        [
          made(
            "a/index.html",
            "Section A",
            {
              "a/index.html": page("A"),
              "a/one (two).html": page("x"),
              "a/data.json": text("{}"),
              "a/read.html": page("Read"),
            },
            {
              want: "build",
              about: "what A is",
              rows: async () => [
                { href: "a/", label: "Open A", about: "its first line" },
                {
                  href: "a/read.html",
                  label: "For people",
                  audience: "people",
                },
                {
                  href: "a/data.json",
                  label: "For agents",
                  audience: "agents",
                },
                { href: "a/index.html", label: "Open A again" },
                { href: "https://example.org/x", label: "Elsewhere" },
                { href: "llms.txt", label: "The llms.txt itself" },
                { href: "a/one (two).html", label: "Odd [name]" },
              ],
            },
          ),
          made("c/index.html", "Section C", { "c/index.html": page("C") }),
          made(
            "b/index.html",
            "Section B",
            {
              "b/index.html": page("B"),
              "b/one.html": page("One"),
              "b/two.html": page("Two"),
            },
            { about: "what B is" },
          ),
        ],
        {},
        () => front(new Map()),
      );
    });

    it("lists a link meant for agents and leaves out one meant for people", () => {
      assert.ok(llms.includes("- [For agents](a/data.json)"));
      assert.ok(!llms.includes("a/read.html"));
    });
  });

  describe("with the guide and the conformance results among the site's files", () => {
    let llms: string;

    before(async () => {
      llms = await llmsOf([
        made("a/index.html", "A", {
          "a/index.html": page("A"),
          "conformance/results.json": text("{}"),
          [AGENTS_FILE]: text("# guide"),
        }),
      ]);
    });

    it("points an agent at `conformance/results.json`, naming its `at` and `ranWith`", () => {
      const results = llms
        .split("\n")
        .find((line) => line.includes("results.json"));
      assert.match(
        results ?? "",
        /^- \[[^\]]+\]\(conformance\/results\.json\): /,
      );
      assert.match(llms, /`at`[^\n]*built|built[^\n]*`at`/);
      assert.match(llms, /`ranWith`/);
    });
  });

  describe("with neither among the site's files", () => {
    it("points an agent at `index.json` and at neither", async () => {
      const llms = await llmsOf([
        made("a/index.html", "A", { "a/index.html": page("A") }),
      ]);
      assert.ok(llms.includes("(index.json)"));
      assert.ok(!llms.includes("AGENTS.md"));
      assert.ok(!llms.includes("results.json"));
    });
  });

  describe("with a section that lists its files in another order", () => {
    it("writes the same `llms.txt` and `index.json`, byte for byte", async () => {
      const files = ["a/index.html", "a/z.html", "a/m.html", "a/b.json"];
      const build = (order: readonly string[]) =>
        siteOf([
          made(
            "a/index.html",
            "Section A",
            Object.fromEntries(order.map((path) => [path, page(path)])),
            {
              want: "build",
              rows: async () => [{ href: "a/", label: "Open A" }],
            },
          ),
        ]);
      const [one, two] = [
        await build(files),
        await build([...files].reverse()),
      ];
      for (const file of [LLMS_FILE, INDEX_FILE]) {
        assert.ok(read(one.tree, file).length > 100, `${file} has content`);
        assert.equal(read(one.tree, file), read(two.tree, file));
      }
      assert.ok(read(one.tree, INDEX_FILE).includes("a/z.html"));
    });
  });

  describe("with a base address", () => {
    const base = "https://hub.example/pages/";
    let llms: string;
    let index: { base?: string; files: { path: string }[] };

    before(async () => {
      const { tree } = await siteOf(SECTION_WITH_BASE_ADDRESS, { base });
      llms = read(tree, LLMS_FILE);
      index = JSON.parse(read(tree, INDEX_FILE));
    });

    it("writes each local link of `llms.txt` under it, and a link to another site as it is", () => {
      assert.ok(llms.includes(`- [Open A](${base}a/): its line`));
      assert.ok(llms.includes(`(${base}${AGENTS_FILE})`));
      assert.ok(llms.includes(`(${base}${INDEX_FILE})`));
      assert.ok(llms.includes("(https://example.org/x)"));
    });

    it("carries the base address in `index.json`, whose paths stay relative", () => {
      assert.equal(index.base, base);
      assert.ok(index.files.some(({ path }) => path === "a/index.html"));
      assert.ok(index.files.every(({ path }) => local(path)));
    });
  });

  describe("with a base address that does not end in a slash", () => {
    it("refuses it", async () => {
      for (const bad of ["https://hub.example/pages", ""])
        await assert.rejects(
          siteOf(SECTION_WITH_BASE_ADDRESS, { base: bad }),
          /end in "\/"/,
          JSON.stringify(bad),
        );
    });
  });
});
