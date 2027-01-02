import assert from "node:assert/strict";
import { test } from "node:test";
import { type MatcherRule, readText } from "@cascade-runtime/runtime";
import { probing } from "@cascade-runtime/runtime/probe";
import type { PodStore } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import { loadTableRows } from "../src/tables.js";
import { StoreHeld } from "../src/held.js";
import { PodMatcher } from "../src/matcher.js";
import { loadTurtle, PREFIXES, workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { fixtureStore } from "./table-rows.js";

// Each comparison on the fixture the vocabulary made for its query: the records its manifest binds, and the rows its
// result file expects. A comparison with no fixture is checked on records written here from its rule.

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const RULE_LIST = "urn:uuid:2bb1663a-9588-4f16-a37c-bf5140f12a46";

/** The rule list's rows, as the runtime reads them: each with its query under `queries/`. */
async function rules(): Promise<MatcherRule[]> {
  const path = "runtime/rule-list/2bb1663a-9588-4f16-a37c-bf5140f12a46.ttl";
  const triples = await parsed(await readText(vocabulary.files, path), path);
  const rows = new Map<string, Map<string, string[]>>();
  for (const [s, p, o] of triples) {
    const row = rows.get(s.value) ?? new Map<string, string[]>();
    row.set(p.value, [...(row.get(p.value) ?? []), o.value]);
    rows.set(s.value, row);
  }
  return [...rows.values()]
    .filter((row) => row.has(`${CASCADE}queryPath`))
    .map((row) => ({
      term: row.get(`${CASCADE}matcherRule`)?.[0] ?? "",
      justification:
        row.get(`${CASCADE}justifiedAs`)?.[0] ??
        row.get(`${CASCADE}findingKind`)?.[0] ??
        "",
      finding: row.has(`${CASCADE}findingKind`),
      appliesTo: new Set(row.get(`${CASCADE}appliesToClass`)),
      query: `queries/${row.get(`${CASCADE}queryPath`)?.[0] ?? ""}`,
      hash: row.get(`${CASCADE}queryHash`)?.[0] ?? "",
    }));
}

async function rule(query: string): Promise<MatcherRule> {
  const found = (await rules()).find(
    (each) => each.query === `queries/matcher/${query}`,
  );
  return found ?? assert.fail(`no rule runs ${query}`);
}

const MF = "http://www.w3.org/2001/sw/DataAccess/tests/test-manifest#";

/** One test of a fixture's manifest, named by its query's result file: the records it binds and the rows it expects. */
async function expected(
  fixture: string,
  result: string,
): Promise<{ bound: string[]; rows: string[] }> {
  const folder = `tests/fixtures/${fixture}/`;
  const manifest = await parsed(
    await readText(vocabulary.files, `${folder}manifest.ttl`),
    "manifest.ttl",
  );
  const entry = manifest.find(
    ([, p, o]) => p.value === `${MF}result` && o.value.endsWith(`/${result}`),
  )?.[0].value;
  const action = manifest.find(
    ([s, p]) => s.value === entry && p.value === `${MF}action`,
  )?.[2].value;
  const bound = manifest
    .filter(
      ([s, p]) =>
        s.value === action &&
        p.value === "https://ns.cascadeprotocol.org/test-manifest#boundRecord",
    )
    .map(([, , o]) => o.value);
  const rows = (await readText(vocabulary.files, `${folder}${result}`))
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.replaceAll(/[<>]/g, "").replaceAll("\t", " "));
  return { bound, rows: rows.sort() };
}

async function check(
  fixture: string,
  query: string,
  result = query.replace(".rq", ".tsv"),
): Promise<void> {
  const store = await fixtureStore(fixture);
  const { bound, rows } = await expected(fixture, result);
  assert.ok(bound.length > 0, `${result} binds no record`);
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [],
  });
  const found = matcher
    .matches(await rule(query), bound)
    .map((pair) => pair.join(" "));
  assert.deepEqual(found.sort(), rows);
}

test("conditions of one code match when their periods, read as ranges, overlap, a concern only a concern (M14, M23)", () =>
  check(
    "matcher-same-code-and-period",
    "same-code-and-period-read-as-ranges.rq",
  ));

test("vaccinations of one code match on one day or one exact time, never a year or a padded time", () =>
  check(
    "matcher-same-code-and-day-or-exact-time",
    "same-code-and-day-or-exact-time-key-joined-first.rq",
  ));

test("lab results match on one code, one instant and one value in one unit, units compared as UCUM does (M21)", () =>
  check(
    "matcher-same-result-by-value-and-unit",
    "same-code-instant-to-the-second-value-and-unit-others-by-code-and-instant.rq",
  ));

test("lab results match on one code, one day and one value when either time is a day alone (M21)", () =>
  check(
    "matcher-same-result-by-value-and-unit",
    "same-code-day-or-padded-time-value-and-unit-others-by-code-and-day.rq",
  ));

/**
 * Makes every record's version name one patient that is the pod's subject, as a pod's own records do: the matcher
 * takes only the subject's records (M2).
 */
async function theSubjects(store: PodStore): Promise<PodStore> {
  await loadTurtle(store, "subject.ttl", ":me a cascade:Subject .");
  store.db.exec(
    "UPDATE version SET patient = 'urn:x:me' WHERE patient IS NULL AND record IS NOT NULL",
  );
  workOutAll(store);
  return store;
}

const NDC = "same-ndc-code-and-overlapping-exposure-periods.rq";

test("medications sharing an NDC match when their exposure periods share a day (R5, M15, M16)", () =>
  check("matcher-same-ndc-code", NDC, "same-ndc-code.tsv"));

test("medications of one NDC match on overlapping exposure, an ongoing one running on (M15)", () =>
  check("matcher-same-drug-and-overlapping-exposure-periods", NDC));

test("a start given to the year is read as its last day, so exposure is never overstated (M15, M23)", () =>
  check(
    "matcher-same-drug-and-overlapping-exposure-periods",
    NDC,
    "partial-start-year.tsv",
  ));

test("an end given to the month is read as its first day (M15, M23)", () =>
  check(
    "matcher-same-drug-and-overlapping-exposure-periods",
    NDC,
    "partial-end-month.tsv",
  ));

test("variants match on a shared ClinVar VariationID, whatever transcript each names (R12, M17)", () =>
  check(
    "matcher-same-variation-key-joined-first",
    "same-variation-key-joined-first.rq",
  ));

test("notes match on one master identifier typed by its system, never an untyped one (R21)", () =>
  check(
    "matcher-same-note-or-document-master-identifier",
    "same-note-or-document-master-identifier.rq",
  ));

test("notes match on one type and one text of 200 characters or more, white space aside (R20)", () =>
  check("matcher-same-note-type-and-text", "same-note-type-and-text.rq"));

const GROWN = "same-note-type-and-text-grown-within-one-organization.rq";

test("notes of one type and organization match when the shorter text, 200 characters or more, begins or ends the longer one dated no earlier, and growth is a chain (R19, M24)", () =>
  check(
    "matcher-same-note-type-and-text-grown-within-one-organization",
    GROWN,
  ));

test("a note grown newest first, before its earlier lines, or after its header lines, matches the note it grew from (R19, M24)", () =>
  check(
    "matcher-same-note-type-and-text-grown-within-one-organization-newest-first",
    GROWN,
  ));

const VALUES =
  "same-code-instant-to-the-second-different-values-others-by-code-and-instant.rq";

test("lab results of one code and instant whose values differ in one unit give a finding, texts never compared (R16, M21)", () =>
  check("matcher-same-result-by-value-and-unit", VALUES));

test("two values of one kind that differ, booleans, date-times, times or periods, give a finding, and a day none against a time of that day (R16)", () =>
  check("matcher-two-values-of-one-new-kind-that-differ", VALUES));

test("a lab result and an observation of no category, or of one that says nothing of a laboratory, match, never a vital sign (R8, M3)", () =>
  check(
    "matcher-an-observation-category-that-says-laboratory-or-none-known",
    "same-code-instant-to-the-second-value-and-unit-others-by-code-and-instant.rq",
  ));

test("lab results of one code and instant whose units differ give a finding of their own (R17, M21)", () =>
  check(
    "matcher-same-result-by-value-and-unit",
    "same-code-instant-to-the-second-different-units-others-by-code-and-instant.rq",
  ));

test("a run files a finding for review of each pair once, naming the two records and their versions, and no judgment (R16, M21)", async () => {
  const store = await theSubjects(
    await fixtureStore("matcher-same-result-by-value-and-unit"),
  );
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [await rule(VALUES)],
  });
  const written = await matcher.run(["urn:x:titreOther", "urn:x:titreA"]);
  assert.deepEqual(
    written.map(({ path, touched }) => [path.split("/")[0], touched]),
    [
      ["findings", ["urn:x:titreA", "urn:x:titreOther"]],
      ["findings", ["urn:x:titreB", "urn:x:titreOther"]],
    ],
  );
  assert.equal(
    store.db
      .prepare("SELECT count(*) AS n FROM judgment WHERE attributed_to = ?")
      .get("cascade:CascadeMatcher")?.["n"],
    0,
  );
  assert.deepEqual(await matcher.run(["urn:x:titreOther", "urn:x:titreA"]), []);
});

test("lab results of one test and one identifier are paired only where a rule could join them: not at two instants, nor on one day unless one of the two is a day alone, nor when they are vital signs", async () => {
  const lab = (await rules()).filter(
    ({ query }) =>
      query.includes("others-by-code-and-") ||
      query.includes("same-business-identifier-"),
  );
  assert.equal(lab.length, 5);
  /** How many pairs the five rules look at among such results, each at the time and of the category given. */
  const paired = async (
    results: readonly { time: string; category?: string }[],
  ): Promise<number | undefined> => {
    const store = newPodStore();
    await loadTurtle(
      store,
      "results.ttl",
      results
        .map(
          (
            { time, category = "laboratory" },
            n,
          ) => `:r${n} a cascade:Observation .
            :r${n}V prov:specializationOf :r${n} ; cascade:testCode <http://loinc.org/rdf/2345-7> ;
              dct:identifier "A-1"^^<urn:oid:2.16.840.1.113883.19.5.99999.2> ; cascade:observationCategory "${category}"^^<http://terminology.hl7.org/CodeSystem/observation-category> ;
              cascade:resultClinicallyRelevantTime ${time} ; cascade:resultValueKind cascade:TextResultValue .
            :r${n}R a cascade:Revision ; cascade:revisionOf :r${n} ; cascade:version :r${n}V .`,
        )
        .join("\n"),
    );
    workOutAll(store);
    const matcher = new PodMatcher(store, vocabulary.layout, {
      version: RULE_LIST,
      rules: [],
    });
    const { seen } = await probing(async () => {
      for (const each of lab)
        matcher.matches(
          each,
          results.map((_, n) => `urn:x:r${n}`),
        );
    });
    return seen.counts.get("matcher.pairs");
  };
  const fiveMinutesApart = Array.from({ length: 50 }, (_, n) => ({
    time: `"${new Date(Date.UTC(2026, 6, 1, 8, 5 * n)).toISOString()}"^^xsd:dateTime`,
  }));
  assert.equal(await paired(fiveMinutesApart), 0);
  const aDay = { time: `"2026-07-01"^^xsd:date` };
  assert.equal(await paired([...fiveMinutesApart, aDay]), 2 * 50);
  const vitalSign = {
    time: `"2026-07-01T08:00:00Z"^^xsd:dateTime`,
    category: "vital-signs",
  };
  assert.equal(await paired(Array(50).fill(vitalSign)), 0);
});

test("lab results of one typed business identifier, code and time, from one organization or two judged one, match (R18, M22)", () =>
  check(
    "matcher-same-business-identifier-and-test-code-within-one-organization-bound-per-side",
    "same-business-identifier-and-test-code-within-one-organization-bound-per-side.rq",
  ));

test("conditions of one typed business identifier from one organization match whatever their dates, unless two that carry it have codes that name two illnesses (R23, M27)", () =>
  check(
    "matcher-same-condition-business-identifier-within-one-organization-key-joined-first",
    "same-condition-business-identifier-within-one-organization-key-joined-first.rq",
  ));

test("servers reporting one self-asserted base URL and authorization endpoint to one client id, on one host, match (R14, M20)", () =>
  check(
    "matcher-same-self-asserted-base-url-and-authorization-endpoint-on-one-host",
    "same-self-asserted-base-url-and-authorization-endpoint-on-one-host.rq",
  ));

test("allergies whose codes share an active ingredient in a version of the product ingredients table match (R3)", () =>
  check(
    "matcher-same-active-ingredient-key-joined-first",
    "same-active-ingredient-key-joined-first.rq",
  ));

test("immunizations whose codes are in one vaccine group, on one day or exact time, match (R4)", () =>
  check(
    "matcher-same-vaccine-group-and-day-or-exact-time",
    "same-vaccine-group-and-day-or-exact-time-key-joined-first.rq",
  ));

test("conditions whose ICD-10-CM codes a 1:1 conversion row joins match, a split or a merge joining none (R7)", () =>
  check(
    "matcher-same-one-to-one-conversion-key-joined-first",
    "same-one-to-one-conversion-key-joined-first.rq",
  ));

test("a brand and its generic, or two brands of one, on overlapping exposure and sharing no code, match (R10, M15)", () =>
  check(
    "matcher-same-brand-generic",
    "same-brand-generic-and-overlapping-exposure-periods.rq",
    "same-brand-generic.tsv",
  ));

test("medications sharing the one product code a current drug products version lists match on overlapping exposure (R11, M16)", () =>
  check(
    "matcher-same-product-code",
    "same-product-code-in-current-tables-and-overlapping-exposure-periods.rq",
    "same-product-code-in-current-tables.tsv",
  ));

test("a prescription and the one it names as its prior prescription, of one product code, match whatever the gap; another strength, no link, or overlap does not (R22, M25)", () =>
  check(
    "matcher-same-product-code-and-prior-prescription",
    "same-product-code-in-current-tables-and-prior-prescription.rq",
  ));

test("variants finding one row of a variant classifications version match, by ID or else by their one expression (R13, M17)", () =>
  check(
    "matcher-same-variation-through-current-tables-key-joined-first",
    "same-variation-through-current-tables-key-joined-first.rq",
  ));

for (const result of [
  "same-product-code-in-current-tables-and-overlapping-exposure-periods.tsv",
  "same-brand-generic-and-overlapping-exposure-periods.tsv",
])
  test(`the medication tables' rules on one pod of courses and brands (${result})`, () =>
    check(
      "matcher-same-drug-and-overlapping-exposure-periods",
      result.replace(".tsv", ".rq"),
    ));

const SAME_CODE = `
:a1 a cascade:AllergyOrIntolerance . :a1v prov:specializationOf :a1 ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/7980> .
:a1r a cascade:Revision ; cascade:revisionOf :a1 ; cascade:version :a1v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
:a2 a cascade:AllergyOrIntolerance . :a2v prov:specializationOf :a2 ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/7980> .
:a2r a cascade:Revision ; cascade:revisionOf :a2 ; cascade:version :a2v ; cascade:observedAsOf "2026-01-02T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-01-02T00:00:00Z"^^xsd:dateTime .
:p1 a cascade:MedicalProcedure . :p1v prov:specializationOf :p1 ; cascade:procedureCode <https://ns.cascadeprotocol.org/codes/cpt/99213> .
:p1r a cascade:Revision ; cascade:revisionOf :p1 ; cascade:version :p1v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:p2 a cascade:MedicalProcedure . :p2v prov:specializationOf :p2 ; cascade:procedureCode <https://ns.cascadeprotocol.org/codes/cpt/99213> .
:p2r a cascade:Revision ; cascade:revisionOf :p2 ; cascade:version :p2v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:p3 a cascade:MedicalProcedure . :p3v prov:specializationOf :p3 ; cascade:procedureCode <http://snomed.info/id/80146002> .
:p3r a cascade:Revision ; cascade:revisionOf :p3 ; cascade:version :p3v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
:p4 a cascade:MedicalProcedure . :p4v prov:specializationOf :p4 ; cascade:procedureCode <http://snomed.info/id/80146002> .
:p4r a cascade:Revision ; cascade:revisionOf :p4 ; cascade:version :p4v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime .
`;

async function sameCodeStore() {
  const store = newPodStore();
  await loadTurtle(store, "records.ttl", SAME_CODE);
  await theSubjects(store);
  return store;
}

test("allergies match by an allergen code of any system, procedures only by a SNOMED CT code (R1)", async () => {
  const store = await sameCodeStore();
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [],
  });
  const found = matcher
    .matches(await rule("same-code-key-joined-first.rq"), [
      "urn:x:a2",
      "urn:x:p1",
      "urn:x:p3",
    ])
    .map((pair) => pair.join(" "));
  assert.deepEqual(found.sort(), ["urn:x:a2 urn:x:a1", "urn:x:p3 urn:x:p4"]);
});

const A_REFUTED_ALLERGY = (name: string, said: string) => `
:${name} a cascade:AllergyOrIntolerance . :${name}v prov:specializationOf :${name} ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/7980> ; ${said} .
:${name}r a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}v ; cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
`;

test("a record that says no never matches one that does not, whatever rule would join them, and two that say no match (M26)", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    [
      A_REFUTED_ALLERGY("yes", 'cascade:verificationStatus "confirmed"'),
      A_REFUTED_ALLERGY("no", 'cascade:verificationStatus "refuted"'),
      A_REFUTED_ALLERGY("noAgain", 'cascade:verificationStatus "refuted"'),
      A_REFUTED_ALLERGY(
        "none",
        "cascade:noneKnownCode <http://snomed.info/id/716186003>",
      ),
    ].join("\n"),
  );
  await theSubjects(store);
  const same = await rule("same-code-key-joined-first.rq");
  const records = ["urn:x:yes", "urn:x:no", "urn:x:noAgain", "urn:x:none"];
  const pairs = (negatives: typeof meanings.negatives | undefined) =>
    new PodMatcher(store, vocabulary.layout, {
      version: RULE_LIST,
      rules: [],
      ...(negatives === undefined ? {} : { negatives }),
    })
      .matches(same, records)
      .map((pair) => pair.join(" "))
      .sort();
  // The vocabulary's scheme is what says which statements are negative: given none, every record is positive.
  assert.equal(pairs(undefined).length, 12);
  assert.deepEqual(pairs(meanings.negatives), [
    "urn:x:no urn:x:noAgain",
    "urn:x:no urn:x:none",
    "urn:x:noAgain urn:x:no",
    "urn:x:noAgain urn:x:none",
    "urn:x:none urn:x:no",
    "urn:x:none urn:x:noAgain",
  ]);
});

test("a run files one matcher judgment per record per rule, asserted under the rule list's version, and joins the entry (M5)", async () => {
  const store = await sameCodeStore();
  const sameCode = await rule("same-code-key-joined-first.rq");
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [sameCode],
  });
  const written = await matcher.run(["urn:x:a2"]);
  assert.deepEqual(
    written.map(({ path }) => path.split("/")[0]),
    ["judgments", "judgments"],
  );
  assert.deepEqual(
    store.db
      .prepare("SELECT verdict, attributed_to, justification FROM judgment")
      .all(),
    [
      {
        verdict: "cascade:Same",
        attributed_to: "cascade:CascadeMatcher",
        justification: "cascade:SameCode",
      },
    ],
  );
  assert.deepEqual(
    store.db.prepare("SELECT rule_list_version FROM matcher_assertion").all(),
    [{ rule_list_version: RULE_LIST }],
  );
  const entry = store.db.prepare(
    "SELECT entry FROM entry_member WHERE record = ?",
  );
  assert.equal(
    entry.get("urn:x:a1")?.["entry"],
    entry.get("urn:x:a2")?.["entry"],
  );
});

test("a run again over the same records writes nothing (M9)", async () => {
  const store = await sameCodeStore();
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [await rule("same-code-key-joined-first.rq")],
  });
  await matcher.run(["urn:x:a2", "urn:x:a1"]);
  assert.deepEqual(await matcher.run(["urn:x:a2", "urn:x:a1"]), []);
});

const STAR = `
:p a prov:Person .
${[1, 2, 3, 4]
  .map(
    (
      n,
    ) => `:s${n} a cascade:AllergyOrIntolerance . :s${n}v prov:specializationOf :s${n} ; cascade:allergenCode <http://www.nlm.nih.gov/research/umls/rxnorm/7980> .
:s${n}r a cascade:Revision ; cascade:revisionOf :s${n} ; cascade:version :s${n}v ; cascade:observedAsOf "2026-01-0${n}T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-01-0${n}T00:00:00Z"^^xsd:dateTime .`,
  )
  .join(" ")}
:same12 a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :s1 , :s2 ; prov:wasAttributedTo :p .
:different14 a cascade:Judgment ; cascade:verdict cascade:Different ; prov:hadMember :s1 , :s4 ; prov:wasAttributedTo :p .
`;

test("a judgment's star holds, of each entry, the least the record is not judged different from (M5)", async () => {
  const store = newPodStore();
  await loadTurtle(store, "records.ttl", STAR);
  await theSubjects(store);
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [await rule("same-code-key-joined-first.rq")],
  });
  await matcher.run(["urn:x:s4"]);
  const members = store.db
    .prepare(
      `SELECT group_concat(member.member, ' ' ORDER BY member.member) AS members
       FROM judgment JOIN judgment_member member ON member.judgment = judgment.iri
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher' GROUP BY judgment.iri`,
    )
    .all()
    .map((row) => String(row["members"]));
  assert.deepEqual(members, ["urn:x:s2 urn:x:s3 urn:x:s4"]);
});

test("a run again over records its own judgments joined reaches the same stars and writes nothing (M5, M9)", async () => {
  const store = newPodStore();
  await loadTurtle(store, "records.ttl", STAR);
  await theSubjects(store);
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [await rule("same-code-key-joined-first.rq")],
  });
  const records = ["urn:x:s1", "urn:x:s2", "urn:x:s3", "urn:x:s4"];
  assert.notDeepEqual(await matcher.run(records), []);
  assert.deepEqual(await matcher.run(records), []);
});

test("a judgment of a rule that reads a table uses the table's version whose rows joined it (M5, M13)", async () => {
  const store = await theSubjects(
    await fixtureStore("matcher-same-active-ingredient-key-joined-first"),
  );
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [await rule("same-active-ingredient-key-joined-first.rq")],
  });
  await matcher.run(["urn:x:ingredient"]);
  const used = store.db
    .prepare(
      `SELECT used.source FROM judgment JOIN judgment_derived_from used ON used.judgment = judgment.iri
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher' ORDER BY used.source`,
    )
    .all()
    .map((row) => Object.values(row).map(String).join(""));
  assert.ok(used.includes("urn:x:ingredients-1"), used.join(", "));
});

const TABLES_INDEX = `
<urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> a cascade:ReferenceSeries ; cascade:defaultTableVersion <${RULE_LIST}> .
<${RULE_LIST}> a prov:Entity ; prov:specializationOf <urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> ; pav:version "19" .
<urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a60> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a61> .
<urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a61> a prov:Entity ; prov:specializationOf <urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a60> ; pav:version "1" .
<urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a62> a prov:Entity ; prov:specializationOf <urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a60> ; pav:version "2" ; prov:wasRevisionOf <urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a61> .
<urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a47> a cascade:ReferenceSeries ; cascade:tableKind cascade:VaccineGroups ; cascade:defaultTableVersion <urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a48> .
<urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a48> a prov:Entity ; prov:specializationOf <urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a47> ; pav:version "1" .
`;

test("a run writes the descriptions of the rule list and the current table versions it reads, each only if the pod lacks it (M8)", async () => {
  const store = await sameCodeStore();
  await loadTurtle(store, "tables/references.ttl", TABLES_INDEX);
  const index = await parsed(PREFIXES + TABLES_INDEX, "references.ttl");
  const matcher = new PodMatcher(
    store,
    vocabulary.layout,
    {
      version: RULE_LIST,
      rules: await Promise.all(
        [
          "same-code-key-joined-first.rq",
          "same-active-ingredient-key-joined-first.rq",
          "same-vaccine-group-and-day-or-exact-time-key-joined-first.rq",
        ].map(rule),
      ),
    },
    { index },
  );
  const described = (written: { iri: string; path: string }[]) =>
    written
      .filter(({ path }) => !path.startsWith("judgments/"))
      .map(({ iri }) => iri)
      .sort();
  assert.deepEqual(
    described(await matcher.run(["urn:x:a2"])),
    [
      "urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a47",
      "urn:uuid:6a1d4e83-9f2b-4c7a-8d36-5e8b2f1c9a48",
      "urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a60",
      "urn:uuid:0f0b7f3e-1d6a-4a4e-9a5b-1c2d3e4f5a61",
      "urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4",
      RULE_LIST,
    ].sort(),
  );
  assert.deepEqual(described(await matcher.run(["urn:x:a2"])), []);
  const rows = store.db
    .prepare(
      "SELECT count(*) AS n FROM other WHERE predicate = 'cascade:rowOfRuleListVersion'",
    )
    .get()?.["n"];
  assert.equal(rows, 3);
});

// M7: a recheck after a table's revision, on three allergies whose product codes one ingredient joins in version 1.
const SERIES = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f7";
const V1 = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f1";
const V2 = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f2";
const RXNORM = "http://www.nlm.nih.gov/research/umls/rxnorm/";

const allergies = [1, 2, 3]
  .map(
    (
      n,
    ) => `:m${n} a cascade:AllergyOrIntolerance . :m${n}v prov:specializationOf :m${n} ; cascade:allergenCode <${RXNORM}10${n}> .
:m${n}r a cascade:Revision ; cascade:revisionOf :m${n} ; cascade:version :m${n}v ; prov:wasGeneratedBy :done ; cascade:observedAsOf "2026-05-0${n}T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-05-0${n}T00:00:00Z"^^xsd:dateTime .`,
  )
  .join("\n");

/** Version rows giving the products named the one ingredient 7980. */
async function ingredientRows(products: readonly number[]) {
  const axioms = products
    .map(
      (n) =>
        `:axiom${n} owl:annotatedSource <${RXNORM}10${n}> ; owl:annotatedProperty <http://purl.obolibrary.org/obo/RO_0002248> ; owl:annotatedTarget <${RXNORM}7980> .`,
    )
    .join("\n");
  return parsed(
    `${PREFIXES}@prefix owl: <http://www.w3.org/2002/07/owl#> .\n${axioms}`,
    "rows.ttl",
  );
}

/**
 * A pod whose three allergies the matcher joined by version 1, and version 2 of the table, the pod naming it. Taken in
 * order of arrival, each compared with those before it (M3), they are two Sames: m1 with m2, and m3 with m1, the
 * least of the entry the first made.
 */
async function revisedStore(v2Products: readonly number[]) {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `${allergies}
<${SERIES}> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "1" .`,
  );
  await theSubjects(store);
  loadTableRows(store.db, V1, await ingredientRows([1, 2, 3]));
  const ingredient = await rule("same-active-ingredient-key-joined-first.rq");
  const matcher = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [ingredient],
  });
  await matcher.run(["urn:x:m1", "urn:x:m2", "urn:x:m3"]);
  await loadTurtle(
    store,
    "references/v2.ttl",
    `<${V2}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "2" ; prov:wasRevisionOf <${V1}> .
<${SERIES}> pav:hasCurrentVersion <${V2}> .`,
  );
  loadTableRows(store.db, V2, await ingredientRows(v2Products));
  return { store, matcher };
}

const matcherSames = (store: PodStore) =>
  store.db
    .prepare(
      `SELECT group_concat(member.member, ' ' ORDER BY member.member) AS members,
              (SELECT group_concat(used.source, ' ') FROM judgment_derived_from used
               WHERE used.judgment = judgment.iri AND used.source LIKE 'urn:uuid:3c0f%') AS tables
       FROM judgment JOIN judgment_member member ON member.judgment = judgment.iri
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher' GROUP BY judgment.iri ORDER BY members`,
    )
    .all()
    .map((row) => `${String(row["members"])} by ${String(row["tables"])}`);

test("a recheck writes nothing for a Same whose members the revised table still joins (M7)", async () => {
  const { store, matcher } = await revisedStore([1, 2, 3, 4]);
  assert.deepEqual(await matcher.recheck(), []);
  assert.deepEqual(matcherSames(store), [
    `urn:x:m1 urn:x:m2 by ${V1}`,
    `urn:x:m1 urn:x:m3 by ${V1}`,
  ]);
});

test("a recheck files nothing for a Same the revised table still joins, nor for one of which one member matches (M7)", async () => {
  const { store, matcher } = await revisedStore([1, 2]);
  assert.deepEqual(await matcher.recheck(), []);
  assert.deepEqual(matcherSames(store), [
    `urn:x:m1 urn:x:m2 by ${V1}`,
    `urn:x:m1 urn:x:m3 by ${V1}`,
  ]);
});

test("a recheck writes nothing when fewer than two members still match under the revised table (M7)", async () => {
  const { matcher } = await revisedStore([1]);
  assert.deepEqual(await matcher.recheck(), []);
});

test("a recheck asserts a Same alone under a rule list whose row for its rule carries another query hash (M7, M9)", async () => {
  const store = await sameCodeStore();
  const sameCode = await rule("same-code-key-joined-first.rq");
  const index = await parsed(
    `${PREFIXES}<urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> a cascade:ReferenceSeries .
<${RULE_LIST}> a prov:Entity ; prov:specializationOf <urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> .`,
    "references.ttl",
  );
  await new PodMatcher(
    store,
    vocabulary.layout,
    { version: RULE_LIST, rules: [sameCode] },
    { index },
  ).run(["urn:x:a2"]);
  const later = "urn:uuid:5b1d2c3e-4f50-4a61-8b72-93c4d5e6f708";
  const rechecking = new PodMatcher(store, vocabulary.layout, {
    version: later,
    rules: [{ ...sameCode, hash: "urn:x:another-hash" }],
  });
  const written = await rechecking.recheck();
  assert.deepEqual(
    written.map(({ path }) => path.split("/")[0]),
    ["judgments"],
  );
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT rule_list_version FROM matcher_assertion ORDER BY rule_list_version",
      )
      .all()
      .map((row) => String(row["rule_list_version"])),
    [later, RULE_LIST].sort(),
  );
  assert.deepEqual(await rechecking.recheck(), []);
});

// M7's lens part: a matcher Same counts only while its rule runs the query it was asserted with, and while each table
// version it used is current or has a current version that joins its members.
const countingSames = (store: PodStore) =>
  store.db
    .prepare(
      `SELECT group_concat(member.member, ' ' ORDER BY member.member) AS members
       FROM counting_judgment judgment JOIN judgment_member member ON member.judgment = judgment.iri
       WHERE judgment.attributed_to = 'cascade:CascadeMatcher' AND judgment.verdict = 'cascade:Same'
       GROUP BY judgment.iri ORDER BY members`,
    )
    .all()
    .map((row) => String(row["members"]));

test("a Same whose members the revised table still joins counts on after a recheck (M7)", async () => {
  const { store, matcher } = await revisedStore([1, 2, 3, 4]);
  await matcher.recheck();
  assert.deepEqual(countingSames(store), [
    "urn:x:m1 urn:x:m2",
    "urn:x:m1 urn:x:m3",
  ]);
});

test("a Same the revised table no longer joins counts no longer; the one it still joins counts (M7)", async () => {
  const { store, matcher } = await revisedStore([1, 2]);
  await matcher.recheck();
  assert.deepEqual(countingSames(store), ["urn:x:m1 urn:x:m2"]);
});

test("a Same of which fewer than two members match under the revised table counts no longer (M7)", async () => {
  const { store, matcher } = await revisedStore([1]);
  await matcher.recheck();
  assert.deepEqual(countingSames(store), []);
});

test("worked out without filing, the lens check writes nothing and leaves out a Same the revised table does not join (M7)", async () => {
  const { store, matcher } = await revisedStore([1, 2]);
  assert.deepEqual(await matcher.recheck(false), []);
  assert.deepEqual(countingSames(store), ["urn:x:m1 urn:x:m2"]);
});

/** What the everyday lens counts and finds stale, by the judgment's members. */
const lensOf = (store: PodStore) => ({
  counting: countingSames(store),
  stale: store.db
    .prepare(
      `SELECT group_concat(member.member, ' ' ORDER BY member.member) AS members
       FROM matcher_stale stale JOIN judgment_member member ON member.judgment = stale.judgment
       GROUP BY stale.judgment ORDER BY members`,
    )
    .all()
    .map((row) => String(row["members"])),
});

test("a Same a person's judgment replaced when the lens check was worked out, and the judgment's retraction brings back, is judged at the next session's first match, as in a store built whole (M7)", async () => {
  const list = {
    version: RULE_LIST,
    rules: [await rule("same-active-ingredient-key-joined-first.rq")],
  };
  const tables = {
    index: await parsed(
      `${PREFIXES}<${SERIES}> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "1" .
<${V2}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`,
      "references.ttl",
    ),
    rows: (version: string) =>
      ingredientRows(version === V1 ? [1, 2, 3] : [1, 2]),
  };
  const session = (store: PodStore) =>
    new StoreHeld(store).match(
      "urn:x:done",
      () => Promise.resolve(list),
      vocabulary.layout,
      tables,
    );
  const file = async (store: PodStore, path: string, turtle: string) => {
    await loadTurtle(store, path, turtle);
    workOutAll(store);
  };
  // The import that brought the allergies, and a person's judgment that replaces the Same of m1 with m3, which the
  // revised table no longer joins.
  const arrived = async () => {
    const { store } = await revisedStore([1, 2]);
    await file(
      store,
      "acts.ttl",
      `:done a cascade:DocumentImport ; prov:startedAtTime "2026-05-10T00:00:00Z"^^xsd:dateTime .
       :person a prov:Person .`,
    );
    return store;
  };
  const replaced = async (store: PodStore) => {
    const [same] = store.db
      .prepare(
        `SELECT judgment.iri FROM judgment JOIN judgment_member member ON member.judgment = judgment.iri
         WHERE judgment.attributed_to = 'cascade:CascadeMatcher' AND member.member = 'urn:x:m3'`,
      )
      .all();
    await file(
      store,
      "judgments/replacing.ttl",
      `:replacing a cascade:Judgment ; cascade:verdict cascade:Same ; dct:replaces <${String(same?.["iri"])}> ;
         prov:wasAttributedTo :person ; prov:generatedAtTime "2026-05-11T00:00:00Z"^^xsd:dateTime ;
         prov:hadMember :m1, :m3 .`,
    );
  };
  const retracted = (store: PodStore) =>
    file(
      store,
      "retractions/replacing.ttl",
      `:retraction a prov:Activity ; prov:invalidated :replacing ; prov:wasAssociatedWith :person ;
         prov:startedAtTime "2026-05-12T00:00:00Z"^^xsd:dateTime .`,
    );
  const kept = await arrived();
  await replaced(kept);
  await session(kept);
  await retracted(kept);
  await session(kept);
  const whole = await arrived();
  await replaced(whole);
  await retracted(whole);
  await session(whole);
  assert.deepEqual(lensOf(whole).stale, ["urn:x:m1 urn:x:m3"]);
  assert.deepEqual(lensOf(kept), lensOf(whole));
});

test("a Same the revised table joined when the lens check was worked out, whose member is revised to a code the table does not join, is judged at the next session's first match, as in a store built whole (M7)", async () => {
  const list = {
    version: RULE_LIST,
    rules: [await rule("same-active-ingredient-key-joined-first.rq")],
  };
  const tables = {
    index: await parsed(
      `${PREFIXES}<${SERIES}> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "1" .
<${V2}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`,
      "references.ttl",
    ),
    rows: () => ingredientRows([1, 2, 3]),
  };
  const session = (store: PodStore) =>
    new StoreHeld(store).match(
      "urn:x:later",
      () => Promise.resolve(list),
      vocabulary.layout,
      tables,
    );
  const file = async (store: PodStore, path: string, turtle: string) => {
    await loadTurtle(store, path, turtle);
    workOutAll(store);
  };
  // Version 2 joins all three allergies, so no Same is stale; a fourth allergy, which nothing joins, is what the first session
  // takes in. Then m2 is revised to a product code version 2 does not join.
  const arrived = async () => {
    const { store } = await revisedStore([1, 2, 3]);
    await file(
      store,
      "acts.ttl",
      `:later a cascade:DocumentImport ; prov:startedAtTime "2026-05-10T00:00:00Z"^^xsd:dateTime .
:m9 a cascade:AllergyOrIntolerance . :m9v prov:specializationOf :m9 ; cascade:allergenCode <${RXNORM}109> .
:m9r a cascade:Revision ; cascade:revisionOf :m9 ; cascade:version :m9v ; prov:wasGeneratedBy :later ; cascade:observedAsOf "2026-05-09T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-05-09T00:00:00Z"^^xsd:dateTime .`,
    );
    return store;
  };
  const revised = (store: PodStore) =>
    file(
      store,
      "revisions/m2.ttl",
      `:m2v2 prov:specializationOf :m2 ; cascade:allergenCode <${RXNORM}104> .
:m2r2 a cascade:Revision ; cascade:revisionOf :m2 ; cascade:version :m2v2 ; prov:wasGeneratedBy :later ; cascade:observedAsOf "2026-05-20T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-05-20T00:00:00Z"^^xsd:dateTime .`,
    );
  const kept = await arrived();
  await session(kept);
  assert.deepEqual(lensOf(kept).stale, []);
  await revised(kept);
  await session(kept);
  const whole = await arrived();
  await revised(whole);
  await session(whole);
  assert.deepEqual(lensOf(whole).stale, ["urn:x:m1 urn:x:m2"]);
  assert.deepEqual(lensOf(kept), lensOf(whole));
});

test("a Same whose rule the current rule list lacks counts no longer (M7)", async () => {
  const { store } = await revisedStore([1, 2, 3]);
  await new PodMatcher(store, vocabulary.layout, {
    version: "urn:uuid:5b1d2c3e-4f50-4a61-8b72-93c4d5e6f709",
    rules: [],
  }).recheck(false);
  assert.deepEqual(countingSames(store), []);
});

test("a Same whose rule now runs another query counts no longer until a recheck asserts it under the rule list (M7, N15)", async () => {
  const { store } = await revisedStore([1, 2, 3]);
  const ingredient = await rule("same-active-ingredient-key-joined-first.rq");
  const later = {
    version: "urn:uuid:5b1d2c3e-4f50-4a61-8b72-93c4d5e6f70a",
    rules: [{ ...ingredient, hash: "urn:x:another-hash" }],
  };
  await new PodMatcher(store, vocabulary.layout, later).recheck(false);
  assert.deepEqual(countingSames(store), []);
  await new PodMatcher(store, vocabulary.layout, later).recheck();
  assert.deepEqual(countingSames(store), [
    "urn:x:m1 urn:x:m2",
    "urn:x:m1 urn:x:m3",
  ]);
});

// M18: a rule list version that revises another files, once, a finding naming the matcher judgments its rows no
// longer reach.
const LATER = "urn:uuid:5b1d2c3e-4f50-4a61-8b72-93c4d5e6f70b";
const RULE_LISTS = `${PREFIXES}<urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> a cascade:ReferenceSeries .
<${RULE_LIST}> a prov:Entity ; prov:specializationOf <urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> .
<${LATER}> a prov:Entity ; prov:specializationOf <urn:uuid:f4e24578-cf10-48f7-b62b-6732550927a4> ; prov:wasRevisionOf <${RULE_LIST}> .`;

/** A pod whose allergies a1 and a2 the same-code rule joined under the first rule list version, and the later one. */
async function revisedRuleList(
  laterRules: (sameCode: MatcherRule) => MatcherRule[],
) {
  const store = await sameCodeStore();
  const sameCode = await rule("same-code-key-joined-first.rq");
  const index = await parsed(RULE_LISTS, "references.ttl");
  await new PodMatcher(
    store,
    vocabulary.layout,
    { version: RULE_LIST, rules: [sameCode] },
    { index },
  ).run(["urn:x:a2"]);
  const judgment = String(
    store.db
      .prepare(
        "SELECT iri FROM judgment WHERE attributed_to = 'cascade:CascadeMatcher'",
      )
      .get()?.["iri"],
  );
  const later = new PodMatcher(
    store,
    vocabulary.layout,
    { version: LATER, rules: laterRules(sameCode) },
    { index },
  );
  return { judgment, later };
}

const findings = (
  written: {
    path: string;
    triples: readonly (readonly { value: string }[])[];
  }[],
) =>
  written
    .filter(({ path }) => path.startsWith("findings/"))
    .map(({ triples }) =>
      triples
        .filter(([, p]) => !p?.value.endsWith("#type"))
        .map(
          ([, p, o]) =>
            `${String(p?.value.replace(/^.*[#/]/, ""))} ${String(o?.value)}`,
        )
        .sort(),
    );

test("a recheck under a rule list version that drops a rule files a finding naming the judgments it no longer reaches, once (M18)", async () => {
  const { judgment, later } = await revisedRuleList(() => []);
  assert.deepEqual(findings(await later.recheck()), [
    [
      "hasBody https://ns.cascadeprotocol.org/cascade#MatcherJudgmentsNoLongerReached",
      `hasTarget ${judgment}`,
      "motivatedBy http://www.w3.org/ns/oa#classifying",
      `noLongerReachedUnderRuleListVersion ${LATER}`,
    ],
  ]);
  assert.deepEqual(findings(await later.recheck()), []);
});

test("a recheck under a rule list version whose row runs the same query files no such finding (M18)", async () => {
  const { later } = await revisedRuleList((sameCode) => [sameCode]);
  assert.deepEqual(findings(await later.recheck()), []);
});

test("opening with a table version the pod did not name files the Sames its rows join and the earlier version's did not (O1)", async () => {
  const store = newPodStore();
  await loadTurtle(
    store,
    "records.ttl",
    `${allergies}
<${SERIES}> a cascade:ReferenceSeries ; cascade:tableKind cascade:ProductIngredients ; cascade:defaultTableVersion <${V1}> .
<${V1}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "1" .`,
  );
  await theSubjects(store);
  loadTableRows(store.db, V1, await ingredientRows([1, 2]));
  loadTableRows(store.db, V2, await ingredientRows([1, 2, 3]));
  const ingredient = await rule("same-active-ingredient-key-joined-first.rq");
  const matcher = () =>
    new PodMatcher(store, vocabulary.layout, {
      version: RULE_LIST,
      rules: [ingredient],
    });
  await matcher().run(["urn:x:m1", "urn:x:m2", "urn:x:m3"]);
  assert.deepEqual(matcherSames(store), [`urn:x:m1 urn:x:m2 by ${V1}`]);
  const v2 = await parsed(
    `${PREFIXES}<${V2}> a prov:Entity ; prov:specializationOf <${SERIES}> ; pav:version "2" ; prov:wasRevisionOf <${V1}> .`,
    "v2.ttl",
  );
  const opened = await matcher().open(
    [{ path: "references/v2.ttl", triples: v2 }],
    [ingredient],
  );
  assert.ok(opened.some(({ path }) => path === "references/v2.ttl"));
  assert.deepEqual(matcherSames(store), [
    `urn:x:m1 urn:x:m2 by ${V1}`,
    `urn:x:m1 urn:x:m3 by ${V2}`,
  ]);
  assert.deepEqual(
    await matcher().open(
      [{ path: "references/v2.ttl", triples: v2 }],
      [ingredient],
    ),
    [],
  );
});

test("opening under a rule list the pod's lacks files a Same of every pair the new rule joins (O1)", async () => {
  const store = await sameCodeStore();
  const sameCode = await rule("same-code-key-joined-first.rq");
  const opened = await new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [sameCode],
  }).open([], []);
  assert.deepEqual(
    opened.filter(({ path }) => path.startsWith("judgments/")).length,
    4,
  );
});

/** A record of the class whose one version says `says`, read from the document of one organization. */
const A_RECORD = (name: string, cls: string, says: string) => `
:${name} a cascade:${cls} . :${name}v prov:specializationOf :${name} ; ${says} .
:${name}r a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}v ; prov:wasDerivedFrom :document ;
  cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ; prov:generatedAtTime "2026-01-01T00:00:00Z"^^xsd:dateTime .
`;

test("a planned vaccination is compared by the time it is planned for: it joins a negative one of that day, never one given (M26)", async () => {
  const store = newPodStore();
  const shot = (name: string, says: string) =>
    A_RECORD(
      name,
      "Vaccination",
      `cascade:vaccineCode <https://ns.cascadeprotocol.org/codes/cvx/150> ; ${says}`,
    );
  await loadTurtle(
    store,
    "shots.ttl",
    [
      shot(
        "planned",
        'cascade:planned true ; cascade:plannedTime "2026-05-01"^^xsd:date',
      ),
      shot(
        "notDone",
        'cascade:workflowStatus "not-done" ; cascade:vaccinationOccurrenceTime "2026-05-01"^^xsd:date',
      ),
      shot(
        "given",
        'cascade:workflowStatus "completed" ; cascade:vaccinationOccurrenceTime "2026-05-01"^^xsd:date',
      ),
    ].join("\n"),
  );
  await theSubjects(store);
  const pairs = new PodMatcher(store, vocabulary.layout, {
    version: RULE_LIST,
    rules: [],
    negatives: meanings.negatives,
  })
    .matches(
      await rule("same-code-and-day-or-exact-time-key-joined-first.rq"),
      ["urn:x:planned", "urn:x:notDone", "urn:x:given"],
    )
    .map((pair) => pair.join(" "))
    .sort();
  assert.deepEqual(pairs, [
    "urn:x:notDone urn:x:planned",
    "urn:x:planned urn:x:notDone",
  ]);
});

test("a grown note is dated no earlier by the day written, else by the day indexed, never one against the other (R19)", async () => {
  const lines = [1, 2, 3, 4, 5].map(
    (n) =>
      `Visit ${n}: the plan of treatment is to go on as before, unchanged.`,
  );
  const grown = async (shorter: string, longer: string) => {
    const store = newPodStore();
    const note = (name: string, text: string, date: string) =>
      A_RECORD(
        name,
        "ClinicalNoteOrDocument",
        `cascade:noteOrDocumentTypeCode <http://loinc.org/rdf/18776-5> ; cascade:narrativeText """${text}""" ${date}`,
      );
    await loadTurtle(
      store,
      "notes.ttl",
      `:org a cascade:Organization . :document a prov:Entity ; prov:wasAttributedTo :org .
       ${note("short", lines.join("\n"), shorter)}
       ${note("long", [...lines, "Visit 6: stop."].join("\n"), longer)}`,
    );
    await theSubjects(store);
    return new PodMatcher(store, vocabulary.layout, {
      version: RULE_LIST,
      rules: [],
    }).matches(
      await rule("same-note-type-and-text-grown-within-one-organization.rq"),
      ["urn:x:short", "urn:x:long"],
    ).length;
  };
  const written = (day: string) =>
    `; cascade:noteOrDocumentDate "${day}"^^xsd:date`;
  const indexed = (day: string) =>
    `; cascade:noteOrDocumentIndexedDate "${day}"^^xsd:date`;
  assert.equal(await grown(indexed("2026-01-01"), indexed("2026-02-01")), 2);
  assert.equal(await grown(indexed("2026-02-01"), indexed("2026-01-01")), 0);
  assert.equal(await grown(written("2026-01-01"), indexed("2026-02-01")), 0);
  assert.equal(await grown(indexed("2026-01-01"), ""), 2);
  assert.equal(
    await grown(
      written("2026-01-01") + indexed("2026-03-01"),
      written("2026-02-01") + indexed("2026-01-01"),
    ),
    2,
  );
});

test("a third grown note counts unless like with like shows it dated earlier, to the year or month where that is all it states (R19)", async () => {
  const lines = [1, 2, 3, 4, 5].map(
    (n) =>
      `Visit ${n}: the plan of treatment is to go on as before, unchanged.`,
  );
  const joined = async (third: string) => {
    const store = newPodStore();
    const note = (name: string, last: string[], date: string) =>
      A_RECORD(
        name,
        "ClinicalNoteOrDocument",
        `cascade:noteOrDocumentTypeCode <http://loinc.org/rdf/18776-5> ; cascade:narrativeText """${[...lines, ...last].join("\n")}""" ${date}`,
      );
    await loadTurtle(
      store,
      "notes.ttl",
      `:org a cascade:Organization . :document a prov:Entity ; prov:wasAttributedTo :org .
       ${note("short", [], '; cascade:noteOrDocumentDate "2026-03-04"^^xsd:date')}
       ${note("long", ["Visit 6: stop."], '; cascade:noteOrDocumentDate "2026-04-01"^^xsd:date')}
       ${note("third", ["Visit 6: go on."], third)}`,
    );
    await theSubjects(store);
    return (
      new PodMatcher(store, vocabulary.layout, {
        version: RULE_LIST,
        rules: [],
      }).matches(
        await rule("same-note-type-and-text-grown-within-one-organization.rq"),
        ["urn:x:short", "urn:x:long"],
      ).length > 0
    );
  };
  const written = (value: string, type: string) =>
    `; cascade:noteOrDocumentDate "${value}"^^xsd:${type}`;
  // Not shown earlier, so counted: the two joined by nothing.
  assert.equal(await joined(written("2026", "gYear")), false);
  assert.equal(await joined(written("2026-03", "gYearMonth")), false);
  assert.equal(await joined(written("2026-03-04", "date")), false);
  assert.equal(await joined(""), false);
  assert.equal(
    await joined('; cascade:noteOrDocumentIndexedDate "2020-01-01"^^xsd:date'),
    false,
  );
  // Shown earlier: not counted.
  assert.equal(await joined(written("2025", "gYear")), true);
  assert.equal(await joined(written("2026-02", "gYearMonth")), true);
  assert.equal(await joined(written("2026-03-03", "date")), true);
});
