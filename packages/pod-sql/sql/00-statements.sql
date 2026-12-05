-- Every statement a pod's files make, once. A write adds rows here; nothing in it is ever changed.
--
-- An IRI is kept short where the list of prefixes in src/terms.ts names its start (`cascade:verdict`), whole
-- otherwise (`urn:uuid:…`). A blank node is `_:`, its file's number and its label, so two files' blank nodes never
-- meet. `o_type` is '' when `o` is an IRI or a blank node, else the literal's datatype; `o_instant` is a date's or a
-- time's start in UTC, written so that text order is time order. `file` is the first file that made the statement.
CREATE TABLE file (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE statement (
  s TEXT NOT NULL,
  p TEXT NOT NULL,
  o TEXT NOT NULL,
  o_type TEXT NOT NULL DEFAULT '',
  o_lang TEXT NOT NULL DEFAULT '',
  o_instant TEXT,
  file INTEGER NOT NULL,
  PRIMARY KEY (s, p, o, o_type, o_lang)
) STRICT, WITHOUT ROWID;
CREATE INDEX statement_pos ON statement (p, o, s);

-- A statement a second file also makes: the pod says it once, and the export still writes it in each file.
CREATE TABLE restated (
  file INTEGER NOT NULL,
  s TEXT NOT NULL,
  p TEXT NOT NULL,
  o TEXT NOT NULL,
  o_type TEXT NOT NULL DEFAULT '',
  o_lang TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (file, s, p, o, o_type, o_lang)
) STRICT, WITHOUT ROWID;

-- What is worked out from the statements is kept in tables, one for each step of the rules, each beside a view named
-- `<table>_worked_out` that gives its rows from the statements and the steps before it. A refresh fills them in the
-- order the views are made. A question reads the tables and never the views, so no question nests the rules.
--
-- The first step is each record's current revision and version (20-current-revision.sql). `asked` holds the records
-- a refresh is working that step out for, and is empty between refreshes.
CREATE TABLE current (
  record TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  version TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX current_by_revision ON current (revision);
CREATE INDEX current_by_version ON current (version);

CREATE TABLE asked (
  record TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;
