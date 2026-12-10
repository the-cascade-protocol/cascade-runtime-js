import assert from "node:assert/strict";
import { test } from "node:test";
import { Facts, type PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import { loadTurtle, workOutAll } from "./derived.js";

// `joinedBy` (the vocabulary's queries/tables/joined-by.rq): the reference table versions a software agent's counting
// Same cited while joining an entry's records. A version of a series with no table kind is no table, and a person's
// Same cites none.

const RECORDS = `:subject a cascade:Subject .
:table a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients .
:table1 prov:specializationOf :table .
:notTable a cascade:ReferenceSeries .
:notTable1 prov:specializationOf :notTable .
:rules a cascade:ReferenceSeries .
:rules1 prov:specializationOf :rules .
:person a prov:Person .
:advil a cascade:AllergyOrIntolerance .
:advilVersion prov:specializationOf :advil ; cascade:patient :subject .
:advilRevision a cascade:Revision ; cascade:revisionOf :advil ; cascade:version :advilVersion ;
  prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:ibuprofen a cascade:AllergyOrIntolerance .
:ibuprofenVersion prov:specializationOf :ibuprofen ; cascade:patient :subject .
:ibuprofenRevision a cascade:Revision ; cascade:revisionOf :ibuprofen ; cascade:version :ibuprofenVersion ;
  prov:generatedAtTime "2026-01-02T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-02T00:00:00Z"^^xsd:dateTime .
`;

/** A store of the two allergies and the judgment given joining them, with what `joinedBy` gives, `urn:x:` left off. */
async function joinedBy(judgment: string): Promise<string[][]> {
  const store: PodStore = newPodStore();
  await loadTurtle(store, "records.ttl", RECORDS);
  await loadTurtle(store, "judgments.ttl", judgment);
  workOutAll(store);
  return new Facts(store.db)
    .joinedBy()
    .map(({ entry, used }) => [
      entry.startsWith("urn:cascade:entry:") ? "entry" : entry,
      used.replace("urn:x:", ""),
    ]);
}

const matchers = (
  cited: string,
): string => `:same a cascade:Judgment ; cascade:verdict cascade:Same ;
  prov:hadMember :advil , :ibuprofen ; prov:wasAttributedTo cascade:CascadeMatcher ; cascade:matcherRule cascade:SameMappedCodeRule ;
  prov:wasDerivedFrom ${cited} ; prov:generatedAtTime "2026-01-03T00:00:00Z"^^xsd:dateTime .
:asserted a cascade:MatcherJudgmentAssertion ; cascade:assertedJudgment :same ; cascade:assertedUnderRuleListVersion :rules1 .`;

test("a table the matcher's counting Same cited names the entry it joined", async () => {
  assert.deepEqual(await joinedBy(matchers(":table1")), [["entry", "table1"]]);
});

test("a version of a series with no table kind is no table", async () => {
  assert.deepEqual(await joinedBy(matchers(":notTable1")), []);
});

test("a person's Same names no table, even one it cites", async () => {
  assert.deepEqual(
    await joinedBy(`:same a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :advil , :ibuprofen ;
  prov:wasAttributedTo :person ; prov:wasDerivedFrom :table1 ; prov:generatedAtTime "2026-01-03T00:00:00Z"^^xsd:dateTime .`),
    [],
  );
});
