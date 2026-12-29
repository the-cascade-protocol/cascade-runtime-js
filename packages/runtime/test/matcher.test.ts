import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { type Files, MemoryFiles } from "../src/files.js";
import { Graph } from "../src/graph.js";
import { matcherRules, storeMatcherInputs } from "../src/matcher.js";
import { queryFingerprint } from "../src/names.js";
import { OxigraphStore } from "../src/oxigraph-store.js";
import { blank, iri, literal, type Triple } from "../src/rdf.js";
import { References, RULE_LIST } from "../src/references.js";
import { CASCADE, Refusal } from "../src/step.js";
import { vocabulary } from "./vocabulary.js";

const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

/** The check an error is a `Refusal` whose sentence matches. */
const refusal = (pattern: RegExp) => (error: unknown) => {
  assert.ok(error instanceof Refusal, String(error));
  assert.match(error.message, pattern);
  return true;
};

/** A row of the rule list: the comparison it names by its path, and the hash of the file `hashOf` names. */
async function row(
  name: string,
  justification: string,
  query: string,
  hashOf = query,
): Promise<Triple[]> {
  const files = await vocabulary();
  const bytes = await files.read(`queries/${hashOf}`);
  assert.ok(bytes, hashOf);
  const rule = blank(name);
  return [
    [rule, iri(TYPE), iri(`${CASCADE}RuleListRow`)],
    [rule, iri(`${CASCADE}matcherRule`), iri(`${CASCADE}${justification}Rule`)],
    [rule, iri(`${CASCADE}justifiedAs`), iri(CASCADE + justification)],
    [
      rule,
      iri(`${CASCADE}appliesToClass`),
      iri(`${CASCADE}ProblemOrDiagnosis`),
    ],
    [rule, iri(`${CASCADE}queryPath`), literal(query)],
    [rule, iri(`${CASCADE}queryHash`), iri(await queryFingerprint(bytes))],
  ];
}

/**
 * The matcher's rules arrive as a table, the rule list: each row names a comparison, a query the vocabulary ships under
 * `queries/matcher/`, and that query's hash. Before a run the matcher checks every row, and refuses the run sooner than
 * run a query the vocabulary did not ship.
 * @rule runtime/matcher.feature M5
 * @rule runtime/matcher.feature M11
 */
describe("Refusing a rule list a run cannot trust · matcherRules()", () => {
  describe("matcherRules(rows, vocabulary)", () => {
    let files: Awaited<ReturnType<typeof vocabulary>>;
    let sameCode: Triple[];

    before(async () => {
      files = await vocabulary();
      sameCode = await row(
        "a",
        "SameCode",
        "matcher/same-code-key-joined-first.rq",
      );
    });

    it("returns a rule for a row that names a query under `matcher/` and its hash", async () => {
      assert.equal((await matcherRules(new Graph(sameCode), files)).length, 1);
    });

    it("throws Refusal for a query path that leaves `matcher/` through `..`", async () => {
      await assert.rejects(
        matcherRules(
          new Graph(
            await row(
              "a",
              "SameCode",
              "matcher/../lenses/everyday.rq",
              "lenses/everyday.rq",
            ),
          ),
          files,
        ),
        refusal(
          /names matcher\/\.\.\/lenses\/everyday\.rq, which is not under matcher\//,
        ),
      );
    });

    it("throws Refusal for a query path written with a backslash", async () => {
      await assert.rejects(
        matcherRules(
          new Graph(
            await row(
              "a",
              "SameCode",
              "matcher/..\\lenses\\everyday.rq",
              "lenses/everyday.rq",
            ),
          ),
          files,
        ),
        refusal(/which is not under matcher\//),
      );
    });

    it("throws Refusal for two rows that give one justification", async () => {
      await assert.rejects(
        matcherRules(
          new Graph([
            ...sameCode,
            ...(await row(
              "b",
              "SameCode",
              "matcher/same-code-and-day-or-exact-time-key-joined-first.rq",
            )),
          ]),
          files,
        ),
        refusal(/two rules of the rule list give one justification/),
      );
    });

    it("throws Refusal for a row with no query hash", async () => {
      await assert.rejects(
        matcherRules(
          new Graph(
            sameCode.filter(
              ([, predicate]) => predicate.value !== `${CASCADE}queryHash`,
            ),
          ),
          files,
        ),
        refusal(/gives 0 cascade:queryHash, not one/),
      );
    });

    it("throws Refusal for a row that reads two table kinds", async () => {
      await assert.rejects(
        matcherRules(
          new Graph([
            ...sameCode,
            ...["VaccineGroups", "CodeNames"].map((kind): Triple => [
              blank("a"),
              iri(`${CASCADE}tableKind`),
              iri(CASCADE + kind),
            ]),
          ]),
          files,
        ),
        refusal(/reads 2 table kinds, not one/),
      );
    });
  });
});

/**
 * A store's matcher reads the current rule list version's rules, each checked against the bytes of the query it names. A
 * version's rules cannot change, so a matcher run after the first reads the queries no more.
 * @rule runtime/matcher.feature M11
 */
describe("The rule list a store's matcher reads · storeMatcherInputs()", () => {
  it("reads and hashes the queries of the current rule list version once, however many runs ask for it", async () => {
    const files = await vocabulary();
    const folder = "runtime/scripted-input/hana/tables/app/";
    const story = new MemoryFiles(files.iri);
    await story.write(
      `${folder}references.ttl`,
      (await files.read(`${RULE_LIST}references.ttl`)) ?? new Uint8Array(),
    );
    const references = await References.of(
      story,
      folder,
      () => new OxigraphStore(),
      files,
    );
    const read: string[] = [];
    const counting: Files = Object.assign(Object.create(files) as Files, {
      read: (path: string) => {
        if (path.startsWith("queries/matcher/")) read.push(path);
        return files.read(path);
      },
    });
    const first = await storeMatcherInputs(
      references,
      counting,
      true,
    ).ruleList();
    assert.ok(first !== undefined && first.rules.length > 0);
    assert.equal(read.length, first.rules.length);
    // A run makes its inputs afresh: what it asks for is what the first run read.
    const again = await storeMatcherInputs(
      references,
      counting,
      true,
    ).ruleList();
    assert.equal(read.length, first.rules.length);
    assert.equal(again, first);
    // Given a store that parses the vocabulary, the list carries the statements of cascade:NegativeStatements, which M26
    // reads, as one object however often it is asked for; a statement with no value is stated by any value.
    const newStore = () => new OxigraphStore();
    const withNegatives = await storeMatcherInputs(
      references,
      counting,
      true,
      newStore,
    ).ruleList();
    assert.equal(withNegatives?.rules.length, first.rules.length);
    assert.ok(
      withNegatives?.negatives?.some(
        ({ property, value }) =>
          property === `${CASCADE}verificationStatus` && value === "refuted",
      ),
    );
    assert.ok(
      withNegatives?.negatives?.some(
        ({ property, value }) =>
          property === `${CASCADE}noneKnownCode` && value === undefined,
      ),
    );
    assert.equal(
      await storeMatcherInputs(references, counting, true, newStore).ruleList(),
      withNegatives,
    );
  });
});
