import assert from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { before, describe, it } from "node:test";
import {
  type Files,
  MemoryFiles,
  OxigraphStore,
  RDF,
} from "@cascade-runtime/runtime";
import { findRoot, localVocabulary } from "@cascade-runtime/runtime/node";
import { hubFiles } from "../src/front-page.js";
import { PLAIN } from "../src/html.js";
import type { PagesContext } from "../src/hub/context.js";
import { termsSection } from "../src/hub/terms.js";
import { ruleHref, termHref, termId, termPage } from "../src/links.js";
import { buildTree } from "../src/sections.js";
import { specPages } from "../src/spec.js";
import {
  TERMS_JSON,
  TERMS_PAGE,
  termPages,
  termReference,
  termShapes,
  termsJson,
} from "../src/term-reference.js";
import { readPage } from "./page.js";

const TREE =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/tree/abc123/";
const BLOB =
  "https://github.com/the-cascade-protocol/cascade-vocabulary/blob/abc123/";
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const VACCINE_CODE = `${CASCADE}vaccineCode`;
const VACCINATION = `${CASCADE}Vaccination`;
const FOAF_NAME = "http://xmlns.com/foaf/0.1/name";
const CVX_SHAPE = `${CASCADE}CvxCodeShape`;
const SPEC = "../../spec/";

const ONTOLOGY = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

<https://ns.cascadeprotocol.org/cascade#> a owl:Ontology .

cascade:Immunize a owl:Class ;
    rdfs:label "Immunize"@en ;
    rdfs:comment "Giving a vaccine. It happens once."@en ;
    rdfs:subClassOf prov:Activity .

cascade:Standalone a owl:Class ;
    rdfs:label "Standalone"@en ;
    rdfs:comment "Something else entirely. More words follow."@en .

prov:Entity a owl:Class ;
    rdfs:label "Entity" ;
    rdfs:isDefinedBy <http://www.w3.org/ns/prov-o#> ;
    dct:source <https://www.w3.org/ns/prov-o-20130430> .

cascade:Vaccination a owl:Class ;
    rdfs:label "Vaccination"@en ;
    rdfs:comment "A vaccine given to the person."@en ;
    rdfs:seeAlso <https://hl7.org/fhir/R4/immunization.html> , <https://ns.cascadeprotocol.org/bridge/v1-draft#Run> ;
    dct:source <https://example.org/health.ttl> ;
    dct:license <https://creativecommons.org/licenses/by/4.0/> .

cascade:vaccineCode a owl:ObjectProperty ;
    rdfs:label "Vaccine Code"@en ;
    rdfs:domain cascade:Vaccination .

cascade:vaccineCodeSystem a owl:DatatypeProperty ;
    rdfs:label "Vaccine Code System"@en ;
    rdfs:domain cascade:Vaccination ;
    rdfs:range xsd:string .

cascade:Given a skos:Concept ;
    skos:prefLabel "Given"@en ;
    skos:inScheme cascade:Outcomes .

cascade:Outcomes a skos:ConceptScheme ;
    skos:prefLabel "Outcomes"@en .

cascade:Refused a skos:Concept ;
    skos:prefLabel "Refused"@en ;
    skos:inScheme cascade:Outcomes .

cascade:Alone a skos:Concept ;
    skos:prefLabel "Alone"@en .

foaf:name a owl:DatatypeProperty ;
    rdfs:isDefinedBy <http://xmlns.com/foaf/0.1/> ;
    dct:source <http://xmlns.com/foaf/spec/20140114.rdf> .
`;

const SHAPES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

cascade:VaccinationShape a sh:NodeShape ;
    sh:targetClass cascade:Vaccination ;
    sh:targetSubjectsOf cascade:vaccineCode ;
    sh:property [
        sh:path cascade:vaccineCode ;
        sh:node cascade:CvxCodeShape ;
        sh:maxCount 1 ;
        sh:message "A vaccine code is one IRI."@en
    ] ;
    sh:property [
        sh:path cascade:vaccineCodeSystem ;
        sh:datatype xsd:string ;
        sh:minCount 1 ;
        sh:maxCount 3
    ] .

cascade:CvxCodeShape a sh:NodeShape ;
    sh:nodeKind sh:IRI .
`;

const LAYOUT = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix solid: <http://www.w3.org/ns/solid/terms#> .

[] a cascade:Placement ; solid:forClass cascade:Vaccination ; solid:instanceContainer <records/immunizations/> ; cascade:holdsRecords true .
[] a cascade:Placement ; solid:forClass cascade:Immunize ; solid:instanceContainer <records/acts/> .
`;

const PREFIXED = `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
SELECT ?code WHERE { ?v cascade:vaccineCode ?code }
`;
const WHOLE = `SELECT ?code WHERE { ?v <https://ns.cascadeprotocol.org/cascade#vaccineCode> ?code }
`;
const NEITHER = `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
# cascade:vaccineCode is not read here
SELECT ?system WHERE { ?v cascade:vaccineCodeSystem ?system }
`;

const FEATURE = `Feature: Vaccines
  Rule: V1. A vaccine is coded
    Example: a code
      Then the pod holds
        """
        <#v> cascade:vaccineCode <http://hl7.org/fhir/sid/cvx#207> .
        """

  Rule: V2. A vaccination is dated
    Example: a date
      Then the pod holds <https://ns.cascadeprotocol.org/cascade#Vaccination>
`;

const PROPERTIES = new Set([
  VACCINE_CODE,
  `${CASCADE}vaccineCodeSystem`,
  FOAF_NAME,
]);

const text = (value: string) => new TextEncoder().encode(value);

async function fixture(): Promise<Files> {
  const files = new MemoryFiles(TREE);
  await files.write("ontologies/cascade.ttl", text(ONTOLOGY));
  await files.write("ontologies/cascade.shapes.ttl", text(SHAPES));
  await files.write("queries/views/vaccines.rq", text(PREFIXED));
  await files.write("queries/questions/latest-vaccine.rq", text(WHOLE));
  await files.write("queries/views/vaccine-systems.rq", text(NEITHER));
  await files.write("runtime/vaccines.feature", text(FEATURE));
  await files.write("runtime/pod-layout.ttl", text(LAYOUT));
  return files;
}

/** The markup of the part of a page from the heading with the id to the next heading of its level. */
function partOf(page: string, id: string): string {
  const from = page.split(`id="${id}"`)[1];
  assert.ok(from !== undefined, `no heading has the id ${id}`);
  return from.split(/<h2[ >]/)[0] ?? "";
}

/** The text of that part. */
const part = (page: string, id: string): string =>
  readPage(partOf(page, id)).said;

/** The markup of the page of the term with the IRI. */
function entry(pages: ReadonlyMap<string, string>, iri: string): string {
  const found = pages.get(termPage(iri, PROPERTIES.has(iri)));
  assert.ok(found !== undefined, `no page for ${iri}`);
  return found;
}

/**
 * The term reference is an index and a page for every vocabulary term: what it is, the shapes that check it, and each
 * query and rule that names it. Every other page's link to a vocabulary term lands on its page.
 */
describe("The term reference · termReference(), termsSection", () => {
  let page: string;
  let shapes: string;
  let pages: ReadonlyMap<string, string>;
  /** The pages of a vocabulary with one more shape, and eleven more queries that name `cascade:vaccineCodeSystem`. */
  let many: ReadonlyMap<string, string>;
  let manyFiles: Files;

  before(async () => {
    page = await termReference(await fixture(), PLAIN);
    shapes = await termShapes(await fixture(), PLAIN);
    pages = await termPages(await fixture(), PLAIN);
    const system = `${CASCADE}vaccineCodeSystem`;
    const files = await fixture();
    await files.write(
      "ontologies/cascade.shapes.ttl",
      text(
        `${SHAPES}\ncascade:SystemShape a sh:NodeShape ;\n    sh:targetSubjectsOf cascade:vaccineCodeSystem ;\n    sh:nodeKind sh:BlankNodeOrIRI .\n`,
      ),
    );
    for (let n = 0; n < 11; n++)
      await files.write(
        `queries/views/many-${n}.rq`,
        text(`SELECT ?s WHERE { ?v <${system}> ?s } # ${n}`),
      );
    manyFiles = files;
    many = await termPages(files, PLAIN);
  });

  describe("`termPages()`", () => {
    it("gives each vocabulary term a page at the address `termHref()` links, one copied from elsewhere too", () => {
      const { ids } = readPage(page);
      for (const iri of [
        VACCINATION,
        VACCINE_CODE,
        `${CASCADE}vaccineCodeSystem`,
        `${CASCADE}Given`,
        FOAF_NAME,
      ]) {
        assert.ok(
          pages.has(termHref(iri, "", PROPERTIES.has(iri))),
          `no page for ${iri}`,
        );
        assert.ok(ids.has(termId(iri)), `the index has no row for ${iri}`);
      }
      assert.ok(pages.has("cascade/Vaccination.html"));
      assert.ok(pages.has("foaf/properties/name.html"));
      assert.ok(pages.has("cascade/properties/vaccineCode.html"));
    });

    it("gives each page the id of its term on its heading, so a search row lands on it", () => {
      assert.match(
        entry(pages, VACCINE_CODE),
        /<h1 id="cascade:vaccineCode"><code>cascade:vaccineCode<\/code> Vaccine Code<\/h1>/,
      );
    });

    it("shows a vocabulary term's name, its type and its domain as a link, and no row for a range it lacks", () => {
      const shown = readPage(entry(pages, VACCINE_CODE));
      assert.match(shown.said, /Vaccine Code/);
      assert.match(shown.said, /owl:ObjectProperty/);
      assert.ok(
        shown.hrefs.includes(termHref(VACCINATION, "../../")),
        "its domain",
      );
      assert.doesNotMatch(shown.said, /Range|Subproperty of|License/);
      assert.match(
        readPage(entry(pages, `${CASCADE}vaccineCodeSystem`)).said,
        /Range/,
      );
    });

    it("shows a vocabulary term's comment, its see-also link, its source and its licence", () => {
      const vaccination = readPage(entry(pages, VACCINATION));
      assert.match(vaccination.said, /A vaccine given to the person\./);
      assert.ok(
        vaccination.hrefs.includes("https://hl7.org/fhir/R4/immunization.html"),
      );
      assert.ok(vaccination.hrefs.includes("https://example.org/health.ttl"));
      assert.ok(
        vaccination.hrefs.includes(
          "https://creativecommons.org/licenses/by/4.0/",
        ),
      );
      const name = readPage(entry(pages, FOAF_NAME));
      assert.ok(name.hrefs.includes("http://xmlns.com/foaf/spec/20140114.rdf"));
    });

    it("links each query that names the vocabulary term, by prefix or by whole IRI", () => {
      const { hrefs } = readPage(entry(pages, VACCINE_CODE));
      assert.ok(hrefs.includes(`${BLOB}queries/views/vaccines.rq`));
      assert.ok(hrefs.includes(`${BLOB}queries/questions/latest-vaccine.rq`));
      assert.ok(!hrefs.includes(`${BLOB}queries/views/vaccine-systems.rq`));
    });

    it("links each rule whose text names the vocabulary term, by prefix or by whole IRI", () => {
      const v1 = ruleHref("runtime/vaccines.feature", "V1", `../${SPEC}`);
      const v2 = ruleHref("runtime/vaccines.feature", "V2", SPEC);
      const vaccineCode = readPage(entry(pages, VACCINE_CODE));
      assert.ok(vaccineCode.hrefs.includes(v1));
      assert.ok(!vaccineCode.hrefs.includes(v2));
      assert.ok(readPage(entry(pages, VACCINATION)).hrefs.includes(v2));
    });

    it("shows an IRI on `ns.cascadeprotocol.org` as text, never as a link", () => {
      for (const html of [page, ...pages.values()])
        assert.deepEqual(
          readPage(html).hrefs.filter((href) =>
            /^https?:\/\/ns\.cascadeprotocol\.org/i.test(href),
          ),
          [],
        );
      assert.ok(
        readPage(entry(pages, VACCINE_CODE)).said.includes(VACCINE_CODE),
        "the IRI as text",
      );
      assert.ok(
        readPage(entry(pages, VACCINATION)).said.includes(
          "https://ns.cascadeprotocol.org/bridge/v1-draft#Run",
        ),
      );
    });
  });

  describe("with its index of classes", () => {
    it("lists the other classes of the vocabulary's own under other classes, and none copied from elsewhere", () => {
      const other = part(page, "other-classes");
      assert.match(other, /Standalone/);
      assert.doesNotMatch(other, /Vaccination|Immunize|Entity/);
    });

    it("gives every term a row with the id its anchor had, so an old link to `terms/#cascade:Name` lands on the row", () => {
      const { ids } = readPage(page);
      for (const path of pages.keys()) {
        const found = /<h1 id="([^"]+)"/.exec(pages.get(path) ?? "")?.[1] ?? "";
        assert.ok(ids.has(found), `${path}: the index has no row ${found}`);
      }
      assert.match(page, /<li id="cascade:Vaccination">/);
      assert.match(
        page,
        /<a id="cascade:vaccineCode" href="cascade\/properties\/vaccineCode\.html">/,
      );
    });
  });

  describe("with the old anchors of the shapes", () => {
    it("keeps each shape's old id on the row of the term it is at home on, and `#classes` on the index of classes", async () => {
      const { ids } = readPage(page);
      assert.ok(ids.has(termId(`${CASCADE}VaccinationShape`)));
      assert.ok(ids.has("classes"));
      assert.ok(
        readPage(await termReference(manyFiles, PLAIN)).ids.has(
          termId(`${CASCADE}SystemShape`),
        ),
      );
    });
  });

  describe("with the shapes other shapes use, on a page of their own", () => {
    it("lists on the page every shape the index used to, each by the id its anchor had, and `#shapes` on its heading", () => {
      const { ids } = readPage(shapes);
      assert.ok(ids.has("shapes"));
      assert.ok(ids.has(termId(CVX_SHAPE)));
      assert.match(shapes, /<div class="shape">/);
      assert.ok(!ids.has(termId(`${CASCADE}VaccinationShape`)));
    });
  });

  describe("with two terms whose names differ only by the case of the first letter", () => {
    it("writes a class's page and a property's page at two paths that differ by more than case", async () => {
      const files = await fixture();
      await files.write(
        "ontologies/cascade.ttl",
        text(
          `${ONTOLOGY}\ncascade:Subject a owl:Class .\ncascade:subject a owl:ObjectProperty .\n`,
        ),
      );
      const written = [...(await termPages(files, PLAIN)).keys()];
      assert.ok(written.includes("cascade/Subject.html"));
      assert.ok(written.includes("cascade/properties/subject.html"));
      assert.equal(
        new Set(written.map((path) => path.toLowerCase())).size,
        written.length,
      );
    });
  });

  describe("with a shape that checks the subjects of a property, and no class", () => {
    const system = `${CASCADE}vaccineCodeSystem`;
    const alone = `${CASCADE}SystemShape`;

    it("shows the shape whole in that property's entry", () => {
      const shown = entry(many, system);
      assert.ok(shown.includes(`id="${termId(alone)}"`), "the shape's anchor");
      assert.match(
        readPage(shown).said,
        /SystemShape checks the subject of any/,
      );
    });
  });

  describe("`termsSection`", () => {
    let tree: ReadonlyMap<string, Uint8Array>;

    before(async () => {
      const files = await fixture();
      const ctx = {
        root: "",
        log: () => undefined,
        vocabulary: async () => ({ files, builtFrom: [], at: "" }),
        chrome: PLAIN,
      } as unknown as PagesContext;
      ({ tree } = await buildTree({
        sections: [termsSection],
        ctx,
        front: (rows) => hubFiles([], rows, PLAIN),
      }));
    });

    it("writes the term reference at `terms/index.html`", () => {
      assert.ok(tree.has(TERMS_PAGE));
    });

    it("writes `terms/terms.json` with every term's fields, and the vocabulary's two files beside it", () => {
      const { terms } = JSON.parse(
        new TextDecoder().decode(tree.get(TERMS_JSON)),
      ) as { terms: Record<string, unknown>[] };
      const code = terms.find(({ id }) => id === "cascade:vaccineCode");
      assert.equal(code?.["page"], "cascade/properties/vaccineCode.html");
      assert.equal(code?.["label"], "Vaccine Code");
      assert.deepEqual(code?.["domain"], [VACCINATION]);
      assert.equal(terms.length, 11);
      assert.equal(
        new TextDecoder().decode(tree.get("terms/cascade.ttl")),
        ONTOLOGY,
      );
      assert.equal(
        new TextDecoder().decode(tree.get("terms/cascade.shapes.ttl")),
        SHAPES,
      );
      assert.ok(
        readPage(new TextDecoder().decode(tree.get(TERMS_PAGE))).hrefs.includes(
          "terms.json",
        ),
        "linked as for tools",
      );
    });
  });

  describe("given the vocabulary itself", () => {
    let files: Files;
    let real: string;
    let realPages: ReadonlyMap<string, string>;
    let ids: ReadonlySet<string>;

    before(async () => {
      ({ files } = await localVocabulary(
        findRoot(dirname(fileURLToPath(import.meta.url))),
      ));
      real = await termReference(files, PLAIN);
      realPages = await termPages(files, PLAIN);
      ({ ids } = readPage(real));
    });

    it("gives every term a page of its own", () => {
      assert.ok(realPages.size > 300, `${realPages.size} pages`);
    });

    it("lists in `terms.json` each term that has a page, and names its page", async () => {
      const { terms } = JSON.parse(await termsJson(files)) as {
        terms: { page: string }[];
      };
      assert.deepEqual(
        terms.map(({ page }) => page).sort(),
        [...realPages.keys()].sort(),
      );
    });

    it("gives every vocabulary term of `cascade#` an entry", async () => {
      const ontology = await new OxigraphStore().parse(
        (await files.read("ontologies/cascade.ttl")) ?? new Uint8Array(),
        `${files.iri}ontologies/cascade.ttl`,
      );
      const declared = new Set(
        ontology
          .filter(
            ([subject, predicate]) =>
              subject.termType === "NamedNode" &&
              subject.value.startsWith(CASCADE) &&
              subject.value !== CASCADE &&
              predicate.value === `${RDF}type`,
          )
          .map(([subject]) => subject.value),
      );
      assert.ok(declared.size > 300);
      assert.deepEqual(
        [...declared].filter((iri) => !ids.has(termId(iri))),
        [],
      );
    });

    it("lists under what a pod holds every class the pod layout says holds records", async () => {
      const layout = await new OxigraphStore().parse(
        (await files.read("runtime/pod-layout.ttl")) ?? new Uint8Array(),
        `${files.iri}runtime/pod-layout.ttl`,
      );
      const holders = new Set(
        layout
          .filter(
            ([, p, o]) =>
              p.value === `${CASCADE}holdsRecords` && o.value === "true",
          )
          .map(([s]) => s.value),
      );
      const classes = layout
        .filter(
          ([s, p]) =>
            holders.has(s.value) &&
            p.value === "http://www.w3.org/ns/solid/terms#forClass",
        )
        .map(([, , o]) => o.value);
      assert.ok(classes.length > 5);
      const held = readPage(partOf(real, "what-a-pod-holds")).hrefs;
      assert.deepEqual(
        classes.filter((iri) => !held.includes(termHref(iri, ""))),
        [],
      );
    });

    it("lands every rule link on a rule of the specification's pages", async () => {
      const spec = await specPages({
        vocabulary: files,
        report: { results: new Map(), ranWith: [], repeated: [] },
        builtFrom: [],
        at: "2026-11-04T00:00:00Z",
        chrome: PLAIN,
      });
      const rules = [...realPages.values()]
        .flatMap((html) => readPage(html).hrefs)
        .filter((href) => href.startsWith(SPEC));
      assert.ok(rules.length > 0);
      for (const href of new Set(rules)) {
        const [file, anchor] = href.slice(SPEC.length).split("#");
        const target = spec.files.get(file ?? "");
        assert.ok(target !== undefined, `${href}: no spec page ${file}`);
        assert.ok(
          readPage(new TextDecoder().decode(target)).ids.has(anchor ?? ""),
          `${href}: no rule with that anchor`,
        );
      }
    });
  });
});
