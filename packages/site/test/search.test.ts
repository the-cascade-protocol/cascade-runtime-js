import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import {
  agentFiles,
  INDEX_FILE,
  SEARCH_FILE,
  type SearchRow,
} from "../src/agents.js";
import { PLAIN, shell } from "../src/html.js";
import { SEARCH_SCRIPT } from "../src/search-script.js";
import { buildTree, type Section } from "../src/sections.js";

const TREE = process.env["SEARCH_TREE"];
const text = (what: string) => new TextEncoder().encode(what);
const read = (tree: ReadonlyMap<string, Uint8Array>, path: string) =>
  new TextDecoder().decode(tree.get(path));

const page = (title: string, body = "") =>
  text(
    `<!DOCTYPE html><html><head><title>${title}</title></head><body><main id="main">${body}</main></body></html>`,
  );

const TERMS = page(
  "Term reference",
  `<a id="cascade:Attachment" href="cascade/Attachment.html">cascade:Attachment</a>
<div id="cascade:AttachmentShape-node">a node, not a term</div>`,
);

/** A term's page: its heading carries the term's id, then its name and its label. */
const term = (id: string, label: string) =>
  page(id, `<h1 id="${id}"><code>${id}</code> ${label}</h1>`);

const RULES = page(
  "Consent · Cascade runtime rules",
  `<section class="rule" id="y1"><h2>Y1. Each tool a runtime offers a model takes one kind of act</h2></section>
<section class="rule" id="y2"><h2>Y2. A tool &quot;never&quot; offered</h2></section>`,
);

const section = (files: Record<string, Uint8Array>): Section<object> => ({
  path: Object.keys(files)[0] ?? "",
  title: "A section",
  want: "see",
  build: async () => new Map(Object.entries(files)),
  rows: async () => [],
});

const SITE: Record<string, Uint8Array> = {
  "terms/index.html": TERMS,
  "terms/cascade/Attachment.html": term("cascade:Attachment", "attachment"),
  "terms/cascade/AttachmentShape.html": term(
    "cascade:AttachmentShape",
    "Attachment shape",
  ),
  "terms/cascade/properties/abatementDate.html": term(
    "cascade:abatementDate",
    "Abatement Date",
  ),
  "terms/prov/properties/wasDerivedFrom.html": term(
    "prov:wasDerivedFrom",
    "was derived from",
  ),
  "spec/consent.html": RULES,
  "guide/attachments.html": page("Attaching a file"),
  "data/pod.ttl": text("@prefix : <#> ."),
  "style.css": text("body {}"),
};

const front = () =>
  new Map([["index.html", page("Reference")]]) as Map<string, Uint8Array>;

const rowsOf = async (files: Record<string, Uint8Array> = SITE) => {
  const { tree } = await buildTree({
    sections: [section(files)],
    ctx: {},
    front,
    finishers: [agentFiles],
  });
  return {
    tree,
    rows: JSON.parse(read(tree, SEARCH_FILE)) as SearchRow[],
  };
};

type Rank = (rows: readonly SearchRow[], query: string) => SearchRow[];

/** The ranking function of the script a page loads, run on its own. */
const rank: Rank = (rows, query) => {
  const module: { exports: { rank?: Rank } } = { exports: {} };
  new Function("module", "document", SEARCH_SCRIPT)(module, {
    querySelector: () => null,
  });
  return (module.exports.rank as Rank)(rows, query);
};

/**
 * A reader who knows a name of the hub types it in the box on any hub page and goes to its page or anchor in one click. The
 * rows the box searches are `search.json`, written by `agentFiles()` beside `index.json` from the tree the sections wrote;
 * the ranking is the script `search.js`, which a page loads, and the box is the form `shell()` writes under the header.
 */
describe("Searching the hub · search.json, search.js, the search box of shell()", () => {
  describe("given a tree with a term page, a rule page and a guide", () => {
    let rows: SearchRow[];
    let tree: ReadonlyMap<string, Uint8Array>;

    before(async () => {
      ({ rows, tree } = await rowsOf());
    });

    it("lists in `search.json` every page that `index.json` lists", () => {
      const pages = (
        JSON.parse(read(tree, INDEX_FILE)) as {
          files: { path: string; kind: string }[];
        }
      ).files
        .filter(({ kind }) => kind === "page")
        .map(({ path }) => path);
      assert.ok(pages.length >= 5);
      for (const path of pages)
        assert.ok(
          rows.some((row) => row.path === path),
          `search.json lists ${path}`,
        );
    });

    it("lists each term's page, of any namespace, as a term by name and by label, and the index and a node that is no term as none", () => {
      const terms = rows.filter(({ kind }) => kind === "term");
      assert.deepEqual(
        terms.map(({ path, title, label }) => [path, title, label]),
        [
          ["terms/cascade/Attachment.html", "cascade:Attachment", "attachment"],
          [
            "terms/cascade/AttachmentShape.html",
            "cascade:AttachmentShape",
            "Attachment shape",
          ],
          [
            "terms/cascade/properties/abatementDate.html",
            "cascade:abatementDate",
            "Abatement Date",
          ],
          [
            "terms/prov/properties/wasDerivedFrom.html",
            "prov:wasDerivedFrom",
            "was derived from",
          ],
        ],
      );
    });

    it("finds a term of another namespace by its local name and by its prefixed name, and a prefix only the same namespace's terms have", () => {
      for (const query of [
        "wasDerivedFrom",
        "prov:wasDerivedFrom",
        "was derived",
      ])
        assert.equal(
          rank(rows, query)[0]?.path,
          "terms/prov/properties/wasDerivedFrom.html",
          query,
        );
      assert.deepEqual(rank(rows, "cascade:wasDerivedFrom"), []);
    });

    it("lands a bare name that terms of two namespaces hold on the cascade term, and the other by its prefixed name", () => {
      const both: SearchRow[] = [
        {
          path: "terms/pav/properties/version.html",
          title: "pav:version",
          kind: "term",
        },
        {
          path: "terms/cascade/properties/version.html",
          title: "cascade:version",
          kind: "term",
        },
      ];
      assert.equal(rank(both, "version")[0]?.title, "cascade:version");
      assert.equal(rank(both, "pav:version")[0]?.title, "pav:version");
    });

    it("lists each rule of a rules page as an anchor of it, titled by its heading", () => {
      assert.deepEqual(
        rows
          .filter(({ kind }) => kind === "rule")
          .map(({ path, title }) => [path, title]),
        [
          [
            "spec/consent.html#y1",
            "Y1. Each tool a runtime offers a model takes one kind of act",
          ],
          ["spec/consent.html#y2", 'Y2. A tool "never" offered'],
        ],
      );
    });

    it("lists no stylesheet and no data file as a row, and no row twice", () => {
      assert.ok(!rows.some(({ path }) => /\.(?:css|ttl)$/.test(path)));
      const paths = rows.map(({ path }) => path);
      assert.equal(new Set(paths).size, paths.length);
    });

    it("lands a term's name on its anchor first, whatever the case or a `cascade:` before it", () => {
      for (const query of [
        "Attachment",
        "attachment",
        "cascade:Attachment",
        "  ATTACHMENT ",
      ])
        assert.equal(
          rank(rows, query)[0]?.path,
          "terms/cascade/Attachment.html",
          query,
        );
    });

    it("lands a rule's number on the rule", () => {
      assert.equal(rank(rows, "Y2")[0]?.path, "spec/consent.html#y2");
    });

    it("ranks a name before a name that begins with it, and that before a title that holds it", () => {
      assert.deepEqual(
        rank(rows, "attachment").map(({ path }) => path),
        [
          "terms/cascade/Attachment.html",
          "terms/cascade/AttachmentShape.html",
          "guide/attachments.html",
        ],
      );
    });

    it("finds a term by a word of its label, every word of the query having to be found", () => {
      assert.equal(
        rank(rows, "abatement date")[0]?.path,
        "terms/cascade/properties/abatementDate.html",
      );
      assert.deepEqual(rank(rows, "attachment abatement"), []);
    });

    it("answers nothing to an empty query, a blank one and a name nothing holds", () => {
      for (const query of ["", "   ", "zzzz-no-such-thing"])
        assert.deepEqual(rank(rows, query), [], JSON.stringify(query));
    });

    it("reads a query as text, so a pattern's characters match themselves", () => {
      for (const query of ["(", "[a-", "\\", ".*", "a|b"])
        assert.deepEqual(rank(rows, query), [], query);
    });
  });

  describe("given pages that hold a word in their file's name, a redirect and eval pages", () => {
    const rule = (id: string, heading: string) =>
      `<section class="rule" id="${id}"><h2>${heading}</h2></section>`;
    let rows: SearchRow[];

    before(async () => {
      ({ rows } = await rowsOf({
        "terms/index.html": TERMS,
        "spec/currency.html": page(
          "Currency · Cascade runtime rules",
          rule("c1", "C1. A revision replaces another") +
            rule("c2", "C2. A record names its latest"),
        ),
        "spec/naming.html": page(
          "Naming · Cascade runtime rules",
          rule("n1", "N1. A pod holds files"),
        ),
        "guide/currency.html": page(
          "Which revision of a record is current · Cascade guide",
        ),
        "guide/naming.html": page(
          "How everything in a pod is named · Cascade guide",
        ),
        "evals/runs/a/doctor.html": page(
          "The doctor's cards, printed — Cascade evals",
        ),
        "try/index.html": text(
          `<!DOCTYPE html><html><head><title>Cascade in your browser has moved</title><meta http-equiv="refresh" content="5; url=../x/"></head><body></body></html>`,
        ),
      }));
    });

    it("puts a page whose file is named by the query before the terms and rules that hold it in their titles", () => {
      const places = rank(rows, "currency").map(({ path }) => path);
      assert.ok(
        [0, 1].includes(places.indexOf("guide/currency.html")),
        places.join(", "),
      );
      assert.ok(
        rank(rows, "naming")
          .slice(0, 8)
          .some(({ path }) => path === "guide/naming.html"),
      );
    });

    it("matches a rule by its heading, never by its page's file name, so a file's name lists no rule of it", () => {
      assert.deepEqual(
        rank(rows, "currency").filter(({ kind }) => kind === "rule"),
        [],
      );
    });

    it("lists no page that only redirects", () => {
      assert.ok(!rows.some(({ path }) => path.startsWith("try/")));
    });
  });

  describe("given an API page that anchors the calls it names", () => {
    const API = page(
      "The cascade-runtime API: building an app on a Cascade pod",
      `<h2 id="open-a-pod">Open a pod</h2><p><span id="call-openPod"></span><code>openPod()</code> is one; <span id="call-retitle"></span><code>await pod.retitle(name)</code> titles it; <code>openPod(name, { from })</code>; <code>pod.titled</code></p>
<h2 id="ask">Ask</h2><p><span id="call-ask"></span><code>ask</code> and <code>openPod</code> again</p>`,
    );
    let rows: SearchRow[];

    before(async () => {
      ({ rows } = await rowsOf({ "api/index.html": API }));
    });

    it("lists each call that has an anchor, at its anchor, titled by the call's name", () => {
      assert.deepEqual(
        rows
          .filter(({ kind }) => kind === "call")
          .map(({ path, title }) => [path, title]),
        [
          ["api/index.html#call-openPod", "openPod"],
          ["api/index.html#call-retitle", "retitle"],
          ["api/index.html#call-ask", "ask"],
        ],
      );
    });

    it("lists the call before the page that names it, on the call's name", () => {
      assert.equal(
        rank(rows, "openPod")[0]?.path,
        "api/index.html#call-openPod",
      );
      assert.equal(rank(rows, "retitle")[0]?.title, "retitle");
    });
  });

  describe("with shell()", () => {
    const box = (
      chrome: Parameters<typeof shell>[0]["chrome"],
      root?: string,
    ) =>
      shell({
        chrome,
        title: "T",
        stylesheet: "../site.css",
        ...(root !== undefined && { hubRoot: root }),
        main: "x",
      }).text;

    it("writes no box when the pages are built with no search files beside them, or the page does not say where they are", () => {
      assert.ok(!box(PLAIN, "../").includes("sx-find"));
      assert.ok(!box({ ...PLAIN, search: true }).includes("sx-find"));
    });
  });

  /** The tree the `docs site` job builds, read where `SEARCH_TREE` names it; run without it, the cases are skipped. */
  describe("given the built site, in `SEARCH_TREE`", () => {
    const skip =
      TREE === undefined
        ? "runs in the docs site job over the tree it builds; its result is in that job"
        : false;
    const out = TREE ?? "";
    let rows: SearchRow[];

    before(() => {
      if (TREE === undefined) return;
      rows = JSON.parse(
        readFileSync(join(out, SEARCH_FILE), "utf8"),
      ) as SearchRow[];
    });

    it(
      "answers the words a reader tries as the pages and terms they mean",
      { skip },
      () => {
        const first = (query: string, at: number) =>
          rank(rows, query)
            .slice(0, at)
            .map(({ path }) => path);
        assert.ok(first("currency", 3).includes("spec/currency.html"));
        assert.ok(first("naming", 8).includes("spec/naming.html"));
        assert.deepEqual(rank(rows, "html"), []);
        for (const query of ["wasDerivedFrom", "prov:wasDerivedFrom"])
          assert.equal(
            rank(rows, query)[0]?.path,
            "terms/prov/properties/wasDerivedFrom.html",
            query,
          );
      },
    );

    it(
      "lands the name of a term of the vocabulary on its page, first",
      { skip },
      () => {
        const terms = rows.filter(({ kind }) => kind === "term");
        assert.ok(terms.length > 400, `${terms.length} terms`);
        for (const { path, title } of terms.filter((_, at) => at % 25 === 0)) {
          const name = title.replace(/^cascade:/, "");
          const first = rank(rows, name)[0];
          assert.equal(
            first?.kind === "term" ? first.title : first?.path,
            title,
            name,
          );
          assert.match(
            path,
            /^terms\/[a-z]+\/(?:properties\/)?[^/]+\.html$/,
            path,
          );
          assert.ok(
            readFileSync(join(out, path), "utf8").includes(
              `<h1 id="${title}">`,
            ),
            path,
          );
        }
      },
    );

    it(
      "lands every row on a file of the tree, and on an id of it when the row is an anchor",
      { skip },
      () => {
        const pages = new Map<string, string>();
        for (const { path } of rows) {
          const [file = "", id] = path.split("#");
          assert.ok(existsSync(join(out, file)), path);
          if (id === undefined) continue;
          if (!pages.has(file))
            pages.set(file, readFileSync(join(out, file), "utf8"));
          assert.ok(pages.get(file)?.includes(`id="${id}"`), path);
        }
        assert.ok(rows.some(({ kind }) => kind === "rule"));
      },
    );
  });
});
