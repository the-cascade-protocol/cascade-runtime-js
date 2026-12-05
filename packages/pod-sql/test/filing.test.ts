import assert from "node:assert/strict";
import { test } from "node:test";
import { OxigraphStore } from "@cascade-runtime/runtime";
import { fileStatement } from "../src/filing.js";
import type { PodSql } from "../src/index.js";
import { newPodSql } from "../src/node.js";

const BASE = "https://pod.example/";
const PREFIXES = `@prefix cascade: <https://ns.cascadeprotocol.org/cascade#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix oa: <http://www.w3.org/ns/oa#> .
@prefix dct: <http://purl.org/dc/terms/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
@prefix : <urn:x:> .
`;

/** Files `turtle` at `path` and gives the reason it was refused, if it was. */
async function filed(
  store: PodSql,
  path: string,
  turtle: string,
): Promise<string | undefined> {
  const triples = await new OxigraphStore().parse(
    PREFIXES + turtle,
    BASE + path,
  );
  return fileStatement(store, path, triples).refused;
}

/** A pod that already holds `turtle`, in one file. */
async function podOf(turtle: string): Promise<PodSql> {
  const store = newPodSql();
  store.add(
    "held.ttl",
    await new OxigraphStore().parse(PREFIXES + turtle, BASE),
  );
  store.refreshCurrent();
  return store;
}

function count(store: PodSql, where: string, ...values: string[]): number {
  return Number(
    store.rows(
      `SELECT count(*) AS n FROM statement WHERE ${where}`,
      ...values,
    )[0]?.n,
  );
}

const PERSON = ":sam a prov:Person .";
/** One record with one revision, derived from one document. */
const RECORD = `${PERSON}
  :rev1 a cascade:Revision ; cascade:revisionOf :record ; cascade:version :v1 ;
    cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:wasDerivedFrom :document .
  :v1 prov:specializationOf :record .`;

test("a note of a record is filed", async () => {
  const store = await podOf(PERSON);
  const refused = await filed(
    store,
    "annotations/n1.ttl",
    `:n1 a oa:Annotation ; oa:hasTarget :record ; prov:wasAttributedTo :sam ;
       oa:hasBody [ a oa:TextualBody ; <http://www.w3.org/1999/02/22-rdf-syntax-ns#value> "seen" ] .`,
  );
  assert.equal(refused, undefined);
  assert.equal(
    count(
      store,
      "s = 'urn:x:n1' AND p = 'oa:hasTarget' AND o = 'urn:x:record'",
    ),
    1,
  );
});

test("a file that states a revision leaves its record's current revision worked out", async () => {
  const store = newPodSql();
  assert.equal(await filed(store, "revision.ttl", RECORD), undefined);
  assert.deepEqual(
    store.rows("SELECT record, revision, version FROM current"),
    [{ record: "urn:x:record", revision: "urn:x:rev1", version: "urn:x:v1" }],
  );
});

test("a refused write adds nothing", async () => {
  const store = await podOf(`${PERSON} :n1 a oa:Annotation .`);
  const before = count(store, "1");
  assert.ok(
    await filed(
      store,
      "j.ttl",
      ":n1 a cascade:Judgment ; cascade:verdict cascade:Taking .",
    ),
  );
  assert.equal(count(store, "1"), before);
});

test("a judgment under a note's name is refused", async () => {
  const store = await podOf(`${PERSON} :n1 a oa:Annotation .`);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      ":n1 a cascade:Judgment ; cascade:verdict cascade:Taking .",
    ),
    "urn:x:n1 is the name of something else in the pod already: a judgment is named with an IRI nothing else has",
  );
});

test("a retraction under a judgment's name is refused", async () => {
  const store = await podOf(
    ":j1 a cascade:Judgment . :j2 a cascade:Judgment .",
  );
  assert.match(
    (await filed(store, "r.ttl", ":j1 prov:invalidated :j2 .")) ?? "",
    /^urn:x:j1 is the name of something else/,
  );
});

test("a note under the name of something that is no note, judgment or retraction is refused", async () => {
  const store = await podOf(RECORD);
  assert.match(
    (await filed(
      store,
      "n.ttl",
      ":rev1 a oa:Annotation ; oa:hasTarget :record .",
    )) ?? "",
    /^urn:x:rev1 is the name of something else/,
  );
});

test("a judgment under a name the pod holds as a judgment only, as a retry meets, is filed", async () => {
  const store = await podOf(
    `${PERSON} :j1 a cascade:Judgment ; cascade:verdict cascade:Taking .`,
  );
  assert.equal(
    await filed(
      store,
      "j.ttl",
      ":j1 a cascade:Judgment ; cascade:verdict cascade:Taking .",
    ),
    undefined,
  );
});

const MATCHED = `${PERSON}
  :m1 a cascade:Judgment ; cascade:verdict cascade:Same ; cascade:matcherRule :rule .
  :p1 a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo :sam .`;

test("a judgment that replaces a matcher's judgment is refused", async () => {
  const store = await podOf(MATCHED);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      ":j2 a cascade:Judgment ; cascade:verdict cascade:Different ; dct:replaces :m1 .",
    ),
    "urn:x:m1 is a matcher's judgment: a person replaces no matcher's judgment, and files a Same or a Different over its members instead",
  );
});

test("a retraction of a matcher's judgment is refused", async () => {
  const store = await podOf(MATCHED);
  assert.equal(
    await filed(store, "r.ttl", ":r1 prov:invalidated :m1 ."),
    "urn:x:m1 is a matcher's judgment: a person retracts no matcher's judgment, and files a Same or a Different over its members instead",
  );
});

test("a retraction and a replacement of a person's judgment are filed", async () => {
  const store = await podOf(MATCHED);
  assert.equal(
    await filed(store, "r.ttl", ":r1 prov:invalidated :p1 ."),
    undefined,
  );
  assert.equal(
    await filed(
      store,
      "j.ttl",
      ":j2 a cascade:Judgment ; cascade:verdict cascade:Different ; dct:replaces :p1 .",
    ),
    undefined,
  );
});

const AGENTS = `${PERSON} :portal a prov:SoftwareAgent . :both a prov:SoftwareAgent, prov:Person .`;
const about = (basis: string, author: string): string =>
  `:j1 a cascade:Judgment ; cascade:verdict cascade:About ; cascade:subject :sam ; prov:hadMember :profile ;
     cascade:basis cascade:${basis} ${author} .`;
const MACHINES =
  /^urn:x:j1 is refused: A judgment whose basis is cascade:SameDemographics, /;

test("a machine's basis attributed to an agent the pod types as a person is refused", async () => {
  const store = await podOf(AGENTS);
  assert.match(
    (await filed(
      store,
      "j.ttl",
      about("PortalAuthenticated", "; prov:wasAttributedTo :sam"),
    )) ?? "",
    MACHINES,
  );
});

test("a machine's basis attributed to an agent that is both a software agent and a person is refused", async () => {
  const store = await podOf(AGENTS);
  assert.match(
    (await filed(
      store,
      "j.ttl",
      about("SameDemographics", "; prov:wasAttributedTo :both"),
    )) ?? "",
    MACHINES,
  );
});

test("a machine's basis attributed to no one is refused", async () => {
  const store = await podOf(AGENTS);
  assert.match(
    (await filed(store, "j.ttl", about("RelatedPersonConnection", ""))) ?? "",
    MACHINES,
  );
});

test("a machine's basis attributed to an agent the pod types as a software agent is filed", async () => {
  const store = await podOf(AGENTS);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      about("PortalAuthenticated", "; prov:wasAttributedTo :portal"),
    ),
    undefined,
  );
});

test("a machine's basis attributed to a blank node the judgment's file types as a software agent is filed", async () => {
  const store = await podOf(AGENTS);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      about(
        "PortalAuthenticated",
        "; prov:wasAttributedTo [ a prov:SoftwareAgent ]",
      ),
    ),
    undefined,
  );
});

test("a person's About with the basis OwnerStatement is filed", async () => {
  const store = await podOf(AGENTS);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      about("OwnerStatement", "; prov:wasAttributedTo :sam"),
    ),
    undefined,
  );
});

const HELD = `${RECORD}
  :finding a cascade:FindingForReview .
  :held a cascade:Judgment ; cascade:verdict cascade:Taking .
  :assertion a cascade:MatcherJudgmentAssertion .`;
const judging = (verdict: string, member: string): string =>
  `:j1 a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember :${member} ; prov:wasAttributedTo :sam .`;

test("a judgment that names a finding for review is refused, whatever its verdict", async () => {
  const store = await podOf(HELD);
  assert.equal(
    await filed(store, "j.ttl", judging("Taking", "finding")),
    "urn:x:finding is a finding for review: a judgment never names one, whose name the pod derives, and names what it is about instead",
  );
});

for (const [member, what] of [
  ["v1", "a version"],
  ["rev1", "a revision"],
  ["held", "a judgment"],
  ["assertion", "a matcher judgment assertion"],
] as const)
  test(`an Acknowledged that names ${what} is refused`, async () => {
    const store = await podOf(HELD);
    assert.equal(
      await filed(store, "j.ttl", judging("Acknowledged", member)),
      `urn:x:${member} is ${what}: an Acknowledged names records, documents or acts, never ${what}`,
    );
  });

test("an Acknowledged that names a record is filed", async () => {
  const store = await podOf(HELD);
  assert.equal(
    await filed(store, "j.ttl", judging("Acknowledged", "record")),
    undefined,
  );
});

test("a judgment that is no Acknowledged may name a revision", async () => {
  const store = await podOf(HELD);
  assert.equal(
    await filed(store, "j.ttl", judging("Erroneous", "rev1")),
    undefined,
  );
});

const derivedFrom = (store: PodSql): unknown[] =>
  store
    .rows(
      "SELECT o FROM statement WHERE s = 'urn:x:j1' AND p = 'prov:wasDerivedFrom' ORDER BY o",
    )
    .map((row) => row.o);

test("a Same names the document its member's current revision was shown from, and not the one its file stated", async () => {
  const store = await podOf(RECORD);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      `${judging("Same", "record")} :j1 prov:wasDerivedFrom :other .`,
    ),
    undefined,
  );
  assert.deepEqual(derivedFrom(store), ["urn:x:document"]);
});

test("an Erroneous over a revision names the document that revision was derived from", async () => {
  const store = await podOf(RECORD);
  assert.equal(
    await filed(store, "j.ttl", judging("Erroneous", "rev1")),
    undefined,
  );
  assert.deepEqual(derivedFrom(store), ["urn:x:document"]);
});

test("a Taking names no document, and loses the one its file stated", async () => {
  const store = await podOf(RECORD);
  assert.equal(
    await filed(
      store,
      "j.ttl",
      `${judging("Taking", "record")} :j1 prov:wasDerivedFrom :other .`,
    ),
    undefined,
  );
  assert.deepEqual(derivedFrom(store), []);
});
