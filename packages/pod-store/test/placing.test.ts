import assert from "node:assert/strict";
import { test } from "node:test";
import { newPodStore } from "../src/node.js";
import { differences } from "./came-back.js";
import { parsed } from "./fixtures.js";

const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> . @prefix prov: <http://www.w3.org/ns/prov#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> . @prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> . @prefix : <urn:x:> . `;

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
    sql: "SELECT record, observed_as_of, substr(observed_utc, 1, 19) AS utc, (SELECT count(*) FROM other) AS other FROM revision",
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
    name: "what a second file says of a subject is kept as it is, and the first file's row is as it was",
    files: {
      "a.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Same .`,
      "b.ttl": `:j a cascade:Judgment ; cascade:verdict cascade:Different ; prov:hadMember :one .`,
    },
    sql: "SELECT verdict, (SELECT count(*) FROM judgment_member) AS members, (SELECT count(*) FROM other) AS other FROM judgment",
    rows: [{ verdict: "cascade:Same", members: 0, other: 3 }],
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
    sql: "SELECT version.iri, record.kind, word FROM version JOIN record ON record.iri = version.record JOIN record_kind ON class = kind",
    rows: [
      { iri: "urn:x:v", kind: "cascade:Vaccination", word: "Immunization" },
    ],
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
