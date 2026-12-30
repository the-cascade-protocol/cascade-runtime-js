import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  type Exported,
  type Pod,
  pullFiles,
  type Session,
} from "cascade-runtime";
import { claimingImport } from "./claiming.js";
import { openWithSession, written } from "./writing.js";
import { zipOf } from "./zip.js";

// Which state of a condition is current when several documents give it, in every order they can be brought in: the
// newest by the date its source gave, never the one brought in last.

type State = "active" | "resolved";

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
        clinicalStatus: {
          coding: [
            {
              system:
                "http://terminology.hl7.org/CodeSystem/condition-clinical",
              code: given.says,
            },
          ],
        },
        code: { text: record },
        subject: { reference: `${HOSPITAL}/Patient/p1` },
      } as { resourceType: string; id: string }),
    ],
  });
}

/** A C-CDA summary holding the condition, dated. */
function summary({ says, made = "" }: Given, record: string, name: string) {
  const day = made.replaceAll("-", "");
  const over = says === "resolved" ? `<high value="20240901"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ClinicalDocument xmlns="urn:hl7-org:v3" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <realmCode code="US"/><typeId root="2.16.840.1.113883.1.3" extension="POCD_HD000040"/>
  <templateId root="2.16.840.1.113883.10.20.22.1.1" extension="2015-08-01"/><templateId root="2.16.840.1.113883.10.20.22.1.2" extension="2015-08-01"/>
  <id root="1.2.3.4.5" extension="${name}"/>
  <code code="34133-9" codeSystem="2.16.840.1.113883.6.1"/><title>Summary</title>
  <effectiveTime value="${day}090000+0000"/>
  <confidentialityCode code="N" codeSystem="2.16.840.1.113883.5.25"/><languageCode code="en-US"/>
  <recordTarget><patientRole><id root="1.2.3.4.6" extension="P1"/><patient><name><given>Wren</given><family>Madeup</family></name><administrativeGenderCode code="F" codeSystem="2.16.840.1.113883.5.1"/><birthTime value="20140101"/></patient></patientRole></recordTarget>
  <author><time value="${day}090000+0000"/><assignedAuthor><id nullFlavor="NI"/></assignedAuthor></author>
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
  /** Whether each daily pull of a server that dates its records' changes was filed, the date moving once, on day two. */
  const filed: boolean[] = [];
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
    for (const [day, changed] of [
      ["2026-05-01", "2026-04-01"],
      ["2026-05-02", "2026-04-20"],
      ["2026-05-03", "2026-04-20"],
      ["2026-05-04", "2026-04-20"],
    ] as const) {
      const daily = pull("active", day, { changed });
      const { activity } = written(
        await session.import(exported([daily], "daily", [`daily-${day}`]), {
          match: false,
        }),
      );
      filed.push(activity !== undefined);
    }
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
      ([name, state]) => read.get(name.split(" ")[0]!) !== state,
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

  it("files no pull whose records' change dates the pod has seen, also once a date moved with nothing changed", () => {
    assert.deepEqual(filed, [true, true, false, false]);
  });

  it("lists a pull that answered with bytes the pod keeps as an import that added and changed nothing", () => {
    assert.deepEqual(changedNothing, { added: 0, changed: 0, writes: 0 });
  });
});
