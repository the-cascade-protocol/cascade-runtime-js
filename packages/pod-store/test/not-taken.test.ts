import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Disagreements } from "../src/disagreements.js";
import { EntryRows } from "../src/node.js";
import { takeTables } from "../src/tables.js";
import {
  entryOf,
  fixtureStore,
  loadTurtle,
  PREFIXES,
  workOutAll,
} from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";

// What a person answered of a medicine beside a list that says it is not taken, or one that says it was stopped, is kept in the store, and follows what the product
// ingredients table says of the code the two share (the vocabulary's runtime/currency.feature, C6h).

const FIXTURE = "two-strengths-of-one-ingredient";
const TABLE = "urn:x:ingredients-1";

for (const word of ["one-not-taken", "one-stopped"])
  test(`${word}: an answer given of two strengths as one medicine leaves the one in use listed once a table says they share an ingredient alone, and holds again under a version that does not`, async () => {
    const store = await fixtureStore(FIXTURE);
    if (word === "one-stopped")
      await loadTurtle(
        store,
        "stopped.ttl",
        `:aListDocument2 a prov:Entity .
       :aListVersion2 prov:specializationOf :aList ; cascade:patient :subject ; cascade:drugName "Ibuprofen 100 MG Chewable Tablet" ;
         cascade:rxNormCode <https://ns.cascadeprotocol.org/codes/rxnorm/5640> , <https://ns.cascadeprotocol.org/codes/rxnorm/310963> ;
         cascade:prescribedOrReported "reportedUse" ; cascade:workflowStatus "stopped" .
       :aListRevision2 a cascade:Revision ; cascade:revisionOf :aList ; cascade:version :aListVersion2 ; prov:wasDerivedFrom :aListDocument2 ;
         prov:generatedAtTime "2026-12-31T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-11-03T00:00:00Z"^^xsd:dateTime ;
         cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated .`,
      );
    await loadTurtle(
      store,
      "answer.ttl",
      `:person a prov:Person .
     :answer a cascade:Judgment ; cascade:verdict cascade:StoppedTaking ; prov:hadMember :aTaken , :aList ;
       prov:wasDerivedFrom :aTakenDocument , :aListDocument${word === "one-stopped" ? "2" : ""} ; prov:wasAttributedTo :person ;
       prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:PatientRole ] ] ;
       prov:generatedAtTime "2027-01-01T00:00:00Z"^^xsd:dateTime .`,
    );
    workOutAll(store);
    new EntryRows(store.db).workOutAll();
    const entry = entryOf(store, "urn:x:aTaken")!;
    const shown = () => [
      store.db
        .prepare("SELECT listed_as_taken AS listed FROM entry WHERE iri = ?")
        .get(entry)?.["listed"],
      [...(new Disagreements(store.db).wordsOf([entry]).get(entry) ?? [])],
    ];
    const beside = [0, [word]];
    assert.deepEqual(shown(), beside, "no table");

    const trig = await readText(
      vocabulary.files,
      `tests/fixtures/${FIXTURE}/rows.trig`,
    );
    const rows = await parsed(
      trig.replace(/^\S+ \{$/m, "").replace(/^\}$/m, ""),
      "rows.ttl",
    );
    const index = (version: string) =>
      parsed(
        `${PREFIXES}<${version}> prov:specializationOf :ingredients .`,
        "references.ttl",
      );
    await takeTables(store, {
      index: await index(TABLE),
      rows: () => Promise.resolve(rows),
    });
    assert.deepEqual(shown(), [1, []], "a table");

    await loadTurtle(
      store,
      "references/versions.ttl",
      `:ingredients-2 prov:specializationOf :ingredients ; prov:wasRevisionOf :ingredients-1 .`,
    );
    await takeTables(store, {
      index: await index("urn:x:ingredients-2"),
      rows: () => Promise.resolve([]),
    });
    assert.deepEqual(shown(), beside, "a version with no row of it");
  });
