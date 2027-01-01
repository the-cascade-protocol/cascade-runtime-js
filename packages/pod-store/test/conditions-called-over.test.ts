import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Disagreements } from "../src/disagreements.js";
import { long } from "../src/index.js";
import { keepNegatives } from "../src/negatives.js";
import { EntryCalls, EntryRows, newPodStore } from "../src/node.js";
import { derived, PEOPLE, type Pick, seeded, time } from "./befores.js";
import { entryOf, PREFIXES, reads, workOutAll } from "./derived.js";
import { parsed, vocabulary } from "./fixtures.js";
import { meanings } from "./meanings.js";

// A condition one record says is over and another says is active (the vocabulary's runtime/currency.feature, C6h): it is
// among the current ones, with the word, and nothing is asked of it.

const WORD = "still-active";
const GOING = ["active", "recurrence", "relapse"];
const ENDED = ["inactive", "remission", "resolved"];

/** What one record of a condition says, in its hospital's document of a day, or as the person entered it. */
interface Said {
  readonly status: string;
  readonly made: string;
  readonly by?: string;
  readonly onset?: string;
  readonly end?: string;
  readonly basis?: "DocumentCreated" | "SourceChanged" | "Received";
  readonly no?: string;
  readonly entered?: boolean;
  /** The day of a later document of the same hospital that gives the same again. */
  readonly again?: string;
}

const dated = (property: string, day: string | undefined): string =>
  day === undefined
    ? ""
    : ` ; cascade:${property} "${day}"^^xsd:${{ 4: "gYear", 7: "gYearMonth" }[day.length] ?? "date"}`;

const fileOf = (name: string, said: Said): [string, string] => {
  const document = `<urn:x:${name}-document>`;
  const custody = (of: string) =>
    said.by === undefined
      ? ""
      : `${of} prov:wasGeneratedBy [ prov:qualifiedAssociation [
           prov:hadRole cascade:CustodianRole ; prov:agent <urn:x:hospital-${said.by}> ] ] .`;
  return [
    `records/${name}.ttl`,
    `<urn:x:${name}> a cascade:ProblemOrDiagnosis .
     <urn:x:${name}-version> prov:specializationOf <urn:x:${name}> ; cascade:patient :subject ; cascade:conditionName "Heart failure"${
       said.status && ` ; cascade:clinicalStatus "${said.status}"`
     }${dated("onsetDate", said.onset)}${dated("abatementDate", said.end)}${said.no === undefined ? "" : ` ; ${said.no}`} .
     <urn:x:${name}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}> ; cascade:version <urn:x:${name}-version> ;
       cascade:observedAsOf ${time(said.made)} ; cascade:observedAsOfBasis cascade:ObservedFrom${
         said.entered
           ? "EntrySessionStarted"
           : `${said.basis ?? "DocumentCreated"} ; prov:wasDerivedFrom ${document}`
       } .
     ${said.entered ? "" : custody(document)}
     ${
       said.again === undefined
         ? ""
         : `<urn:x:${name}-again> a prov:Entity ; dct:created ${time(said.again)} ;
              cascade:repeatsState [ a cascade:RepeatedState ; cascade:version <urn:x:${name}-version> ] .
            <urn:x:${name}-again-import> a cascade:Import ; prov:startedAtTime ${time("2026-12-30")} ;
              prov:used <urn:x:${name}-again> .`
     }`,
  ];
};

const same = (name: string, members: readonly string[]): [string, string] => [
  `judgments/${name}-same.ttl`,
  `<urn:x:${name}-same> a cascade:Judgment ; cascade:verdict cascade:Same ; prov:wasAttributedTo :person ;
     prov:hadMember ${members.map((each) => `<urn:x:${each}>`).join(" , ")} ; prov:generatedAtTime ${time("2026-12-31")} .`,
];

/** One condition by its records, named a, b, c... after its own name. */
const filesOf = (name: string, records: readonly Said[]) => {
  const names = records.map((_, at) => `${name}-${"abcd"[at]!}`);
  return [
    ...records.map((said, at) => fileOf(names[at]!, said)),
    same(name, names),
  ];
};

async function storeOf(files: Iterable<readonly [string, string]>) {
  const store = newPodStore();
  keepNegatives(store.db, meanings.negatives);
  for (const [path, turtle] of files)
    store.load(path, await parsed(PREFIXES + turtle, path));
  workOutAll(store);
  new EntryRows(store.db).workOutAll();
  const calls = new EntryCalls(store.db, meanings);
  const listed = (asked: object) =>
    calls
      .entries({ kind: "condition", fields: ["id"], limit: 500, ...asked })
      .items.map(({ id }) => id!)
      .sort();
  return { store, calls, listed };
}

const TWO: readonly Said[] = [
  { status: "active", made: "2026-10-05", by: "north" },
  { status: "resolved", made: "2026-11-05", by: "south" },
];

for (const [order, records] of [
  ["the active one named first", TWO],
  ["the one that is over named first", [...TWO].reverse()],
] as const)
  for (const turned of [false, true])
    test(`a condition one hospital says is resolved is listed as current, marked, and in no other group, while another says it is active: ${order}${turned ? ", brought in the other way round" : ""}`, async () => {
      const files = [PEOPLE, ...filesOf("heart", records)];
      const { store, calls, listed } = await storeOf(
        turned ? files.reverse() : files,
      );
      const { items } = calls.entries({
        kind: "condition",
        conditionStatus: "current",
      });
      assert.deepEqual(
        items.map(({ status, disagreements }) => [status, disagreements]),
        [["resolved", [WORD]]],
      );
      assert.equal(listed({ status: "active" }).length, 1);
      assert.equal(listed({ status: "resolved" }).length, 1);
      assert.equal(
        listed({ conditionStatus: ["past", "unstated", "says-no"] }).length,
        0,
      );
      assert.equal(listed({ conditionStatus: ["current", "past"] }).length, 1);
      assert.deepEqual(
        calls
          .counts({ kind: "condition", by: ["conditionStatus"] })
          .map(({ conditionStatus, entries }) => [conditionStatus, entries]),
        [["current", 1]],
      );
      assert.deepEqual(
        reads(store)
          .review()
          .filter(({ kind }) => kind === WORD),
        [],
      );
    });

/** One condition of two to four records, each of a hospital's document or the person's own entry. */
const conditionOf = (pick: Pick): Said[] =>
  Array.from({ length: pick(2, 2, 3, 3, 4) }, (): Said => {
    const entered = pick(true, ...Array.from({ length: 9 }, () => false));
    const status = pick(
      "active",
      "active",
      "recurrence",
      "relapse",
      "resolved",
      "resolved",
      "remission",
      "inactive",
      "",
    );
    const by = pick(undefined, "one", "one", "two", "three");
    const onset = pick(
      undefined,
      undefined,
      "2024-03-01",
      "2026-06-01",
      "2026-06",
      "2025",
    );
    const end = pick(undefined, "2024-05-01", "2026-06-01", "2025", "2024-02");
    const no = pick(
      ...Array.from({ length: 11 }, () => undefined),
      `cascade:verificationStatus "refuted"`,
    );
    const again = pick(undefined, undefined, undefined, "2026-10-04");
    return {
      status,
      made: `2026-10-0${String(pick(1, 1, 2, 3, 5))}`,
      basis: pick(
        "DocumentCreated",
        "DocumentCreated",
        "DocumentCreated",
        "SourceChanged",
        "Received",
      ),
      ...(by === undefined ? {} : { by }),
      ...(onset === undefined ? {} : { onset }),
      ...(end === undefined || GOING.includes(status) ? {} : { end }),
      ...(no === undefined ? {} : { no }),
      ...(entered ? { entered } : again === undefined ? {} : { again }),
    };
  });

const CASES = [
  "marked, its status over",
  "marked, its status active",
  "active beside over, unmarked and listed by its status",
  "active beside over, unmarked and off the list",
  "off the list, its episodes apart",
  "off the list, its own hospital says since that it is over",
  "off the list, as the person entered it",
  "a record that says no",
] as const;

const random = (seed: number, pods: number, each: number) =>
  test(`${String(pods * each)} conditions made at random (${String(seed)}): the store shows what the vocabulary's queries give, lists each that its status does, and any other only with the word`, async (t) => {
    const next = seeded(seed);
    const pick: Pick = (...of) => of[Math.floor(next() * of.length)]!;
    const seen = new Map<string, number>(CASES.map((one) => [one, 0]));
    for (let pod = 0; pod < pods; pod++) {
      const made = Array.from(
        { length: each },
        (_, at) => [`c${String(at)}`, conditionOf(pick)] as const,
      );
      const files = made
        .flatMap(([name, records]) => filesOf(name, records))
        .map((file) => [next(), file] as const)
        .sort(([a], [b]) => a - b)
        .map(([, file]) => file);
      const { store, calls, listed } = await storeOf([PEOPLE, ...files]);

      const union = await derived(store);
      const asked = async (path: string, wanted?: string) => {
        const query = await readText(vocabulary.files, path);
        const { rows } = await union.select(
          wanted === undefined
            ? query
            : query.replace("(UNDEF UNDEF)", `(UNDEF "${wanted}")`),
        );
        return rows.map((row) => (name: string) => row.get(name)?.value ?? "");
      };
      const rows = calls.entries({
        kind: "condition",
        fields: ["id", "status", "disagreements"],
        limit: 500,
      }).items;
      assert.deepEqual(
        new Disagreements(store.db)
          .all()
          .map(({ entry, word, record, other }) =>
            [long(entry), word, long(record), long(other)].join(" "),
          )
          .sort(),
        (await asked("queries/reads/disagreements.rq"))
          .map((cell) =>
            ["entry", "disagreement", "record", "other"].map(cell).join(" "),
          )
          .sort(),
        `the pairs of pod ${String(pod)}`,
      );
      assert.deepEqual(
        rows.map(({ id, status }) => `${id!} ${status ?? ""}`.trim()).sort(),
        (await asked("queries/reads/entries.rq"))
          .map((cell) => `${cell("entry")} ${cell("status")}`.trim())
          .sort(),
      );
      assert.deepEqual(
        listed({ status: "active" }),
        (await asked("queries/reads/entries.rq", "active"))
          .map((cell) => cell("entry"))
          .sort(),
      );
      assert.ok(
        !(await asked("queries/reads/review.rq")).some(
          (cell) => cell("kind") === WORD,
        ) &&
          !reads(store)
            .review()
            .some(({ kind }) => kind === WORD),
        "nothing is asked of a condition",
      );

      const current = new Set(listed({ conditionStatus: "current" }));
      const groups = ["current", "past", "says-no", "unstated"].map(
        (group) => listed({ conditionStatus: group }).length,
      );
      assert.equal(
        groups.reduce((sum, of) => sum + of, 0),
        rows.length,
        "each is in one group",
      );
      for (const [name, records] of made) {
        const entry = long(entryOf(store, `urn:x:${name}-a`) ?? "");
        const row = rows.find(({ id }) => id === entry)!;
        const marked = row.disagreements?.includes(WORD as never) ?? false;
        const byStatus = GOING.includes(row.status ?? "");
        // The status is the one it had before there was a word, so this is the list as it was, and what came to it.
        assert.equal(current.has(entry), byStatus || marked, name);
        const given = records.filter(
          (one) => one.no === undefined && one.entered !== true,
        );
        const going = given.filter(({ status }) => GOING.includes(status));
        const ended = given.filter(({ status }) => ENDED.includes(status));
        const both = going.length > 0 && ended.length > 0;
        const met = (one: (typeof CASES)[number], is: boolean) =>
          seen.set(one, seen.get(one)! + (is ? 1 : 0));
        met(
          "marked, its status over",
          marked && ENDED.includes(row.status ?? ""),
        );
        met("marked, its status active", marked && byStatus);
        met(
          "active beside over, unmarked and listed by its status",
          both && !marked && byStatus,
        );
        const off = both && !current.has(entry);
        const entered = records.some((one) => one.entered === true);
        met("active beside over, unmarked and off the list", off);
        met("off the list, as the person entered it", off && entered);
        met("a record that says no", given.length < records.length && !entered);
        // Nothing else takes one off that a hospital says is active: an episode that began since, or its own hospital's word.
        if (!off || entered) continue;
        const day = (one: Said) => one.again ?? one.made;
        const left = going.filter(
          (one) =>
            !ended.some(
              (over) =>
                one.by !== undefined &&
                over.by === one.by &&
                day(over) > day(one),
            ),
        );
        met(
          "off the list, its own hospital says since that it is over",
          left.length === 0,
        );
        met("off the list, its episodes apart", left.length > 0);
        for (const one of left)
          assert.ok(
            one.onset !== undefined &&
              ended.some(({ end }) => end !== undefined),
            `${name} left the list with nothing that says why`,
          );
      }
    }
    for (const [one, times] of seen) {
      t.diagnostic(`${one}: ${String(times)}`);
      assert.ok(times > 2, `${one}: ${String(times)}`);
    }
  });

for (const seed of [1, 2]) random(seed, 24, 15);
