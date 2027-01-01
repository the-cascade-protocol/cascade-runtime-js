import assert from "node:assert/strict";
import { test } from "node:test";
import type { MatcherRule } from "@cascade-runtime/runtime";
import { probing } from "@cascade-runtime/runtime/probe";
import { keepNegatives } from "../src/negatives.js";
import { PodMatcher } from "../src/index.js";
import { newPodStore } from "../src/node.js";
import { type Pick, seeded } from "./befores.js";
import { entries, loadTurtle, workOutAll } from "./derived.js";
import { vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";
import { matcherRules } from "./rule-list.js";

// Conditions that carry their source's numbers (the vocabulary's runtime/matcher.feature, M26 and M27), two files of them
// matched one after the other, in both orders, by the rule list and by the rule list without R23.

const R23 =
  "https://ns.cascadeprotocol.org/cascade#SameConditionBusinessIdentifierWithinOneOrganizationRule";
const ICD = "https://ns.cascadeprotocol.org/codes/icd10cm/";

interface Condition {
  readonly name: string;
  readonly codes: readonly string[];
  readonly number?: string | undefined;
  readonly says?: string;
}

/** One file's conditions, each by its record's name, from an organization. */
interface File {
  readonly from: string;
  readonly states: Readonly<Record<string, Condition>>;
}

const turtle = (at: number, { from, states }: File): string =>
  `:${from} a cascade:Organization . :subject a cascade:Subject .
   :d${at} a prov:Entity ; prov:wasAttributedTo :${from} ;
     prov:wasGeneratedBy [ prov:qualifiedAssociation [ prov:hadRole cascade:CustodianRole ; prov:agent :${from} ] ] .
   ${Object.entries(states)
     .map(
       ([record, { name, codes, number, says = "" }]) =>
         `:${record} a cascade:ProblemOrDiagnosis .
          :${record}V${at} prov:specializationOf :${record} ; cascade:patient :subject ; cascade:conditionName "${name}"
            ${codes.map((code) => `; cascade:conditionCode <${code}>`).join(" ")}
            ${number === undefined ? "" : `; dct:identifier "${number}"^^<urn:oid:2.16.840.1.113883.19.5.99999.5>`} ${says} .
          :${record}R${at} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}V${at} ;
            prov:wasDerivedFrom :d${at} .`,
     )
     .join("\n")}`;

/** A store that took the files in the order given, each matched as it came; of a record in both, the last one's is current. */
async function matched(files: readonly File[], rules: readonly MatcherRule[]) {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  for (const [at, file] of files.entries()) {
    const time = `"2026-07-0${at + 1}T00:00:00Z"^^xsd:dateTime`;
    await loadTurtle(
      store,
      `f${at}.ttl`,
      turtle(at, file) +
        Object.keys(file.states)
          .map(
            (record) =>
              `:${record}R${at} prov:generatedAtTime ${time} ; cascade:observedAsOf ${time} ; cascade:observedAsOfBasis cascade:ObservedFromImportStarted .`,
          )
          .join("\n"),
    );
    workOutAll(store);
    await new PodMatcher(store, vocabulary.layout, {
      version: "urn:uuid:2bb1663a-9588-4f16-a37c-bf5140f12a46",
      rules: [...rules],
      negatives: meanings.negatives,
    }).run(Object.keys(file.states).map((record) => `urn:x:${record}`));
  }
  return entries(store).map((entry) => entry.split(" "));
}

const ABSENT = "; cascade:statedAbsent true";

/** Two files of cases, each case with a number, two codes and a name of its own, and what each record came to say. */
function made(seed: number, cases: number): File[] {
  const next = seeded(seed);
  const pick: Pick = (...of) => of[Math.floor(next() * of.length)] as never;
  const files: File[] = [
    "hospital",
    pick("hospital", "hospital", "clinic"),
  ].map((from) => ({ from, states: {} }));
  const put = (at: number, record: string, condition: Condition) => {
    (files[at]?.states as Record<string, Condition>)[record] = condition;
  };
  for (let n = 0; n < cases; n++)
    for (let k = 0; k < pick(2, 2, 3, 4); k++) {
      const other = next() < 0.18;
      const snomed = `http://snomed.info/id/${1000 + n * 10 + (other ? 2 : 1)}`;
      const icd = `${ICD}Q${10 + n}${other ? ".9" : ".1"}`;
      const dates = pick(
        `; cascade:onsetDate "2015-03-01"^^xsd:date ; cascade:abatementDate "2020-06-30"^^xsd:date ; cascade:clinicalStatus "resolved"`,
        `; cascade:onsetDate "2026-06-02"^^xsd:date ; cascade:clinicalStatus "active"`,
        `; cascade:onsetDate "2026"^^xsd:gYear`,
        "",
      );
      const condition: Condition = {
        name: `zz${n} ${other ? "beta" : pick("alpha", "Alpha, unspecified", "alpha gamma", "delta")}`,
        codes: pick([snomed], [snomed], [icd], [icd], [snomed, icd], []),
        number: pick(`N${n}`, `N${n}`, `N${n}`, `N${n}-${k}`, undefined),
        says: dates + (next() < 0.1 ? ABSENT : ""),
      };
      const at = pick(0, 1);
      put(at, `c${n}x${k}`, condition);
      // The source sends it again, and now rules it out, or no longer does.
      if (next() < 0.2)
        put(1 - at, `c${n}x${k}`, {
          ...condition,
          says:
            condition.says?.includes(ABSENT) === true ? dates : dates + ABSENT,
        });
    }
  return files;
}

/** What R23 says of two conditions, written again from the rule. */
const system = (code: string) => code.slice(0, code.lastIndexOf("/"));
const comparable = (a: Condition, b: Condition) =>
  a.codes.some((one) => b.codes.some((two) => system(one) === system(two)));
const contradict = (a: Condition, b: Condition) =>
  comparable(a, b) && !a.codes.some((one) => b.codes.includes(one));
const words = (name: string) =>
  name.toLowerCase().replace(", unspecified", "").split(" ");
const named = (a: Condition, b: Condition) =>
  a.name.toLowerCase() === b.name.toLowerCase();
const oneByWords = (a: Condition, b: Condition) =>
  words(a.name).every((word) => words(b.name).includes(word)) ||
  words(b.name).every((word) => words(a.name).includes(word));
const illness = (a: Condition, b: Condition) =>
  a.codes.length > 0 && b.codes.length > 0
    ? comparable(a, b)
      ? !contradict(a, b)
      : oneByWords(a, b) || named(a, b)
    : named(a, b);

test("two files of random conditions, in both orders: R23 joins what its rule says and keeps every other join, and no condition ruled out is in an entry with one that is not", async (t) => {
  const all = await matcherRules();
  const without = all.filter(({ term }) => term !== R23);
  assert.equal(without.length, all.length - 1);
  const counts: Record<string, number> = {};
  const count = (what: string) => {
    counts[what] = (counts[what] ?? 0) + 1;
  };
  for (const seed of [1, 2, 3, 4])
    for (const turned of [false, true]) {
      const files = made(seed, 40);
      if (turned) files.reverse();
      const now: Record<string, Condition> = {};
      const from = new Map<string, Set<string>>();
      for (const file of files)
        for (const [record, condition] of Object.entries(file.states)) {
          now[record] = condition;
          from.set(
            record,
            (from.get(record) ?? new Set<string>()).add(file.from),
          );
        }
      const [joined, before] = [
        await matched(files, all),
        await matched(files, without),
      ];
      const entryOf = new Map(
        joined.flatMap((entry) => entry.map((record) => [record, entry])),
      );
      const of = (record: string) => now[record] as Condition;
      const denied = (record: string) =>
        of(record).says?.includes(ABSENT) === true;
      const at = `seed ${seed}${turned ? ", turned" : ""}`;
      for (const entry of [...joined, ...before])
        assert.equal(
          new Set(entry.map(denied)).size,
          1,
          `${at}: ${entry.join(" ")}`,
        );
      for (let n = 0; n < 40; n++) {
        const records = Object.keys(now).filter((record) =>
          record.startsWith(`c${n}x`),
        );
        const numbered = (number: string | undefined) =>
          records.filter(
            (record) => number !== undefined && of(record).number === number,
          );
        const reused = numbered(`N${n}`).some((a) =>
          numbered(`N${n}`).some((b) => contradict(of(a), of(b))),
        );
        // What the other rules join, and what R23 does where no number was given to two illnesses.
        const group = new Map(records.map((record) => [record, record]));
        const join = (a: string, b: string) => {
          const [was, is] = [group.get(a), group.get(b)];
          for (const [record, each] of group)
            if (each === was) group.set(record, is ?? b);
        };
        for (const entry of before)
          for (const record of entry)
            if (group.has(record)) join(record, entry[0] ?? record);
        const others = new Set(group.values()).size;
        for (const a of records)
          for (const b of numbered(of(a).number))
            if (
              denied(a) === denied(b) &&
              [...(from.get(a) ?? [])].some((each) => from.get(b)?.has(each)) &&
              illness(of(a), of(b))
            )
              join(a, b);
        const told = `${at}, case ${n}: ${JSON.stringify(records.map((record) => [record, of(record)]))}`;
        const expected = (a: string, b: string) =>
          group.get(a) === group.get(b);
        for (const a of records)
          for (const b of records) {
            const together = entryOf.get(a) === entryOf.get(b);
            if (reused) assert.ok(!together || expected(a, b), told);
            else assert.equal(together, expected(a, b), told);
          }
        const entriesNow = new Set(records.map((each) => entryOf.get(each)));
        if (reused)
          count(
            entriesNow.size < others
              ? "a number of two illnesses, a join of its first file kept"
              : "a number of two illnesses, nothing joined",
          );
        else
          count(
            entriesNow.size < others
              ? "joined by the number"
              : "as without R23",
          );
      }
    }
  for (const [what, cases] of Object.entries(counts))
    t.diagnostic(`${what}: ${cases}`);
  assert.ok((counts["joined by the number"] ?? 0) > 20);
  assert.ok((counts["a number of two illnesses, nothing joined"] ?? 0) > 20);
});

test("one number copied on every condition costs no pair of them, by codes that differ or by names", async () => {
  const [rule] = (await matcherRules()).filter(({ term }) => term === R23);
  if (rule === undefined) throw new Error("the rule list has no R23");
  const pairs = async (codes: (n: number) => string[]) => {
    const { seen } = await probing(async () => {
      const states = Object.fromEntries(
        Array.from({ length: 60 }, (_, n) => [
          `r${n}`,
          { name: `ill${n}`, codes: codes(n), number: "FIXED" },
        ]),
      );
      await matched([{ from: "hospital", states }], [rule]);
    });
    return seen.counts.get("matcher.pairs");
  };
  assert.equal(await pairs((n) => [`http://snomed.info/id/${100 + n}`]), 0);
  assert.equal(await pairs(() => []), 0);
});
