-- The tables a pod's files are kept in, and what of RDF each holds.
--
-- This file is the mapping as well as the schema: the loader and the export are both driven by its comments, so a
-- column and the property it holds are said once, here.
--
-- Above a table, `rows:` says which subjects get a row in it:
--   `a <class>, …`                a subject of one of these classes;
--   `a class of <table>`          a subject of one of the classes that table lists;
--   `the layout's own`            no subject: the table's rows are written in this file;
--   `with <property>, …`          a subject that states one of these properties;
--   `each <property> of a <table>` one row for each value a row of that table states (a property that repeats).
-- A subject gets its row in the first table, in the order of this file, whose `rows:` it meets.
--
-- Beside a column, the comment says what it holds:
--   `<property>`                  the thing the subject names by it, an IRI or a blank node;
--   `<property>, <datatype>`      the literal of that datatype, as written;
--   `<property> (a <table>)`      the same as the first, and that the thing it names has its row in that table,
--                                 which the diagram draws and nothing enforces: a file may name what no file states;
--   `the instant of <column>`     that column's time in UTC, written so that text order is time order;
--   `the class it is a row for`   which of the table's classes the subject is.
-- The last two are worked out when a row is written and are not written back out.
--
-- A statement is kept in a column only when it fits exactly: the subject states the property once, in the file its
-- row came from, with a value of the form the column holds. Every other statement is kept whole in `other`, so what
-- comes back out is always what went in. No rule reads `other`.
--
-- A vocabulary's term is kept short (`cascade:Same`), every other IRI whole. A blank node is `_:`, its file's number
-- and its label, so two files' blank nodes never meet.

CREATE TABLE file (
  id   INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE
) STRICT;

-- Every class a subject is said to be, whatever table it has a row in.
CREATE TABLE is_a (
  subject TEXT NOT NULL,
  class   TEXT NOT NULL,
  file    INTEGER NOT NULL REFERENCES file,
  PRIMARY KEY (subject, class)
) STRICT, WITHOUT ROWID;
CREATE INDEX is_a_class ON is_a (class);

-- A statement no column holds.
CREATE TABLE other (
  subject   TEXT NOT NULL,
  predicate TEXT NOT NULL,
  object    TEXT NOT NULL,
  datatype  TEXT NOT NULL DEFAULT '',  -- '' when the object is an IRI or a blank node
  lang      TEXT NOT NULL DEFAULT '',
  file      INTEGER NOT NULL REFERENCES file,
  PRIMARY KEY (file, subject, predicate, object, datatype, lang)
) STRICT, WITHOUT ROWID;

-- The kinds of record, and the word a list shows for each.
-- rows: the layout's own
CREATE TABLE record_kind (
  class TEXT PRIMARY KEY,
  word  TEXT NOT NULL
) STRICT, WITHOUT ROWID;
INSERT INTO record_kind (class, word) VALUES
  ('cascade:AllergyOrIntolerance',           'Allergy'),
  ('cascade:ProblemOrDiagnosis',             'Condition'),
  ('cascade:Vaccination',                    'Immunization'),
  ('cascade:MedicalProcedure',               'Procedure'),
  ('cascade:PrescribedOrReportedMedication', 'Medication'),
  ('cascade:LaboratoryTestResult',           'Lab result'),
  ('cascade:Observation',                    'Observation'),
  ('cascade:GeneticVariantFinding',          'Variant'),
  ('cascade:VariantInterpretation',          'Variant interpretation'),
  ('cascade:DiagnosticReport',               'Report'),
  ('cascade:ClinicalNoteOrDocument',         'Note or document'),
  ('cascade:MedicationDispense',             'Medication dispense');

-- One thing one source said, under the name it keeps across everything that source says of it.
-- rows: a class of record_kind
CREATE TABLE record (
  iri              TEXT PRIMARY KEY,
  kind             TEXT NOT NULL REFERENCES record_kind,  -- the class it is a row for
  source_record_id TEXT,              -- cascade:sourceRecordId, xsd:string
  source_url       TEXT,              -- cascade:sourceUrl
  file             INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- One arrival of one version of a record.
-- rows: a cascade:Revision
CREATE TABLE revision (
  iri                TEXT PRIMARY KEY,
  record             TEXT,            -- cascade:revisionOf (a record)
  version            TEXT,            -- cascade:version (a version)
  observed_as_of     TEXT,            -- cascade:observedAsOf, xsd:dateTime
  observed_utc       TEXT,            -- the instant of observed_as_of
  generated_at       TEXT,            -- prov:generatedAtTime, xsd:dateTime
  source_changed     TEXT,            -- pav:lastUpdateOn, xsd:dateTime
  source_changed_utc TEXT,            -- the instant of source_changed
  source             TEXT,            -- oa:hasSource
  selector           TEXT,            -- oa:hasSelector (a selector)
  file               INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX revision_record ON revision (record);

-- rows: each prov:wasDerivedFrom of a revision (a document)
CREATE TABLE revision_document (
  revision TEXT NOT NULL REFERENCES revision,
  document TEXT NOT NULL,
  PRIMARY KEY (revision, document)
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasGeneratedBy of a revision (an activity)
CREATE TABLE revision_activity (
  revision TEXT NOT NULL REFERENCES revision,
  activity TEXT NOT NULL,
  PRIMARY KEY (revision, activity)
) STRICT, WITHOUT ROWID;
CREATE INDEX revision_activity_activity ON revision_activity (activity);

-- The heads of its record a revision saw when it was written.
-- rows: each prov:wasRevisionOf of a revision (a revision)
CREATE TABLE revision_follows (
  revision TEXT NOT NULL REFERENCES revision,
  earlier  TEXT NOT NULL,
  PRIMARY KEY (revision, earlier)
) STRICT, WITHOUT ROWID;

-- Where in its document a revision was read from.
-- rows: a oa:FragmentSelector
CREATE TABLE selector (
  iri         TEXT PRIMARY KEY,
  value       TEXT,                   -- rdf:value, xsd:string
  conforms_to TEXT,                   -- dct:conformsTo
  file        INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- Something said of things in the pod: that two records are the same, that a revision is erroneous, and so on.
-- rows: a cascade:Judgment
CREATE TABLE judgment (
  iri                     TEXT PRIMARY KEY,
  verdict                 TEXT,       -- cascade:verdict
  attributed_to           TEXT,       -- prov:wasAttributedTo (an agent)
  generated_at            TEXT,       -- prov:generatedAtTime, xsd:dateTime
  generated_utc           TEXT,       -- the instant of generated_at
  activity                TEXT,       -- prov:wasGeneratedBy (an activity)
  replaces                TEXT,       -- dct:replaces (a judgment)
  earlier_member          TEXT,       -- cascade:earlierMember
  from_member             TEXT,       -- cascade:fromMember
  subject                 TEXT,       -- cascade:subject
  basis                   TEXT,       -- cascade:basis
  matcher_rule            TEXT,       -- cascade:matcherRule
  justification           TEXT,       -- cascade:justification
  answers_warning_of_kind TEXT,       -- cascade:answersWarningOfKind
  file                    INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_replaces ON judgment (replaces) WHERE replaces IS NOT NULL;

-- rows: each prov:hadMember of a judgment
CREATE TABLE judgment_member (
  judgment TEXT NOT NULL REFERENCES judgment,
  member   TEXT NOT NULL,
  PRIMARY KEY (judgment, member)
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_member_member ON judgment_member (member);

-- The documents a judgment's maker was shown its members from.
-- rows: each prov:wasDerivedFrom of a judgment (a document)
CREATE TABLE judgment_document (
  judgment TEXT NOT NULL REFERENCES judgment,
  document TEXT NOT NULL,
  PRIMARY KEY (judgment, document)
) STRICT, WITHOUT ROWID;

-- That a matcher's judgment holds under one version of the rule list.
-- rows: a cascade:MatcherJudgmentAssertion
CREATE TABLE assertion (
  iri               TEXT PRIMARY KEY,
  judgment          TEXT,             -- cascade:assertedJudgment (a judgment)
  rule_list_version TEXT,             -- cascade:assertedUnderRuleListVersion
  file              INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX assertion_judgment ON assertion (judgment);

-- The set of files a pod held after one step, and the sets it grew from.
-- rows: a cascade:Snapshot
CREATE TABLE snapshot (
  iri           TEXT PRIMARY KEY,
  set_hash      TEXT,                 -- cascade:setHash, xsd:string
  activity      TEXT,                 -- prov:wasGeneratedBy (an activity)
  first_parent  TEXT,                 -- cascade:firstParentSnapshot (a snapshot)
  merged_parent TEXT,                 -- cascade:mergedParentSnapshot (a snapshot)
  file          INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX snapshot_activity ON snapshot (activity);

-- rows: each cascade:fileAddedToSet of a snapshot, xsd:string
CREATE TABLE snapshot_file (
  snapshot TEXT NOT NULL REFERENCES snapshot,
  path     TEXT NOT NULL,
  PRIMARY KEY (snapshot, path)
) STRICT, WITHOUT ROWID;

-- Something that was done: an import, an entry session, a matcher run, a retraction.
-- rows: a prov:Activity; with prov:startedAtTime, prov:qualifiedAssociation, prov:wasAssociatedWith, prov:invalidated
CREATE TABLE activity (
  iri         TEXT PRIMARY KEY,
  started_at  TEXT,                   -- prov:startedAtTime, xsd:dateTime
  started_utc TEXT,                   -- the instant of started_at
  label       TEXT,                   -- rdfs:label, xsd:string
  file        INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- rows: each prov:qualifiedAssociation of an activity (an association)
CREATE TABLE activity_association (
  activity    TEXT NOT NULL REFERENCES activity,
  association TEXT NOT NULL,
  PRIMARY KEY (activity, association)
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasAssociatedWith of an activity (an agent)
CREATE TABLE activity_agent (
  activity TEXT NOT NULL REFERENCES activity,
  agent    TEXT NOT NULL,
  PRIMARY KEY (activity, agent)
) STRICT, WITHOUT ROWID;

-- rows: each prov:used of an activity
CREATE TABLE activity_used (
  activity TEXT NOT NULL REFERENCES activity,
  used     TEXT NOT NULL,
  PRIMARY KEY (activity, used)
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasInformedBy of an activity (an activity)
CREATE TABLE activity_informed_by (
  activity TEXT NOT NULL REFERENCES activity,
  earlier  TEXT NOT NULL,
  PRIMARY KEY (activity, earlier)
) STRICT, WITHOUT ROWID;

-- What an activity took back: a judgment, a note, a record.
-- rows: each prov:invalidated of an activity
CREATE TABLE invalidation (
  activity TEXT NOT NULL REFERENCES activity,
  thing    TEXT NOT NULL,
  PRIMARY KEY (thing, activity)
) STRICT, WITHOUT ROWID;

-- Who took part in an activity, and as what.
-- rows: with prov:agent, prov:hadPlan
CREATE TABLE association (
  iri   TEXT PRIMARY KEY,
  agent TEXT,                         -- prov:agent (an agent)
  plan  TEXT,                         -- prov:hadPlan
  basis TEXT,                         -- cascade:basis
  file  INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- rows: each prov:hadRole of an association
CREATE TABLE association_role (
  association TEXT NOT NULL REFERENCES association,
  role        TEXT NOT NULL,
  PRIMARY KEY (association, role)
) STRICT, WITHOUT ROWID;

-- A person, an organization or a piece of software that did or said something.
-- rows: a prov:Person, prov:SoftwareAgent, prov:Organization, prov:Agent
CREATE TABLE agent (
  iri     TEXT PRIMARY KEY,
  label   TEXT,                       -- rdfs:label, xsd:string
  version TEXT,                       -- pav:version, xsd:string
  file    INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- A stored document a pull or an import brought.
-- rows: with pav:retrievedOn, pav:retrievedFrom, cascade:answeredAsOf
CREATE TABLE document (
  iri             TEXT PRIMARY KEY,
  retrieved_on    TEXT,               -- pav:retrievedOn, xsd:dateTime
  retrieved_utc   TEXT,               -- the instant of retrieved_on
  retrieved_from  TEXT,               -- pav:retrievedFrom
  answered_as_of  TEXT,               -- cascade:answeredAsOf, xsd:dateTime
  activity        TEXT,               -- prov:wasGeneratedBy (an activity)
  file            INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasAttributedTo of a document (an agent)
CREATE TABLE document_attributed_to (
  document TEXT NOT NULL REFERENCES document,
  agent    TEXT NOT NULL,
  PRIMARY KEY (document, agent)
) STRICT, WITHOUT ROWID;

-- What a record said at one time. A version has no class of its own: it is whatever names the record it is a
-- version of. What it says of its record's kind is in that kind's table.
-- rows: with prov:specializationOf
CREATE TABLE version (
  iri    TEXT PRIMARY KEY,
  record TEXT,                        -- prov:specializationOf (a record)
  file   INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX version_record ON version (record);

-- What the files should never say, as views that list where they do. The database refuses none of it: a file in the
-- pod is loaded whatever it says, since files arrive in any order and the folder is the record. A view here is how
-- what should not be there is found.

-- A revision whose record is not the record its version is a version of.
CREATE VIEW revision_of_another_record AS
SELECT revision.iri AS revision, revision.record, version.record AS version_record
FROM revision JOIN version ON version.iri = revision.version
WHERE revision.record <> version.record;
