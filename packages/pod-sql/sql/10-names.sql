-- Names for what the rules read most. Each is a view of one or two statements: it stores nothing.

-- A revision and the record it is a revision of.
CREATE VIEW revision_of AS
SELECT s AS revision, o AS record FROM statement WHERE p = 'cascade:revisionOf';

-- A thing a person said: it is attributed to an agent the pod types as a person.
CREATE VIEW said_by_person AS
SELECT DISTINCT said.s AS thing
FROM statement said
JOIN statement agent ON agent.s = said.o AND agent.p = 'rdf:type' AND agent.o = 'prov:Person'
WHERE said.p = 'prov:wasAttributedTo';

-- A thing taken back: a retraction names it, or a judgment that is not itself retracted replaces it.
CREATE VIEW undone AS
SELECT o AS thing FROM statement WHERE p = 'prov:invalidated'
UNION
SELECT replaces.o
FROM statement replaces
WHERE replaces.p = 'dct:replaces'
  AND replaces.s NOT IN (SELECT o FROM statement WHERE p = 'prov:invalidated');
