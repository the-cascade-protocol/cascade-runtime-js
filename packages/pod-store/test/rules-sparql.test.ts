import assert from "node:assert/strict";
import { test } from "node:test";
import {
  iri,
  literal,
  type MatcherRule,
  OxigraphStore,
  readText,
  type Term,
  type Triple,
  Union,
} from "@cascade-runtime/runtime";
import { long, type PodStore, Reads } from "../src/index.js";
import { Facts } from "../src/facts.js";
import { PodMatcher } from "../src/matcher.js";
import { EntryRows } from "../src/node.js";
import { derivationsOf } from "./derive.js";
import { ADDRESS, fixtureNames, parsed, vocabulary } from "./fixtures.js";
import { fixtureStore } from "./table-rows.js";

// Every rule of the vocabulary the store works out in SQL or TypeScript, run as the vocabulary writes it, gives what the
// store gives: on every fixture. A derivation is read by the term it constructs, after the derivations and the
// everyday lens have run over what the store writes back out and the rows of the fixture's tables; a table query and a
// matcher query are run themselves. The SPARQL is the expected answer: it is the rule.
//
// Derivations the store has no output for, so that nothing here compares: current-revision-candidates.rq and
// candidates-ordered-by-ancestry.rq (the store keeps the pick, `current`), lead-member-candidates.rq (it keeps the lead),
// revision-judgments.rq, same-pairs.rq, different-pairs.rq, same-organizations.rq, same-records-under-same-servers.rq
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
    query: "derivations/entries.rq",
    rule: derived(
      "SELECT ?record ?entry WHERE { ?record cascade:inEntry ?entry }",
    ),
    store: sql("SELECT record, entry FROM entry_member", ["record", "entry"]),
  },
  {
    query: "derivations/lead-members.rq",
    rule: derived(
      "SELECT ?entry ?lead WHERE { ?entry cascade:leadMember ?lead }",
    ),
    store: sql("SELECT iri, lead FROM entry", ["iri", "lead"]),
  },
  {
    query: "derivations/status-sources.rq",
    rule: derived(
      "SELECT ?entry ?from WHERE { ?entry cascade:statusFrom ?from }",
    ),
    store: sql(
      "SELECT iri, status_from FROM entry WHERE status_from IS NOT NULL",
      ["iri", "status_from"],
    ),
  },
  {
    // The store keeps the date the member gives, not the member: the rule's member's current version's date, an
    // allergy's its onset.
    query: "derivations/date-sources.rq",
    rule: derived(
      `SELECT DISTINCT ?entry ?date WHERE {
         { ?entry cascade:dateFrom ?from . ?from pav:hasCurrentVersion/cascade:displayDate ?date }
         UNION
         { ?entry cascade:onsetDateFrom ?from . ?from pav:hasCurrentVersion/cascade:onsetDate ?date } }`,
    ),
    store: sql("SELECT iri, date FROM entry WHERE date IS NOT NULL", ["iri"]),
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
    query: "derivations/medication-lifecycles.rq#entries",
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
    query: "derivations/medication-exposure-periods.rq",
    rule: derived(
      `SELECT ?record ?start ?end ?ongoing WHERE {
         ?record a cascade:PrescribedOrReportedMedication .
         OPTIONAL { ?record cascade:medicationExposureStart ?start }
         OPTIONAL { ?record cascade:medicationExposureEnd ?end }
         OPTIONAL { ?record cascade:medicationExposureOngoing ?ongoing }
         FILTER (BOUND(?start) || BOUND(?end) || BOUND(?ongoing)) }`,
    ),
    // The rule states ongoing only when it is.
    store: (store) =>
      sql(
        `SELECT record, exposure_start, exposure_end, CASE ongoing WHEN 1 THEN 'true' END FROM medication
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
       WHERE NOT EXISTS (SELECT 1 FROM taken_back WHERE taken_back.judgment = stale.judgment)`,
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
          .flatMap(({ entry, lead, lifecycle, medication, code }) => {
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
              ...(lifecycle === undefined
                ? []
                : [
                    [
                      iri(entry),
                      iri(`${CASCADE}statusLifecycle`),
                      iri(lifecycle),
                    ] as Triple,
                  ]),
            ] as Triple[];
          }),
      ),
  },
  {
    // The pod answers it over its lab result entries as the store gives them, beside the tables' rows.
    query: "tables/panel-results.rq",
    rule: itself("tables/panel-results.rq"),
    store: (store, tables) =>
      overEntries(
        tables,
        "tables/panel-results.rq",
        new Facts(store.db).labResults().flatMap((lab) => {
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
      ),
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

/**
 * The rule list the fixture's pod holds as current, each row with the query hash it names and the rest of the runtime's
 * row for its rule (its query and classes), as a running store reads it; undefined when the pod holds none.
 */
async function ruleListOf(store: PodStore) {
  const runtime = new Map(
    (await matcherRules()).map((rule) => [rule.term, rule]),
  );
  const versions = store.db
    .prepare(
      `SELECT DISTINCT row.object AS version FROM other row
       WHERE row.predicate = 'cascade:rowOfRuleListVersion'
         AND NOT EXISTS (SELECT 1 FROM other later
                         WHERE later.predicate = 'prov:wasRevisionOf' AND later.object = row.object)`,
    )
    .all()
    .map((row) => String(row["version"]));
  const [version, ...others] = versions;
  if (version === undefined || others.length > 0) return undefined;
  const rules = store.db
    .prepare(
      `SELECT rule.object AS term, hash.object AS hash FROM other row
       JOIN other rule ON rule.subject = row.subject AND rule.predicate = 'cascade:matcherRule'
       JOIN other hash ON hash.subject = row.subject AND hash.predicate = 'cascade:queryHash'
       WHERE row.predicate = 'cascade:rowOfRuleListVersion' AND row.object = ?`,
    )
    .all(version)
    .map((row) => {
      const term = long(String(row["term"]));
      return {
        justification: "",
        appliesTo: new Set<string>(),
        query: "",
        ...runtime.get(term),
        term,
        hash: long(String(row["hash"])),
      };
    });
  return { version: long(version), rules };
}

/** The rule list's rows the runtime runs, each with its query under `queries/`. */
async function matcherRules(): Promise<MatcherRule[]> {
  const path = "runtime/rule-list/ae65e38f-9301-4831-b0b2-f54005d465e1.ttl";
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
      new PodMatcher(store, vocabulary.layout, {
        version: "urn:cascade:rules",
        rules: [],
      })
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

/** What the store writes back out, the fixture's table rows beside it, with the vocabulary's derivations run over it. */
async function derivedOver(
  store: PodStore,
  rows: ReadonlyMap<string, readonly Triple[]>,
): Promise<{ union: Union; statements: Triple[] }> {
  const files = new Map<string, Triple[]>();
  for (const [path, triple] of store.statements())
    files.set(path, [...(files.get(path) ?? []), triple]);
  const union = new Union(new OxigraphStore());
  for (const [path, triples] of files)
    await union.add(triples, ADDRESS + encodeURI(path));
  for (const [version, triples] of rows)
    await union.store.add([...triples], { graph: version });
  await (
    await derivationsOf(vocabulary.files)
  ).derive(union, "everyday", samesStillJoined);
  return { union, statements: [...files.values()].flat() };
}

/**
 * The differences known, each with the work that fixes it: `fixture query`. A known difference that no longer differs
 * fails, so the list is kept to what still differs.
 */
const KNOWN: ReadonlyMap<string, string> = new Map([
  // A medication member that states no status is taken as the entry's status member (#1231).
  ...[
    "matcher-same-brand-generic",
    "matcher-same-ndc-code",
    "matcher-same-product-code",
    "medication-lifecycles",
    "medications-possibly-the-same",
  ].map(
    (fixture) => [`${fixture} derivations/status-sources.rq`, "#1231"] as const,
  ),
  // A note's status is read from cascade:noteOrDocumentContentStatus, not its cascade:workflowStatus (entry-rows.ts).
  [
    "narrative-text-of-an-entry derivations/status-sources.rq",
    "status sources",
  ],
  // A Same that used a version of a series the tables do not hold by its rule's kind does not lapse when the series is
  // revised (the ReferenceSeries filter).
  ...[
    "lenses/everyday.rq",
    "derivations/lapsed-sames.rq",
    "derivations/entries.rq",
    "derivations/lead-members.rq",
  ].map(
    (query) =>
      [`joins-that-lapsed ${query}`, "ReferenceSeries filter"] as const,
  ),
  // Records under two servers currently the same are not joined (same-records-under-same-servers.rq): the store has no
  // equivalent yet.
  ...[
    "records-under-servers-joined-through-a-third-server",
    "records-under-servers-judged-one",
    "records-under-servers-the-matcher-judged-one",
    "server-same-custodians-judged-one-organization",
    "server-same-records-from-two-custodians-held-apart",
  ].flatMap((fixture) =>
    ["derivations/entries.rq", "derivations/lead-members.rq"].map(
      (query) => [`${fixture} ${query}`, "servers"] as const,
    ),
  ),
]);

/** How many rows each rule gave, over every fixture: a rule that gives none on any compares nothing. */
const given = new Map<string, number>();

for (const name of await fixtureNames(vocabulary.files))
  test(`${name}: the vocabulary's rules give the store's rows`, async () => {
    const store = await fixtureStore(name);
    const list = await ruleListOf(store);
    if (list !== undefined)
      await new PodMatcher(store, vocabulary.layout, list).recheck(false);
    new EntryRows(store.db).workOutAll();
    const rows = await tableRows(name);
    const { union, statements } = await derivedOver(store, rows);
    const differences: string[] = [];
    for (const each of [...RULES, ...MATCHER]) {
      const expected = [...new Set(await each.rule(union))].sort();
      given.set(each.query, (given.get(each.query) ?? 0) + expected.length);
      const found = [
        ...new Set(await each.store(store, { rows, statements })),
      ].sort();
      const missing = expected.filter((row) => !found.includes(row));
      const extra = found.filter((row) => !expected.includes(row));
      const known = KNOWN.has(`${name} ${each.query}`);
      if ((missing.length > 0 || extra.length > 0) !== known)
        differences.push(
          known
            ? `${each.query}: no longer differs; take it off KNOWN`
            : `${each.query}:\n  the rule, not the store: ${missing.join("\n    ")}\n  the store, not the rule: ${extra.join("\n    ")}`,
        );
    }
    assert.deepEqual(differences, []);
  });

test("every rule gives rows on some fixture", () => {
  assert.deepEqual(
    [...RULES, ...MATCHER]
      .map(({ query }) => query)
      .filter((query) => (given.get(query) ?? 0) === 0),
    [],
  );
});
