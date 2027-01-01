import type { Files } from "./files.js";
import { Graph } from "./graph.js";
import {
  byCodePoint,
  queryFingerprint,
  releaseRetractionName,
} from "./names.js";
import { type NegativeStatement, negativeStatements } from "./negatives.js";
import { timedAside } from "./probe.js";
import { codeIri, iri, literal, RDF, type Triple } from "./rdf.js";
import { type References, tableTerms } from "./references.js";
import {
  CASCADE,
  Refusal,
  type HeldState,
  type StepContext,
  type StoreRuleList,
  type StoreTables,
} from "./step.js";
import type { Dataset, StoreFactory } from "./store.js";

const PROV = "http://www.w3.org/ns/prov#";
const PAV = "http://purl.org/pav/";
const DCT = "http://purl.org/dc/terms/";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const OA = "http://www.w3.org/ns/oa#";
const TYPE = `${RDF}type`;
const PREFIXES = `PREFIX cascade: <${CASCADE}> PREFIX prov: <${PROV}> PREFIX pav: <${PAV}> PREFIX dct: <${DCT}> PREFIX oa: <${OA}> PREFIX xsd: <${XSD}>`;

export const MATCHER = `${CASCADE}CascadeMatcher`;
/** The vocabulary folder its queries are named under, and the folder of the matcher rules among them. */
const QUERIES = "queries/";
const COMPARISONS = `${QUERIES}matcher/`;

export interface MatcherRule {
  /** The matcher rule term the row names. */
  readonly term: string;
  readonly justification: string;
  /** The record classes it compares. */
  readonly appliesTo: ReadonlySet<string>;
  readonly query: string;
  /** The query's fingerprint (N5), which the rule's matcher judgments are asserted with. */
  readonly hash: string;
  readonly kind?: string;
  /** Whether the rule files findings for review of the kind `justification` names rather than judgments (R16, R17). */
  readonly finding?: boolean;
}

/** The path a rule's query names under `queries/`, when it resolves inside `matcher/` and holds no backslash. */
export function comparison(query: string): string | undefined {
  if (query.includes("\\") || /^(\/|[a-z][a-z0-9+.-]*:)/i.test(query))
    return undefined;
  const parts = QUERIES.split("/").filter((part) => part !== "");
  for (const part of query.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.pop() === undefined) return undefined;
  }
  const path = parts.join("/");
  return path.startsWith(COMPARISONS) ? path : undefined;
}

/** The rules a version of the rule list holds, each checked to name a comparison whose bytes hash to its hash (M11). */
export async function matcherRules(
  rows: Graph,
  vocabulary: Files,
): Promise<{ rule: MatcherRule; text: string }[]> {
  const found: { rule: MatcherRule; text: string }[] = [];
  for (const row of rows.subjects(TYPE, iri(`${CASCADE}RuleListRow`))) {
    const one = (predicate: string): string => {
      const values = rows.objects(row, `${CASCADE}${predicate}`);
      if (values.length !== 1)
        throw new Refusal(
          `a rule of the rule list gives ${values.length} cascade:${predicate}, not one`,
        );
      return values[0]?.value ?? "";
    };
    const term = one("matcherRule");
    const said = [
      ...rows.objects(row, `${CASCADE}justifiedAs`),
      ...rows.objects(row, `${CASCADE}findingKind`),
    ];
    if (said.length !== 1)
      throw new Refusal(
        `a rule of the rule list gives ${said.length} cascade:justifiedAs and cascade:findingKind, not one`,
      );
    const justification = said[0]?.value ?? "";
    const finding = rows.objects(row, `${CASCADE}findingKind`).length > 0;
    const query = one("queryPath");
    const expected = one("queryHash");
    const path = comparison(query);
    if (path === undefined)
      throw new Refusal(
        `the rule for ${justification} names ${query}, which is not under matcher/`,
      );
    const bytes = await vocabulary.read(path);
    if (bytes === undefined || (await queryFingerprint(bytes)) !== expected)
      throw new Refusal(
        `${query} does not hash to ${expected}, as the rule for ${justification} says it does`,
      );
    const kinds = rows.objects(row, `${CASCADE}tableKind`);
    if (kinds.length > 1)
      throw new Refusal(
        `the rule for ${justification} reads ${kinds.length} table kinds, not one`,
      );
    found.push({
      rule: {
        term,
        justification,
        appliesTo: new Set(
          rows
            .objects(row, `${CASCADE}appliesToClass`)
            .map(({ value }) => value),
        ),
        query: path,
        hash: expected,
        ...(kinds[0] === undefined ? {} : { kind: kinds[0].value }),
        ...(finding ? { finding } : {}),
      },
      text: new TextDecoder().decode(bytes),
    });
  }
  const justifications = new Set(found.map(({ rule }) => rule.justification));
  if (justifications.size !== found.length)
    throw new Refusal("two rules of the rule list give one justification");
  return found.sort((a, b) =>
    a.rule.justification < b.rule.justification ? -1 : 1,
  );
}

async function column(
  dataset: Pick<Dataset, "select">,
  query: string,
  ...names: string[]
): Promise<(string | undefined)[][]> {
  const { rows } = await dataset.select(`${PREFIXES} ${query}`);
  return rows.map((row) => names.map((name) => row.get(name)?.value));
}

function grouped(
  rows: readonly (string | undefined)[][],
): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [key, value] of rows) {
    if (key === undefined || value === undefined) continue;
    found.set(key, [...(found.get(key) ?? []), value]);
  }
  return found;
}

/** The version of each series the pod names as current, by series. */
export async function namedVersions(
  union: Dataset,
): Promise<Map<string, string[]>> {
  return grouped(
    await column(
      union,
      "SELECT DISTINCT ?series ?version WHERE { ?series a cascade:ReferenceSeries ; pav:hasCurrentVersion ?version }",
      "series",
      "version",
    ),
  );
}

/**
 * The run as an act, a new random ID (N7), informed by the act whose records it took, and naming what was said of whose
 * they are: it used each judgment that stands, and was influenced by each retraction of a NotAbout. Written when the run
 * writes something else, and, for a run given an activity whose runs did not name all of that before, whatever it writes,
 * so the pod says what of the arrival was taken (M1). A recheck, an open's run and a run repeated that finds nothing new
 * write nothing.
 */
function actOfRun(
  context: StepContext,
  informedBy?: string,
  taken = false,
  said: {
    readonly used: readonly string[];
    readonly influencedBy: readonly string[];
  } = { used: [], influencedBy: [] },
): string | undefined {
  const { writes, time, layout } = context;
  if (writes.size === 0 && (informedBy === undefined || taken))
    return undefined;
  const name = time.newId();
  const run = iri(name);
  writes.act({
    name,
    path: layout.place(`${PROV}Activity`).path(name),
    triples: [
      [run, iri(TYPE), iri(`${PROV}Activity`)],
      [run, iri(TYPE), iri(`${CASCADE}MatcherRun`)],
      [run, iri(`${PROV}startedAtTime`), literal(time.now(), `${XSD}dateTime`)],
      ...(informedBy === undefined
        ? []
        : [[run, iri(`${PROV}wasInformedBy`), iri(informedBy)] as Triple]),
      ...said.used.map((judgment): Triple => [
        run,
        iri(`${PROV}used`),
        iri(judgment),
      ]),
      ...said.influencedBy.map((retraction): Triple => [
        run,
        iri(`${PROV}wasInfluencedBy`),
        iri(retraction),
      ]),
    ],
  });
  return name;
}

/** The rule list a set of tables names as current, with its rules, or the refusal M11 gives it. */
interface RuleListRead {
  readonly list?: StoreRuleList;
  readonly refusal?: Refusal;
}

/**
 * The rule lists read, by the vocabulary they were checked against and the tables that name them. A version's rows and the
 * queries they name do not change, so what checking them found is the same at every run: the run reads and hashes the
 * queries once, and every run after it takes the same list.
 */
const ruleListsRead = new WeakMap<
  Files,
  WeakMap<References, Promise<RuleListRead>>
>();

function ruleListRead(
  references: References,
  vocabulary: Files,
): Promise<RuleListRead> {
  const byTables = ruleListsRead.get(vocabulary) ?? new WeakMap();
  ruleListsRead.set(vocabulary, byTables);
  let read = byTables.get(references);
  if (read === undefined) {
    const reading = (async (): Promise<RuleListRead> => {
      const version = references.current(await references.ruleList(), []);
      if (version === undefined) return {};
      const rows = new Graph(await references.rows(version));
      return matcherRules(rows, vocabulary).then(
        (found) => ({
          list: { version, rules: found.map(({ rule }) => rule) },
        }),
        (error: unknown) => {
          if (error instanceof Refusal) return { refusal: error };
          throw error;
        },
      );
    })();
    read = reading;
    byTables.set(references, reading);
    // A read that failed for another reason than a refusal is made again.
    reading.catch(() => {
      if (byTables.get(references) === reading) byTables.delete(references);
    });
  }
  return read;
}

/** A rule list with the vocabulary's negative statements, the same object each time it is asked for, as a store holds one. */
const negated = new WeakMap<
  StoreRuleList,
  WeakMap<readonly NegativeStatement[], StoreRuleList>
>();

function withNegatives(
  list: StoreRuleList,
  negatives: readonly NegativeStatement[],
): StoreRuleList {
  const byNegatives = negated.get(list) ?? new WeakMap();
  negated.set(list, byNegatives);
  let found = byNegatives.get(negatives);
  if (found === undefined) {
    found = { ...list, negatives };
    byNegatives.set(negatives, found);
  }
  return found;
}

/**
 * What a store's matcher reads of the tables: the current rule list version with its rules, none where the tables name
 * none, and the tables as the store takes them in, a version the tables hold no rows for giving none.
 */
export function storeMatcherInputs(
  references: References,
  vocabulary: Files,
  /** A run refuses a rule list M11 refuses; a read or a recheck runs nothing under it. */
  refuse = false,
  /** Given, a store takes in only the rows the pod's codes find (`StoreTables.rowsAbout`). */
  newStore?: StoreFactory,
): {
  readonly ruleList: () => Promise<StoreRuleList | undefined>;
  readonly tables: StoreTables;
} {
  return {
    ruleList: async () => {
      const { list, refusal } = await ruleListRead(references, vocabulary);
      // A rule list M11 refuses runs nothing, so a read rechecks nothing under it.
      if (refusal !== undefined && refuse) throw refusal;
      // M26 reads the vocabulary's negative statements, so a store that can parse the vocabulary is given them.
      return list === undefined || newStore === undefined
        ? list
        : withNegatives(list, await negativeStatements(vocabulary, newStore));
    },
    tables: {
      index: references.index.triples,
      rows: (version: string) =>
        references.rows(version).catch(() => undefined),
      ...(newStore === undefined
        ? {}
        : {
            rowsAbout: async (version, { iris, literals }) => {
              const terms = await tableTerms(vocabulary, newStore);
              const codes = new Set<string>();
              for (const value of literals)
                for (const space of terms.uriSpaces)
                  codes.add(codeIri(space, value));
              for (const value of iris)
                if (terms.uriSpaces.some((space) => value.startsWith(space)))
                  codes.add(value);
              return references
                .rows(version, { codes, terms })
                .catch(() => undefined);
            },
          }),
    },
  };
}

/**
 * A matcher run: the records the import, entry session or connect it takes made, or those a sync brought, or, taking none, a
 * recheck. With `owedOnly`, of an act a run has taken already, only the records something was said of since (M1). Gives the
 * run's act, if it wrote one.
 */
export async function runMatcher(
  context: StepContext,
  references: References,
  activity?: string,
  owedOnly = false,
): Promise<string | undefined> {
  const store = context.held;
  const { ruleList, tables } = storeMatcherInputs(
    references,
    context.vocabulary,
    activity !== undefined,
    context.newStore,
  );
  if (activity !== undefined) {
    // The store kept beside the pod answers the run for the records the act made, reading no view of the pod.
    const run = await timedAside("matcher.store", () =>
      store.match(activity, ruleList, context.layout, tables, owedOnly),
    );
    for (const { path, triples } of run.files)
      context.writes.add(path, triples);
    return actOfRun(context, activity, run.informed, run);
  }
  // A recheck over the store (M7, M18), reading no view of the pod.
  const run = await timedAside("matcher.store.recheck", () =>
    store.recheck(ruleList, context.layout, tables),
  );
  for (const { path, triples } of run.files) context.writes.add(path, triples);
  return actOfRun(context, activity, false);
}

/** The versions after `from` on the line that ends at `to`, oldest first: none when `to` does not descend from it. */
function descent(references: References, to: string, from: string): string[] {
  const line: string[] = [];
  for (
    let at: string | undefined = to;
    at !== from;
    at = references.revisionOf(at)
  ) {
    if (at === undefined || line.includes(at)) return [];
    line.unshift(at);
  }
  return line;
}

/** What an open adopts: each series' default that descends from the version the pod names, and the line of versions after it. */
interface Adoption {
  readonly adopted: ReadonlyMap<string, string>;
  /** Each version after the pod's on the way to the adopted one, oldest first, series by series. */
  readonly line: readonly string[];
  /** The versions the pod names that the tables do not hold (O2). */
  readonly unheld: readonly string[];
}

function adoptionOf(
  named: ReadonlyMap<string, readonly string[]>,
  references: References,
): Adoption {
  const adopted = new Map<string, string>();
  const line: string[] = [];
  const unheld: string[] = [];
  for (const [series, [version, ...others]] of named) {
    if (version === undefined || others.length > 0) continue;
    if (references.seriesOf(version) !== series) {
      unheld.push(version);
      continue;
    }
    const after = descent(references, references.fallback(series), version);
    const last = after.at(-1);
    if (last === undefined) continue;
    adopted.set(series, last);
    line.push(...after);
  }
  return { adopted, line, unheld: unheld.sort() };
}

/** A release's retraction of an assertion (N15), as its file states it. */
export interface ReleaseRetraction {
  readonly name: string;
  /** The rule list version that declared the rule wrong, which the retraction and its migration prov:used. */
  readonly release: string;
  readonly triples: readonly Triple[];
}

/**
 * The retractions the rule list version migration writes (N15): for each version on the line up to the pod's current
 * rule list version, itself among them, that declares a matcher rule wrong, oldest first, a retraction of each assertion
 * of that rule's matcher judgment under a version it revises that no retraction invalidates. The current version is the one an
 * open adopts when `opening`. None, without reading the pod, when no version the tables describe declares a rule wrong,
 * or when the pod's current version is not one the tables can name.
 */
export async function releaseRetractions(
  held: () => Promise<Pick<HeldState, "namedVersions" | "standingAssertions">>,
  references: References,
  opening: boolean,
): Promise<ReleaseRetraction[]> {
  if (!references.declareARuleWrong()) return [];
  const named = (await held()).namedVersions();
  const series = await references.ruleList();
  let current: string | undefined;
  try {
    current =
      (opening
        ? adoptionOf(named, references).adopted.get(series)
        : undefined) ?? references.current(series, named.get(series) ?? []);
  } catch (error) {
    if (error instanceof Refusal) return [];
    throw error;
  }
  const releases: {
    readonly release: string;
    readonly wrong: ReadonlySet<string>;
    readonly revises: ReadonlySet<string>;
  }[] = [];
  for (
    let at = current, seen = new Set<string>();
    at !== undefined && !seen.has(at);
    at = references.revisionOf(at)
  ) {
    seen.add(at);
    const wrong = references.rulesDeclaredWrong(at);
    if (wrong.length > 0)
      releases.unshift({
        release: at,
        wrong: new Set(wrong),
        revises: revisedBy(references, at),
      });
  }
  if (releases.length === 0) return [];
  const rules = [...new Set(releases.flatMap(({ wrong }) => [...wrong]))];
  const asserted = (await held()).standingAssertions(rules);
  const taken = new Map<string, ReleaseRetraction>();
  for (const { release, wrong, revises } of releases)
    for (const { assertion, rule, version } of asserted) {
      if (taken.has(assertion) || !wrong.has(rule) || !revises.has(version))
        continue;
      const name = await releaseRetractionName(release, assertion, rule);
      const retraction = iri(name);
      taken.set(assertion, {
        name,
        release,
        triples: [
          [retraction, iri(TYPE), iri(`${PROV}Activity`)],
          [retraction, iri(`${PROV}invalidated`), iri(assertion)],
          [retraction, iri(`${PROV}used`), iri(release)],
        ],
      });
    }
  return [...taken.values()].sort((a, b) => byCodePoint(a.name, b.name));
}

/** Every version the version revises, directly or not. */
function revisedBy(references: References, version: string): Set<string> {
  const earlier = new Set<string>();
  for (
    let at = references.revisionOf(version);
    at !== undefined && !earlier.has(at);
    at = references.revisionOf(at)
  )
    earlier.add(at);
  return earlier;
}

/**
 * The rule list version migration (N15): the retractions given, each filed where the layout files what states
 * prov:invalidated, and the act, a cascade:RuleListVersionMigration named by a new random ID that prov:used each release
 * the retractions name, and whose own file says each retraction prov:wasInformedBy it (N7). Gives the act.
 */
export function migrateRuleListVersions(
  context: StepContext,
  retractions: readonly ReleaseRetraction[],
): string {
  const { writes, layout, time } = context;
  for (const { name, triples } of retractions)
    writes.add(
      layout
        .place(
          `${PROV}Activity`,
          triples.map(([, p]) => p.value),
        )
        .path(name),
      [...triples],
      undefined,
      "releaseRetraction",
    );
  const name = time.newId();
  const act = iri(name);
  writes.act({
    name,
    path: layout.place(`${PROV}Activity`).path(name),
    triples: [
      [act, iri(TYPE), iri(`${PROV}Activity`)],
      [act, iri(TYPE), iri(`${CASCADE}RuleListVersionMigration`)],
      [act, iri(`${PROV}startedAtTime`), literal(time.now(), `${XSD}dateTime`)],
      ...[...new Set(retractions.map(({ release }) => release))].map(
        (release): Triple => [act, iri(`${PROV}used`), iri(release)],
      ),
      ...retractions.map(({ name: retraction }): Triple => [
        iri(retraction),
        iri(`${PROV}wasInformedBy`),
        act,
      ]),
    ],
  });
  return name;
}

/**
 * Opens the pod with the tables: adopts each series' default that descends from the version the pod names, and files
 * what that and any rule or series new to the pod join (O1); a version the tables do not hold is left out (O2). Gives
 * the versions the pod names that the tables do not hold, and the run's act, if it wrote one.
 */
export async function openWithTables(
  context: StepContext,
  references: References,
): Promise<{ readonly unheld: string[]; readonly activity?: string }> {
  const named = context.held.namedVersions();
  const { line, unheld } = adoptionOf(named, references);
  // The rules of the rule list the pod names, which join nothing when it names none, M11 refuses it, or its rows cannot
  // be read, as those of a list an earlier release shipped (O1): the current one then judges every pair.
  const [namedList, ...others] = named.get(await references.ruleList()) ?? [];
  const namedRules =
    namedList === undefined || others.length > 0
      ? []
      : await references
          .rows(namedList)
          .then((rows) => matcherRules(new Graph(rows), context.vocabulary))
          .then(
            (found) => found.map(({ rule }) => rule),
            (error: unknown) => {
              if (error instanceof Refusal) return [];
              throw error;
            },
          );
  const store = context.held;
  const { ruleList, tables } = storeMatcherInputs(
    references,
    context.vocabulary,
    false,
    context.newStore,
  );
  const { layout } = context;
  const place = layout.place(`${CASCADE}ReferenceSeries`);
  const described = await Promise.all(
    line.map(async (version) => ({
      path: references.isVersion(version)
        ? layout.version(place, version)
        : place.path(version),
      triples: await references.podDescription(version),
    })),
  );
  const run = await timedAside("matcher.store.open", () =>
    store.open(described, namedRules, ruleList, layout, tables),
  );
  for (const { path, triples } of run.files) context.writes.add(path, triples);
  const activity = actOfRun(context);
  return activity === undefined
    ? { unheld: [...unheld] }
    : { unheld: [...unheld], activity };
}
