import type { MatcherRule, Triple } from "@cascade-runtime/runtime";
import { PodMatcher } from "../src/matcher.js";
import { newPodStore } from "../src/node.js";
import { workOutAll } from "./derived.js";
import { vocabulary } from "./fixtures.js";

/**
 * `node dist/test/time-matcher.js [records] [incoming] [codes]`, a tool, not a test: a made-up store of allergies, a
 * code each from a few hundred, and how long a run of the same-code rule takes over the last of them, as an import of
 * that many would.
 */
const [records = 10_000, incoming = 1_000, codes = 500] = process.argv
  .slice(2)
  .map(Number);
const CASCADE = "https://ns.cascadeprotocol.org/cascade#";
const PROV = "http://www.w3.org/ns/prov#";
const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const iri = (value: string) => ({ termType: "NamedNode", value }) as const;
const time = (value: string) =>
  ({
    termType: "Literal",
    value,
    language: "",
    datatype: iri(`${XSD}dateTime`),
  }) as const;

const store = newPodStore();
const since = performance.now();
const triples: Triple[] = [];
for (let n = 0; n < records; n++) {
  const record = iri(`urn:x:a${n}`);
  const version = iri(`urn:x:a${n}v`);
  const revision = iri(`urn:x:a${n}r`);
  const at = time(new Date(Date.UTC(2000, 0, 1) + n * 60_000).toISOString());
  triples.push(
    [record, iri(`${RDF}type`), iri(`${CASCADE}AllergyOrIntolerance`)],
    [version, iri(`${PROV}specializationOf`), record],
    [
      version,
      iri(`${CASCADE}allergenCode`),
      iri(`http://www.nlm.nih.gov/research/umls/rxnorm/${n % codes}`),
    ],
    [revision, iri(`${RDF}type`), iri(`${CASCADE}Revision`)],
    [revision, iri(`${CASCADE}revisionOf`), record],
    [revision, iri(`${CASCADE}version`), version],
    [revision, iri(`${CASCADE}observedAsOf`), at],
    [revision, iri(`${PROV}generatedAtTime`), at],
  );
}
store.load("records.ttl", triples);
workOutAll(store);
console.log(
  `${records} records over ${codes} codes made in ${(performance.now() - since).toFixed(0)} ms`,
);

const rule: MatcherRule = {
  term: `${CASCADE}SameCodeRule`,
  justification: `${CASCADE}SameCode`,
  finding: false,
  appliesTo: new Set([`${CASCADE}AllergyOrIntolerance`]),
  query: "queries/matcher/same-code-key-joined-first.rq",
  hash: "",
};
const matcher = new PodMatcher(store, vocabulary.layout, {
  version: "urn:uuid:ae65e38f-9301-4831-b0b2-f54005d465e1",
  rules: [rule],
});
const taken = Array.from(
  { length: incoming },
  (_, n) => `urn:x:a${records - incoming + n}`,
);
let start = performance.now();
const pairs = matcher.matches(rule, taken).length;
console.log(
  `matching ${incoming} incoming: ${(performance.now() - start).toFixed(0)} ms, ${pairs} pairs`,
);
start = performance.now();
const written = await matcher.run(taken);
console.log(
  `run with filing, ${incoming} incoming: ${(performance.now() - start).toFixed(0)} ms, ${written.length} files`,
);
const entries = store.db
  .prepare("SELECT count(DISTINCT entry) AS n FROM entry_member")
  .get()?.["n"];
console.log(
  `entries: ${String(entries)}; memory ${(process.memoryUsage().rss / 2 ** 20).toFixed(0)} MB`,
);
