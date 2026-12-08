import assert from "node:assert/strict";
import { dirname } from "node:path";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Files, MemoryFiles } from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { readOneFact } from "../src/one-fact.js";
import { hubFiles } from "../src/front-page.js";
import { PLAIN } from "../src/html.js";
import type { AdapterRead, PagesContext } from "../src/hub/context.js";
import { adaptersSection } from "../src/hub/adapters.js";
import { buildTree } from "../src/sections.js";

const FHIR_REPOSITORY =
  "https://github.com/the-cascade-protocol/cascade-bridge-adapter-fhir-r4";
const CCDA_REPOSITORY =
  "https://github.com/the-cascade-protocol/cascade-bridge-adapter-ccda";
const COMMIT = "4aeb5230a1b2c3d4e5f60718293a4b5c6d7e8f90";
const FHIR_TREE = `${FHIR_REPOSITORY}/tree/${COMMIT}/`;
const INDEX = "adapters/index.html";
const FHIR_PAGE = "adapters/fhir-r4/index.html";

const ONTOLOGY = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

<https://ns.cascadeprotocol.org/cascade#> a owl:Ontology .

cascade:ProblemOrDiagnosis a owl:Class .
cascade:AllergyOrIntolerance a owl:Class .
cascade:conditionCode a owl:DatatypeProperty .
cascade:onsetDate a owl:DatatypeProperty .
cascade:allergenName a owl:DatatypeProperty .
`;

const ALL = `kind: all
rows:
  - { path: id, rule: identifier, gap: fhir:idNotCarried }
`;

const PATIENT = `# A patient.
kind: Patient
from:
  - { type: Patient, when: from-server }
  - { type: Patient, when: named }
becomes: cascade:PatientProfile

rows:
  - { path: birthDate, predicate: cascade:dateOfBirth, rule: date }
  - { path: [name, alias], predicate: foaf:name, rule: text, with: { other: foaf:nick } }
  - { path: photo, gap: fhir:photoNotCarried }
  - { path: gender, predicate: cascade:administrativeGender, rule: gender, gaps: { code: fhir:genderNotMapped } }
`;

/** An adapter's tables: one for every kind of record, and one for a patient. */
const TABLES: Readonly<Record<string, string>> = {
  "tables/patient.yaml": PATIENT,
  "tables/all.yaml": ALL,
};

const encoder = new TextEncoder();

const DOWNLOADS = "conformance/priya-natarajan/scripted-input/priya/downloads/";
const FHIR_ALLERGY = `${DOWNLOADS}x-e2/apple_health_export/clinical-records/AllergyIntolerance-alg-aspirin-1.json`;
const KESTREL = `${DOWNLOADS}kestrel-harbor-health-summary.xml`;
const FERNHILL = `${DOWNLOADS}fernhill-family-clinic-summary.xml`;

const allergy = (
  substance: string,
  reaction: string | undefined,
) => `<observation classCode="OBS" moodCode="EVN"><templateId root="2.16.840.1.113883.10.20.22.4.7"/>
<templateId root="2.16.840.1.113883.10.20.22.4.7" extension="2014-06-09"/>
<participant typeCode="CSM"><participantRole classCode="MANU"><playingEntity classCode="MMAT">
<code code="${substance}" displayName="substance" codeSystem="2.16.840.1.113883.6.88" codeSystemName="RxNorm"/>
</playingEntity></participantRole></participant>${
  reaction === undefined
    ? ""
    : `<entryRelationship typeCode="MFST"><observation classCode="OBS" moodCode="EVN"><templateId root="2.16.840.1.113883.10.20.22.4.9"/>
<templateId root="2.16.840.1.113883.10.20.22.4.9" extension="2014-06-09"/><code code="ASSERTION" codeSystem="2.16.840.1.113883.5.4"/>
<value xsi:type="CD" code="${reaction}" displayName="Urticaria" codeSystem="2.16.840.1.113883.6.96" codeSystemName="SNOMED CT"/></observation></entryRelationship>`
}</observation>`;

const ccda = (substance: string, reaction: string) =>
  allergy(substance, reaction);

/** Priya's aspirin allergy as the vocabulary's conformance folder holds it: in FHIR, in two C-CDAs, and as the record. */
const PRIYA: Readonly<Record<string, string>> = {
  [FHIR_ALLERGY]: JSON.stringify({
    resourceType: "AllergyIntolerance",
    code: {
      coding: [
        {
          system: "http://www.nlm.nih.gov/research/umls/rxnorm",
          code: "1191",
          display: "aspirin",
        },
      ],
      text: "Aspirin",
    },
    reaction: [
      {
        manifestation: [
          {
            coding: [{ system: "http://snomed.info/sct", code: "126485001" }],
          },
        ],
      },
    ],
  }),
  [KESTREL]: ccda("1191", "126485001"),
  [FERNHILL]: ccda("1191", "126485001"),
};

async function adapter(
  tables: Readonly<Record<string, string>> = TABLES,
): Promise<AdapterRead> {
  const files = new MemoryFiles(FHIR_TREE);
  for (const [path, text] of Object.entries(tables))
    await files.write(path, encoder.encode(text));
  await files.write("README.md", encoder.encode("not a table"));
  return { repository: FHIR_REPOSITORY, files, commit: COMMIT };
}

async function vocabulary(
  changed: Readonly<Record<string, string | undefined>> = {},
): Promise<Files> {
  const files = new MemoryFiles(
    "https://github.com/the-cascade-protocol/cascade-vocabulary/tree/abc123/",
  );
  await files.write("ontologies/cascade.ttl", encoder.encode(ONTOLOGY));
  for (const [path, text] of Object.entries({ ...PRIYA, ...changed }))
    if (text !== undefined) await files.write(path, encoder.encode(text));
  return files;
}

async function built(
  adapters: readonly AdapterRead[],
  changed: Readonly<Record<string, string | undefined>> = {},
) {
  const files = await vocabulary(changed);
  const { tree } = await buildTree({
    sections: [adaptersSection],
    ctx: {
      adapters: async () => adapters,
      vocabulary: async () => ({ files, builtFrom: [], at: "2026-11-04" }),
      log: () => undefined,
      chrome: PLAIN,
    } as unknown as PagesContext,
    front: (rows) => hubFiles(["Records"], rows, PLAIN),
  });
  const read = (path: string): string => {
    const bytes = tree.get(path);
    assert.ok(bytes, `${path} is written`);
    return new TextDecoder().decode(bytes);
  };
  return Object.assign(read, { has: (path: string) => tree.has(path) });
}

const plain = (markup: string): string =>
  markup
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#34;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/** The cells of each row of the table under the heading with `id`, as text. */
const rowsOf = (markup: string, id: string): string[][] =>
  [
    ...(markup
      .split(` id="${id}"`)[1]
      ?.split("</table>")[0]
      ?.split("<tbody>")[1]
      ?.matchAll(/<tr>(.*?)<\/tr>/gs) ?? []),
  ].map(([, row]) =>
    [...(row ?? "").matchAll(/<td>(.*?)<\/td>/gs)].map(([, cell]) =>
      plain(cell ?? ""),
    ),
  );

/**
 * An adapter is a table for each kind of record. Its explorer is one page that shows those tables as their files
 * write them, a row of the page for each row of a table.
 */
describe("The hub writes each adapter's explorer from its tables · adaptersSection", () => {
  describe("with an adapter that holds tables", () => {
    let page: string;

    before(async () => {
      page = (await built([await adapter()]))(FHIR_PAGE);
    });

    it("names the page by the adapter's repository, without what every adapter's name begins with", () => {
      assert.match(page, /<h1>fhir-r4<\/h1>/);
    });

    it("shows each row of a table: its path, what it is written as, its rule, the rule's settings and what is reported", () => {
      assert.deepEqual(rowsOf(page, "patient"), [
        ["birthDate", "cascade:dateOfBirth", "date", "", ""],
        ["name, alias", "foaf:name", "text", "other: foaf:nick", ""],
        ["photo", "", "", "", "fhir:photoNotCarried"],
        [
          "gender",
          "cascade:administrativeGender",
          "gender",
          "",
          "code: fhir:genderNotMapped",
        ],
      ]);
    });

    it("says each place a record of the kind stands in a source", () => {
      assert.match(
        plain(page),
        /from type: Patient, when: from-server or type: Patient, when: named/,
      );
    });

    it("puts the table every kind of record has first, and says what each kind of record becomes", () => {
      assert.ok(page.indexOf(' id="all"') < page.indexOf(' id="patient"'));
      assert.match(plain(page), /Patient becomes cascade:PatientProfile/);
    });

    it("links each table's file at the commit the page was built from", () => {
      assert.ok(page.includes(`href="${FHIR_TREE}tables/patient.yaml"`));
    });
  });

  describe("with an adapter that could not be read", () => {
    it("lists it as not available and goes on", async () => {
      const read = await built([
        { repository: CCDA_REPOSITORY, unavailable: "the fetch failed" },
      ]);
      assert.match(plain(read(INDEX)), /the fetch failed/);
      assert.equal(read.has("adapters/ccda/index.html"), false);
    });
  });

  describe("with an adapter the site cannot write a page for", () => {
    it("lists an adapter that holds no tables as not available, and writes no folder for it", async () => {
      const read = await built([await adapter({})]);
      const said = plain(read(INDEX));
      assert.match(said, /Not available/);
      assert.match(said, /it holds no tables\//);
      assert.equal(read.has(FHIR_PAGE), false);
    });

    it("fails the build for an adapter one of whose tables names no kind of record", async () => {
      await assert.rejects(
        built([await adapter({ "tables/patient.yaml": "rows: []" })]),
        /tables\/patient\.yaml names no kind of record/,
      );
    });

    it("fails the build for a second adapter of the same repository", async () => {
      await assert.rejects(
        built([await adapter(), await adapter()]),
        /another adapter is already fhir-r4/,
      );
    });
  });
});

/**
 * A builder with one more source format to bring in asks whether that means one more engine. The adapters page answers
 * on one screen, before any adapter's detail: the problem, one allergy followed through three source forms to one
 * record, four reasons, and a card for each adapter.
 */
describe("The adapters page says what an adapter is on one screen · adaptersIndex()", () => {
  let markup: string;

  before(async () => {
    const read = await built([
      await adapter(),
      { repository: CCDA_REPOSITORY, unavailable: "the fetch failed" },
    ]);
    markup = read(INDEX);
  });

  /** The text of the part of the page that starts at the element with `id`, up to the next `h2`. */
  const part = (id: string): string =>
    plain(markup.split(` id="${id}"`)[1]?.split("<h2")[0] ?? "");

  describe("with one fact in three forms", () => {
    it("holds the aspirin allergy from a FHIR resource and two C-CDAs, joined to the one record it becomes", () => {
      const said = part("one-fact-three-forms");
      assert.equal(said.match(/FHIR R4 JSON/g)?.length, 1);
      assert.equal(said.match(/C-CDA/g)?.length, 2);
      assert.equal(markup.match(/class="form"/g)?.length, 3);
      assert.equal(markup.match(/class="record"/g)?.length, 1);
      assert.ok(said.includes("1191"));
      assert.ok(said.includes("126485001"));
      assert.ok(said.includes("cascade:allergenCode"));
      assert.ok(said.includes("Aspirin"));
    });

    it("reads each value from the vocabulary's files, never from the page's own text", async () => {
      const read = await built([await adapter()], {
        [FHIR_ALLERGY]: PRIYA[FHIR_ALLERGY]?.replaceAll("1191", "7777"),
        [KESTREL]: PRIYA[KESTREL]?.replaceAll("1191", "7777"),
        [FERNHILL]: PRIYA[FERNHILL]?.replaceAll("1191", "7777"),
      });
      const said = plain(read(INDEX));
      assert.ok(said.includes("7777"));
      assert.ok(!said.includes("1191"));
    });

    it("fails the build when one of its files is missing", async () => {
      await assert.rejects(
        built([await adapter()], { [FERNHILL]: undefined }),
        /not in the vocabulary/,
      );
    });

    it("fails the build when a file has no code to read", async () => {
      await assert.rejects(
        built([await adapter()], { [KESTREL]: "<x/>" }),
        /no entry for RxNorm code 1191/,
      );
    });

    it("reads a C-CDA's values from the entry whose substance is the FHIR resource's, however many allergies come first", async () => {
      const read = await built([await adapter()], {
        [KESTREL]:
          allergy("7980", "271807003") +
          allergy("1191", "126485001") +
          allergy("2670", "271807003"),
      });
      const said = plain(read(INDEX));
      assert.ok(said.includes("126485001"));
      assert.ok(!said.includes("7980"));
      assert.ok(!said.includes("271807003"));
    });

    it("fails the build when that entry has no reaction, though another allergy's has one", async () => {
      await assert.rejects(
        built([await adapter()], {
          [KESTREL]: allergy("1191", undefined) + allergy("7980", "271807003"),
        }),
        /no reaction code in the entry for RxNorm code 1191/,
      );
    });

    it("builds from the vocabulary's real conformance files", async () => {
      const root = findRoot(dirname(fileURLToPath(import.meta.url)));
      const { files } = await localVocabulary(root);
      const { sources, record } = await readOneFact(files);
      for (const shown of [...sources, record])
        for (const [, value] of shown.rows) assert.ok(value.length > 0);
    });
  });
});
