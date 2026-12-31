import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { Triple } from "@cascade-runtime/runtime";
import { PodMatcher } from "../src/matcher.js";
import { EntryRows, newPodStore, PodIndex } from "../src/node.js";
import { takeTables } from "../src/tables.js";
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

/** A store built whole from the files, everything it works out worked out at once, and again after the recheck when asked. */
async function whole(
  fixture: string,
  files: readonly File[],
  recheck: boolean,
): Promise<PodIndex> {
  const index = new PodIndex(newPodStore(), unread, ADDRESS);
  for (const [path, triples] of files) index.store.load(path, triples);
  index.workOutAll();
  // The recheck reads the current versions, as it does after a store takes the pod's files in.
  if (recheck && (await rechecked(index, fixture))) index.workOutAll();
  return index;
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
          derived(await whole(fixture, so, false)),
          `after ${so.map(([each]) => each).join(", ")}`,
        );
      }
      if (await rechecked(index, fixture))
        assert.deepEqual(
          derived(index),
          derived(await whole(fixture, order, true)),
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
    assert.deepEqual(
      derived(index),
      derived(await whole("", so, false)),
      `after ${path}`,
    );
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
  await takeTables(index.store, {
    index: await parsed(
      `${PREFIXES}:classes a cascade:ReferenceSeries ; cascade:tableKind cascade:CodeClasses ; cascade:defaultTableVersion <${TABLE}> .
       <${TABLE}> a prov:Entity ; prov:specializationOf :classes .`,
      "references.ttl",
    ),
    rows: () =>
      parsed(`${PREFIXES}<${LOINC}2160-0> cascade:codeClass "1" .`, "rows.ttl"),
  });
  await take(AGAIN);
  assert.equal(row("creatinine")?.["laboratory"], "by-table");
  const written = derived(index);
  index.workOutAll();
  assert.deepEqual(written, derived(index));
});
