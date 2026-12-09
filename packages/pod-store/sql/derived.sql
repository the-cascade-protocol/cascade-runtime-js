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

-- A judgment taken back: an act invalidated it, or a judgment no act invalidated replaces it.
CREATE VIEW IF NOT EXISTS taken_back AS
SELECT thing AS judgment FROM activity_invalidated
UNION
SELECT replaces.replaced FROM judgment_replaces replaces
WHERE NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = replaces.judgment);

-- A person's judgment that stands, which every lens counts.
CREATE VIEW IF NOT EXISTS persons_judgment AS
SELECT judgment.* FROM judgment
WHERE EXISTS (SELECT 1 FROM is_a WHERE subject = judgment.attributed_to AND class = 'prov:Person')
  AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri);

-- A judgment that counts under the everyday lens: a person's that stands, or the matcher's that stands and that an
-- assertion nothing invalidated asserts. Not yet here: the lens's checks that the assertion's rule runs the query it
-- was asserted with, and that the reference versions the judgment used are current (M7); they come with the matcher.
CREATE VIEW IF NOT EXISTS counting_judgment AS
SELECT * FROM persons_judgment
UNION ALL
SELECT judgment.* FROM judgment
WHERE judgment.attributed_to = 'cascade:CascadeMatcher'
  AND NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = judgment.iri)
  AND EXISTS (SELECT 1 FROM matcher_assertion assertion
              WHERE assertion.judgment = judgment.iri
                AND NOT EXISTS (SELECT 1 FROM activity_invalidated WHERE thing = assertion.iri));
