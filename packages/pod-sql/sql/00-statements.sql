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
CREATE INDEX statement_file ON statement (file);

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

-- The one thing worked out when a write is made and kept: each record's current revision and version
-- (20-current-revision.sql). Everything else is worked out when it is asked for. `asked` holds the records a
-- refresh is working out, and is empty between refreshes.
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
