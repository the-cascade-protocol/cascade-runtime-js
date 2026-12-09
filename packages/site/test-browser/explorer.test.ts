import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { MemoryFiles, OxigraphStore } from "@cascade-runtime/runtime";
import {
  featurePod,
  findRoot,
  localVocabulary,
} from "@cascade-runtime/runtime/node";
import {
  EXPLORER_FILE,
  type ExplorerData,
  type ExplorerEntry,
} from "../src/explorer.js";
import { type Served, servePages } from "../src/node/serve.js";
import { PLAIN } from "../src/html.js";
import { Site } from "../src/site.js";

const ROOT = findRoot(dirname(fileURLToPath(import.meta.url)));
const KIT = "tamsin-vale";
/** A kit whose pod has entries of several records, matcher judgments and a disagreement between records. */
const JOINED = "priya-natarajan";
/** The pod the demo is given on: Alex's Penicillin allergy is one entry of three records from two hospitals. */
const DEMO = "alex-rivera";

/**
 * The explorer's app, run in Chromium over a small kit's pod: no unit test can say whether the page's script opens a node,
 * hides the files a later act wrote, or fits a phone's width.
 */
describe("The pod explorer in a browser · opening a node, the log's slider, a phone's width", () => {
  let folder: string;
  let served: Served;
  let browser: Browser;
  let data: ExplorerData;
  let tab: Page;
  let joined: ExplorerData;
  let servedJoined: Served;
  let joinedFolder: string;
  let alex: ExplorerData;
  let alexFolder: string;
  let servedAlex: Served;
  const folders: string[] = [];

  /** A kit's pod built and written out as the site, then served. */
  async function site(kit: string): Promise<{
    folder: string;
    data: ExplorerData;
    served: Served;
  }> {
    const vocabulary = await localVocabulary(ROOT);
    const pod = new MemoryFiles("https://pod.example/");
    await featurePod(vocabulary, `conformance/${kit}/${kit}.feature`, pod, {});
    const built = await (
      await Site.build({
        vocabulary: vocabulary.files,
        layout: vocabulary.layout,
        build: vocabulary.build,
        pod,
        lens: vocabulary.config.lens,
        defaultLens: vocabulary.config.lens,
        newStore: () => new OxigraphStore(),
        name: kit,
        at: "2026-03-03T08:00:00Z",
        ask: `npm run ask -- ${kit}`,
        kit,
        chrome: PLAIN,
      })
    ).files();
    const folder = mkdtempSync(join(tmpdir(), "explorer-"));
    for (const [path, bytes] of built) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), bytes);
    }
    return {
      folder,
      data: JSON.parse(
        new TextDecoder().decode(built.get(EXPLORER_FILE)),
      ) as ExplorerData,
      served: await servePages(folder),
    };
  }

  before(async () => {
    const small = await site(KIT);
    folder = small.folder;
    data = small.data;
    served = small.served;
    const big = await site(JOINED);
    folders.push(big.folder);
    joined = big.data;
    servedJoined = big.served;
    joinedFolder = big.folder;
    const person = await site(DEMO);
    folders.push(person.folder);
    alex = person.data;
    alexFolder = person.folder;
    servedAlex = person.served;
    browser = await chromium.launch();
    tab = await browser.newPage();
  });

  after(async () => {
    await browser?.close();
    await served?.close();
    await servedJoined?.close();
    await servedAlex?.close();
    for (const each of [folder, ...folders])
      if (each !== undefined) rmSync(each, { recursive: true, force: true });
  });

  async function opened(width = 1400): Promise<void> {
    await tab.setViewportSize({ width, height: width < 600 ? 800 : 900 });
    await tab.goto(`${served.url}files.html`);
    await tab.waitForSelector(".row", { state: "attached" });
  }

  /** The files the tree lists; the filter lists every file that matches, whichever folder is closed. */
  const files = () => tab.locator('#tree .row[data-go^="p:"]:not(.dir)');

  describe("when a node is clicked", () => {
    it("opens a file in the inspector with its Turtle and a breadcrumb from the pod", async () => {
      await opened();
      const target = data.files.find((file) => file.kind === "record");
      assert.ok(target);
      await tab.fill("#flt", target.path.split("/").at(-1) ?? "");
      await tab.locator(`#tree [data-go="p:${target.path}"]`).click();
      assert.match((await tab.locator("#ins h1").textContent()) ?? "", /\.ttl/);
      await tab.waitForFunction(
        () =>
          !(
            document.getElementById("body")?.textContent ?? "Loading"
          ).startsWith("Loading"),
      );
      assert.match(
        (await tab.locator("#ins pre.code").textContent()) ?? "",
        /@prefix|<| a /,
      );
      assert.ok(await tab.locator("#ins .crumbs a").first().isVisible());
    });

    it("opens a query of the vocabulary with the terms it reads", async () => {
      await opened();
      const query = data.queries.find((each) => each.reads.length > 0);
      assert.ok(query);
      await tab.fill("#flt", query.path.split("/").at(-1) ?? "");
      await tab.locator(`#tree [data-go="q:${query.path}"]`).click();
      await tab.waitForSelector("#ins details.ex");
      assert.ok(await tab.locator("#ins .card i.term").first().isVisible());
    });
  });

  describe("when the pod's root is open", () => {
    it("names, for a folder of the directory table, the layout files that fill it", async () => {
      await opened();
      const cells = await tab
        .locator("#ins table")
        .first()
        .locator("tbody tr td:nth-child(2)")
        .allTextContents();
      assert.ok(cells.length > 0);
      assert.ok(
        cells.some((cell) => cell.trim() !== ""),
        "every row of the layout column is empty",
      );
    });
  });

  describe("when a file or a query is open", () => {
    const cards = async () =>
      tab.locator("#ins .card").evaluateAll((all) =>
        all.map((card) => ({
          title: card.querySelector("h4")?.textContent ?? "",
          text: card.textContent ?? "",
        })),
      );

    it("puts the files that name a file, and those it names, in the card for names, and not under 'Read by'", async () => {
      await opened();
      const target = data.files.find((file) => file.namedBy.length > 0);
      assert.ok(target, "the kit's pod has a file another file names");
      const named = data.files[target.namedBy[0] ?? 0];
      assert.ok(named);
      await tab.fill("#flt", target.path.split("/").at(-1) ?? "");
      await tab.locator(`#tree [data-go="p:${target.path}"]`).click();
      const shown = await cards();
      assert.deepEqual(
        shown.map(({ title }) => title),
        ["Written by", "Read by", "Names and is named by"],
      );
      const read = shown.find(({ title }) => title === "Read by");
      const names = shown.find(
        ({ title }) => title === "Names and is named by",
      );
      assert.ok(read && names);
      const short = named.path.split("/").at(-1)?.slice(0, 8) ?? "";
      assert.ok(names.text.includes(short), "a file that names it is missing");
      assert.ok(
        !read.text.includes(short),
        "a file that names it is under Read by",
      );
    });
  });

  describe("when the log has an act that carries a label", () => {
    it("names the act by its type and its label", async () => {
      await opened();
      const labelled = data.log
        .map((row, at) => ({ row, at }))
        .filter(
          ({ row }) =>
            row.how === "snapshot" &&
            row.label !== undefined &&
            row.type !== undefined &&
            data.terms[row.type]?.label !== undefined,
        );
      assert.ok(
        labelled.length > 0,
        "the kit has a labelled act with a typed term",
      );
      for (const { row, at } of labelled) {
        const shown =
          (await tab.locator(`.act[data-step="${at}"] .what`).textContent()) ??
          "";
        assert.equal(
          shown,
          `${data.terms[row.type ?? ""]?.label} · ${row.label}`,
        );
      }
    });
  });

  describe("when the slider is moved and the page is loaded again", () => {
    it("keeps the act in the address, so that a copied link opens at it", async () => {
      await opened();
      await tab.fill("#rng", "0");
      assert.match(new URL(tab.url()).hash, /step=0$/);
      await tab.reload();
      await tab.waitForSelector(".row", { state: "attached" });
      assert.equal(
        await tab.locator(".act.cur").getAttribute("data-step"),
        "0",
      );
    });
  });

  describe("when the log's slider is moved to the first act", () => {
    it("hides the files that later acts wrote and returns them at the last", async () => {
      await opened();
      const last = data.log.length - 1;
      assert.ok(last > 0, "the kit's pod has more than one act");
      await tab.fill("#flt", ".ttl");
      const atEnd = await files().count();
      await tab.fill("#rng", "0");
      const atStart = await files().count();
      assert.ok(
        atStart < atEnd,
        `${atStart} files after act 0, ${atEnd} at the end`,
      );
      await tab.fill("#rng", String(last));
      assert.equal(await files().count(), atEnd);
      assert.equal(
        await tab.locator(".act.cur").getAttribute("data-step"),
        String(last),
      );
    });
  });

  describe("when a row of the log is picked", () => {
    const picked = () => {
      const at = data.log.findIndex(
        (row) => row.how === "snapshot" && row.act !== undefined,
      );
      assert.ok(at >= 0, "the kit's pod has an act that left a snapshot");
      return { at, row: data.log[at] as ExplorerData["log"][number] };
    };

    it("opens the act: its snapshot, its parent, its set hash, its file, and the files it wrote by folder", async () => {
      await opened();
      const { at, row } = picked();
      await tab.locator(`.act[data-step="${at}"]`).click();
      const panel = (await tab.locator("#ins").textContent()) ?? "";
      assert.ok(panel.includes(row.snapshot ?? "?"), "the snapshot");
      assert.ok(panel.includes(row.setHash ?? "?"), "the set hash");
      assert.ok(
        await tab
          .locator(`#ins a[data-go="p:${data.files[row.act ?? 0]?.path}"]`)
          .first()
          .isVisible(),
        "the act's file is a link",
      );
      if (row.parent !== undefined)
        assert.ok(
          panel.includes(data.log[row.parent]?.snapshot ?? "?"),
          "the parent snapshot",
        );
      assert.ok(row.wrote.length > 0, "the act wrote files");
      assert.equal(
        await tab.locator("#ins details.ex li a[data-go^='p:']").count(),
        row.wrote.length,
        "each file it wrote is listed once, under its folder",
      );
    });

    it("lists the kit's steps that fall there, performed or not, and the cases checked after it", async () => {
      await opened();
      const kit = data.kit;
      assert.ok(kit);
      const at = data.log.findIndex(
        (row, index) =>
          row.kitSteps.length > 0 &&
          kit.cases.some((each) => each.row === index),
      );
      assert.ok(at >= 0, "a row with a kit step and a case");
      await tab.locator(`.act[data-step="${at}"]`).click();
      const panel = (await tab.locator("#ins").textContent()) ?? "";
      for (const step of data.log[at]?.kitSteps ?? [])
        assert.ok(panel.includes(step.name), step.name);
      for (const each of kit.cases.filter((one) => one.row === at))
        assert.ok(panel.includes(each.rule), each.rule);
    });

    it("shows loudly a file its snapshot names that the pod does not hold", async () => {
      await tab.route("**/explorer.json", async (route) => {
        const response = await route.fetch();
        const changed = (await response.json()) as ExplorerData;
        const rows = changed.log.map((row, index) =>
          index === 1 ? { ...row, missing: ["records/gone.ttl"] } : row,
        );
        await route.fulfill({ response, json: { ...changed, log: rows } });
      });
      try {
        await opened();
        await tab.locator('.act[data-step="1"]').click();
        const alarm = tab.locator("#ins .missing");
        assert.ok(await alarm.isVisible());
        assert.match((await alarm.textContent()) ?? "", /records\/gone\.ttl/);
      } finally {
        await tab.unroute("**/explorer.json");
      }
    });

    it("has a control that returns to the last act, and a copied address opens the act", async () => {
      await opened();
      const last = data.log.length - 1;
      await tab.locator('.act[data-step="0"]').click();
      assert.equal(
        await tab.locator(".act.cur").getAttribute("data-step"),
        "0",
      );
      assert.match(decodeURIComponent(new URL(tab.url()).hash), /~log/);
      for (const control of ["#ins .back", "#stepline .back"]) {
        await tab.locator('.act[data-step="0"]').click();
        await tab.locator(control).click();
        assert.equal(
          await tab.locator(".act.cur").getAttribute("data-step"),
          String(last),
          control,
        );
      }
      await tab.goto(`${served.url}files.html#%7Elog&step=0`);
      await tab.reload();
      await tab.waitForSelector(".row", { state: "attached" });
      assert.match((await tab.locator("#ins h1").textContent()) ?? "", /Act 0/);
    });
  });

  describe("when a file of the pod is open", () => {
    const open = async (kind: string) => {
      const target = data.files.find((file) => file.kind === kind);
      assert.ok(target, kind);
      return openFile(target);
    };
    const openFile = async (target: ExplorerData["files"][number]) => {
      await opened();
      await tab.fill("#flt", target.path.split("/").at(-1) ?? "");
      await tab.locator(`#tree [data-go="p:${target.path}"]`).click();
      await tab.waitForFunction(
        () =>
          !(
            document.getElementById("body")?.textContent ?? "Loading"
          ).startsWith("Loading"),
      );
      return target;
    };

    it("shows its statements as Turtle, with prefixes and grouped subjects, and no line a screen cannot hold", async () => {
      await open("record");
      const text = (await tab.locator("#body").textContent()) ?? "";
      assert.match(
        text,
        /^@prefix cascade: <https:\/\/ns\.cascadeprotocol\.org\/cascade#> \./m,
      );
      assert.doesNotMatch(
        text,
        /^(?!@prefix).*<https:\/\/ns\.cascadeprotocol\.org\/cascade#/m,
      );
      assert.match(text, /^ {4}a /m);
      assert.ok(
        text.split("\n").every((line) => line.length < 120),
        "a line is longer than 120 characters",
      );
      const [wide, shown] = await tab
        .locator("#body")
        .evaluate((pre) => [pre.scrollWidth, pre.clientWidth]);
      assert.ok((wide ?? 0) <= (shown ?? 0), `${wide} > ${shown}`);
    });

    it("makes each IRI that names another file of the pod a numbered link that opens it", async () => {
      await open("revision");
      const links = tab.locator("#body a[data-go^='p:']");
      assert.ok((await links.count()) > 0, "no link in the Turtle");
      assert.ok((await tab.locator("#body .num").count()) > 0);
      const go = (await links.first().getAttribute("data-go")) ?? "";
      await links.first().click();
      assert.equal(
        await tab.locator("#ins .crumbs b").textContent(),
        go
          .slice(2)
          .split("/")
          .at(-1)
          ?.replace(/^([0-9a-f]{8})[0-9a-f-]{20,}/, "$1…"),
      );
    });

    it("lists the queries whose WHERE uses its terms under 'Read by', marked as approximate", async () => {
      const target = await open("record");
      const terms = (target.terms ?? []).map((index) => data.termList[index]);
      const readers = data.queries.filter((query) =>
        query.reads.some((term) => terms.includes(term)),
      );
      assert.ok(readers.length > 0, "a query reads a term of a record");
      const read = tab.locator("#ins .card", { hasText: "Read by" });
      assert.ok((await read.locator("a[data-go^='q:']").count()) > 0);
      assert.match((await read.textContent()) ?? "", /approximate/i);
    });

    it("makes a document's subject, which is the hash of its bytes, a link to the bytes", async () => {
      const bytes = data.files.find(
        (each) => each.kind === "bytes" && each.document !== undefined,
      );
      assert.ok(bytes, "the pod stores bytes under a document");
      const document = data.files[bytes.document ?? -1];
      assert.ok(document);
      await openFile(document);
      assert.ok(
        (await tab.locator(`#body a[data-go="p:${bytes.path}"]`).count()) > 0,
        "the Turtle does not link the bytes",
      );
      assert.ok(
        (await tab
          .locator("#ins .card", { hasText: "Names and is named by" })
          .locator(`a[data-go="p:${bytes.path}"]`)
          .count()) > 0,
        "the card for names does not list the bytes",
      );
    });
  });

  /** The joined kit's pod, opened. */
  async function openedJoined(width = 1400): Promise<void> {
    await tab.setViewportSize({ width, height: width < 600 ? 800 : 900 });
    await tab.goto(`${servedJoined.url}files.html`);
    await tab.waitForSelector(".row", { state: "attached" });
  }

  /** A node of the joined pod, opened from its address. */
  async function joinedAt(id: string, ready: string): Promise<void> {
    await openedJoined();
    await tab.goto(`${servedJoined.url}files.html#${encodeURIComponent(id)}`);
    await tab.waitForSelector(ready);
  }

  const pathOf = (index: number | undefined, from = data): string =>
    from.files[index ?? -1]?.path ?? "";

  const entryWhere = (
    from: ExplorerData,
    predicate: (entry: ExplorerEntry) => boolean,
  ): ExplorerEntry => {
    for (const view of from.views) {
      const entry = view.entries.find(predicate);
      if (entry !== undefined) return entry;
    }
    throw new Error("the kit's pod has no such entry");
  };
  const fileOfEntry = (entry: ExplorerEntry): string =>
    entry.id.split("#")[0] ?? "";

  describe("when an act's kit steps and cases are shown", () => {
    it("opens a kit case to the steps its example states, with their tables", async () => {
      await openedJoined();
      const found = joined.kit?.cases.find((each) =>
        each.steps?.some((step) => step.table !== undefined),
      );
      assert.ok(found?.steps, "a case with a table");
      await tab.locator(`.act[data-step="${found.row}"]`).click();
      const open = tab.locator("#ins details.case", { hasText: found.example });
      await open.locator("summary").first().click();
      const step = found.steps.find((each) => each.table !== undefined);
      assert.equal(
        await open.locator("table").first().locator("tbody tr").count(),
        (step?.table?.length ?? 1) - 1,
      );
    });
  });

  describe("when a materialized view is open", () => {
    it("opens an entry as one column for each record it joins, the fields they disagree on shaded", async () => {
      const entry = entryWhere(joined, (each) =>
        each.fields.some((field) => field.disagree),
      );
      await joinedAt(`p:${entry.id}`, "#ins table.et");
      const table = tab.locator("#ins table.et");
      assert.equal(
        await table.locator("thead th").count(),
        2 + entry.members.length + (entry.others?.length ?? 0),
        "a column for the field, the entry and each record",
      );
      assert.equal(
        await table.locator("tbody tr.diff").count(),
        entry.fields.filter((field) => field.disagree).length,
      );
      assert.equal(
        await table.locator("tbody tr").count(),
        entry.fields.length,
      );
    });
  });

  describe("when a record is open", () => {
    const multiple = () => {
      const record = joined.files.find(
        (each) => each.kind === "record" && (each.arrivals?.length ?? 0) > 1,
      );
      assert.ok(record?.arrivals);
      return record;
    };

    it("lists its arrivals in time order: the revision, the version it sets and the act that wrote it", async () => {
      const record = multiple();
      await joinedAt(`p:${record.path}`, "#ins table.arrivals tbody tr");
      const rows = tab.locator("#ins table.arrivals tbody tr");
      assert.equal(await rows.count(), record.arrivals?.length);
      const revisions = await rows
        .locator("td:nth-child(2) a")
        .evaluateAll((links) =>
          links.map((link) => link.getAttribute("data-go")),
        );
      assert.deepEqual(
        revisions,
        record.arrivals?.map(
          (arrival) => `p:${pathOf(arrival.revision, joined)}`,
        ),
      );
      assert.ok(
        (await rows.first().locator("td a[data-step]").count()) > 0,
        "the act that wrote the revision",
      );
    });

    it("follows a revision's version to the version file, and links the entry that shows the record", async () => {
      const record = multiple();
      const version = record.arrivals?.[0]?.version;
      assert.ok(version !== undefined);
      assert.ok(record.entry !== undefined, "the record is in an entry");
      await joinedAt(`p:${record.path}`, "#ins table.arrivals tbody tr");
      assert.ok(
        await tab
          .locator(`#ins a[data-go="p:${record.entry}"]`)
          .first()
          .isVisible(),
      );
      await tab
        .locator(
          `#ins table.arrivals a[data-go="p:${pathOf(version, joined)}"]`,
        )
        .first()
        .click();
      assert.match((await tab.locator("#ins h1").textContent()) ?? "", /\.ttl/);
      assert.ok(
        (await tab.locator("#ins .crumbs").textContent())?.includes(
          pathOf(version, joined).split("/")[1] ?? "?",
        ),
      );
    });
  });

  describe("when a judgment is open", () => {
    const by = (who: "matcher" | "person") => {
      const found = joined.files.find((each) => each.judgment?.by === who);
      assert.ok(found?.judgment, who);
      return { path: found.path, judgment: found.judgment };
    };

    it("names the rule a matcher's judgment was made under, and opens the query the rule's hash finds", async () => {
      const { path, judgment } = by("matcher");
      const rule = joined.matcherRules[judgment.rule ?? -1];
      const query = joined.queries[rule?.query ?? -1];
      assert.ok(query, "the rule names a query");
      await joinedAt(`p:${path}`, "#ins .judging");
      const link = tab.locator(`#ins .judging a[data-go="q:${query.path}"]`);
      assert.ok(await link.first().isVisible());
      assert.match(
        (await tab.locator("#ins .judging").textContent()) ?? "",
        /hash/,
      );
      await link.first().click();
      assert.ok(
        (await tab.locator("#ins .crumbs").textContent())?.includes(query.name),
      );
    });
  });

  describe("when a query is open", () => {
    const ordered = () =>
      joined.queries.filter((each) => each.order !== undefined);
    const earlier = (each: ExplorerData["queries"][number]) =>
      ordered().filter(
        (other) =>
          (other.order ?? 0) < (each.order ?? 0) &&
          other.writes.some((term) => each.reads.includes(term)),
      );
    const derivation = () => {
      const found = ordered().find((each) => earlier(each).length > 1);
      assert.ok(found, "a derivation that reads what earlier ones derived");
      return found;
    };

    it("says its step of the build, and lists what it reads from the derivations that ran before it", async () => {
      const found = derivation();
      await joinedAt(`q:${found.path}`, "#ins details.ex");
      assert.match(
        (await tab.locator("#ins .chips").textContent()) ?? "",
        new RegExp(`step ${(found.order ?? 0) + 1} of ${ordered().length}`),
      );
      const listed = await tab
        .locator("#ins table.derivedby a[data-go^='q:']")
        .evaluateAll((links) =>
          links.map((link) => link.getAttribute("data-go")),
        );
      assert.deepEqual(
        [...listed].sort(),
        earlier(found)
          .map((other) => `q:${other.path}`)
          .sort(),
      );
    });
  });

  describe("when the Solid chain is shown", () => {
    it("marks, on each file of the chain, which hop it is, and follows each triple's object to the next file", async () => {
      await opened();
      for (const [index, hop] of data.chain.entries()) {
        await tab.goto(
          `${served.url}files.html#${encodeURIComponent(`p:${pathOf(hop.file)}`)}`,
        );
        const marked = tab.locator("#ins .hops .hop.hl");
        await marked.waitFor();
        assert.equal(await marked.count(), 1);
        assert.equal(
          ((await marked.locator(".n").first().textContent()) ?? "").trim(),
          String(index + 1),
        );
        const next = hop.triples.find((triple) => triple.go !== undefined);
        if (next?.go !== undefined)
          assert.ok(
            await marked
              .locator(`a[data-go="p:${pathOf(next.go)}"]`)
              .first()
              .isVisible(),
            `the link from hop ${index + 1}`,
          );
      }
    });
  });
  const penicillin = (): ExplorerEntry =>
    entryWhere(
      alex,
      (each) => /penicillin/i.test(each.label) && each.members.length === 3,
    );

  /** The first record whose revision names a document that names its bytes. */
  const walkOf = (from: ExplorerData) => {
    for (const record of from.files)
      for (const arrival of record.arrivals ?? []) {
        const revision = from.files[arrival.revision];
        for (const document of revision?.names ?? []) {
          const bytes = from.files[document]?.names.find(
            (each) => from.files[each]?.kind === "bytes",
          );
          if (from.files[document]?.kind === "document" && bytes !== undefined)
            return { record, revision: arrival.revision, document, bytes };
        }
      }
    throw new Error("the kit's pod has no record with bytes");
  };

  const demos = [
    {
      name: "Alex's pod",
      data: () => alex,
      url: () => servedAlex.url,
      folder: () => alexFolder,
      entry: penicillin,
    },
    {
      name: "the joined kit's pod",
      data: () => joined,
      url: () => servedJoined.url,
      folder: () => joinedFolder,
      entry: () => entryWhere(joined, (each) => each.members.length > 1),
    },
  ];

  describe("when the demo's eight stops are walked", () => {
    const ANSWER = [
      { allergenName: { value: "Penicillin" }, reaction: { value: "Hives" } },
      { allergenName: { value: "Latex" }, reaction: { value: "Rash" } },
    ];
    const askedOf = (from: ExplorerData): string => {
      const question = from.queries.find((each) =>
        each.path.endsWith("questions/pod/My active allergies.rq"),
      )?.question;
      assert.ok(question);
      return question;
    };

    before(() => {
      for (const demo of demos) {
        const from = demo.data();
        writeFileSync(
          join(demo.folder(), "answers.json"),
          JSON.stringify({
            [from.pod.lens]: { [askedOf(from)]: { rows: ANSWER } },
          }),
        );
      }
    });

    after(() => {
      for (const demo of demos)
        rmSync(join(demo.folder(), "answers.json"), { force: true });
    });

    const stop = async (
      demo: (typeof demos)[number],
      name: string,
    ): Promise<void> => {
      await tab.setViewportSize({ width: 1440, height: 900 });
      await tab.goto(`${demo.url()}files.html`);
      await tab.waitForSelector(".row", { state: "attached" });
      await tab
        .locator(".stop")
        .filter({ hasText: new RegExp(`^${name}$`) })
        .click();
    };
    const open = async (id: string): Promise<void> => {
      await tab.fill("#flt", id.slice(2));
      await tab.locator(`#tree [data-go="${id}"]`).click();
    };
    const at = async (): Promise<string> =>
      decodeURIComponent(new URL(tab.url()).hash.slice(1));
    const actOf = (from: ExplorerData, type: string): number =>
      from.log.findIndex((row) => row.type === type);

    for (const demo of demos) {
      describe(`on ${demo.name}`, () => {
        it("stop 1, the pod: the flow strip from stored files to the views' folder", async () => {
          await stop(demo, "Pod");
          assert.deepEqual(
            await tab.locator("#ins .flow .cap").allTextContents(),
            [
              "stored in the pod",
              "the lens",
              "derived state, in no file",
              "view definitions",
              "materialized views",
            ],
          );
          assert.equal(
            (await tab.locator("#ins .flow .box").count()) >= 5,
            true,
          );
        });

        it("stop 2, the log: act 1 shows the files it wrote and the pod as it stood after it", async () => {
          const data = demo.data();
          await stop(demo, "Log");
          await tab.locator('#log .act[data-step="1"]').click();
          assert.match(
            (await tab.locator("#ins h1").textContent()) ?? "",
            /^Act 1 of/,
          );
          const wrote = data.log[1]?.wrote.length ?? -1;
          assert.match(
            (await tab.locator("#ins .chips .pill.new").textContent()) ?? "",
            new RegExp(`^\\+${wrote} files?$`),
          );
          const visible = data.files.filter(
            (file) => file.writer === "build" || file.writer <= 1,
          ).length;
          assert.match(
            (await tab.locator("#stepline").textContent()) ?? "",
            new RegExp(`${visible} of ${data.files.length} files`),
          );
          const rebuilt = data.files.filter(
            (file) =>
              file.writer === "build" &&
              (file.path.toLowerCase().includes(".") ||
                (file.label ?? "").toLowerCase().includes(".")),
          ).length;
          assert.ok(rebuilt > 0, "the pod has files the build wrote");
          await tab.fill("#flt", ".");
          assert.equal(
            await tab.locator("#tree .row.built").count(),
            rebuilt,
            "the files shown as rebuilt",
          );
        });

        it("stop 3, acts 3 and 6: a hand entry, then a matcher run with its parent snapshot, its judgments and a kit case", async () => {
          const data = demo.data();
          await stop(demo, "Log");
          const hand = actOf(data, "cascade:HandEntrySession");
          await tab.locator(`#log .act[data-step="${hand}"]`).click();
          assert.match(
            (await tab.locator("#ins h1").textContent()) ?? "",
            new RegExp(`^Act ${hand} of`),
          );
          // A run that finds nothing to file writes its act alone, and the first of them may be that.
          const run = data.log.findIndex(
            (each) =>
              each.type === "cascade:MatcherRun" &&
              each.wrote.some((index) =>
                pathOf(index, data).startsWith("judgments/"),
              ),
          );
          assert.ok(run >= 0, "a matcher run that wrote judgments");
          const row = data.log[run];
          assert.ok(row?.parent !== undefined, "a matcher run has a parent");
          await tab.locator(`#log .act[data-step="${run}"]`).click();
          assert.ok(
            await tab
              .locator(`#ins dl.kv a[data-step="${row.parent}"]`)
              .isVisible(),
            "the parent snapshot's link",
          );
          const judged = row.wrote.filter((index) =>
            pathOf(index, data).startsWith("judgments/"),
          ).length;
          assert.ok(judged > 0, "the run wrote judgments");
          const wroteKind = (kind: string): number =>
            data.files.filter(
              (file) => file.kind === kind && file.writer === run,
            ).length;
          assert.ok(
            wroteKind("judgment") > 0,
            "the data's judgments of the run",
          );
          assert.equal(
            wroteKind("assertion"),
            wroteKind("judgment"),
            "an assertion for each judgment",
          );
          assert.equal(
            wroteKind("judgment") + wroteKind("assertion"),
            judged,
            "the files under judgments/ are the run's judgments and their assertions",
          );
          const folders = await tab
            .locator("#ins details.ex > summary")
            .allTextContents();
          const listed = folders
            .filter((text) => text.startsWith("judgments/"))
            .reduce((sum, text) => sum + Number(/\+(\d+)/.exec(text)?.[1]), 0);
          assert.equal(listed, judged, "the judgments the run wrote");
          const cases =
            data.kit?.cases.filter((each) => each.row === run) ?? [];
          assert.ok(cases.length > 0, "a kit case is checked after the run");
          assert.equal(
            await tab.locator("#ins details.case").count(),
            cases.length,
          );
          await tab.locator("#ins details.case > summary").first().click();
          assert.ok(
            (await tab.locator("#ins details.case[open] ol.steps li").count()) >
              0,
          );
        });

        it("stop 4, records: a record's revision, the document it links first, and the bytes the document links first, each one click from the last", async () => {
          const data = demo.data();
          const walk = walkOf(data);
          await stop(demo, "Records");
          assert.equal(await at(), `p:${walk.record.path}`);
          assert.equal(
            ((await tab.locator(".stop.on").textContent()) ?? "").trim(),
            "Records",
          );
          await tab
            .locator(
              `#ins table.arrivals a[data-go="p:${pathOf(walk.revision, data)}"]`,
            )
            .click();
          await tab.waitForSelector("#notes ol.notes li");
          const toDocument = tab
            .locator("#notes ol.notes li:first-child a[data-go]")
            .first();
          assert.equal(
            await toDocument.getAttribute("data-go"),
            `p:${pathOf(walk.document, data)}`,
            "link 1 of the revision",
          );
          await toDocument.click();
          await tab.waitForSelector("#notes ol.notes li");
          const toBytes = tab
            .locator("#notes ol.notes li:first-child a[data-go]")
            .first();
          assert.equal(
            await toBytes.getAttribute("data-go"),
            `p:${pathOf(walk.bytes, data)}`,
            "link 1 of the document",
          );
          await toBytes.click();
          assert.equal(await at(), `p:${pathOf(walk.bytes, data)}`);
          assert.match(pathOf(walk.bytes, data), /^attachments\//);
        });

        it("stop 5, judgments: a matcher's judgment with its verdict, its rule and the rule's query matched by hash", async () => {
          const data = demo.data();
          await stop(demo, "Judgments");
          assert.match(
            (await tab.locator("#ins h1").textContent()) ?? "",
            /judgments\//,
          );
          const found = data.files.find(
            (each) => each.judgment?.by === "matcher",
          );
          assert.ok(found?.judgment);
          await open(`p:${found.path}`);
          await tab.waitForSelector("#ins .judging");
          const rule = data.matcherRules[found.judgment.rule ?? -1];
          const query = data.queries[rule?.query ?? -1];
          assert.ok(rule && query);
          const panel =
            (await tab.locator("#ins .judging").textContent()) ?? "";
          assert.match(panel, /the matcher/);
          assert.ok(
            found.judgment.counts !== undefined,
            "the lens gives a row",
          );
          const says = `${found.judgment.counts ? "counts" : "does not count"} under the ${data.pod.lens} lens`;
          assert.ok(
            (await tab.locator("#ins .judging dl.kv dd").allTextContents())
              .map((text) => text.trim())
              .includes(says),
            says,
          );
          assert.ok(panel.includes(rule.hash), "the rule's hash");
          assert.ok(
            await tab
              .locator(`#ins .judging a[data-go="q:${query.path}"]`)
              .isVisible(),
            "the rule's query",
          );
        });

        it(
          "stop 6, the views: the definitions, then a view file with its entries, and an entry with its records side by side",
          { skip: "legacy: replaced by #1124" },
          async () => {
            const data = demo.data();
            const entry = demo.entry();
            await stop(demo, "View definitions");
            assert.match(
              (await tab.locator("#ins h1").textContent()) ?? "",
              /views\//,
            );
            await tab
              .locator(".stop")
              .filter({ hasText: /^Materialized views$/ })
              .click();
            const folder = `${fileOfEntry(entry).split("/").slice(0, -1).join("/")}/`;
            assert.equal(await at(), `p:${folder}`, "the stop's landing");
            assert.equal(
              ((await tab.locator(".stop.on").textContent()) ?? "").trim(),
              "Materialized views",
            );
            assert.equal(
              ((await tab.locator("#ins h1").textContent()) ?? "").trim(),
              folder,
            );
            assert.ok(
              (await tab
                .locator(`#tree [data-go="p:${fileOfEntry(entry)}"]`)
                .count()) > 0 ||
                (await tab
                  .locator("#ins", {
                    has: tab.locator(`a[data-go="p:${fileOfEntry(entry)}"]`),
                  })
                  .count()) > 0,
              "the view's file is listed at the landing",
            );
            await open(`p:${fileOfEntry(entry)}`);
            await tab.waitForSelector("#ins table.entries");
            const view = data.views.find(
              (each) => each.file === fileOfEntry(entry),
            );
            assert.equal(
              await tab.locator("#ins table.entries tbody tr").count(),
              view?.entries.length,
            );
            await tab
              .locator(`#ins table.entries a[data-go="p:${entry.id}"]`)
              .click();
            await tab.waitForSelector("#ins table.et");
            assert.equal(
              await tab.locator("#ins table.et thead th").count(),
              2 + entry.members.length + (entry.others?.length ?? 0),
            );
            const disagreeing = entry.fields.filter((field) => field.disagree);
            assert.equal(
              await tab.locator("#ins table.et tbody tr.diff").count(),
              disagreeing.length,
            );
            if (data === alex) {
              const shaded = (
                await tab
                  .locator("#ins table.et tbody tr.diff td:first-child")
                  .allTextContents()
              ).map((text) => text.trim());
              for (const field of ["allergen name", "allergen code"])
                assert.ok(shaded.includes(field), `${field} in ${shaded}`);
              assert.equal(entry.within.length, 2, "two judgments join them");
              assert.equal(await tab.locator("#ins .within li").count(), 2);
            }
          },
        );

        it("stop 7, queries: a derivation with its build step and what it reads, then a question with its view and its answer", async () => {
          const data = demo.data();
          const steps = data.queries.filter((each) => each.order !== undefined);
          const derivation = data.queries.find((each) =>
            each.path.endsWith("derivations/entries.rq"),
          );
          assert.ok(derivation?.order !== undefined);
          await stop(demo, "Queries");
          assert.match(
            (await tab.locator("#ins h1").textContent()) ?? "",
            /queries\//,
          );
          await open(`q:${derivation.path}`);
          await tab.waitForSelector("#ins details.ex[open] pre.code");
          assert.match(
            (await tab.locator("#ins .chips .pill.kit").textContent()) ?? "",
            new RegExp(
              `^build step ${derivation.order + 1} of ${steps.length}$`,
            ),
          );
          assert.ok(
            derivation.added?.some(([added]) => added === "cascade:inEntry"),
            "the data says it adds cascade:inEntry",
          );
          for (const card of ["Output", "Writes"])
            assert.ok(
              (await tab
                .locator("#ins .card", {
                  has: tab.locator("h4", { hasText: card }),
                })
                .locator('i.term[data-term="cascade:inEntry"]')
                .count()) > 0,
              `the ${card} card says it adds cascade:inEntry`,
            );
          const before = await tab
            .locator("#ins table.derivedby td.num")
            .allTextContents();
          assert.ok(before.length > 0, "earlier derivations it reads");
          for (const step of before)
            assert.ok(Number(step) <= derivation.order, step);
          assert.deepEqual(
            before.map(Number),
            steps
              .filter(
                (each) =>
                  (each.order ?? Infinity) < (derivation.order ?? 0) &&
                  each.writes.some((term) => derivation.reads.includes(term)),
              )
              .map((each) => (each.order ?? 0) + 1)
              .sort((a, b) => a - b),
            "the derivations whose added terms it reads, by step",
          );
          const question = data.queries.find((each) =>
            each.path.endsWith("questions/pod/My active allergies.rq"),
          );
          assert.ok(question);
          await open(`q:${question.path}`);
          await tab.waitForSelector("#ins table.reads");
          assert.ok(
            (await tab.locator("#ins table.reads tbody tr").count()) > 0,
            "the view it reads",
          );
          const answer = "#ins h3:has-text('Answer') ~ .tw-x table";
          assert.deepEqual(
            await tab.locator(`${answer} thead th`).allTextContents(),
            ["allergenName", "reaction"],
          );
          assert.deepEqual(
            await tab
              .locator(`${answer} tbody tr`)
              .evaluateAll((all) =>
                all.map((each) =>
                  [...each.querySelectorAll("td")].map(
                    (cell) => cell.textContent,
                  ),
                ),
              ),
            ANSWER.map((row) => [row.allergenName.value, row.reaction.value]),
          );
        });

        it(
          "stop 8, how an app finds things: the four hops from the card to a view, each link the next hop",
          { skip: "legacy: replaced by #1124" },
          async () => {
            const data = demo.data();
            await stop(demo, "Pod");
            assert.equal(
              await tab.locator("#ins .hops .hop").count(),
              data.chain.length + 1,
            );
            await tab
              .locator(".stop")
              .filter({ hasText: /^How an app finds things$/ })
              .click();
            for (const [index, hop] of data.chain.entries()) {
              assert.equal(
                (
                  (await tab
                    .locator("#ins .hop.hl .n")
                    .first()
                    .textContent()) ?? ""
                ).trim(),
                String(index + 1),
              );
              const next = hop.triples.find(
                (each) => each.go !== undefined,
              )?.go;
              if (next === undefined) break;
              await tab
                .locator(`#ins .hop.hl a[data-go="p:${pathOf(next, data)}"]`)
                .first()
                .click();
              assert.equal(await at(), `p:${pathOf(next, data)}`);
            }
            const view = data.chain
              .at(-1)
              ?.registrations?.find((each) => each.file !== undefined)?.file;
            assert.ok(view !== undefined, "the type index registers a view");
            await tab
              .locator(`#ins .hop.hl a[data-go="p:${pathOf(view, data)}"]`)
              .first()
              .click();
            assert.equal(await at(), `p:${pathOf(view, data)}`);
          },
        );
      });
    }
  });

  describe("on a phone's width", () => {
    it("shows one pane at a time under tabs, with no sideways scroll in any", async () => {
      await opened(390);
      for (const pane of ["tree", "ins", "log"]) {
        await tab.click(`[data-pane="${pane}"]`);
        assert.equal(await tab.locator(".pane.on").count(), 1);
        const [scroll, inner] = await tab.evaluate(() => [
          document.documentElement.scrollWidth,
          window.innerWidth,
        ]);
        assert.ok(scroll <= (inner ?? 0), `${pane}: ${scroll} > ${inner}`);
      }
    });
  });
});
