import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { openPod, type Pod } from "cascade-runtime";
import { kitDownload } from "cascade-runtime/fixtures";
import { lackingAuditLayout, tryRefsWrites } from "./try-refs-writes.js";
import { APP } from "./writing.js";

// `npm run try:refs-writes` on Priya's small pod: each of its five steps prints its part, and nothing is sent anywhere
// unless a key is set.

describe("The script that tries references and writes prints each of its five steps · try:refs-writes", () => {
  let pod: Pod;
  before(async () => {
    pod = await openPod(undefined, { app: APP });
    for (const download of [
      join(await kitDownload("priya-natarajan", "x-e2"), "apple_health_export"),
      await kitDownload("priya-natarajan", "kestrel-harbor-health-summary.xml"),
    ]) {
      const imported = await pod.import(download, {
        match: false,
        claimProfiles: (named) => named,
      });
      assert.equal(imported.refused, undefined, imported.refused);
    }
  });
  after(() => pod.close());

  const refused = (() => {
    throw new Error("nothing is sent without a key");
  }) as unknown as typeof fetch;

  it("lists lab results with references, names exactly the three bad ones, and leaves an audit record of the session's person and app; with no key it estimates and sends nothing", async () => {
    const said: string[] = [];
    const tried = await tryRefsWrites({
      pod,
      say: (line) => said.push(line),
      env: {},
      fetch: refused,
    });
    assert.ok(tried.rows.length >= 2);
    for (const { ref } of tried.rows)
      assert.match(ref ?? "", /^lab-result@e:[0-9a-f]{12}$/);

    const { badlyWritten, naming, wrongKind, valid } = tried.checked;
    assert.deepEqual(tried.invalid, [badlyWritten, naming, wrongKind]);
    assert.deepEqual(pod.refs.check(valid), { invalid: [] });

    const [note] = pod.refs.resolve([tried.annotation]);
    assert.equal(note?.is, "annotation");
    assert.deepEqual(
      {
        action: tried.audit?.action,
        outcome: tried.audit?.outcome,
        person: tried.audit?.requestedBy?.name,
        app: tried.audit?.app,
        wrote: tried.audit?.entities,
      },
      {
        action: "annotate",
        outcome: "succeeded",
        person: "the patient",
        app: `pkg:npm/${APP.name}@${APP.version}`,
        wrote: [note?.iri],
      },
    );

    assert.ok(tried.lists.after.length < tried.lists.before.length);
    assert.equal(tried.tokens, undefined);
    const headings = [1, 2, 3, 4, 5].map((step) =>
      said.findIndex(
        (line) =>
          line.startsWith(`\n${step}. `) || line.startsWith(`${step}. `),
      ),
    );
    assert.ok(headings.every((at) => at >= 0));
    assert.deepEqual(
      headings,
      [...headings].sort((a, b) => a - b),
    );
    assert.ok(
      said.some((line) =>
        /for the patient \(person:[^)]+\) by pkg:npm\//.test(line),
      ),
    );
    assert.ok(
      said.some((line) => /estimate, not a count: characters \/ 4/.test(line)),
    );
  });

  it("with a key counts both lists for the model named, and never prints the key", async () => {
    const asked: { key?: string; model?: string }[] = [];
    const counting = (async (_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      asked.push({
        key: headers["x-api-key"],
        model: (JSON.parse(String(init.body)) as { model: string }).model,
      });
      return Response.json({ input_tokens: 100 * asked.length });
    }) as unknown as typeof fetch;
    const said: string[] = [];
    const tried = await tryRefsWrites({
      pod,
      say: (line) => said.push(line),
      env: {
        ANTHROPIC_API_KEY: "sk-test-key",
        TRY_REFS_WRITES_MODEL: "claude-test",
      },
      fetch: counting,
    });
    assert.deepEqual(tried.tokens, {
      model: "claude-test",
      before: 100,
      after: 200,
    });
    assert.deepEqual(asked, [
      { key: "sk-test-key", model: "claude-test" },
      { key: "sk-test-key", model: "claude-test" },
    ]);
    assert.ok(said.every((line) => !line.includes("sk-test-key")));
  });

  it("stops with one line, naming the folder and the checkout, for a vocabulary whose pod layout files no audit record", async () => {
    const folder = await mkdtemp(join(tmpdir(), "trw-v-"));
    try {
      await mkdir(join(folder, "runtime"));
      const layout = join(folder, "runtime", "pod-layout.ttl");
      await writeFile(layout, "# no audit record here\n");
      const message = await lackingAuditLayout({
        folder,
        source: "sibling",
        commit: "0123456789abcdef",
      });
      assert.ok(message?.includes(folder));
      assert.ok(message?.includes("01234567"));
      assert.ok(
        message?.includes("checkout --detach origin/epic/1279-refs-writes"),
      );
      assert.ok(!message?.includes("\n"));
      await writeFile(layout, "cascade:WriteAuditRecord a cascade:Kind .\n");
      assert.equal(
        await lackingAuditLayout({ folder, source: "sibling" }),
        undefined,
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
