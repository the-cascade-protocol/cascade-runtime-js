import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { fixtureFiles, parsed, vocabulary } from "./fixtures.js";

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix : <urn:x:> .
@prefix pav: <http://purl.org/pav/> . @prefix dct: <http://purl.org/dc/terms/> . @prefix oa: <http://www.w3.org/ns/oa#> . `;

/** Each case: the files loaded, in order; a question of the tables; and the rows it must answer. */
const CASES: readonly {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly sql: string;
  readonly rows: readonly Readonly<Record<string, unknown>>[];
}[] = [
  {
    name: "a property stated once, with a value of the column's form, is in its column",
    files: {
      "a.ttl": `:r a cascade:Revision ; cascade:revisionOf :record ; cascade:observedAsOf "2026-01-01T02:00:00+02:00"^^xsd:dateTime .`,
    },
    sql: "SELECT record, observed_as_of, substr(observed_as_of_instant, 1, 19) AS utc, (SELECT count(*) FROM other) AS other FROM revision",
    rows: [
      {
        record: "urn:x:record",
        observed_as_of: "2026-01-01T02:00:00+02:00",
        utc: "2026-01-01T00:00:00",
        other: 0,
      },
    ],
  },
  {
    name: "a property stated twice is in no column: both statements are kept as they are",
    files: {
      "a.ttl": `:r a cascade:Revision ; cascade:revisionOf :one, :two .`,
    },
    sql: "SELECT record, (SELECT group_concat(object, ' ' ORDER BY object) FROM other) AS other FROM revision",
    rows: [{ record: null, other: "urn:x:one urn:x:two" }],
  },
  {
    name: "a value of another form than the column's is kept as it is",
    files: {
      "a.ttl": `:r a cascade:Revision ; cascade:observedAsOf "2026-01-01"^^xsd:date ; cascade:revisionOf "a name" .`,
    },
    sql: "SELECT record, observed_as_of, (SELECT group_concat(predicate || ' ' || datatype, ', ' ORDER BY predicate) FROM other) AS other FROM revision",
    rows: [
      {
        record: null,
        observed_as_of: null,
        other: "cascade:observedAsOf xsd:date, cascade:revisionOf xsd:string",
      },
    ],
  },
  {
    name: "each value of a property that repeats has a row",
    files: {
      "a.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :one, :two .`,
    },
    sql: "SELECT verdict, (SELECT group_concat(member, ' ' ORDER BY member) FROM judgment_member WHERE judgment = judgment.iri) AS members FROM judgment",
    rows: [{ verdict: "cascade:Same", members: "urn:x:one urn:x:two" }],
  },
  {
    name: "what a second file says otherwise of a subject is kept as it is, and the first file's row is as it was",
    files: {
      "a.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Same .`,
      "b.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Different ; prov:hadMember :one .`,
    },
    sql: "SELECT verdict, file, (SELECT count(*) FROM judgment_member) AS members, (SELECT group_concat(predicate, ' ' ORDER BY predicate) FROM other) AS other FROM judgment",
    rows: [
      {
        verdict: "cascade:Same",
        file: 1,
        members: 0,
        other: "cascade:verdict prov:hadMember",
      },
    ],
  },
  {
    name: "what a second file says again of a subject is noted as restated, and comes back out for that file too",
    files: {
      "a.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :one .`,
      "b.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :one .`,
    },
    sql: "SELECT tbl, property, object, file, (SELECT count(*) FROM other) AS other FROM restated ORDER BY tbl",
    rows: [
      {
        tbl: "is_a",
        property: "rdf:type",
        object: "cascade:Judgment",
        file: 2,
        other: 0,
      },
      {
        tbl: "judgment",
        property: "cascade:verdict",
        object: "",
        file: 2,
        other: 0,
      },
      {
        tbl: "judgment_member",
        property: "prov:hadMember",
        object: "urn:x:one",
        file: 2,
        other: 0,
      },
    ],
  },
  {
    name: "a subject of no table's rows is kept as it is, and every class of a subject is in is_a",
    files: {
      "a.ttl": `:thing :says "so" . :p a prov:Person, cascade:Subject ; rdfs:label "Sam" .`,
    },
    sql: "SELECT (SELECT label FROM agent) AS label, (SELECT group_concat(class, ' ' ORDER BY class) FROM is_a) AS classes, (SELECT subject FROM other) AS other",
    rows: [
      {
        label: "Sam",
        classes: "cascade:Subject prov:Person",
        other: "urn:x:thing",
      },
    ],
  },
  {
    name: "a version is what names the record it is a version of, and a record's row says which kind it is",
    files: {
      "a.ttl": `:record a cascade:Vaccination . :v prov:specializationOf :record .`,
    },
    sql: "SELECT version.iri, record.kind, kind_word FROM version JOIN record ON record.iri = version.record JOIN record_kind ON class = kind",
    rows: [
      {
        iri: "urn:x:v",
        kind: "cascade:Vaccination",
        kind_word: "Immunization",
      },
    ],
  },
  {
    name: "a version names its patient in its row",
    files: {
      "a.ttl": `:v prov:specializationOf :record ; cascade:patient :profile .`,
    },
    sql: "SELECT record, patient, (SELECT count(*) FROM other) AS other FROM version",
    rows: [{ record: "urn:x:record", patient: "urn:x:profile", other: 0 }],
  },
  {
    name: "a patient profile, an organization, a related person and a server are records, each of its kind",
    files: {
      "a.ttl": `:pp a cascade:PatientProfile . :o a cascade:Organization . :rp a cascade:RelatedPerson .
                :s a cascade:Server ; cascade:serverBaseUrl "https://fhir.example/r4" .`,
    },
    sql: "SELECT iri, kind, (SELECT group_concat(base_url) FROM record_base_url WHERE record = iri) AS base_url FROM record ORDER BY iri",
    rows: [
      { iri: "urn:x:o", kind: "cascade:Organization", base_url: null },
      { iri: "urn:x:pp", kind: "cascade:PatientProfile", base_url: null },
      { iri: "urn:x:rp", kind: "cascade:RelatedPerson", base_url: null },
      {
        iri: "urn:x:s",
        kind: "cascade:Server",
        base_url: "https://fhir.example/r4",
      },
    ],
  },
  {
    name: "a subject that meets two tables' rows has a row in each, and each statement is in one of them",
    files: {
      "a.ttl": `:o a cascade:Organization ; rdfs:label "Riverside Clinic" ; cascade:sourceRecordId "org-1" .`,
    },
    sql: "SELECT record.kind, record.source_record_id, agent.label, (SELECT count(*) FROM other) AS other FROM record JOIN agent USING (iri)",
    rows: [
      {
        kind: "cascade:Organization",
        source_record_id: "org-1",
        label: "Riverside Clinic",
        other: 0,
      },
    ],
  },
  {
    name: "an agent a row names has an agent row, whether its file comes before or after, and keeps the file it came from",
    files: {
      "a.ttl": `:earlier rdfs:label "Named later" .`,
      "b.ttl": `:j a cascade:Judgment ; prov:wasAttributedTo :earlier .
                :act prov:qualifiedAssociation [ prov:agent :tool ] ; prov:wasAssociatedWith :helper .
                :tool rdfs:label "Matcher" . :helper rdfs:label "Helper" .
                :d pav:retrievedFrom <https://fhir.example/r4> ; prov:wasAttributedTo :sender . :sender rdfs:label "Sender" .`,
      "c.ttl": `:later rdfs:label "Named earlier" .`,
      "d.ttl": `:j2 a cascade:Judgment ; prov:wasAttributedTo :later .`,
    },
    sql: "SELECT iri, label, file, (SELECT count(*) FROM other) AS other FROM agent ORDER BY iri",
    rows: [
      { iri: "urn:x:earlier", label: "Named later", file: 1, other: 0 },
      { iri: "urn:x:helper", label: "Helper", file: 2, other: 0 },
      { iri: "urn:x:later", label: "Named earlier", file: 3, other: 0 },
      { iri: "urn:x:sender", label: "Sender", file: 2, other: 0 },
      { iri: "urn:x:tool", label: "Matcher", file: 2, other: 0 },
    ],
  },
  {
    name: "what a revision came from is a document, and so is what the document says it was given by",
    files: {
      "a.ttl": `:r a cascade:Revision ; prov:wasDerivedFrom :d ; oa:hasSource :d2 .
                :d prov:wasAttributedTo :source . :source rdfs:label "A clinic's server" .
                :d2 prov:wasGeneratedBy :pull .`,
    },
    sql: "SELECT (SELECT group_concat(iri, ' ' ORDER BY iri) FROM document) AS documents, (SELECT group_concat(iri) FROM agent) AS agents, (SELECT count(*) FROM other) AS other",
    rows: [{ documents: "urn:x:d urn:x:d2", agents: "urn:x:source", other: 0 }],
  },
  {
    name: "a document retrieved twice, by two acts, keeps both times and both acts",
    files: {
      "a.ttl": `:d pav:retrievedOn "2026-01-01T00:00:00Z"^^xsd:dateTime, "2026-02-01T01:00:00+01:00"^^xsd:dateTime ;
                   prov:wasGeneratedBy :pull1, :pull2 .`,
    },
    sql: "SELECT retrieved_on, substr(retrieved_on_instant, 1, 19) AS instant, (SELECT group_concat(activity, ' ' ORDER BY activity) FROM document_activity) AS acts, (SELECT count(*) FROM other) AS other FROM document_retrieved_on ORDER BY retrieved_on",
    rows: [
      {
        retrieved_on: "2026-01-01T00:00:00Z",
        instant: "2026-01-01T00:00:00",
        acts: "urn:x:pull1 urn:x:pull2",
        other: 0,
      },
      {
        retrieved_on: "2026-02-01T01:00:00+01:00",
        instant: "2026-02-01T00:00:00",
        acts: "urn:x:pull1 urn:x:pull2",
        other: 0,
      },
    ],
  },
  {
    name: "what only a document states is in its row: when its source answered as of, who it authenticated as, its format's version, its server and what it answered or refused",
    files: {
      "a.ttl": `:d cascade:answeredAsOf "2026-03-01T12:00:00Z"^^xsd:dateTime ; cascade:authenticatedPatient "Patient/123" ;
                   cascade:sourceFormatVersion "4.0.1" ; cascade:serverBaseUrl "https://fhir.example/r4" ;
                   cascade:answersForRecordClass cascade:Vaccination, cascade:Observation ;
                   cascade:refusedForRecordClass cascade:MedicationDispense .`,
    },
    sql: `SELECT answered_as_of, substr(answered_as_of_instant, 1, 19) AS instant, authenticated_patient, source_format_version,
            (SELECT group_concat(base_url) FROM document_base_url) AS base_url,
            (SELECT group_concat(record_class, ' ' ORDER BY record_class) FROM document_answers_for) AS answers,
            (SELECT group_concat(record_class) FROM document_refused_for) AS refused,
            (SELECT count(*) FROM other) AS other FROM document`,
    rows: [
      {
        answered_as_of: "2026-03-01T12:00:00Z",
        instant: "2026-03-01T12:00:00",
        authenticated_patient: "Patient/123",
        source_format_version: "4.0.1",
        base_url: "https://fhir.example/r4",
        answers: "cascade:Observation cascade:Vaccination",
        refused: "cascade:MedicationDispense",
        other: 0,
      },
    ],
  },
  {
    name: "a judgment keeps every version it came from, every act that made it and every judgment it replaces",
    files: {
      "a.ttl": `:j a cascade:Judgment ; prov:wasDerivedFrom :v1, :v2 ; prov:wasGeneratedBy :act1, :act2 ; dct:replaces :old1, :old2 .`,
    },
    sql: `SELECT (SELECT group_concat(source, ' ' ORDER BY source) FROM judgment_derived_from) AS sources,
            (SELECT group_concat(activity, ' ' ORDER BY activity) FROM judgment_activity) AS acts,
            (SELECT group_concat(replaced, ' ' ORDER BY replaced) FROM judgment_replaces) AS replaced,
            (SELECT count(*) FROM other) AS other`,
    rows: [
      {
        sources: "urn:x:v1 urn:x:v2",
        acts: "urn:x:act1 urn:x:act2",
        replaced: "urn:x:old1 urn:x:old2",
        other: 0,
      },
    ],
  },
  {
    name: "a snapshot that merged two heads keeps both",
    files: {
      "a.ttl": `:s a cascade:Snapshot ; cascade:mergedParentSnapshot :head1, :head2 .`,
    },
    sql: "SELECT group_concat(parent, ' ' ORDER BY parent) AS parents, (SELECT count(*) FROM other) AS other FROM snapshot_merged_parent",
    rows: [{ parents: "urn:x:head1 urn:x:head2", other: 0 }],
  },
  {
    name: "a revision of another record than its version's is loaded as it is, and listed",
    files: {
      "a.ttl": `:r a cascade:Revision ; cascade:revisionOf :one ; cascade:version :v . :v prov:specializationOf :two .
                :fine a cascade:Revision ; cascade:revisionOf :two ; cascade:version :v .`,
    },
    sql: "SELECT revision, record, version_record FROM revision_of_another_record",
    rows: [
      { revision: "urn:x:r", record: "urn:x:one", version_record: "urn:x:two" },
    ],
  },
];

test("a label or a version that is not a string is in its column with its datatype", async () => {
  const store = newPodStore();
  const files = await fixtureFiles(
    vocabulary.files,
    "a-version-or-label-that-is-not-a-string-reads-as-its-text",
  );
  for (const [path, triples] of files) store.load(path, triples);
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT iri, label, label_datatype, version, version_datatype FROM agent WHERE iri IN ('urn:x:model', 'urn:x:numbered') ORDER BY iri",
      )
      .all()
      .map((row) => ({ ...row })),
    [
      {
        iri: "urn:x:model",
        label: "Typed model",
        label_datatype: "xsd:string",
        version: "2026-11",
        version_datatype: "xsd:token",
      },
      {
        iri: "urn:x:numbered",
        label: "5",
        label_datatype: "xsd:integer",
        version: null,
        version_datatype: null,
      },
    ],
  );
  assert.deepEqual(await differences(store, files), []);
  store.db.close();
});

test("the clinical kinds of record are the ones the vocabulary's list of records names, with its words", async () => {
  const query = await readText(
    vocabulary.files,
    "queries/derivations/records.rq",
  );
  const listed =
    /VALUES \(\?type \?kind \?statusOnlyFromDocuments\) \{([^}]*)\}/.exec(
      query,
    )?.[1];
  assert.ok(listed !== undefined, "records.rq lists no kinds");
  const expected = [
    ...listed.matchAll(/\(cascade:(\w+)\s+"([^"]+)"\s+(true|false)\)/g),
  ].map(([, kind = "", word = "", statusOnly]) => ({
    class: `cascade:${kind}`,
    kind_word: word,
    status_only_from_documents: statusOnly === "true" ? 1 : 0,
  }));
  const store = newPodStore();
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT class, kind_word, status_only_from_documents FROM record_kind WHERE clinical = 1 ORDER BY class",
      )
      .all()
      .map((row) => ({ ...row })),
    expected.sort((a, b) => (a.class < b.class ? -1 : 1)),
  );
  store.db.close();
});

test("where a statement is kept", async (t) => {
  for (const { name, files, sql, rows } of CASES)
    await t.test(name, async () => {
      const store = newPodStore();
      const loaded = new Map();
      for (const [path, turtle] of Object.entries(files)) {
        loaded.set(path, await parsed(PREFIXES + turtle, path));
        store.load(path, loaded.get(path));
      }
      assert.deepEqual(
        store.db
          .prepare(sql)
          .all()
          .map((row) => ({ ...row })),
        rows,
      );
      assert.deepEqual(await differences(store, loaded), []);
      store.db.close();
    });
});
