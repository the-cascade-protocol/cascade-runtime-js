import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { pullFiles } from "@cascade-runtime/fhir-pull";
import {
  CorePod,
  importersNamed,
  MemoryFiles,
  OxigraphStore,
  StoryTime,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { CurrentRevisions } from "../src/index.js";
import {
  Entries,
  EntryRows,
  keptStore,
  newPodStore,
  PodIndex,
} from "../src/node.js";
import { probing, type Seen } from "@cascade-runtime/runtime/probe";
import { ownerAbout } from "./claims.js";
import { vocabulary } from "./fixtures.js";

const SUBJECT = "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70";

/**
 * With `CASCADE_SPANS` set, an import is probed, which runs its concurrent work one piece at a time, and its own spans
 * that took a twentieth of its time or more are told, longest first. Unset, nothing is probed, so the times are as an
 * app sees them.
 */
const bySpan = process.env["CASCADE_SPANS"] !== undefined;
const imported = <T>(run: () => Promise<T>) =>
  bySpan ? probing(run) : run().then((result) => ({ result, seen: undefined }));

function spans(seen: Seen | undefined, total: number): void {
  if (seen === undefined) return;
  for (const [name, { calls, wallMs }] of [...seen.spans]
    .filter(([, { wallMs }]) => wallMs >= total / 20)
    .sort(([, a], [, b]) => b.wallMs - a.wallMs))
    console.log(`  ${name}: ${wallMs.toFixed(1)} ms (${String(calls)} calls)`);
}

/**
 * `node dist/test/time-import.js <Bundle .json.gz>`, a tool, not a test: a FHIR Bundle pulled into a new pod with no
 * build, the files the import wrote taken into the store, and how long each part took; then the two entry calls on
 * the result; then what the store works out, for every record and for one record of the largest entry, as after a
 * write that touched it.
 */
const [, , path] = process.argv;
if (path === undefined) throw new Error("name a FHIR Bundle, gzipped");
const ADDRESS = "https://pod.example/";
const FHIR_BASE = "https://synthea.demo.invalid/fhir";
const ms = (since: number): string =>
  `${(performance.now() - since).toFixed(1)} ms`;
const timed = <T>(what: string, work: () => T): T => {
  const since = performance.now();
  const done = work();
  console.log(`${what}: ${ms(since)}`);
  return done;
};

const bundle = JSON.parse(
  new TextDecoder().decode(gunzipSync(readFileSync(path))),
) as {
  entry: { fullUrl?: string; resource: { resourceType: string; id: string } }[];
};
atServer(bundle);
const patient = bundle.entry.find(
  ({ resource }) => resource.resourceType === "Patient",
)?.resource.id;
if (patient === undefined) throw new Error(`${path} has no Patient`);
const exported = new MemoryFiles("https://export.example/");
for (const [name, bytes] of pullFiles(
  {
    fhirBase: FHIR_BASE,
    patient,
    source: "Synthea",
    retrievedAt: "2026-11-01T09:00:00Z",
    bundle,
  },
  "pull",
))
  await exported.write(name, bytes);
console.log(`${bundle.entry.length} resources`);

const files = new MemoryFiles(ADDRESS);
/** What the import wrote, with the statements of the files the runtime wrote from triples. */
const taken: WrittenFile[] = [];
const store = newPodStore();
const index = new PodIndex(store, files, ADDRESS);
const time = new StoryTime();
time.begin("2026-11-01T09:05:00Z");
const pod = new CorePod({
  runtime: await thisRuntime(),
  pod: files,
  address: ADDRESS,
  subject: SUBJECT,
  title: "",
  vocabulary: vocabulary.files,
  layout: vocabulary.layout,
  newStore: () => new OxigraphStore(),
  time,
  importers: importersNamed(vocabulary.config.importers),
  references: () => Promise.reject(new Error("an import reads no table")),
  keptStore: async () => ({
    held: index.held,
    written: (written) => {
      taken.push(...written);
      return Promise.resolve();
    },
  }),
});
const adapters = await adaptersOfCheckouts();
let since = performance.now();
const { result: done, seen: firstSeen } = await imported(() =>
  pod.import(exported, "pull", () => Promise.resolve(adapters)),
);
if (done.refused !== undefined) throw new Error(done.refused);
console.log(
  `import, the files written (no build): ${ms(since)}, ${done.wrote.length} files`,
);
spans(firstSeen, performance.now() - since);
// The person says the profiles the import names are theirs, as an app files it: until then no record is in an entry.
for (const profile of done.profilesNamed ?? []) {
  const about = await pod.judge(
    ownerAbout(SUBJECT, profile, "2026-11-01T09:05:00Z", ADDRESS),
  );
  if (about.refused !== undefined) throw new Error(about.refused);
}
since = performance.now();
const took = await index.take(taken);
console.log(
  `taken into the store: ${ms(since)} (parse ${took.parse.toFixed(1)}, load ${took.load.toFixed(1)}, derive ${took.derive.toFixed(1)} ms) for ${took.records} records`,
);

// The same records pulled again a day later, in a Bundle stamped anew: the document is new, every record in it is held,
// so the import reads each record's revisions from the store, in one batch, and writes no revision.
const again = new MemoryFiles("https://export.example/");
for (const [name, bytes] of pullFiles(
  {
    fhirBase: FHIR_BASE,
    patient,
    source: "Synthea",
    retrievedAt: "2026-11-02T09:00:00Z",
    bundle: { ...bundle, timestamp: "2026-11-02T08:59:00Z" },
  },
  "pull",
))
  await again.write(name, bytes);
time.begin("2026-11-02T09:05:00Z");
taken.length = 0;
since = performance.now();
const { result: repeated, seen: secondSeen } = await imported(() =>
  pod.import(again, "pull", () => Promise.resolve(adapters)),
);
if (repeated.refused !== undefined) throw new Error(repeated.refused);
console.log(
  `the same records pulled again, what the pod holds read from the store: ${ms(since)}, ${repeated.wrote.length} files`,
);
spans(secondSeen, performance.now() - since);
since = performance.now();
await index.take(taken);
console.log(`  taken into the store: ${ms(since)}`);

const allergies = timed("GET /entries?kind=allergy", () =>
  index.calls.entries({ kind: "allergy" }),
);
console.log(`  ${allergies.items.length} allergy entries`);
const labs = timed(
  "GET /entries?kind=lab-result&sort=date&order=desc&limit=50",
  () =>
    index.calls.entries({
      kind: "lab-result",
      sort: "date",
      order: "desc",
      limit: 50,
    }),
);
console.log(`  ${labs.items.length} lab result entries on the first page`);
timed("GET /entries (every kind, first page)", () => index.calls.entries());
const first = index.calls.entries({
  kind: allergies.items.length > 0 ? "allergy" : "lab-result",
  limit: 1,
  fields: ["id"],
}).items[0]?.id;
if (first !== undefined)
  timed("GET /entries/{id}", () => index.calls.entry(first));

const count = (sql: string): unknown => store.db.prepare(sql).get()?.["n"];
console.log(
  `records: ${String(count("SELECT count(*) AS n FROM record"))}, revisions: ${String(count("SELECT count(*) AS n FROM revision"))}, entries: ${String(count("SELECT count(*) AS n FROM entry"))}`,
);
const current = new CurrentRevisions(store.db);
const entries = new Entries(store.db);
const rows = new EntryRows(store.db);
timed("current revisions, every record", () => current.workOutAll());
timed("entries, every record", () => entries.workOutAll());
timed("entry rows, every entry", () => rows.workOutAll());
const largest = store.db
  .prepare(
    "SELECT entry, count(*) AS n, min(record) AS record FROM entry_member GROUP BY entry ORDER BY n DESC LIMIT 1",
  )
  .get();
console.log(`largest entry: ${String(largest?.["n"])} records`);
const record = String(largest?.["record"]);
timed("one record after a write: current revision, entries, entry rows", () => {
  current.workOut([record]);
  entries.workOut([record]);
  rows.workOut(rows.entriesOf([record]));
});
console.log(
  `heap used: ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB, resident: ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`,
);

// The pod opened keeping its store in a file between sessions: the first open makes it from the pod's files, the next
// opens it as it was kept.
const folder = mkdtempSync(join(tmpdir(), "time-kept-"));
const beside = {
  path: join(folder, "store.db"),
  revision: () => Promise.resolve("kept"),
};
since = performance.now();
const made = await keptStore(files, ADDRESS, beside, {
  layout: vocabulary.layout,
});
console.log(`open, the store made from the pod's files: ${ms(since)}`);
since = performance.now();
await made.close?.();
console.log(`  close, the store kept: ${ms(since)}`);
since = performance.now();
const reopened = await keptStore(files, ADDRESS, beside, {
  layout: vocabulary.layout,
});
console.log(
  `open again, the store as it was kept: ${ms(since)} (made again: ${String(reopened.made)})`,
);
timed("  GET /entries?kind=allergy", () =>
  reopened.reads.entries({ kind: "allergy" }),
);
await reopened.close?.();
rmSync(folder, { recursive: true, force: true });
process.exit(0);

/**
 * The Bundle as a server's pull of it would be: each `urn:uuid:` entry named `<base>/<type>/<id>`, and each reference
 * to one made the relative `<type>/<id>`, as the perf harness has it (packages/cascade-runtime/test/perf-data.ts).
 */
function atServer(pulled: typeof bundle): void {
  const relative = new Map<string, string>();
  for (const { fullUrl, resource } of pulled.entry)
    if (fullUrl?.startsWith("urn:uuid:"))
      relative.set(fullUrl, `${resource.resourceType}/${resource.id}`);
  const rename = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const member of value) rename(member);
      return;
    }
    const object = value as Record<string, unknown>;
    for (const [key, member] of Object.entries(object))
      if (key === "reference" && typeof member === "string")
        object[key] = relative.get(member) ?? member;
      else rename(member);
  };
  for (const each of pulled.entry) {
    rename(each.resource);
    const local =
      each.fullUrl === undefined ? undefined : relative.get(each.fullUrl);
    if (local !== undefined) each.fullUrl = `${FHIR_BASE}/${local}`;
  }
}
