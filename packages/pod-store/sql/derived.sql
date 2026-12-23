-- What the store works out from what the files say, kept beside the layout's tables and never written back out. Each
-- table is worked out again only for the records a write touched (src/current.ts, src/entries.ts).

-- A record's current revision, the ladder's pick (the vocabulary's runtime/currency.feature, C2), and its version, the
-- record's current version. A record none of whose revisions is left has no row.
CREATE TABLE IF NOT EXISTS current (
  record   TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  version  TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- The entry each record of a clinical kind is in: the records of its kind that are currently the same as it, directly
-- or through each other, named from the least of them (`urn:cascade:entry:` and the SHA-256 of its IRI).
CREATE TABLE IF NOT EXISTS entry_member (
  record TEXT PRIMARY KEY,
  entry  TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS entry_member_entry ON entry_member (entry);

-- Each medication record's lifecycle (the vocabulary's runtime/lifecycle.feature, L1) and exposure (queries/derivations/
-- medication-exposure-periods.rq), from its own current version: days as xsd:date text, an exposure with no end
-- ongoing when the record is active. A record in no entry has no row; one with no exposure has its lifecycle alone.
CREATE TABLE IF NOT EXISTS medication (
  record         TEXT PRIMARY KEY,
  lifecycle      TEXT NOT NULL,
  exposure_start TEXT,
  exposure_end   TEXT,
  ongoing        INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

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
-- assertion nothing invalidated asserts, and which no recheck found stale (M7, `matcher_stale`).
--
-- The everyday lens's M7 check, worked out by a recheck just before it (src/matcher.ts): a matcher Same is stale when
-- the current rule list has no row for its rule with the query hash it was asserted with, or when it used a table
-- version the tables revise whose current version does not join its members.
CREATE TABLE IF NOT EXISTS matcher_stale (judgment TEXT PRIMARY KEY) STRICT, WITHOUT ROWID;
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
           AND NOT EXISTS (SELECT 1 FROM matcher_stale WHERE matcher_stale.judgment = judgment.iri)));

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
-- What the ladder and an entry's row look up (src/current.ts, src/entry-rows.ts): the Befores that name a state.
CREATE INDEX IF NOT EXISTS judgment_earlier_state ON judgment (earlier_state);
CREATE INDEX IF NOT EXISTS judgment_later_state ON judgment (later_state);
-- A revision by its record and version: the revisions that hold a state.
CREATE INDEX IF NOT EXISTS revision_record_version ON revision (record, version);

-- Each revision that holds a state a person's judgment names (the vocabulary's queries/derivations/
-- revision-judgments.rq): a revision of the state's record at the version the state's document states for it
-- (cascade:statesVersion, A11), whichever import wrote the revision.
CREATE VIEW IF NOT EXISTS state_revision AS
SELECT state.iri AS state, revision.iri AS revision, revision.record, revision.version FROM state
JOIN document_states_version said ON said.document = state.document
JOIN revision ON revision.record = state.record AND revision.version = said.version;
-- What a take looks up (src/pod-index.ts, touched): the rows of the files it loaded, by the first of their numbers.
CREATE INDEX IF NOT EXISTS revision_file ON revision (file);
CREATE INDEX IF NOT EXISTS version_file ON version (file);
CREATE INDEX IF NOT EXISTS judgment_file ON judgment (file);
CREATE INDEX IF NOT EXISTS activity_file ON activity (file);
CREATE INDEX IF NOT EXISTS document_states_version_file ON document_states_version (file);
-- What the take's reach of a stated version asks (src/pod-index.ts): whether a state names a document.
CREATE INDEX IF NOT EXISTS state_document ON state (document);
-- What joining records under servers currently the same looks up (src/entries.ts): the records of a source record
-- id, and the documents an organization is custodian of.
CREATE INDEX IF NOT EXISTS record_source_record_id ON record (source_record_id);
CREATE INDEX IF NOT EXISTS activity_association_association ON activity_association (association);
CREATE INDEX IF NOT EXISTS document_activity_activity ON document_activity (activity);

-- What a list shows of each entry, worked out again for the entries whose members a write touched
-- (src/entry-rows.ts). The lead is a member the person entered when the entry holds one, else the member whose current
-- revision ranks first (C6); the status comes from the member that ranks first of those whose current version states
-- one, never from one the person entered for a kind whose status comes only from documents. Ranking: the latest
-- source change time, with those carrying none; then the greatest observation time; then the least IRI. Not yet here:
-- a Before between members, and ClockDiscounted, in the ranking.
CREATE TABLE IF NOT EXISTS entry (
  iri         TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  lead        TEXT NOT NULL,
  name        TEXT,
  -- The name as a search reads it (src/entry-rows.ts searchKey): its letters in lower case, in any script.
  name_key    TEXT,
  status      TEXT,
  criticality TEXT,
  -- The date the entry sorts by: the one stated by the member the ladder ranks first among those that state one (C7).
  date        TEXT,
  -- The date as a UTC instant (src/instant.ts dateKey), which `sort=date` orders by: a year or a month reads as its first
  -- day, a value with no zone as if in UTC; none for a date that is no date.
  date_key    TEXT,
  -- The member the date comes from (date-sources.rq's cascade:dateFrom).
  date_from   TEXT,
  -- The member the status comes from, and its abatement date, for a condition.
  status_from TEXT,
  abatement   TEXT,
  -- What the lead's current version states of a result, as the lab results view gives it (src/entry-rows.ts): its value
  -- and unit, and its interpretation codes as a JSON list; none for a lead that states none.
  result_value TEXT,
  result_unit  TEXT,
  result_flag  TEXT,
  -- A lab result's reference range, as the lab results view gives it: each bound's written value and its unit (as written,
  -- else UCUM), from the lead's current version; none for a bound it states none of, and for any other kind.
  range_low       TEXT,
  range_low_unit  TEXT,
  range_high      TEXT,
  range_high_unit TEXT,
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
  -- 1 when an allergy's name says none were known (src/entry-classes.ts): the `noneKnown` filter.
  none_known  INTEGER NOT NULL DEFAULT 0,
  -- 1 when the lead's current version states cascade:supplement true: the `supplement` of a medication's row and the
  -- `notSupplement` filter.
  supplement  INTEGER NOT NULL DEFAULT 0,
  -- What the entry's codes, and a result's value, say it is (src/entry-classes.ts): a report's `ecg`, `imaging` or
  -- `pathology`, a note's `ecg`, `imaging` or `questionnaire`, a lab result's own `ecg`, `pathology-section`, `questionnaire`,
  -- `question` or `text`; none for any other. The `class` filter and the `class` of a row read it (src/calls.ts), a lab
  -- result's with the ECG report that names it, a report's with the pathology report's section it names.
  class       TEXT,
  -- A lab result's test key (the vocabulary's runtime/currency.feature, C10; src/test-key.ts), from its lead's current
  -- version; none for one that has no key, and for any other kind: the `test` of its row and of `entries`.
  test        TEXT
) STRICT, WITHOUT ROWID;
-- A page of entries is ordered by the same expressions (src/calls.ts), a name or date none states reading as '': by the
-- sort's own key, then the other of date and name, then the entry's name (its iri), so that every order is total and the
-- page comes from the index with no sort of its own.
CREATE INDEX IF NOT EXISTS entry_kind_name ON entry (kind, COALESCE(name, ''), COALESCE(date_key, ''), iri);
CREATE INDEX IF NOT EXISTS entry_kind_date ON entry (kind, COALESCE(date_key, ''), COALESCE(name, ''), iri);
-- The sort `["unanswered", "date"]`: those no answer stands over (1 - answered) apart from the others, then by date.
CREATE INDEX IF NOT EXISTS entry_kind_unanswered_date ON entry (kind, 1 - answered, COALESCE(date_key, ''), COALESCE(name, ''), iri);
-- A test's results, a lab result's history, in the date sort's order: the series alone, however many other tests the pod has.
CREATE INDEX IF NOT EXISTS entry_kind_test ON entry (kind, test, COALESCE(date_key, ''), COALESCE(name, ''), iri);

-- A clinical record a person's naming of its files makes the subject's (the vocabulary's cascade:ImportedFor, the third
-- branch of queries/derivations/subjects.rq, M2c): a counting ImportedFor names for a subject a kept document that
-- states its current version (cascade:statesVersion), and its current version names no patient, or a patient profile the
-- pod holds no revision of and no counting NotAbout names for that subject: a profile any document gave is answered by
-- About alone. Worked out at read time from the judgments standing now, so a retraction or a naming that replaces it
-- leaves nothing behind.
CREATE VIEW IF NOT EXISTS imported_for AS
SELECT current.record, named.about AS subject, named.iri AS judgment FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
JOIN document_states_version said ON said.version = current.version
JOIN judgment_member member ON member.member = said.document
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
-- for naming no patient, and because of each person's standing Erroneous that names a state one of its revisions
-- holds; one whose current version its source marks entered in error, or an allergy refuted; one a counting Erroneous
-- names and names no state of, because of that judgment; one whose current version a document a counting Erroneous
-- names states, and no document no counting Erroneous names states, because of each such judgment (excluded-with-
-- their-document.rq); one whose current version names no patient; and one whose current version names a patient not known to be the subject, because of that
-- profile: held back when a counting NotAbout names it and a person's standing About for the same subject is against it
-- (no counting NotAbout of that About's maker for that subject made after it), judged not about the subject when a counting NotAbout names it
-- otherwise, and not claimed when none names it. A patient is known to be the subject when it is a subject itself or a
-- counting About ties it to a subject with no counting NotAbout over it for them; and none of this holds of a record
-- `imported_for` makes the subject's.
CREATE VIEW IF NOT EXISTS left_out AS
SELECT record.iri AS record, 'cascade:NoPatient' AS reason, NULL AS because FROM record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
WHERE NOT EXISTS (SELECT 1 FROM current WHERE current.record = record.iri)
  AND (EXISTS (SELECT 1 FROM revision WHERE revision.record = record.iri)
       OR EXISTS (SELECT 1 FROM version WHERE version.record = record.iri))
UNION ALL
SELECT DISTINCT held.record, 'cascade:JudgedErroneous', judgment.iri FROM persons_judgment judgment
JOIN judgment_judged_state judged ON judged.judgment = judgment.iri
JOIN state_revision held ON held.state = judged.state
WHERE judgment.verdict = 'cascade:Erroneous'
  AND NOT EXISTS (SELECT 1 FROM current WHERE current.record = held.record)
UNION ALL
SELECT current.record,
       CASE WHEN said.object = 'refuted' THEN 'cascade:RefutedAtSource' ELSE 'cascade:EnteredInErrorAtSource' END,
       NULL
FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind
JOIN other said ON said.subject = current.version
WHERE (said.predicate = 'cascade:verificationStatus' AND said.object = 'entered-in-error')
   OR (said.predicate = 'cascade:verificationStatus' AND said.object = 'refuted' AND record_kind.kind_word = 'Allergy')
   OR (said.predicate = 'cascade:workflowStatus' AND said.object = 'entered-in-error'
       AND record_kind.kind_word IN ('Immunization', 'Lab result', 'Procedure', 'Variant', 'Variant interpretation',
                                     'Report', 'Note or document', 'Medication dispense'))
   OR (said.predicate = 'cascade:noteOrDocumentContentStatus' AND said.object = 'entered-in-error'
       AND record_kind.kind_word = 'Note or document')
UNION ALL
SELECT member.member, 'cascade:JudgedErroneous', judgment.iri FROM judgment_member member
JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'
JOIN current ON current.record = member.member
WHERE NOT EXISTS (SELECT 1 FROM judgment_judged_state judged JOIN state ON state.iri = judged.state
                  WHERE judged.judgment = judgment.iri AND state.record = member.member)
UNION ALL
SELECT DISTINCT current.record, 'cascade:DocumentJudgedErroneous', judgment.iri FROM current
JOIN document_states_version said ON said.version = current.version
JOIN judgment_member member ON member.member = said.document
JOIN counting_judgment judgment ON judgment.iri = member.judgment AND judgment.verdict = 'cascade:Erroneous'
WHERE NOT EXISTS (SELECT 1 FROM document_states_version other
                  WHERE other.version = current.version
                    AND NOT EXISTS (SELECT 1 FROM judgment_member named
                                    JOIN counting_judgment naming ON naming.iri = named.judgment
                                      AND naming.verdict = 'cascade:Erroneous'
                                    WHERE named.member = other.document))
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
                                          AND later.generated_at_instant > about.generated_at_instant))
           THEN 'cascade:PatientProfileJudgedBothAboutAndNotAbout'
         ELSE 'cascade:PatientProfileJudgedNotAbout'
       END,
       version.patient
FROM current
JOIN record ON record.iri = current.record
JOIN record_kind ON record_kind.class = record.kind AND record_kind.clinical = 1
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
