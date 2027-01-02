import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import {
  canonical,
  type Files,
  MemoryFiles,
  ntriples,
  OxigraphStore,
  type Triple,
  appPackageUrl,
  tableTerms,
} from "@cascade-runtime/runtime";
import {
  checkouts,
  findRoot,
  FolderFiles,
} from "@cascade-runtime/runtime/node";
import { filesBeside, partsOf } from "../src/node/resolved.js";
import { keptStore } from "../src/node/store.js";
import { versionDatabases } from "../src/node/version-databases.js";
import { openPodWith, type Parts, type Pod } from "../src/pod.js";
import { APP, enterAsSubject } from "./writing.js";
import {
  CLASSIFICATIONS,
  DEFAULT_TABLE_VERSION,
} from "../src/tables/constants.js";
import { Tables, versionName, writeStarterCopies } from "../src/tables.js";

// What the app's reference tables say of a code, and of a pod's records: tables.search(), tables.inPanels(),
// tables.classedElsewhere(), pod.medicationClasses() and pod.panelResults(), each over tables made here from the rules
// (the vocabulary's queries/tables/*.rq and the table kinds of its ontology), each over both back ends of the lookups;
// and that both back ends answer every lookup alike, over these tables and, when `CASCADE_TABLES_STARTER` names a
// package's starter copies (its `components/tables/`), over every version they ship.

const FEED = "https://tables.example/feed.ttl";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RXNORM = "https://ns.cascadeprotocol.org/codes/rxnorm/";
const MEDRT = "https://ns.cascadeprotocol.org/codes/medrt/";
const LOINC = "http://loinc.org/rdf/";
const TURTLE = `@prefix cascade: <${CASCADE}> .
@prefix rxnorm: <${RXNORM}> .
@prefix medrt: <${MEDRT}> .
@prefix loinc: <${LOINC}> .
@prefix obo: <http://purl.obolibrary.org/obo/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix pav: <http://purl.org/pav/> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix spdx: <http://spdx.org/rdf/terms#> .
`;

/** A mapping row: `source` to `target` by `property`, with what else the row says. */
const row = (
  name: string,
  source: string,
  property: string,
  target: string,
  more = "",
): string =>
  `<urn:test:row:${name}> a owl:Axiom ; owl:annotatedSource ${source} ; owl:annotatedProperty ${property} ;
  owl:annotatedTarget ${target} ${more} .`;

/**
 * Lisinopril 10 MG Oral Tablet (314076) has the ingredient lisinopril (29046), which the drug classes table classes only
 * in its anhydrous form (1546022), the precise ingredient of another product. Estradiol 1 MG Oral Tablet (197658) has the ingredient estradiol (4083), which it
 * classes. The basic metabolic panel (51990-0) requires sodium (2951-2) and potassium (2823-3).
 */
const SERIES: Record<string, { kind: string; rows: string }> = {
  "urn:uuid:1a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6": {
    kind: "ProductIngredients",
    rows: [
      row("tablet", "rxnorm:314076", "obo:RO_0002248", "rxnorm:29046"),
      row("anhydrous", "rxnorm:1546022", "obo:RO_0002248", "rxnorm:29046"),
      row(
        "anhydrousTabletPrecisely",
        "rxnorm:1546023",
        "cascade:hasPreciseIngredient",
        "rxnorm:1546022",
      ),
      row("lisinopril", "rxnorm:29046", "obo:RO_0002248", "rxnorm:29046"),
      row("estradiolTablet", "rxnorm:197658", "obo:RO_0002248", "rxnorm:4083"),
      row("estradiol", "rxnorm:4083", "obo:RO_0002248", "rxnorm:4083"),
      // Ibuprofen's 200 mg and 100 mg tablets, and one of it and famotidine, which is of the concept of the two.
      row("ibuprofen", "rxnorm:5640", "obo:RO_0002248", "rxnorm:5640"),
      row("ibuprofen200", "rxnorm:310965", "obo:RO_0002248", "rxnorm:5640"),
      row("ibuprofen100", "rxnorm:310963", "obo:RO_0002248", "rxnorm:5640"),
      row("twoTablet", "rxnorm:1100066", "obo:RO_0002248", "rxnorm:1100065"),
      row("two", "rxnorm:1100065", "obo:RO_0002248", "rxnorm:1100065"),
      row(
        "twoOne",
        "rxnorm:1100065",
        "cascade:combinesIngredient",
        "rxnorm:5640",
      ),
    ].join("\n"),
  },
  "urn:uuid:2a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6": {
    kind: "DrugClasses",
    rows: [
      row(
        "anhydrousEpc",
        "rxnorm:1546022",
        "cascade:establishedPharmacologicClass",
        "medrt:N0000175562",
      ),
      row(
        "estradiolEpc",
        "rxnorm:4083",
        "cascade:establishedPharmacologicClass",
        "medrt:N0000175825",
      ),
    ].join("\n"),
  },
  "urn:uuid:3a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6": {
    kind: "PanelMembers",
    rows: [
      row(
        "sodium",
        "loinc:51990-0",
        "obo:RO_0002351",
        "loinc:2951-2",
        `; cascade:panelSequence 1 ; cascade:observationRequiredInPanel "R"`,
      ),
      row(
        "potassium",
        "loinc:51990-0",
        "obo:RO_0002351",
        "loinc:2823-3",
        `; cascade:panelSequence 2 ; cascade:observationRequiredInPanel "R"`,
      ),
    ].join("\n"),
  },
  "urn:uuid:4a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6": {
    kind: "CodeNames",
    rows: `loinc:2823-3 skos:prefLabel "Potassium [Moles/volume] in Serum or Plasma" .
loinc:2951-2 skos:prefLabel "Sodium [Moles/volume] in Serum or Plasma" .
loinc:51990-0 skos:prefLabel "Basic metabolic panel - Blood" .`,
  },
};
const NAMES = "urn:uuid:4a1e2c3d-4b5a-4c6d-8e7f-a1b2c3d4e5f6";

async function gzipped(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  );
}

async function hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The feed serving one version of each series: its catalog, and each version's rows by URL. */
async function served(): Promise<{
  catalog: Triple[];
  files: Map<string, Uint8Array<ArrayBuffer>>;
}> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let turtle = TURTLE;
  for (const [series, { kind, rows }] of Object.entries(SERIES)) {
    const triples = await new OxigraphStore().parse(
      `${TURTLE}${rows}`,
      "urn:test:rows",
    );
    const version = await versionName(series, undefined, triples);
    const bytes = await gzipped(
      (await canonical(triples))
        .split("\n")
        .filter((nt) => nt.trim() !== "")
        .map((nt) => `${nt.replace(/\s*\.\s*$/, "")} <${version}> .`)
        .sort()
        .join("\n"),
    );
    const url = `https://tables.example/rows/${kind}.nq.gz`;
    files.set(url, bytes);
    turtle += `<${series}> a cascade:ReferenceSeries ; rdfs:label "${kind}" ; cascade:tableKind cascade:${kind} ;
  dcat:hasCurrentVersion <${version}> .
<${version}> prov:specializationOf <${series}> ; pav:version "1" ;
  dcat:distribution [ dcat:downloadURL <${url}> ; spdx:checksum [ spdx:checksumValue "${await hex(bytes)}" ] ] .
`;
  }
  return {
    catalog: await new OxigraphStore().parse(turtle, FEED),
    files,
  };
}

const components = await checkouts(
  findRoot(dirname(fileURLToPath(import.meta.url))),
);
const parts: Parts = { ...(await partsOf(components)), keepStore: keptStore };
let scratch: string;
/** The test process's own shared folder (test/offline-main.ts), where the databases are built: never the user's. */
const STORE = process.env.CASCADE_TABLES_STORE;
if (STORE === undefined || STORE === "")
  throw new Error(
    "the tests run with CASCADE_TABLES_STORE set (test/offline-main.ts)",
  );
/** The two back ends of the lookups: a version's text and the listing and index beside it, and its SQLite file (Node). */
const BACKS = ["text", "SQLite"] as const;
const tablesOver = {} as Record<(typeof BACKS)[number], Tables>;
/** The tables of the back end whose tests run now. */
let tables: Tables;

before(async () => {
  scratch = await mkdtemp(join(tmpdir(), "cascade-table-reads-"));
  const { catalog, files } = await served();
  const fetchOf: typeof fetch = async (input) => {
    const url = String(input);
    if (url === FEED)
      return new Response(new TextDecoder().decode(ntriples(catalog)));
    const bytes = files.get(url);
    return bytes === undefined
      ? new Response(null, { status: 404 })
      : new Response(bytes.slice());
  };
  const starter = new MemoryFiles("urn:test:starter/");
  await writeStarterCopies(
    {
      feeds: [FEED],
      vocabulary: parts.vocabulary,
      newStore: parts.newStore,
      fetch: fetchOf,
    },
    (path, bytes) => starter.write(path, bytes),
  );
  Object.assign(
    tablesOver,
    bothOver(starter, join(STORE, "table-reads", "fixture")),
  );
});

/** Tables over the starter copies on each back end, the databases in `databases`. */
function bothOver(
  starter: Files,
  databases: string,
  preference?: Readonly<Record<string, readonly string[]>>,
): Record<(typeof BACKS)[number], Tables> {
  const over = (back: (typeof BACKS)[number]): Tables =>
    new Tables({
      files: new MemoryFiles("urn:test:app/"),
      feeds: [],
      vocabulary: parts.vocabulary,
      newStore: parts.newStore,
      starter,
      ...(preference === undefined ? {} : { preference }),
      ...(back === "SQLite" ? { databases: versionDatabases(databases) } : {}),
    });
  return { text: over("text"), SQLite: over("SQLite") };
}

after(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/** A pod over the tables, the records given entered by its owner. */
async function podWith(name: string, records: string): Promise<Pod> {
  const pod = await openPodWith(
    { ...parts, tables, beside: filesBeside },
    join(scratch, name),
    { app: appPackageUrl(APP) },
  );
  const entered = await enterAsSubject(
    pod,
    `${TURTLE}
<urn:uuid:${crypto.randomUUID()}> a prov:Activity ;
  prov:qualifiedAssociation [ prov:agent <${pod.owner}> ; prov:hadRole cascade:PatientRole ] .
${records.replaceAll("SUBJECT", `<${pod.subject}>`)}`,
  );
  assert.equal(entered.refused, undefined, entered.refused);
  return pod;
}

for (const back of BACKS)
  describe(`Over the ${back} back end`, () => {
    before(() => {
      tables = tablesOver[back];
    });
    lookups(back);
  });

function lookups(back: string): void {
  describe("tables.search(series, text)", () => {
    it("finds a code by part of its name, whatever its case", async () => {
      const { found } = await tables.search(NAMES, "POTASSIUM");
      assert.deepEqual(
        found.map(({ code }) => code),
        [`${LOINC}2823-3`],
      );
    });
  });

  describe("tables.inPanels(code)", () => {
    it("gives the panel that lists a test, with the test's place in it", async () => {
      assert.deepEqual(
        (await tables.inPanels(`${LOINC}2823-3`)).flatMap(({ panels }) =>
          panels.map(({ notation, sequence }) => [notation, sequence]),
        ),
        [["51990-0", 2]],
      );
    });

    it("gives nothing for a test no panel lists", async () => {
      assert.deepEqual(await tables.inPanels(`${LOINC}9999-9`), []);
    });
  });

  describe("tables.classedElsewhere(codes)", () => {
    it("gives a product whose ingredient is classed only in another form, with that ingredient, and not one classed through its own", async () => {
      assert.deepEqual(
        await tables.classedElsewhere([`${RXNORM}314076`, `${RXNORM}197658`]),
        new Map([[`${RXNORM}314076`, [`${RXNORM}29046`]]]),
      );
    });
  });

  describe("pod.medicationClasses()", () => {
    it("gives a medication that states two codes the class one of them reaches", async () => {
      const pod = await podWith(
        `${back}-classes`,
        `<urn:cascade:output-1> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-1-version> prov:specializationOf <urn:cascade:output-1> ; cascade:patient SUBJECT ;
  cascade:drugName "Estradiol 1 MG Oral Tablet" ; cascade:rxNormCode rxnorm:999999 , rxnorm:197658 ;
  cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "active" .`,
      );
      try {
        assert.deepEqual(
          (await pod.medicationClasses()).map(({ medication, class: of }) => [
            medication,
            of,
          ]),
          [["Estradiol 1 MG Oral Tablet", `${MEDRT}N0000175825`]],
        );
      } finally {
        await pod.close();
      }
    });
  });

  describe("pod.store.entries(), beside a request not to take a medicine", () => {
    for (const [what, taken, asked, word] of [
      [
        "another strength",
        "310965",
        "rxnorm:310963",
        "do-not-take-other-product",
      ],
      [
        "another strength, each with the ingredient's code too",
        "310965 , rxnorm:5640",
        "rxnorm:310963 , rxnorm:5640",
        "do-not-take-other-product",
      ],
      ["its ingredient", "310965", "rxnorm:5640", "do-not-take"],
      [
        "one of its two ingredients, by what the table says the two are made of",
        "1100066",
        "rxnorm:5640",
        "do-not-take",
      ],
    ] as const)
      it(`says ${word} where the request is of ${what}`, async () => {
        const medicine = (name: string, codes: string, more: string) =>
          `<urn:cascade:output-${name}> a cascade:PrescribedOrReportedMedication .
<urn:cascade:output-${name}-version> prov:specializationOf <urn:cascade:output-${name}> ; cascade:patient SUBJECT ;
  cascade:drugName "Made up ${name}" ; cascade:rxNormCode ${codes} ; cascade:prescribedOrReported "prescribed" ;
  cascade:medicationRequestIntent "order" ; cascade:workflowStatus "active" ${more} .`;
        const pod = await podWith(
          `${back}-${what.replaceAll(/[^a-z]+/g, "-")}`,
          [
            medicine("1", `rxnorm:${taken}`, ""),
            medicine("2", asked, "; cascade:doNotPerform true"),
          ].join("\n"),
        );
        try {
          const rows = pod.store
            .entries({ kind: "medication", status: "all", limit: 9 })
            .items.map(({ status, disagreements }) => [status, disagreements]);
          assert.deepEqual(rows.sort(), [
            ["active", [word]],
            ["do-not-take", undefined],
          ]);
          assert.deepEqual(
            pod.store
              .review()
              .filter(({ kind }) => String(kind).startsWith("do-not-take"))
              .map(({ kind, names }) => [kind, names.length]),
            word === "do-not-take" ? [[word, 2]] : [],
          );
        } finally {
          await pod.close();
        }
      });
  });

  describe("pod.panelResults(panel)", () => {
    it("gives the pod's result for a test the panel requires, and a test it has no result for with no entry", async () => {
      const pod = await podWith(
        `${back}-panels`,
        `<urn:cascade:output-1> a cascade:LaboratoryTestResult .
<urn:cascade:output-1-version> prov:specializationOf <urn:cascade:output-1> ; cascade:patient SUBJECT ;
  cascade:testName "Potassium" ; cascade:testCode loinc:2823-3 ; cascade:workflowStatus "final" ;
  cascade:resultClinicallyRelevantTime "2025-03-27T09:00:00Z"^^xsd:dateTime .`,
      );
      try {
        assert.deepEqual(
          (await pod.panelResults(`${LOINC}51990-0`))
            .map(({ member, required, entry }) => [
              member,
              required,
              entry === undefined ? "none" : "an entry",
            ])
            .sort(),
          [
            [`${LOINC}2823-3`, "R", "an entry"],
            [`${LOINC}2951-2`, "R", "none"],
          ],
        );
      } finally {
        await pod.close();
      }
    });

    for (const [value, says] of [
      ["stated absent", "cascade:statedAbsent true"],
      ["cancelled", 'cascade:workflowStatus "cancelled"'],
      ["entered in error", 'cascade:workflowStatus "entered-in-error"'],
    ] as const)
      it(`counts no result that says no: ${value}`, async () => {
        const pod = await podWith(
          `${back}-panels-${value.replaceAll(" ", "-")}`,
          `<urn:cascade:output-1> a cascade:LaboratoryTestResult .
<urn:cascade:output-1-version> prov:specializationOf <urn:cascade:output-1> ; cascade:patient SUBJECT ;
  cascade:testName "Potassium" ; cascade:testCode loinc:2823-3 ; ${says} .`,
        );
        try {
          assert.deepEqual(
            (await pod.panelResults(`${LOINC}51990-0`)).map(
              ({ entry }) => entry,
            ),
            [],
          );
        } finally {
          await pod.close();
        }
      });
  });
}

/** What is searched for in every series, alone and all together: names, notations, an IRI, a pattern's own characters. */
const SEARCHED = [
  "potassium",
  "SODIUM",
  "glucose",
  "metformin",
  "sodium chloride",
  "a",
  "ab",
  "2823-3",
  "51990-0",
  "197361",
  `${LOINC}2823-3`,
  "zzzz",
  "[*?",
];

/** The N-Triples lines of triples, sorted: what two reads of the same rows share whatever their order. */
function linesOf(triples: Triple[]): string[] {
  return new TextDecoder()
    .decode(ntriples(triples))
    .split("\n")
    .filter((line) => line !== "")
    .sort();
}

/**
 * Asks both back ends, for every code each series lists, page by page: the search, the rows a page finds and the code a
 * notation names (and ClinVar's classification). For a sample of about 300 codes, for the lookups that read across
 * series: about(codes), facts and its classes, inPanels, panelRows, reached and classedElsewhere; and the searches of
 * `SEARCHED` in each series and in all. Each answer must be the same. The codes compared.
 */
async function answerAlike(
  over: Record<(typeof BACKS)[number], Tables>,
): Promise<number> {
  const { text, SQLite: sql } = over;
  const references = await text.references();
  const terms = await tableTerms(parts.vocabulary, parts.newStore);
  const series = references.index
    .subjects(DEFAULT_TABLE_VERSION)
    .filter((each) => references.kindOf(each.value) !== undefined)
    .map(({ value }) => value)
    .sort();
  const same = async <T>(
    what: string,
    ask: (tables: Tables) => Promise<T>,
  ): Promise<T> => {
    const [expected, actual] = [await ask(text), await ask(sql)];
    assert.deepEqual(actual, expected, what);
    return expected;
  };
  const every: string[] = [];
  for (const each of series) {
    const kind = references.kindOf(each);
    for (let page = 1; ; page += 1) {
      const found = await same(`${each}, page ${page}`, (tables) =>
        tables.search(each, "", page),
      );
      // The matcher asks for the rows of many codes at once, as here a page's.
      await same(
        `the rows page ${page} finds in ${found.version}`,
        async (tables) =>
          linesOf(
            await (
              await tables.references()
            ).rows(found.version!, {
              codes: new Set(found.found.map(({ code }) => code)),
              terms,
            }),
          ),
      );
      for (const { code, notation } of found.found) {
        await same(`${each} writes ${notation}`, (tables) =>
          tables.codeNamed(each, notation),
        );
        if (kind === CLASSIFICATIONS)
          await same(`what ClinVar says of ${notation}`, (tables) =>
            tables.variantClassification({ hgvs: [], variations: [notation] }),
          );
        every.push(code);
      }
      if (found.offset + found.size >= found.total) break;
    }
  }
  for (const wanted of SEARCHED)
    for (const among of [...series.map((each) => [each]), series])
      for (const page of [1, 2])
        await same(`${wanted} in ${among.join(" ")}, page ${page}`, (tables) =>
          tables.search(among, wanted, page),
        );
  // About 300 codes, every code of a small table.
  const step = Math.max(1, Math.floor(every.length / 300));
  const sampled = every.filter((_, at) => at % step === 0);
  await same(`what the tables say of the sampled codes`, async (tables) => [
    ...(await tables.about(sampled)),
  ]);
  for (const code of sampled) {
    await same(`the facts of ${code}`, (tables) => tables.facts(code));
    await same(
      `the classes of ${code}`,
      async (tables) => (await tables.facts(code)).classes,
    );
    await same(`the panels of ${code}`, (tables) => tables.inPanels(code));
    await same(`the rows of panel ${code}`, async (tables) =>
      (await tables.panelRows(code)).map(({ version, rows }) => ({
        version,
        rows: linesOf(rows),
      })),
    );
    await same(`the rows ${code} reaches`, async (tables) =>
      (await tables.reached([code])).map(({ version, rows }) => ({
        version,
        rows: linesOf(rows),
      })),
    );
    await same(`where ${code} is classed elsewhere`, (tables) =>
      tables.classedElsewhere([code]),
    );
  }
  return every.length;
}

describe("Both back ends of the lookups · Tables over text and over SQLite", () => {
  it("answer every lookup alike, over every code of every series", async () => {
    assert.ok((await answerAlike(tablesOver)) >= 10);
  });

  const shipped = process.env.CASCADE_TABLES_STARTER;
  if (shipped !== undefined && shipped !== "")
    it(`answer every lookup alike over every version ${shipped} ships`, async () => {
      const { local } = await partsOf(components);
      const compared = await answerAlike(
        bothOver(
          new FolderFiles(shipped),
          join(STORE, "table-reads", "shipped"),
          local.config.tables.preference,
        ),
      );
      globalThis.console.log(`compared ${compared} codes`);
    });
});
