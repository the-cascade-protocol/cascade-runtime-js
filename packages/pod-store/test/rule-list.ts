import { type MatcherRule, readText } from "@cascade-runtime/runtime";
import { long, type PodStore } from "../src/index.js";
import { parsed, vocabulary } from "./fixtures.js";

const CASCADE = "https://ns.cascadeprotocol.org/cascade#";

/**
 * The rule list the fixture's pod holds as current, each row with the query hash it names and the rest of the runtime's
 * row for its rule (its query and classes), as a running store reads it; undefined when the pod holds none.
 */
export async function ruleListOf(store: PodStore) {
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
export async function matcherRules(): Promise<MatcherRule[]> {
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
