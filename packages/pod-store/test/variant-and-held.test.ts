import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { EntryRows } from "../src/entry-rows.js";
import { Facts } from "../src/facts.js";
import { includesAsked } from "../src/includes.js";
import { named, newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";

// A pod of one variant record (MLH1, an HGVS expression and a ClinVar VariationID), one report of it by a lab, and a
// judgment that the report was entered in error, which an act then took back. What each call gives is what the
// records say, by the store's rules: an entry is named from its least record; a variant entry gives a row for each
// code its members state; a report gives the entry of the variant its subjectVariant is in, its classification, its
// dates and who it is attributed to; a judgment is taken back when an act invalidates it.

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

const POD = `
:subject a cascade:Subject .
:lab a prov:Organization ; rdfs:label "Northwind Genetics" .
:document a prov:Entity ; rdfs:label "Genetic report 2024" ; prov:wasAttributedTo :lab .
:import a prov:Activity , cascade:DocumentImport ; rdfs:label "C-CDA download" .
:v a cascade:GeneticVariantFinding .
:vV prov:specializationOf :v ; cascade:patient :subject ; cascade:geneSymbol "MLH1" ;
  cascade:hgvsCodingDnaExpression "NM_000249.4:c.2042C>T" ; cascade:clinvarVariationId "17096" .
:vRevision a cascade:Revision ; cascade:revisionOf :v ; cascade:version :vV ;
  prov:wasDerivedFrom :document ; prov:wasGeneratedBy :import .
:r a cascade:VariantInterpretation .
:rV prov:specializationOf :r ; cascade:patient :subject ; cascade:subjectVariant :v ;
  cascade:acmgClassification cascade:AcmgPathogenic ; cascade:variantInterpretationDate "2024-05-02"^^xsd:date ;
  dct:issued "2024-05-09T10:00:00Z"^^xsd:dateTime ;
  prov:wasAttributedTo :lab .
:rRevision a cascade:Revision ; cascade:revisionOf :r ; cascade:version :rV .
:r2 a cascade:VariantInterpretation .
:r2V prov:specializationOf :r2 ; cascade:patient :subject ; cascade:subjectVariant :v ;
  cascade:acmgClassification cascade:AcmgPathogenic ; cascade:variantInterpretationDate "2023-03-21"^^xsd:date .
:r2Revision a cascade:Revision ; cascade:revisionOf :r2 ; cascade:version :r2V .
:person a prov:Person .
:judged a cascade:Judgment ; cascade:verdict cascade:Erroneous ; prov:wasAttributedTo :person ; prov:hadMember :r .
:takeBack a prov:Activity ; prov:invalidated :judged .
`;

describe("what the store says of variants, and of what a proposal names", () => {
  let facts: Facts;
  let store: ReturnType<typeof newPodStore>;
  before(async () => {
    store = newPodStore();
    await loadTurtle(
      store,
      "records.ttl",
      `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n${POD}`,
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    facts = new Facts(store.db);
  });

  it("gives a variant entry a row for its HGVS expression and one for its VariationID", () => {
    assert.deepEqual(
      new Set(facts.variants().map((row) => JSON.stringify(row))),
      new Set(
        [
          {
            variant: named("urn:x:v"),
            gene: "MLH1",
            hgvs: "NM_000249.4:c.2042C>T",
          },
          { variant: named("urn:x:v"), gene: "MLH1", variation: "17096" },
        ].map((row) => JSON.stringify(row)),
      ),
    );
  });

  it("gives a report's issued time and effective day as two facts, and dates its entry by the issued time alone", () => {
    assert.deepEqual(facts.variantReports(), [
      {
        report: named("urn:x:r"),
        variant: named("urn:x:v"),
        classification: `${CASCADE}AcmgPathogenic`,
        issued: "2024-05-09T10:00:00Z",
        effective: "2024-05-02",
        lab: "urn:x:lab",
      },
      {
        report: named("urn:x:r2"),
        variant: named("urn:x:v"),
        classification: `${CASCADE}AcmgPathogenic`,
        effective: "2023-03-21",
      },
    ]);
    const dates = new Map(
      store.db
        .prepare(
          `SELECT iri, date FROM entry WHERE kind = 'cascade:VariantInterpretation'`,
        )
        .all()
        .map((row) => [String(row["iri"]), String(row["date"])]),
    );
    assert.deepEqual(
      [dates.get(named("urn:x:r")), dates.get(named("urn:x:r2"))],
      ["2024-05-09T10:00:00Z", "null"],
    );
  });

  it("gives a report's date field both the issued time and the effective day", () => {
    const { fields } = includesAsked([{ name: "lead", fields: ["date"] }]);
    const properties = fields.get("lead") ?? [];
    assert.ok(properties.includes("dct:issued"));
    assert.ok(properties.includes("cascade:variantInterpretationDate"));
  });

  it("holds a record and a revision, and not a name it has no record of", () => {
    assert.equal(facts.holds("urn:x:v"), true);
    assert.equal(facts.holds("urn:x:vRevision"), true);
    assert.equal(facts.holds("urn:x:made-up"), false);
  });

  it("gives a judgment's verdict and members, and that an act took it back", () => {
    assert.deepEqual(facts.judgment("urn:x:judged"), {
      verdict: `${CASCADE}Erroneous`,
      members: ["urn:x:r"],
      retracted: true,
    });
    assert.equal(facts.judgment("urn:x:r"), undefined);
  });

  it("names a record by its kind and name, and where its revision came from", () => {
    assert.deepEqual(facts.recordFrom("urn:x:v"), {
      label: "Variant · MLH1",
      from: ["C-CDA download", "Genetic report 2024", "Northwind Genetics"],
      writers: [
        { id: "urn:x:lab", name: "Northwind Genetics", kind: "organization" },
      ],
      documents: [{ id: "urn:x:document", label: "Genetic report 2024" }],
      activities: ["C-CDA download"],
      sessions: [
        { id: "urn:x:import", kind: "import", label: "C-CDA download" },
      ],
    });
  });
});
