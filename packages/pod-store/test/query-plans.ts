import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { pullFiles } from "@cascade-runtime/fhir-pull";
import {
  CorePod,
  importersNamed,
  type MatcherRule,
  MemoryFiles,
  OxigraphStore,
  readText,
  StoryTime,
  type WrittenFile,
} from "@cascade-runtime/runtime";
import {
  adaptersOfCheckouts,
  thisRuntime,
} from "@cascade-runtime/runtime/node";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { Reads } from "../src/reads.js";
import { parsed, vocabulary } from "./fixtures.js";

/**
 * `node dist/test/query-plans.js <Bundle .json.gz>`, a tool, not a test: a FHIR Bundle pulled into a pod and taken into
 * the store, then the store's matcher run over every record and each read call made, every statement they prepare
 * kept; then each statement's plan, telling those that scan a table of the pod's size rather than search it. `counts`
 * is one of them, by design: it counts every record.
 */
const [, , path] = process.argv;
if (path === undefined) throw new Error("name a FHIR Bundle, gzipped");
const ADDRESS = "https://pod.example/";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RULE_LIST = "runtime/rule-list/ae65e38f-9301-4831-b0b2-f54005d465e1.ttl";
/** Tables that grow with the pod; a scan of a temporary table or a table of kinds is the run's own size. */
const POD_SIZED =
  /\b(other|record|revision|version|current|file|judgment|judgment_member|entry|entry_member|revision_document|activity|medication)\b/;

const bundle = JSON.parse(
  new TextDecoder().decode(gunzipSync(readFileSync(path))),
) as {
  entry: { resource: { resourceType: string; id: string } }[];
};
const patient = bundle.entry.find(
  ({ resource }) => resource.resourceType === "Patient",
)?.resource.id;
if (patient === undefined) throw new Error(`${path} has no Patient`);
const exported = new MemoryFiles("https://export.example/");
for (const [name, bytes] of pullFiles(
  {
    fhirBase: "https://synthea.demo.invalid/fhir",
    patient,
    source: "Synthea",
    retrievedAt: "2026-11-01T09:00:00Z",
    bundle,
  },
  "pull",
))
  await exported.write(name, bytes);

const files = new MemoryFiles(ADDRESS);
const taken: WrittenFile[] = [];
const store = newPodStore();
const index = new PodIndex(store, files, ADDRESS);
const time = new StoryTime();
time.begin("2026-11-01T09:05:00Z");
const pod = new CorePod({
  runtime: await thisRuntime(),
  pod: files,
  address: ADDRESS,
  subject: "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70",
  title: "",
  vocabulary: vocabulary.files,
  layout: vocabulary.layout,
  newStore: () => new OxigraphStore(),
  time,
  importers: importersNamed(vocabulary.config.importers),
  references: () => Promise.reject(new Error("an import reads no table")),
  written: (written) => {
    taken.push(...written);
    return Promise.resolve();
  },
});
const adapters = await adaptersOfCheckouts();
const done = await pod.import(exported, "pull", () =>
  Promise.resolve(adapters),
);
if (done.refused !== undefined) throw new Error(done.refused);
await index.take(taken);

const records = store.db
  .prepare("SELECT iri FROM record")
  .all()
  .map((row) => String(row["iri"]));
const statements = new Set<string>();
const prepare = store.db.prepare.bind(store.db);
store.db.prepare = ((sql: string) => {
  statements.add(sql);
  return prepare(sql);
}) as typeof store.db.prepare;

const triples = await parsed(
  await readText(vocabulary.files, RULE_LIST),
  RULE_LIST,
);
const rows = new Map<string, Map<string, string[]>>();
for (const [s, p, o] of triples) {
  const row = rows.get(s.value) ?? new Map<string, string[]>();
  row.set(p.value, [...(row.get(p.value) ?? []), o.value]);
  rows.set(s.value, row);
}
const rules: MatcherRule[] = [...rows.values()]
  .filter((row) => row.has(`${CASCADE}queryPath`))
  .map((row) => ({
    term: row.get(`${CASCADE}matcherRule`)?.[0] ?? "",
    justification:
      row.get(`${CASCADE}justifiedAs`)?.[0] ??
      row.get(`${CASCADE}findingKind`)?.[0] ??
      "",
    finding: row.has(`${CASCADE}findingKind`),
    appliesTo: new Set(row.get(`${CASCADE}appliesToClass`)),
    query: `queries/${row.get(`${CASCADE}queryPath`)?.[0] ?? ""}`,
    hash: row.get(`${CASCADE}queryHash`)?.[0] ?? "",
  }));
const matcher = new PodMatcher(store, vocabulary.layout, {
  version: "urn:uuid:ae65e38f-9301-4831-b0b2-f54005d465e1",
  rules,
});
await matcher.run(records.slice(0, 200));
await matcher.recheck();

const reads = new Reads(store.db);
const [record] = records;
if (record !== undefined) reads.record(record, { history: true });
reads.counts();
reads.review();
reads.subject();
const [imported] = reads.imports({}).items;
if (imported !== undefined) reads.import(imported.id);
const listed = index.calls.entries({ kind: "lab-result", sort: "date" });
const [entry] = listed.entries;
if (entry !== undefined) index.calls.entry(entry.id);

store.db.prepare = prepare;
let scans = 0;
for (const sql of statements) {
  let plan: string[];
  try {
    plan = store.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...new Array<null>(countParameters(sql)).fill(null))
      .map((row) => String(row["detail"]));
  } catch {
    continue;
  }
  const scanned = plan.filter(
    (step) => /^SCAN /.test(step) && POD_SIZED.test(step.split(" ")[1] ?? ""),
  );
  if (scanned.length === 0) continue;
  scans++;
  console.log(
    `--- ${scanned.join("; ")}\n${sql.replace(/\s+/g, " ").slice(0, 400)}\n`,
  );
}
console.log(
  `${statements.size} statements, ${scans} scanning a table of the pod's size`,
);

function countParameters(sql: string): number {
  return (sql.match(/\?/g) ?? []).length;
}
