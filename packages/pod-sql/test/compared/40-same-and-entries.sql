-- name: currently different
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:currentlyDifferent'
-- actual
SELECT a, b FROM currently_different

-- name: currently same
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:currentlySame'
-- actual
SELECT a, b FROM currently_same

-- name: currently same organization
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:currentlySameOrganization'
-- actual
SELECT a, b FROM currently_same_organization

-- name: subjects
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:subject' AND step = 'queries/derivations/subjects.rq'
-- actual
SELECT record, subject FROM record_subject

-- name: left out
-- expected
SELECT d.s AS record, r.o AS reason, b.o AS because_of FROM derived d JOIN derived r ON r.s = d.o AND r.p = 'cascade:leftOutReason' LEFT JOIN derived b ON b.s = d.o AND b.p = 'cascade:leftOutBecauseOf' WHERE d.p = 'cascade:leftOutFor'
-- actual
SELECT record, reason, because_of FROM left_out

-- name: entries
-- expected
SELECT d.s AS record, (SELECT MIN(e.s) FROM derived e WHERE e.p = 'cascade:inEntry' AND e.o = d.o) AS entry FROM derived d WHERE d.p = 'cascade:inEntry'
-- actual
SELECT record, entry FROM in_entry
