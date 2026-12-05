-- Which records are currently the same and which are currently different, from the judgments that count.

-- Two records named together by a counting Different are currently different, unless no person made the Different
-- and a person's counting Same names both: a person outranks every machine.
CREATE TABLE currently_different (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  PRIMARY KEY (a, b)
) STRICT, WITHOUT ROWID;

CREATE VIEW currently_different_worked_out AS
SELECT DISTINCT a.member AS a, b.member AS b
FROM counting_verdict judged
JOIN member_of a ON a.judgment = judged.judgment
JOIN member_of b ON b.judgment = judged.judgment AND b.member <> a.member
WHERE judged.verdict = 'cascade:Different'
  AND (judged.judgment IN (SELECT thing FROM said_by_person)
       OR NOT EXISTS (
         SELECT 1
         FROM counting_verdict same
         JOIN member_of x ON x.judgment = same.judgment AND x.member = a.member
         JOIN member_of y ON y.judgment = same.judgment AND y.member = b.member
         WHERE same.verdict = 'cascade:Same' AND same.judgment IN (SELECT thing FROM said_by_person)));

-- A counting Same and each record it names.
CREATE VIEW same_member AS
SELECT judged.judgment, member_of.member
FROM counting_verdict judged
JOIN member_of ON member_of.judgment = judged.judgment
WHERE judged.verdict = 'cascade:Same';

-- A counting Same two of whose members are currently different.
CREATE VIEW same_with_a_different_pair AS
SELECT DISTINCT x.judgment
FROM same_member x
JOIN same_member y ON y.judgment = x.judgment
JOIN currently_different ON currently_different.a = x.member AND currently_different.b = y.member;

-- A Same none of whose members are currently different joins each member with its least, both ways: a star, which
-- makes the entries every pair would. A Same two of whose members are currently different joins every other pair of
-- its members, so a Different pair is still joined through a third member.
CREATE VIEW same_by_judgment AS
WITH same_star AS (
  SELECT member, MIN(member) OVER (PARTITION BY judgment) AS least
  FROM same_member
  WHERE judgment NOT IN (SELECT judgment FROM same_with_a_different_pair))
SELECT member AS a, least AS b FROM same_star WHERE member <> least
UNION
SELECT least, member FROM same_star WHERE member <> least
UNION
SELECT x.member, y.member
FROM same_member x
JOIN same_member y ON y.judgment = x.judgment AND y.member <> x.member
WHERE x.judgment IN (SELECT judgment FROM same_with_a_different_pair)
  AND NOT EXISTS (SELECT 1 FROM currently_different WHERE a = x.member AND b = y.member);

-- A server and its base URL.
CREATE VIEW known_server AS
SELECT type.s AS server, base.o AS base
FROM statement type
JOIN statement base ON base.s = type.s AND base.p = 'cascade:serverBaseUrl'
WHERE type.p = 'rdf:type' AND type.o = 'cascade:Server';

-- Two servers that are currently the same, directly or through anything else a Same joins.
CREATE VIEW same_server AS
WITH RECURSIVE server_reach (one, other) AS (
  SELECT known_server.server, same.b FROM known_server JOIN same_by_judgment same ON same.a = known_server.server
  UNION
  SELECT server_reach.one, same.b FROM server_reach JOIN same_by_judgment same ON same.a = server_reach.other)
SELECT one.server AS one, one.base AS one_base, two.server AS two, two.base AS two_base
FROM server_reach
JOIN known_server one ON one.server = server_reach.one
JOIN known_server two ON two.server = server_reach.other
WHERE one.server <> two.server;

-- A record with the server base URL of a document one of its revisions was derived from, its id at its source, and
-- what its source URL holds after that base URL and a slash.
CREATE VIEW record_at_server AS
SELECT revision.o AS record, served.o AS base, id.o AS id,
       CASE WHEN instr(url.o, served.o || '/') > 0
            THEN substr(url.o, instr(url.o, served.o || '/') + length(served.o) + 1) ELSE '' END AS place
FROM statement served
JOIN statement derived ON derived.p = 'prov:wasDerivedFrom' AND derived.o = served.s
JOIN statement revision ON revision.s = derived.s AND revision.p = 'cascade:revisionOf'
JOIN statement id ON id.s = revision.o AND id.p = 'cascade:sourceRecordId'
JOIN statement url ON url.s = revision.o AND url.p = 'cascade:sourceUrl'
WHERE served.p = 'cascade:serverBaseUrl';

-- A record and each organization that is custodian of a document one of its revisions was derived from.
CREATE VIEW record_custodian AS
SELECT revision.o AS record, agent.o AS organization
FROM statement revision
JOIN statement derived ON derived.s = revision.s AND derived.p = 'prov:wasDerivedFrom'
JOIN statement made ON made.s = derived.o AND made.p = 'prov:wasGeneratedBy'
JOIN statement via ON via.s = made.o AND via.p = 'prov:qualifiedAssociation'
JOIN statement role ON role.s = via.o AND role.p = 'prov:hadRole' AND role.o = 'cascade:CustodianRole'
JOIN statement agent ON agent.s = via.o AND agent.p = 'prov:agent'
WHERE revision.p = 'cascade:revisionOf';

-- Two servers that are currently the same have one record wherever each has a record of one type and id: but only
-- within one organization, and not where a counting Different separates the two.
CREATE VIEW same_under_same_servers AS
WITH RECURSIVE organization_reach (one, other) AS (
  SELECT a, b FROM same_by_judgment
  UNION
  SELECT organization_reach.one, same.b
  FROM organization_reach JOIN same_by_judgment same ON same.a = organization_reach.other)
SELECT DISTINCT a.record AS a, b.record AS b
FROM same_server
JOIN record_at_server a ON a.base = same_server.one_base
JOIN record_at_server b ON b.base = same_server.two_base AND b.id = a.id AND b.place = a.place
WHERE NOT EXISTS (SELECT 1 FROM currently_different WHERE a = a.record AND b = b.record)
  AND NOT EXISTS (
    SELECT 1
    FROM record_custodian ours
    JOIN record_custodian theirs ON theirs.record = b.record AND theirs.organization <> ours.organization
    WHERE ours.record = a.record
      AND NOT EXISTS (SELECT 1 FROM organization_reach WHERE one = ours.organization AND other = theirs.organization));

CREATE TABLE currently_same (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  PRIMARY KEY (a, b)
) STRICT, WITHOUT ROWID;

CREATE VIEW currently_same_worked_out AS
SELECT a, b FROM same_by_judgment
UNION
SELECT a, b FROM same_under_same_servers;

-- Two organization records a counting Same names together are the same organization, unless they are currently
-- different. Only a judgment joins two organizations.
CREATE VIEW currently_same_organization AS
SELECT DISTINCT x.member AS a, y.member AS b
FROM same_member x
JOIN same_member y ON y.judgment = x.judgment AND y.member <> x.member
WHERE x.member IN (SELECT s FROM statement WHERE p = 'rdf:type' AND o = 'cascade:Organization')
  AND y.member IN (SELECT s FROM statement WHERE p = 'rdf:type' AND o = 'cascade:Organization')
  AND NOT EXISTS (SELECT 1 FROM currently_different WHERE a = x.member AND b = y.member);
