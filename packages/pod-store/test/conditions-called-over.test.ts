import assert from "node:assert/strict";
import { test } from "node:test";
import { readText } from "@cascade-runtime/runtime";
import { Disagreements } from "../src/disagreements.js";
import { UNKNOWN_END } from "../src/entry-rows.js";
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

/** An end its source gives with no day. */
const UNKNOWN = "unknown";

/** What one record of a condition says, in its hospital's document of a day, or as the person entered it. */
interface Said {
  readonly status: string;
  readonly made: string;
  readonly by?: string;
  readonly onset?: string;
  readonly end?: string;
  readonly basis?:
    "DocumentCreated" | "SourceChanged" | "Received" | "ImportStarted";
  readonly no?: string;
  readonly entered?: boolean;
  /** The day its document was brought in; of an entry, the day it was put in where that is later than it was said. */
  readonly came?: string;
  /** The day of a later document of the same hospital that gives the same again. */
  readonly again?: string;
  /** What its name calls it, by its key in `KNEE`. */
  readonly knee?: string;
}

/** An arthritis of a knee, in names that state a side, none or both. */
const KNEE: Readonly<Record<string, string>> = {
  none: "Arthritis of a knee, bright red",
  left: "Arthritis of the LEFT knee",
  right: "Right-sided arthritis of a knee",
  both: "Arthritis of the left and right knees",
};
const ofTwoSides = (one: Said, other: Said): boolean =>
  [one.knee, other.knee].sort().join(" ") === "left right";

const nameOf = (name: string, { knee }: Said): string =>
  `${knee === undefined ? "Heart failure" : KNEE[knee]!} ${name}`;

const dated = (property: string, day: string | undefined): string =>
  day === undefined
    ? ""
    : day === UNKNOWN
      ? ` ; cascade:valueAbsentForReason [ a cascade:ValueAbsentForReason ; cascade:absentValueProperty cascade:${property} ;
           cascade:absentReasonCode <${UNKNOWN_END}> ]`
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
     <urn:x:${name}-version> prov:specializationOf <urn:x:${name}> ; cascade:patient :subject ; cascade:conditionName "${nameOf(name, said)}"${
       said.status && ` ; cascade:clinicalStatus "${said.status}"`
     }${dated("onsetDate", said.onset)}${dated("abatementDate", said.end)}${said.no === undefined ? "" : ` ; ${said.no}`} .
     <urn:x:${name}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}> ; cascade:version <urn:x:${name}-version> ;
       cascade:observedAsOf ${time(said.made)} ; cascade:observedAsOfBasis cascade:ObservedFrom${
         said.entered
           ? "EntrySessionStarted"
           : `${said.basis ?? "DocumentCreated"} ; prov:wasDerivedFrom ${document}`
       } .
     <urn:x:${name}-revision> prov:wasGeneratedBy <urn:x:${name}-act> ; prov:generatedAtTime ${time(said.came ?? said.made)} .
     <urn:x:${name}-act> a cascade:${said.entered ? "HandEntrySession" : "Import"} ; prov:startedAtTime ${time(
       (said.entered ? undefined : said.came) ?? said.made,
     )} .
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

const LISTED_OVER: Said = {
  status: "resolved",
  made: "2026-10-05",
  by: "north",
  onset: "2019-03-01",
  end: "2020-04-01",
};
const VISIT: Said = {
  status: "",
  made: "2026-10-05",
  by: "north",
  onset: "2026-06-01",
};

for (const [what, records, group, status] of [
  [
    "active",
    [LISTED_OVER, { ...VISIT, status: "active" }],
    "current",
    "active",
  ],
  ["of no status", [LISTED_OVER, VISIT], "unstated", undefined],
  [
    "of no status, in the older file",
    [{ ...LISTED_OVER, made: "2026-11-05" }, VISIT],
    "unstated",
    undefined,
  ],
] as const)
  for (const turned of [false, true])
    test(`an illness a list says was over in 2020, and a record ${what} says began in June, reads as the later record says, unmarked${turned ? ", brought in the other way round" : ""}`, async () => {
      const files = [PEOPLE, ...filesOf("epilepsy", records)];
      const { calls } = await storeOf(turned ? files.reverse() : files);
      const { items } = calls.entries({
        kind: "condition",
        conditionStatus: group,
        fields: ["status", "date", "disagreements"],
      });
      assert.deepEqual(
        items.map((row) => [row.status, row.date, row.disagreements]),
        [[status, "2026-06-01", undefined]],
      );
    });

const LEFT: Said = {
  status: "active",
  made: "2026-10-05",
  by: "north",
  knee: "left",
};
const RIGHT: Said = {
  status: "resolved",
  made: "2026-11-05",
  by: "north",
  onset: "2019-03-01",
  end: "2026-10-20",
  knee: "right",
};

for (const [what, over, disagreements] of [
  ["in its next file", RIGHT, [WORD]],
  ["in an older file", { ...RIGHT, made: "2026-08-05" }, undefined],
  ["in another hospital's next file", { ...RIGHT, by: "south" }, [WORD]],
] as const)
  for (const turned of [false, true])
    test(`a left knee a hospital says is active stays listed by its own name, and with no date of the right knee, which is over ${what}${turned ? ", under the other names" : ""}`, async () => {
      const files = filesOf("knee", turned ? [over, LEFT] : [LEFT, over]);
      for (const order of [files, [...files].reverse()]) {
        const { calls } = await storeOf([PEOPLE, ...order]);
        const { items } = calls.entries({
          kind: "condition",
          conditionStatus: "current",
          fields: ["status", "date", "abatement", "disagreements"],
        });
        assert.deepEqual(
          items.map((row) => [
            row.name,
            row.status,
            row.date,
            row["abatement"],
            row.disagreements,
          ]),
          [
            [
              nameOf(`knee-${turned ? "b" : "a"}`, LEFT),
              "active",
              undefined,
              undefined,
              disagreements,
            ],
          ],
        );
      }
    });

for (const [what, one, other] of [
  ["no side", "none", "none"],
  ["a side of the one that is over alone", "none", "right"],
  ["a side of the active one alone", "left", "none"],
  ["both sides of the active one", "both", "right"],
  ["one side", "right", "right"],
] as const)
  test(`a condition is over, unmarked, once its hospital's next file says so, where the names state ${what}`, async () => {
    const files = filesOf("knee", [
      { ...LEFT, knee: one },
      { ...RIGHT, onset: "2026-01-01", knee: other },
    ]);
    for (const order of [files, [...files].reverse()]) {
      const { calls, listed } = await storeOf([PEOPLE, ...order]);
      assert.deepEqual(listed({ conditionStatus: "current" }), []);
      const { items } = calls.entries({
        kind: "condition",
        fields: ["status", "disagreements"],
      });
      assert.deepEqual(
        items.map(({ status, disagreements }) => [status, disagreements]),
        [["resolved", undefined]],
      );
    }
  });

const OWN: Said = { status: "resolved", made: "2026-10-20", entered: true };
const OLD: Said = { status: "active", made: "2026-10-05", by: "north" };
const EPISODE: Said = {
  status: "resolved",
  made: "2026-11-05",
  by: "north",
  onset: "2017-01-01",
  end: "2018-06-01",
};

for (const [what, records, listed] of [
  [
    "the person entered as active and a clinic's later record calls over",
    [
      { ...OWN, status: "active" },
      { status: "resolved", made: "2026-11-05", by: "south" },
    ],
    true,
  ],
  [
    "the person entered as over before an older active record came in",
    [OWN, { ...OLD, came: "2026-10-30" }],
    true,
  ],
  [
    "the person entered as over, and again once an older active record had come in",
    [OWN, { ...OLD, came: "2026-10-30" }, { ...OWN, made: "2026-11-01" }],
    false,
  ],
  [
    "the person entered as over with an active record before them",
    [OWN, { ...OLD, came: "2026-10-10" }],
    false,
  ],
  [
    "the person entered as over, put in later with its day, beside an older active record",
    [
      { ...OWN, came: "2026-12-01" },
      { ...OLD, came: "2026-11-01" },
    ],
    false,
  ],
  [
    "the person entered as over, put in later with its day, beside an active record of no day",
    [
      { ...OWN, came: "2026-12-01" },
      { ...OLD, basis: "ImportStarted", came: "2026-10-05" },
    ],
    true,
  ],
  [
    "one hospital says is active, and then of an episode years before that it is resolved",
    [OLD, EPISODE],
    true,
  ],
  [
    "one hospital says is active, and then that it is resolved",
    [OLD, { ...EPISODE, end: "2026-10-20" }],
    false,
  ],
] as const satisfies readonly (readonly [string, readonly Said[], boolean])[])
  for (const turned of [false, true])
    test(`a condition ${what} is ${listed ? "listed as current, marked, with no question" : "over, unmarked"}${turned ? ", under the other names" : ""}`, async () => {
      const { store, calls } = await storeOf([
        PEOPLE,
        ...filesOf("heart", turned ? [...records].reverse() : records),
      ]);
      const { items } = calls.entries({
        kind: "condition",
        conditionStatus: listed ? "current" : "past",
      });
      assert.deepEqual(
        items.map(({ status, disagreements }) => [status, disagreements]),
        [["resolved", listed ? [WORD] : undefined]],
      );
      assert.ok(
        !reads(store)
          .review()
          .some(({ kind }) => kind === WORD),
      );
    });

/** A later import of a hospital's document that gives a record's condition in a state: its version, and how the file names it. */
const givenAgain = (
  name: string,
  version: string,
  said: { status: string; made: string; came: string },
): [string, string] => {
  const at = `${name}-${said.came}`;
  return [
    `records/${at}.ttl`,
    `<urn:x:${version}> prov:specializationOf <urn:x:${name}> ; cascade:patient :subject ; cascade:conditionName "Heart failure" ;
       cascade:clinicalStatus "${said.status}" .
     <urn:x:${at}-revision> a cascade:Revision ; cascade:revisionOf <urn:x:${name}> ; cascade:version <urn:x:${version}> ;
       cascade:observedAsOf ${time(said.made)} ; cascade:observedAsOfBasis cascade:ObservedFromDocumentCreated ;
       prov:wasDerivedFrom <urn:x:${at}-document> ; prov:wasGeneratedBy <urn:x:${at}-act> ; prov:generatedAtTime ${time(said.came)} .
     <urn:x:${at}-act> a cascade:Import ; prov:startedAtTime ${time(said.came)} .
     <urn:x:${at}-document> prov:wasGeneratedBy [ prov:qualifiedAssociation [
       prov:hadRole cascade:CustodianRole ; prov:agent <urn:x:hospital-north> ] ] .`,
  ];
};

for (const [what, resolved, active] of [
  ["resolved, and then active again", "2026-10-25", "2026-10-30"],
  [
    "active again, and then the resolved one before it",
    "2026-10-30",
    "2026-10-25",
  ],
] as const)
  test(`a condition the person entered as over is listed as current, marked, once its hospital's files of later days give it as ${what}, in the words it had before`, async () => {
    const { store, calls } = await storeOf([
      PEOPLE,
      ...filesOf("heart", [OLD, OWN]),
      givenAgain("heart-a", "heart-a-other", {
        status: "resolved",
        made: "2026-10-12",
        came: resolved,
      }),
      givenAgain("heart-a", "heart-a-version", {
        status: "active",
        made: "2026-10-15",
        came: active,
      }),
    ]);
    const { items } = calls.entries({
      kind: "condition",
      conditionStatus: "current",
    });
    assert.deepEqual(
      items.map(({ status, disagreements }) => [status, disagreements]),
      [["resolved", [WORD]]],
    );
    const union = await derived(store);
    const { rows } = await union.select(
      await readText(vocabulary.files, "queries/reads/disagreements.rq"),
    );
    assert.deepEqual(
      rows.map((row) => row.get("record")?.value),
      new Disagreements(store.db).all().map(({ record }) => long(record)),
      "as the vocabulary's query says",
    );
  });

for (const [what, days, marked] of [
  ["the same days", ["2026-10-05", "2026-10-08"], false],
  ["later days", ["2026-10-12", "2026-10-15"], true],
] as const)
  test(`a condition the person entered as over, whose hospital had called it over and then active before, is ${marked ? "listed, marked," : "over, unmarked,"} once files of ${what} say both again, five times`, async () => {
    const [before, now] = ["2026-10-05", "2026-10-08"];
    const again = Array.from({ length: 5 }, (_, month) =>
      (["resolved", "active"] as const).map((status, at) =>
        givenAgain("heart-a", `heart-a-${status}`, {
          status,
          made: days[at]!,
          came: `2026-11-${10 + 2 * month + at}`,
        }),
      ),
    ).flat();
    const { store, calls } = await storeOf([
      PEOPLE,
      ["records/heart.ttl", "<urn:x:heart-a> a cascade:ProblemOrDiagnosis ."],
      givenAgain("heart-a", "heart-a-resolved", {
        status: "resolved",
        made: before,
        came: "2026-10-10",
      }),
      givenAgain("heart-a", "heart-a-active", {
        status: "active",
        made: now,
        came: "2026-10-11",
      }),
      fileOf("heart-b", OWN),
      same("heart", ["heart-a", "heart-b"]),
      ...again,
    ]);
    const { items } = calls.entries({
      kind: "condition",
      conditionStatus: marked ? "current" : "past",
    });
    assert.deepEqual(
      items.map(({ status, disagreements }) => [status, disagreements]),
      [["resolved", marked ? [WORD] : undefined]],
    );
    const union = await derived(store);
    const { rows } = await union.select(
      await readText(vocabulary.files, "queries/reads/disagreements.rq"),
    );
    assert.deepEqual(
      rows.map((row) => row.get("record")?.value),
      new Disagreements(store.db).all().map(({ record }) => long(record)),
      "as the vocabulary's query says",
    );
  });

/** One condition of two to four records, each of a hospital's document or the person's own entry. */
const conditionOf = (pick: Pick): Said[] => {
  // One in four has no record that says it is active: lists that say it is over, and visits that give no status.
  const visits = pick(true, false, false, false);
  return Array.from({ length: pick(2, 2, 3, 3, 4) }, (): Said => {
    const entered = pick(true, false, false, false, false);
    const status = visits
      ? pick("resolved", "inactive", "", "")
      : pick(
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
    const onset = visits
      ? pick(undefined, status === "" ? "2026-06-01" : "2024-01-01")
      : pick(
          undefined,
          undefined,
          "2024-03-01",
          "2026-06-01",
          "2026-06",
          "2025",
        );
    const end = visits
      ? status === ""
        ? undefined
        : pick(undefined, "2024-05-01", "2025")
      : pick(undefined, "2024-05-01", "2026-06-01", "2025", "2024-02", UNKNOWN);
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
      ...pick<{ readonly knee?: string }>(
        {},
        {},
        ...Object.keys(KNEE).map((knee) => ({ knee })),
        ...["left", "left", "right", "right"].map((knee) => ({ knee })),
      ),
      ...(entered ? { entered } : again === undefined ? {} : { again }),
      ...(entered && pick(true, true, false)
        ? {}
        : { came: `2026-10-0${String(pick(1, 2, 3, 4, 5, 6))}` }),
    };
  });
};

const CASES = [
  "marked, its status over",
  "marked, its status active",
  "active beside over, unmarked and listed by its status",
  "active beside over, unmarked and off the list",
  "over before another began, and active",
  "over before another began, and of no status",
  "marked beside a record of no status alone",
  "off the list, its own hospital says since that it is over",
  "off the list, as the person entered it with that before them",
  "marked, the person's own word that it is active",
  "marked, a record that came in after the person said it is over",
  "marked, its own hospital's later word is of an episode before",
  "a record that says no",
  "active, its own hospital says since that one of the other side is over",
] as const;

/** How often each case came up, over every seed. */
const seen = new Map<string, number>(CASES.map((one) => [one, 0]));

const random = (seed: number, pods: number, each: number) =>
  test(`${String(pods * each)} conditions made at random (${String(seed)}): the store shows what the vocabulary's queries give, lists each that its status does, and any other only with the word`, async () => {
    const next = seeded(seed);
    const pick: Pick = (...of) => of[Math.floor(next() * of.length)]!;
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
      const called = new Map(
        made.flatMap(([name, records]) =>
          records.map((said, at) => {
            const own = `${name}-${"abcd"[at]!}`;
            return [own, nameOf(own, said)] as const;
          }),
        ),
      );
      const rows = calls.entries({
        kind: "condition",
        fields: ["id", "status", "date", "disagreements"],
        limit: 500,
      }).items;
      // What the lead is called: a row passes over the name of a lead that says no, which the vocabulary's list shows.
      const leads = new Map(
        store.db
          .prepare("SELECT iri, lead FROM entry")
          .all()
          .map(({ iri, lead }) => [
            long(String(iri)),
            called.get(String(lead).replace("urn:x:", "")),
          ]),
      );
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
        rows
          .map(({ id, status, date }) =>
            [id, leads.get(id!), status, date].join(" "),
          )
          .sort(),
        (await asked("queries/reads/entries.rq"))
          .map((cell) =>
            ["entry", "name", "status", "date"].map(cell).join(" "),
          )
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
        const given = records.filter((one) => one.no === undefined);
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
        met("active beside over, unmarked and off the list", off);
        met("a record that says no", given.length < records.length);
        // Its own hospital's later word alone takes one off that a hospital says is active.
        const before = ended.some(({ end }) =>
          records.some(
            (later) =>
              later.no === undefined &&
              (later.end === undefined || GOING.includes(later.status)) &&
              later.onset !== undefined &&
              end !== undefined &&
              end !== UNKNOWN &&
              `${end}-12-31`.slice(0, 10) < `${later.onset}-01-01`.slice(0, 10),
          ),
        );
        met("over before another began, and active", before && byStatus);
        met(
          "over before another began, and of no status",
          before && (row.status ?? null) === null,
        );
        met(
          "marked beside a record of no status alone",
          marked && going.length === 0,
        );
        // The later of the days its hospital's documents give it on.
        const day = ({ made, again = made }: Said) =>
          again > made ? again : made;
        const isSince = (one: Said, over: Said) =>
          one.entered !== true &&
          over.entered !== true &&
          one.by !== undefined &&
          over.by === one.by &&
          day(over) > day(one);
        const isBefore = (one: Said, over: Said) =>
          one.onset === undefined &&
          over.end !== undefined &&
          over.end !== UNKNOWN &&
          `${over.end}-01-01`.slice(0, 10) < day(one) &&
          (over.onset ?? "") <= `${over.end}-12-31`.slice(0, 10);
        // An entry said as it was written answers what the pod held by then, and one put in later what is of a day by then.
        const had = (one: Said, own: Said) =>
          own.entered === true &&
          ((own.came ?? own.made) > own.made
            ? one.made <= own.made || (one.again ?? "9") <= own.made
            : (one.entered === true ? one.made : (one.came ?? one.made)) <=
              own.made);
        // One of the other side ends none, but where the person entered themselves that the condition is over.
        const byThem = records.some(
          ({ entered, status }) => entered === true && ENDED.includes(status),
        );
        const endsIt = (one: Said, over: Said) =>
          isSince(one, over) &&
          !isBefore(one, over) &&
          (byThem || !ofTwoSides(one, over));
        met(
          "active, its own hospital says since that one of the other side is over",
          byStatus &&
            !byThem &&
            going.some((one) =>
              ended.some((over) => isSince(one, over) && ofTwoSides(one, over)),
            ),
        );
        const own = going.filter(({ entered }) => entered === true);
        met(
          "marked, the person's own word that it is active",
          marked && own.length > 0 && own.length === going.length,
        );
        met(
          "marked, a record that came in after the person said it is over",
          marked &&
            ended.length > 0 &&
            ended.every(
              (over) =>
                over.entered === true && going.some((one) => !had(one, over)),
            ),
        );
        met(
          "marked, its own hospital's later word is of an episode before",
          marked &&
            going.length === 1 &&
            ended.length === 1 &&
            isSince(going[0]!, ended[0]!) &&
            isBefore(going[0]!, ended[0]!),
        );
        if (!off) continue;
        const notTakenBack = going.filter(
          (one) => !ended.some((over) => endsIt(one, over)),
        );
        const left = notTakenBack.filter(
          (one) => !ended.some((over) => had(one, over)),
        );
        met(
          "off the list, its own hospital says since that it is over",
          notTakenBack.length === 0,
        );
        met(
          "off the list, as the person entered it with that before them",
          notTakenBack.length > left.length,
        );
        assert.equal(
          left.length,
          0,
          `${name} left the list with nothing that says why`,
        );
      }
    }
  });

for (const seed of [1, 2]) random(seed, 24, 15);

test("the conditions made at random hold each case", (t) => {
  for (const [one, times] of seen) {
    t.diagnostic(`${one}: ${String(times)}`);
    assert.ok(times > 0, `${one}: ${String(times)}`);
  }
});
