import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { PodStore } from "../src/index.js";
import { PodMatcher } from "../src/matcher.js";
import {
  derivedSql,
  EntryRows,
  layoutSql,
  newPodStore,
  PodIndex,
} from "../src/node.js";
import { takeTables } from "../src/tables.js";
import { openWasmDatabase, sqlite } from "../src/wasm-database.js";
import { seeded } from "./befores.js";
import {
  ADDRESS,
  fixtureFiles,
  fixtureNames,
  parsed,
  vocabulary,
} from "./fixtures.js";
import { PREFIXES } from "./derived.js";
import { meanings } from "./meanings.js";
import { ruleListOf } from "./rule-list.js";
import { takeFixtureRows } from "./table-rows.js";

// A store kept beside a pod works out again, at each write, only what the write touches. Whatever it touches, the
// store must hold what a store built whole from the same files holds. Each fixture of the vocabulary is written one file
// at a time, in two orders: as its paths sort, and with the files that file or take back a judgment last, as a person
// judges what is already in the pod. After every file, and after the matcher's recheck (M7) at the end, every table the
// store works out is compared with a store built whole from the files so far.

const DERIVED = [
  "current",
  "entry_member",
  "entry",
  "medication",
  "short_reference WHERE what = 'entry'",
  "matcher_stale",
  "matcher_unmet",
];

const JUDGING = new Set([
  "https://ns.cascadeprotocol.org/cascade#verdict",
  "http://www.w3.org/ns/prov#invalidated",
]);

type File = readonly [path: string, triples: readonly Triple[]];

const unread = { read: () => Promise.resolve(undefined) };

/** Every row of every table the store works out, as lines in order. */
function derived(index: PodIndex): string[] {
  return DERIVED.flatMap((table) =>
    index.store.db
      .prepare(`SELECT * FROM ${table}`)
      .all()
      .map((row) => `${table} ${JSON.stringify(row)}`)
      .sort(),
  );
}

/** An empty store: what each `whole` puts in it is undone again, since making a store takes longer than filling it. */
const empty = new PodIndex(newPodStore(), unread, ADDRESS);

/** What a store built whole from the files holds, everything it works out worked out at once. */
function whole(files: readonly File[]): string[] {
  return empty.store.undone(() => {
    for (const [path, triples] of files) empty.store.load(path, triples);
    empty.workOutAll();
    return derived(empty);
  });
}

/** What a store built whole holds once the recheck has run over it and everything is worked out again. */
async function wholeAndRechecked(
  fixture: string,
  files: readonly File[],
): Promise<string[]> {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  for (const [path, triples] of files) index.store.load(path, triples);
  index.workOutAll();
  // The recheck reads the current versions, as it does after a store takes the pod's files in.
  await rechecked(index, fixture);
  index.workOutAll();
  return derived(index);
}

/** The recheck of the matcher's Sames (M7) under the rule list and tables the fixture holds; false when it holds none. */
async function rechecked(index: PodIndex, fixture: string): Promise<boolean> {
  const list = await ruleListOf(index.store);
  if (list === undefined) return false;
  await takeFixtureRows(index.store, fixture);
  await new PodMatcher(index.store, vocabulary.layout, list).recheck(false);
  return true;
}

for (const fixture of await fixtureNames(vocabulary.files))
  test(`${fixture}: written file by file, the store holds what a store built whole holds`, async () => {
    const files = [...(await fixtureFiles(vocabulary.files, fixture))];
    const judging = ([, triples]: File) =>
      triples.some(([, predicate]) => JUDGING.has(predicate.value));
    const last = [
      ...files.filter((file) => !judging(file)),
      ...files.filter(judging),
    ];
    const orders = last.every((file, at) => file === files[at])
      ? [files]
      : [files, last];
    for (const order of orders) {
      const index = new PodIndex(newPodStore(), unread, ADDRESS);
      for (const [at, [path, triples]] of order.entries()) {
        await index.take([{ path, triples }]);
        const so = order.slice(0, at + 1);
        assert.deepEqual(
          derived(index),
          whole(so),
          `after ${so.map(([each]) => each).join(", ")}`,
        );
      }
      if (await rechecked(index, fixture))
        assert.deepEqual(
          derived(index),
          await wholeAndRechecked(fixture, order),
          `after ${order.map(([each]) => each).join(", ")} and the recheck`,
        );
    }
  });

// C7, written as a person answers a clock finding: the discount after the pulls. Before it, the revision from the clock
// that was behind is not current; filed, it stands beside the latest and the least IRI picks it; retracted, the
// ranking is as it was.
test("a ClockDiscounted filed after the pulls makes current a revision of the act that was not, and its retraction undoes it (C7)", async () => {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const take = async (path: string, turtle: string) =>
    index.take([{ path, triples: await parsed(PREFIXES + turtle, path) }]);
  const current = () =>
    index.store.db
      .prepare("SELECT revision FROM current WHERE record = 'urn:x:gout'")
      .get()?.["revision"];
  await take(
    "records.ttl",
    `:subject a cascade:Subject .
:gout a cascade:ProblemOrDiagnosis .
:goutActive prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:goutResolved prov:specializationOf :gout ; cascade:patient :subject ; cascade:conditionName "Gout" .
:aSkewed a cascade:Revision ; cascade:revisionOf :gout ; cascade:version :goutActive ; prov:wasGeneratedBy :skewedPull ;
  prov:generatedAtTime "2026-01-20T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-20T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromImportStarted .
:bLater a cascade:Revision ; cascade:revisionOf :gout ; cascade:version :goutResolved ; prov:wasGeneratedBy :theirPull ;
  prov:generatedAtTime "2026-01-25T00:00:00Z"^^xsd:dateTime ; cascade:observedAsOf "2026-01-25T00:00:00Z"^^xsd:dateTime ;
  cascade:observedAsOfBasis cascade:ObservedFromImportStarted .
:person a prov:Person .`,
  );
  assert.equal(current(), "urn:x:bLater");
  await take(
    "judgments/discounted.ttl",
    `:discounted a cascade:Judgment ; cascade:verdict cascade:ClockDiscounted ; prov:hadMember :skewedPull ;
  prov:wasAttributedTo :person ; prov:generatedAtTime "2026-01-26T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(current(), "urn:x:aSkewed");
  await take(
    "retractions/discounted.ttl",
    `:retraction a prov:Activity ; prov:invalidated :discounted ; prov:wasAssociatedWith :person ;
  prov:startedAtTime "2026-01-27T00:00:00Z"^^xsd:dateTime .`,
  );
  assert.equal(current(), "urn:x:bLater");
});

// C1, C6: an import that only gives a held state again names no record, and no judgment on that import does either, so what
// the entry shows is reached through what the import repeats. Three records judged one, each read from a pull of its own.
test("an entry is worked out again when a pull repeats a member's older state, when that pull's clock is discounted, and when the discount is taken back (C1, C7)", async () => {
  const at = (day: string) => `"2026-${day}T09:00:00Z"^^xsd:dateTime`;
  const pull = (name: string, day: string) =>
    `:${name}Document a prov:Entity ; pav:retrievedBy :app ; pav:retrievedOn ${at(day)} .
:${name}Import a cascade:DocumentImport ; prov:used :${name}Document ; prov:startedAtTime ${at(day)} .\n`;
  const record = (name: string, status: string, day: string) =>
    `${pull(name, day)}:${name} a cascade:ProblemOrDiagnosis .
:${name}Version prov:specializationOf :${name} ; cascade:patient :subject ; cascade:conditionName "Asthma" ; cascade:clinicalStatus "${status}" .
:${name}Revision a cascade:Revision ; cascade:revisionOf :${name} ; cascade:version :${name}Version ; prov:wasDerivedFrom :${name}Document ;
  prov:wasGeneratedBy :${name}Import ; cascade:observedAsOf ${at(day)} ; cascade:observedAsOfBasis cascade:ObservedFromRetrieved .\n`;
  const judged = (name: string, verdict: string, members: string) =>
    `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; prov:hadMember ${members} ; prov:wasAttributedTo :person ;
  prov:generatedAtTime ${at("03-02")} .\n`;
  const steps = [
    `:subject a cascade:Subject . :person a prov:Person .\n` +
      record("a", "active", "01-01") +
      record("b", "resolved", "02-01") +
      record("c", "remission", "01-15") +
      judged("same", "Same", ":a , :b , :c"),
    `${pull("again", "03-01")}:againDocument cascade:repeatsState :aRevision .`,
    judged("discounted", "ClockDiscounted", ":againImport"),
    `:retraction a prov:Activity ; prov:invalidated :discounted ; prov:wasAssociatedWith :person .`,
    `:laterImport a cascade:DocumentImport ; prov:used :bDocument ; cascade:retrievedAgainOn ${at("04-01")} ; prov:startedAtTime ${at("04-01")} .`,
  ];
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  const so: File[] = [];
  const shown: string[] = [];
  for (const [n, turtle] of steps.entries()) {
    const path = `step${n}.ttl`;
    const file: File = [path, await parsed(PREFIXES + turtle, path)];
    so.push(file);
    await index.take([{ path, triples: file[1] }]);
    const db = index.store.db;
    shown.push(
      [
        String(db.prepare("SELECT status FROM entry").get()?.["status"]),
        ...db
          .prepare("SELECT record FROM entry_member ORDER BY place")
          .all()
          .map((row) => String(row["record"]).replace("urn:x:", "")),
      ].join(" "),
    );
    assert.deepEqual(derived(index), whole(so), `after ${path}`);
  }
  // Discounted, the pull that repeated the first state times nothing: that record is last seen when it was first pulled.
  assert.deepEqual(shown, [
    "resolved b c a",
    "active a b c",
    "resolved b c a",
    "active a b c",
    "resolved b a c",
  ]);
});

// A refresh gives most states again as they were. What an entry shows can change with that alone only where members are
// ranked by when each was last seen, or an allergy's end is held against it; every other row is left as it is.

const on = (day: string) => `"2026-${day}T09:00:00Z"^^xsd:dateTime`;
const DAY_ONE = "01-01";

/** A document read on `day` and the import that used it. */
const readOn = (name: string, day: string, says = "") =>
  `:${name} a prov:Entity ; pav:retrievedBy :app ; pav:retrievedOn ${on(day)} ${says} .
   :${name}Import a cascade:DocumentImport ; prov:used :${name} ; prov:startedAtTime ${on(day)} .\n`;

/** A state of a record, `state`, of the document `from`, read on `day`. */
const stateOf = (
  record: string,
  state: string,
  says: string,
  from: string,
  day: string,
) =>
  `:${state}V prov:specializationOf :${record} ; ${says} .
   :${state} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${state}V ; prov:wasDerivedFrom :${from} ;
     prov:wasGeneratedBy :${from}Import ; cascade:observedAsOf ${on(day)} ; cascade:observedAsOfBasis cascade:ObservedFromRetrieved .\n`;

const OF_ME = "cascade:patient :subject";
const recordOf = (name: string, kind: string, says: string) =>
  `:${name} a cascade:${kind} .\n${stateOf(name, `${name}R`, says, "first", DAY_ONE)}`;

const judgedBy = (name: string, verdict: string, says: string, day = "02-20") =>
  `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ; prov:wasAttributedTo :person ;
     prov:generatedAtTime ${on(day)} .\n`;

const LOINC = "http://loinc.org/rdf/";
const RECORDS = [
  recordOf(
    "medicine",
    "PrescribedOrReportedMedication",
    `${OF_ME} ; cascade:drugName "Warfarin" ; cascade:workflowStatus "active"`,
  ),
  recordOf(
    "gout",
    "ProblemOrDiagnosis",
    `${OF_ME} ; cascade:conditionName "Gout" ; cascade:clinicalStatus "active"`,
  ),
  recordOf(
    "creatinine",
    "Observation",
    `${OF_ME} ; cascade:testName "Creatinine" ; cascade:testCode <${LOINC}2160-0>`,
  ),
  recordOf(
    "unclaimed",
    "ProblemOrDiagnosis",
    `cascade:patient :profile ; cascade:conditionName "Asthma" ; cascade:clinicalStatus "active"`,
  ),
  recordOf(
    "penicillin",
    "AllergyOrIntolerance",
    `${OF_ME} ; cascade:allergenName "Penicillin" ; cascade:clinicalStatus "active" ; cascade:abatementDate "2026-02-01"^^xsd:date`,
  ),
  recordOf(
    "here",
    "ProblemOrDiagnosis",
    `${OF_ME} ; cascade:conditionName "Eczema" ; cascade:clinicalStatus "active"`,
  ),
  recordOf(
    "there",
    "ProblemOrDiagnosis",
    `${OF_ME} ; cascade:conditionName "Eczema" ; cascade:clinicalStatus "resolved"`,
  ),
];
const NAMES = [
  "medicine",
  "gout",
  "creatinine",
  "unclaimed",
  "penicillin",
  "here",
  "there",
];
const FIRST = `:subject a cascade:Subject . :person a prov:Person . :profile a cascade:PatientProfile .
${readOn("first", DAY_ONE)}${RECORDS.join("")}${judgedBy("same", "Same", "prov:hadMember :here , :there", "01-02")}`;
/** The first pull's states, all given again. */
const AGAIN = readOn(
  "again",
  "03-01",
  `; cascade:repeatsState ${NAMES.map((name) => `:${name}R`).join(" , ")}`,
);

/** An index with the first pull taken in, each `take` of Turtle more, and the record's row as it shows. */
async function refreshing() {
  const index = new PodIndex(
    newPodStore(),
    unread,
    ADDRESS,
    undefined,
    meanings,
  );
  let files = 0;
  const take = async (turtle: string) => {
    const path = `file${files++}.ttl`;
    await index.take([
      { path, triples: await parsed(PREFIXES + turtle, path) },
    ]);
  };
  await take(FIRST);
  const row = (record: string) =>
    index.store.db
      .prepare(
        "SELECT entry.* FROM entry_member JOIN entry ON entry.iri = entry_member.entry WHERE record = ?",
      )
      .get(`urn:x:${record}`);
  return { index, take, row };
}

test("a refresh works out the entries of what it brought, and of what it only gave again none but those of several members and an allergy's", async () => {
  const { index, take } = await refreshing();
  const worked = mock.method(EntryRows.prototype, "workOut");
  try {
    await take(
      AGAIN +
        recordOf(
          "new",
          "ProblemOrDiagnosis",
          `${OF_ME} ; cascade:conditionName "New"`,
        ),
    );
    const entries = new Set(
      worked.mock.calls.flatMap((call) => [
        ...(call.arguments[0] as Iterable<string>),
      ]),
    );
    const of = index.store.db
      .prepare("SELECT record, entry FROM entry_member ORDER BY record")
      .all()
      .filter((row) => entries.has(String(row["entry"])))
      .map((row) => String(row["record"]).replace("urn:x:", ""));
    assert.deepEqual(of, ["here", "new", "penicillin", "there"]);
  } finally {
    worked.mock.restore();
  }
});

const TABLE = "urn:uuid:3c0f1a2b-4d5e-4f60-8a71-92b3c4d5e6f1";

/** Gives the store a table that classes the creatinine code as a laboratory's. */
async function takeClassTable(index: PodIndex): Promise<void> {
  await takeTables(index.store, {
    index: await parsed(
      `${PREFIXES}:classes a cascade:ReferenceSeries ; cascade:tableKind cascade:CodeClasses ; cascade:defaultTableVersion <${TABLE}> .
       <${TABLE}> a prov:Entity ; prov:specializationOf :classes .`,
      "references.ttl",
    ),
    rows: () =>
      parsed(`${PREFIXES}<${LOINC}2160-0> cascade:codeClass "1" .`, "rows.ttl"),
  });
}
/** What comes with, or just before, states given again: the record whose row it changes, the column, and what it was and is. */
const STALE: readonly (readonly [
  what: string,
  before: string,
  more: string,
  record: string,
  column: string,
  was: unknown,
  is: unknown,
])[] = [
  [
    "a medicine stopped",
    "",
    stateOf(
      "medicine",
      "stopped",
      `${OF_ME} ; cascade:drugName "Warfarin" ; cascade:workflowStatus "stopped"`,
      "later",
      "03-05",
    ),
    "medicine",
    "status",
    "active",
    "stopped",
  ],
  [
    "a medicine not to be taken",
    "",
    stateOf(
      "medicine",
      "refused",
      `${OF_ME} ; cascade:drugName "Warfarin" ; cascade:workflowStatus "active" ; cascade:doNotPerform true`,
      "later",
      "03-05",
    ),
    "medicine",
    "negative",
    0,
    1,
  ],
  [
    "a person's answer",
    "",
    judgedBy("takes", "Taking", "prov:hadMember :medicine"),
    "medicine",
    "answered",
    0,
    1,
  ],
  [
    "an answer taken back",
    judgedBy("takes", "Taking", "prov:hadMember :medicine"),
    ":back a prov:Activity ; prov:invalidated :takes ; prov:wasAssociatedWith :person .",
    "medicine",
    "answered",
    1,
    0,
  ],
  [
    "a state called an error",
    "",
    judgedBy("wrong", "Erroneous", "prov:hadMember :goutR"),
    "gout",
    "status",
    "active",
    undefined,
  ],
  [
    "a claim of the profile a record names",
    "",
    judgedBy(
      "mine",
      "About",
      "cascade:subject :subject ; prov:hadMember :profile",
    ),
    "unclaimed",
    "status",
    undefined,
    "active",
  ],
  [
    "a claim taken back",
    judgedBy(
      "mine",
      "About",
      "cascade:subject :subject ; prov:hadMember :profile",
    ),
    ":back a prov:Activity ; prov:invalidated :mine ; prov:wasAssociatedWith :person .",
    "unclaimed",
    "status",
    "active",
    undefined,
  ],
  [
    "two records no longer one",
    "",
    ":back a prov:Activity ; prov:invalidated :same ; prov:wasAssociatedWith :person .",
    "here",
    "sources",
    2,
    1,
  ],
  [
    "a result a document says is a laboratory's",
    "",
    ":creatinine a cascade:LaboratoryTestResult .",
    "creatinine",
    "kind",
    "cascade:Observation",
    "cascade:LaboratoryTestResult",
  ],
  // Nothing is filed of these two: the state given again is itself what changes the row.
  [
    "an older state given again",
    readOn("second", "02-01") +
      stateOf(
        "gout",
        "over",
        `${OF_ME} ; cascade:conditionName "Gout" ; cascade:clinicalStatus "resolved"`,
        "second",
        "02-01",
      ),
    "",
    "gout",
    "status",
    "resolved",
    "active",
  ],
  [
    "an allergy's end that has come",
    "",
    "",
    "penicillin",
    "status",
    "active",
    "resolved",
  ],
];

for (const [what, before, more, record, column, was, is] of STALE)
  test(`${what} shows after a refresh that also gives the record's state again`, async () => {
    const { index, take, row } = await refreshing();
    if (before !== "") await take(before);
    assert.equal(row(record)?.[column], was, "before");
    await take(`${AGAIN}${more === "" ? "" : readOn("later", "03-05")}${more}`);
    assert.equal(row(record)?.[column], is, "after");
    const written = derived(index);
    index.workOutAll();
    assert.deepEqual(written, derived(index));
  });

test("a reference table that came to class a result shows after a refresh that only gives the result again (C11)", async () => {
  const { index, take, row } = await refreshing();
  assert.equal(row("creatinine")?.["laboratory"], "unknown");
  await takeClassTable(index);
  await take(AGAIN);
  assert.equal(row("creatinine")?.["laboratory"], "by-table");
  const written = derived(index);
  index.workOutAll();
  assert.deepEqual(written, derived(index));
});

// The same of refreshes made up at random, each giving most states again, some other things happening with them: after
// each, the rows are those of everything worked out afresh. The seeds are fixed, so a failure is the same every run.

const KINDS = [
  "med",
  "med",
  "all",
  "all",
  "cond",
  "cond",
  "obs",
  "disp",
  "vac",
];
const CLASS_OF: Readonly<Record<string, string>> = {
  med: "PrescribedOrReportedMedication",
  all: "AllergyOrIntolerance",
  cond: "ProblemOrDiagnosis",
  obs: "Observation",
  disp: "MedicationDispense",
  vac: "Vaccination",
};

/** The seeds run, two of them on SQLite's WebAssembly build. */
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const ON_WASM = [4, 8];

interface Made {
  readonly name: string;
  readonly kind: string;
}

/** The files of one seed: a first pull, then ten refreshes, each with what happens in it. */
function refreshesOf(seed: number) {
  const random = seeded(seed);
  const pick = <T>(...of: readonly T[]) =>
    of[Math.floor(random() * of.length)] as T;
  const chance = (odds: number) => random() < odds;
  const records: Made[] = [];
  const states: { name: string; record: Made }[] = [];
  const documents: string[] = [];
  const judgments: string[] = [];
  let named = 0;
  let clock = 20;
  const day = (n: number) =>
    new Date(Date.UTC(2026, 0, 1 + n)).toISOString().slice(0, 10);
  const at = (n: number) => `"${day(n)}T09:00:00Z"^^xsd:dateTime`;
  const date = () => `"${day(Math.floor(random() * 160))}"^^xsd:date`;

  const says = (kind: string): string => {
    const all = [
      `cascade:patient ${pick(":subject", ":subject", ":subject", ":profile")}`,
    ];
    const may = (odds: number, said: () => string) => {
      if (chance(odds)) all.push(said());
    };
    if (kind === "med") {
      all.push(
        `cascade:drugName "${pick("Warfarin", "Aspirin")}"`,
        `cascade:workflowStatus "${pick("active", "active", "stopped", "completed", "entered-in-error")}"`,
        `cascade:prescribedOrReported "${pick("prescribed", "reported")}"`,
      );
      may(0.2, () => "cascade:doNotPerform true");
      may(0.15, () => 'cascade:medicationRequestIntent "proposal"');
      may(0.4, () => `cascade:prescriptionWrittenDate ${date()}`);
      may(0.3, () => `cascade:medicationUseEndDate ${date()}`);
      may(0.3, () => `cascade:medicationUseStartDate ${date()}`);
      const earlier = records.filter((each) => each.kind === "med");
      if (earlier.length > 0)
        may(0.2, () => `cascade:priorPrescription :${pick(...earlier).name}`);
    }
    if (kind === "all") {
      all.push('cascade:allergenName "Penicillin"');
      may(0.6, () => `cascade:clinicalStatus "${pick("active", "inactive")}"`);
      may(0.6, () => `cascade:abatementDate ${date()}`);
      may(0.3, () => `cascade:recordedDate ${date()}`);
      may(
        0.2,
        () =>
          `cascade:verificationStatus "${pick("refuted", "confirmed", "entered-in-error")}"`,
      );
      may(0.1, () => "cascade:statedAbsent true");
      may(0.4, () => `cascade:allergyCriticality "${pick("high", "low")}"`);
      may(
        0.3,
        () => `cascade:severityStatedForAllergy "${pick("mild", "severe")}"`,
      );
    }
    if (kind === "cond") {
      all.push(
        'cascade:conditionName "Gout"',
        `cascade:clinicalStatus "${pick("active", "resolved", "remission")}"`,
      );
      may(0.3, () => `cascade:abatementDate ${date()}`);
      may(
        0.2,
        () =>
          `cascade:verificationStatus "${pick("refuted", "entered-in-error")}"`,
      );
      may(0.15, () => "cascade:statedAbsent true");
    }
    if (kind === "obs") {
      all.push(
        'cascade:testName "Creatinine"',
        `cascade:testCode <${LOINC}${pick("2160-0", "1-1")}>`,
        `cascade:resultValueText "${pick(1, 2, 3)}"`,
      );
      may(0.3, () => 'cascade:reportCategory "laboratory"');
    }
    if (kind === "disp")
      all.push(
        'cascade:drugName "Aspirin"',
        `cascade:workflowStatus "${pick("completed", "cancelled", "entered-in-error")}"`,
      );
    if (kind === "vac") {
      all.push(
        'cascade:vaccineName "Flu"',
        `cascade:workflowStatus "${pick("completed", "not-done")}"`,
      );
      may(0.3, () => "cascade:subpotent true");
    }
    return all.join(" ; ");
  };

  const stateIn = (record: Made, document: string) => {
    const name = `s${named++}`;
    const observed = Math.floor(clock - random() * 15);
    states.push({ name, record });
    return `:${name}V prov:specializationOf :${record.name} ; ${says(record.kind)} .
:${name} a cascade:Revision ; cascade:revisionOf :${record.name} ; cascade:version :${name}V ; prov:wasDerivedFrom :${document} ;
  prov:wasGeneratedBy :${document}I ; prov:generatedAtTime ${at(clock)} ; cascade:observedAsOf ${at(observed)} ;
  cascade:observedAsOfBasis cascade:ObservedFromRetrieved .\n`;
  };
  const read = (document: string, more = "") => {
    documents.push(document);
    const retrieved = Math.floor(clock - random() * (chance(0.3) ? 25 : 3));
    return `:${document} a prov:Entity ; pav:retrievedBy :app ; pav:retrievedOn ${at(retrieved)} ${more} .
:${document}I a cascade:DocumentImport ; prov:used :${document} ; prov:startedAtTime ${at(clock)} .\n`;
  };
  const recordIn = (document: string) => {
    const kind = pick(...KINDS);
    const made = {
      name: `r${Math.floor(random() * 1e6)}-${named++}`,
      kind,
    };
    records.push(made);
    return `:${made.name} a cascade:${CLASS_OF[kind]} .\n${stateIn(made, document)}`;
  };
  const judged = (verdict: string, members: readonly string[], more = "") => {
    const name = `j${named++}`;
    judgments.push(name);
    return `:${name} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${more} prov:hadMember ${members.map((member) => `:${member}`).join(" , ")} ;
  prov:wasAttributedTo :person ; prov:generatedAtTime ${at(clock)} .\n`;
  };
  /** Two records of one kind, or none. */
  const pair = (): readonly [Made, Made] | undefined => {
    const one = pick(...records);
    const others = records.filter(
      (each) => each !== one && each.kind === one.kind,
    );
    return others.length > 0 ? [one, pick(...others)] : undefined;
  };
  const ofTwo = (verdict: string) => () => {
    const two = pair();
    return two
      ? judged(
          verdict,
          two.map((each) => each.name),
        )
      : "";
  };

  const events: Readonly<Record<string, (document: string) => string>> = {
    "a new state": (document) => stateIn(pick(...records), document),
    "a new record": (document) => recordIn(document),
    Same: ofTwo("Same"),
    Different: ofTwo("Different"),
    Separate: () => {
      const two = pair();
      return two
        ? judged(
            "Separate",
            two.map((each) => each.name),
            `cascade:fromMember :${two[0].name} ;`,
          )
        : "";
    },
    "an answer": () => {
      const medicines = records.filter((each) => each.kind === "med");
      return medicines.length > 0
        ? judged(pick("Taking", "StoppedTaking"), [pick(...medicines).name])
        : "";
    },
    "an answer about an allergy": () => {
      const two = pick(...records.filter((each) => each.kind === "all"));
      const mates = records.filter((each) => each.kind === "all");
      return two
        ? judged(
            pick("StillPresent", "NoLongerPresent", "NoLongerPresent"),
            pick([two.name], [...new Set([two.name, pick(...mates).name])]),
            `prov:wasDerivedFrom ${documents.map((each) => `:${each}`).join(" , ")} ;`,
          )
        : "";
    },
    "a state in error": () => judged("Erroneous", [pick(...states).name]),
    "an import in error": () => judged("Erroneous", [`${pick(...documents)}I`]),
    Before: () => {
      const one = pick(...states);
      const other = pick(...states);
      return one !== other && one.record.kind === other.record.kind
        ? judged(
            "Before",
            [one.name, other.name],
            `cascade:earlierMember :${one.name} ;`,
          )
        : "";
    },
    "a clock discounted": () =>
      judged("ClockDiscounted", [`${pick(...documents)}I`]),
    "a claim": () => judged("About", ["profile"], "cascade:subject :subject ;"),
    "a retraction": () =>
      judgments.length > 0
        ? `:b${named++} a prov:Activity ; prov:invalidated :${pick(...judgments)} ; prov:wasAssociatedWith :person ; prov:startedAtTime ${at(clock)} .\n`
        : "",
    "a laboratory result": () => {
      const results = records.filter((each) => each.kind === "obs");
      return results.length > 0
        ? `:${pick(...results).name} a cascade:LaboratoryTestResult .\n`
        : "";
    },
    "a document got again": () =>
      `:g${named++}I a cascade:DocumentImport ; prov:used :${pick(...documents)} ; cascade:retrievedAgainOn ${at(clock)} ; prov:startedAtTime ${at(clock)} .\n`,
  };

  let first = `:subject a cascade:Subject . :person a prov:Person . :profile a cascade:PatientProfile .\n${read("d0")}`;
  for (let n = 0; n < 14; n++) first += recordIn("d0");
  for (let n = 0; n < 4; n++) first += ofTwo("Same")();
  const files = [{ turtle: first, what: ["the first pull"], table: false }];
  let tabled = false;
  for (let step = 1; step <= 10; step++) {
    clock += Math.floor(random() * 8);
    const document = `d${step}`;
    const again = states.filter(() => chance(0.6));
    let turtle = read(
      document,
      again.length > 0
        ? `; cascade:repeatsState ${again.map((each) => `:${each.name}`).join(" , ")}`
        : "",
    );
    const what: string[] = [];
    for (let n = Math.floor(random() * 4); n > 0; n--) {
      const event = pick(...Object.keys(events));
      const said = events[event]!(document);
      if (said === "") continue;
      turtle += said;
      what.push(event);
    }
    const table = !tabled && chance(0.1);
    if (table) {
      tabled = true;
      what.push("a reference table");
    }
    files.push({ turtle, what, table });
  }
  return files;
}

/** A store over SQLite's WebAssembly build. */
async function wasmStore(): Promise<PodStore> {
  const store = PodStore.made(openWasmDatabase(await sqlite()), layoutSql());
  store.db.exec(derivedSql());
  return store;
}

for (const seed of SEEDS)
  test(`random refreshes of seed ${seed}: after each, the store holds what working it all out again leaves`, async () => {
    const index = new PodIndex(
      ON_WASM.includes(seed) ? await wasmStore() : newPodStore(),
      unread,
      ADDRESS,
      undefined,
      meanings,
    );
    for (const [n, { turtle, what, table }] of refreshesOf(seed).entries()) {
      if (table) await takeClassTable(index);
      const path = `file${n}.ttl`;
      await index.take([
        { path, triples: await parsed(PREFIXES + turtle, path) },
      ]);
      const written = derived(index);
      index.workOutAll();
      assert.deepEqual(
        written,
        derived(index),
        `file ${n}: ${what.join(", ")}`,
      );
    }
    index.store.db.close();
  });
