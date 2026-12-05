-- The lens: which judgments count. It is the one file to swap for another lens; every rule after it reads `counts`.
--
-- This one counts a person's judgment that is not taken back. A matcher's judgment counts on the same terms when the
-- Cascade matcher made it, the current version of a rule list has a row for its rule with the query hash of that
-- rule's row in a version it is asserted under by an assertion nothing retracts, and every reference version it used
-- is current. Not carried over from queries/lenses/everyday.rq: a judgment that used an older reference version still
-- counts there when the current version's rows join its members as its rule reads them (M7).

-- A reference table's current version is the one no newer version revises.
CREATE VIEW current_reference_version AS
SELECT version.o AS series, version.s AS version
FROM statement version
JOIN statement type ON type.s = version.o AND type.p = 'rdf:type' AND type.o = 'cascade:ReferenceSeries'
WHERE version.p = 'prov:specializationOf'
  AND version.s NOT IN (SELECT o FROM statement WHERE p = 'prov:wasRevisionOf');

-- A matcher rule and the hash of its query, in a rule list's current version.
CREATE VIEW current_rule AS
SELECT DISTINCT rule.o AS rule, hash.o AS hash
FROM current_reference_version now
JOIN statement listed ON listed.p = 'cascade:rowOfRuleListVersion' AND listed.o = now.version
JOIN statement rule ON rule.s = listed.s AND rule.p = 'cascade:matcherRule'
JOIN statement hash ON hash.s = listed.s AND hash.p = 'cascade:queryHash';

-- A matcher judgment asserted under a rule list version whose row for its rule has the hash the rule has now, by an
-- assertion nothing retracts.
CREATE VIEW asserted_under_current_rule AS
SELECT DISTINCT asserted.o AS judgment
FROM current_rule
JOIN statement rule ON rule.p = 'cascade:matcherRule' AND rule.o = current_rule.rule
JOIN statement hash ON hash.s = rule.s AND hash.p = 'cascade:queryHash' AND hash.o = current_rule.hash
JOIN statement listed ON listed.s = rule.s AND listed.p = 'cascade:rowOfRuleListVersion'
JOIN statement under ON under.p = 'cascade:assertedUnderRuleListVersion' AND under.o = listed.o
JOIN statement asserted ON asserted.s = under.s AND asserted.p = 'cascade:assertedJudgment'
JOIN statement judged ON judged.s = asserted.o AND judged.p = 'cascade:matcherRule' AND judged.o = current_rule.rule
WHERE under.s NOT IN (SELECT o FROM statement WHERE p = 'prov:invalidated');

-- A judgment that used a version of a reference table that is no longer its current one.
CREATE VIEW used_older_reference_version AS
SELECT DISTINCT used.s AS judgment
FROM statement used
JOIN statement version ON version.s = used.o AND version.p = 'prov:specializationOf'
JOIN current_reference_version now ON now.series = version.o
WHERE used.p = 'prov:wasDerivedFrom' AND now.version <> used.o;

CREATE TABLE counts (
  judgment TEXT PRIMARY KEY
) STRICT, WITHOUT ROWID;

CREATE VIEW counts_worked_out AS
SELECT s AS judgment
FROM statement
WHERE p = 'rdf:type' AND o = 'cascade:Judgment'
  AND s NOT IN (SELECT thing FROM undone)
  AND (s IN (SELECT thing FROM said_by_person)
       OR (s IN (SELECT s FROM statement WHERE p = 'prov:wasAttributedTo' AND o = 'cascade:CascadeMatcher')
           AND s IN (SELECT judgment FROM asserted_under_current_rule)
           AND s NOT IN (SELECT judgment FROM used_older_reference_version)));

-- A counting judgment with its verdict.
CREATE VIEW counting_verdict AS
SELECT s AS judgment, o AS verdict
FROM statement
WHERE p = 'cascade:verdict' AND s IN (SELECT judgment FROM counts);
