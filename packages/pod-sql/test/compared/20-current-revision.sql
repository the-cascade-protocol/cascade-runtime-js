-- name: judged before
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:judgedBefore'
-- actual
SELECT DISTINCT earlier, later FROM judged_before

-- name: judged before, in one record
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:judgedBeforeRevisionOfSameRecord'
-- actual
SELECT DISTINCT earlier, later FROM judged_before_in_record

-- name: revision judged erroneous
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:revisionJudgedErroneousBy'
-- actual
SELECT DISTINCT revision, judgment FROM revision_judged_erroneous

-- name: observation time discounted
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:observationTimeDiscountedBy'
-- actual
SELECT DISTINCT revision, judgment FROM observation_time_discounted

-- name: current revision candidate
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:currentRevisionCandidate'
-- actual
SELECT record, revision FROM current_revision_candidate

-- name: later in ancestry
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:laterInAncestryThan'
-- actual
SELECT later, earlier FROM later_in_ancestry

-- name: current revision
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:currentRevision'
-- actual
SELECT record, revision FROM current

-- name: current version
-- expected
SELECT s, o FROM derived WHERE p = 'pav:hasCurrentVersion' AND step = 'queries/derivations/current-revisions.rq'
-- actual
SELECT record, version FROM current
