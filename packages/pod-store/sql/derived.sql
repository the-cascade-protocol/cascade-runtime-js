-- What the store works out from what the files say, kept beside the layout's tables and never written back out. Each
-- table is worked out again only for the records a write touched (src/current.ts, src/entries.ts).

-- A record's current revision, the ladder's pick (the vocabulary's runtime/currency.feature, C2), and its version, the
-- record's current version. A record none of whose revisions is left has no row.
-- Beside them, what the ladder ranks the revision by: when a source was last seen to give its state
-- (cascade:lastObservedAsOf), as written and as an instant, NULL where a person discounted every such time and '' where
-- none was stated; and what that time was read from.
CREATE TABLE IF NOT EXISTS current (
  record           TEXT PRIMARY KEY,
  revision         TEXT NOT NULL,
  version          TEXT NOT NULL,
  observed         TEXT,
  observed_instant TEXT,
  observed_basis   TEXT
) STRICT, WITHOUT ROWID;

-- Each clinical record by the acts that brought it (M1: those that generated a first revision of it, one that follows
-- none), with what can make it the subject's: the patient its current version names, '' for none, and the act that
-- generated its current revision, '' where none did. Records that have all three the same are of one brought_group, so
-- whether the matcher has taken what an act brought is asked of the groups, which are few, and not of each record
-- (src/held.ts). A practitioner's record, which is about no one, and one with no current version are in none. A group no
-- record is left in stays, and says nothing.
CREATE TABLE IF NOT EXISTS brought_group (
  id       INTEGER PRIMARY KEY,
  activity TEXT NOT NULL,
  patient  TEXT NOT NULL,
  import   TEXT NOT NULL,
  UNIQUE (activity, patient, import)
) STRICT;
CREATE TABLE IF NOT EXISTS brought (
  record TEXT NOT NULL,
  grp    INTEGER NOT NULL,
  PRIMARY KEY (record, grp)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS brought_grp ON brought (grp);

-- The entry each record of a clinical kind is in: the records of its kind that are currently the same as it, directly
-- or through each other, named from the least of them (`urn:cascade:entry:` and the SHA-256 of its IRI).
-- `place` is where the record comes among them, newest first (src/entry-rows.ts): 0 for the lead, 1 for the lead of the
-- rest, and so on. `directions_differ` is 1 for a medication whose directions differ from another member's (C6f,
-- src/directions.ts), which `review` names. `passed_over` is 1 for a medicine or a dispense in error while another member
-- is not, which gives the entry nothing of its own (C6, L4). `negative` is 1 for
-- one whose current version makes a negative statement (M26). `says` is the word of cascade:EntryDisagreements the record
-- says, if it says one, and `affirms` 1 for one that makes no negative statement and is no proposal: the two sides of what an
-- entry's records disagree on, which src/disagreements.ts sets against each other on read (C6h). Of a result, `says` is what
-- the record gives beside the value the entry shows (C6i), which may be two words, a space between them.
CREATE TABLE IF NOT EXISTS entry_member (
  record TEXT PRIMARY KEY,
  entry  TEXT NOT NULL,
  place  INTEGER NOT NULL DEFAULT 0,
  directions_differ INTEGER NOT NULL DEFAULT 0,
  passed_over INTEGER NOT NULL DEFAULT 0,
  negative INTEGER NOT NULL DEFAULT 0,
  says TEXT,
  affirms INTEGER NOT NULL DEFAULT 1,
  in_use INTEGER NOT NULL DEFAULT 0,
  -- Of a report of use that gives an end and no status, when the use may run (cascade:mayRunDuring, C6h): its first day and its last
  -- with a stroke between them, the first being ".." where it gives none. None for any other.
  runs TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS entry_member_entry ON entry_member (entry);
CREATE INDEX IF NOT EXISTS entry_member_says ON entry_member (says, record, entry) WHERE says IS NOT NULL;
-- The reports that a medication with none in use may still be taken by, which are few: a read asks which run today (src/disagreements.ts).
CREATE INDEX IF NOT EXISTS entry_member_runs ON entry_member (entry, runs) WHERE runs IS NOT NULL AND in_use = 1;

-- Each medication record's lifecycle (the vocabulary's runtime/lifecycle.feature, L1) and exposure (queries/derivations/
-- medication-exposure-periods.rq), from its own current version: days as xsd:date text, an exposure with no end
-- ongoing when the record is active, a do not take or an active proposal, each day with what it was read from
-- (by skos:notation). A record in no entry has no row; one with no exposure has its lifecycle alone.
CREATE TABLE IF NOT EXISTS medication (
  record         TEXT PRIMARY KEY,
  lifecycle      TEXT NOT NULL,
  exposure_start       TEXT,
  exposure_start_basis TEXT,
  exposure_end         TEXT,
  exposure_end_basis   TEXT,
  ongoing              INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
-- Those a source says are not taken, which an entry with a record in use is set beside on read (src/beside-in-use.ts, C6h).
CREATE INDEX IF NOT EXISTS medication_not_taken ON medication (lifecycle, record) WHERE lifecycle = 'cascade:MedicationNotTaken';
-- So with those stopped or on hold, of another entry of the same medicine.
CREATE INDEX IF NOT EXISTS medication_halted ON medication (record) WHERE lifecycle IN ('cascade:MedicationStopped', 'cascade:MedicationPaused');

-- A judgment taken back: an act invalidated it, or a judgment no act invalidated replaces it.
CREATE VIEW IF NOT EXISTS taken_back AS
SELECT thing AS judgment FROM activity_invalidated
UNION
SELECT replaces.replaced FROM judgment_replaces replaces
WHERE NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = replaces.judgment);

-- The two views below say "taken back" again inline, and each is one SELECT rather than a UNION, so that a query
-- joining one by a judgment's name looks that judgment up by its key instead of working out the view for every
-- judgment the pod holds.

-- A person's judgment that stands, which every lens counts.
CREATE VIEW IF NOT EXISTS persons_judgment AS
SELECT judgment.* FROM judgment
WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
  AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = judgment.iri)
  AND NOT EXISTS (SELECT 1 FROM judgment_replaces replaces WHERE replaces.replaced = judgment.iri
                    AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = replaces.judgment));

-- A judgment that counts under the everyday lens: a person's that stands, or the matcher's that stands and that an
-- assertion nothing invalidated asserts, which no recheck found stale (M7, `matcher_stale`), and whose rule joins its
-- members as they are now (M28, `matcher_unmet`).
--
-- The everyday lens's M7 check, worked out by a recheck just before it (src/matcher.ts): a matcher Same is stale when
-- the current rule list has no row for its rule with the query hash it was asserted with, or when it used a table
-- version the tables revise whose current version does not join its members.
CREATE TABLE IF NOT EXISTS matcher_stale (judgment TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
-- The everyday lens's M28 check, worked out again at each write for the records it touches (src/matcher.ts, `judgeAgain`):
-- a matcher Same one of whose members changed since, or that rests on a condition's number, and whose rule joins its
-- members no longer. Apart from matcher_stale: these lapse in silence, and the review lists those.
CREATE TABLE IF NOT EXISTS matcher_unmet (judgment TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS counting_judgment AS
SELECT judgment.* FROM judgment
WHERE NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = judgment.iri)
  AND NOT EXISTS (SELECT 1 FROM judgment_replaces replaces WHERE replaces.replaced = judgment.iri
                    AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = replaces.judgment))
  AND (EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
       OR (judgment.attributed_to = 'cascade:CascadeMatcher'
           AND EXISTS (SELECT 1 FROM matcher_assertion assertion
                       WHERE assertion.judgment = judgment.iri
                         AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri))
           AND NOT EXISTS (SELECT 1 FROM matcher_stale WHERE matcher_stale.judgment = judgment.iri)
           AND NOT EXISTS (SELECT 1 FROM matcher_unmet WHERE matcher_unmet.judgment = judgment.iri)));

-- The export lens (the vocabulary's queries/lenses/export.rq), stricter, for records sent elsewhere: it counts what the
-- everyday lens counts but a matcher judgment resting on anything other than the same code, or code and date, or code
-- and period, or made with a reference version that is not its series' current one, whether or not the current version
-- joins its members. `export_dropped` holds those, worked out when the lens is read (src/export.ts), and
-- `export_member` the entries the lens makes, as `entry_member` holds the everyday lens's.
CREATE TABLE IF NOT EXISTS export_dropped (judgment TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
CREATE VIEW IF NOT EXISTS export_judgment AS
SELECT judgment.* FROM counting_judgment judgment
WHERE NOT EXISTS (SELECT 1 FROM export_dropped WHERE export_dropped.judgment = judgment.iri);
CREATE TABLE IF NOT EXISTS export_member (
  record TEXT PRIMARY KEY,
  entry  TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS export_member_entry ON export_member (entry);

-- What the matcher looks up (src/matcher.ts): a version's statements, the versions that state one code, and the record
-- a current version is of.
CREATE INDEX IF NOT EXISTS other_subject ON other (subject, predicate);
CREATE INDEX IF NOT EXISTS other_value ON other (predicate, object);
CREATE INDEX IF NOT EXISTS current_version ON current (version);
-- What an entry's row looks up (src/entry-rows.ts): the Befores that place a member's current revision before another.
CREATE INDEX IF NOT EXISTS judgment_earlier_member ON judgment (earlier_member);
-- What a take looks up (src/pod-index.ts, touched): the rows of the files it loaded, by the first of their numbers.
CREATE INDEX IF NOT EXISTS revision_file ON revision (file);
CREATE INDEX IF NOT EXISTS version_file ON version (file);
CREATE INDEX IF NOT EXISTS judgment_file ON judgment (file);
CREATE INDEX IF NOT EXISTS activity_file ON activity (file);
-- What joining records under servers currently the same looks up (src/entries.ts): the records of a source record
-- id, and the documents an organization is custodian of.
CREATE INDEX IF NOT EXISTS record_source_record_id ON record (source_record_id);
CREATE INDEX IF NOT EXISTS activity_association_association ON activity_association (association);
CREATE INDEX IF NOT EXISTS document_activity_activity ON document_activity (activity);

-- The statements of the vocabulary's cascade:NegativeStatements (src/negatives.ts): a version states one when it states
-- the property with the value, or with any value where `value` is '', and is of the class `kind` names, or of any where
-- `kind` is ''. Kept from the vocabulary by the matcher and the index, never from a status code written here.
CREATE TABLE IF NOT EXISTS negative_statement (
  property TEXT NOT NULL,
  value    TEXT NOT NULL,
  kind     TEXT NOT NULL,
  PRIMARY KEY (property, value, kind)
) STRICT, WITHOUT ROWID;

-- What a list shows of each entry, worked out again for the entries whose members a write touched
-- (src/entry-rows.ts). The lead is a member the person entered when the entry holds one, else the member whose current
-- revision ranks first (C6); the status comes from the member that ranks first of those whose current version states
-- one, never from one the person entered for a kind whose status comes only from documents. Ranking: as a record's
-- revisions are (src/current.ts), over the sightings of the members' current revisions pooled.
CREATE TABLE IF NOT EXISTS entry (
  iri         TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  lead        TEXT NOT NULL,
  name        TEXT,
  -- The name as a search reads it (src/entry-rows.ts searchKey): its letters in lower case, in any script.
  name_key    TEXT,
  status      TEXT,
  -- 1 when the member the status comes from says no by a status (a workflow or verification status, or
  -- cascade:statedAbsent): a filter for a status keeps such a negative entry, and no other negative one.
  status_says_no INTEGER NOT NULL DEFAULT 0,
  -- Of a medication, 1 when a list of what is taken now has it (cascade:listedAsTaken, C6h), which a filter for active and
  -- every check of what is taken read, else 0: one that is active, or whose source gave no stop date, unless the records
  -- leave open whether it is taken and the person's newest answer, over it or another entry of the same question
  -- (src/taking-questions.ts), is that they stopped taking it. Of an allergy whose records disagree on whether it is
  -- over, 1 until the person's newest answer is that it is no longer there (cascade:listedAsActive, C6h), then 0; and of such a
  -- condition 1. None for any other entry.
  listed_as_taken INTEGER,
  -- Of a medication that is listed on some days alone, as a JSON array, the times it is (cascade:listedAsTakenDuring, C6h), each as
  -- `entry_member.runs` has it: while a report that gives an end and no status may run, and, where the person said that they stopped
  -- taking it, while another course has the question open again. A read compares them with the day it is (src/today.ts). None for any other.
  listed_while TEXT,
  criticality TEXT,
  -- An allergy's most severe severity (the vocabulary's queries/derivations/top-severities.rq, cascade:topSeverity): the
  -- most severe word any positive member's current version states, on a reaction or for the allergy; none when none does.
  severity    TEXT,
  -- 1 when such a member states a severity code no word ranks (cascade:topSeverityNotRanked), else 0.
  severity_not_ranked INTEGER NOT NULL DEFAULT 0,
  -- 1 when two of a medication's members give directions that differ (C6f; `entry_member` says which), else 0.
  directions_differ INTEGER NOT NULL DEFAULT 0,
  -- The date the entry sorts by: the one stated by the member the ladder ranks first among those that state one (C7).
  date        TEXT,
  -- The date as a UTC instant (src/instant.ts dateKey), which `sort=date` orders by: a year or a month reads as its first
  -- day, a value with no zone as if in UTC; none for a date that is no date.
  date_key    TEXT,
  -- What the date is (the notation of a cascade:DisplayDateBases), for a kind whose date may be more than one thing.
  date_basis  TEXT,
  -- The member the date comes from (date-sources.rq's cascade:dateFrom).
  date_from   TEXT,
  -- The member the status comes from, and its abatement date, for a condition.
  status_from TEXT,
  abatement   TEXT,
  -- The member a result's value, unit, range and status are from, where its lead states no value and this one does
  -- (cascade:valueFrom, C6g); none where they are the lead's.
  value_from   TEXT,
  -- 1 when the lead states a value it says was not observed and another member does not say no: the entry has no value, no
  -- range, and none of the lead's fields of its value, else 0.
  value_not_observed INTEGER NOT NULL DEFAULT 0,
  -- What that member's current version states of a result, as the lab results view gives it (src/entry-rows.ts): its value
  -- and unit; and, as a JSON list, the interpretation codes the entry shows (cascade:showsFlag, C6i).
  result_value TEXT,
  result_unit  TEXT,
  result_flag  TEXT,
  -- As a JSON list, the words its sources gave for a flag that say more than its codes (cascade:showsFlagWords, C6i), as
  -- written. None where no member whose words the entry shows gave any.
  result_flag_words TEXT,
  -- As a JSON list, each component of it that its source flagged other than normal (cascade:showsFlaggedComponent, C6i), as
  -- `FlaggedPart` of src/entry-rows.ts has it: its name, its codes, its own value and unit, and its flags. None for a result
  -- with no such component.
  result_components TEXT,
  -- Why it has no value, as a JSON list of `NoValueReason` of src/entry-rows.ts: the reasons its source gave, by a code or in
  -- words, for the whole and for each component with none, of the one member the value would be from (C6g). None where that
  -- member gave none.
  result_reasons TEXT,
  -- A lab result's row range (the vocabulary's queries/derivations/row-ranges.rq, C6c): the one range of the current
  -- version the value is from that is normal for everyone, when it states exactly one: its node (cascade:rowRange), its text, and each
  -- bound's written value and unit (as written, else UCUM). None for a bound or a text it states none of, for a version
  -- that states none or more than one such range, and for any other kind.
  range_node      TEXT,
  range_text      TEXT,
  range_low       TEXT,
  range_low_unit  TEXT,
  range_high      TEXT,
  range_high_unit TEXT,
  -- How many ranges the version states (cascade:rangeCount), only when the row has no range of its own and the version states some.
  range_count     INTEGER,
  sources     INTEGER NOT NULL,
  -- 1 when a person's answer to "are you taking this?" stands over any member (src/taking-answers.ts), else 0: what the
  -- `answered` filter of `entries` and `counts` reads, so that it is a column and not a lookup per entry.
  answered    INTEGER NOT NULL DEFAULT 0,
  -- 1 when every member's current revision was written by a person's entry session, else 0: a cascade:HandEntrySession with
  -- a prov:Person among its associations, in cascade:AuthorRole or cascade:EntererRole, so not one a model filed in its own
  -- name. The `entered` filter of `entries` and `counts`.
  entered     INTEGER NOT NULL DEFAULT 0,
  -- 1 when the lead's current version states a text of more than spaces (cascade:narrativeText): the `hasText` filter.
  has_text    INTEGER NOT NULL DEFAULT 0,
  -- 1 when an allergy's lead states the none-known term (src/entry-rows.ts): the `noneKnown` filter.
  none_known  INTEGER NOT NULL DEFAULT 0,
  -- 1 when no member's current version is positive: each states a negative statement of the vocabulary's
  -- cascade:NegativeStatements (`negative_statement`), or is a medication request that is a proposal only (cascade:
  -- medicationRequestIntent). What `counts`, and `entries` under a status filter, leave out unless asked for (src/calls.ts).
  negative    INTEGER NOT NULL DEFAULT 0,
  -- 1 when the lead's current version states cascade:supplement true: the `supplement` of a medication's row and the
  -- `notSupplement` filter.
  supplement  INTEGER NOT NULL DEFAULT 0,
  -- 1 when a member's current version states cascade:subpotent true: the `subpotent` of a vaccination's row.
  subpotent   INTEGER NOT NULL DEFAULT 0,
  -- What the entry's codes, and a result's value, say it is (src/entry-classes.ts): a report's `ecg`, `imaging` or
  -- `pathology`, a note's `ecg`, `imaging` or `questionnaire`, a lab result's own `ecg`, `pathology-section`, `questionnaire`,
  -- `question` or `text`; none for any other. The `class` filter and the `class` of a row read it (src/calls.ts), a lab
  -- result's with the ECG or pathology report that names it, a report's with the pathology report's section it names.
  class       TEXT,
  -- 1 for a report whose own category says pathology (src/entry-classes.ts): the results it names are its sections, whatever
  -- their codes. A report classed so by its code alone makes no result a section.
  pathology_category INTEGER NOT NULL DEFAULT 0,
  -- The test key of a lab result or an observation (the vocabulary's runtime/currency.feature, C10; src/test-key.ts), from
  -- its lead's current version; none for one that has no key, and for any other kind: the `test` of `entries`.
  test        TEXT,
  -- Whether a lab result or an observation is a laboratory's (C11; src/laboratory.ts): `stated`, `by-table`, `no` or
  -- `unknown`, the first of `stated`, `by-table`, `unknown`, `no` any member's current version answers, with the version of
  -- the table it was read from; none for any other kind. Worked out again when the pod's table changes, never written to a file.
  laboratory       TEXT,
  laboratory_table TEXT
) STRICT, WITHOUT ROWID;
-- The current code classes versions, and how many of their rows, the answers above were worked out under.
CREATE TABLE IF NOT EXISTS laboratory_basis (basis TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
-- A page of entries is ordered by the same expressions (src/calls.ts), a name or date none states reading as '': by the
-- sort's own key, then the other of date and name, then the entry's name (its iri), so that every order is total and the
-- page comes from the index with no sort of its own.
CREATE INDEX IF NOT EXISTS entry_kind_name ON entry (kind, COALESCE(name, ''), COALESCE(date_key, ''), iri);
CREATE INDEX IF NOT EXISTS entry_kind_date ON entry (kind, COALESCE(date_key, ''), COALESCE(name, ''), iri);
-- The medications not among those taken now, of which a person's answer left some out (src/entry-rows.ts, C6h).
CREATE INDEX IF NOT EXISTS entry_not_listed ON entry (iri) WHERE listed_as_taken = 0;
-- The medications listed on some days alone, which are few and which an answer may change (src/entry-rows.ts).
CREATE INDEX IF NOT EXISTS entry_listed_while ON entry (iri) WHERE listed_while IS NOT NULL;
-- The sort `["unanswered", "date"]`: those no answer stands over (1 - answered) apart from the others, then by date.
CREATE INDEX IF NOT EXISTS entry_kind_unanswered_date ON entry (kind, 1 - answered, COALESCE(date_key, ''), COALESCE(name, ''), iri);
-- The lab results are listed by their answer, whichever kind they are stored as (src/laboratory.ts, LAB_LISTED).
CREATE INDEX IF NOT EXISTS entry_lab_name ON entry (COALESCE(name, ''), COALESCE(date_key, ''), iri) WHERE laboratory <> 'no';
CREATE INDEX IF NOT EXISTS entry_lab_date ON entry (COALESCE(date_key, ''), COALESCE(name, ''), iri) WHERE laboratory <> 'no';
CREATE INDEX IF NOT EXISTS entry_observation_name ON entry (COALESCE(name, ''), COALESCE(date_key, ''), iri) WHERE laboratory IN ('no', 'unknown');
CREATE INDEX IF NOT EXISTS entry_observation_date ON entry (COALESCE(date_key, ''), COALESCE(name, ''), iri) WHERE laboratory IN ('no', 'unknown');
-- A test's results, a lab result's history, in the date sort's order: the series alone, however many other tests the pod has.
CREATE INDEX IF NOT EXISTS entry_lab_test ON entry (test, COALESCE(date_key, ''), COALESCE(name, ''), iri) WHERE laboratory <> 'no';

-- A clinical record a person's naming of its import makes the subject's (the vocabulary's cascade:ImportedFor, the third
-- branch of queries/derivations/subjects.rq, M2c): a counting ImportedFor names for a subject the act that brought its
-- current revision, and its current version names no patient, or a patient profile the pod holds no revision of and no
-- counting NotAbout names for that subject: a profile any import brought is answered by About alone. Worked out at read
-- time from the judgments standing now, so a retraction or a naming that replaces it leaves nothing behind.
CREATE VIEW IF NOT EXISTS imported_for AS
SELECT current.record, named.about AS subject, named.iri AS judgment FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
  -- A practitioner's record is about no one's health: no naming of its import makes it the subject's (subjects.rq).
  AND record_kind.class <> 'cascade:HealthcarePractitioner'
JOIN revision_activity brought ON brought.revision = current.revision
JOIN judgment_member member ON member.member = brought.activity
JOIN counting_judgment named ON named.iri = member.judgment AND named.verdict = 'cascade:ImportedFor'
JOIN version ON version.iri = current.version
WHERE named.about IS NOT NULL
  AND (version.patient IS NULL
       OR (NOT EXISTS (SELECT 1 FROM revision held WHERE held.record = version.patient)
           AND NOT EXISTS (SELECT 1 FROM judgment_member denied
                           JOIN counting_judgment not_about ON not_about.iri = denied.judgment
                             AND not_about.verdict = 'cascade:NotAbout'
                           WHERE denied.member = version.patient AND not_about.about IS named.about)));

-- A clinical record left out of every entry (the vocabulary's queries/derivations/excluded-*.rq), which `Entries` puts
-- in none, with the reason, in the vocabulary's terms, and what it is left out because of: one with no current version,
-- for naming no patient, and because of each person's standing Erroneous that names one of its revisions; one
-- whose current version its source marks entered in error; one a counting Erroneous names, or
-- whose current revision an import brought that a counting Erroneous names, because of that judgment; one whose current
-- version names no patient; and one whose current version names a patient not known to be the subject, because of that
-- profile: held back when a counting NotAbout names it and a person's standing About for the same subject is against it
-- (no counting NotAbout of that About's maker for that subject made after it), judged not about the subject when a counting NotAbout names it
-- otherwise, and not claimed when none names it. A patient is known to be the subject when it is a subject itself or a
-- counting About ties it to a subject with no counting NotAbout over it for them; and none of this holds of a record
-- `imported_for` makes the subject's.
CREATE VIEW IF NOT EXISTS left_out_otherwise AS
SELECT record.iri AS record, 'cascade:NoPatient' AS reason, NULL AS because FROM record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
  AND record_kind.class <> 'cascade:HealthcarePractitioner'
WHERE NOT EXISTS (SELECT 1 FROM current WHERE current.record = record.iri)
  AND (EXISTS (SELECT 1 FROM revision WHERE revision.record = record.iri)
       OR EXISTS (SELECT 1 FROM version WHERE version.record = record.iri))
UNION ALL
SELECT revision.record, 'cascade:JudgedErroneous', judgment.iri FROM persons_judgment judgment
JOIN judgment_member member ON member.judgment = judgment.iri
JOIN revision ON revision.iri = member.member
WHERE judgment.verdict = 'cascade:Erroneous'
  AND NOT EXISTS (SELECT 1 FROM current WHERE current.record = revision.record)
UNION ALL
SELECT current.record,
       'cascade:EnteredInErrorAtSource',
       NULL
FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind
JOIN other said ON said.subject = current.version
WHERE (said.predicate = 'cascade:verificationStatus' AND said.object = 'entered-in-error')
   OR (said.predicate = 'cascade:workflowStatus' AND said.object = 'entered-in-error'
       AND record_kind.kind_word IN ('Immunization', 'Lab result', 'Observation', 'Procedure', 'Variant',
                                     'Variant interpretation', 'Report', 'Note or document', 'Medication dispense',
                                     'Specimen', 'Visit'))
   OR (said.predicate = 'cascade:noteOrDocumentContentStatus' AND said.object = 'entered-in-error'
       AND record_kind.kind_word = 'Note or document')
   OR (said.predicate = 'cascade:familyHistoryStatus' AND said.object = 'entered-in-error'
       AND record_kind.kind_word = 'Family history')
UNION ALL
SELECT member.member, 'cascade:JudgedErroneous', judgment.iri FROM judgment_member member
JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'
JOIN current ON current.record = member.member
UNION ALL
SELECT current.record, 'cascade:ImportJudgedErroneous', judgment.iri FROM current
JOIN revision_activity brought ON brought.revision = current.revision
JOIN judgment_member member ON member.member = brought.activity
JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'
UNION ALL
SELECT current.record,
       CASE
         WHEN version.patient IS NULL THEN 'cascade:NoPatient'
         WHEN NOT EXISTS (SELECT 1 FROM judgment_member denied
                          JOIN counting_judgment not_about ON not_about.iri = denied.judgment
                            AND not_about.verdict = 'cascade:NotAbout'
                          WHERE denied.member = version.patient) THEN 'cascade:PatientProfileNotClaimed'
         WHEN EXISTS (SELECT 1 FROM judgment_member denied
                      JOIN counting_judgment not_about ON not_about.iri = denied.judgment
                        AND not_about.verdict = 'cascade:NotAbout'
                      JOIN judgment_member claimed ON claimed.member = denied.member
                      JOIN persons_judgment about ON about.iri = claimed.judgment AND about.verdict = 'cascade:About'
                        AND about.about IS not_about.about
                      WHERE denied.member = version.patient
                        AND NOT EXISTS (SELECT 1 FROM judgment_member again
                                        JOIN counting_judgment later ON later.iri = again.judgment
                                          AND later.verdict = 'cascade:NotAbout'
                                        WHERE again.member = version.patient
                                          AND later.attributed_to = about.attributed_to
                                          AND later.about IS about.about
                                          AND later.generated_at_instant > coalesce(about.generated_at_instant, '')))
           THEN 'cascade:PatientProfileJudgedBothAboutAndNotAbout'
         ELSE 'cascade:PatientProfileJudgedNotAbout'
       END,
       version.patient
FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
  AND record_kind.class <> 'cascade:HealthcarePractitioner'
JOIN version ON version.iri = current.version
WHERE (version.patient IS NULL
       OR NOT EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = version.patient AND is_a.class = 'cascade:Subject'))
  AND NOT EXISTS (
    SELECT 1 FROM judgment_member member
    JOIN counting_judgment about ON about.iri = member.judgment AND about.verdict = 'cascade:About'
    WHERE member.member = version.patient
      AND NOT EXISTS (
        SELECT 1 FROM judgment_member denied
        JOIN counting_judgment not_about ON not_about.iri = denied.judgment AND not_about.verdict = 'cascade:NotAbout'
        WHERE denied.member = version.patient AND not_about.about IS about.about))
  AND NOT EXISTS (SELECT 1 FROM imported_for WHERE imported_for.record = current.record);
CREATE INDEX IF NOT EXISTS version_patient ON version (patient);
-- The links that name who took part (cascade:HealthcareParticipant nodes), each by its property.
CREATE VIEW IF NOT EXISTS participation_link (predicate) AS VALUES
  ('cascade:performer'), ('cascade:resultPerformer'), ('cascade:reportIssuer'),
  ('cascade:resultsInterpreter'), ('cascade:requester'), ('cascade:intendedPerformer'),
  ('cascade:intendedDispenser'), ('cascade:recorder'), ('cascade:asserter'),
  ('cascade:informationSource'), ('cascade:author'), ('cascade:authenticator'),
  ('cascade:custodian'), ('cascade:medicationReceiver'), ('cascade:substitutionResponsibleParty'),
  ('cascade:manufacturer'), ('cascade:generalPractitioner'), ('cascade:encounterParticipant'),
  ('cascade:legalAuthenticator'), ('cascade:dataEnterer'), ('cascade:intendedRecipient'),
  ('cascade:documentedServicePerformer');
-- The practitioners something kept names as a participant (queries/derivations/excluded-as-named-by-no-record.rq): a
-- record not left out otherwise, by its current version, its dispense request or its substitution; a profile of the
-- subject, by its current version; or the header of a source document a record not left out was read from, a
-- practitioner's own record not counted. It goes from the participant links out, so it costs what the pod's links
-- cost, once, however many practitioners ask.
CREATE VIEW IF NOT EXISTS named_practitioner AS
WITH
  named (holder, practitioner) AS MATERIALIZED (
    SELECT link.subject, who.object FROM other link INDEXED BY other_value
    CROSS JOIN other who INDEXED BY other_subject ON who.subject = link.object
      AND who.predicate = 'cascade:participantPractitioner'
    WHERE link.predicate IN (SELECT predicate FROM participation_link)),
  holding (holder, practitioner) AS MATERIALIZED (
    SELECT holder, practitioner FROM named
    UNION
    SELECT link.subject, named.practitioner FROM named
    CROSS JOIN other link INDEXED BY other_value
      ON link.predicate IN ('cascade:dispenseRequest', 'cascade:dispensedSubstitution') AND link.object = named.holder),
  gone (record) AS MATERIALIZED (SELECT record FROM left_out_otherwise WHERE record IS NOT NULL)
SELECT holding.practitioner FROM holding
  CROSS JOIN current ON current.version = holding.holder
  CROSS JOIN record ON record.iri = current.record
  JOIN record_kind ON record_kind.class = record.kind AND record_kind.kind_word IS NOT NULL
  WHERE current.record NOT IN gone
UNION
SELECT holding.practitioner FROM holding
  CROSS JOIN current ON current.version = holding.holder
  CROSS JOIN record ON record.iri = current.record AND record.kind = 'cascade:PatientProfile'
  CROSS JOIN judgment_member member ON member.member = current.record
  CROSS JOIN counting_judgment about ON about.iri = member.judgment AND about.verdict = 'cascade:About'
    AND about.about IS NOT NULL
  WHERE current.record NOT IN gone
    AND NOT EXISTS (
      SELECT 1 FROM judgment_member denied
      JOIN counting_judgment not_about ON not_about.iri = denied.judgment AND not_about.verdict = 'cascade:NotAbout'
      WHERE denied.member = current.record AND not_about.about IS about.about)
UNION
SELECT holding.practitioner FROM holding
  CROSS JOIN revision_document came ON came.document = holding.holder
  CROSS JOIN revision ON revision.iri = came.revision
  CROSS JOIN record ON record.iri = revision.record AND record.kind <> 'cascade:HealthcarePractitioner'
  JOIN record_kind ON record_kind.class = record.kind AND record_kind.kind_word IS NOT NULL
  WHERE revision.record NOT IN gone;
-- And a practitioner's record nothing kept names, whatever else it is left out for.
CREATE VIEW IF NOT EXISTS left_out AS
SELECT record, reason, because FROM left_out_otherwise
UNION ALL
SELECT record.iri, 'cascade:NamedByNoKeptRecord', NULL FROM record
WHERE record.kind = 'cascade:HealthcarePractitioner'
  AND (EXISTS (SELECT 1 FROM revision WHERE revision.record = record.iri)
       OR EXISTS (SELECT 1 FROM version WHERE version.record = record.iri))
  AND record.iri NOT IN (SELECT practitioner FROM named_practitioner);
-- A record whose current version names no patient, or a patient not known to be the subject, and that no naming of its
-- import makes the subject's (left_out's last reason, the vocabulary's queries/derivations/subjects.rq): the matcher
-- takes none of them, nor compares one (M2, M2a, M2c).
CREATE VIEW IF NOT EXISTS not_the_subjects AS
SELECT current.record FROM current
JOIN version ON version.iri = current.version
WHERE (version.patient IS NULL
       OR NOT EXISTS (SELECT 1 FROM is_a WHERE is_a.subject = version.patient AND is_a.class = 'cascade:Subject'))
  AND NOT EXISTS (
    SELECT 1 FROM judgment_member member
    JOIN counting_judgment about ON about.iri = member.judgment AND about.verdict = 'cascade:About'
    WHERE member.member = version.patient
      AND NOT EXISTS (
        SELECT 1 FROM judgment_member denied
        JOIN counting_judgment not_about ON not_about.iri = denied.judgment AND not_about.verdict = 'cascade:NotAbout'
        WHERE denied.member = version.patient AND not_about.about IS about.about))
  AND NOT EXISTS (SELECT 1 FROM imported_for WHERE imported_for.record = current.record);

-- What each short reference of the vocabulary's runtime/short-references.feature points at: the thing's kind word, the
-- marker its kind takes ('' for none), the id worked out from its name (src/short-references.ts), and what it is: a
-- record, a version, an entry, a document, a judgment, an annotation, a person, a patient profile or a revision. The
-- ids are compared as bytes, so a reference in capitals finds nothing. Kept as the rows it is worked out from are: a take adds the things of the files
-- it loads, and an entry's row is put and dropped with the entry's. A thing's own reference is found by the id its name
-- gives and the rows of that id, which are few.
CREATE TABLE IF NOT EXISTS short_reference (
  id     TEXT NOT NULL,
  kind   TEXT NOT NULL,
  marker TEXT NOT NULL,
  iri    TEXT NOT NULL,
  what   TEXT NOT NULL,
  PRIMARY KEY (id, kind, marker, iri)
) STRICT, WITHOUT ROWID;
-- What a take looks up for the records and documents it loaded (src/short-references.ts).
CREATE INDEX IF NOT EXISTS record_file ON record (file);
CREATE INDEX IF NOT EXISTS document_file ON document (file);

-- The fault of two things of one kind, and of one marker where the kind has one, sharing an id (R6): neither of their
-- references points at anything. Nothing is refused: the name a source gave a thing is fixed.
CREATE VIEW IF NOT EXISTS reference_clash AS
SELECT kind, marker, id, group_concat(iri, ' ') AS names FROM short_reference
GROUP BY kind, marker, id HAVING count(*) > 1;
