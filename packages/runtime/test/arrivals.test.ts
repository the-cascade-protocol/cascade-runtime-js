import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { before, describe, it } from "node:test";
import { appleHealthExport } from "@cascade-runtime/apple-health";
import { ccdaDownload } from "@cascade-runtime/ccda-download";
import { daysBefore, laterInUtc, reachedIn } from "../src/arrivals.js";
import {
  type AdaptersOf,
  AdapterError,
  type Conversion,
  type ConvertOptions,
  type Adapter,
  type NotCarriedRow,
} from "../src/adapter.js";
import { CorePod } from "../src/core-pod.js";
import { type Files, MemoryFiles } from "../src/files.js";
import { StoryTime } from "../src/ids.js";
import { Graph, parseGraph } from "../src/graph.js";
import { iri, type NamedNode, RDF, type Term, written } from "../src/rdf.js";
import { documentName, enteredRecordName } from "../src/names.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { probing } from "../src/probe.js";
import { importing, PERFORMERS, type Replayed, replay } from "../src/replay.js";
import { adaptersOfCheckouts } from "../src/node/story-pod.js";
import { storeKept } from "../src/node/store-kept.js";
import type { Step, Story } from "../src/story.js";
import {
  converting,
  layout,
  replayed,
  RUNTIME,
  APP,
  vocabulary,
} from "./vocabulary.js";

const newStore = (): OxigraphStore => new OxigraphStore();
const FEATURE = "runtime/arrivals.feature";
const OA = "http://www.w3.org/ns/oa#";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const USED = `${PROV}used`;
/** The one document of the imports of a C-CDA download that a test gives an adapter. */
const CDA = '<ClinicalDocument xmlns="urn:hl7-org:v3"/>';

/**
 * Finn's stray-statement import, the stray line dropped, the arrival's selector node blank as saved, named `<urn:example:selector>`,
 * or with a blank-node statement beside it, and its source change time as saved or `changeTime`, then an entry whose version
 * holds a blank node and one that holds none.
 */
const KEPT_DOCUMENT =
  "ni:///sha-256;L7Aq5iaUc_UqFtztmg97xtu1_5BAox3JtpOGELZzQww";
/** The graph with a padded-time node under its document, as an adapter writes it for a time written short of the second. */
const withPaddedNode = (text: string): string =>
  `${text}\n<${KEPT_DOCUMENT}> <${CASCADE}paddedDateTime> <${KEPT_DOCUMENT}#padded-created> .\n<${KEPT_DOCUMENT}#padded-created> <${CASCADE}paddedDateTimeProperty> <http://purl.org/dc/terms/created> ;\n  <${CASCADE}timeAsWritten> "2013-08-15T10:30-0800" .\n`;

async function strayReplay(
  mode: "saved" | "named" | "blank" | "padded" = "saved",
  changeTime?: string,
  withoutRetrieval = false,
) {
  const files = await vocabulary();
  const finn = "runtime/scripted-input/finn";
  const source = new MemoryFiles("https://story.example/");
  for (const path of [
    ...(await files.list(`${finn}/downloads/stray-statement`)),
    ...(await files.list(`${finn}/bridge/stray-statement`)),
  ]) {
    const bytes = (await files.read(path)) ?? new Uint8Array();
    await source.write(
      `s/${path
        .slice(finn.length + 1)
        .replace("downloads/stray-statement/", "")
        .replace("bridge/stray-statement/", "bridge/")}`,
      path.endsWith("graph.ttl")
        ? new TextEncoder().encode(
            (mode === "padded" ? withPaddedNode : (text: string) => text)(
              new TextDecoder().decode(bytes),
            )
              .replace(/^<urn:example:stray>.*$/m, "")
              .replace(/^\tpav:retrievedOn .*\n/m, (line) =>
                withoutRetrieval ? "" : line,
              )
              .replace(
                '"2026-05-01T00:00:00Z"^^xsd:dateTime',
                changeTime ?? '"2026-05-01T00:00:00Z"^^xsd:dateTime',
              )
              .replace(
                /^(.*)oa:hasSelector (_:\w+)/m,
                (_line, head: string, label: string) =>
                  mode === "named"
                    ? `${head}oa:hasSelector <urn:example:selector>`
                    : mode === "blank"
                      ? `${head}<urn:example:says> _:stray ; oa:hasSelector ${label}`
                      : `${head}oa:hasSelector ${label}`,
              )
              .replace(/^_:\w+ a oa:FragmentSelector/m, (line) =>
                mode === "named"
                  ? line.replace(/^_:\w+/, "<urn:example:selector>")
                  : line,
              ),
          )
        : bytes,
    );
  }
  const entry = (session: string, allergen: string): Uint8Array =>
    new TextEncoder()
      .encode(`<${session}> a <http://www.w3.org/ns/prov#Activity> .
<urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
<urn:cascade:output-0-version> <http://www.w3.org/ns/prov#specializationOf> <urn:cascade:output-0> ;
  <https://ns.cascadeprotocol.org/cascade#allergenName> ${allergen} .`);
  await source.write(
    "s/blank.ttl",
    entry(
      "urn:uuid:5b2e8f14-9c3a-4d71-a6e0-2f8b7c4d1e93",
      `"Peanut" ; <urn:example:note> [ <urn:example:value> 2 ]`,
    ),
  );
  await source.write(
    "s/plain.ttl",
    entry("urn:uuid:8c1f4e7a-2d93-4b56-b0a8-e3d6f9c2a147", '"Peanut"'),
  );
  const story: Story = {
    address: "https://pod.example/",
    subject: "urn:uuid:a5e8c1d3-2f47-4b9a-8e60-1c3d5f7a9b24",
    steps: [
      {
        name: "create",
        when: "2026-06-01T09:00:00Z",
        happened: { kind: "creation" },
      },
      {
        name: "import",
        when: "2026-06-02T09:00:00Z",
        happened: {
          kind: "import",
          export: "apple_health_export",
          converted: "bridge",
        },
      },
      {
        name: "entry",
        when: "2026-06-03T09:00:00Z",
        happened: { kind: "entry", file: "blank.ttl" },
      },
      {
        name: "plain",
        when: "2026-06-04T09:00:00Z",
        happened: { kind: "entry", file: "plain.ttl" },
      },
    ],
  };
  return replay({
    keptStore: await storeKept(),
    runtime: RUNTIME,
    app: APP,
    story,
    source,
    vocabulary: files,
    folder: "s",
    title: "",
    pod: new MemoryFiles(story.address),
    newStore,
    layout: await layout(),
    importers: [appleHealthExport],
  });
}

/** The files the step wrote that are RDF, as one graph. */
async function wroteBy(done: Replayed, index: number): Promise<Graph> {
  const triples = [];
  for (const path of done.steps[index]?.wrote ?? [])
    if ((await layout()).isRdf(path))
      triples.push(
        ...(
          await parseGraph(
            (await done.pod.read(path)) ?? new Uint8Array(),
            done.pod.iri + path,
            newStore,
          )
        ).triples,
      );
  return new Graph(triples);
}

/**
 * The versions the revisions the step wrote name: a revision is a subject of `cascade:version` that also states when it
 * was last updated.
 */
async function versionsRevised(
  done: Replayed,
  index: number,
): Promise<string[]> {
  const versions: string[] = [];
  for (const path of done.steps[index]?.wrote ?? []) {
    if (!(await layout()).isRdf(path)) continue;
    const { triples } = await parseGraph(
      (await done.pod.read(path)) ?? new Uint8Array(),
      done.pod.iri + path,
      newStore,
    );
    for (const [s, p, o] of triples)
      if (
        p.value === `${CASCADE}version` &&
        triples.some(
          ([t, q]) => t.value === s.value && q.value === `${CASCADE}revisionOf`,
        ) &&
        triples.some(
          ([t, q, k]) =>
            t.value === s.value &&
            q.value === "http://purl.org/pav/lastUpdateOn" &&
            k.value !== "",
        )
      )
        versions.push(o.value);
  }
  return versions;
}

/** The revision the import wrote carries the arrival's selector as its #selector, with the selector's statements. */
async function carriesSelector(done: Replayed): Promise<void> {
  assert.equal(done.steps[1]?.refused, undefined);
  const wrote = await wroteBy(done, 1);
  const [revision] = wrote.subjects(`${CASCADE}revisionOf`);
  assert.ok(revision);
  const selector = iri(`${revision.value}#selector`);
  assert.deepEqual(wrote.objects(revision, `${OA}hasSelector`).map(written), [
    written(selector),
  ]);
  assert.deepEqual(
    wrote
      .match(selector)
      .map(([, p, o]) => `${p.value} ${written(o)}`)
      .sort(),
    [
      `http://purl.org/dc/terms/conformsTo <https://www.rfc-editor.org/rfc/rfc6901>`,
      `http://www.w3.org/1999/02/22-rdf-syntax-ns#type <${OA}FragmentSelector>`,
      `http://www.w3.org/1999/02/22-rdf-syntax-ns#value ""`,
    ],
  );
}

/** Ada's first export, then one that holds the current version restamped, a new version, and the first again. */
async function threeStatesOfOneRecord(
  describeTheRepeatAs?: string,
  podFiles: Files = new MemoryFiles("https://pod.example/"),
): Promise<Replayed> {
  const files = await vocabulary();
  const ada = "runtime/scripted-input/ada/";
  const bytes = async (path: string): Promise<Uint8Array> =>
    (await files.read(`${ada}${path}`)) ?? new Uint8Array();
  const source = new MemoryFiles("https://story.example/");
  const record = (file: string, received: string): string =>
    `<ClinicalRecord type="HKClinicalTypeIdentifierAllergyRecord" identifier="peanut" sourceName="Example Hospital" sourceURL="https://fhir.example.org/r4/AllergyIntolerance/peanut" fhirVersion="4.0.1" receivedDate="${received}" resourceFilePath="/clinical-records/${file}"/>`;
  const exported = (date: string, records: string[]): Uint8Array =>
    new TextEncoder().encode(
      `<?xml version="1.0" encoding="UTF-8"?><HealthData locale="en_US"><ExportDate value="${date}"/>${records.join("")}</HealthData>`,
    );
  await source.write(
    "s/first/apple_health_export/export.xml",
    exported("2026-01-02 10:00:00 +0000", [
      record("AllergyIntolerance-peanut.json", "2026-01-02 10:00:00 +0000"),
    ]),
  );
  await source.write(
    "s/first/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    await bytes(
      "downloads/first-export/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    ),
  );
  await source.write(
    "s/second/apple_health_export/export.xml",
    exported("2026-01-08 10:00:00 +0000", [
      record("AllergyIntolerance-peanut.json", "2026-01-02 10:00:00 +0000"),
      record("AllergyIntolerance-peanut-1.json", "2026-01-08 10:00:00 +0000"),
      record("AllergyIntolerance-peanut-2.json", "2026-01-08 10:00:00 +0000"),
      record("AllergyIntolerance-peanut-3.json", "2026-01-08 10:00:00 +0000"),
    ]),
  );
  await source.write(
    "s/second/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    await bytes(
      "downloads/first-export/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    ),
  );
  for (const [file, from] of [
    ["AllergyIntolerance-peanut-1", "current-version-again"],
    ["AllergyIntolerance-peanut-2", "new-content"],
    ["AllergyIntolerance-peanut-3", "change-undone"],
  ] as const) {
    await source.write(
      `s/second/apple_health_export/clinical-records/${file}.json`,
      await bytes(
        `downloads/${from}/apple_health_export/clinical-records/AllergyIntolerance-peanut.json`,
      ),
    );
  }
  const repeat = await documentName(
    await bytes(
      "downloads/current-version-again/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    ),
  );
  /** The checkouts' adapters, the repeat's conversion describing its import as `describeTheRepeatAs` says. */
  const adapters = async (): Promise<AdaptersOf> => {
    const loaded = await adaptersOfCheckouts();
    if (describeTheRepeatAs === undefined) return loaded;
    return (mediaType) =>
      loaded(mediaType).map((adapter) => ({
        accepts: (document) => adapter.accepts(document),
        free: () => adapter.free(),
        convert: async (document, options) => {
          const made = await adapter.convert(document, options);
          return document.iri !== repeat
            ? made
            : {
                ...made,
                graph: new TextEncoder().encode(
                  new TextDecoder()
                    .decode(made.graph)
                    .replace(
                      '"Apple Health export"',
                      `"${describeTheRepeatAs}"`,
                    ),
                ),
              };
        },
      }));
  };
  const story: Story = {
    address: "https://pod.example/",
    subject: "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70",
    steps: [
      {
        name: "create",
        when: "2026-01-01T09:00:00Z",
        happened: { kind: "creation" },
      },
      ...(["first", "second"] as const).map((name, index) => ({
        name,
        when: ["2026-01-02T10:00:00Z", "2026-01-08T10:00:00Z"][index] ?? "",
        happened: {
          kind: "import" as const,
          export: `${name}/apple_health_export`,
          converted: `bridge/${name}`,
        },
      })),
      {
        name: "second-again",
        when: "2026-01-09T10:00:00Z",
        happened: {
          kind: "import" as const,
          export: "second/apple_health_export",
          converted: "bridge/second",
        },
      },
    ],
  };
  return replay({
    keptStore: await storeKept(),
    runtime: RUNTIME,
    app: APP,
    story,
    source,
    vocabulary: files,
    folder: "s",
    title: "",
    pod: podFiles,
    newStore,
    layout: await layout(),
    importers: [appleHealthExport],
    performers: { ...PERFORMERS, import: importing(adapters) },
  });
}

const ADA_EXPORTS = [
  "first-export",
  "current-version-again",
  "new-content",
  "change-undone",
  "no-source-version",
  "no-source-version-again",
] as const;

/** Ada's exports imported in the order given, a day apart. */
async function adaImported(
  order: readonly (typeof ADA_EXPORTS)[number][],
): Promise<Replayed> {
  const files = await vocabulary();
  const pod = await layout();
  const story: Story = {
    address: "https://pod.example/",
    subject: "urn:uuid:1b4e6a52-8c3f-4d71-9e0a-5f2c7d8b9a10",
    steps: [
      {
        name: "pod",
        when: "2026-01-01T09:00:00Z",
        happened: { kind: "creation" },
      },
      ...order.map((name, index) => ({
        name,
        when: `2026-01-${String(index + 2).padStart(2, "0")}T10:00:00Z`,
        happened: {
          kind: "import" as const,
          export: `downloads/${name}/apple_health_export`,
          converted: `bridge/${name}`,
        },
      })),
    ],
  };
  const done = await replay({
    keptStore: await storeKept(),
    runtime: RUNTIME,
    app: APP,
    story,
    source: files,
    vocabulary: files,
    folder: "runtime/scripted-input/ada",
    title: "",
    pod: new MemoryFiles(story.address),
    newStore,
    layout: pod,
    importers: [appleHealthExport],
    performers: converting(PERFORMERS),
  });
  assert.equal(done.stopped, undefined);
  return done;
}

/** Ada's exports imported in the order given, and the paths of the documents' bytes the pod keeps. */
async function adaStoredBytes(
  order: readonly (typeof ADA_EXPORTS)[number][],
): Promise<string[]> {
  const pod = await layout();
  return (await (await adaImported(order)).pod.list("")).filter((path) =>
    pod.inStoredBytes(path),
  );
}

/**
 * What a replay left in the pod: the sha256 of every file's path and bytes in name order, and the lines the pod's RDF
 * files hold, which is how many lines a build that makes each file once builds.
 */
async function leftInPod(
  done: Replayed,
): Promise<{ sha256: string; files: number; lines: number }> {
  const pod = await layout();
  const hash = createHash("sha256");
  let lines = 0;
  const paths = (await done.pod.list("")).sort();
  for (const path of paths) {
    const bytes = (await done.pod.read(path)) ?? new Uint8Array();
    hash
      .update(`${path}\n`)
      .update(createHash("sha256").update(bytes).digest());
    // The manifest and type index are written whole after every step, and the line builder does not count them.
    if (pod.isRdf(path) && !pod.rebuilt.includes(path))
      lines += new TextDecoder().decode(bytes).split("\n").length - 1;
  }
  return { sha256: hash.digest("hex"), files: paths.length, lines };
}

/** What `leftInPod` says of the pod a run left, and how many lines the line builder built over the run. */
type Imported = Awaited<ReturnType<typeof leftInPod>> & { built: number };

/** The lines the line builder built over `run`, and the files it left, the ids it mints the same on every run. */
async function importedOnce(run: () => Promise<Replayed>): Promise<Imported> {
  const real = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
  let drawn = 0;
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    writable: true,
    value: () => `00000000-0000-4000-8000-${String(++drawn).padStart(12, "0")}`,
  });
  try {
    const { result, seen } = await probing(run);
    return {
      ...(await leftInPod(result)),
      built: seen.counts.get("built.lines.total") ?? 0,
    };
  } finally {
    if (real === undefined)
      delete (globalThis.crypto as object as Record<string, unknown>)
        .randomUUID;
    else Object.defineProperty(globalThis.crypto, "randomUUID", real);
  }
}

/**
 * An adapter converts each document of an export into arrivals: one arrival is one state of one record, as its source
 * reported it. `CorePod.import()` files each arrival as a revision of its record, and writes nothing for a state the
 * record is already at.
 * @rule runtime/arrivals.feature A1
 * @rule runtime/arrivals.feature A4
 * @rule runtime/arrivals.feature A5
 * @rule runtime/arrivals.feature A7
 * @rule runtime/arrivals.feature A10
 * @rule runtime/arrivals.feature A21
 * @rule runtime/naming.feature N4
 */
describe("Turning an adapter's arrivals into revisions · CorePod.import(), reachedIn()", () => {
  describe("given an adapter that says what its convert was asked for", () => {
    it("asks the adapter for the graph and the places not carried, not the check against its format's schema", async () => {
      const asked: (ConvertOptions | undefined)[] = [];
      await importWith({
        accepts: () => Promise.resolve(true),
        convert: (_document, options) => {
          asked.push(options);
          return Promise.reject(new AdapterError("document", "asked"));
        },
        free: () => Promise.resolve(),
      });
      assert.equal(asked.length, 1);
      assert.equal(asked[0]?.notCarried, true);
      assert.equal(asked[0]?.sourceSchema, undefined);
    });
  });

  describe("given an import that asks for the check against the format's schema", () => {
    const SCHEMA_RULE =
      "https://ns.cascadeprotocol.org/bridge/v1-draft#schemaRuleUnnamed";

    it("asks the adapter for the check, and returns what the document breaks: its file, the place and the checker's words; another finding is not one", async () => {
      const asked: (ConvertOptions | undefined)[] = [];
      const document = await documentName(new TextEncoder().encode(CDA));
      const done = await importWith(
        {
          accepts: () => Promise.resolve(true),
          convert: (_document, options) => {
            asked.push(options);
            return Promise.resolve({
              graph: new TextEncoder().encode(
                `<${document}> a <${PROV}Entity> . _:import <${USED}> <${document}> .`,
              ),
              findings: [
                {
                  gap: SCHEMA_RULE,
                  record: "/ClinicalDocument",
                  at: "/title",
                  value: '"title is not expected here"',
                },
                {
                  gap: "urn:example:other",
                  record: "/ClinicalDocument",
                  at: "",
                },
              ],
              timings: new Map(),
            });
          },
          free: () => Promise.resolve(),
        },
        undefined,
        undefined,
        { sourceSchema: true },
      );
      assert.equal(asked[0]?.sourceSchema, true);
      assert.deepEqual(done.schemaRulesBroken, [
        {
          document,
          path: "summary.xml",
          at: "/ClinicalDocument/title",
          message: '"title is not expected here"',
        },
      ]);
    });
  });

  describe("given a document whose adapter returns the places it holds that the adapter does not carry", () => {
    const rows = [
      {
        place: "POCD_MT000040.Patient/sdtc:raceCode",
        count: 2,
        first:
          "/ClinicalDocument/recordTarget/patientRole/patient/sdtc:raceCode[1]",
      },
      {
        place: "POCD_MT000040.Author/time",
        count: 1,
        first: "/ClinicalDocument/author/time",
      },
    ];

    /**
     * The import of the C-CDA document by an adapter that returns `notCarried`, and the rows the document's own file keeps:
     * each one's place, count, source and selector.
     */
    async function imported(notCarried: readonly NotCarriedRow[]) {
      const files = new MemoryFiles("https://pod.example/");
      const document = await documentName(new TextEncoder().encode(CDA));
      const done = await importWith(
        counting(true, {
          graph: new TextEncoder().encode(
            `<${document}> a <${PROV}Entity> . _:import <${USED}> <${document}> .`,
          ),
          notCarried,
          findings: [],
          timings: new Map(),
        }),
        files,
      );
      assert.equal(done.refused, undefined);
      const file = await files.read(
        (await layout()).place(`${PROV}Entity`).path(document),
      );
      assert.ok(file, "the document's own file is written");
      const kept = await parseGraph(file, files.iri, newStore);
      const keptRows = kept
        .subjects(`${OA}hasBody`, iri(`${CASCADE}SourcePlaceNotCarried`))
        .map((row) => {
          const [target] = kept.objects(row, `${OA}hasTarget`);
          const [selector] = kept.objects(target!, `${OA}hasSelector`);
          return {
            place: kept.objects(row, `${CASCADE}placeInSourceSchema`)[0]?.value,
            count: kept.objects(row, `${CASCADE}occurrenceCount`)[0]?.value,
            source: kept.objects(target!, `${OA}hasSource`)[0]?.value,
            selector: kept.objects(selector!, `${RDF}type`)[0]?.value,
            first: kept.objects(selector!, `${RDF}value`)[0]?.value,
          };
        })
        .sort((a, b) => (a.place ?? "").localeCompare(b.place ?? ""));
      return { document, done, kept: keptRows };
    }

    it("keeps each row in the document's own file, selecting the first node at its place, and returns them", async () => {
      const { document, done, kept } = await imported(rows);
      assert.deepEqual(
        done.notCarried,
        rows.map((row) => ({ document, path: "summary.xml", ...row })),
      );
      assert.deepEqual(
        kept,
        rows
          .map(({ place, count, first }) => ({
            place,
            count: String(count),
            source: document,
            selector: `${OA}XPathSelector`,
            first,
          }))
          .sort((a, b) => a.place.localeCompare(b.place)),
      );
    });

    it("keeps none, and returns none, where the adapter returned none", async () => {
      const { done, kept } = await imported([]);
      assert.equal(done.notCarried, undefined);
      assert.deepEqual(kept, []);
    });
  });

  describe("given a document whose adapter reports what it did not write of it", () => {
    const ENTRY = "/ClinicalDocument/component[1]/section[1]/entry[1]";
    const VERSION = "ni:///sha-256;mYkQ3v2s0bB8Yp0iKkUqk2ySz1v7m5m7v6d3o2T1a4E";
    /** A graph whose one allergy was read from the observation of the entry. */
    const graph = (document: string) =>
      `<${document}> a <${PROV}Entity> .
_:import <${USED}> <${document}> .
_:import <${PROV}startedAtTime> "2026-06-01T09:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> .
<urn:uuid:5a1f3c52-9a7e-4e0b-8f5d-2c4b6d7e8f90> a <${CASCADE}AllergyOrIntolerance> .
<${VERSION}> <${PROV}specializationOf> <urn:uuid:5a1f3c52-9a7e-4e0b-8f5d-2c4b6d7e8f90> .
<${VERSION}> <${CASCADE}allergenName> "Peanut" .
_:arrival <https://ns.cascadeprotocol.org/bridge/v1-draft#arrivedAs> <${VERSION}> .
_:arrival <${PROV}wasGeneratedBy> _:import .
_:arrival <${PROV}wasDerivedFrom> <${document}> .
_:arrival <${OA}hasSource> <${document}> .
_:arrival <${OA}hasSelector> _:selector .
_:selector a <${OA}XPathSelector> .
_:selector <${RDF}value> "${ENTRY}/observation[1]" .
`.replaceAll(" a <", ` <${RDF}type> <`);

    /** What the document's own file says of its gaps after an import by an adapter that made these findings. */
    async function gaps(findings: Conversion["findings"]) {
      const files = new MemoryFiles("https://pod.example/");
      const document = await documentName(new TextEncoder().encode(CDA));
      const done = await importWith(
        counting(true, {
          graph: new TextEncoder().encode(graph(document)),
          findings,
          timings: new Map(),
        }),
        files,
      );
      assert.equal(done.refused, undefined);
      const file = await files.read(
        (await layout()).place(`${PROV}Entity`).path(document),
      );
      const kept = await parseGraph(file!, files.iri, newStore);
      const one = (subject: Term, property: string) =>
        kept.objects(subject as NamedNode, property)[0];
      return {
        count: one(iri(document), `${CASCADE}adapterGapCount`)?.value,
        about: kept
          .objects(iri(document), `${CASCADE}gapInRecord`)
          .map(({ value }) => value),
        gaps: kept
          .subjects(`${RDF}type`, iri(`${CASCADE}AdapterGap`))
          .map((gap) => ({
            kind: one(gap, `${OA}hasBody`)?.value,
            ofDocument:
              one(one(gap, `${OA}hasTarget`)!, `${OA}hasSource`)?.value ===
              document,
            count: one(gap, `${CASCADE}adapterGapCount`)?.value,
            places: kept
              .objects(gap as NamedNode, `${CASCADE}gapPlaces`)
              .flatMap(({ value }) => JSON.parse(value) as unknown[]),
            literals: kept.objects(gap as NamedNode, `${CASCADE}gapPlaces`)
              .length,
          }))
          .sort((a, b) => (a.kind! < b.kind! ? -1 : 1)),
      };
    }

    it("keeps each, of whatever kind, with its place, its value and the record read from the innermost place that holds it", async () => {
      const held = "urn:uuid:5a1f3c52-9a7e-4e0b-8f5d-2c4b6d7e8f90";
      const record = "/ClinicalDocument";
      const within = "component[1]/section[1]/entry[1]";
      const of = (kind: string, places: readonly object[]) => ({
        kind: `urn:example:${kind}`,
        ofDocument: true,
        count: String(places.length),
        places,
        literals: 1,
      });
      assert.deepEqual(
        await gaps([
          {
            gap: "urn:example:dose",
            record,
            at: `${within}/observation[1]/value[1]`,
            value: '"2 \\"tablets\\""',
          },
          {
            gap: "urn:example:kept",
            record: `${ENTRY}/observation[1]`,
            at: "",
            value: "<urn:example:other>",
          },
          // An observation[10] is not within observation[1], and the entry is above it.
          { gap: "urn:example:dose", record, at: `${within}/observation[10]` },
          { gap: "urn:example:section", record, at: within, value: "no term" },
        ]),
        {
          count: "4",
          about: [held],
          gaps: [
            of("dose", [
              {
                at: `${ENTRY}/observation[1]/value[1]`,
                value: '2 "tablets"',
                record: held,
              },
              { at: `${ENTRY}/observation[10]` },
            ]),
            of("kept", [
              {
                at: `${ENTRY}/observation[1]`,
                value: "urn:example:other",
                record: held,
              },
            ]),
            of("section", [{ at: ENTRY, value: "no term" }]),
          ],
        },
      );
    });

    it("keeps the places of a kind fifty to a literal, as an index that holds a long one reads it again for each row put beside it", async () => {
      const findings = Array.from({ length: 101 }, (_, at) => ({
        gap: "urn:example:dose",
        record: "/ClinicalDocument",
        at: `id[${at + 1}]`,
      }));
      const [gap] = (await gaps(findings)).gaps;
      assert.equal(gap?.literals, 3);
      assert.equal(gap.count, "101");
      assert.deepEqual(
        gap.places.map((place) => (place as { at: string }).at).sort(),
        findings.map(({ record, at }) => `${record}/${at}`).sort(),
      );
    });

    it("says that there were none where the adapter reported nothing, which a pod kept before says nothing of", async () => {
      assert.deepEqual(await gaps([]), {
        count: "0",
        about: [],
        gaps: [],
      });
    });
  });

  describe("given the one adapter of the document's media type", () => {
    it("converts the document without asking the adapter whether it accepts it", async () => {
      const adapter = counting(true, {
        graph: new Uint8Array(),
        findings: [],
        timings: new Map(),
      });
      const { seen } = await probing(() => importWith(adapter));
      assert.equal(adapter.converted, 1);
      assert.equal(adapter.asked, 0);
      assert.equal(seen.spans.get("arrivals.accepting")?.calls ?? 0, 0);
      assert.equal(seen.spans.get("arrivals.convert")?.calls, 1);
    });
  });

  describe("given an arrival whose selector has statements of its own, as a blank node or as a node named by an IRI", () => {
    let saved: Replayed;
    let named: Replayed;

    before(async () => {
      [saved, named] = await Promise.all([
        strayReplay("saved"),
        strayReplay("named"),
      ]);
    });

    it("carries a blank selector into the revision, which states its three statements about `<revision>#selector`", async () => {
      await carriesSelector(saved);
    });

    it("carries a selector named by an IRI as it carries a blank one: the revision states the selector's statements", async () => {
      await carriesSelector(named);
    });
  });

  describe("given a kept document with a padded-time node named under its IRI", () => {
    it("keeps the document's graph and writes the node in the document's file", async () => {
      const done = await strayReplay("padded");
      assert.equal(done.steps[1]?.refused, undefined);
      const wrote = await wroteBy(done, 1);
      const node = iri(`${KEPT_DOCUMENT}#padded-created`);
      assert.deepEqual(
        wrote
          .match(node)
          .map(([, p, o]) => `${p.value} ${written(o)}`)
          .sort(),
        [
          `${CASCADE}paddedDateTimeProperty <http://purl.org/dc/terms/created>`,
          `${CASCADE}timeAsWritten "2013-08-15T10:30-0800"`,
        ],
      );
      assert.deepEqual(
        wrote
          .objects(iri(KEPT_DOCUMENT), `${CASCADE}paddedDateTime`)
          .map(written),
        [written(node)],
      );
    });
  });

  describe("given an arrival whose source change time states no time zone, an impossible one, or is a date", () => {
    const changeTimes = [
      '"2026-05-01T00:00:00"^^<http://www.w3.org/2001/XMLSchema#dateTime>',
      '"2026-05-01"^^<http://www.w3.org/2001/XMLSchema#date>',
      '"2026-05-01T09:30:00+14:30"^^<http://www.w3.org/2001/XMLSchema#dateTime>',
    ];
    let replays: Replayed[];

    before(async () => {
      replays = await Promise.all(
        changeTimes.map((changeTime) => strayReplay("saved", changeTime)),
      );
    });

    it("does not take it for the time the source was observed, which is then the import's start", async () => {
      const [unzoned] = await Promise.all([
        strayReplay("saved", changeTimes[0], true),
      ]);
      const wrote = await wroteBy(unzoned, 1);
      const [revision] = wrote.subjects(`${CASCADE}revisionOf`);
      assert.ok(revision);
      assert.deepEqual(
        wrote.objects(revision, `${CASCADE}observedAsOf`).map(written),
        ['"2026-06-02T09:00:00Z"^^<http://www.w3.org/2001/XMLSchema#dateTime>'],
      );
    });

    it("writes the revision without it, and returns it in `changeTimesDropped` with its record", async () => {
      for (const [index, done] of replays.entries()) {
        assert.equal(done.steps[1]?.refused, undefined);
        const wrote = await wroteBy(done, 1);
        const [revision] = wrote.subjects(`${CASCADE}revisionOf`);
        assert.ok(revision);
        assert.deepEqual(
          wrote.objects(revision, "http://purl.org/pav/lastUpdateOn"),
          [],
        );
        assert.deepEqual(done.steps[1]?.changeTimesDropped, [
          {
            record: "urn:uuid:34f85619-02fd-8007-98c1-5705dcdde5e0",
            changeTime: changeTimes[index],
          },
        ]);
      }
    });
  });

  describe("given two source change times, one of them stating no time zone", () => {
    it("never takes either as later than the other where one states no zone, and counts days only between zoned ones", () => {
      const zoned = "2026-04-01T00:00:00Z";
      const unzoned = "2026-05-01T00:00:00";
      assert.equal(laterInUtc("2026-05-01T00:00:00Z", zoned), true);
      assert.equal(laterInUtc(unzoned, zoned), false);
      assert.equal(laterInUtc("2026-05-01T00:00:00Z", unzoned), false);
      assert.equal(daysBefore(zoned, "2026-05-01T00:00:00Z"), 30);
      assert.equal(daysBefore(zoned, unzoned), 0);
      assert.equal(daysBefore(unzoned, "2026-05-01T00:00:00Z"), 0);
    });
  });

  describe("given one export that holds three states of one record: the state it is at, a new one, then the first again", () => {
    let first: string[];
    let second: string[];
    let stopped: unknown;
    let refused: (string | undefined)[];
    let storedBy: number[];
    let usedBy: number[];
    let again: readonly string[];
    let activities: (string | undefined)[];

    before(async () => {
      const done = await threeStatesOfOneRecord();
      const pod = await layout();
      activities = done.steps.map((step) => step.activity);
      stopped = done.stopped;
      refused = done.steps.map((step) => step.refused);
      first = await versionsRevised(done, 1);
      second = await versionsRevised(done, 2);
      storedBy = done.steps.map(
        ({ wrote }) => wrote.filter((path) => pod.inStoredBytes(path)).length,
      );
      usedBy = await Promise.all(
        done.steps.map(
          async (_, index) =>
            (await wroteBy(done, index)).triples.filter(
              ([, p]) => p.value === USED,
            ).length,
        ),
      );
      again = done.steps[3]?.wrote ?? [];
    });

    it("writes two revisions, of the new state and of the first again", () => {
      assert.equal(stopped, undefined);
      assert.deepEqual(refused, [undefined, undefined, undefined, undefined]);
      assert.equal(first.length, 1);
      const [version] = first;
      assert.equal(second.length, 2);
      assert.equal(second.filter((one) => one === version).length, 1);
      assert.equal(second.filter((one) => one !== version).length, 1);
    });

    it("keeps all three documents, the one that repeats the state the record is at as the two that wrote a revision do, and its import uses all three, though its export also lists the first export's document, kept already (A10)", () => {
      assert.deepEqual(storedBy, [0, 1, 3, 0]);
      assert.deepEqual(usedBy, [0, 1, 3, 0]);
    });

    it("keeps nothing of the same export imported again, its documents being kept already, and makes no import for it (A1)", () => {
      assert.deepEqual(again, []);
      assert.deepEqual(
        activities.map((activity) => activity !== undefined),
        [false, true, true, false],
      );
    });
  });

  describe("given Ada's exports imported with the ids they mint pinned, and the lines the line builder builds counted", () => {
    let one: Imported;
    let four: Imported;
    let states: Imported;
    let statesAgain: Imported;

    before(async () => {
      one = await importedOnce(() => adaImported(["new-content"]));
      four = await importedOnce(() => adaImported(["first-export"]));
      states = await importedOnce(() => threeStatesOfOneRecord());
      statesAgain = await importedOnce(() => threeStatesOfOneRecord());
    });

    it("builds the lines of the files of an import of one record once: as many as the pod's files hold", () => {
      assert.equal(one.built, one.lines);
    });

    it("builds the lines of the files of an import of four records of one server once, the server's file as the records' files", () => {
      assert.equal(four.built, four.lines);
    });

    it("builds a file once for each arrival that writes it, though the pod holds it already, and for nothing else", () => {
      // The second step's two arrivals of the record each build its file (3 lines), and its server's file (2 lines) is
      // built once for its three documents; one of the two names a version the first step stored (4 lines).
      assert.equal(states.built, states.lines + 2 * 3 + 2 + 4);
    });

    it("leaves the same files when the same import is run again", () => {
      assert.equal(statesAgain.sha256, states.sha256);
    });
  });

  describe("given one export whose document that repeats a held state describes its import as another export", () => {
    let done: Replayed;

    before(async () => {
      done = await threeStatesOfOneRecord("Another export");
    });

    it("refuses the import, as documents that disagree are refused when each wrote a revision, and writes nothing of it (A11, A14)", () => {
      assert.match(done.steps[2]?.refused ?? "", /disagree/);
      assert.deepEqual(done.steps[2]?.wrote, []);
    });
  });

  describe("given Ada's six exports, which hold repeated states, imported forward and then in reverse", () => {
    let forward: string[];
    let reversed: string[];

    before(async () => {
      [forward, reversed] = await Promise.all([
        adaStoredBytes(ADA_EXPORTS),
        adaStoredBytes([...ADA_EXPORTS].reverse()),
      ]);
    });

    it("keeps the same documents either way, whichever import first repeats a state another holds (A10)", () => {
      assert.equal(forward.length, 9);
      assert.deepEqual(reversed, forward);
    });
  });

  describe("given an entry whose session states only that it is a `cascade:HandEntrySession`", () => {
    let refused: (string | undefined)[];
    let stopped: unknown;
    let session: Graph;

    before(async () => {
      const source = new MemoryFiles("https://story.example/");
      await source.write(
        "s/specific.ttl",
        new TextEncoder()
          .encode(`<urn:uuid:2d7f4b18-6e35-4c90-b1a2-8f0c3e9d5a67> a <${CASCADE}HandEntrySession> .
<urn:cascade:output-0> a <${CASCADE}AllergyOrIntolerance> .
<urn:cascade:output-0-version> <http://www.w3.org/ns/prov#specializationOf> <urn:cascade:output-0> ;
  <${CASCADE}allergenName> "Peanut" .`),
      );
      const story: Story = {
        address: "https://pod.example/",
        subject: "urn:uuid:a5e8c1d3-2f47-4b9a-8e60-1c3d5f7a9b24",
        steps: [
          {
            name: "create",
            when: "2026-06-01T09:00:00Z",
            happened: { kind: "creation" },
          },
          {
            name: "entry",
            when: "2026-06-03T09:00:00Z",
            happened: { kind: "entry", file: "specific.ttl" },
          },
        ],
      };
      const done = await replay({
        keptStore: await storeKept(),
        runtime: RUNTIME,
        app: APP,
        story,
        source,
        vocabulary: await vocabulary(),
        folder: "s",
        title: "",
        pod: new MemoryFiles(story.address),
        newStore,
        layout: await layout(),
        importers: [],
      });
      stopped = done.stopped;
      refused = done.steps.map((step) => step.refused);
      session = await wroteBy(done, 1);
    });

    it("takes the entry, and files its session as a `prov:Activity` too", () => {
      const type = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
      assert.equal(stopped, undefined);
      assert.deepEqual(refused, [undefined, undefined]);
      assert.deepEqual(
        session
          .subjects(type, iri(`${CASCADE}HandEntrySession`))
          .flatMap((act) => session.objects(act, type).map((o) => o.value))
          .sort(),
        ["http://www.w3.org/ns/prov#Activity", `${CASCADE}HandEntrySession`],
      );
    });
  });

  describe("given entries that name a record the pod holds", () => {
    const PEANUT = "urn:uuid:beaefb13-def8-8f7f-882d-eff4a1ee11d9";
    const session = (at: number): string =>
      `urn:uuid:5b2e8f14-9c3a-4d71-a6e0-2f8b7c4d1e9${at}`;
    const entry = (
      at: number,
      record: string,
      kind: string,
      says: string,
    ): string => `<${session(at)}> a <${PROV}Activity> .
<${record}> a <${CASCADE}${kind}> .
<urn:cascade:output-0-version> <${PROV}specializationOf> <${record}> ;
  ${says} .`;
    const allergy = (name: string): string =>
      `<${CASCADE}allergenName> "${name}"`;

    /** Ada's first export imported or not, then each entry as a step a day apart; each is written from the record entry 1 enters. */
    async function entered(
      imported: boolean,
      entries: (record: string) => string[],
    ): Promise<{ done: Replayed; record: string }> {
      const files = await vocabulary();
      const source = new MemoryFiles("https://story.example/");
      const ada = "runtime/scripted-input/ada/downloads/first-export/";
      for (const path of await files.list(ada.slice(0, -1)))
        await source.write(
          `s/first/${path.slice(ada.length)}`,
          (await files.read(path)) ?? new Uint8Array(),
        );
      const record = await enteredRecordName(session(1), 0);
      const texts = entries(record);
      for (const [at, text] of texts.entries())
        await source.write(`s/e${at}.ttl`, new TextEncoder().encode(text));
      const story: Story = {
        address: "https://pod.example/",
        subject: "urn:uuid:1b4e6a52-8c3f-4d71-9e0a-5f2c7d8b9a10",
        steps: [
          {
            name: "create",
            when: "2026-01-01T09:00:00Z",
            happened: { kind: "creation" },
          },
          ...(imported
            ? [
                {
                  name: "import",
                  when: "2026-01-02T09:00:00Z",
                  happened: {
                    kind: "import" as const,
                    export: "first/apple_health_export",
                    converted: "bridge/first",
                  },
                },
              ]
            : []),
          ...texts.map((_, at) => ({
            name: `e${at}`,
            when: `2026-01-0${at + 3}T09:00:00Z`,
            happened: { kind: "entry" as const, file: `e${at}.ttl` },
          })),
        ],
      };
      const done = await replay({
        keptStore: await storeKept(),
        runtime: RUNTIME,
        app: APP,
        story,
        source,
        vocabulary: files,
        folder: "s",
        title: "",
        pod: new MemoryFiles(story.address),
        newStore,
        layout: await layout(),
        importers: [appleHealthExport],
        performers: converting(PERFORMERS),
      });
      return { done, record };
    }

    /** How many revisions of the record the pod holds. */
    async function revisionsOf(done: Replayed, record: string) {
      let count = 0;
      for (const path of await done.pod.list(""))
        if ((await layout()).isRdf(path))
          count += (
            await parseGraph(
              (await done.pod.read(path)) ?? new Uint8Array(),
              done.pod.iri + path,
              newStore,
            )
          ).triples.filter(
            ([, p, o]) =>
              p.value === `${CASCADE}revisionOf` && o.value === record,
          ).length;
      return count;
    }

    it("takes an edit of a record an import wrote, and writes no file of the record", async () => {
      const { done } = await entered(true, () => [
        entry(1, PEANUT, "AllergyOrIntolerance", allergy("Peanut, edited")),
      ]);
      assert.equal(done.stopped, undefined);
      assert.equal(done.steps.at(-1)?.refused, undefined);
      assert.equal(await revisionsOf(done, PEANUT), 2);
      assert.deepEqual(
        (done.steps.at(-1)?.wrote ?? []).filter((path) =>
          path.includes("beaefb13"),
        ),
        [],
      );
    });

    it("refuses an edit that types a record the pod holds as another kind, naming the record and both kinds", async () => {
      const { done, record } = await entered(false, (held) => [
        entry(
          1,
          "urn:cascade:output-0",
          "AllergyOrIntolerance",
          allergy("Peanut"),
        ),
        entry(
          2,
          held,
          "ProblemOrDiagnosis",
          `<${CASCADE}conditionName> "Peanut"`,
        ),
      ]);
      const stopped = String(done.steps.at(-1)?.refused ?? done.stopped);
      assert.ok(stopped.includes(record), stopped);
      assert.ok(stopped.includes("AllergyOrIntolerance"), stopped);
      assert.ok(stopped.includes("ProblemOrDiagnosis"), stopped);
      assert.equal(await revisionsOf(done, record), 1);
    });

    it("writes no revision for an edit that restates the record's current version", async () => {
      const { done, record } = await entered(false, (held) => [
        entry(
          1,
          "urn:cascade:output-0",
          "AllergyOrIntolerance",
          allergy("Peanut"),
        ),
        entry(2, held, "AllergyOrIntolerance", allergy("Peanut")),
      ]);
      assert.equal(done.stopped, undefined);
      assert.equal(await revisionsOf(done, record), 1);
    });
  });

  describe("reachedIn(graph, document)", () => {
    const doc = "ni:///sha-256;doc";
    const transmitter = (act: string, agent: string): string =>
      `${act} prov:qualifiedAssociation [ prov:agent ${agent} ; prov:hadRole cascade:TransmitterRole ] .`;
    const reached = async (statements: string) =>
      reachedIn(
        await parseGraph(
          new TextEncoder().encode(`@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix pav: <http://purl.org/pav/> .
<${doc}> pav:retrievedOn "2026-01-01T00:00:00Z" .
${statements}`),
          doc,
          newStore,
        ),
        iri(doc),
      );
    const author = `<${doc}> prov:wasAttributedTo <urn:x:author> ; prov:wasGeneratedBy _:writing .
_:writing prov:qualifiedAssociation [ prov:agent <urn:x:author> ; prov:hadRole cascade:AuthorRole ] .`;

    it('returns `""` as the transmitter of a document that names only its author', async () => {
      assert.equal((await reached(author)).transmitter, "");
    });

    it("returns, as the document's transmitter, the IRI of the agent an act that generated it names with the transmitter's role", async () => {
      assert.equal(
        (
          await reached(`${author}
${transmitter("_:writing", "<urn:x:fetcher>")}`)
        ).transmitter,
        "urn:x:fetcher",
      );
    });

    it("returns that one IRI when two acts that produced the document both name it", async () => {
      assert.equal(
        (
          await reached(`<${doc}> prov:wasGeneratedBy _:a , _:b .
${transmitter("_:a", "<urn:x:fetcher>")}
${transmitter("_:b", "<urn:x:fetcher>")}`)
        ).transmitter,
        "urn:x:fetcher",
      );
    });

    it("returns `undefined` when two such acts name two transmitters", async () => {
      assert.equal(
        (
          await reached(`<${doc}> prov:wasGeneratedBy _:a , _:b .
${transmitter("_:a", "<urn:x:fetcher>")}
${transmitter("_:b", "<urn:x:another>")}`)
        ).transmitter,
        undefined,
      );
    });

    it("returns `undefined` for a transmitter that no IRI names", async () => {
      assert.equal(
        (
          await reached(`<${doc}> prov:wasGeneratedBy _:a .
${transmitter("_:a", '[ <http://www.w3.org/2000/01/rdf-schema#label> "Apple Health" ]')}`)
        ).transmitter,
        undefined,
      );
    });
  });
});

/** The bad inputs a story can give a step, each with the sentence `refused` is to say. */
const BAD_INPUT = {
  "no sourceURL": [
    { kind: "import", export: "apple_health_export", converted: "bridge" },
    /AllergyIntolerance-peanut.json: .*has no sourceURL/,
  ],
  "no importer reads": [
    { kind: "import", export: "nothing", converted: "bridge" },
    /^no importer of .* reads s\/nothing$/,
  ],
  "not well-formed": [
    { kind: "import", export: "broken.xml", converted: "bridge" },
    /^s\/broken\.xml: /,
  ],
  "no adapter accepts": [
    { kind: "import", export: "not-a-ccda.xml", converted: "bridge" },
    /^s\/not-a-ccda\.xml: no adapter of application\/cda\+xml accepts it$/,
  ],
  "missing file": [
    { kind: "entry", file: "missing.ttl" },
    /s\/missing\.ttl does not exist$/,
  ],
  "session not a urn:uuid:": [
    { kind: "entry", file: "this-entry.ttl" },
    /^this-entry\.ttl names its session urn:cascade:this-entry: an app mints a urn:uuid: for each entry session once, and keeps it$/,
  ],
  "blank allergen": [
    { kind: "entry", file: "blank-allergen.ttl" },
    /^blank-allergen\.ttl does not conform to the vocabulary's shapes: .*cascade#allergenName: /,
  ],
  "made-up criticality": [
    { kind: "entry", file: "made-up-criticality.ttl" },
    /^made-up-criticality\.ttl does not conform to the vocabulary's shapes: .*cascade#allergyCriticality: /,
  ],
  "session used what is no message": [
    { kind: "entry", file: "used-no-message.ttl" },
    /^used-no-message\.ttl: its session states prov:used of urn:example:paper-card, which is no message the pod holds$/,
  ],
  "session used a message the pod lacks": [
    { kind: "entry", file: "used-message-not-held.ttl" },
    /^used-message-not-held\.ttl: its session states prov:used of urn:uuid:e3f1a7c4-5b28-4d90-a6c1-9d02b8f47e35, which is no message the pod holds$/,
  ],
  "session states what is filed elsewhere": [
    { kind: "entry", file: "session-filed-elsewhere.ttl" },
    /^session-filed-elsewhere\.ttl: its session states what the layout files in .*, not /,
  ],
  "no judgment": [
    { kind: "judgment", file: "no-judgment.ttl" },
    /^no-judgment\.ttl holds 0 judgments, 0 notes and 0 retractions, not one of any$/,
  ],
  "not Turtle": [
    { kind: "judgment", file: "no-turtle.ttl" },
    /^no-turtle\.ttl is no Turtle: /,
  ],
  "version not listed": [
    { kind: "reference", name: "urn:example:unlisted" },
    /urn:example:unlisted, a version references\.ttl does not list$/,
  ],
  "tables with no list": [
    { kind: "open", tables: "tables/missing/" },
    /s\/tables\/missing\/references\.ttl does not exist$/,
  ],
} as const satisfies Record<string, readonly [Step["happened"], RegExp]>;

/** A story whose steps are each given bad input by the story's own files, then a creation that is not. */
async function badInputReplay(): Promise<Replayed> {
  const source = new MemoryFiles("https://story.example/");
  await source.write(
    "s/apple_health_export/export.xml",
    new TextEncoder().encode(
      '<HealthData><ClinicalRecord sourceName="Example Hospital" fhirVersion="4.0.1" receivedDate="2026-01-02 10:00:00 +0000" resourceFilePath="/clinical-records/AllergyIntolerance-peanut.json"/></HealthData>',
    ),
  );
  await source.write(
    "s/apple_health_export/clinical-records/AllergyIntolerance-peanut.json",
    new TextEncoder().encode('{"resourceType": "AllergyIntolerance"}'),
  );
  await source.write(
    "s/broken.xml",
    new TextEncoder().encode('<ClinicalDocument xmlns="urn:hl7-org:v3"><id>'),
  );
  await source.write(
    "s/not-a-ccda.xml",
    new TextEncoder().encode('<ClinicalDocument xmlns="urn:hl7-org:v3"/>'),
  );
  await source.write("s/no-judgment.ttl", new Uint8Array());
  await source.write("s/no-turtle.ttl", new TextEncoder().encode("<a> <b>"));
  await source.write("s/references/references.ttl", new Uint8Array());
  for (const [file, allergen, criticality] of [
    ["blank-allergen.ttl", "", "high"],
    ["made-up-criticality.ttl", "Peanuts", "extreme"],
  ])
    await source.write(
      `s/${file}`,
      new TextEncoder().encode(`@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:7d4a1c9e-3b6f-4e28-8a15-c0f2e9b7d364> a prov:Activity .
<urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  <https://ns.cascadeprotocol.org/cascade#allergenName> "${allergen}" ;
  <https://ns.cascadeprotocol.org/cascade#allergyCriticality> "${criticality}" .`),
    );
  for (const [file, used] of [
    ["used-no-message.ttl", "urn:example:paper-card"],
    [
      "used-message-not-held.ttl",
      "urn:uuid:e3f1a7c4-5b28-4d90-a6c1-9d02b8f47e35",
    ],
  ])
    await source.write(
      `s/${file}`,
      new TextEncoder().encode(`@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:7d4a1c9e-3b6f-4e28-8a15-c0f2e9b7d364> a prov:Activity ; prov:used <${used}> .
<urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  <https://ns.cascadeprotocol.org/cascade#allergenName> "Peanuts" .`),
    );
  await source.write(
    "s/session-filed-elsewhere.ttl",
    new TextEncoder().encode(`@prefix prov: <http://www.w3.org/ns/prov#> .
<urn:uuid:7d4a1c9e-3b6f-4e28-8a15-c0f2e9b7d364> a prov:Activity ; prov:invalidated <urn:example:x> ; prov:wasAssociatedWith <urn:example:p> .
<urn:example:p> a prov:Person .
<urn:cascade:output-0> a <https://ns.cascadeprotocol.org/cascade#AllergyOrIntolerance> .
<urn:cascade:output-0-version> prov:specializationOf <urn:cascade:output-0> ;
  <https://ns.cascadeprotocol.org/cascade#allergenName> "Peanuts" .`),
  );
  await source.write(
    "s/this-entry.ttl",
    new TextEncoder().encode(
      "<urn:cascade:this-entry> a <http://www.w3.org/ns/prov#Activity> .",
    ),
  );
  const declining: Adapter = {
    accepts: () => Promise.resolve(false),
    convert: () =>
      Promise.reject(new AdapterError("document", "it is not read")),
    free: () => Promise.resolve(),
  };
  const story: Story = {
    address: "https://pod.example/",
    subject: "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70",
    steps: [
      ...Object.entries(BAD_INPUT).map(([name, [happened]], index) => ({
        name,
        when: `2026-06-${String(index + 1).padStart(2, "0")}T09:00:00Z`,
        happened: happened as Step["happened"],
      })),
      {
        name: "create",
        when: "2026-06-29T09:00:00Z",
        happened: { kind: "creation" },
      },
    ],
  };
  return replay({
    keptStore: await storeKept(),
    runtime: RUNTIME,
    app: APP,
    story,
    source,
    vocabulary: await vocabulary(),
    folder: "s",
    title: "",
    pod: new MemoryFiles(story.address),
    newStore,
    layout: await layout(),
    importers: [appleHealthExport, ccdaDownload],
    performers: {
      ...PERFORMERS,
      import: importing(() => Promise.resolve(() => [declining])),
    },
  });
}

/**
 * A pod whose import of one C-CDA document is given `adapter`, or each of those listed, in order; `files` is the pod's
 * files, and `adaptersAsked` is called when the import asks for its adapters, which it does only for a document the pod
 * does not keep.
 */
async function importWith(
  adapter: Adapter | readonly Adapter[],
  files: Files = new MemoryFiles("https://pod.example/"),
  adaptersAsked: () => void = () => undefined,
  asked?: Pick<ConvertOptions, "sourceSchema">,
) {
  const download = new MemoryFiles("https://download.example/");
  await download.write("summary.xml", new TextEncoder().encode(CDA));
  const time = new StoryTime();
  time.begin("2026-06-01T09:00:00Z");
  const pod = new CorePod({
    keptStore: await storeKept(),
    runtime: RUNTIME,
    pod: files,
    address: "https://pod.example/",
    subject: "urn:uuid:3c9f1a2e-7b64-4d08-9e5a-6f2b8c1d4e70",
    title: "",
    vocabulary: await vocabulary(),
    layout: await layout(),
    newStore,
    time,
    importers: [ccdaDownload],
    references: () => Promise.reject(new Error("an import reads no table")),
  });
  return pod.import(
    download,
    "summary.xml",
    async () => {
      adaptersAsked();
      return () => (Array.isArray(adapter) ? adapter : [adapter]);
    },
    undefined,
    asked,
  );
}

/**
 * An adapter that is asked what the runtime may ask of it: `asked` counts its `accepts` calls and `converted` its
 * `convert` calls. Its convert gives `conversion`, or fails with it where it is an error. Its accepts gives `accepts`.
 */
function counting(
  accepts: boolean,
  conversion: Conversion | Error,
): Adapter & { asked: number; converted: number } {
  const adapter = {
    asked: 0,
    converted: 0,
    accepts: () => {
      adapter.asked++;
      return Promise.resolve(accepts);
    },
    convert: () => {
      adapter.converted++;
      return conversion instanceof Error
        ? Promise.reject(conversion)
        : Promise.resolve(conversion);
    },
    free: () => Promise.resolve(),
  };
  return adapter;
}

/** An adapter that fails with `kind` when asked to `on`, and is otherwise as a real one does. */
function failing(
  on: "accepts" | "convert",
  kind: "document" | "fault",
): Adapter {
  const fail = () => Promise.reject(new AdapterError(kind, "it fails"));
  return {
    accepts: on === "accepts" ? fail : () => Promise.resolve(true),
    convert:
      on === "convert" ? fail : () => Promise.reject(new Error("unreached")),
    free: () => Promise.resolve(),
  };
}

/**
 * A step whose input breaks a rule is refused: the call returns `refused`, a sentence saying which rule, and writes no
 * file. A failure that is not the input's fault is thrown instead.
 * @rule runtime/arrivals.feature A14
 */
describe("Refusing a step that cannot be filed · Performed.refused", () => {
  let examples: ReadonlyMap<string, string | undefined>;
  let stoppedAt: unknown[];
  let blank: Replayed;
  let bad: Replayed;
  const sentence = (name: keyof typeof BAD_INPUT): string =>
    bad.steps.find(({ step }) => step.name === name)?.refused ?? "";
  const says = (name: keyof typeof BAD_INPUT): RegExp => BAD_INPUT[name][1];

  before(async () => {
    const replays = await Promise.all(
      [
        "a Bridge graph holding a statement about nothing the pod files",
        "a record of a type the pod files nowhere",
        "one import's documents disagreeing on the import's description, so not even the agreeing one is written",
        "an entry holding two activities",
      ].map((example) =>
        replayed(FEATURE, example, { importers: [appleHealthExport] }),
      ),
    );
    const refused = new Map<string, string | undefined>();
    for (const { steps } of replays)
      for (const { step, refused: why } of steps) refused.set(step.name, why);
    examples = refused;
    stoppedAt = replays.map(({ stopped }) => stopped);
    [blank, bad] = await Promise.all([strayReplay("blank"), badInputReplay()]);
  });

  describe("given an import", () => {
    it("returns `refused` for a graph holding a statement about nothing the pod files", () => {
      assert.match(
        examples.get("stray-statement") ?? "",
        /holds a statement about no record, version, arrival, document or import/,
      );
    });

    it("returns `refused` for a record of a type the pod files nowhere, naming the type", () => {
      assert.match(
        examples.get("type-filed-nowhere") ?? "",
        /is of no type the pod files: .*NoSuchRecord/,
      );
    });

    it("returns `refused` when the import's documents disagree on its description", () => {
      assert.match(
        examples.get("import-disagreement") ?? "",
        /documents disagree on the import's label, start or association/,
      );
    });

    it("returns `refused` for a clinical record its export gives no `sourceURL`, naming the file", () => {
      assert.match(sentence("no sourceURL"), says("no sourceURL"));
    });

    it("returns `refused` for a path no importer reads", () => {
      assert.match(sentence("no importer reads"), says("no importer reads"));
    });

    it("returns `refused` for a document that is not well-formed XML, naming it", () => {
      assert.match(sentence("not well-formed"), says("not well-formed"));
    });

    it("returns `refused` for a CDA document no adapter accepts", () => {
      assert.match(sentence("no adapter accepts"), says("no adapter accepts"));
    });

    it("returns `refused` for a revision whose content holds a blank node", () => {
      assert.match(
        blank.steps[1]?.refused ?? "",
        /^the revision of urn:uuid:.*holds a blank node/,
      );
    });
  });

  describe("given records entered by the owner", () => {
    it("returns `refused` for a file that does not exist", () => {
      assert.match(sentence("missing file"), says("missing file"));
    });

    it("returns `refused` for an entry session not named by a `urn:uuid:`", () => {
      assert.match(
        sentence("session not a urn:uuid:"),
        says("session not a urn:uuid:"),
      );
    });

    it("returns `refused` for a session that states what the layout files outside the sessions' folder", () => {
      assert.match(
        sentence("session states what is filed elsewhere"),
        says("session states what is filed elsewhere"),
      );
    });

    it("returns `refused` for a version that breaks the vocabulary's shapes, naming the property", () => {
      assert.match(sentence("blank allergen"), says("blank allergen"));
      assert.match(
        sentence("made-up criticality"),
        says("made-up criticality"),
      );
    });

    it("returns `refused` for a file that describes two acts", () => {
      assert.match(
        examples.get("entry-of-two-activities") ?? "",
        /holds 2 activities, not one/,
      );
    });

    it("returns `refused` for a version whose content holds a blank node", () => {
      assert.match(
        blank.steps[2]?.refused ?? "",
        /^blank\.ttl: .*holds a blank node/,
      );
    });
  });

  describe("given a judgment", () => {
    it("returns `refused` for a file holding no judgment and no retraction", () => {
      assert.match(sentence("no judgment"), says("no judgment"));
    });

    it("returns `refused` for a file that is not Turtle", () => {
      assert.match(sentence("not Turtle"), says("not Turtle"));
    });
  });

  describe("given a table version, or tables, that are not there", () => {
    it("returns `refused` for a version `references.ttl` does not list", () => {
      assert.match(sentence("version not listed"), says("version not listed"));
    });

    it("returns `refused` for an open with a folder that has no `references.ttl`", () => {
      assert.match(
        sentence("tables with no list"),
        says("tables with no list"),
      );
    });
  });

  describe("given a refused step", () => {
    it("writes no file", () => {
      for (const name of Object.keys(BAD_INPUT))
        assert.deepEqual(
          bad.steps.find(({ step }) => step.name === name)?.wrote,
          [],
          name,
        );
      for (const step of blank.steps.slice(1, 3))
        assert.deepEqual(step.wrote, [], step.step.name);
    });

    it("does not stop `replay()`, which performs the step after it", () => {
      assert.equal(bad.stopped, undefined);
      assert.notDeepEqual(bad.steps.at(-1)?.wrote, []);
      assert.equal(blank.steps[3]?.refused, undefined);
      assert.notDeepEqual(blank.steps[3]?.wrote, []);
      assert.deepEqual(stoppedAt, [undefined, undefined, undefined, undefined]);
    });
  });

  describe("given several adapters of the media type, one of which fails with a `AdapterError` of kind `document`", () => {
    const other = () => counting(false, new Error("unreached"));

    it("returns `refused`, with the adapter's reason, whether it fails when asked or when it converts", async () => {
      for (const on of ["accepts", "convert"] as const)
        assert.equal(
          (await importWith([failing(on, "document"), other()])).refused,
          "summary.xml: it fails",
          on,
        );
    });

    it("writes no file for it", async () => {
      for (const on of ["accepts", "convert"] as const)
        assert.deepEqual(
          (await importWith([failing(on, "document"), other()])).wrote,
          [],
          on,
        );
    });
  });

  describe("given a document no adapter of its media type accepts", () => {
    const REFUSED = "summary.xml: no adapter of application/cda+xml accepts it";

    it("returns `refused` for the one adapter, whose conversion fails with kind `document`, and does not ask it", async () => {
      const adapter = counting(false, new AdapterError("document", "it fails"));
      const done = await importWith(adapter);
      assert.equal(done.refused, REFUSED);
      assert.deepEqual(done.wrote, []);
      assert.equal(adapter.asked, 0);
    });

    it("returns `refused` for an adapter that is none, naming no adapter", async () => {
      const done = await importWith([]);
      assert.equal(done.refused, REFUSED);
    });

    it("asks each adapter in turn where several share the media type, and converts with the first that accepts it", async () => {
      const declining = counting(false, new Error("unreached"));
      const accepting = counting(true, {
        graph: new Uint8Array(),
        findings: [],
        timings: new Map(),
      });
      const never = counting(true, new Error("unreached"));
      await importWith([declining, accepting, never]);
      assert.deepEqual(
        [declining, accepting, never].map(({ asked, converted }) => [
          asked,
          converted,
        ]),
        [
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      );
    });

    it("refuses where several adapters share the media type and none accepts it", async () => {
      const done = await importWith([
        counting(false, new Error("unreached")),
        counting(false, new Error("unreached")),
      ]);
      assert.equal(done.refused, REFUSED);
    });
  });

  describe("given an adapter that breaks, which throws rather than refuses", () => {
    it("rejects with the error for a `AdapterError` of kind `fault`, from the one adapter's conversion or from one that is asked", async () => {
      await assert.rejects(importWith(failing("convert", "fault")), /it fails/);
      await assert.rejects(
        importWith([
          failing("accepts", "fault"),
          counting(false, new Error("unreached")),
        ]),
        /it fails/,
      );
    });
  });
});
