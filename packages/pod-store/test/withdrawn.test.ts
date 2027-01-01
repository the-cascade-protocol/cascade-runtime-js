import assert from "node:assert/strict";
import { test } from "node:test";
import { CurrentRevisions, long } from "../src/index.js";
import { newPodStore, PodIndex } from "../src/node.js";
import { derived, PEOPLE, seeded } from "./befores.js";
import { PREFIXES } from "./derived.js";
import { ADDRESS, parsed } from "./fixtures.js";

// Records some of whose files say that their source took them back (runtime/currency.feature C2, step 2b, and C5), made up
// at random: documents and pulls that give every kind of date or none, live pulls of records with a change time and of
// dated documents, before a withdrawal and after it, repeated states and bytes, discounted clocks, and what a person says. The state the store picks for each, and what it lists for review, are what the vocabulary's queries give.

const IMPORTS = 8;
const RECORDS = 60;

/** A class, and what a version of it states when its source took it back, or words that are not that. */
const KINDS: readonly (readonly [kind: string, withdrawn: string])[] = [
  ["ProblemOrDiagnosis", 'cascade:verificationStatus "entered-in-error"'],
  ["AllergyOrIntolerance", 'cascade:verificationStatus "entered-in-error"'],
  ["LaboratoryTestResult", 'cascade:workflowStatus "entered-in-error"'],
  ["LaboratoryTestResult", 'cascade:workflowStatus "nullified"'],
  ["PrescribedOrReportedMedication", 'cascade:workflowStatus "nullified"'],
  ["MedicationDispense", 'cascade:workflowStatus "Entered In Error"'],
  ["MedicationDispense", 'cascade:workflowStatus "nullified"'],
  [
    "ClinicalNoteOrDocument",
    'cascade:noteOrDocumentContentStatus "entered-in-error"',
  ],
  ["FamilyMemberHistory", 'cascade:familyHistoryStatus "entered-in-error"'],
];

const dated = (text: string, type = "dateTime") => `"${text}"^^xsd:${type}`;
const two = (n: number) => String(n).padStart(2, "0");
const started = (n: number) => `2026-${two(n)}-15T09:00:00Z`;

/** A pod of made-up records, and their names. */
function pod(seed: number): { readonly turtle: string; records: string[] } {
  const random = seeded(seed);
  const pick = <T>(...of: readonly T[]) =>
    of[Math.floor(random() * of.length)] as T;
  const used = new Map<number, string[]>();
  const again = new Map<number, string[]>();
  let turtle = PEOPLE[1];
  let judged = 0;
  /** A day about an import's, so that what was made then can be before it or after. */
  const day = () =>
    `2026-${two(1 + Math.floor(random() * IMPORTS))}-${pick("14", "15", "15", "16", "28")}`;
  const time = () => `${day()}T${pick("03", "08", "10", "20")}:00:00Z`;
  const judge = (verdict: string, says: string, at: string) => {
    turtle += `:judged${String(judged++)} a cascade:Judgment ; cascade:verdict cascade:${verdict} ; ${says} ;
      prov:wasAttributedTo :person ; prov:generatedAtTime ${dated(at)} .\n`;
  };
  const records = Array.from({ length: RECORDS }, (_, n) => `r${String(n)}`);
  for (const record of records) {
    const [kind, withdrawn] = pick(...KINDS);
    turtle += `:${record} a cascade:${kind} .\n`;
    const says = ["active", "ended", "gone", "gone-again"];
    for (const state of says)
      turtle += `:${record}-${state} prov:specializationOf :${record} ; cascade:patient :subject ; cascade:narrativeText "${state}" ${
        state.startsWith("gone") ? `; ${withdrawn}` : ""
      } .\n`;
    const revisions: { name: string; state: string; changed: string }[] = [];
    // Of some, the person places a state before its withdrawal, known from files with no date, and pulls follow that.
    const isPlaced = random() < 0.25;
    const given = isPlaced ? 5 : 2 + Math.floor(random() * 4);
    for (let n = 0; n < given; n++) {
      const state = isPlaced
        ? n === 1
          ? "gone"
          : "active"
        : n === 0
          ? pick("gone", "active")
          : pick(...says);
      const act = isPlaced
        ? Math.min(n + 1 + Math.floor(random() * 2), IMPORTS)
        : 1 + Math.floor(random() * IMPORTS);
      const document = `${record}-d${String(n)}`;
      used.set(act, [...(used.get(act) ?? []), document]);
      const undated = state.startsWith("gone") && (isPlaced || random() < 0.7);
      const basis = undated
        ? pick("Received", "ImportStarted", "ImportStarted")
        : pick(
            ...["DocumentCreated", "DocumentCreated", "SourceChanged"],
            ...["Answered", "Gathered", "Retrieved", "Retrieved"],
            ...["Received", "ImportStarted"],
          );
      let observed = time();
      let about = "";
      const changed =
        basis === "SourceChanged" ||
        (basis === "DocumentCreated" && random() < 0.3)
          ? basis === "SourceChanged"
            ? observed
            : time()
          : "";
      if (basis === "DocumentCreated") {
        const on = day();
        const [text, type, ranked] = pick<[string, string, string]>(
          [observed, "dateTime", observed],
          [observed.slice(0, -1), "dateTime", observed],
          [on, "date", `${on}T00:00:00-12:00`],
          [`${on}-05:00`, "date", `${on}T00:00:00-05:00`],
          [on.slice(0, 7), "gYearMonth", `${on.slice(0, 7)}-01T00:00:00-12:00`],
        );
        observed = ranked;
        about = `; dct:created ${dated(text, type)}`;
      }
      if (basis === "Answered")
        about = `; cascade:answeredAsOf ${dated(observed)} ; pav:retrievedBy :app`;
      if (basis === "Gathered")
        about = `; cascade:gatheredOn ${dated(observed)}`;
      if (basis === "Retrieved")
        about = `; pav:retrievedOn ${dated(observed)} ${pick("; pav:retrievedBy :app", "; pav:retrievedBy :app", "")} ;
          cascade:serverBaseUrl "https://${pick("a", "a", "b")}.example/fhir"`;
      if (basis === "Received")
        about = `; cascade:receivedOn ${dated(observed)}`;
      if (basis === "ImportStarted") observed = started(act);
      const isLive = random() < 0.5;
      if (isLive && ["DocumentCreated", "SourceChanged"].includes(basis))
        about += `; pav:retrievedOn ${dated(time())} ; pav:retrievedBy :app ; cascade:serverBaseUrl "https://a.example/fhir"`;
      if (isLive && basis === "SourceChanged" && random() < 0.2)
        about += `; ${pick("cascade:answeredAsOf", "cascade:gatheredOn")} ${dated(time())}`;
      // A later pull that answers with a file's bytes, or an earlier pull's, where they give no date of their own.
      if (
        ["SourceChanged", "Retrieved", "ImportStarted"].includes(basis) &&
        act < IMPORTS &&
        random() < 0.3
      ) {
        const later = act + 1 + Math.floor(random() * (IMPORTS - act));
        again.set(later, [...(again.get(later) ?? []), document]);
      }
      const held = revisions.filter((each) => each.state === state);
      const stated =
        changed === "" ? "" : `; pav:lastUpdateOn ${dated(changed)}`;
      if (held.length > 0 && random() < 0.7) {
        const same = held.filter((each) => each.changed === changed);
        about += `; cascade:repeatsState ${
          same.length > 0
            ? same.map(({ name }) => `:${name}`).join(" , ")
            : `[ a cascade:RepeatedState ; cascade:version :${record}-${state} ${stated} ]`
        }`;
      } else {
        const name = `${record}-v${String(n)}`;
        revisions.push({ name, state, changed });
        turtle += `:${name} a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}-${state} ;
          prov:wasDerivedFrom :${document} ; prov:wasGeneratedBy :import${String(act)} ; prov:generatedAtTime ${dated(started(act))} ${stated} ;
          cascade:observedAsOf ${dated(observed)} ; cascade:observedAsOfBasis cascade:ObservedFrom${basis} .\n`;
      }
      turtle += `:${document} a prov:Entity ${about} .\n`;
    }
    const said = isPlaced
      ? "Before"
      : pick("", "", "", "", "Erroneous", "Before", "enters");
    const at = `2026-${two(isPlaced ? 3 + Math.floor(random() * 3) : 1 + Math.floor(random() * IMPORTS))}-20T09:00:00Z`;
    const one = isPlaced ? revisions[0]! : pick(...revisions);
    const other = isPlaced
      ? revisions.find(({ state }) => state === "gone")!
      : pick(...revisions);
    if (said === "Erroneous") judge(said, `prov:hadMember :${one.name}`, at);
    if (said === "Before" && one.state !== other.state)
      judge(
        said,
        `cascade:earlierMember :${one.name} ; prov:hadMember :${one.name} , :${other.name}`,
        at,
      );
    if (said === "enters")
      turtle += `:${record}-session a cascade:HandEntrySession ; prov:startedAtTime ${dated(at)} ;
          prov:qualifiedAssociation [ prov:agent :person ; prov:hadRole cascade:AuthorRole ] .
        :${record}-entered a cascade:Revision ; cascade:revisionOf :${record} ; cascade:version :${record}-${pick(...says)} ;
          prov:wasGeneratedBy :${record}-session ; prov:generatedAtTime ${dated(at)} ;
          cascade:observedAsOf ${dated(at)} ; cascade:observedAsOfBasis cascade:ObservedFromEntrySessionStarted .\n`;
  }
  for (let act = 1; act <= IMPORTS; act++) {
    const documents = (used.get(act) ?? []).map((each) => `:${each}`);
    turtle += `:import${String(act)} a cascade:DocumentImport ; prov:startedAtTime ${dated(started(act))} ${
      documents.length === 0 ? "" : `; prov:used ${documents.join(" , ")}`
    } .
      :snapshot${String(act)} a cascade:Snapshot ; prov:wasGeneratedBy :import${String(act)} ${
        act === 1
          ? ""
          : `; cascade:firstParentSnapshot :snapshot${again.has(act - 1) ? "Again" : ""}${String(act - 1)}`
      } .\n`;
    // One import retrieves again at one time.
    const pulled = (again.get(act) ?? []).map((each) => `:${each}`);
    if (pulled.length > 0)
      turtle += `:again${String(act)} a cascade:DocumentImport ; prov:startedAtTime ${dated(started(act).replace("T09", "T12"))} ;
        prov:used ${pulled.join(" , ")} ; cascade:retrievedAgainOn ${dated(time())} .
      :snapshotAgain${String(act)} a cascade:Snapshot ; prov:wasGeneratedBy :again${String(act)} ;
        cascade:firstParentSnapshot :snapshot${String(act)} .\n`;
    for (const each of pulled.length > 0 ? ["import", "again"] : ["import"])
      if (random() < 0.15)
        judge(
          "ClockDiscounted",
          `prov:hadMember :${each}${String(act)}`,
          "2026-12-01T09:00:00Z",
        );
  }
  return { turtle, records };
}

/** Each record's current revision, and the picks the review lists, as the vocabulary's queries give them. */
async function asRuled(store: PodIndex["store"]): Promise<Map<string, string>> {
  const { rows } = await (
    await derived(store)
  ).select(
    `PREFIX cascade: <https://ns.cascadeprotocol.org/cascade#>
     SELECT ?record ?current ?listed ?how ?state WHERE {
       ?record cascade:currentRevision ?current .
       OPTIONAL {
         VALUES (?term ?how) { (cascade:pickedByTimeOver "observed-later") (cascade:pickedWithNoBasisOver "no-basis") }
         ?record ?term ?listed . ?listed cascade:version ?state
       } }`,
  );
  interface Listed {
    readonly current: string;
    readonly hows: string[];
    readonly over: Map<string, string>;
  }
  const found = new Map<string, Listed>();
  for (const row of rows) {
    const [record, current, listed, how, state] = [
      ...["record", "current", "listed", "how", "state"],
    ].map((name) => row.get(name)?.value) as [string, string, ...string[]];
    const of: Listed = found.get(record) ?? {
      current,
      hows: [],
      over: new Map(),
    };
    found.set(record, of);
    if (!listed || !how || !state) continue;
    of.hows.push(how);
    const least = of.over.get(state);
    if (least === undefined || listed < least) of.over.set(state, listed);
  }
  return new Map(
    [...found].map(([record, { current, hows, over }]) => [
      record,
      [
        current,
        hows.includes("no-basis") ? "no-basis" : (hows[0] ?? ""),
        ...[...over.values()].sort(),
      ].join(" "),
    ]),
  );
}

/** The same, as the store gives them. */
function asHeld(
  store: PodIndex["store"],
  records: readonly string[],
): Map<string, string> {
  const listed = new Map(
    new CurrentRevisions(store.db)
      .reviewed(records.map((each) => `urn:x:${each}`))
      .map(({ record, how, revisions }) => [record, { how, revisions }]),
  );
  return new Map(
    store.db
      .prepare("SELECT record, revision FROM current")
      .all()
      .map((row) => {
        const { how = "", revisions = [] } = (listed.get(
          String(row["record"]),
        ) ?? {}) as { how?: string; revisions?: readonly string[] };
        return [
          long(String(row["record"])),
          [
            long(String(row["revision"])),
            how,
            ...(how === "" ? [] : revisions.slice(1).map(long).sort()),
          ].join(" "),
        ];
      }),
  );
}

// WITHDRAWN_SEEDS runs more of them than a change to the rule needs kept.
const seeds = Number(process.env["WITHDRAWN_SEEDS"] ?? 3);

test("C2, C5: records withdrawn by files with no date, among made-up states of every kind, read and are listed as the vocabulary's queries say", async () => {
  let withdrawn = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { turtle, records } = pod(seed);
    const index = new PodIndex(
      newPodStore(),
      { read: () => Promise.resolve(undefined) },
      ADDRESS,
    );
    index.store.load(
      "files/all.ttl",
      await parsed(PREFIXES + turtle, "files/all.ttl"),
    );
    index.workOutAll();
    const held = asHeld(index.store, records);
    assert.deepEqual(
      [...held].sort(),
      [...(await asRuled(index.store))].sort(),
      `seed ${String(seed)}`,
    );
    withdrawn += [...held.values()].filter((each) =>
      each.includes("no-basis"),
    ).length;
  }
  assert.ok(withdrawn > 10 * seeds, String(withdrawn));
});
