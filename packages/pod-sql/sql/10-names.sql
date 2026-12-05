-- Names for what the rules read most. Each is a view of one or two statements: it stores nothing.

-- A revision and the record it is a revision of.
CREATE VIEW revision_of AS
SELECT s AS revision, o AS record FROM statement WHERE p = 'cascade:revisionOf';

-- A thing a person said: it is attributed to an agent the pod types as a person.
CREATE VIEW said_by_person AS
SELECT DISTINCT said.s AS thing
FROM statement said
JOIN statement agent ON agent.s = said.o AND agent.p = 'rdf:type' AND agent.o = 'prov:Person'
WHERE said.p = 'prov:wasAttributedTo';

-- A thing taken back: a retraction names it, or a judgment that is not itself retracted replaces it.
CREATE VIEW undone AS
SELECT o AS thing FROM statement WHERE p = 'prov:invalidated'
UNION
SELECT replaces.o
FROM statement replaces
WHERE replaces.p = 'dct:replaces'
  AND replaces.s NOT IN (SELECT o FROM statement WHERE p = 'prov:invalidated');

-- A judgment and each thing it names.
CREATE VIEW member_of AS
SELECT s AS judgment, o AS member FROM statement WHERE p = 'prov:hadMember';

-- The kinds of record: the one place that says which types are records and, for each, the word for it, whether its
-- status comes only from documents, and the properties that hold a version's name and date. A medication's date is
-- its start of use, else the day its prescription was written; a dispense's the time it was handed over, else the
-- time it was prepared.
CREATE TABLE record_kind (
  type TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status_only_from_documents INTEGER NOT NULL,
  name_property TEXT,
  date_property TEXT,
  fallback_date_property TEXT
) STRICT, WITHOUT ROWID;
INSERT INTO record_kind VALUES
  ('cascade:AllergyOrIntolerance', 'Allergy', 1, 'cascade:allergenName', NULL, NULL),
  ('cascade:ProblemOrDiagnosis', 'Condition', 0, 'cascade:conditionName', 'cascade:onsetDate', NULL),
  ('cascade:Vaccination', 'Immunization', 0, 'cascade:vaccineName', 'cascade:vaccinationOccurrenceTime', NULL),
  ('cascade:MedicalProcedure', 'Procedure', 0, 'cascade:procedureName', 'cascade:procedureDate', NULL),
  ('cascade:PrescribedOrReportedMedication', 'Medication', 0, 'cascade:drugName', 'cascade:medicationUseStartDate', 'cascade:prescriptionWrittenDate'),
  ('cascade:LaboratoryTestResult', 'Lab result', 0, 'cascade:testName', 'cascade:resultClinicallyRelevantTime', NULL),
  ('cascade:Observation', 'Observation', 0, 'cascade:testName', 'cascade:resultClinicallyRelevantTime', NULL),
  ('cascade:GeneticVariantFinding', 'Variant', 0, 'cascade:hgvsCodingDnaExpression', NULL, NULL),
  ('cascade:VariantInterpretation', 'Variant interpretation', 0, NULL, 'cascade:variantInterpretationDate', NULL),
  ('cascade:DiagnosticReport', 'Report', 0, 'cascade:reportName', 'cascade:reportEffectiveTime', NULL),
  ('cascade:ClinicalNoteOrDocument', 'Note or document', 0, 'cascade:noteOrDocumentTypeName', 'cascade:noteOrDocumentDate', NULL),
  ('cascade:MedicationDispense', 'Medication dispense', 0, 'cascade:drugName', 'cascade:dispenseHandedOverTime', 'cascade:dispensePreparedTime');

-- A record: a thing of one of those types that the pod holds a revision or a version of.
CREATE TABLE record (
  record TEXT NOT NULL,
  kind TEXT NOT NULL,
  status_only_from_documents INTEGER NOT NULL,
  PRIMARY KEY (record, kind)
) STRICT, WITHOUT ROWID;

CREATE VIEW record_worked_out AS
SELECT type.s AS record, record_kind.kind, record_kind.status_only_from_documents
FROM record_kind
JOIN statement type ON type.p = 'rdf:type' AND type.o = record_kind.type
WHERE type.s IN (SELECT o FROM statement WHERE p = 'cascade:revisionOf')
   OR type.s IN (SELECT o FROM statement WHERE p = 'prov:specializationOf');

-- A version's name, by the property its record's kind names.
CREATE VIEW version_name AS
SELECT version.s AS version, name.o AS name, name.o_type, name.o_lang
FROM record_kind
JOIN statement type ON type.p = 'rdf:type' AND type.o = record_kind.type
JOIN statement version ON version.p = 'prov:specializationOf' AND version.o = type.s
JOIN statement name ON name.s = version.s AND name.p = record_kind.name_property;

-- A version's date, by the property its record's kind names, else by the kind's second property.
CREATE VIEW version_date AS
SELECT version.s AS version, date.o AS date, date.o_type, date.o_instant
FROM record_kind
JOIN statement type ON type.p = 'rdf:type' AND type.o = record_kind.type
JOIN statement version ON version.p = 'prov:specializationOf' AND version.o = type.s
JOIN statement date ON date.s = version.s AND date.p = record_kind.date_property
UNION
SELECT version.s, date.o, date.o_type, date.o_instant
FROM record_kind
JOIN statement type ON type.p = 'rdf:type' AND type.o = record_kind.type
JOIN statement version ON version.p = 'prov:specializationOf' AND version.o = type.s
JOIN statement date ON date.s = version.s AND date.p = record_kind.fallback_date_property
WHERE NOT EXISTS (SELECT 1 FROM statement WHERE s = version.s AND p = record_kind.date_property);
