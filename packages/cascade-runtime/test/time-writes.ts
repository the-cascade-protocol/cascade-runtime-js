import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Pod } from "cascade-runtime";
import { probing, type Seen } from "@cascade-runtime/runtime/probe";
import {
  type DatasetId,
  DATASETS,
  importedAsTheApp,
  loadDataset,
  pullOf,
} from "./perf-data.js";
import { openedAt } from "./perf-job.js";
import { enterTurtle, judgeTurtle } from "../src/turtle-writes.js";
import { subjectSession } from "./writing.js";

/**
 * `node --import ./dist/test/offline.js dist/test/time-writes.js <small|synthea-10y|synthea-lifetime>`, a tool, not a
 * test: a folder pod holding one record, imported as an app imports it, then a note, a judgment, an entry session and a
 * small import, each timed as an app sees it and then once more probed, with the time spent parsing pod files into
 * Oxigraph and the spans that took a tenth of it or more.
 * `small` is the ten-year record's patient and its first 30 other resources.
 */
const [, , size] = process.argv;
if (size !== "small" && !(size !== undefined && size in DATASETS))
  throw new Error(`name small or one of ${Object.keys(DATASETS).join(", ")}`);

type Entry = {
  fullUrl?: string;
  resource: { resourceType: string; id: string };
};
const data = await loadDataset(
  size === "small" ? "synthea-10y" : (size as DatasetId),
);
const bundle = data.bundle as { entry: Entry[] };
const patientEntry = bundle.entry.find(
  ({ resource }) => resource.resourceType === "Patient",
)!;
if (size === "small")
  bundle.entry = [
    patientEntry,
    ...bundle.entry
      .filter(({ resource }) => resource.resourceType !== "Patient")
      .slice(0, 30),
  ];
const condition = bundle.entry.find(
  ({ resource }) => resource.resourceType === "Condition",
)!;

const folder = await mkdtemp(join(tmpdir(), "time-writes-"));
const pod: Pod = await openedAt(join(folder, "pod"), false);
const ms = (since: number) => performance.now() - since;
let since = performance.now();
const first = await importedAsTheApp(pod, pullOf(data, bundle));
console.log(
  `${size}: ${String(bundle.entry.length)} resources, imported in ${ms(since).toFixed(0)} ms, ${String(first.wrote.length)} files`,
);

const { subject } = pod;
const session = await subjectSession(pod);
const conditions = pod.store.entries({
  kind: "condition",
  limit: 2,
  fields: ["id"],
}).items;
const records = conditions.flatMap(
  ({ id }) =>
    pod.store
      .entry(id ?? "")
      ?.members.slice(0, 1)
      .map(({ record }) => record) ?? [],
);
if (records.length < 2)
  throw new Error("the pod has fewer than two conditions");
const [one, two] = records as [string, string];
let n = 0;
const next = () => (++n).toString(16).padStart(12, "0");

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix oa: <http://www.w3.org/ns/oa#> .
@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
`;
const byThePerson = `prov:wasAttributedTo <${subject}> ;
    prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:PatientRole ] ] .
<${subject}> a prov:Person .`;

const writes: Record<string, () => Promise<{ refused?: string }>> = {
  note: () =>
    judgeTurtle(
      session,
      `${PREFIXES}
<urn:cascade:this-judgment> a oa:Annotation ; oa:motivatedBy oa:commenting ; oa:hasTarget <${one}> ;
    oa:hasBody [ a oa:TextualBody ; rdf:value "note ${next()}" ] ;
    ${byThePerson}`,
    ),
  judgment: () =>
    judgeTurtle(
      session,
      `${PREFIXES}
<urn:cascade:this-judgment> a cascade:Judgment ; cascade:verdict cascade:Different ; prov:hadMember <${one}>, <${two}> ;
    ${byThePerson}`,
    ),
  "entry session": () =>
    enterTurtle(
      session,
      `${PREFIXES}
<urn:uuid:2395a875-79a6-4324-ab55-${next()}> a prov:Activity ; rdfs:label "entered by the person" ;
    prov:qualifiedAssociation [ prov:agent <${subject}> ; prov:hadRole cascade:AuthorRole, cascade:PatientRole ] .
<urn:cascade:output-0> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
    cascade:drugName "loratadine 10 MG Oral Tablet" ;
    cascade:rxNormCode <https://ns.cascadeprotocol.org/codes/rxnorm/311372> ;
    cascade:prescribedOrReported "reportedUse" ; cascade:workflowStatus "active" ; cascade:patient <${subject}> .`,
    ),
  "small import": () => {
    const id = `0b5e7c1a-4d2f-4e8b-9a61-${next()}`;
    const added = structuredClone(condition);
    added.resource.id = id;
    if (added.fullUrl !== undefined)
      added.fullUrl = `${data.fhirBase}/Condition/${id}`;
    // `importedAsTheApp` throws for a refusal, so what it gives is a write that was not refused.
    return importedAsTheApp(
      pod,
      pullOf(data, { ...bundle, entry: [patientEntry, added] }),
    ).then(() => ({}));
  },
};

/** Pod files parsed into Oxigraph, which a write should spend only on the files it writes or touches. */
const SPAN = "union.loadFiles";
function told(seen: Seen, total: number): string {
  return [...seen.spans]
    .filter(([name, { wallMs }]) => name === SPAN || wallMs >= total / 10)
    .sort(([, a], [, b]) => b.wallMs - a.wallMs)
    .map(
      ([name, { calls, wallMs }]) =>
        `    ${name}: ${wallMs.toFixed(1)} ms (${String(calls)} calls)`,
    )
    .join("\n");
}

for (const [what, write] of Object.entries(writes)) {
  since = performance.now();
  const plain = await write();
  if (plain.refused !== undefined) throw new Error(`${what}: ${plain.refused}`);
  const plainMs = ms(since);
  since = performance.now();
  const { result, seen } = await probing(write);
  if (result.refused !== undefined)
    throw new Error(`${what}: ${result.refused}`);
  const probedMs = ms(since);
  const stated = seen.spans.get(SPAN)?.wallMs ?? 0;
  console.log(
    `  ${what}: ${plainMs.toFixed(1)} ms; probed ${probedMs.toFixed(1)} ms, ${SPAN} ${stated.toFixed(1)} ms (${((100 * stated) / probedMs).toFixed(0)}%)`,
  );
  console.log(told(seen, probedMs));
}
await pod.close();
await rm(folder, { recursive: true, force: true });
