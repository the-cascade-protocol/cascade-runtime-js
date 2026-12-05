-- name: record kinds
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:recordKind'
-- actual
SELECT record, kind FROM record

-- name: status only from documents
-- expected
SELECT s, o FROM derived WHERE p = 'cascade:statusOnlyFromDocuments'
-- actual
SELECT record, CASE status_only_from_documents WHEN 1 THEN 'true' ELSE 'false' END FROM record

-- name: version names
-- expected
SELECT s, o, o_type, o_lang FROM derived WHERE p = 'cascade:displayName'
-- actual
SELECT version, name, o_type, o_lang FROM version_name

-- name: version dates
-- expected
SELECT s, o, o_type FROM derived WHERE p = 'cascade:displayDate'
-- actual
SELECT version, date, o_type FROM version_date

-- name: current reference versions
-- expected
SELECT s, o FROM derived WHERE p = 'pav:hasCurrentVersion' AND step = 'queries/derivations/current-reference-versions.rq'
-- actual
SELECT series, version FROM current_reference_version

-- name: counts under the lens
-- expected
SELECT s FROM derived WHERE p = 'cascade:countsUnderLens'
-- actual
SELECT judgment FROM counts
