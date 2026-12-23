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
--   `each <property> of a <table>` one row for each value a row of that table states (a property that repeats);
--   `named by <property> of a <table>` a subject a row of that table names by that property, in any file.
-- A subject gets a row in every table whose `rows:` it meets. A statement is kept in the first of those tables, in
-- the order of this file, with a column or a repeating property's table for its property.
--
-- Beside a column, the comment says what it holds:
--   `<property>`                  the thing the subject names by it, an IRI or a blank node;
--   `<property>, <datatype>`      the literal of that datatype, as written;
--   `<property>, a literal`       a literal of any datatype, as written, its datatype in the column that says
--                                 `the datatype of <column>`;
--   `<property> (a <table>, …)`   the same as the first, and that the thing it names has its row in one of those
--                                 tables, which the diagram draws and nothing enforces: a file may name what no file
--                                 states;
--   `the instant of <column>`     that column's time as an instant, written so that text order is time order; a
--                                 time written with no zone is read as UTC;
--   `the class it is a row for`   which of the table's classes the subject is.
-- The last two are worked out when a row is written and are not written back out.
--
-- A statement is kept in a column only when it fits exactly: the subject states the property once, in the file its
-- row came from, with a value of the form the column holds. A later file that states the same of the subject is
-- noted in `restated`. Every other statement is kept whole in `other`, so what comes back out is always what went
-- in; rules read it for what no column holds. Files are loaded in a fixed order, so which file a row came from is too.
--
-- A vocabulary's term is kept short (`cascade:Same`), every other IRI whole. A blank node is `_:`, a short digest of its
-- file's path (no path is kept in an id), `.` and its label, so two files' blank nodes never meet and its id is the same
-- whatever order the files are loaded in.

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

-- That a later file states what a row, a repeating property's table or is_a already holds: the table, the property
-- (`rdf:type` for is_a) and, for a repeating property or a class, the value.
CREATE TABLE restated (
  subject  TEXT NOT NULL,
  tbl      TEXT NOT NULL,
  property TEXT NOT NULL,
  object   TEXT NOT NULL DEFAULT '',  -- '' when the table's row holds the value
  file     INTEGER NOT NULL REFERENCES file,
  PRIMARY KEY (subject, tbl, property, object, file)
) STRICT, WITHOUT ROWID;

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

-- The kinds of record: things that have revisions and versions. A clinical kind is one the vocabulary's
-- queries/derivations/records.rq lists, with its word and whether its status comes only from documents; a test
-- holds the two lists equal. The other kinds are records that are not the subject's clinical data.
-- rows: the layout's own
CREATE TABLE record_kind (
  class                      TEXT PRIMARY KEY,
  kind_word                  TEXT,
  clinical                   INTEGER NOT NULL,
  status_only_from_documents INTEGER
) STRICT, WITHOUT ROWID;
INSERT INTO record_kind (class, kind_word, clinical, status_only_from_documents) VALUES
  ('cascade:AllergyOrIntolerance',           'Allergy',                1, 1),
  ('cascade:ProblemOrDiagnosis',             'Condition',              1, 0),
  ('cascade:Vaccination',                    'Immunization',           1, 0),
  ('cascade:MedicalProcedure',               'Procedure',              1, 0),
  ('cascade:PrescribedOrReportedMedication', 'Medication',             1, 0),
  ('cascade:LaboratoryTestResult',           'Lab result',             1, 0),
  ('cascade:Observation',                    'Observation',            1, 0),
  ('cascade:GeneticVariantFinding',          'Variant',                1, 0),
  ('cascade:VariantInterpretation',          'Variant interpretation', 1, 0),
  ('cascade:DiagnosticReport',               'Report',                 1, 0),
  ('cascade:ClinicalNoteOrDocument',         'Note or document',       1, 0),
  ('cascade:MedicationDispense',             'Medication dispense',    1, 0),
  ('cascade:PatientProfile',                 NULL,                     0, NULL),
  ('cascade:Organization',                   NULL,                     0, NULL),
  ('cascade:RelatedPerson',                  NULL,                     0, NULL),
  ('cascade:Server',                         NULL,                     0, NULL);

-- One thing one source said, under the name it keeps across everything that source says of it.
-- rows: a class of record_kind
CREATE TABLE record (
  iri              TEXT PRIMARY KEY,
  kind             TEXT NOT NULL REFERENCES record_kind,  -- the class it is a row for
  source_record_id TEXT,              -- cascade:sourceRecordId, xsd:string
  source_url       TEXT,              -- cascade:sourceUrl
  file             INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- The base URL a server's record is named by.
-- rows: each cascade:serverBaseUrl of a record, xsd:string
CREATE TABLE record_base_url (
  record   TEXT NOT NULL REFERENCES record,
  base_url TEXT NOT NULL,
  PRIMARY KEY (record, base_url)
) STRICT, WITHOUT ROWID;

-- One arrival of one version of a record.
-- rows: a cascade:Revision
CREATE TABLE revision (
  iri                    TEXT PRIMARY KEY,
  record                 TEXT,        -- cascade:revisionOf (a record)
  version                TEXT,        -- cascade:version (a version)
  observed_as_of         TEXT,        -- cascade:observedAsOf, xsd:dateTime
  observed_as_of_instant TEXT,        -- the instant of observed_as_of
  generated_at           TEXT,        -- prov:generatedAtTime, xsd:dateTime
  generated_at_instant   TEXT,        -- the instant of generated_at
  source_changed         TEXT,        -- pav:lastUpdateOn, xsd:dateTime
  source_changed_instant TEXT,        -- the instant of source_changed
  source                 TEXT,        -- oa:hasSource (a document)
  selector               TEXT,        -- oa:hasSelector (a selector)
  file                   INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX revision_record ON revision (record);
CREATE INDEX revision_source ON revision (source);

-- rows: each prov:wasDerivedFrom of a revision (a document)
CREATE TABLE revision_document (
  revision TEXT NOT NULL REFERENCES revision,
  document TEXT NOT NULL,
  PRIMARY KEY (revision, document)
) STRICT, WITHOUT ROWID;
-- The loader looks up by these whether a subject is named into a table: see `named by` in the header.
CREATE INDEX revision_document_document ON revision_document (document);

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
  generated_at_instant    TEXT,       -- the instant of generated_at
  earlier_state           TEXT,       -- cascade:earlierState (a state)
  later_state             TEXT,       -- cascade:laterState (a state)
  from_member             TEXT,       -- cascade:fromMember
  about                   TEXT,       -- cascade:subject (an agent)
  basis                   TEXT,       -- cascade:basis
  matcher_rule            TEXT,       -- cascade:matcherRule
  justification           TEXT,       -- cascade:justification
  answers_warning_of_kind TEXT,       -- cascade:answersWarningOfKind
  judged_entry_session    TEXT,       -- cascade:judgedEntrySession (an activity)
  file                    INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_attributed_to ON judgment (attributed_to);
CREATE INDEX judgment_judged_entry_session ON judgment (judged_entry_session);

-- The shape lets a judgment be made by more than one act.
-- rows: each prov:wasGeneratedBy of a judgment (an activity)
CREATE TABLE judgment_activity (
  judgment TEXT NOT NULL REFERENCES judgment,
  activity TEXT NOT NULL,
  PRIMARY KEY (judgment, activity)
) STRICT, WITHOUT ROWID;

-- The judgments one takes the place of. The shape sets no limit, so one may replace several.
-- rows: each dct:replaces of a judgment (a judgment)
CREATE TABLE judgment_replaces (
  judgment TEXT NOT NULL REFERENCES judgment,
  replaced TEXT NOT NULL,
  PRIMARY KEY (judgment, replaced)
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_replaces_replaced ON judgment_replaces (replaced);

-- rows: each prov:hadMember of a judgment (a record, a document, an activity)
CREATE TABLE judgment_member (
  judgment TEXT NOT NULL REFERENCES judgment,
  member   TEXT NOT NULL,
  PRIMARY KEY (judgment, member)
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_member_member ON judgment_member (member);

-- The states an Erroneous says are wrong.
-- rows: each cascade:judgedState of a judgment (a state)
CREATE TABLE judgment_judged_state (
  judgment TEXT NOT NULL REFERENCES judgment,
  state    TEXT NOT NULL,
  PRIMARY KEY (judgment, state)
) STRICT, WITHOUT ROWID;
CREATE INDEX judgment_judged_state_state ON judgment_judged_state (state);

-- A state a person's judgment names (N16): a record as one kept document gave it, a node of the judgment. It is held by
-- each revision of the record at the version the document states for it (document_states_version).
-- rows: with cascade:stateOfRecord, cascade:stateInDocument
CREATE TABLE state (
  iri      TEXT PRIMARY KEY,
  record   TEXT,                      -- cascade:stateOfRecord (a record)
  document TEXT,                      -- cascade:stateInDocument (a document)
  file     INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX state_record ON state (record);

-- What a judgment's maker saw: the versions it was shown and the reference versions it applied.
-- rows: each prov:wasDerivedFrom of a judgment (a version)
CREATE TABLE judgment_derived_from (
  judgment TEXT NOT NULL REFERENCES judgment,
  source   TEXT NOT NULL,
  PRIMARY KEY (judgment, source)
) STRICT, WITHOUT ROWID;

-- That a matcher's judgment holds under one version of the rule list.
-- rows: a cascade:MatcherJudgmentAssertion
CREATE TABLE matcher_assertion (
  iri               TEXT PRIMARY KEY,
  judgment          TEXT,             -- cascade:assertedJudgment (a judgment)
  rule_list_version TEXT,             -- cascade:assertedUnderRuleListVersion (a version)
  file              INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX matcher_assertion_judgment ON matcher_assertion (judgment);

-- The set of files a pod held after one step, and the sets it grew from.
-- rows: a cascade:Snapshot
CREATE TABLE snapshot (
  iri           TEXT PRIMARY KEY,
  set_hash      TEXT,                 -- cascade:setHash, xsd:string
  activity      TEXT,                 -- prov:wasGeneratedBy (an activity)
  first_parent  TEXT,                 -- cascade:firstParentSnapshot (a snapshot)
  file          INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX snapshot_activity ON snapshot (activity);

-- The heads a sync merged: one for each, so a merge of several keeps them all.
-- rows: each cascade:mergedParentSnapshot of a snapshot (a snapshot)
CREATE TABLE snapshot_merged_parent (
  snapshot TEXT NOT NULL REFERENCES snapshot,
  parent   TEXT NOT NULL,
  PRIMARY KEY (snapshot, parent)
) STRICT, WITHOUT ROWID;

-- rows: each cascade:fileAddedToSet of a snapshot, xsd:string
CREATE TABLE snapshot_file (
  snapshot TEXT NOT NULL REFERENCES snapshot,
  path     TEXT NOT NULL,
  PRIMARY KEY (snapshot, path)
) STRICT, WITHOUT ROWID;

-- Something that was done: an import, an entry session, a matcher run, a retraction.
-- rows: a prov:Activity, cascade:DocumentImport, cascade:HandEntrySession, cascade:MatcherRun,
--   cascade:SyncFromAnotherWriter, cascade:ConnectToServer, cascade:RuleListVersionMigration;
--   with prov:startedAtTime, prov:qualifiedAssociation, prov:wasAssociatedWith, prov:invalidated
CREATE TABLE activity (
  iri                TEXT PRIMARY KEY,
  started_at         TEXT,            -- prov:startedAtTime, xsd:dateTime
  started_at_instant TEXT,            -- the instant of started_at
  label              TEXT,            -- rdfs:label, a literal
  label_datatype     TEXT,            -- the datatype of label
  file               INTEGER NOT NULL REFERENCES file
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
CREATE INDEX activity_agent_agent ON activity_agent (agent);

-- rows: each prov:used of an activity (a document, a version, a message)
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
-- rows: each prov:invalidated of an activity (a judgment, a matcher_assertion, a record)
CREATE TABLE activity_invalidated (
  activity TEXT NOT NULL REFERENCES activity,
  thing    TEXT NOT NULL,
  PRIMARY KEY (activity, thing)
) STRICT, WITHOUT ROWID;
CREATE INDEX activity_invalidated_thing ON activity_invalidated (thing);

-- Who took part in an activity, and as what.
-- rows: with prov:agent, prov:hadPlan
CREATE TABLE association (
  iri   TEXT PRIMARY KEY,
  agent TEXT,                         -- prov:agent (an agent)
  plan  TEXT,                         -- prov:hadPlan
  basis TEXT,                         -- cascade:basis
  file  INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX association_agent ON association (agent);

-- rows: each prov:hadRole of an association
CREATE TABLE association_role (
  association TEXT NOT NULL REFERENCES association,
  role        TEXT NOT NULL,
  PRIMARY KEY (association, role)
) STRICT, WITHOUT ROWID;

-- A stored document a pull or an import brought: whatever a revision came from, and whatever states what only a
-- document does.
-- rows: named by prov:wasDerivedFrom of a revision; named by oa:hasSource of a revision;
--   with pav:retrievedOn, pav:retrievedFrom, cascade:answeredAsOf, cascade:authenticatedPatient,
--   cascade:sourceFormatVersion, cascade:answersForRecordClass, cascade:refusedForRecordClass
CREATE TABLE document (
  iri                    TEXT PRIMARY KEY,
  retrieved_from         TEXT,        -- pav:retrievedFrom
  answered_as_of         TEXT,        -- cascade:answeredAsOf, xsd:dateTime
  answered_as_of_instant TEXT,        -- the instant of answered_as_of
  authenticated_patient  TEXT,        -- cascade:authenticatedPatient, xsd:string
  source_format_version  TEXT,        -- cascade:sourceFormatVersion, xsd:string
  file                   INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- No shape caps when a document was retrieved: one retrieved twice states both.
-- rows: each pav:retrievedOn of a document, xsd:dateTime
CREATE TABLE document_retrieved_on (
  document             TEXT NOT NULL REFERENCES document,
  retrieved_on         TEXT NOT NULL,
  retrieved_on_instant TEXT,          -- the instant of retrieved_on
  PRIMARY KEY (document, retrieved_on)
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasGeneratedBy of a document (an activity)
CREATE TABLE document_activity (
  document TEXT NOT NULL REFERENCES document,
  activity TEXT NOT NULL,
  PRIMARY KEY (document, activity)
) STRICT, WITHOUT ROWID;

-- rows: each prov:wasAttributedTo of a document (an agent)
CREATE TABLE document_attributed_to (
  document TEXT NOT NULL REFERENCES document,
  agent    TEXT NOT NULL,
  PRIMARY KEY (document, agent)
) STRICT, WITHOUT ROWID;
CREATE INDEX document_attributed_to_agent ON document_attributed_to (agent);

-- The base URL of the server a document came from, which a rule joins on to find records under the same server.
-- rows: each cascade:serverBaseUrl of a document, xsd:string
CREATE TABLE document_base_url (
  document TEXT NOT NULL REFERENCES document,
  base_url TEXT NOT NULL,
  PRIMARY KEY (document, base_url)
) STRICT, WITHOUT ROWID;
CREATE INDEX document_base_url_base_url ON document_base_url (base_url);

-- rows: each cascade:answersForRecordClass of a document
CREATE TABLE document_answers_for (
  document     TEXT NOT NULL REFERENCES document,
  record_class TEXT NOT NULL,
  PRIMARY KEY (document, record_class)
) STRICT, WITHOUT ROWID;

-- rows: each cascade:refusedForRecordClass of a document
CREATE TABLE document_refused_for (
  document     TEXT NOT NULL REFERENCES document,
  record_class TEXT NOT NULL,
  PRIMARY KEY (document, record_class)
) STRICT, WITHOUT ROWID;

-- A kept document as the import that kept it describes it (A11): its own table, since the document's row may come from
-- another file, and a statement of the import's file would then not be kept in it.
-- rows: with cascade:statesVersion
CREATE TABLE stating_document (
  iri  TEXT PRIMARY KEY,
  file INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- The version a kept document gives each record it states (A11), written by the import that kept it whether or not
-- that arrival wrote a revision: what a person's judgment over the document or a state of it reaches. Two writers on
-- different builds may each state a version for the same document, so each version is kept as the file's that first
-- stated it, whichever file gave the document its row.
-- rows: each cascade:statesVersion of a stating_document (a version)
CREATE TABLE document_states_version (
  document TEXT NOT NULL REFERENCES stating_document,
  version  TEXT NOT NULL,
  file     INTEGER NOT NULL REFERENCES file, -- the file that stated it
  PRIMARY KEY (document, version)
) STRICT, WITHOUT ROWID;
CREATE INDEX document_states_version_version ON document_states_version (version);

-- A person, an organization or a piece of software that did or said something: whatever is of an agent's class,
-- and whatever a file names as one.
-- rows: a prov:Person, prov:SoftwareAgent, prov:Organization, prov:Agent, cascade:Subject, cascade:Organization,
--   cascade:RelatedPerson, cascade:Server;
--   named by prov:agent of an association; named by prov:wasAttributedTo of a judgment;
--   named by prov:wasAttributedTo of a document; named by prov:wasAttributedTo of a message;
--   named by prov:wasAssociatedWith of an activity
CREATE TABLE agent (
  iri             TEXT PRIMARY KEY,
  label           TEXT,               -- rdfs:label, a literal
  label_datatype  TEXT,               -- the datatype of label
  version         TEXT,               -- pav:version, a literal
  version_datatype TEXT,              -- the datatype of version
  file            INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;

-- One thing said in a conversation, by whom, at what place in it. The conversation has no row: it is found through its
-- messages.
-- rows: a cascade:ConversationMessage
CREATE TABLE message (
  iri                  TEXT PRIMARY KEY,
  conversation         TEXT,          -- dct:isPartOf
  position             INTEGER,       -- cascade:positionInConversation, xsd:integer
  generated_at         TEXT,          -- prov:generatedAtTime, xsd:dateTime
  generated_at_instant TEXT,          -- the instant of generated_at
  said_by              TEXT,          -- prov:wasAttributedTo (an agent)
  words                TEXT,          -- rdf:value, xsd:string
  kind                 TEXT,          -- cascade:messageKind
  file                 INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX message_conversation ON message (conversation, position);
CREATE INDEX message_said_by ON message (said_by);

-- The act that generated a message, whose association says in what part its speaker said it.
-- rows: each prov:wasGeneratedBy of a message (an activity)
CREATE TABLE message_activity (
  message  TEXT NOT NULL REFERENCES message,
  activity TEXT NOT NULL,
  PRIMARY KEY (message, activity)
) STRICT, WITHOUT ROWID;

-- The records and notes a message's words cite.
-- rows: each dct:references of a message
CREATE TABLE message_reference (
  message TEXT NOT NULL REFERENCES message,
  cited   TEXT NOT NULL,
  PRIMARY KEY (message, cited)
) STRICT, WITHOUT ROWID;

-- What a record said at one time. A version has no class of its own: it is whatever names the record it is a
-- version of. What it says of its record's kind is in that kind's table.
-- rows: with prov:specializationOf
CREATE TABLE version (
  iri     TEXT PRIMARY KEY,
  record  TEXT,                       -- prov:specializationOf (a record)
  patient TEXT,                       -- cascade:patient
  file    INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX version_record ON version (record);

-- What the runtime recorded of one write call (U1): the call, how it ended, for whom, through which app, and when.
-- rows: a cascade:WriteAuditRecord
CREATE TABLE write_audit_record (
  iri                 TEXT PRIMARY KEY,
  action              TEXT,           -- cascade:auditAction
  outcome             TEXT,           -- cascade:auditOutcome
  refused_because     TEXT,           -- cascade:auditRefusedBecause, xsd:string
  requesting_person   TEXT,           -- cascade:auditRequestingPerson
  app                 TEXT,           -- cascade:auditApp
  observer            TEXT,           -- cascade:auditObserver
  patient             TEXT,           -- cascade:auditPatient
  recorded            TEXT,           -- cascade:auditRecorded, xsd:dateTime
  recorded_instant    TEXT,           -- the instant of recorded
  call_id             TEXT,           -- cascade:auditCallId
  request_body_digest TEXT,           -- cascade:auditRequestBodyDigest
  file                INTEGER NOT NULL REFERENCES file
) STRICT, WITHOUT ROWID;
CREATE INDEX write_audit_record_recorded ON write_audit_record (recorded_instant);
CREATE INDEX write_audit_record_call ON write_audit_record (call_id);

-- What a write call wrote: the records an entry revised, or the judgment, note or retraction it filed.
-- rows: each cascade:auditEntity of a write_audit_record
CREATE TABLE write_audit_entity (
  audit  TEXT NOT NULL REFERENCES write_audit_record,
  entity TEXT NOT NULL,
  PRIMARY KEY (audit, entity)
) STRICT, WITHOUT ROWID;

-- What the files should never say, as views that list where they do. The database refuses none of it: a file in the
-- pod is loaded whatever it says, since files arrive in any order and the folder is the record. A view here is how
-- what should not be there is found.

-- A revision whose record is not the record its version is a version of.
CREATE VIEW revision_of_another_record AS
SELECT revision.iri AS revision, revision.record, version.record AS version_record
FROM revision JOIN version ON version.iri = revision.version
WHERE revision.record <> version.record;
