-- Which records are left out of every view and why, who each record is about, and which records make one entry.

-- The statuses by which a source marks a record wrong, each with the reason it gives; `kind` is null for every kind.
CREATE TABLE left_out_status (
  property TEXT NOT NULL,
  status TEXT NOT NULL,
  kind TEXT,
  reason TEXT NOT NULL
) STRICT;
INSERT INTO left_out_status VALUES
  ('cascade:verificationStatus', 'entered-in-error', NULL, 'cascade:EnteredInErrorAtSource'),
  ('cascade:verificationStatus', 'refuted', 'Allergy', 'cascade:RefutedAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Immunization', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Lab result', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Procedure', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Variant', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Variant interpretation', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Report', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Note or document', 'cascade:EnteredInErrorAtSource'),
  ('cascade:noteOrDocumentContentStatus', 'entered-in-error', 'Note or document', 'cascade:EnteredInErrorAtSource'),
  ('cascade:workflowStatus', 'entered-in-error', 'Medication dispense', 'cascade:EnteredInErrorAtSource');

-- A record is about the subject when its current version names a patient profile a counting About ties to them and
-- no counting NotAbout over it for them outranks, or names the subject directly.
-- A patient profile and each subject a counting About ties it to that no counting NotAbout for them outranks.
CREATE TABLE profile_subject (
  profile TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (profile, subject)
) STRICT, WITHOUT ROWID;

CREATE VIEW profile_subject_worked_out AS
SELECT DISTINCT member_of.member AS profile, subject.o AS subject
FROM counting_verdict about
JOIN member_of ON member_of.judgment = about.judgment
JOIN statement subject ON subject.s = about.judgment AND subject.p = 'cascade:subject'
WHERE about.verdict = 'cascade:About'
  AND NOT EXISTS (
    SELECT 1
    FROM member_of denied
    JOIN counting_verdict denial ON denial.judgment = denied.judgment AND denial.verdict = 'cascade:NotAbout'
    JOIN statement whom ON whom.s = denial.judgment AND whom.p = 'cascade:subject' AND whom.o = subject.o
    WHERE denied.member = member_of.member);

CREATE TABLE record_subject (
  record TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (record, subject)
) STRICT, WITHOUT ROWID;

CREATE VIEW record_subject_worked_out AS
SELECT now.record, profile_subject.subject
FROM current now
JOIN statement patient ON patient.s = now.version AND patient.p = 'cascade:patient'
JOIN profile_subject ON profile_subject.profile = patient.o
UNION
SELECT now.record, patient.o
FROM current now
JOIN statement patient ON patient.s = now.version AND patient.p = 'cascade:patient'
JOIN statement type ON type.s = patient.o AND type.p = 'rdf:type' AND type.o = 'cascade:Subject';

-- A counting About or NotAbout over a profile: for whom, by whom and when.
CREATE VIEW profile_verdict AS
SELECT member_of.member AS profile, judged.judgment, judged.verdict,
       (SELECT o FROM statement WHERE s = judged.judgment AND p = 'cascade:subject') AS subject,
       (SELECT o FROM statement WHERE s = judged.judgment AND p = 'prov:wasAttributedTo') AS maker,
       (SELECT o_instant FROM statement WHERE s = judged.judgment AND p = 'prov:generatedAtTime') AS made
FROM counting_verdict judged
JOIN member_of ON member_of.judgment = judged.judgment
WHERE judged.verdict IN ('cascade:About', 'cascade:NotAbout');

-- A profile a counting NotAbout names. It is judged both ways when a person's About for the same subject stands
-- against it: one no counting NotAbout of the same maker was made after.
CREATE VIEW profile_denied AS
SELECT DISTINCT denial.profile,
       CASE WHEN EXISTS (
         SELECT 1
         FROM profile_verdict opposed
         JOIN profile_verdict against ON against.profile = opposed.profile AND against.subject = opposed.subject
           AND against.verdict = 'cascade:About' AND against.made IS NOT NULL
         WHERE opposed.profile = denial.profile AND opposed.verdict = 'cascade:NotAbout'
           AND against.maker IN (SELECT s FROM statement WHERE p = 'rdf:type' AND o = 'prov:Person')
           AND NOT EXISTS (
             SELECT 1 FROM profile_verdict later
             WHERE later.profile = against.profile AND later.subject = against.subject
               AND later.maker = against.maker AND later.verdict = 'cascade:NotAbout' AND later.made > against.made))
       THEN 'cascade:PatientProfileJudgedBothAboutAndNotAbout'
       ELSE 'cascade:PatientProfileJudgedNotAbout' END AS reason
FROM profile_verdict denial
WHERE denial.verdict = 'cascade:NotAbout';

-- A record left out of every view, the reason, and the judgment or the profile the reason rests on, if any.
CREATE TABLE left_out (
  record TEXT NOT NULL,
  reason TEXT NOT NULL,
  because_of TEXT
) STRICT;
CREATE INDEX left_out_record ON left_out (record);

CREATE VIEW left_out_worked_out AS
-- Its source marks its current version entered in error, or an allergy refuted.
SELECT record.record, left_out_status.reason, NULL AS because_of
FROM record
JOIN current now ON now.record = record.record
JOIN left_out_status ON left_out_status.kind IS NULL OR left_out_status.kind = record.kind
JOIN statement status ON status.s = now.version AND status.p = left_out_status.property
  AND status.o = left_out_status.status AND status.o_type = 'xsd:string'
UNION
-- A counting Erroneous names it.
SELECT member_of.member, 'cascade:JudgedErroneous', judged.judgment
FROM counting_verdict judged
JOIN member_of ON member_of.judgment = judged.judgment
JOIN current now ON now.record = member_of.member
WHERE judged.verdict = 'cascade:Erroneous'
UNION
-- An Erroneous that stands names every revision of it, so it has no current state.
SELECT revision_of.record, 'cascade:JudgedErroneous', wrong.judgment
FROM revision_judged_erroneous wrong
JOIN revision_of ON revision_of.revision = wrong.revision
WHERE revision_of.record NOT IN (SELECT record FROM current)
UNION
-- A counting Erroneous names the import that brought its current revision.
SELECT now.record, 'cascade:ImportJudgedErroneous', judged.judgment
FROM counting_verdict judged
JOIN member_of ON member_of.judgment = judged.judgment
JOIN statement generated ON generated.p = 'prov:wasGeneratedBy' AND generated.o = member_of.member
JOIN current now ON now.revision = generated.s
WHERE judged.verdict = 'cascade:Erroneous'
UNION
-- It is about no one known to be the subject, and a counting NotAbout names the profile its current version names.
SELECT record.record, profile_denied.reason, profile_denied.profile
FROM record
JOIN current now ON now.record = record.record
JOIN statement patient ON patient.s = now.version AND patient.p = 'cascade:patient'
JOIN profile_denied ON profile_denied.profile = patient.o
WHERE record.record NOT IN (SELECT record FROM record_subject)
UNION
-- It is about no one known to be the subject: no counting About claims its profile, or it names no patient.
SELECT record.record,
       CASE WHEN patient.o IS NULL THEN 'cascade:NoPatient' ELSE 'cascade:PatientProfileNotClaimed' END,
       patient.o
FROM record
LEFT JOIN current now ON now.record = record.record
LEFT JOIN statement patient ON patient.s = now.version AND patient.p = 'cascade:patient'
WHERE record.record NOT IN (SELECT record FROM record_subject)
  AND (patient.o IS NULL OR patient.o NOT IN (SELECT profile FROM profile_denied));

-- Everything a chain of currently-same pairs joins, each thing with the least of them. It is the one step worked
-- out in code (src/index.ts), as today's runtime works its entries out in code: following every chain in SQL holds
-- every pair of a group at once, 295,000 rows for one group of 543 lab results.
CREATE TABLE same_group (
  thing TEXT PRIMARY KEY,
  least TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- Records of one kind, not left out, that are currently the same, directly or through each other, make one entry.
-- An entry is named here by its least member.
CREATE TABLE in_entry (
  record TEXT NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (record, entry)
) STRICT, WITHOUT ROWID;
CREATE INDEX in_entry_entry ON in_entry (entry);

CREATE VIEW in_entry_worked_out AS
SELECT record.record,
       MIN(record.record) OVER (PARTITION BY COALESCE(same_group.least, record.record), record.kind) AS entry
FROM record
LEFT JOIN same_group ON same_group.thing = record.record
WHERE NOT EXISTS (SELECT 1 FROM left_out WHERE left_out.record = record.record);
