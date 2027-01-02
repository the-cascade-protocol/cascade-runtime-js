import type { Union } from "@cascade-runtime/runtime";
import { CurrentRevisions, long, type PodStore } from "../src/index.js";
import { PEOPLE, seeded } from "./befores.js";

// Records made up at random, each in the states of its class: documents and pulls that give every kind of date or none, files
// that say when their source answered, of one server and of several, live pulls of records with a change time and of dated documents, before a withdrawal and after it, repeated states and bytes,
// discounted clocks, and what a person says. With each, the state it is in and what of it is listed for review, as the
// vocabulary's queries give them and as the store does.

const IMPORTS = 8;
const RECORDS = 60;

const dated = (text: string, type = "dateTime") => `"${text}"^^xsd:${type}`;
const two = (n: number) => String(n).padStart(2, "0");
const started = (n: number) => `2026-${two(n)}-15T09:00:00Z`;

/** A class, and what a version of it says in each state it can be in, by the state's name: one its source took back is `gone`. */
export type Kind = readonly [
  kind: string,
  states: Readonly<Record<string, string>>,
];

/** A pod of made-up records of these kinds, and the class of each by its name: each is first `active`, or `gone`. */
export function madeUp(
  seed: number,
  kinds: readonly Kind[],
): { readonly turtle: string; readonly records: ReadonlyMap<string, string> } {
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
  const records = new Map<string, string>();
  for (let nth = 0; nth < RECORDS; nth++) {
    const record = `r${String(nth)}`;
    const [kind, states] = pick(...kinds);
    records.set(record, kind);
    turtle += `:${record} a cascade:${kind} .\n`;
    const says = Object.keys(states);
    for (const state of says)
      turtle += `:${record}-${state} prov:specializationOf :${record} ; cascade:patient :subject ; cascade:narrativeText "${state}" ${
        states[state] === "" ? "" : `; ${String(states[state])}`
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
            ...["Answered", "Answered", "Gathered", "Retrieved", "Retrieved"],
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
        about = `; cascade:answeredAsOf ${dated(observed)} ${pick("; pav:retrievedBy :app", "", "")} ${
          random() < 0.2
            ? ""
            : `; cascade:serverBaseUrl "https://${pick("a", "a", "b")}.example/fhir"`
        }`;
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
      if (!isLive && basis === "SourceChanged" && random() < 0.4)
        about += `; cascade:answeredAsOf ${dated(time())}`;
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
export async function asRuled(union: Union): Promise<Map<string, string>> {
  const { rows } = await union.select(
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
export function asHeld(
  store: PodStore,
  records: Iterable<string>,
): Map<string, string> {
  const listed = new Map(
    new CurrentRevisions(store.db)
      .reviewed([...records].map((each) => `urn:x:${each}`))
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
