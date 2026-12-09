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

-- What the matcher looks up (src/matcher.ts): a version's statements, the versions that state one code, and the record
-- a current version is of.
CREATE INDEX IF NOT EXISTS other_subject ON other (subject, predicate);
CREATE INDEX IF NOT EXISTS other_value ON other (predicate, object);
CREATE INDEX IF NOT EXISTS current_version ON current (version);
-- What an entry's row looks up (src/entry-rows.ts): the Befores that place a member's current revision before another.
CREATE INDEX IF NOT EXISTS judgment_earlier_member ON judgment (earlier_member);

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
  status      TEXT,
  criticality TEXT,
  -- The date the entry sorts by: the lead's current version's onset, for an allergy.
  date        TEXT,
  sources     INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS entry_kind_name ON entry (kind, name, iri);
CREATE INDEX IF NOT EXISTS entry_kind_date ON entry (kind, date, iri);
