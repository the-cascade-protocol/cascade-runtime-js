import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { keptStore, type StoreCalls } from "@cascade-runtime/pod-store/node";
import { openPod, type Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { storePages } from "../src/store-pages.js";

// A pod's pages read from the store's calls (#1124). Priya's kit: Kestrel Harbor sends her aspirin allergy through
// Apple Health (E2) and as a C-CDA (E3), each active; Priya claims the profiles each names; the matcher joins the two by their one code (M2), so the pod
// holds one allergy entry of two records.

const KIT = "priya-natarajan";
const APP = { name: "cascade-site-tests", version: "0.0.0" };

/** The cells of each body row of the page's table under the heading, as text. */
function rowsUnder(page: string, heading: string | undefined): string[][] {
  const start = heading === undefined ? 0 : page.indexOf(`<h2>${heading}</h2>`);
  assert.ok(start >= 0, `no heading ${heading}`);
  const table = page.slice(start).match(/<tbody>([\s\S]*?)<\/tbody>/);
  if (table === null) return [];
  return [...(table[1] ?? "").matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...(row[1] ?? "").matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) =>
      (cell[1] ?? "").replace(/<[^>]+>/g, "").trim(),
    ),
  );
}

describe("a pod's pages from the store", () => {
  let pod: Pod;
  let pages: Map<string, string>;
  before(async () => {
    pod = await openPod(undefined, { store: keptStore, app: APP });
    const session = await pod.session({ requestingPerson: pod.subject });
    for (const download of [
      join(await kitDownload(KIT, "x-e2"), "apple_health_export"),
      await kitDownload(KIT, "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await session.import(download, { match: false });
      assert.ok(!("written" in imported), JSON.stringify(imported));
      for (const profile of imported.unclaimedProfiles)
        await session.write.judge({
          id: `urn:uuid:${crypto.randomUUID()}`,
          verdict: "about",
          subject: pod.refs.of(pod.subject) ?? pod.subject,
          members: [pod.refs.of(profile) ?? profile],
        });
      if (imported.activity !== undefined) await pod.match(imported.activity);
    }
    pages = storePages(pod.store as unknown as StoreCalls);
  });
  after(() => pod.close());

  it("counts one allergy entry of two records on the front page", () => {
    const front = pages.get("index.html") ?? "";
    const allergy = rowsUnder(front, "What it holds").find(
      ([kind]) => kind === "allergy",
    );
    assert.deepEqual(allergy, ["allergy", "1", "2", "2"]);
  });

  it("lists the aspirin allergy on the allergy page, active, from two sources", () => {
    const page = pages.get("kinds/allergy.html") ?? "";
    assert.deepEqual(
      rowsUnder(page, undefined).map(([name, status, , , sources]) => [
        name,
        status,
        sources,
      ]),
      [["Aspirin", "active", "2"]],
    );
  });

  it("shows the entry's two records, one of them its lead, each linked to its page", () => {
    const [entry] = pages
      .get("kinds/allergy.html")!
      .match(/href="\.\.\/(entries\/[^"]+)"/)!
      .slice(1);
    const page = pages.get(entry!) ?? "";
    const members = rowsUnder(page, "Its records");
    assert.equal(members.length, 2);
    assert.deepEqual(members.map((row) => row[1]).sort(), ["lead", "—"]);
    const linked = [...page.matchAll(/href="\.\.\/(records\/[^"]+)"/g)].map(
      (found) => found[1]!,
    );
    assert.equal(linked.length, 2);
    for (const path of linked) assert.ok(pages.has(path), path);
  });

  it("gives each import a page of what it wrote", () => {
    const imports = rowsUnder(pages.get("index.html") ?? "", "Imports");
    assert.equal(imports.length, 2);
    const written = [...pages.keys()].filter((path) =>
      path.startsWith("imports/"),
    );
    assert.equal(written.length, 2);
    for (const path of written)
      assert.ok(rowsUnder(pages.get(path) ?? "", "What it wrote").length > 0);
  });
});
