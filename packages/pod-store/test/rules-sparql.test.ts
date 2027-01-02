import assert from "node:assert/strict";
import { test } from "node:test";
import {
  iri,
  literal,
  OxigraphStore,
  readText,
  type Term,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import { BloodPressure } from "../src/blood-pressure.js";
import { CurrentRevisions, long, type PodStore, Reads } from "../src/index.js";
import { instantKey } from "../src/instant.js";
import { loadTableRows, TABLES_INDEX } from "../src/tables.js";
import { Disagreements, isOfAResult } from "../src/disagreements.js";
import { Facts } from "../src/facts.js";
import { PodMatcher } from "../src/matcher.js";
import { keepNegatives } from "../src/negatives.js";
import { EntryRows, newPodStore } from "../src/node.js";
import { derivationsOf } from "./derive.js";
import { loadTurtle, PREFIXES as TURTLE, workOutAll } from "./derived.js";
import { CASES, filesOf, randomCases } from "./differing-results.js";
import { ADDRESS, fixtureNames, parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { matcherRules, ruleListOf } from "./rule-list.js";
import { fixtureStore } from "./table-rows.js";

// Every rule of the vocabulary the store works out in SQL or TypeScript, run as the vocabulary writes it, gives what the
// store gives: on every fixture. A derivation is read by the term it constructs, after the derivations and the
// everyday lens have run over what the store writes back out and the rows of the fixture's tables; a table query and a
// matcher query are run themselves. The SPARQL is the expected answer: it is the rule.
//
// Derivations the store has no output for, so that nothing here compares: sightings.rq, withdrawn-states.rq,
// states-given-live-after-a-withdrawal.rq, sightings-set-aside-by-a-withdrawal.rq, candidate-sightings.rq and the pulls later ones supersede (the store gives what they come to, each revision they leave), the candidate members and entry-sightings.rq (it
// keeps the members picked),
// speaking-members.rq (the members picked are what it comes to), active-medications.rq, prescriptions-in-order.rq and prescriptions-put-aside.rq (the members picked are what they come
// to), what directions-that-differ.rq compares, revision-judgments.rq, current-revisions-judged-before.rq, same-pairs.rq, different-pairs.rq, same-organizations.rq, same-records-under-same-servers.rq
// and narrative-texts-as-trimmed-lines.rq (it keeps the entries they make, `entry_member`). The reads are compared by
// reads-sparql.test.ts.

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PREFIXES = `PREFIX cascade: <${CASCADE}>
PREFIX pav: <http://purl.org/pav/>
PREFIX prov: <http://www.w3.org/ns/prov#>
`;

/** One rule: the query it is, the rows the rule gives over the derived union, and the rows the store gives. */
interface Rule {
  readonly query: string;
  /** Which of the query's answers this one compares, where it gives several. */
  readonly of?: string;
  readonly rule: (union: Union) => Promise<string[]>;
  readonly store: (
    store: PodStore,
    tables: Tables,
  ) => Promise<string[]> | string[];
}

/** The fixture's table rows, by the version each is in, and the statements the store writes back out. */
interface Tables {
  readonly rows: ReadonlyMap<string, readonly Triple[]>;
  readonly statements: readonly Triple[];
}

/** What a derivation constructed, read back by a SELECT over the derived union. */
const derived =
  (select: string) =>
  async (union: Union): Promise<string[]> =>
    rowsOf(union, PREFIXES + select);

/** The query file itself, run over the derived union. */
const itself =
  (query: string) =>
  async (union: Union): Promise<string[]> =>
    rowsOf(union, await readText(vocabulary.files, `queries/${query}`));

async function rowsOf(union: Union, query: string): Promise<string[]> {
  const { variables, rows } = await union.select(query);
  return rows.map((row) =>
    variables.map((name) => cell(row.get(name))).join(" | "),
  );
}

function cell(term: Term | undefined): string {
  return term === undefined ? "" : term.value;
}

/** The store's rows for a SQL query, each column's value, an IRI long, joined. */
const sql =
  (query: string, iris: readonly string[] = []) =>
  (store: PodStore): string[] =>
    store.db
      .prepare(query)
      .all()
      .map((row) =>
        Object.entries(row)
          .map(([column, value]) =>
            value === null || value === undefined
              ? ""
              : iris.includes(column)
                ? long(String(value))
                : String(value),
          )
          .join(" | "),
      );

/**
 * The store's rows with a UTC offset written as the engine answers it: it reads 07:30:00+00:00 as a value and answers
 * 07:30:00Z, and the store keeps the date as its source wrote it. Every other offset is compared as written.
 */
function asAnswered(rows: string[]): string[] {
  return rows.map((row) =>
    row
      .split(" | ")
      .map((cell) =>
        cell.replace(
          /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d*?[1-9])?)(?:\.?0+)?(?:Z|[+-]00:00)$/,
          "$1Z",
        ),
      )
      .join(" | "),
  );
}

/** The rows with each time as the store keeps an instant. */
const asInstants = (rows: readonly string[]): string[] =>
  rows.map((row) =>
    row
      .split(" | ")
      .map(
        (each) =>
          instantKey(each, "http://www.w3.org/2001/XMLSchema#dateTime") ?? each,
      )
      .join(" | "),
  );

/** A lifecycle as the store's row writes it (`entered-in-error`), as the vocabulary's class. */
function lifecycleClass(word: string): string {
  return `${CASCADE}Medication${word
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")}`;
}

const RULES: readonly Rule[] = [
  {
    query: "derivations/records.rq",
    rule: derived(
      "SELECT ?record ?kind WHERE { ?record a cascade:Record ; cascade:recordKind ?kind }",
    ),
    store: sql(
      `SELECT record.iri, record_kind.kind_word FROM record
       JOIN record_kind ON record_kind.class = record.kind WHERE record_kind.clinical = 1`,
      ["iri"],
    ),
  },
  {
    query: "derivations/current-revisions.rq",
    rule: derived(
      "SELECT ?record ?revision ?version WHERE { ?record cascade:currentRevision ?revision ; pav:hasCurrentVersion ?version }",
    ),
    store: sql("SELECT record, revision, version FROM current", [
      "record",
      "revision",
      "version",
    ]),
  },
  {
    query: "derivations/current-revision-candidates.rq",
    rule: async (union) =>
      asInstants(
        await derived(
          `SELECT ?record ?revision ?basis ?seen WHERE {
             ?record cascade:currentRevisionCandidate ?revision . ?revision cascade:lastObservedAsOfBasis ?basis .
             OPTIONAL { ?revision cascade:lastObservedAsOf ?seen } }`,
        )(union),
      ),
    store: (store) => {
      const ladder = new CurrentRevisions(store.db);
      return store.db
        .prepare(
          "SELECT DISTINCT record FROM revision WHERE record IS NOT NULL",
        )
        .all()
        .flatMap(({ record }) =>
          ladder
            .candidates(String(record))
            // The rule ranks no revision that states no time, which the store keeps last.
            .filter(({ basis }) => basis !== null)
            .map(({ iri: revision, basis, instant }) =>
              [
                long(String(record)),
                long(revision),
                long(basis ?? ""),
                instant ?? "",
              ].join(" | "),
            ),
        );
    },
  },
  {
    // One reason for a record, as review.rq gives it: no basis where any of its picks has none; and one revision of a state.
    query: "derivations/unsettled-picks.rq",
    rule: derived(
      `SELECT ?record ?how ?named WHERE {
         ?record cascade:pickedByTimeOver|cascade:pickedWithNoBasisOver ?named . ?named cascade:version ?state
         FILTER NOT EXISTS {
           ?record cascade:pickedByTimeOver|cascade:pickedWithNoBasisOver ?instead . ?instead cascade:version ?state
           FILTER (STR(?instead) < STR(?named)) }
         BIND (IF(EXISTS { ?record cascade:pickedWithNoBasisOver ?any }, "no-basis", "observed-later") AS ?how) }`,
    ),
    store: (store) => {
      const ladder = new CurrentRevisions(store.db);
      const records = store.db
        .prepare(
          "SELECT DISTINCT record FROM revision WHERE record IS NOT NULL",
        )
        .all()
        .map(({ record }) => String(record));
      return ladder
        .reviewed(records)
        .flatMap(({ record, how, revisions }) =>
          how === undefined
            ? []
            : revisions
                .filter((revision) => revision !== ladder.pick(record)?.iri)
                .map((revision) =>
                  [long(record), how, long(revision)].join(" | "),
                ),
        );
    },
  },
  {
    query: "derivations/entries.rq",
    rule: derived(
      "SELECT ?record ?entry WHERE { ?record cascade:inEntry ?entry }",
    ),
    store: sql("SELECT record, entry FROM entry_member", ["record", "entry"]),
  },
  {
    query: "derivations/entry-picks.rq",
    of: "lead",
    rule: derived(
      "SELECT ?entry ?lead WHERE { ?entry cascade:leadMember ?lead }",
    ),
    store: sql("SELECT iri, lead FROM entry", ["iri", "lead"]),
  },
  {
    query: "derivations/entry-values.rq",
    of: "status",
    rule: derived(
      "SELECT ?entry ?from WHERE { ?entry cascade:statusFrom ?from }",
    ),
    store: sql(
      "SELECT iri, status_from FROM entry WHERE status_from IS NOT NULL",
      ["iri", "status_from"],
    ),
  },
  {
    // The store keeps the member a value is from only where that is not the lead (C6g).
    query: "derivations/entry-values.rq",
    of: "value",
    rule: derived(
      `SELECT ?entry ?from WHERE { ?entry cascade:valueFrom ?from ; cascade:leadMember ?lead FILTER (?from != ?lead) }`,
    ),
    store: sql(
      "SELECT iri, value_from FROM entry WHERE value_from IS NOT NULL",
      ["iri", "value_from"],
    ),
  },
  {
    // The store keeps the date the member gives, not the member: the rule's member's current version's date, an
    // allergy's its onset.
    query: "derivations/entry-picks.rq",
    of: "date",
    rule: derived(
      `SELECT DISTINCT ?entry ?date WHERE {
         { ?entry cascade:dateFrom ?from . ?from pav:hasCurrentVersion/cascade:displayDate ?date }
         UNION
         { ?entry cascade:onsetDateFrom ?from . ?from pav:hasCurrentVersion/cascade:onsetDate ?date } }`,
    ),
    store: (store) =>
      asAnswered(
        sql("SELECT iri, date FROM entry WHERE date IS NOT NULL", ["iri"])(
          store,
        ),
      ),
  },
  {
    query: "derivations/top-criticalities.rq",
    rule: derived(
      "SELECT ?entry ?top WHERE { ?entry cascade:topCriticality ?top }",
    ),
    store: sql(
      "SELECT iri, criticality FROM entry WHERE criticality IS NOT NULL",
      ["iri"],
    ),
  },
  {
    query: "derivations/top-severities.rq",
    rule: derived(
      `SELECT ?entry ?top ?notRanked WHERE {
         { SELECT DISTINCT ?entry WHERE {
             { ?entry cascade:topSeverity ?a } UNION { ?entry cascade:topSeverityNotRanked ?b } } }
         OPTIONAL { ?entry cascade:topSeverity ?top }
         OPTIONAL { ?entry cascade:topSeverityNotRanked ?notRanked } }`,
    ),
    // The rule states a flag only when it holds, and a severity only when one ranks.
    store: (store) =>
      sql(
        `SELECT iri, severity, CASE severity_not_ranked WHEN 1 THEN 'true' END FROM entry
         WHERE severity IS NOT NULL OR severity_not_ranked = 1`,
        ["iri"],
      )(store),
  },
  {
    // The row's range is the node of the one normal range for everyone, else the entry says how many ranges there are.
    query: "derivations/row-ranges.rq",
    rule: derived(
      `SELECT DISTINCT ?entry ?range ?count WHERE {
         { SELECT DISTINCT ?entry WHERE { { ?entry cascade:rowRange [] } UNION { ?entry cascade:rangeCount [] } } }
         OPTIONAL { ?entry cascade:rowRange ?range }
         OPTIONAL { ?entry cascade:rangeCount ?count } }`,
    ),
    store: sql(
      `SELECT iri, range_node, range_count FROM entry
       WHERE range_node IS NOT NULL OR range_count IS NOT NULL`,
      ["iri", "range_node"],
    ),
  },
  {
    // A systolic and the diastolic shown beside it: inside one observation or one panel, never across (C6d).
    query: "derivations/blood-pressure-pairs.rq",
    rule: derived(
      "SELECT ?systolic ?diastolic WHERE { ?systolic cascade:pairedDiastolic ?diastolic }",
    ),
    store: (store) =>
      new BloodPressure(store.db)
        .all()
        .map(
          ({ systolic, diastolic }) => `${long(systolic)} | ${long(diastolic)}`,
        ),
  },
  {
    query: "derivations/medication-lifecycles.rq",
    rule: derived(
      `SELECT ?record ?class WHERE {
         ?record a cascade:PrescribedOrReportedMedication ; cascade:currentVersionStatusLifecycle ?class }`,
    ),
    store: sql("SELECT record, lifecycle FROM medication", [
      "record",
      "lifecycle",
    ]),
  },
  {
    // An entry's lifecycle is the one its row shows as its status.
    query: "derivations/medication-and-medication-dispense-entry-lifecycles.rq",
    rule: derived(
      `SELECT ?entry ?class WHERE {
         ?member a cascade:PrescribedOrReportedMedication ; cascade:inEntry ?entry .
         ?entry cascade:statusLifecycle ?class }`,
    ),
    store: (store) =>
      sql(
        "SELECT iri, status FROM entry WHERE kind = 'cascade:PrescribedOrReportedMedication'",
        ["iri"],
      )(store).map((row) => {
        const [entry = "", word = ""] = row.split(" | ");
        return `${entry} | ${lifecycleClass(word === "" ? "unknown" : word)}`;
      }),
  },
  {
    query: "derivations/members-passed-over.rq",
    rule: derived(
      "SELECT ?record WHERE { ?entry cascade:passedOverMember ?record }",
    ),
    store: sql("SELECT record FROM entry_member WHERE passed_over = 1", [
      "record",
    ]),
  },
  {
    // Which member differs from which other is not kept: the flag of each member that differs from one is (C6f).
    query: "derivations/directions-that-differ.rq",
    rule: derived(
      "SELECT DISTINCT ?record WHERE { ?record cascade:directionsDifferFrom [] }",
    ),
    store: sql("SELECT record FROM entry_member WHERE directions_differ = 1", [
      "record",
    ]),
  },
  {
    query: "derivations/negative-members.rq",
    rule: derived(
      "SELECT DISTINCT ?record WHERE { ?record cascade:currentVersionNegativeStatement [] }",
    ),
    store: sql("SELECT record FROM entry_member WHERE negative = 1", [
      "record",
    ]),
  },
  ...(
    [
      ["do-not-take", "besideDoNotTake", "do-not-take-disagreements"],
      ["says-no", "besideSaysNo", "says-no-disagreements"],
      ["one-not-taken", "besideNotTaken", "not-taken-beside-in-use"],
    ] as const
  ).map(([word, property, query]): Rule => ({
    query: `derivations/${query}.rq`,
    rule: derived(
      `SELECT ?record ?other WHERE { ?record cascade:${property} ?other }`,
    ),
    store: (store) =>
      new Disagreements(store.db)
        .all()
        .filter((pair) => pair.word === word)
        .map(({ record, other }) => `${long(record)} | ${long(other)}`),
  })),
  {
    query: "derivations/results-beside-the-one-shown.rq",
    of: "words",
    rule: derived(
      `SELECT ?record ?word ?other WHERE {
         VALUES (?property ?word) { (cascade:besideDifferentResultValue "different-result-values")
           (cascade:besideDifferentResultUnit "different-result-units")
           (cascade:besideCriticalValueNotShown "critical-value-not-shown") (cascade:besideFlagNotShown "flag-not-shown")
           (cascade:besideFlagWordsNotShown "flag-words-not-shown") }
         ?record ?property ?other }`,
    ),
    store: (store) =>
      new Disagreements(store.db)
        .all()
        .filter(({ word }) => isOfAResult(word))
        .map(
          ({ record, word, other }) =>
            `${long(record)} | ${word} | ${long(other)}`,
        ),
  },
  {
    query: "derivations/results-beside-the-one-shown.rq",
    of: "flags",
    rule: derived(
      `SELECT ?entry ?flag WHERE { ?entry cascade:showsFlag ?flag }`,
    ),
    store: sql(
      "SELECT entry.iri, flag.value AS flag FROM entry, json_each(entry.result_flag) flag",
      ["iri"],
    ),
  },
  {
    query: "derivations/results-beside-the-one-shown.rq",
    of: "the words of flags",
    rule: derived(
      `SELECT ?entry ?words WHERE { ?entry cascade:showsFlagWords ?words }`,
    ),
    store: sql(
      "SELECT entry.iri, words.value AS words FROM entry, json_each(entry.result_flag_words) words",
      ["iri"],
    ),
  },
  {
    query: "derivations/results-beside-the-one-shown.rq",
    of: "components",
    rule: derived(
      `SELECT DISTINCT ?entry ?code ?flag WHERE {
         ?entry cascade:showsFlaggedComponent ?part . ?part cascade:resultInterpretationCode ?flag ; cascade:testCode ?code
         FILTER (!STRENDS(STR(?flag), "/N")) }`,
    ),
    store: sql(
      `SELECT DISTINCT entry.iri, code.value AS code, flag.value AS flag
       FROM entry, json_each(entry.result_components) part, json_each(part.value, '$.codes') code, json_each(part.value, '$.flags') flag`,
      ["iri"],
    ),
  },
  {
    query: "derivations/medication-exposure-periods.rq",
    rule: derived(
      `SELECT ?record ?start ?startBasis ?end ?endBasis ?ongoing WHERE {
         ?record a cascade:PrescribedOrReportedMedication .
         OPTIONAL { ?record cascade:medicationExposureStart ?start }
         OPTIONAL { ?record cascade:medicationExposureStartBasis ?startBasis }
         OPTIONAL { ?record cascade:medicationExposureEnd ?end }
         OPTIONAL { ?record cascade:medicationExposureEndBasis ?endBasis }
         OPTIONAL { ?record cascade:medicationExposureOngoing ?ongoing }
         FILTER (BOUND(?start) || BOUND(?end) || BOUND(?ongoing)) }`,
    ),
    // The rule states ongoing only when it is.
    store: (store) =>
      sql(
        `SELECT record, exposure_start,
                CASE exposure_start_basis WHEN 'use-start' THEN '${CASCADE}ExposureFromUseStart'
                    WHEN 'use-time' THEN '${CASCADE}ExposureFromUseTime'
                  WHEN 'planned-start' THEN '${CASCADE}ExposureFromPlannedStart'
                  WHEN 'written-date' THEN '${CASCADE}ExposureFromWrittenDate' END,
                exposure_end,
                CASE exposure_end_basis WHEN 'use-end' THEN '${CASCADE}ExposureToUseEnd'
                  WHEN 'supply-end' THEN '${CASCADE}ExposureToSupplyEnd'
                  WHEN 'planned-end' THEN '${CASCADE}ExposureToPlannedEnd' END,
                CASE ongoing WHEN 1 THEN 'true' END FROM medication
         WHERE exposure_start IS NOT NULL OR exposure_end IS NOT NULL OR ongoing = 1`,
        ["record"],
      )(store),
  },
  {
    query: "derivations/subjects.rq",
    rule: derived(
      `SELECT ?record WHERE {
         ?record cascade:currentRevision [] ; pav:hasCurrentVersion [] .
         FILTER NOT EXISTS { ?record cascade:subject [] } }`,
    ),
    store: sql("SELECT record FROM not_the_subjects", ["record"]),
  },
  {
    query: "derivations/excluded-*.rq",
    rule: derived(
      `SELECT ?record ?reason ?because WHERE {
         ?record cascade:leftOutFor ?out . ?out cascade:leftOutReason ?reason .
         OPTIONAL { ?out cascade:leftOutBecauseOf ?because } }`,
    ),
    store: (store) =>
      new Reads(store.db)
        .leftOut()
        .map(({ record, reason, because }) =>
          [record, reason, because ?? ""].join(" | "),
        ),
  },
  {
    query: "lenses/everyday.rq",
    rule: derived(
      "SELECT ?judgment WHERE { ?judgment cascade:countsUnderLens true }",
    ),
    store: sql("SELECT iri FROM counting_judgment", ["iri"]),
  },
  {
    query: "derivations/lapsed-sames.rq",
    rule: derived("SELECT ?judgment WHERE { ?judgment cascade:lapsed true }"),
    store: sql(
      `SELECT judgment FROM matcher_stale stale
       WHERE NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = stale.judgment)
         AND NOT EXISTS (SELECT 1 FROM matcher_unmet WHERE matcher_unmet.judgment = stale.judgment)`,
      ["judgment"],
    ),
  },
  {
    query: "tables/joined-by.rq",
    rule: itself("tables/joined-by.rq"),
    store: (store) =>
      new Facts(store.db)
        .joinedBy()
        .map(({ entry, used }) => `${entry} | ${used}`),
  },
  {
    // The pod answers it over its medication entries as the store gives them, beside the tables' rows.
    query: "tables/medication-classes-through-precise-ingredients.rq",
    rule: itself("tables/medication-classes-through-precise-ingredients.rq"),
    store: (store, tables) =>
      overEntries(
        tables,
        "tables/medication-classes-through-precise-ingredients.rq",
        new Facts(store.db)
          .medicationHistory()
          .flatMap(({ entry, lead, listedAsTaken, medication, code }) => {
            if (code === undefined || code === null || medication === undefined)
              return [];
            const version = iri(`${lead}#current`);
            return [
              [iri(entry), iri(`${CASCADE}leadMember`), iri(lead)],
              [
                iri(lead),
                iri("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"),
                iri(`${CASCADE}PrescribedOrReportedMedication`),
              ],
              [
                iri(lead),
                iri("http://purl.org/pav/hasCurrentVersion"),
                version,
              ],
              [version, iri(`${CASCADE}drugName`), literal(medication)],
              [version, iri(`${CASCADE}rxNormCode`), iri(code)],
              ...(listedAsTaken === true
                ? [
                    [
                      iri(entry),
                      iri(`${CASCADE}listedAsTaken`),
                      literal(
                        "true",
                        "http://www.w3.org/2001/XMLSchema#boolean",
                      ),
                    ] as Triple,
                  ]
                : []),
            ] as Triple[];
          }),
      ),
  },
  {
    // The pod answers it over its lab result entries as the store gives them, beside the tables' rows.
    query: "tables/panel-results.rq",
    rule: itself("tables/panel-results.rq"),
    store: (store, tables) => {
      const facts = new Facts(store.db);
      // What says a lead is no result, as the pod passes it (cascade-runtime/src/pod.ts).
      const says = facts
        .leadStatements(undefined, [
          `${CASCADE}statedAbsent`,
          `${CASCADE}workflowStatus`,
        ])
        .map(
          ({ lead, predicate, value }) =>
            [
              iri(`${lead}#current`),
              iri(predicate),
              predicate.endsWith("statedAbsent")
                ? literal(
                    value === "1" ? "true" : value,
                    "http://www.w3.org/2001/XMLSchema#boolean",
                  )
                : literal(value),
            ] as Triple,
        );
      return overEntries(tables, "tables/panel-results.rq", [
        ...says,
        ...facts.labResults().flatMap((lab) => {
          if (lab.code === undefined || lab.code === null) return [];
          const version = iri(`${lab.lead}#current`);
          return [
            [iri(lab.entry), iri(`${CASCADE}leadMember`), iri(lab.lead)],
            [
              iri(lab.lead),
              iri("http://purl.org/pav/hasCurrentVersion"),
              version,
            ],
            [version, iri(`${CASCADE}testCode`), iri(lab.code)],
          ] as Triple[];
        }),
      ]);
    },
  },
];

/** A fixture's table rows, by the version each is in, from its rows.trig. */
async function tableRows(fixture: string): Promise<Map<string, Triple[]>> {
  const folder = `tests/fixtures/${fixture}/`;
  const path = `${folder}rows.trig`;
  const found = new Map<string, Triple[]>();
  if (!(await vocabulary.files.list(folder)).includes(path)) return found;
  const trig = await readText(vocabulary.files, path);
  const prefixes = trig
    .split("\n")
    .filter((line) => line.startsWith("@prefix"))
    .join("\n");
  for (const [, graph = "", body = ""] of trig.matchAll(
    /^(\S+)\s*\{([\s\S]*?)^\}/gm,
  )) {
    const [named] = await parsed(
      `${prefixes}\n${graph} ${graph} ${graph} .`,
      path,
    );
    found.set(
      named?.[0].value ?? "",
      await parsed(`${prefixes}\n${body}`, path),
    );
  }
  return found;
}

/** A table query over the entries given, the fixture's table rows and the pod's descriptions of its tables. */
async function overEntries(
  { rows, statements }: Tables,
  query: string,
  entries: readonly Triple[],
): Promise<string[]> {
  if (entries.length === 0) return [];
  const union = new Union(new OxigraphStore());
  await union.add(entries, "urn:cascade:entries");
  await union.add(
    statements.filter(([, p]) => DESCRIBES.has(p.value)),
    "urn:cascade:references",
  );
  for (const [version, triples] of rows)
    await union.store.add([...triples], { graph: version });
  return rowsOf(union, await readText(vocabulary.files, `queries/${query}`));
}

/** What a pod says of its tables that a table query reads: the version a series has, and the kind of the series. */
const DESCRIBES = new Set([
  "http://www.w3.org/ns/prov#specializationOf",
  `${CASCADE}tableKind`,
]);

const matchers = new WeakMap<PodStore, PodMatcher>();

/** The store's matcher, made once for all its rules: making one prepares every statement it has, which takes longer than the rules do. */
function matcherOf(store: PodStore): PodMatcher {
  let found = matchers.get(store);
  if (found === undefined) {
    found = new PodMatcher(store, vocabulary.layout, {
      version: "urn:cascade:rules",
      rules: [],
    });
    matchers.set(store, found);
  }
  return found;
}

/**
 * Each matcher rule: its query over the derived union, each `?record` a record of the rule's classes with a current
 * version, against what the store's comparison matches each such record with.
 */
const MATCHER: readonly Rule[] = (await matcherRules()).map((rule) => {
  const query = rule.query.slice("queries/".length);
  const classes = [...rule.appliesTo].map((each) => `<${each}>`).join(" ");
  return {
    query,
    rule: async (union) => {
      const records = new Set(
        await rowsOf(
          union,
          `${PREFIXES}SELECT DISTINCT ?record WHERE { VALUES ?class { ${classes} } ?record a ?class ; pav:hasCurrentVersion [] }`,
        ),
      );
      return (await itself(query)(union)).filter((row) =>
        records.has(row.split(" | ")[0] ?? ""),
      );
    },
    store: (store) =>
      matcherOf(store)
        .matches(
          rule,
          store.db
            .prepare(
              `SELECT DISTINCT current.record FROM current
               JOIN is_a ON is_a.subject = current.record`,
            )
            .all()
            .map((row) => String(row["record"]))
            .filter((record) =>
              store.db
                .prepare("SELECT class FROM is_a WHERE subject = ?")
                .all(record)
                .some((row) => rule.appliesTo.has(long(String(row["class"])))),
            ),
          false,
        )
        .map((pair) => pair.join(" | ")),
  };
});

const KEPT = `${CASCADE}membersJoinedByCurrentTableVersion`;

/**
 * M7's term a runtime derives just before the lens: a matcher Same that used an older version of a series whose current
 * version joins its members, as the query of the Same's rule gives with one member as `?record` and each other member
 * as `?other` under that version.
 */
async function samesStillJoined(union: Union): Promise<Triple[]> {
  const found = new Map<
    string,
    { rule: string; now: string; members: string[] }
  >();
  for (const row of await rowsOf(
    union,
    `${PREFIXES}SELECT DISTINCT ?j ?rule ?now ?member WHERE {
       ?j cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ; cascade:matcherRule ?rule ;
          prov:hadMember ?member ; prov:wasDerivedFrom ?input .
       ?input prov:specializationOf ?series .
       ?series a cascade:ReferenceSeries ; pav:hasCurrentVersion ?now .
       FILTER (?now != ?input) }`,
  )) {
    const [j = "", rule = "", now = "", member = ""] = row.split(" | ");
    const key = `${j} ${now}`;
    const same = found.get(key) ?? { rule, now, members: [] };
    same.members.push(member);
    found.set(key, same);
  }
  const queries = new Map(
    (await matcherRules()).map((rule) => [rule.term, rule.query]),
  );
  const kept: Triple[] = [];
  for (const [key, { rule, now, members }] of found) {
    const query = queries.get(rule);
    if (query === undefined) continue;
    const rows = new Set(
      await rowsOf(union, await readText(vocabulary.files, query)),
    );
    if (
      members.some((record) =>
        members.every(
          (other) =>
            other === record || rows.has(`${record} | ${other} | ${now}`),
        ),
      )
    )
      kept.push([iri(key.split(" ")[0] ?? ""), iri(KEPT), iri(now)]);
  }
  return kept;
}

const ENDED = `${CASCADE}membersNoLongerJoined`;

/**
 * M28's term a runtime derives just before the lens: a matcher Same a member of which has another current version than it
 * was made from, or that rests on a condition's number (R23), whose rule gives no one of its members with each of the
 * others, or that joins one that says yes with one that does not, over the pod as it is derived while every such Same
 * counts. Conditions of the second kind the lens keeps apart itself. Of the others that say no, those that say it as
 * `says-no` does (C6h) stay with one that says yes in a Same made while none was negative, but of an allergy, a vaccination
 * or a procedure, which are marked between two entries. Not one of a medication's rule.
 */
async function samesEnded(counted: Union): Promise<Triple[]> {
  const found = new Map<string, { rule: string; members: string[] }>();
  for (const row of await rowsOf(
    counted,
    `${PREFIXES}SELECT DISTINCT ?j ?rule ?member WHERE {
       ?j cascade:verdict cascade:Same ; prov:wasAttributedTo cascade:CascadeMatcher ; cascade:matcherRule ?rule ;
          prov:hadMember ?member .
       FILTER (?rule = cascade:SameConditionBusinessIdentifierWithinOneOrganizationRule || EXISTS {
         ?j prov:hadMember ?changed . ?changed cascade:recordKind [] ; pav:hasCurrentVersion ?version .
         FILTER NOT EXISTS { ?j prov:wasDerivedFrom ?version } }) }`,
  )) {
    const [j = "", rule = "", member = ""] = row.split(" | ");
    const same = found.get(j) ?? { rule, members: [] };
    same.members.push(member);
    found.set(j, same);
  }
  if (found.size === 0) return [];
  const rules = new Map(
    (await matcherRules()).map((rule) => [rule.term, rule] as const),
  );
  /** The records whose current version is negative, those of them that say no as `says-no` does, and the Sames made of one. */
  const negative = new Set<string>();
  const saysNo = new Set<string>();
  const madeOfNo = new Set<string>();
  for (const { property, value, classes } of meanings.negatives) {
    const asked = (what: string, version: string) =>
      rowsOf(
        counted,
        `${PREFIXES}SELECT DISTINCT ${what} WHERE {
           ${classes === undefined ? "" : `VALUES ?class { ${[...classes].map((each) => `<${each}>`).join(" ")} } ?record a ?class .`}
           ?record cascade:recordKind [] . ${version} ?version <${property}> ?value .
           ${value === undefined ? "" : `FILTER (STR(?value) = "${value}")`} }`,
      );
    for (const record of await asked(
      "?record",
      "?record pav:hasCurrentVersion ?version .",
    )) {
      negative.add(record);
      if (
        value === "refuted" ||
        value === "not-done" ||
        property.endsWith("#statedAbsent") ||
        property.endsWith("#noneKnownCode")
      )
        saysNo.add(record);
    }
    for (const j of await asked(
      "?j",
      "?j cascade:verdict cascade:Same ; prov:wasDerivedFrom ?version . ?version prov:specializationOf ?record .",
    ))
      madeOfNo.add(j);
  }
  const ended: Triple[] = [];
  for (const [j, { rule: term, members }] of found) {
    const rule = rules.get(term);
    if (
      rule === undefined ||
      rule.appliesTo.has(`${CASCADE}PrescribedOrReportedMedication`)
    )
      continue;
    const rows = new Set(
      (await rowsOf(counted, await readText(vocabulary.files, rule.query))).map(
        (row) => row.split(" | ").slice(0, 2).join(" | "),
      ),
    );
    const not = members.filter((member) => negative.has(member));
    if (
      (!rule.appliesTo.has(`${CASCADE}ProblemOrDiagnosis`) &&
        not.length > 0 &&
        not.length < members.length &&
        (["AllergyOrIntolerance", "Vaccination", "MedicalProcedure"].some(
          (kind) => rule.appliesTo.has(`${CASCADE}${kind}`),
        ) ||
          madeOfNo.has(j) ||
          not.some((member) => !saysNo.has(member)))) ||
      !members.some((record) =>
        members.every(
          (other) => other === record || rows.has(`${record} | ${other}`),
        ),
      )
    )
      ended.push([
        iri(j),
        iri(ENDED),
        {
          termType: "Literal",
          value: "true",
          language: "",
          datatype: iri("http://www.w3.org/2001/XMLSchema#boolean"),
        },
      ]);
  }
  return ended;
}

/** What the store writes back out, the fixture's table rows beside it, with the vocabulary's derivations run over it. */
async function derivedOver(
  store: PodStore,
  rows: ReadonlyMap<string, readonly Triple[]>,
): Promise<{ union: Union; statements: Triple[] }> {
  const files = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements())
    files.set(path, [...(files.get(path) ?? []), triple]);
  const loaded = async (): Promise<Union> => {
    const union = new Union(new OxigraphStore());
    for (const [path, triples] of files)
      await union.add(triples, ADDRESS + encodeURI(path));
    for (const [version, triples] of rows)
      await union.store.add([...triples], { graph: version });
    return union;
  };
  const derivations = await derivationsOf(vocabulary.files);
  const union = await loaded();
  let ended: readonly Triple[] = [];
  if (
    store.db.prepare("SELECT 1 FROM matcher_assertion LIMIT 1").get() !==
    undefined
  ) {
    const counted = await loaded();
    await derivations.derive(counted, "everyday", samesStillJoined);
    ended = await samesEnded(counted);
  }
  await derivations.derive(union, "everyday", async (so) => [
    ...(await samesStillJoined(so)),
    ...ended,
  ]);
  return { union, statements: [...files.values()].flat() };
}

const nameOf = ({ query, of }: Rule): string =>
  of === undefined ? query : `${query} ${of}`;

/** How many rows each rule gave, over every fixture: a rule that gives none on any compares nothing. */
const given = new Map<string, number>();

/**
 * Lab results whose lone range the vocabulary's fixtures leave out: a range that states only a population code in a system
 * with no IRI form, and one that states only an upper age. Neither is the row's range, and each is counted once. The
 * lone range with no population (a normal one in words) is the row's, beside them, and so is a lone range typed
 * ObservationInterpretation N, the code a C-CDA observationRange gives for the normal one.
 */
const RANGES = `:subject a cascade:Subject .
${[
  [
    "population",
    `cascade:referenceRangeAppliesToCodeInOtherSystem "2106-3"^^<http://terminology.hl7.org/CodeSystem/v3-Race>`,
  ],
  [
    "age",
    `cascade:referenceRangeAgeHigh :ageV-range-age-high . :ageV-range-age-high cascade:writtenValue "17" ; cascade:ucumUnit "a"`,
  ],
  ["plain", `cascade:referenceRangeText "Negative"`],
  [
    "typed",
    `cascade:referenceRangeTypeCode <https://ns.cascadeprotocol.org/codes/observationinterpretation/N>`,
  ],
]
  .map(
    ([name, says]) => `:${name} a cascade:LaboratoryTestResult .
:${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testName "${name}" ;
  cascade:resultValueText "5.9" ; cascade:referenceRange :${name}V-range .
:${name}V-range ${says} .
:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
  cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromRetrieved .`,
  )
  .join("\n")}`;

/** Two medicines, one with a member in error beside one that is not and one with both in error: no fixture holds one. */
const IN_ERROR = `:subject a cascade:Subject . :person a prov:Person .
${[
  ["kept", "active"],
  ["marked", "nullified"],
  ["one", "entered-in-error"],
  ["other", "nullified"],
]
  .map(
    ([name, status]) => `:${name} a cascade:PrescribedOrReportedMedication .
:${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "${name}" ;
  cascade:prescribedOrReported "prescribed" ; cascade:workflowStatus "${status}" .
:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
  cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromRetrieved .`,
  )
  .join("\n")}
${["kept , :marked", "one , :other"]
  .map(
    (
      members,
      at,
    ) => `:same${String(at)} a cascade:Judgment ; cascade:verdict cascade:Same ; prov:hadMember :${members} ;
  prov:wasAttributedTo :person ; prov:generatedAtTime "2026-02-01T00:00:00Z"^^xsd:dateTime .`,
  )
  .join("\n")}`;

/** A "do not take", another's order of the medicine and a pharmacy's fill of it, all of one code: no fixture holds the three. */
const FILLED = `:subject a cascade:Subject .
${[
  [
    "no",
    "PrescribedOrReportedMedication",
    "active",
    "cascade:doNotPerform true ;",
  ],
  ["order", "PrescribedOrReportedMedication", "active", ""],
  ["fill", "MedicationDispense", "completed", ""],
]
  .map(
    ([name, kind, status, more]) => `:${name} a cascade:${kind} .
:${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:drugName "${name}" ; ${more}
  cascade:rxNormCode <https://ns.cascadeprotocol.org/codes/rxnorm/310965> ; cascade:workflowStatus "${status}" .
:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ;
  cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromRetrieved .`,
  )
  .join("\n")}`;

/** The times a source writes one test's results with: `padded` is one it wrote to the hour or the minute. */
const TIMES: readonly { written?: string; type?: string; padded?: true }[] = [
  { written: "2025-03-27T23:30:00Z", type: "dateTime" },
  { written: "2025-03-27T23:30:00.000Z", type: "dateTime" },
  { written: "2025-03-28T01:30:00+02:00", type: "dateTime" },
  { written: "2025-03-27T18:30:00-05:00", type: "dateTime" },
  { written: "2025-03-27T23:30:00", type: "dateTime" },
  { written: "2025-03-28T01:30:00", type: "dateTime" },
  { written: "2025-03-27T23:00:00Z", type: "dateTime", padded: true },
  { written: "2025-03-27T23:30:00", type: "dateTime", padded: true },
  { written: "2025-03-28T01:30:00+02:00", type: "dateTime", padded: true },
  { written: "2025-03-27", type: "date" },
  { written: "2025-03-28", type: "date" },
  { written: "2025-03-01", type: "date" },
  { written: "2025-03", type: "gYearMonth" },
  { written: "2025", type: "gYear" },
  {},
];

/**
 * Five results of one test at each of `TIMES`: three equal ones, by a source that calls it a laboratory's, one that gives
 * it no category and one that calls it a vital sign; one of another value; and one of another unit. All are of one
 * hospital's summary, which gives every one of them one identifier.
 */
const TIMED = `:subject a cascade:Subject . :hospital a cascade:Organization .
:summary a prov:Entity ; prov:wasAttributedTo :hospital ; prov:wasGeneratedBy
  [ prov:qualifiedAssociation [ prov:hadRole cascade:CustodianRole ; prov:agent :hospital ] ] .
${TIMES.flatMap(({ written, type, padded }, at) =>
  [
    ["laboratory", "LaboratoryTestResult", "5.0", "mg/dL"],
    ["uncategorized", "Observation", "5", "mg/dL"],
    ["vital", "Observation", "5", "mg/dL"],
    ["value", "LaboratoryTestResult", "7", "mg/dL"],
    ["unit", "Observation", "5", "mmol/L"],
  ].map(([which, kind, value, unit]) => {
    const name = `${which}${at}`;
    return `:${name} a cascade:${kind} .
:${name}V prov:specializationOf :${name} ; cascade:patient :subject ; cascade:testCode <http://loinc.org/rdf/2345-7> ;
  dct:identifier "A-1"^^<urn:oid:2.16.840.1.113883.19.5.99999.2> ;
  ${written === undefined ? "" : `cascade:resultClinicallyRelevantTime "${written}"^^xsd:${type} ;`}
  ${padded === true ? `cascade:paddedDateTime :${name}Padded ;` : ""}
  ${which === "vital" ? `cascade:observationCategory "vital-signs"^^<http://terminology.hl7.org/CodeSystem/observation-category> ;` : ""}
  cascade:resultValueKind cascade:QuantityResultValue ; cascade:resultQuantity :${name}Q .
:${name}Q cascade:decimalValue "${value}"^^xsd:decimal ; cascade:writtenValue "${value}" ; cascade:ucumUnit "${unit}" .
:${name}R a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}V ; prov:wasDerivedFrom :summary ;
  cascade:observedAsOf "2026-01-01T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromRetrieved .`;
  }),
).join("\n")}`;

/** How an allergy, a procedure or a shot says yes and how another says no to it, by the days each gives. */
const BESIDE_NO = {
  AllergyOrIntolerance: {
    code: (at: number) =>
      `cascade:allergenCode <https://ns.cascadeprotocol.org/codes/rxnorm/${String(at)}>`,
    yes: [
      "",
      `cascade:recordedDate "2026-05-01"^^xsd:date ;`,
      `cascade:onsetDate "2026-05-01"^^xsd:date ;`,
      `cascade:onsetDate "2026"^^xsd:gYear ;`,
      `cascade:onsetDate "2010"^^xsd:gYear ; cascade:lastReactionDate "2026-05"^^xsd:gYearMonth ;`,
    ],
    no: [
      `cascade:verificationStatus "refuted" ;`,
      `cascade:statedAbsent true ;`,
      `cascade:verificationStatus "entered-in-error" ;`,
    ],
  },
  MedicalProcedure: {
    code: (at: number) =>
      `cascade:procedureCode <http://snomed.info/id/${String(at)}>`,
    yes: [
      "",
      `cascade:procedureDate "2026-03-10"^^xsd:date ;`,
      `cascade:procedureDate "2026-03-10T09:00:00-05:00"^^xsd:dateTime ; cascade:procedureEndDate "2026-03-17"^^xsd:date ;`,
      `cascade:procedureDate "2026-04"^^xsd:gYearMonth ;`,
      `cascade:procedureDate "2026"^^xsd:gYear ;`,
      `cascade:planned true ; cascade:plannedTime "2026-10-01"^^xsd:date ;`,
    ],
    no: [
      `cascade:workflowStatus "not-done" ;`,
      `cascade:workflowStatus "not-done" ; cascade:procedureDate "2026-03-10"^^xsd:date ;`,
      `cascade:workflowStatus "not-done" ; cascade:procedureDate "2026-03-11T09:00:00Z"^^xsd:dateTime ;`,
      `cascade:workflowStatus "not-done" ; cascade:procedureDate "2026-04"^^xsd:gYearMonth ;`,
      `cascade:doNotPerform true ;`,
    ],
  },
  Vaccination: {
    code: (at: number) =>
      `cascade:vaccineCode <http://hl7.org/fhir/sid/cvx/${String(at)}>`,
    yes: [
      "",
      `cascade:vaccinationOccurrenceTime "2026-03-10"^^xsd:date ;`,
      `cascade:vaccinationOccurrenceTime "2026-03"^^xsd:gYearMonth ;`,
      `cascade:vaccinationOccurrenceTime "2026-03-10T09:00:00Z"^^xsd:dateTime ;`,
      `cascade:vaccinationOccurrenceTime "2026-03-10T09:00:00Z"^^xsd:dateTime ; cascade:paddedDateTime [] ;`,
      `cascade:planned true ; cascade:plannedTime "2026-03-10"^^xsd:date ;`,
    ],
    no: [
      `cascade:workflowStatus "not-done" ;`,
      `cascade:workflowStatus "not-done" ; cascade:vaccinationOccurrenceTime "2026-03-10"^^xsd:date ;`,
      `cascade:workflowStatus "not-done" ; cascade:vaccinationOccurrenceTime "2026-03"^^xsd:gYearMonth ;`,
      `cascade:workflowStatus "not-done" ; cascade:vaccinationOccurrenceTime "2026-03-10T09:00:00Z"^^xsd:dateTime ;`,
      `cascade:doNotPerform true ;`,
    ],
  },
} as const;
/** The tables that join two codes: each pair's second way has two codes of one group. */
const GROUPS = [
  ["AllergyOrIntolerance", "ProductIngredients", "RO_0002248"],
  ["Vaccination", "VaccineGroups", "RO_0002350"],
] as const;

/** Every way to say yes beside every way to say no, each pair on a code of its own, or on two that a table joins. */
function yesBesideNo(): {
  turtle: string;
  tables: Map<string, string>;
  pairs: number;
} {
  let pairs = 0;
  let turtle =
    ":subject a cascade:Subject . :person a prov:Person . :matcher a prov:SoftwareAgent .";
  const tables = new Map<string, string>();
  const axiom = (at: number, code: string, relation: string) =>
    `:row${String(at)} <http://www.w3.org/2002/07/owl#annotatedSource> ${code.split(" ")[1] ?? ""} ;
       <http://www.w3.org/2002/07/owl#annotatedProperty> <http://purl.obolibrary.org/obo/${relation}> ;
       <http://www.w3.org/2002/07/owl#annotatedTarget> <urn:x:group${String(at - (at % 2))}> .`;
  for (const [kind, { code, yes, no }] of Object.entries(BESIDE_NO)) {
    const table = GROUPS.find(([of]) => of === kind);
    // Who says what and when, each in every way; then the rest in every way, of two of those.
    const ways = [
      ...yes.flatMap((says) =>
        no.map(
          (denies) =>
            [
              says,
              denies,
              "ObservedFromDocumentCreated",
              false,
              "",
              "",
            ] as const,
        ),
      ),
      // What the one that says no said in its later files too.
      ...yes.flatMap((says) =>
        (["again", "changed and back", "changed that day"] as const).map(
          (later) =>
            [
              says,
              no[0],
              "ObservedFromDocumentCreated",
              false,
              "",
              later,
            ] as const,
        ),
      ),
      ...(
        [
          [yes[1], no[1]],
          [yes[2], no[0]],
          [yes[yes.length - 1]!, no[no.length - 1]!],
        ] as const
      ).flatMap(([says, denies]) =>
        ["ObservedFromDocumentCreated", "ObservedFromImportStarted"].flatMap(
          (basis) =>
            (table === undefined ? [false] : [false, true]).flatMap((through) =>
              (["", "Different", "DifferentToAMate", "Same"] as const).map(
                (answer) => [says, denies, basis, through, answer, ""] as const,
              ),
            ),
        ),
      ),
    ];
    for (const [says, denies, basis, through, answer, later] of ways) {
      const at = 1000 + 2 * pairs++;
      const [y, n, m] = ["y", "n", "m"].map(
        (name) => `:${name}${String(at)}`,
      ) as [string, string, string];
      const record = (
        name: string,
        itsCode: string,
        more: string,
        seen: string,
      ) => `${name} a cascade:${kind} .
${name}V prov:specializationOf ${name} ; cascade:patient :subject ; ${more} ${itsCode} .
${name}R a cascade:Revision ; cascade:revisionOf ${name} ; cascade:version ${name}V ; ${seen} .
`;
      const seen = (day: string, of: string) =>
        `cascade:observedAsOf "${day}T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOfBasis cascade:${of}`;
      const other = code(through ? at + 1 : at);
      turtle +=
        record(
          y,
          code(at),
          says,
          seen("2026-06-01", "ObservedFromDocumentCreated"),
        ) + record(n, other, denies, seen("2026-03-12", basis));
      const since = (of: string, day: string) =>
        `${of}R${day} a cascade:Revision ; cascade:revisionOf ${n} ; cascade:version ${of} ; ${seen(day, "ObservedFromDocumentCreated")} .
`;
      if (later !== "") turtle += since(`${n}V`, "2026-07-01");
      if (later.startsWith("changed"))
        turtle += `${n}W prov:specializationOf ${n} ; cascade:patient :subject ; ${says} ${other} .
${since(`${n}W`, later === "changed and back" ? "2026-04-02" : "2026-07-01")}`;
      if (answer === "DifferentToAMate")
        turtle +=
          record(
            m,
            `cascade:note "${String(at)}"`,
            "",
            seen("2026-06-01", "ObservedFromDocumentCreated"),
          ) + judged(`${m}S`, "Same", y, m);
      if (answer !== "")
        turtle += judged(
          `${n}D`,
          answer === "Same" ? "Same" : "Different",
          n,
          answer === "DifferentToAMate" ? m : y,
        );
      if (through && table !== undefined)
        tables.set(
          table[1],
          (tables.get(table[1]) ?? "") +
            axiom(at, code(at), table[2]) +
            axiom(at + 1, other, table[2]),
        );
    }
  }
  return { turtle, tables, pairs };
}

const judged = (name: string, verdict: string, a: string, b: string): string =>
  `${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember ${a} , ${b} ;
     prov:wasAttributedTo :person ; prov:generatedAtTime "2026-08-01T00:00:00Z"^^xsd:dateTime .
`;

/** Every rule over a store, as the vocabulary writes it, against the rows the store gives. */
async function differences(
  name: string,
  store: PodStore,
  tables?: ReadonlyMap<string, readonly Triple[]>,
): Promise<string[]> {
  const list = await ruleListOf(store);
  if (list !== undefined)
    await new PodMatcher(store, vocabulary.layout, list).recheck(false);
  new EntryRows(store.db).workOutAll();
  const rows = tables ?? (await tableRows(name));
  const { union, statements } = await derivedOver(store, rows);
  const found: string[] = [];
  for (const each of [...RULES, ...MATCHER]) {
    const expected = [...new Set(await each.rule(union))].sort();
    given.set(nameOf(each), (given.get(nameOf(each)) ?? 0) + expected.length);
    const stored = [
      ...new Set(await each.store(store, { rows, statements })),
    ].sort();
    const missing = expected.filter((row) => !stored.includes(row));
    const extra = stored.filter((row) => !expected.includes(row));
    if (missing.length > 0 || extra.length > 0)
      found.push(
        `${nameOf(each)}:\n  the rule, not the store: ${missing.join("\n    ")}\n  the store, not the rule: ${extra.join("\n    ")}`,
      );
  }
  return found;
}

for (const name of await fixtureNames(vocabulary.files))
  test(`${name}: the vocabulary's rules give the store's rows`, async () => {
    assert.deepEqual(await differences(name, await fixtureStore(name)), []);
  });

test("an allergy, a shot or a procedure beside one that says no or asks that it not be done, by every day each may give: the rule gives the store's rows", async () => {
  const { turtle, tables, pairs } = yesBesideNo();
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(
    store,
    TABLES_INDEX,
    GROUPS.map(
      ([, name]) =>
        `:${name} a cascade:ReferenceSeries ; cascade:tableKind cascade:${name} ; cascade:defaultTableVersion :${name}1 . :${name}1 prov:specializationOf :${name} .`,
    ).join("\n"),
  );
  const rows = new Map<string, Triple[]>();
  for (const [name, axioms] of tables) {
    const triples = await parsed(TURTLE + axioms, name);
    rows.set(`urn:x:${name}1`, triples);
    loadTableRows(store.db, `urn:x:${name}1`, triples);
  }
  await loadTurtle(store, "pairs.ttl", turtle);
  workOutAll(store);
  assert.deepEqual(await differences("yes beside no", store, rows), []);
  const marked = new Disagreements(store.db).all().map(({ word }) => word);
  for (const word of ["says-no", "do-not-take"] as const) {
    const of = marked.filter((each) => each === word).length;
    assert.ok(of > 5 && of < pairs / 2, `${word}: ${String(of)}`);
  }
});

test("a lone range with only a population code in another system, or only an upper age, is no row range, and one with neither, or one typed ObservationInterpretation N, is: the rule gives the store's rows", async () => {
  const store = newPodStore();
  await loadTurtle(store, "ranges.ttl", RANGES);
  workOutAll(store);
  assert.deepEqual(await differences("local ranges", store), []);
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT name, range_node IS NOT NULL AS stated, range_count AS count FROM entry ORDER BY name",
      )
      .all()
      .map((row) => [row["name"], row["stated"], row["count"]]),
    [
      ["age", 0, 1],
      ["plain", 1, null],
      ["population", 0, 1],
      ["typed", 1, null],
    ],
  );
});

test("a medicine in error is passed over beside one that is not, and not beside another in error: the rule gives the store's rows", async () => {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(store, "in-error.ttl", IN_ERROR);
  workOutAll(store);
  assert.deepEqual(await differences("local medicines in error", store), []);
  assert.deepEqual(
    store.db
      .prepare("SELECT record FROM entry_member WHERE passed_over = 1")
      .all()
      .map(({ record }) => record),
    ["urn:x:marked"],
  );
});

test("a do not take marks another's order of the medicine and no pharmacy's fill of it, on the row and in the history: the rule gives the store's rows", async () => {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  await loadTurtle(store, "filled.ttl", FILLED);
  workOutAll(store);
  assert.deepEqual(await differences("a fill beside a do not take", store), []);
  const entries = store.db
    .prepare("SELECT iri, name FROM entry ORDER BY name")
    .all()
    .map(({ iri, name }) => [String(iri), String(name)] as const);
  const words = new Disagreements(store.db).wordsOf(
    entries.map(([iri]) => iri),
  );
  assert.deepEqual(
    entries.map(([iri, name]) => [name, words.get(iri)]),
    [
      ["fill", undefined],
      ["no", undefined],
      ["order", ["do-not-take"]],
    ],
  );
  assert.deepEqual(
    new Facts(store.db)
      .medicationHistory()
      .map(({ medication, status, disagreements }) => [
        medication,
        status,
        disagreements,
      ]),
    [["order", "active", ["do-not-take"]]],
  );
});

test("results whose records give one value, two, or none: the rules give the store's flags and words", async () => {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  const cases = [...Object.values(CASES), ...randomCases(934, 60)];
  for (const [at, each] of cases.entries())
    for (const [path, turtle] of filesOf(each, `c${at}`))
      store.load(path, await parsed(turtle, path));
  workOutAll(store);
  assert.deepEqual(await differences("results that differ", store), []);
});

test("results of one test timed every way a source writes a time, zoned or not, padded, to the day, month or year, or none: the rules give the store's rows", async () => {
  const store = newPodStore();
  await loadTurtle(store, "timed.ttl", TIMED);
  workOutAll(store);
  assert.deepEqual(await differences("timed results", store), []);
});

test("every rule gives rows on some fixture", () => {
  assert.deepEqual(
    [...RULES, ...MATCHER]
      .map(nameOf)
      .filter((rule) => (given.get(rule) ?? 0) === 0),
    [],
  );
});
