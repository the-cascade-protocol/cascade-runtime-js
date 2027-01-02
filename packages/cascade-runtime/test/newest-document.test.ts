import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import {
  type Exported,
  type Pod,
  pullFiles,
  type Session,
} from "cascade-runtime";
import { StoreHeld } from "@cascade-runtime/pod-store";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";
import { zipOf } from "./zip.js";

// Which state of a condition is current when several documents give it, in every order they can be brought in: the
// newest by the date its source gave, never the one brought in last.

/** What a document says of the condition: its clinical status, or that its source entered it in error. */
type State = "active" | "resolved" | "withdrawn";

/** One document that gives the condition's state, with the times it, its source and whoever brings it in give. */
interface Given {
  readonly says: State;
  /** When the document was made. */
  readonly made?: string;
  /** When the source last changed the record. */
  readonly changed?: string;
  readonly gathered?: string;
  readonly received?: string;
  /** When a live pull retrieved it: a document with none is a file. */
  readonly pulled?: string;
  /** Names its bytes: two documents of a case that share one are the same bytes. */
  readonly bytes?: string;
  readonly ccda?: true;
  /** Whether a C-CDA states the day it was made alone. */
  readonly toTheDay?: true;
}

const file = (says: State, times: Omit<Given, "says"> = {}): Given => ({
  says,
  ...times,
});
const pull = (
  says: State,
  pulled: string,
  times: Omit<Given, "says" | "pulled"> = {},
): Given => ({ says, pulled, ...times });

const HOSPITAL = "https://newest.example/fhir";
const at = (day: string) => `${day}T09:00:00Z`;

/** The Bundle a source or a person's file holds, the record under `record`. */
function bundle(given: Given, record: string, name: string): string {
  const own = (resource: { resourceType: string; id: string }) => ({
    fullUrl: `${HOSPITAL}/${resource.resourceType}/${resource.id}`,
    resource,
  });
  const stamped = given.made ?? given.gathered;
  const coded = (list: string, code: string) => ({
    coding: [
      {
        system: `http://terminology.hl7.org/CodeSystem/condition-${list}`,
        code,
      },
    ],
  });
  const status: object =
    given.says === "withdrawn"
      ? { verificationStatus: coded("ver-status", "entered-in-error") }
      : { clinicalStatus: coded("clinical", given.says) };
  return JSON.stringify({
    resourceType: "Bundle",
    id: given.bytes ?? name,
    type: given.made === undefined ? "collection" : "searchset",
    ...(stamped === undefined ? {} : { timestamp: at(stamped) }),
    entry: [
      own({
        resourceType: "Condition",
        id: record,
        ...(given.changed === undefined
          ? {}
          : { meta: { lastUpdated: at(given.changed) } }),
        ...status,
        code: { text: record },
        subject: { reference: `${HOSPITAL}/Patient/p1` },
      } as { resourceType: string; id: string }),
    ],
  });
}

/** A C-CDA summary holding the condition, dated: to the second, or to the day, or, with no `made`, not at all. */
function summary(
  { says, made = "", toTheDay }: Given,
  record: string,
  name: string,
) {
  const day = made.replaceAll("-", "");
  const dated =
    made === ""
      ? 'nullFlavor="UNK"'
      : `value="${day}${toTheDay ? "" : "090000+0000"}"`;
  const over = says === "resolved" ? `<high value="20240901"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/><typeId root="2.16.840.1.113883.1.3" extension="POCD_HD000040"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/><templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="1.2.3.4.5" extension="${name}"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/><title>Summary</title>
  <effectiveTime ${dated}/>
  <confidentialityCode code="N" codeSystem="2.16.840.1.113883.5.25"/><languageCode code="en-US"/>
  <recordTarget><patientRole><id root="1.2.3.4.6" extension="P1"/><patient><name><given>Wren</given><family>Madeup</family></name><administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/><birthTime value="20140101"/></patient></patientRole></recordTarget>
  <author><time ${dated}/><assignedAuthor><id nullFlavor="NI"/></assignedAuthor></author>
  <custodian><assignedCustodian><representedCustodianOrganization><id root="1.2.3.4.7"/><name>Clinic</name></representedCustodianOrganization></assignedCustodian></custodian>
  <component><structuredBody><component><section>
    <templateId root="2.16.840.1.113883.10.20.22.2.5.1" extension="2015-08-01"/><code code="11450-4" codeSystem="2.16.840.1.113883.6.1"/><title>Problems</title><text>none</text>
    <entry><act classCode="ACT" moodCode="EVN"><templateId root="2.16.840.1.113883.10.20.22.4.3" extension="2015-08-01"/><id root="1.2.3.4.9" extension="${record}"/><code code="CONC" codeSystem="2.16.840.1.113883.5.6"/>
      <statusCode code="${says === "active" ? "active" : "completed"}"/><effectiveTime><low value="20180211"/>${over}</effectiveTime>
      <entryRelationship typeCode="SUBJ"><observation classCode="OBS" moodCode="EVN"><templateId root="2.16.840.1.113883.10.20.22.4.4" extension="2015-08-01"/><id root="1.2.3.4.10" extension="${record}"/><code code="55607006" codeSystem="2.16.840.1.113883.6.96"/><statusCode code="completed"/><effectiveTime><low value="20180211"/>${over}</effectiveTime><value xsi:type="CD" code="195967001" displayName="${record}" codeSystem="2.16.840.1.113883.6.96"/></observation></entryRelationship>
    </act></entry></section></component></structuredBody></component>
</ClinicalDocument>`;
}

/** The files one import is given: those of one live pull, or a person's files together. */
function exported(
  documents: readonly Given[],
  record: string,
  names: readonly string[],
): Exported {
  const [first] = documents;
  if (first?.pulled !== undefined)
    return pullFiles(
      {
        fhirBase: HOSPITAL,
        patient: "p1",
        source: "Hospital",
        retrievedAt: at(first.pulled),
        searches: [{ type: "Condition" }],
        denied: [],
        bundle: JSON.parse(bundle(first, record, names[0]!)) as object,
      },
      "pull",
    );
  return new Map([
    [
      "mine.zip",
      zipOf(
        documents.map((each, n) => [
          `${n}.${each.ccda ? "xml" : "json"}`,
          (each.ccda ? summary : bundle)(each, record, names[n]!),
        ]),
      ),
    ],
  ]);
}

/** What each case reads, and the documents it brings in in every order. */
const CASES: Readonly<Record<string, readonly [State, readonly Given[]]>> = {
  "active, ended, active again (#1498)": [
    "active",
    [
      file("active", { made: "2026-01-10" }),
      file("resolved", { made: "2026-02-10" }),
      file("active", { made: "2026-03-10" }),
    ],
  ],
  "active, ended, active again, each a C-CDA (#1498)": [
    "active",
    [
      file("active", { made: "2026-01-10", ccda: true }),
      file("resolved", { made: "2026-02-10", ccda: true }),
      file("active", { made: "2026-03-10", ccda: true }),
    ],
  ],
  "ended, with an older document and a newer one that also says ended": [
    "resolved",
    [
      file("resolved", { made: "2026-05-01", ccda: true }),
      file("active", { made: "2026-03-01", ccda: true }),
      file("resolved", { made: "2026-07-01", ccda: true }),
    ],
  ],
  "records gathered on three days (#1498)": [
    "active",
    [
      file("active", { gathered: "2026-01-10" }),
      file("resolved", { gathered: "2026-02-10" }),
      file("active", { gathered: "2026-03-10" }),
    ],
  ],
  "a dated document pulled after a newer one": [
    "resolved",
    [
      pull("resolved", "2026-06-01", { made: "2026-05-30" }),
      pull("active", "2026-06-10", { made: "2023-05-31" }),
    ],
  ],
  "three change times, the last state the first again": [
    "active",
    [
      file("active", { changed: "2026-01-10" }),
      file("resolved", { changed: "2026-02-10" }),
      file("active", { changed: "2026-03-10" }),
    ],
  ],
  "a stale copy, in a newer document, of a state its source has since changed":
    [
      "resolved",
      [
        file("active", { made: "2026-01-11", changed: "2026-01-10" }),
        file("resolved", { made: "2026-02-11", changed: "2026-02-10" }),
        file("active", { made: "2026-03-11", changed: "2026-01-10" }),
      ],
    ],
  "a newest document with no change time after two with one": [
    "active",
    [
      file("active", { made: "2026-01-11", changed: "2026-01-10" }),
      file("resolved", { made: "2026-02-11", changed: "2026-02-10" }),
      file("active", { made: "2026-03-10" }),
    ],
  ],
  "an undated pull and an older document pulled after it": [
    "active",
    [
      pull("active", "2026-06-05"),
      pull("resolved", "2026-06-10", { made: "2026-05-30" }),
    ],
  ],
  "an undated pull and a dated file made after it": [
    "resolved",
    [pull("active", "2026-06-05"), file("resolved", { made: "2026-06-09" })],
  ],
  "a record last changed in 2020 and pulled today, and a 2023 document": [
    "active",
    [
      pull("resolved", "2026-06-10", { changed: "2020-05-01" }),
      file("active", { made: "2023-05-31" }),
    ],
  ],
  "documents made before the change time one state carries": [
    "active",
    [
      file("active", { made: "2026-01-10", changed: "2026-01-12" }),
      file("active", { changed: "2026-01-12" }),
      file("resolved", { made: "2026-01-11" }),
    ],
  ],
  "an undated file and an older dated document": [
    "resolved",
    [file("active"), file("resolved", { made: "2023-02-10" })],
  ],
  "a file received on a day and a document older than it": [
    "resolved",
    [
      file("active", { received: "2026-06-01" }),
      file("resolved", { made: "2023-02-10" }),
    ],
  ],
  "undated files received on three days": [
    "active",
    [
      file("active", { received: "2024-01-10" }),
      file("resolved", { received: "2024-02-10" }),
      file("active", { received: "2024-03-10" }),
    ],
  ],
  "withdrawn by a file with no date, and an older file with none": [
    "withdrawn",
    [file("withdrawn"), file("active")],
  ],
  "withdrawn by a file with no date, and an older dated file": [
    "withdrawn",
    [file("withdrawn"), file("active", { made: "2026-05-01" })],
  ],
  "withdrawn by a file with no date, and given again by a later pull": [
    "active",
    [
      file("withdrawn", { received: "2026-05-01" }),
      pull("active", "2026-06-05"),
    ],
  ],
  "withdrawn by a file with no date, and given again by a later pull of a record last changed before":
    [
      "active",
      [
        file("withdrawn", { received: "2026-05-01" }),
        pull("active", "2026-06-05", { changed: "2026-01-10" }),
      ],
    ],
  "withdrawn by a file with no date, and given again by a server's later answer of a record last changed before":
    [
      "active",
      [
        file("active", { made: "2026-04-01", changed: "2026-01-10" }),
        file("withdrawn", { received: "2026-05-01" }),
        file("active", { made: "2026-06-04", changed: "2026-01-10" }),
      ],
    ],
  "withdrawn by a file with no date, and a later pull of a document made before":
    [
      "withdrawn",
      [
        file("withdrawn", { received: "2026-05-01" }),
        pull("active", "2026-06-05", { made: "2026-04-01" }),
      ],
    ],
  "withdrawn by a dated file, and given again by a later one": [
    "active",
    [
      file("withdrawn", { made: "2026-04-01" }),
      file("active", { made: "2026-05-01" }),
    ],
  ],
};

/** What is read once the documents are brought in in the one order given. */
const IN_ORDER: Readonly<Record<string, readonly [State, readonly Given[]]>> = {
  "a later undated pull, on a clock that ran behind": [
    "resolved",
    [pull("active", "2026-06-10"), pull("resolved", "2026-06-01")],
  ],
  "an undated pull that answers with the bytes of an earlier one": [
    "active",
    [
      pull("active", "2026-01-10", { bytes: "a" }),
      pull("resolved", "2026-02-10"),
      pull("active", "2026-03-10", { bytes: "a" }),
      file("resolved", { made: "2026-02-20" }),
    ],
  ],
  "a state with a change time pulled before its withdrawal and after": [
    "active",
    [
      pull("active", "2026-04-01", { changed: "2026-01-10" }),
      file("withdrawn", { received: "2026-05-01" }),
      pull("active", "2026-06-05", { changed: "2026-01-10" }),
      pull("active", "2026-06-06", { changed: "2026-01-10" }),
    ],
  ],
  "a state with a change time pulled before its withdrawal and after, in the same bytes":
    [
      "active",
      [
        pull("active", "2026-04-01", { changed: "2026-01-10", bytes: "a" }),
        file("withdrawn", { received: "2026-05-01" }),
        pull("active", "2026-06-05", { changed: "2026-01-10", bytes: "a" }),
      ],
    ],
  "a state with a change time pulled before its withdrawal alone": [
    "withdrawn",
    [
      pull("active", "2026-04-01", { changed: "2026-01-10" }),
      file("withdrawn", { received: "2026-05-01" }),
    ],
  ],
  "an undated pull that answers with the bytes of an undated file": [
    "active",
    [
      file("active", { bytes: "a" }),
      file("resolved", { made: "2026-02-10" }),
      pull("active", "2026-03-10", { bytes: "a" }),
    ],
  ],
};

function orders<T>(items: readonly T[]): T[][] {
  return items.length < 2
    ? [[...items]]
    : items.flatMap((item, n) =>
        orders([...items.slice(0, n), ...items.slice(n + 1)]).map((rest) => [
          item,
          ...rest,
        ]),
      );
}

const days = (documents: readonly Given[]) =>
  documents
    .map(
      ({ says, made, changed, gathered, received, pulled }) =>
        `${says} ${made ?? changed ?? gathered ?? pulled ?? received ?? "undated"}`,
    )
    .join(", then ");

/** @rule runtime/currency.feature C1, C2 */
describe("Which state is current when several documents give one · pod.store.entries()", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;
  /** Each condition brought in, named for its case and order, with the state it should read. */
  const expected = new Map<string, string>();
  let read: Map<string, string | null>;
  let changedNothing: { added: number; changed: number; writes: number };

  const states = (from: Pod): Map<string, string | null> => {
    const found = new Map<string, string | null>();
    let cursor: string | undefined;
    do {
      const page = from.store.entries({
        kind: "condition",
        status: "all",
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const { name, status } of page.items)
        found.set(name ?? "", status ?? null);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    return found;
  };

  /** Brings the documents in, one import each or all in one, under a condition of their own. */
  const bring = async (
    name: string,
    state: State,
    documents: readonly Given[],
    together = false,
  ): Promise<void> => {
    const record = `c${expected.size}`;
    const names = documents.map((_, n) => `${record}-${n}`);
    // A C-CDA's concern that ended reads as inactive.
    expected.set(
      `${record} ${name}`,
      state === "resolved" && documents[0]?.ccda ? "inactive" : state,
    );
    const imports = together
      ? [documents.map((_, n) => n)]
      : documents.map((_, n) => [n]);
    for (const some of imports) {
      const received = documents[some[0]!]!.received;
      written(
        await claimingImport(
          pod,
          session,
          exported(
            some.map((n) => documents[n]!),
            record,
            some.map((n) => names[n]!),
          ),
          {
            match: false,
            ...(received === undefined ? {} : { receivedAt: at(received) }),
          },
        ),
      );
    }
  };

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "newest-"));
    ({ pod, session } = await openWithSession(join(folder, "pod")));
    for (const [name, [state, documents]] of Object.entries(CASES))
      for (const order of orders(documents)) {
        await bring(`${name}: ${days(order)}`, state, order);
        if (order.every((each) => !each.pulled && !each.received))
          await bring(
            `${name}, in one import: ${days(order)}`,
            state,
            order,
            true,
          );
      }
    for (const [name, [state, documents]] of Object.entries(IN_ORDER))
      await bring(name, state, documents);
    const again = pull("active", "2026-04-10", { bytes: "again" });
    const first = exported([again], "again", ["again"]);
    written(await session.import(first, { match: false }));
    const answer = written(
      await session.import(
        exported([{ ...again, pulled: "2026-04-11" }], "again", ["again"]),
        { match: false },
      ),
    );
    read = states(pod);
    const listed = pod.store.import(answer.activity ?? "");
    changedNothing = {
      added: listed?.added ?? -1,
      changed: listed?.changed ?? -1,
      writes: listed?.records.length ?? -1,
    };
  });

  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  it("reads the state of the newest by its source's own date, whatever order they were brought in, on their own or together", () => {
    const wrong = [...expected].filter(
      // A condition its source withdrew is in no entry.
      ([name, state]) =>
        (read.get(name.split(" ")[0]!) ?? "withdrawn") !== state,
    );
    assert.deepEqual(
      wrong.map(([name]) => `${name} reads ${read.get(name.split(" ")[0]!)}`),
      [],
    );
  });

  it("reads the same when the store is deleted and worked out from the pod's files again", async () => {
    await pod.close();
    await rm(join(folder, ".answers"), { recursive: true });
    ({ pod, session } = await openWithSession(join(folder, "pod")));
    assert.deepEqual(states(pod), read);
  });

  it("says when a source was last seen to give the current state, and what that rests on, on the revision and on the entry's member", () => {
    const entry = pod.store
      .entries({
        kind: "condition",
        status: "all",
        q: "again",
        limit: 1,
        fields: ["id"],
      })
      .items.at(0);
    const [member] = pod.store.entry(entry?.id ?? "")?.members ?? [];
    const [revision] =
      pod.store.record(member?.record ?? "", { history: true })?.revisions ??
      [];
    const seen = ["2026-04-11T09:00:00Z", "retrieved"];
    assert.deepEqual(
      [
        [revision?.lastObservedAsOf, revision?.lastObservedAsOfBasis],
        [member?.lastObservedAsOf, member?.lastObservedAsOfBasis],
        [revision?.observedAsOf, revision?.observedAsOfBasis],
      ],
      [seen, seen, ["2026-04-10T09:00:00Z", "retrieved"]],
    );
  });

  it("lists a pull that answered with bytes the pod keeps as an import that added and changed nothing", () => {
    assert.deepEqual(changedNothing, { added: 0, changed: 0, writes: 0 });
  });
});

/** @rule runtime/currency.feature C2, C6 */
describe("What a person's Before orders, whatever order the documents were brought in · session.write.judge()", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "placed-"));
    ({ pod, session } = await openWithSession(join(folder, "pod")));
  });

  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  /** A document of the condition of a name, brought in on its own. */
  type Of = readonly [name: string, given: Given];
  let count = 0;
  /** The state each revision gives. */
  const states = new Map<string, State>();
  const revisionsOf = (record: string) =>
    (pod.store.record(record, { history: true })?.revisions ?? []).map(
      ({ id, ref }) => ref ?? id,
    );
  const bring = async (documents: readonly Of[]) => {
    for (const [name, given] of documents) {
      written(
        await claimingImport(
          pod,
          session,
          exported([given], name, [`placed-${count++}`]),
          { match: false },
        ),
      );
      for (const revision of revisionsOf(recordOf(name)))
        if (!states.has(revision)) states.set(revision, given.says);
    }
  };
  const rowOf = (name: string) =>
    pod.store
      .entries({ kind: "condition", status: "all", q: name, limit: 5 })
      .items.map((row) => ({ ...row, members: pod.store.entry(row.ref ?? "") }))
      .at(0);
  const recordOf = (name: string) =>
    rowOf(name)?.members?.members[0]?.ref ?? "";
  const judge = async (says: object) =>
    written(
      await session.write.judge({
        id: `urn:uuid:${crypto.randomUUID()}`,
        ...says,
      } as Parameters<Session["write"]["judge"]>[0]),
    );
  /** The first revision the pod wrote of the state, whichever document wrote it. */
  const revisionOf = (record: string, state: State) =>
    revisionsOf(record).find((each) => states.get(each) === state);

  it("orders two joined records' states until the first is given as changed later than all that was known when they judged", async () => {
    const early = [
      ["a", file("resolved", { made: "2026-06-11", changed: "2026-06-10" })],
      ["b", file("active", { made: "2026-05-02", changed: "2026-05-01" })],
    ] as const;
    const wentAndCameBack = [
      ["a", file("active", { made: "2026-06-20", changed: "2026-06-19" })],
      ["a", file("resolved", { made: "2026-07-02", changed: "2026-07-01" })],
    ] as const;
    const otherEdited = [
      ["b", file("resolved", { made: "2026-05-21", changed: "2026-05-20" })],
    ] as const;
    const read: string[] = [];
    for (const late of [wentAndCameBack, otherEdited])
      for (const before of orders(early))
        for (const after of orders<Of>(late)) {
          const own = `n${count}`;
          const named = (documents: readonly Of[]) =>
            documents.map(([name, given]): Of => [`${own}${name}`, given]);
          await bring(named(before));
          const [a, b] = [recordOf(`${own}a`), recordOf(`${own}b`)];
          await judge({ verdict: "same", members: [a, b] });
          await judge({
            verdict: "before",
            earlier: revisionOf(a, "resolved"),
            later: revisionOf(b, "active"),
          });
          await bring(named(after));
          const row = rowOf(own);
          read.push(`${row?.name?.slice(own.length)} ${row?.status}`);
        }
    assert.deepEqual(read, [
      ...Array<string>(4).fill("a resolved"),
      ...Array<string>(2).fill("b resolved"),
    ]);
  });

  it("places a state of one record, whichever of its documents wrote the revision named", async () => {
    const read: string[] = [];
    for (const order of orders([
      file("active", { changed: "2026-01-10" }),
      file("active", { changed: "2026-03-10" }),
      file("resolved", { changed: "2026-02-10" }),
    ])) {
      const name = `n${count}`;
      await bring(order.map((given): Of => [name, given]));
      const record = recordOf(name);
      await judge({
        verdict: "before",
        earlier: revisionOf(record, "active"),
        later: revisionOf(record, "resolved"),
      });
      read.push(rowOf(name)?.status ?? "");
    }
    assert.deepEqual(read, Array(6).fill("resolved"));
  });
});

/** @rule runtime/currency.feature C1, C5 */
describe("What a file that is a server's answer says · session.import()", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "answer-"));
    ({ pod, session } = await openWithSession(join(folder, "pod")));
  });

  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  for (const order of ["in order", "the other way round"] as const)
    it(`takes the later of two answers of one server, asks nothing, and says the time is when it answered, ${order}`, async () => {
      const record = order.replaceAll(" ", "-");
      const given = [
        file("active", { made: "2026-01-10" }),
        file("resolved", { made: "2026-02-10" }),
      ];
      for (const [n, each] of (order === "in order"
        ? given
        : given.toReversed()
      ).entries())
        written(
          await claimingImport(
            pod,
            session,
            exported([each], record, [`${record}-${n}`]),
            { match: false },
          ),
        );
      const [entry] = pod.store.entries({
        kind: "condition",
        status: "all",
        q: record,
        limit: 1,
        fields: ["id", "status"],
      }).items;
      const [member] = pod.store.entry(entry?.id ?? "")?.members ?? [];
      assert.deepEqual(
        [
          entry?.status,
          member?.lastObservedAsOf,
          member?.lastObservedAsOfBasis,
          pod.store.review().map(({ kind }) => kind),
        ],
        ["resolved", "2026-02-10T09:00:00Z", "answered", []],
      );
    });
});

/** @rule runtime/arrivals.feature A3, A4, A19 */
describe("What an import of a state the pod holds writes · session.import()", () => {
  let folder: string;
  let pod: Pod;
  let session: Session;

  before(async () => {
    folder = await mkdtemp(join(tmpdir(), "given-again-"));
    ({ pod, session } = await openWithSession(join(folder, "pod")));
  });

  after(async () => {
    await pod.close();
    await rm(folder, { recursive: true, force: true });
  });

  const bring = async (record: string, ...documents: Given[]) =>
    written(
      await claimingImport(
        pod,
        session,
        exported(
          documents,
          record,
          documents.map(({ bytes }, n) => bytes ?? `${record}-${n}`),
        ),
        { match: false },
      ),
    );

  /** How many of the pod's files state that a document repeats a state, or that a pull answered with its bytes again. */
  const repeating = async (pod = "pod"): Promise<number> => {
    let found = 0;
    for (const each of await readdir(join(folder, pod), {
      recursive: true,
      withFileTypes: true,
    }))
      if (
        each.isFile() &&
        /repeatsState|retrievedAgainOn/.test(
          await readFile(join(each.parentPath, each.name), "utf8"),
        )
      )
        found++;
    return found;
  };

  it("does not say again that a state its source stamps was given at the change time the pod saw it at", async () => {
    const stamped = { changed: "2026-01-10" };
    await bring(
      "stamped",
      pull("active", "2026-02-01", { ...stamped, bytes: "s1" }),
    );
    const none = await repeating();
    await bring(
      "stamped",
      pull("active", "2026-02-02", { ...stamped, bytes: "s2" }),
    );
    const unchanged = await repeating();
    await bring("stamped", pull("active", "2026-02-03", { bytes: "s3" }));
    assert.deepEqual([none, unchanged, await repeating()], [0, 0, 1]);
  });

  for (const [how, bytes] of [
    ["in other bytes", undefined],
    ["in the same bytes", "one"],
  ] as const)
    it(`says once that a source still gives a state the person placed before its withdrawal, and the review asks until they answer, ${how}`, async () => {
      const name = `placed-${how.replaceAll(" ", "-")}`;
      const { pod, session } = await openWithSession(join(folder, name));
      try {
        let count = 0;
        const asks = () =>
          pod.store.review().filter(({ kind }) => kind === "no-basis");
        const give = async (given: Given) => {
          written(
            await claimingImport(
              pod,
              session,
              exported([given], "placed", [given.bytes ?? `p${count++}`]),
              {
                match: false,
                ...(given.received === undefined
                  ? {}
                  : { receivedAt: at(given.received) }),
              },
            ),
          );
        };
        const pulled = (day: string) =>
          give(
            pull("active", day, {
              changed: "2026-01-10",
              ...(bytes === undefined ? {} : { bytes }),
            }),
          );
        const placeTheWithdrawalLast = async () => {
          const [shown, other] = asks()[0]?.names ?? [];
          written(
            await session.write.judge({
              id: `urn:uuid:${crypto.randomUUID()}`,
              verdict: "before",
              earlier: other?.ref ?? "",
              later: shown?.ref ?? "",
            }),
          );
        };
        const read: unknown[] = [];
        for (const step of [
          () => pulled("2026-04-01"),
          () => give(file("withdrawn", { received: "2026-05-01" })),
          placeTheWithdrawalLast,
          () => pulled("2026-06-05"),
          () => pulled("2026-06-06"),
          placeTheWithdrawalLast,
          () => pulled("2026-07-05"),
        ]) {
          await step();
          const { items } = pod.store.entries({
            kind: "condition",
            status: "all",
            limit: 5,
          });
          read.push([items.length, asks().length, await repeating(name)]);
        }
        // Each: how many entries show it, how many picks the review lists, how many files say it was given again.
        assert.deepEqual(read, [
          [1, 0, 0],
          [0, 1, 0],
          [0, 0, 0],
          [0, 1, 1],
          [0, 1, 1],
          [0, 0, 1],
          [0, 0, 1],
        ]);
      } finally {
        await pod.close();
      }
    });

  it("does not say again that a source gives a stamped state where no withdrawal with no date is current", async () => {
    const given = (day: string) =>
      pull("active", day, { changed: "2026-01-10" });
    const was = await repeating();
    for (const [n, current] of (["resolved", "withdrawn"] as const).entries()) {
      const record = `over-${n}`;
      const documents = [
        given("2026-02-01"),
        file(current, { made: "2026-06-01" }),
        given("2026-07-01"),
        given("2026-07-02"),
      ];
      for (const [at, each] of documents.entries())
        await bring(record, { ...each, bytes: `${record}-${at}` });
    }
    assert.equal(await repeating(), was);
  });

  it("compares each document of an import with the state the documents before it left", async () => {
    await bring(
      "together",
      file("active", { made: "2026-01-10", bytes: "t1" }),
    );
    await bring(
      "together",
      file("resolved", { made: "2026-02-10", bytes: "t2" }),
    );
    // The first gives the older state again, so it is current when the second gives it with a change time.
    const { added, changed } = pod.store.import(
      (
        await bring(
          "together",
          file("active", { made: "2026-03-10", bytes: "t3" }),
          file("active", {
            made: "2026-03-11",
            changed: "2026-03-11",
            bytes: "t4",
          }),
        )
      ).activity ?? "",
    )!;
    assert.deepEqual([added, changed], [0, 0]);
  });

  it("finds no clock behind for an import within the day a document made on a day can have been made (A19)", async () => {
    // At -12:00, where it ranks, the day begins a day or more from now; at +14:00, the earliest it can be, less.
    const day = new Date(Date.now() + 36 * 3_600_000)
      .toISOString()
      .slice(0, 10);
    await bring("dated", {
      says: "active",
      made: day,
      toTheDay: true,
      ccda: true,
    });
    await bring("dated", { says: "resolved", ccda: true, bytes: "undated" });
    const record = pod.store
      .entries({
        kind: "condition",
        status: "all",
        q: "dated",
        limit: 1,
        fields: ["id"],
      })
      .items.flatMap(({ id }) => pod.store.entry(id ?? "")?.members ?? [])
      .at(0)?.record;
    assert.deepEqual(
      [
        pod.store
          .record(record ?? "", { history: true })
          ?.revisions?.map(({ observedAsOfBasis }) => observedAsOfBasis),
        pod.store.review().filter(({ kind }) => kind === "clock-behind").length,
      ],
      [["document-created", "import-started"], 0],
    );
  });

  it("reads a document its records came from once, however many of them a pull changes", async () => {
    const day = (retrieved: string, of: number, text: string) =>
      pullFiles(
        {
          fhirBase: HOSPITAL,
          patient: "p1",
          source: "Hospital",
          retrievedAt: at(retrieved),
          searches: [{ type: "Condition" }],
          denied: [],
          bundle: {
            resourceType: "Bundle",
            type: "collection",
            entry: Array.from({ length: of }, (_, n) => ({
              fullUrl: `${HOSPITAL}/Condition/many${of}-${n}`,
              resource: {
                resourceType: "Condition",
                id: `many${of}-${n}`,
                code: { text: `${text} ${n}` },
                subject: { reference: `${HOSPITAL}/Patient/p1` },
              },
            })),
          },
        },
        "pull",
      );
    const readsOf = async (of: number): Promise<number> => {
      await claimingImport(pod, session, day("2026-02-01", of, "One"), {
        match: false,
      });
      const reads = mock.method(StoreHeld.prototype, "statedOf");
      const changed = written(
        await claimingImport(pod, session, day("2026-02-02", of, "Other"), {
          match: false,
        }),
      );
      reads.mock.restore();
      assert.equal(pod.store.import(changed.activity ?? "")?.changed, of);
      return reads.mock.callCount();
    };
    assert.equal(await readsOf(9), await readsOf(2));
  });
});
