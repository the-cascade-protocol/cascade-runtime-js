-- Which revision of a record is current: the ladder of runtime/currency.feature, for the records in `asked`.
-- `current` keeps the answer.

-- A person's verdict that stands: nothing retracts it and no judgment that stands replaces it. The ladder reads
-- these before any lens, since every lens counts a person's judgment.
CREATE VIEW persons_standing_verdict AS
SELECT s AS judgment, o AS verdict
FROM statement
WHERE p = 'cascade:verdict'
  AND s IN (SELECT thing FROM said_by_person)
  AND s NOT IN (SELECT thing FROM undone);

-- A Before places the member it names earlier before each of its other members.
CREATE VIEW judged_before AS
SELECT earlier.o AS earlier, later.o AS later, judgment.judgment
FROM persons_standing_verdict judgment
JOIN statement earlier ON earlier.s = judgment.judgment AND earlier.p = 'cascade:earlierMember'
JOIN statement later ON later.s = judgment.judgment AND later.p = 'prov:hadMember'
WHERE judgment.verdict = 'cascade:Before' AND later.o <> earlier.o;

-- A Before between two revisions of one record.
CREATE VIEW judged_before_in_record AS
SELECT placed.earlier, placed.later, a.record
FROM judged_before placed
JOIN revision_of a ON a.revision = placed.earlier
JOIN revision_of b ON b.revision = placed.later AND b.record = a.record;

-- Every revision a revision is placed before, directly or through the record's other revisions.
CREATE VIEW judged_before_in_record_through AS
WITH RECURSIVE before_reach (earlier, later) AS (
  SELECT earlier, later FROM judged_before_in_record
  UNION
  SELECT before_reach.earlier, next.later FROM before_reach JOIN judged_before_in_record next ON next.earlier = before_reach.later
)
SELECT earlier, later FROM before_reach;

-- An Erroneous over a revision removes it.
CREATE VIEW revision_judged_erroneous AS
SELECT member.o AS revision, judgment.judgment
FROM persons_standing_verdict judgment
JOIN statement member ON member.s = judgment.judgment AND member.p = 'prov:hadMember'
JOIN statement type ON type.s = member.o AND type.p = 'rdf:type' AND type.o = 'cascade:Revision'
WHERE judgment.verdict = 'cascade:Erroneous';

-- A ClockDiscounted over an act leaves every revision the act generated ranked as observed at no time.
CREATE VIEW observation_time_discounted AS
SELECT generated.s AS revision, judgment.judgment
FROM persons_standing_verdict judgment
JOIN statement member ON member.s = judgment.judgment AND member.p = 'prov:hadMember'
JOIN statement generated ON generated.p = 'prov:wasGeneratedBy' AND generated.o = member.o
JOIN statement type ON type.s = generated.s AND type.p = 'rdf:type' AND type.o = 'cascade:Revision'
WHERE judgment.verdict = 'cascade:ClockDiscounted';

-- Step 2. A revision placed before another revision of its record that is not judged erroneous is out, unless that
-- other is placed before it in turn: Befores in a cycle remove nothing.
CREATE VIEW revision_removed_by_before AS
SELECT placed.earlier AS revision
FROM judged_before_in_record placed
WHERE placed.later NOT IN (SELECT revision FROM revision_judged_erroneous)
  AND NOT EXISTS (SELECT 1 FROM judged_before_in_record_through back
                  WHERE back.earlier = placed.later AND back.later = placed.earlier);

-- Steps 1 and 2: the revisions of the records asked for that no Erroneous and no Before removes.
CREATE VIEW revision_not_removed AS
SELECT revision.s AS revision, revision.o AS record,
       (SELECT o_instant FROM statement WHERE s = revision.s AND p = 'pav:lastUpdateOn') AS changed
FROM asked
JOIN statement revision ON revision.p = 'cascade:revisionOf' AND revision.o = asked.record
WHERE revision.s NOT IN (SELECT revision FROM revision_judged_erroneous)
  AND revision.s NOT IN (SELECT revision FROM revision_removed_by_before);

-- Step 3. Of what is left, the revisions at the latest source change time stay, and so does every one carrying none.
CREATE VIEW current_revision_candidate AS
SELECT record, revision
FROM (SELECT record, revision, changed, MAX(changed) OVER (PARTITION BY record) AS latest FROM revision_not_removed)
WHERE changed IS NULL OR changed = latest;

-- A candidate with the act that generated it and the live pull it was derived from: a document retrieved on a date
-- that answers as of no other instant, with the agent that transmitted it, if it names one.
CREATE VIEW candidate_from_live_pull AS
SELECT candidate.record, candidate.revision, act.o AS act, document.o AS document,
       (SELECT role.o
        FROM statement made
        JOIN statement via ON via.s = made.o AND via.p = 'prov:qualifiedAssociation'
        JOIN statement had ON had.s = via.o AND had.p = 'prov:hadRole' AND had.o = 'cascade:TransmitterRole'
        JOIN statement role ON role.s = via.o AND role.p = 'prov:agent'
        WHERE made.s = document.o AND made.p = 'prov:wasGeneratedBy') AS transmitter
FROM current_revision_candidate candidate
JOIN statement act ON act.s = candidate.revision AND act.p = 'prov:wasGeneratedBy'
JOIN statement document ON document.s = candidate.revision AND document.p = 'prov:wasDerivedFrom'
WHERE EXISTS (SELECT 1 FROM statement WHERE s = document.o AND p = 'pav:retrievedOn')
  AND NOT EXISTS (SELECT 1 FROM statement WHERE s = document.o AND p = 'cascade:answeredAsOf');

-- Step 4. Of two candidates from two live pulls of one source, the one whose act's snapshot descends from the
-- other's is the later, whatever their clocks say. Ancestry is walked only from the acts of such pairs.
CREATE VIEW later_in_ancestry AS
WITH RECURSIVE
  live_candidate AS MATERIALIZED (SELECT record, revision, act, transmitter FROM candidate_from_live_pull),
  candidate_pair AS MATERIALIZED (
    SELECT later.revision AS later, earlier.revision AS earlier, later.act AS later_act, earlier.act AS earlier_act
    FROM live_candidate later
    JOIN live_candidate earlier ON earlier.record = later.record AND earlier.act <> later.act
    WHERE later.transmitter IS earlier.transmitter),
  act_snapshot AS (
    SELECT made.o AS act, made.s AS snapshot
    FROM statement made
    JOIN statement type ON type.s = made.s AND type.p = 'rdf:type' AND type.o = 'cascade:Snapshot'
    WHERE made.p = 'prov:wasGeneratedBy'),
  snapshot_ancestor (start, snapshot) AS (
    SELECT DISTINCT act_snapshot.snapshot, parent.o
    FROM candidate_pair JOIN act_snapshot ON act_snapshot.act = candidate_pair.later_act
    JOIN statement parent ON parent.s = act_snapshot.snapshot
      AND parent.p IN ('cascade:firstParentSnapshot', 'cascade:mergedParentSnapshot')
    UNION
    SELECT snapshot_ancestor.start, parent.o
    FROM snapshot_ancestor JOIN statement parent ON parent.s = snapshot_ancestor.snapshot
      AND parent.p IN ('cascade:firstParentSnapshot', 'cascade:mergedParentSnapshot'))
SELECT DISTINCT candidate_pair.later, candidate_pair.earlier
FROM candidate_pair
JOIN act_snapshot later ON later.act = candidate_pair.later_act
JOIN act_snapshot earlier ON earlier.act = candidate_pair.earlier_act
JOIN snapshot_ancestor ON snapshot_ancestor.start = later.snapshot AND snapshot_ancestor.snapshot = earlier.snapshot;

-- Step 5. A candidate a later one in ancestry follows is out; of the rest, the latest observed stay, beside every
-- one whose clock is discounted; then the least IRI, only so that two writers agree.
CREATE VIEW current_revision AS
SELECT record, MIN(revision) AS revision
FROM (
  SELECT record, revision, discounted,
         observed = MAX(CASE WHEN discounted THEN '0001-01-01T00:00:00.000000000000000000' ELSE observed END)
                    OVER (PARTITION BY record) AS latest
  FROM (
    SELECT candidate.record, candidate.revision, observed.o_instant AS observed,
           candidate.revision IN (SELECT revision FROM observation_time_discounted) AS discounted
    FROM current_revision_candidate candidate
    JOIN statement observed ON observed.s = candidate.revision AND observed.p = 'cascade:observedAsOf'
    WHERE candidate.revision NOT IN (SELECT earlier FROM later_in_ancestry)))
WHERE discounted OR latest
GROUP BY record;

-- A record's current version is its current revision's.
CREATE VIEW current_worked_out AS
SELECT now.record, now.revision, version.o AS version
FROM current_revision now
JOIN statement version ON version.s = now.revision AND version.p = 'cascade:version';
