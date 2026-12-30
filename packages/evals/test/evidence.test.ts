import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import type { Prepared } from "../src/cases.js";
import {
  type EntryRow,
  passageOf,
  podProvenance,
  unescaped,
} from "../src/evidence.js";
import { evidenceOf } from "../src/record.js";
import {
  type EntryProvenance,
  type Job,
  PASSAGE_CAP,
  type ToolCallRecord,
} from "../src/results.js";
import { downloads, PULL } from "./recorded-downloads.js";

const folder = await mkdtemp(join(tmpdir(), "cascade-evals-evid-"));
after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));

const input = { pod: "p", question: "pod/My procedures" };
const other = { pod: "p", question: "pod/My lab results" };
const absence = {
  what: "a colonoscopy",
  coverage: "every procedure the pod holds",
  match: { terms: ["colonoscopy"] },
};

const record = (call: number, tool = "ask", at = input): ToolCallRecord => ({
  job: "j",
  call,
  at: "2026-10-31T00:00:00Z",
  tool,
  input: at,
  ok: call !== 1,
  rows: call,
  entries: [],
  milliseconds: 5,
});

/** The evidence of the one absence of a pod-arm answer whose query names `call` of the tool and input `query`. */
async function podEvidence(
  call: number | undefined,
  query = input,
  calls = [record(1), record(2), record(3, "ask", other), record(4)],
) {
  const [found] = await evidenceOf({
    job: { id: "j", arm: "pod" } as Job,
    question: "q",
    answer: {
      items: [
        {
          n: 1,
          facts: [],
          absences: [
            {
              ...absence,
              query: {
                tool: "ask",
                input: query,
                ...(call === undefined ? {} : { call }),
              },
            },
          ],
        },
      ],
    } as never,
    prepared: {} as unknown as Prepared,
    reading: [],
    provenance: () => undefined,
    toolCalls: calls,
  });
  return found!.call;
}

/** The evidence of the one absence of a records-arm answer that names `sources`, or none. */
async function recordsEvidence(sources?: string[]) {
  const [found] = await evidenceOf({
    job: { id: "j", arm: "records" } as Job,
    question: "q",
    answer: {
      items: [{ n: 1, facts: [], absences: [{ ...absence, sources }] }],
    } as never,
    prepared: {
      documents: [
        { file: "a.json", bytes: 10 },
        { file: "b.json", bytes: 20 },
      ],
    } as unknown as Prepared,
    reading: ["a.json", "b.json"],
    read: ["a.json"],
    provenance: () => undefined,
    toolCalls: [],
  });
  return found!;
}

/**
 * For the report, each citation is looked up by program: a file's passage and the download it came from, or a view
 * entry's records, their versions and documents. Nothing here is the model's word. Whether an absence is backed is
 * decided by "Checking what a reply says a pod lacks · checkAbsence()" on cascade-runtime's page; here is only which call the
 * report shows.
 */
describe("Resolving a citation to what it cites · passageOf(), podProvenance(), evidenceOf()", () => {
  describe("passageOf(downloads, cite)", () => {
    const file = "north-2026-10/bundle.json";
    let at: string;
    let lines: string[];
    let resource: Awaited<ReturnType<typeof passageOf>>;
    let line: Awaited<ReturnType<typeof passageOf>>;
    let cut: Awaited<ReturnType<typeof passageOf>>;
    let past: Awaited<ReturnType<typeof passageOf>>;

    before(async () => {
      at = await downloads(join(folder, "passages"));
      lines = (await readFile(join(at, file), "utf8")).split("\n");
      resource = await passageOf(at, {
        file,
        resource: "MedicationRequest/m-1",
      });
      line = await passageOf(at, { file, line: 3 });
      const long = join(folder, "downloads");
      await mkdir(join(long, "d"), { recursive: true });
      await writeFile(
        join(long, "d", "long.json"),
        "x".repeat(PASSAGE_CAP + 5),
      );
      await writeFile(join(long, "d", "two.txt"), "one\ntwo\n");
      cut = await passageOf(long, { file: "d/long.json", line: 1 });
      past = await passageOf(long, { file: "d/two.txt", line: 3 });
    });

    it("returns the resource a citation names, as the file writes it, with its JSON pointer", async () => {
      assert.ok(resource !== undefined);
      assert.equal(resource.pointer, "/entry/7/resource");
      assert.match(resource.text, /Jardiance 10 mg tablet/);
      const bundle = JSON.parse(lines.join("\n")) as {
        entry: { resource: unknown }[];
      };
      assert.deepEqual(JSON.parse(resource.text), bundle.entry[7]!.resource);
      assert.ok(
        lines
          .slice(resource.from - 1, resource.to)
          .join("\n")
          .includes(resource.text),
      );
    });

    it("returns the line a citation names, with the line's number as `from` and `to`", () => {
      assert.deepEqual([line?.from, line?.to, line?.text], [3, 3, lines[2]]);
    });

    it("returns, with the passage, the source and retrieval time of the download the file is in", () => {
      assert.deepEqual(resource?.download, PULL);
    });

    it("cuts a passage at `PASSAGE_CAP` characters and marks it `truncated`", () => {
      assert.equal(cut?.text.length, PASSAGE_CAP);
      assert.equal(cut?.truncated, true);
    });

    it("returns undefined for a line past the file's last", () => {
      assert.equal(past, undefined);
    });
  });

  describe("given a FHIR bundle written on one line", () => {
    it("finds each resource whole, though a string before it holds braces, brackets, quotes and backslashes", async () => {
      const at = join(folder, "minified");
      await mkdir(join(at, "d"), { recursive: true });
      const tricky = 'a } ] " { \\ , [ b \\" \\\\';
      const resources = [
        { resourceType: "Observation", id: "o-1", note: tricky },
        {
          resourceType: "Condition",
          id: "c-1",
          note: [tricky, { x: tricky }],
        },
        { resourceType: "Observation", id: "o-2", note: "after" },
      ];
      const text = JSON.stringify({
        resourceType: "Bundle",
        entry: resources.map((resource) => ({ resource })),
      });
      assert.ok(!text.includes("\n"));
      await writeFile(join(at, "d", "bundle.json"), text);
      for (const [index, resource] of resources.entries()) {
        const passage = await passageOf(at, {
          file: "d/bundle.json",
          resource: `${resource.resourceType}/${resource.id}`,
        });
        assert.deepEqual(JSON.parse(passage!.text), resource);
        assert.equal(passage!.pointer, `/entry/${index}/resource`);
        assert.deepEqual([passage!.from, passage!.to], [1, 1]);
      }
    });
  });

  describe("podProvenance(pod)", () => {
    const entryIri = "urn:cascade:entry:medication";
    const RECORD = "urn:uuid:2850a0da-6ac5-8a57-be08-e8f159b88223";
    const rows: readonly EntryRow[] = [
      { field: "drugName", value: "Jardiance 10 mg tablet", record: RECORD },
      { field: "workflowStatus", value: "active", record: RECORD },
    ];
    let resolve: (
      entry: string,
      rows: readonly EntryRow[],
    ) => EntryProvenance | undefined;
    let entry: EntryProvenance | undefined;

    before(async () => {
      resolve = await podProvenance(
        fileURLToPath(
          new URL("../../test/fixtures/pod-provenance", import.meta.url),
        ),
      );
      entry = resolve(entryIri, rows);
    });

    it("returns the entry's fields as its store rows give them", () => {
      assert.deepEqual(entry?.fields, [
        ["drugName", "Jardiance 10 mg tablet"],
        ["workflowStatus", "active"],
      ]);
    });

    it("returns each record the entry's rows came from, with its id at its source and its address there", () => {
      const [member] = entry!.members;
      assert.equal(member?.sourceId, "story-stopped-medrx-2");
      assert.equal(
        member?.sourceUrl,
        "https://cascade-north.demo.invalid/fhir/MedicationRequest/story-stopped-medrx-2",
      );
    });

    it("returns each version of a record with the time it was observed and where in its document it stood", () => {
      const [revision] = entry!.members[0]!.revisions;
      assert.equal(revision?.observedAsOf, "2026-10-15T00:00:00Z");
      assert.equal(revision?.selector, "/entry/5");
    });

    it("returns the documents the versions were read from, with their server", () => {
      const [revision] = entry!.members[0]!.revisions;
      assert.deepEqual(
        [
          revision?.document?.retrievedOn,
          revision?.document?.author,
          revision?.document?.server,
        ],
        [
          "2026-10-15T00:00:00Z",
          "Cascade North Demo Hospital",
          "https://cascade-north.demo.invalid/fhir",
        ],
      );
    });

    it("returns undefined for an entry the store gives no rows of", () => {
      assert.equal(resolve("urn:cascade:entry:none", []), undefined);
    });
  });

  describe("podProvenance(pod), of a document made to the minute and times with offsets", () => {
    let revisions: EntryProvenance["members"][number]["revisions"];

    before(async () => {
      const pod = await mkdtemp(join(folder, "provenance-"));
      const revision = (name: string, observed: string, document: string) =>
        [
          `<urn:x:${name}> <http://purl.org/pav/revisionOf> <urn:x:record> .`,
          `<urn:x:${name}> <https://ns.cascadeprotocol.org/cascade#observedAsOf> "${observed}"^^<http://www.w3.org/2001/XMLSchema#dateTime> .`,
          `<urn:x:${name}> <http://www.w3.org/ns/prov#wasDerivedFrom> <urn:x:${document}> .`,
        ].join("\n");
      await writeFile(
        join(pod, "records.ttl"),
        [
          // In text order the first of these sorts after the second; in time it is earlier.
          revision("earlier", "2023-05-31T00:00:00+14:00", "padded"),
          revision("later", "2023-05-30T20:00:00Z", "plain"),
          `<urn:x:padded> <http://purl.org/dc/terms/created> "2023-05-31T14:30:00-05:00" .`,
          `<urn:x:padded> <https://ns.cascadeprotocol.org/cascade#paddedDateTime> <urn:x:padded-created> .`,
          `<urn:x:padded-created> <https://ns.cascadeprotocol.org/cascade#paddedDateTimeProperty> <http://purl.org/dc/terms/created> .`,
          `<urn:x:padded-created> <https://ns.cascadeprotocol.org/cascade#timeAsWritten> "202305311430-0500" .`,
          "",
        ].join("\n"),
      );
      const resolve = await podProvenance(pod);
      revisions = resolve("urn:cascade:entry:x", [
        { field: "drugName", value: "x", record: "urn:x:record" },
      ])!.members[0]!.revisions;
    });

    it("sorts the versions by the instant observed", () => {
      assert.deepEqual(
        revisions.map((it) => it.revision),
        ["urn:x:earlier", "urn:x:later"],
      );
    });

    it("gives the time a padded document was made as its source wrote it", () => {
      assert.equal(
        revisions[0]?.document?.createdAsWritten,
        "202305311430-0500",
      );
      assert.equal(revisions[1]?.document?.createdAsWritten, undefined);
    });
  });

  describe("unescaped(text)", () => {
    it("undoes the escapes of a Turtle string: quote, backslash, newline, tab and carriage return", () => {
      assert.equal(
        unescaped('a \\"b\\" \\\\ c\\nd\\te\\rf'),
        'a "b" \\ c\nd\te\rf',
      );
    });
  });

  describe("given an absence of the pod arm (`evidenceOf()`)", () => {
    it("returns the tool call the absence names by number", async () => {
      assert.equal((await podEvidence(2))?.call, 2);
    });

    it("returns null when the number is no call's, or is a call of another input", async () => {
      assert.equal(await podEvidence(99), null);
      assert.equal(await podEvidence(3), null);
    });

    it("returns the first call of the absence's tool and input that succeeded when it names no number", async () => {
      assert.equal((await podEvidence(undefined))?.call, 2);
    });
  });

  describe("given an absence of the records arm (`evidenceOf()`)", () => {
    it("returns `stated: true` and the files the absence names, each with whether the job read it and its size", async () => {
      const named = await recordsEvidence(["b.json"]);
      assert.equal(named.stated, true);
      assert.deepEqual(named.files, [
        { file: "b.json", read: false, bytes: 20 },
      ]);
    });

    it("returns `stated: false` and every file the arm was given, when the absence names none", async () => {
      const defaulted = await recordsEvidence();
      assert.equal(defaulted.stated, false);
      assert.deepEqual(defaulted.files, [
        { file: "a.json", read: true, bytes: 10 },
        { file: "b.json", read: false, bytes: 20 },
      ]);
    });
  });
});
