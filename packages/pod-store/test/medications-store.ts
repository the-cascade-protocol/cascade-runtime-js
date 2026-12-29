import type { PodStore } from "../src/index.js";
import { EntryRows, newPodStore } from "../src/node.js";
import { ShortReferences } from "../src/short-references.js";
import { loadTurtle, workOutAll } from "./derived.js";

/**
 * A store holding `count` medications, everything worked out, each with what a medicines screen reads: a name, a status, a
 * start day, a dose, a code the pod's table names and a dosage node. Every third one is in two records of one entry, a
 * counting Same joining them; the records came from a FHIR pull, a C-CDA download or a family member's entry session in
 * turn. Medication `n` is the record `urn:x:m<n>`, its second record `urn:x:m<n>b`. `sharing` gives them all one RxNorm
 * code, which makes a pair of each two entries (the review's `possibly-same-medication`).
 */
export async function medicationsStore(
  count: number,
  { sharing = false }: { readonly sharing?: boolean } = {},
): Promise<PodStore> {
  const store = newPodStore();
  const record = (name: string, n: number): string => {
    const [document, activity] = [
      [":pulled", ":pull"],
      [":summary", ":download"],
      [undefined, ":byMom"],
    ][n % 3] as [string | undefined, string];
    return `:${name} a cascade:PrescribedOrReportedMedication .
      :${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "Drug ${n}" ;
        cascade:workflowStatus "${n % 5 === 0 ? "completed" : "active"}" ;
        cascade:medicationUseStartDate "2024-${String((n % 12) + 1).padStart(2, "0")}-01"^^xsd:date ;
        cascade:dosagePatientInstructionText "${(n % 4) + 1} tablets a day" ;
        cascade:rxNormCode <https://ns.cascadeprotocol.org/codes/rxnorm/${sharing ? 1 : 1000 + n}> ;
        cascade:dosage [ cascade:doseValue "${(n % 4) + 1}" ; cascade:unitText "tablet" ] .
      :${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
        cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ;
        ${document === undefined ? "" : `prov:wasDerivedFrom ${document} ;`}
        prov:wasGeneratedBy ${activity} .`;
  };
  const records: string[] = [];
  for (let n = 0; n < count; n++) {
    records.push(record(`m${n}`, n));
    if (n % 3 === 0) {
      records.push(record(`m${n}b`, n + 1));
      records.push(`:same${n} a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :m${n} , :m${n}b ;
        prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`);
    }
  }
  await loadTurtle(
    store,
    "medications.ttl",
    `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
     :subject a cascade:Subject .
     :person a prov:Person .
     :hospital a prov:Organization ; rdfs:label "Riverside Pediatrics" .
     :mom a prov:Person ; rdfs:label "Maria" .
     :pull a cascade:DocumentImport , prov:Activity ; rdfs:label "FHIR pull" .
     :pulled a prov:Entity ; prov:wasAttributedTo [ rdfs:label "Riverside Pediatrics" ] ;
       pav:retrievedOn "2026-12-13T00:00:00Z"^^xsd:dateTime .
     :download a cascade:DocumentImport , prov:Activity ; rdfs:label "C-CDA download" .
     :summary a prov:Entity ; rdfs:label "Discharge summary" ; prov:wasAttributedTo :hospital ;
       pav:retrievedFrom <https://portal.example/summary.xml> ; pav:retrievedOn "2025-03-02T10:00:00Z"^^xsd:dateTime .
     :byMom a cascade:HandEntrySession , prov:Activity ; rdfs:label "entered by hand" ;
       prov:qualifiedAssociation [ prov:agent :mom ; prov:hadRole cascade:AuthorRole ] .
     <https://ns.cascadeprotocol.org/codes/rxnorm/1> rdfs:label "Lisinopril" .
     <https://ns.cascadeprotocol.org/codes/rxnorm/1000> rdfs:label "Lisinopril" .
     ${records.join("\n")}`,
  );
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  new ShortReferences(store.db).workOut(0);
  return store;
}
